'use strict';

/**
 * PayPay Japan Official Transaction History CSV Parser & Deduplicating Importer
 * -----------------------------------------------------------------------------
 * Supports official PayPay App exported CSV ("取引履歴" -> CSV download):
 *   Headers: 取引日,出金金額（円）,入金金額（円）,海外出金金額,通貨,変換レート（円）,利用国,
 *            取引内容,取引先,取引方法,支払い区分,利用者,取引番号
 *
 * Anti-double-counting rules:
 *   - "チャージ" (top-up from bank/ATM) is skipped from expense totals so it never
 *     double-counts with MUFG / SMBC bank debit statements.
 *   - "ポイント付与" / "残高付与" is summarized separately as cashback/points.
 *   - Unique "取引番号" is used as strict dedup key (`paypay:<txNo>`).
 */

function parseCsvLine(line) {
  const out = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          cur += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      out.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out.map((x) => x.trim());
}

function decodeCsvBuffer(buffer) {
  if (!buffer || !buffer.length) return '';
  let buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  // Strip UTF-8 BOM if present
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    return buf.subarray(3).toString('utf8');
  }
  const utf8Text = buf.toString('utf8');
  // PayPay Japan CSV is UTF-8, but fall back to Shift_JIS if replacement chars appear
  if (utf8Text.includes('\ufffd')) {
    try {
      const dec = new TextDecoder('shift_jis');
      const sjis = dec.decode(buf);
      if (sjis && !sjis.includes('\ufffd')) return sjis;
    } catch {}
  }
  return utf8Text;
}

function parseYenAmount(raw) {
  const s = String(raw || '').replace(/[¥￥,\s円]/g, '').trim();
  if (!s || s === '-' || s === '―') return 0;
  const n = Number(s);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
}

function normalizePayPayDate(raw) {
  const s = String(raw || '').trim();
  // e.g. "2026/12/28 14:23:10" -> "2026-12-28 14:23"
  const m = s.match(/(\d{4})[\/\-](\d{1,2})[\/\-](\d{1,2})(?:\s+(\d{1,2}):(\d{2}))?/);
  if (!m) return s.slice(0, 16);
  const pad = (x) => String(x).padStart(2, '0');
  const datePart = `${m[1]}-${pad(m[2])}-${pad(m[3])}`;
  return m[4] != null ? `${datePart} ${pad(m[4])}:${pad(m[5])}` : datePart;
}

function isPayPayCsvText(text) {
  const head = String(text || '').split(/\r?\n/).slice(0, 3).join('\n');
  return /取引日/.test(head) && /取引内容/.test(head) && (/取引番号/.test(head) || /出金金額/.test(head));
}

function parsePayPayCsvBuffer(buffer) {
  const text = decodeCsvBuffer(buffer);
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length < 2) {
    return { ok: false, error: 'CSV 文件为空或没有交易记录行' };
  }
  const headerIdx = lines.findIndex((l) => /取引日/.test(l) && /取引内容/.test(l));
  if (headerIdx < 0) {
    return { ok: false, error: '未识别到 PayPay 官方取引履歴表头（需包含「取引日」「取引内容」「出金金額」）' };
  }
  const headers = parseCsvLine(lines[headerIdx]);
  const col = (patterns) => headers.findIndex((h) => patterns.some((p) => p.test(h)));

  const idxDate = col([/^取引日/]);
  const idxOut = col([/出金金額/]);
  const idxIn = col([/入金金額/]);
  const idxType = col([/^取引内容/]);
  const idxMerchant = col([/^取引先/]);
  const idxMethod = col([/^取引方法/]);
  const idxTxNo = col([/^取引番号/]);

  if (idxDate < 0 || idxType < 0) {
    return { ok: false, error: 'PayPay CSV 缺少关键列（取引日 / 取引内容）' };
  }

  const transactions = [];
  let skippedCharges = 0;
  let skippedChargeAmount = 0;
  let pointsEarned = 0;
  let pointsCount = 0;
  let skippedOther = 0;

  for (let i = headerIdx + 1; i < lines.length; i++) {
    const row = parseCsvLine(lines[i]);
    if (!row.length || row.length < 3) continue;
    const rawDate = row[idxDate] || '';
    const at = normalizePayPayDate(rawDate);
    if (!/^\d{4}-\d{2}-\d{2}/.test(at)) continue;

    const txType = String(row[idxType] || '').trim();
    const merchant = String((idxMerchant >= 0 ? row[idxMerchant] : '') || txType || 'PayPay').trim();
    const method = String((idxMethod >= 0 ? row[idxMethod] : '') || '').trim();
    const txNo = String((idxTxNo >= 0 ? row[idxTxNo] : '') || '').trim();
    const outAmt = idxOut >= 0 ? parseYenAmount(row[idxOut]) : 0;
    const inAmt = idxIn >= 0 ? parseYenAmount(row[idxIn]) : 0;

    // 1. Skip top-ups ("チャージ") so bank debit + PayPay top-up never double-count!
    if (/チャージ|残高追加|オートチャージ/.test(txType)) {
      skippedCharges += 1;
      skippedChargeAmount += (inAmt || outAmt);
      continue;
    }

    // 2. Summarize point/cashback grants & point expirations/cancellations separately
    if (/ポイント、残高の獲得|ポイント付与|ボーナス付与|キャッシュバック|還元/.test(txType)) {
      pointsCount += 1;
      pointsEarned += (inAmt || outAmt);
      continue;
    }
    if (/ポイント、残高の取消|期間限定ポイントの期限切れ|ポイント失効/.test(txType)) {
      skippedOther += 1;
      continue;
    }

    // 3. Expense / payment / bill payment / P2P sent
    if (outAmt > 0 && /支払い|支払|請求書|送った金額|送る|出金|引き落とし/.test(txType)) {
      const kind = /請求書/.test(txType)
        ? 'bill_payment'
        : (/送った|送る/.test(txType) ? 'transfer_out' : 'debit');
      transactions.push({
        bank: 'paypay',
        kind,
        dir: -1,
        at,
        amount: outAmt,
        merchant,
        method,
        txType,
        txNo,
        externalId: txNo ? `paypay:${txNo}:out` : `paypay:${at}:-${outAmt}:${merchant.slice(0, 16)}`,
      });
      continue;
    }

    // 4. Refund / P2P received
    if (inAmt > 0 && /返金|受け取った金額|受け取り|受取|キャンセル/.test(txType)) {
      transactions.push({
        bank: 'paypay',
        kind: /返金|キャンセル/.test(txType) ? 'refund' : 'credit',
        dir: 1,
        at,
        amount: inAmt,
        merchant,
        method,
        txType,
        txNo,
        externalId: txNo ? `paypay:${txNo}:in` : `paypay:${at}:+${inAmt}:${merchant.slice(0, 16)}`,
      });
      continue;
    }

    // Fallback: any other non-zero outflow
    if (outAmt > 0) {
      transactions.push({
        bank: 'paypay',
        kind: 'debit',
        dir: -1,
        at,
        amount: outAmt,
        merchant,
        method,
        txType,
        txNo,
        externalId: txNo ? `paypay:${txNo}:out` : `paypay:${at}:-${outAmt}:${merchant.slice(0, 16)}`,
      });
    } else {
      skippedOther += 1;
    }
  }

  return {
    ok: true,
    transactions,
    stats: {
      parsedCount: transactions.length,
      skippedCharges,
      skippedChargeAmount,
      pointsCount,
      pointsEarned,
      skippedOther,
    },
  };
}

module.exports = {
  parsePayPayCsvBuffer,
  isPayPayCsvText,
  decodeCsvBuffer,
  normalizePayPayDate,
};
