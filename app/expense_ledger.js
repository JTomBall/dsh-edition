/* ===========================================================================
 * 大肥鱼桌宠 —— 多银行双账本、邮箱实时自动记账 & 银行明细 PDF 自动对账引擎
 * (expense_ledger.js)
 * ---------------------------------------------------------------------------
 * 核心能力（零外部 npm 依赖，Windows / Mac mini 双端原生运行）：
 *   1. MUFG（三菱UFJ銀行）与 SMBC（三井住友銀行）严格分账管理与残高快照历史
 *   2. 邮件探针 0-Token 实时自动记账（MUFG-JCB 扣款/负金额退款冲正 + SMBC 出入金通知）
 *   3. 纯本地银行明细 PDF 文本提取与自动平账对账：
 *      - macOS 优先走系统内置 PDFKit (JXA osascript)，Windows/通用走纯 JS FlateDecode +
 *        Embedded ToUnicode / Adobe-Japan1-UCS2 CMap 解析器（毫秒级无外网依赖）
 *      - 自动按连续残高差值精确判定每笔入账/出账（100% 规避双栏列识别错位）
 *      - 自动叠加未入账的近期刷卡邮件，校验与最新实报残高的差额（目标 DIFF = ¥0）
 *   4. 生活化口语解析（记录残高 / 查余额 / 本月消费汇总 / 商户与退款核验 / 手动记一笔）
 *   5. 参谋与 /chat 实时账本情报快照注入（杜绝大模型编造余额或流水）
 * =========================================================================== */
'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { parsePayPayCsvBuffer, isPayPayCsvText, decodeCsvBuffer } = require('./paypay_csv');
const os = require('os');
const { execFileSync } = require('child_process');

let _adobeJapan1Map = null;

function loadAdobeJapan1Map() {
  if (_adobeJapan1Map) return _adobeJapan1Map;
  const map = new Map();
  // Standard ASCII CIDs 1..95 -> 0x20..0x7E
  for (let cid = 1; cid <= 95; cid++) {
    map.set(cid, String.fromCharCode(cid + 31));
  }
  const gzPaths = [
    path.join(__dirname, 'vendor', 'adobe-japan1-ucs2.json.gz'),
    path.join(__dirname, '..', 'app', 'vendor', 'adobe-japan1-ucs2.json.gz'),
  ];
  for (const p of gzPaths) {
    try {
      if (fs.existsSync(p)) {
        const raw = zlib.gunzipSync(fs.readFileSync(p)).toString('utf8');
        const parsed = JSON.parse(raw);
        for (const [start, end, uniStart] of (parsed.r || [])) {
          for (let cid = start; cid <= end; cid++) {
            const cp = uniStart + (cid - start);
            if (cp >= 0 && cp <= 0x10ffff) map.set(cid, String.fromCodePoint(cp));
          }
        }
        for (const [cid, uni] of (parsed.c || [])) {
          if (uni >= 0 && uni <= 0x10ffff) map.set(cid, String.fromCodePoint(uni));
        }
        break;
      }
    } catch {}
  }
  _adobeJapan1Map = map;
  return map;
}

function parseToUnicodeCmap(cmapText) {
  const map = new Map();
  const s = String(cmapText || '');
  for (const blk of s.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const m of blk[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)) {
      const code = parseInt(m[1], 16);
      const hex = m[2];
      let str = '';
      for (let i = 0; i + 4 <= hex.length; i += 4) {
        str += String.fromCharCode(parseInt(hex.slice(i, i + 4), 16));
      }
      if (str) map.set(code, str);
    }
  }
  for (const blk of s.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    for (const m of blk[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)) {
      const start = parseInt(m[1], 16);
      const end = parseInt(m[2], 16);
      const uniStart = parseInt(m[3], 16);
      for (let c = start; c <= end; c++) {
        map.set(c, String.fromCodePoint(uniStart + (c - start)));
      }
    }
  }
  return map;
}

function decodePdfLiteralString(raw) {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === '\\' && i + 1 < raw.length) {
      const nxt = raw[++i];
      if (nxt === 'n') out += '\n';
      else if (nxt === 'r') out += '\r';
      else if (nxt === 't') out += '\t';
      else if (nxt === 'b') out += '\b';
      else if (nxt === 'f') out += '\f';
      else if (/[0-7]/.test(nxt)) {
        let oct = nxt;
        for (let k = 0; k < 2 && i + 1 < raw.length && /[0-7]/.test(raw[i + 1]); k++) {
          oct += raw[++i];
        }
        out += String.fromCharCode(parseInt(oct, 8));
      } else {
        out += nxt;
      }
    } else {
      out += ch;
    }
  }
  return out;
}

function decodeHexToken(hexStr, charMap, preferTwoByte) {
  const clean = String(hexStr || '').replace(/\s+/g, '');
  if (!clean) return '';
  let out = '';
  const step = preferTwoByte && clean.length >= 4 && clean.length % 4 === 0 ? 4 : 2;
  for (let i = 0; i + step <= clean.length; i += step) {
    const code = parseInt(clean.slice(i, i + step), 16);
    if (charMap && charMap.has(code)) {
      out += charMap.get(code);
    } else if (step === 2 && code >= 0x20 && code <= 0x7e) {
      out += String.fromCharCode(code);
    } else if (step === 4 && code >= 0x20 && code <= 0xfffd) {
      out += String.fromCharCode(code);
    }
  }
  return out;
}

function extractPdfTextPureJs(buffer) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  const latin = buf.toString('latin1');
  const isAdobeJapan1 = /\/Ordering\s*\(\s*Japan1\s*\)/i.test(latin);
  const globalCmap = new Map();

  // Pass 1: Collect FlateDecode & raw streams
  const streamRe = /stream\r?\n([\s\S]*?)\r?\n?endstream/g;
  const decodedStreams = [];
  let sm;
  while ((sm = streamRe.exec(latin)) !== null) {
    const raw = Buffer.from(sm[1], 'latin1');
    let text = '';
    try {
      text = zlib.inflateSync(raw).toString('latin1');
    } catch {
      try {
        text = zlib.inflateRawSync(raw).toString('latin1');
      } catch {
        text = raw.toString('latin1');
      }
    }
    if (/beginbfchar|beginbfrange/.test(text)) {
      const cm = parseToUnicodeCmap(text);
      for (const [k, v] of cm.entries()) globalCmap.set(k, v);
    }
    if (/\bBT\b/.test(text) && /\bET\b/.test(text)) {
      decodedStreams.push(text);
    }
  }

  let charMap = globalCmap;
  if (charMap.size === 0 && isAdobeJapan1) {
    charMap = loadAdobeJapan1Map();
  }
  const preferTwoByte = isAdobeJapan1 || charMap.size > 256;

  const lines = [];
  for (const streamTxt of decodedStreams) {
    for (const btM of streamTxt.matchAll(/\bBT\b([\s\S]*?)\bET\b/g)) {
      const blk = btM[1];
      let chunk = '';
      // Match [...] TJ or <hex> Tj or (lit) Tj in order
      const opRe = /\[([^\]]*)\]\s*TJ|<([0-9A-Fa-f\s]+)>\s*Tj|\(((?:\\.|[^\\)])*)\)\s*Tj/g;
      let op;
      while ((op = opRe.exec(blk)) !== null) {
        if (op[1] !== undefined) {
          const arrStr = op[1];
          const itemRe = /<([0-9A-Fa-f\s]+)>|\(((?:\\.|[^\\)])*)\)/g;
          let it;
          while ((it = itemRe.exec(arrStr)) !== null) {
            if (it[1] !== undefined) chunk += decodeHexToken(it[1], charMap, preferTwoByte);
            else if (it[2] !== undefined) chunk += decodePdfLiteralString(it[2]);
          }
        } else if (op[2] !== undefined) {
          chunk += decodeHexToken(op[2], charMap, preferTwoByte);
        } else if (op[3] !== undefined) {
          chunk += decodePdfLiteralString(op[3]);
        }
      }
      const cleaned = chunk.replace(/\s+/g, ' ').trim();
      if (cleaned) lines.push(cleaned);
    }
  }
  return lines.join('\n');
}

function extractTextFromPdfBuffer(buffer) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  // Tier 1: On macOS, native PDFKit via JXA decodes every PDF font & encoding with 100% fidelity
  if (process.platform === 'darwin') {
    let tmpFile = '';
    try {
      tmpFile = path.join(os.tmpdir(), `fishpet-pdf-${Date.now()}-${Math.random().toString(16).slice(2, 8)}.pdf`);
      fs.writeFileSync(tmpFile, buf);
      const jxa = [
        'ObjC.import("Foundation");',
        'ObjC.import("PDFKit");',
        `var u = $.NSURL.fileURLWithPath(${JSON.stringify(tmpFile)});`,
        'var doc = $.PDFDocument.alloc.initWithURL(u);',
        'if (doc && !doc.isNil()) { var s = doc.string; if (s && !s.isNil()) console.log(ObjC.unwrap(s)); }',
      ].join(' ');
      const out = execFileSync('osascript', ['-l', 'JavaScript', '-e', jxa], {
        encoding: 'utf8',
        timeout: 15000,
        maxBuffer: 8 * 1024 * 1024,
      });
      if (out && out.trim().length > 20) return out.trim();
    } catch {} finally {
      if (tmpFile) { try { fs.unlinkSync(tmpFile); } catch {} }
    }
  }

  // Tier 2: Pure Node.js PDF stream + ToUnicode / Adobe-Japan1-UCS2 extractor (zero dependencies)
  return extractPdfTextPureJs(buf);
}

// ---------------- Formatting & Normalization Helpers ----------------
function pad2(n) {
  return String(n).padStart(2, '0');
}

function formatJpy(amount, { signed = false } = {}) {
  const n = Math.round(Number(amount) || 0);
  const abs = Math.abs(n).toLocaleString('en-US');
  if (signed) return `${n >= 0 ? '+' : '-'}¥${abs}`;
  return `${n < 0 ? '-' : ''}¥${abs}`;
}

function toHalfWidth(str) {
  return String(str || '')
    .replace(/[！-～]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/　/g, ' ');
}

function normalizeBankId(raw) {
  const s = toHalfWidth(String(raw || '')).toLowerCase().trim();
  if (/mufg|ufj|三菱|jcbデビット|eco通帳/i.test(s)) return 'mufg';
  if (/smbc|三井住友|住友|olive|オリーブ|vpass/i.test(s)) return 'smbc';
  if (/paypay|ペイペイ/i.test(s)) return 'paypay';
  return '';
}

function bankDisplayName(bankId) {
  if (bankId === 'mufg') return '三菱UFJ銀行 (MUFG)';
  if (bankId === 'smbc') return '三井住友銀行 (SMBC)';
  if (bankId === 'paypay') return 'PayPay（残高/クレジット）';
  return bankId || '未知账户';
}

function classifyMerchant(merchant, kind = 'debit') {
  const m = toHalfWidth(String(merchant || ''));
  if (kind === 'refund') return '↩️ 退款冲正';
  if (kind === 'transfer_out') return '🤝 个人转账/AA分账';
  if (kind === 'bill_payment') return '🧾 公共料金/账单税费';
  if (/メルペイ|ペイペイ|paypay|ラクテンカ|rakuten\s*card|クレジット/i.test(m)) return '📱 电子支付/账单还款';
  if (/国民年金|年金|市役所|区役所|水道|ガス|電力|電気|税金|健康保険/i.test(m)) return '🏛 社保/税费/水电燃气';
  if (/トシサイセイ|UR都市|家賃|管理費/i.test(m)) return '🏠 房租/居住';
  if (/ウニードス|ウニ-ドス|自動車学校|教習|大原/i.test(m)) return '🚗 驾校/学费/考试';
  if (/eスマート|イ-スマ-ト|証券|カブコム|sbi/i.test(m)) return '📈 证券投资';
  if (/整骨院|病院|クリニック|薬局|歯科|医院|医療/i.test(m)) return '🏥 医疗/整骨/医药';
  if (/ホテル|旅館|アパ|ルートイン|東横|プラザホテル|airline|ana|jal/i.test(m)) return '🏨 酒店/旅行住宿';
  if (/アツプルジヤパン|アップル|apple\s*store|ビツクカメラ|ビックカメラ|ヨドバシ|シヤオミ|サンワ|ジヤンパラ|じゃんぱら|corsair|mac\s*mini|nintendo|任天堂/i.test(m)) return '💻 数码/电脑/大件家电';
  if (/アツプルドツト|apple\.com|icloud|netflix|ネツトフリツクス|spotify|openai|deepseek|google/i.test(m)) return '📱 订阅/应用服务';
  if (/カイガイ|海外利用/i.test(m)) return '🌐 海外外币刷卡';
  if (/アマゾン|amazon|ラクテン|楽天|ネルカ|ベンリセイカツ|デンデン|ベルツリ|ニユ-ワン|ヒストリア|ザツカ|ニトリ|無印|ダイソー|セリア|キャンドゥ|ドンキ|ローソンストア|ロフト|ハンズ/i.test(m)) return '🛒 网购/家居日用';
  if (/セブン|ローソン|ロ-ソン|ファミマ|ファミリーマート|ヤオコー|マルエツ|イオン|業務スーパー|タイラヤ|マツヤ|松屋|すき家|吉野家|サイゼ|ガスト|ソバ|焼肉|ラーメン|menya|ドーナツ|ハンバーグ|オムライス|キッチン|居酒屋|カフェ|スタバ|マクド|バーガー|寿司|すし|うどん|そば|サンドラツグ|マツモトキヨシ|ウエルシア|ドラッグ|スーパー|飲食|shisha|バー|午饭|晚饭|早饭|外卖|吃饭/i.test(m)) return '🍱 餐饮/超市/便利店/药妆';
  if (/パスモ|pasmo|suica|スイカ|トウホクドウ|高速|jr|電車|タクシー|go\)|交通|バス/i.test(m)) return '🚃 交通出行/打车';
  if (/atm|セブンギンコウ|mics|手数料/i.test(m)) return '💵 ATM现金/手续费';
  if (/外為送金|送金|振込/i.test(m)) return '🏦 银行转账/汇款';
  return '📌 其他';
}

// ---------------- MUFG / SMBC PDF Statement Parser ----------------
function parseMufgEcoStatementText(rawText) {
  const norm = toHalfWidth(String(rawText || '').replace(/\r/g, ''));
  const lines = norm.split('\n').map((l) => l.trim()).filter(Boolean);

  // Detect bank & snapshot metadata
  let bank = 'mufg';
  if (/三井住友|SMBC/i.test(norm) && !/三菱UFJ|Eco通帳/i.test(norm)) bank = 'smbc';

  const asOfM = norm.match(/(\d{4})年\s*(\d{1,2})月\s*(\d{1,2})日\s*(\d{1,2})時\s*(\d{1,2})分現在/);
  const asOf = asOfM
    ? `${asOfM[1]}-${pad2(asOfM[2])}-${pad2(asOfM[3])} ${pad2(asOfM[4])}:${pad2(asOfM[5])}`
    : '';
  const periodM = norm.match(/照会期間\s*(\d{4}年\d{1,2}月\d{1,2}日)\s*[～~-]\s*(\d{4}年\d{1,2}月\d{1,2}日)/);
  const period = periodM ? `${periodM[1]}～${periodM[2]}` : '';
  const footerBalM = norm.match(/お預り金額合計[:：\s]*([\d,]+)\s*円/);
  const footerDepositTotal = footerBalM ? Number(footerBalM[1].replace(/,/g, '')) : null;

  // Token-stream parser: works identically on PDFKit output AND pure-JS BT-block output
  const skipLineRe = /^(?:Eco通帳|日付\s*お支払い|お名前|店番|科目|照会期間|絞り込み|Eco通帳申込|金融機関|[^\s]+支店|お預り金額合計|通帳コピー|不要な部分|Copyright|\d+\s*\/\s*\d+$|普通\s*\d+)/i;

  // Clean token stream excluding header/footer metadata blocks
  const cleanTokens = [];
  let skipMeta = 0;
  for (const ln of lines) {
    if (/お預り金額合計|通帳コピー|Copyright/i.test(ln)) break;
    if (/^お名前（カナ）|^お名前\(カナ\)/.test(ln)) { skipMeta = 14; continue; }
    if (skipMeta > 0) {
      if (/^\d{4}年$/.test(ln) || /^\d{1,2}月\d{1,2}日/.test(ln)) { skipMeta = 0; }
      else { skipMeta--; continue; }
    }
    if (skipLineRe.test(ln)) continue;
    cleanTokens.push(ln);
  }

  const joined = cleanTokens.join('\n');
  // Parse transactions sequentially:
  // Each row starts with (\d{4})年\s*(\d{1,2})月(\d{1,2})日
  // Wait: across page breaks, "2026年" can appear right before metadata or on previous page, and "11月30日" at top of next page.
  // So we track currentYear and split at every (?:(\d{4})年\s*)?(\d{1,2})月(\d{1,2})日
  const rows = [];
  let currentYear = asOfM ? Number(asOfM[1]) : new Date().getFullYear();

  // Walk through cleanTokens building row chunks
  let curRow = null;
  const dateOnlyRe = /^(?:(\d{4})年\s*)?(\d{1,2})月(\d{1,2})日(.*)$/;
  const yearOnlyRe = /^(\d{4})年(?:\s+(.*))?$/;

  function flushRow() {
    if (!curRow) return;
    const body = curRow.parts.join(' ').replace(/\s+/g, ' ').trim();
    // Extract all "<num> 円" occurrences in this row: first is transaction amount, last is running balance
    const yenMatches = [...body.matchAll(/([\d,]+)\s*円/g)];
    if (yenMatches.length >= 2) {
      const amount = Number(yenMatches[0][1].replace(/,/g, ''));
      const balance = Number(yenMatches[yenMatches.length - 1][1].replace(/,/g, ''));
      // Remove first & last amount tokens to isolate transaction description
      const desc = body
        .replace(yenMatches[0][0], ' ')
        .replace(new RegExp(yenMatches[yenMatches.length - 1][0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*$'), ' ')
        .replace(/\s+/g, ' ')
        .trim();
      if (Number.isFinite(amount) && Number.isFinite(balance)) {
        rows.push({
          date: curRow.date,
          amount,
          balance,
          description: desc,
          dir: 0, // resolved accurately via running balance delta below
        });
      }
    }
    curRow = null;
  }

  let pendingYearText = '';
  for (let i = 0; i < cleanTokens.length; i++) {
    const ln = cleanTokens[i];
    const ym = ln.match(yearOnlyRe);
    if (ym && !/月\d{1,2}日/.test(ln)) {
      flushRow();
      currentYear = Number(ym[1]);
      pendingYearText = (ym[2] || '').trim();
      continue;
    }
    const dm = ln.match(dateOnlyRe);
    if (dm) {
      flushRow();
      if (dm[1]) currentYear = Number(dm[1]);
      const mm = Number(dm[2]);
      const dd = Number(dm[3]);
      if (mm >= 1 && mm <= 12 && dd >= 1 && dd <= 31) {
        curRow = {
          date: `${currentYear}-${pad2(mm)}-${pad2(dd)}`,
          parts: [],
        };
        if (pendingYearText) {
          curRow.parts.push(pendingYearText);
          pendingYearText = '';
        }
        if (dm[4] && dm[4].trim()) curRow.parts.push(dm[4].trim());
        continue;
      }
    }
    if (curRow) {
      curRow.parts.push(ln);
    }
  }
  flushRow();

  // Deduce exact direction (+1 inflow vs -1 outflow) using running balance mathematics!
  for (let i = 0; i < rows.length; i++) {
    if (i === 0) {
      // Heuristic for very first row (no prior balance): check deposit keywords
      rows[i].dir = /外為送金|入金|還元|利息|給料|キャッシュバック/i.test(rows[i].description) ? 1 : -1;
      continue;
    }
    const delta = rows[i].balance - rows[i - 1].balance;
    if (delta === rows[i].amount) {
      rows[i].dir = 1;
    } else if (delta === -rows[i].amount) {
      rows[i].dir = -1;
    } else {
      rows[i].dir = delta >= 0 ? 1 : -1;
    }
  }

  return {
    ok: rows.length > 0,
    bank,
    asOf,
    period,
    footerDepositTotal,
    rows,
    rawLineCount: lines.length,
  };
}

// ---------------- Email Transaction Parser (0-Token Auto-Ingest) ----------------
function parseBankEmailTransaction(msg) {
  if (!msg) return null;
  const from = String(msg.from || '').trim();
  const subj = String(msg.subject || '').trim();
  const text = toHalfWidth(String(msg.text || '').replace(/\r/g, ''));

  // 1. MUFG-JCB Debit instant notice (covers BOTH debits AND negative-amount refunds like -214,980円!)
  if (/jcbdebit\.bk\.mufg\.jp/i.test(from) || /三菱UFJ-JCBデビット.*ご利用のお知らせ/i.test(subj)) {
    const dtM = text.match(/【ご利用日時[^】]*】\s*(\d{4})年(\d{1,2})月(\d{1,2})日\s*(\d{1,2}):(\d{2})/);
    const amtM = text.match(/【ご利用金額】\s*([+-]?)\s*([\d,]+)\s*円/);
    const shopM = text.match(/【ご利用先】\s*([^\n]+)/);
    if (amtM) {
      const sign = amtM[1] === '-' ? 1 : -1; // Negative debit amount = REFUND (+1 inflow)
      const amount = Number(amtM[2].replace(/,/g, ''));
      const merchant = (shopM ? shopM[1] : 'MUFG-JCBデビット').trim();
      const at = dtM
        ? `${dtM[1]}-${pad2(dtM[2])}-${pad2(dtM[3])} ${pad2(dtM[4])}:${pad2(dtM[5])}`
        : (msg.date ? new Date(msg.date).toISOString().slice(0, 16).replace('T', ' ') : '');
      const kind = sign > 0 ? 'refund' : 'debit';
      return {
        bank: 'mufg',
        kind,
        dir: sign,
        at,
        amount,
        merchant,
        category: classifyMerchant(merchant, kind),
        uid: Number(msg.uid) || 0,
        source: '三菱UFJ-JCBデビット',
      };
    }
  }

  // 2. SMBC (三井住友銀行) withdrawal / transfer / debit notices
  if (/smbc\.co\.jp|vpass\.ne\.jp/i.test(from) || /三井住友銀行|SMBC/i.test(subj)) {
    const amtM = text.match(/(?:出金金額|お引落し?金額|ご利用金額|入金金額|振込金額|金額)[：:\s]*[¥￥]?\s*([\d,]+)\s*円/);
    if (amtM) {
      const amount = Number(amtM[1].replace(/,/g, ''));
      const isIn = /入金|お預入れ|振込入金|返金/.test(subj + ' ' + text.slice(0, 300));
      const dir = isIn ? 1 : -1;
      const merchM = text.match(/(?:お取引内容|ご利用先|振込先|引落先|摘要)[：:\s]*([^\n]{2,40})/);
      const merchant = (merchM ? merchM[1] : subj).trim();
      const dtM = text.match(/(\d{4})[年/-](\d{1,2})[月/-](\d{1,2})日?(?:\s*(\d{1,2}):(\d{2}))?/);
      const at = dtM
        ? `${dtM[1]}-${pad2(dtM[2])}-${pad2(dtM[3])} ${pad2(dtM[4] || 0)}:${pad2(dtM[5] || 0)}`
        : (msg.date ? new Date(msg.date).toISOString().slice(0, 16).replace('T', ' ') : '');
      const kind = isIn ? 'deposit' : 'withdrawal';
      return {
        bank: 'smbc',
        kind,
        dir,
        at,
        amount,
        merchant,
        category: classifyMerchant(merchant, kind),
        uid: Number(msg.uid) || 0,
        source: isIn ? 'SMBC 入金通知' : 'SMBC 口座出金',
      };
    }
  }

  return null;
}

// ---------------- Natural-Language Intent Parser for /chat ----------------
function parseExpenseLedgerChatIntent(rawText) {
  const s = toHalfWidth(String(rawText || '')).trim();
  if (!s || s.length > 180 || /^\//.test(s)) return null;

  // Exclude explicit DeepSeek / API balance queries so they route to deepseek_balance
  if (/(?:deepseek|dsh|api|token|模型|大肥鱼).*(?:余额|余額|剩多少钱|充值)/i.test(s)) return null;
  if (/(?:余额|余額|充值).*(?:deepseek|dsh|api)/i.test(s)) return null;
  // Exclude stock/ETF buy/sell or market queries
  if (/(?:mx225|gx225|1346|632a|1698|高配当|持仓|仓位|浮盈|锁盈|哨兵|止盈)/i.test(s)) return null;

  // 1. Record bank balance: "记录现在ufj残高588386円" / "SMBC残高20000" / "把MUFG余额记成588386"
  const balSetM = s.match(/^(?:请|帮我|麻烦)?(?:记录|记一下|更新|登记|设置|修正)?(?:一下)?(?:现在|当前|最新)?(?:的)?\s*(mufg|ufj|三菱(?:ufj)?|smbc|三井住友)\s*(?:银行|口座|账户|卡)?(?:的)?(?:残高|余额|余額|存款|还剩|剩)\s*(?:为|是|=|:|：|改为)?\s*[¥￥]?\s*([\d,]+(?:\.\d+)?)\s*(?:日元|円|元|块)?[。！!~～]*$/i);
  if (balSetM) {
    const bank = normalizeBankId(balSetM[1]);
    const amount = Number(balSetM[2].replace(/,/g, ''));
    if (bank && Number.isFinite(amount) && amount >= 0) {
      return { action: 'set_balance', bank, amount };
    }
  }

  // 2. Manual entry: "记一笔 MUFG 午饭 1200" / "记账 SMBC 转入 20000" / "记一笔消费 便利店 580"
  const addM = s.match(/^(?:请|帮我)?(?:记一笔|记账|记一下消费|记一下支出|记一下收入|手动记账)\s+([\s\S]+)$/i);
  if (addM) {
    const rest = addM[1].trim();
    const bank = normalizeBankId(rest) || 'mufg';
    const isIn = /(?:收入|入账|转入|入金|退款|收到|工资|发钱|\+)/.test(rest);
    const numM = rest.match(/[¥￥]?\s*([\d,]+(?:\.\d+)?)\s*(?:日元|円|元|块)?/);
    if (numM) {
      const amount = Number(numM[1].replace(/,/g, ''));
      const merchant = rest
        .replace(numM[0], ' ')
        .replace(/(?:mufg|ufj|三菱(?:ufj)?|smbc|三井住友|银行|收入|支出|消费|入账|出账|转入|转出|入金|出金|花了|付了)/gi, ' ')
        .replace(/\s+/g, ' ')
        .trim() || (isIn ? '手动入账' : '手动消费');
      if (Number.isFinite(amount) && amount > 0) {
        return { action: 'add_entry', bank, dir: isIn ? 1 : -1, amount, merchant };
      }
    }
  }

  // 3. Reconcile / reverse audit trigger: "开始反向理账" / "对一下账" / "帮我对账"
  if (/^(?:开始|帮我|请)?(?:反向)?(?:理账|对账|平账|核对账单|核账|算一下账)[吧呀呢哦~～!！。]*$/i.test(s)) {
    return { action: 'reconcile_status' };
  }

  // 4. Query recurring / pending bills: "还有什么账单" / "本月待付账单" / "年金转账什么时候"
  if (/(?:待付|未付|固定|每月)?账单|(?:年金|房租).*(?:转账|扣款|什么时候|几号)|(?:什么时候|几号).*(?:对账|交明细|传明细)/i.test(s)) {
    if (s.length <= 42 && !/写进|加进|提醒我/.test(s)) {
      return { action: 'bills' };
    }
  }

  // 5. Query specific merchant / refund / amount / date transaction:
  //    e.g. "じゃんぱら退款是不是只收到了一次？", "查一下Amazon 87677", "12月在亚马逊花了多少", "12/22海外款项是谁"
  const refundCheckM = s.match(/(?:查一下|看看|核对|确认)?([^\s，,。？?]{2,20}?)(?:的)?(?:退款|退回|冲正|取消|扣了几次|扣款|退了几次|是不是只收到了一次|到账了吗)/i);
  if (refundCheckM && !/快递|包裹|提醒|日程/.test(s)) {
    const q = refundCheckM[1]
      .replace(/^(?:请问|帮我|那个|这笔|上次|刚才|我|的)+/, '')
      .trim();
    if (q.length >= 2) {
      return { action: 'search', query: q, includeRefundFocus: /退|冲正|取消/.test(s) };
    }
  }

  const amtQueryM = s.match(/(?:查|找|搜|看看|问一下).{0,10}(?:订单|账单|消费|扣款|款项|明细|交易).{0,10}(\d{3,7})|(\d{4,7})\s*(?:日元|円|元)?(?:的)?(?:订单|扣款|消费|账单|是谁|买的什么)/i);
  if (amtQueryM) {
    const amt = Number(amtQueryM[1] || amtQueryM[2]);
    if (Number.isFinite(amt) && amt >= 100) {
      return { action: 'search', amount: amt, query: String(amt) };
    }
  }

  const shopSpendM = s.match(/(?:这个月|本月|上个月|\d{1,2}月|最近)?\s*在\s*([A-Za-z0-9\u3040-\u30ff\u4e00-\u9fa5]{2,16})\s*(?:花了|消费了|买了|扣了)多少(?:钱|日元|円)?[？?。]*$/i);
  if (shopSpendM && !/时间|多久|几个|几件/.test(s) && !/^(?:这个月|本月|上个月|最近|今天|昨天|\d{1,2}月)$/.test(shopSpendM[1].trim())) {
    return { action: 'search', query: shopSpendM[1].trim() };
  }

  // 6. Query bank balance / ledger summary / monthly spending:
  //    "看看账本" / "查一下MUFG余额" / "银行卡余额" / "这个月花了多少钱" / "12月消费汇总" / "MUFG明细" / "SMBC消费记录"
  const bankSpecific = normalizeBankId(s);
  if (bankSpecific && /(?:残高|余额|余額|账本|账单|明细|流水|消费|支出|花了多少|记录|还剩|剩多少)/i.test(s) && s.length <= 42) {
    if (/(?:明细|流水|最近|记录)/.test(s)) {
      return { action: 'recent', bank: bankSpecific };
    }
    return { action: 'summary', bank: bankSpecific };
  }

  if (/^(?:帮我|请|麻烦)?(?:看看|查一下|查看|统计一下|算一下|报一下)?(?:我的|现在的?|这个月|本月|上个月|最近|1[0-2]月|[1-9]月)?(?:的)?(?:账本|记账本|银行卡?余额|账户余额|残高|消费汇总|花销|开销|支出|账单汇总|花了多少钱|消费情况|支出明细|财务状况)[吗呢呀吧？?。]*$/i.test(s)) {
    const mMatch = s.match(/(\d{1,2})月/);
    return {
      action: 'summary',
      bank: '',
      monthHint: mMatch ? Number(mMatch[1]) : (/上个月/.test(s) ? 'prev' : 'current'),
    };
  }

  return null;
}

// ---------------- ExpenseLedger Service Class ----------------
class ExpenseLedger {
  constructor(options = {}) {
    this.dataFile = String(options.dataFile || '').trim();
    this.log = typeof options.log === 'function' ? options.log : () => {};
    this.data = this._createDefault();
    this.lastMtimeMs = 0;
    this.load();
  }

  _createDefault() {
    return {
      version: 1,
      updatedAt: Date.now(),
      accounts: {
        mufg: {
          label: '三菱UFJ銀行 (MUFG)',
          currency: 'JPY',
          balance: null,
          balanceUpdatedAt: '',
          balanceHistory: [],
        },
        smbc: {
          label: '三井住友銀行 / SMBC',
          currency: 'JPY',
          balance: null,
          balanceUpdatedAt: '',
          balanceHistory: [],
        },
        paypay: {
          label: 'PayPay（残高/クレジット）',
          currency: 'JPY',
          balance: null,
          balanceUpdatedAt: '',
          balanceHistory: [],
        },
      },
      entries: [],
      recurringBills: [],
      resolvedFlags: {},
      verifiedDec2026Statement: null,
      verifiedStatements: [],
    };
  }

  load() {
    if (!this.dataFile) return;
    try {
      if (!fs.existsSync(this.dataFile)) return;
      const st = fs.statSync(this.dataFile);
      this.lastMtimeMs = st.mtimeMs;
      const parsed = JSON.parse(fs.readFileSync(this.dataFile, 'utf8').replace(/^\uFEFF/, ''));
      if (parsed && typeof parsed === 'object') {
        const def = this._createDefault();
        this.data = {
          ...def,
          ...parsed,
          accounts: {
            mufg: { ...def.accounts.mufg, ...((parsed.accounts && parsed.accounts.mufg) || {}) },
            smbc: { ...def.accounts.smbc, ...((parsed.accounts && parsed.accounts.smbc) || {}) },
            paypay: { ...def.accounts.paypay, ...((parsed.accounts && parsed.accounts.paypay) || {}) },
          },
          entries: Array.isArray(parsed.entries) ? parsed.entries : [],
          recurringBills: Array.isArray(parsed.recurringBills) ? parsed.recurringBills : [],
          verifiedStatements: Array.isArray(parsed.verifiedStatements) ? parsed.verifiedStatements : [],
        };
      }
    } catch (e) {
      this.log('expense-ledger load err: ' + ((e && e.message) || e));
    }
  }

  reloadIfDiskChanged() {
    if (!this.dataFile) return;
    try {
      if (!fs.existsSync(this.dataFile)) return;
      const st = fs.statSync(this.dataFile);
      if (st.mtimeMs > this.lastMtimeMs + 10) {
        this.load();
      }
    } catch {}
  }

  save() {
    if (!this.dataFile) return false;
    try {
      this.data.updatedAt = Date.now();
      fs.mkdirSync(path.dirname(this.dataFile), { recursive: true });
      fs.writeFileSync(this.dataFile, JSON.stringify(this.data, null, 2) + '\n', 'utf8');
      this.lastMtimeMs = fs.statSync(this.dataFile).mtimeMs;
      return true;
    } catch (e) {
      this.log('expense-ledger save err: ' + ((e && e.message) || e));
      return false;
    }
  }

  setBalance(bankRaw, amount, note = '手动更新残高') {
    this.reloadIfDiskChanged();
    const bank = normalizeBankId(bankRaw);
    if (!bank) return { ok: false, error: '请指定银行账户（MUFG 或 SMBC）' };
    const val = Math.round(Number(amount));
    if (!Number.isFinite(val) || val < 0) return { ok: false, error: '金额无效' };
    const now = new Date();
    const iso = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}T${pad2(now.getHours())}:${pad2(now.getMinutes())}:${pad2(now.getSeconds())}+09:00`;
    const acc = this.data.accounts[bank];
    const prev = acc.balance;
    acc.balance = val;
    acc.balanceUpdatedAt = iso;
    if (!Array.isArray(acc.balanceHistory)) acc.balanceHistory = [];
    acc.balanceHistory.push({ at: iso, ts: now.getTime(), balance: val, note });
    if (acc.balanceHistory.length > 60) acc.balanceHistory = acc.balanceHistory.slice(-60);
    this.save();
    return {
      ok: true,
      bank,
      label: acc.label,
      prevBalance: prev,
      balance: val,
      diff: prev != null ? val - prev : null,
      at: iso,
    };
  }

  addEntry(entry) {
    this.reloadIfDiskChanged();
    if (!entry || !Number.isFinite(Number(entry.amount)) || Number(entry.amount) <= 0) {
      return { ok: false, error: '金额无效' };
    }
    const bank = normalizeBankId(entry.bank) || 'mufg';
    const dir = Number(entry.dir) >= 0 ? 1 : -1;
    const amount = Math.round(Number(entry.amount));
    const merchant = String(entry.merchant || '未命名交易').trim();
    const now = new Date();
    const at = String(entry.at || `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())} ${pad2(now.getHours())}:${pad2(now.getMinutes())}`).trim();
    const uid = Number(entry.uid) || 0;

    // Strict dedup: match by uid (if >0) OR (bank + at + amount + dir + merchant)
    const exists = this.data.entries.find((e) => (
      (uid > 0 && Number(e.uid) === uid && e.bank === bank)
      || (e.bank === bank && e.at === at && Number(e.amount) === amount && Number(e.dir) === dir && String(e.merchant || '') === merchant)
    ));
    if (exists) {
      return { ok: true, duplicate: true, entry: exists };
    }

    const rec = {
      id: 'tx_' + Date.now().toString(36) + '_' + Math.random().toString(16).slice(2, 6),
      bank,
      kind: entry.kind || (dir > 0 ? 'deposit' : 'debit'),
      dir,
      at,
      amount,
      merchant,
      category: entry.category || classifyMerchant(merchant, entry.kind || (dir > 0 ? 'deposit' : 'debit')),
      uid,
      source: entry.source || 'manual',
    };
    this.data.entries.push(rec);
    // Keep sorted chronologically
    this.data.entries.sort((a, b) => String(a.at || '').localeCompare(String(b.at || '')));
    if (this.data.entries.length > 1500) {
      this.data.entries = this.data.entries.slice(-1500);
    }
    this.save();
    return { ok: true, duplicate: false, entry: rec };
  }

  ingestEmailMessage(msg) {
    const parsed = parseBankEmailTransaction(msg);
    if (!parsed) return null;
    const res = this.addEntry(parsed);
    if (res && res.ok && !res.duplicate) {
      this.log(`expense-ledger auto-ingested [${parsed.bank}] ${parsed.dir > 0 ? '+' : '-'}${parsed.amount} ${parsed.merchant}`);
    }
    return res;
  }

  reconcileBankPdfBuffer(buffer, opts = {}) {
    this.reloadIfDiskChanged();
    const rawText = extractTextFromPdfBuffer(buffer);
    if (!rawText || rawText.trim().length < 30) {
      return { ok: false, error: '未能从该 PDF 提取到有效文字内容（可能是纯扫描图片 PDF）' };
    }
    const parsed = parseMufgEcoStatementText(rawText);
    if (!parsed.ok || !parsed.rows.length) {
      return { ok: false, error: '未识别出银行入出金明细表格行（目前原生支持 MUFG Eco通帳 / SMBC 明细 PDF）' };
    }

    const bank = normalizeBankId(opts.bank) || parsed.bank || 'mufg';
    const rows = parsed.rows;
    const lastRow = rows[rows.length - 1];
    const postedEndBalance = lastRow.balance;
    const latestDate = lastRow.date; // YYYY-MM-DD

    // Determine target month (month of latest row)
    const targetMonth = latestDate.slice(0, 7); // YYYY-MM
    const monthRows = rows.filter((r) => r.date.startsWith(targetMonth));
    const priorRows = rows.filter((r) => r.date < `${targetMonth}-01`);
    const openingBalance = priorRows.length
      ? priorRows[priorRows.length - 1].balance
      : (monthRows.length ? (monthRows[0].balance - monthRows[0].dir * monthRows[0].amount) : 0);

    let totalInflow = 0;
    let totalOutflow = 0;
    const refunds = [];
    const byCategory = {};
    for (const r of monthRows) {
      if (r.dir > 0) {
        totalInflow += r.amount;
        if (/デビット|ジヤンパラ|返金|取消/i.test(r.description)) {
          refunds.push(r);
        }
      } else {
        totalOutflow += r.amount;
        const cat = classifyMerchant(r.description, 'debit');
        byCategory[cat] = (byCategory[cat] || 0) + r.amount;
      }
    }

    // Cross-match unposted email authorizations on/after latestDate for this bank
    // Specifically: find email entries for `bank` on latestDate (or later) that are NOT yet posted in PDF rows
    const postedCounts = new Map();
    for (const r of rows.filter((x) => x.date >= latestDate && x.dir < 0)) {
      const k = `${r.date}|${r.amount}`;
      postedCounts.set(k, (postedCounts.get(k) || 0) + 1);
    }
    const usedCounts = new Map();
    const unpostedDebits = [];
    for (const e of this.data.entries) {
      if (e.bank !== bank || Number(e.dir) >= 0 || Number(e.amount) <= 0) continue;
      const eDate = String(e.at || '').slice(0, 10);
      if (!eDate || eDate < latestDate) continue;
      const k = `${eDate}|${Number(e.amount)}`;
      const seen = usedCounts.get(k) || 0;
      const postedN = postedCounts.get(k) || 0;
      if (seen < postedN) {
        usedCounts.set(k, seen + 1);
      } else {
        unpostedDebits.push({
          date: e.at,
          amount: Number(e.amount),
          label: e.merchant,
        });
      }
    }
    const unpostedSum = unpostedDebits.reduce((acc, x) => acc + x.amount, 0);
    const expectedAvailableBalance = postedEndBalance - unpostedSum;

    const reportedBal = opts.reportedBalance != null
      ? Number(opts.reportedBalance)
      : (this.data.accounts[bank] && this.data.accounts[bank].balance);
    const diff = reportedBal != null && Number.isFinite(reportedBal)
      ? (reportedBal - expectedAvailableBalance)
      : null;

    const summary = {
      bank,
      fileName: String(opts.fileName || 'bank-statement.pdf'),
      asOf: parsed.asOf,
      period: parsed.period,
      targetMonth,
      rowCount: rows.length,
      monthRowCount: monthRows.length,
      openingBalance,
      totalInflow,
      totalOutflow,
      refunds: refunds.map((r) => ({ date: r.date, amount: r.amount, description: r.description })),
      postedEndBalance,
      unpostedDebits,
      unpostedSum,
      expectedAvailableBalance,
      reportedBalance: reportedBal,
      diff,
      footerDepositTotal: parsed.footerDepositTotal,
      byCategory,
      reconciledAt: new Date().toISOString(),
    };

    if (!Array.isArray(this.data.verifiedStatements)) this.data.verifiedStatements = [];
    this.data.verifiedStatements = [
      summary,
      ...this.data.verifiedStatements.filter((s) => !(s.bank === bank && s.targetMonth === targetMonth)),
    ].slice(0, 12);
    // Keep latest statement rows cached for instant merchant/refund search (last 120 rows)
    this.data.lastStatementRows = {
      ...(this.data.lastStatementRows || {}),
      [bank]: rows.slice(-120),
    };
    this.save();

    return { ok: true, summary, rows };
  }

  formatReconcileReport(res) {
    if (!res || !res.ok || !res.summary) {
      return `⚠️ 银行明细 PDF 对账失败：${(res && res.error) || '未知错误'}`;
    }
    const s = res.summary;
    const lines = [
      `🧾 ${bankDisplayName(s.bank)} 自动对账报告（${s.targetMonth}）`,
      `━━━━━━━━━━━━━━`,
      `• 明细范围：${s.period || s.targetMonth}（共解析 ${s.rowCount} 笔，当月 ${s.monthRowCount} 笔）`,
      `• 当月期初：${formatJpy(s.openingBalance)}`,
      `• 当月入账：${formatJpy(s.totalInflow, { signed: true })} ｜ 当月出账：${formatJpy(-s.totalOutflow, { signed: true })}`,
    ];
    if (s.refunds && s.refunds.length) {
      lines.push(`• ↩️ 已确认退款：${s.refunds.map((r) => `${r.date.slice(5)} ${r.description.slice(0, 18)} ${formatJpy(r.amount, { signed: true })}`).join('；')}`);
    }
    lines.push(`• 账面已入账残高：${formatJpy(s.postedEndBalance)}`);
    if (s.unpostedDebits.length) {
      lines.push(`• ⏳ 邮件已扣但未入账（${s.unpostedDebits.length} 笔，合计 ${formatJpy(-s.unpostedSum, { signed: true })}）：`);
      for (const u of s.unpostedDebits.slice(0, 6)) {
        lines.push(`   - ${u.date.slice(5)} ${u.label} ${formatJpy(-u.amount, { signed: true })}`);
      }
      lines.push(`• 推算当前可用残高：${formatJpy(s.expectedAvailableBalance)}`);
    }
    if (s.reportedBalance != null) {
      const verdict = s.diff === 0
        ? '✅ 严格平账（差额 ¥0，一分不差！）'
        : `⚠️ 与实报残高 ${formatJpy(s.reportedBalance)} 相差 ${formatJpy(s.diff, { signed: true })}（可能存在刚刷卡未收邮件或待结算项）`;
      lines.push(`• 对账结论：${verdict}`);
    }
    const cats = Object.entries(s.byCategory || {}).sort((a, b) => b[1] - a[1]).slice(0, 6);
    if (cats.length) {
      lines.push('\n📊 当月出账分类 Top：');
      for (const [k, v] of cats) {
        lines.push(`• ${k}：${formatJpy(v)}`);
      }
    }
    return lines.join('\n');
  }

  searchTransactions({ query = '', amount = null, bank = '' } = {}) {
    this.reloadIfDiskChanged();
    const q = toHalfWidth(String(query || '')).toLowerCase().trim();
    const amt = amount != null && Number.isFinite(Number(amount)) ? Math.round(Number(amount)) : null;

    // Build flexible aliases (e.g., じゃんぱら <-> ジヤンパラ <-> janpara, 亚马逊 <-> アマゾン <-> amazon)
    const terms = new Set();
    if (q) terms.add(q);
    if (/じゃんぱら|ジヤンパラ|janpara/i.test(q)) {
      terms.add('じゃんぱら'); terms.add('ジヤンパラ'); terms.add('janpara');
    }
    if (/亚马逊|アマゾン|amazon/i.test(q)) {
      terms.add('亚马逊'); terms.add('アマゾン'); terms.add('amazon');
    }
    if (/乐天|楽天|ラクテン|rakuten/i.test(q)) {
      terms.add('乐天'); terms.add('楽天'); terms.add('ラクテン'); terms.add('rakuten');
    }
    if (/苹果|apple|アツプル/i.test(q)) {
      terms.add('apple'); terms.add('アツプル'); terms.add('苹果');
    }
    if (/海外|外币|カイガイ/i.test(q)) {
      terms.add('海外'); terms.add('カイガイ');
    }

    const matchStr = (str) => {
      const low = toHalfWidth(String(str || '')).toLowerCase();
      for (const t of terms) {
        if (t && low.includes(t)) return true;
      }
      return false;
    };

    const emailHits = this.data.entries.filter((e) => {
      if (bank && e.bank !== bank) return false;
      if (amt != null && Math.round(Number(e.amount)) === amt) return true;
      return q ? matchStr(`${e.merchant} ${e.category} ${e.at} ${e.amount}`) : false;
    });

    const stmtHits = [];
    const lastRowsByBank = this.data.lastStatementRows || {};
    for (const [bId, rows] of Object.entries(lastRowsByBank)) {
      if (bank && bId !== bank) continue;
      for (const r of (Array.isArray(rows) ? rows : [])) {
        if (amt != null && Math.round(Number(r.amount)) === amt) {
          stmtHits.push({ bank: bId, ...r });
        } else if (q && matchStr(`${r.description} ${r.date} ${r.amount}`)) {
          stmtHits.push({ bank: bId, ...r });
        }
      }
    }

    return { query: q, amount: amt, emailHits, stmtHits };
  }

  formatSearchReply(res, { includeRefundFocus = false } = {}) {
    const { query, amount, emailHits, stmtHits } = res;
    const tag = query || (amount != null ? `¥${amount}` : '目标交易');
    if (!emailHits.length && !stmtHits.length) {
      return `🔍 本地双银行账本里没查到关于「${tag}」的记录哦～\n（如果要查还没导进来的明细，直接把最新的银行 PDF 传给我，我立刻自动平账核对！）`;
    }

    const lines = [`🔍 账本核查结果：「${tag}」`];
    if (stmtHits.length) {
      const ins = stmtHits.filter((r) => r.dir > 0);
      const outs = stmtHits.filter((r) => r.dir < 0);
      const inSum = ins.reduce((a, b) => a + b.amount, 0);
      const outSum = outs.reduce((a, b) => a + b.amount, 0);
      if (includeRefundFocus) {
        lines.push(`• 银行官方明细核对：共扣款 ${outs.length} 次（${formatJpy(-outSum, { signed: true })}），收到退款 ${ins.length} 次（${formatJpy(inSum, { signed: true })}），净差额 ${formatJpy(inSum - outSum, { signed: true })}`);
      } else {
        lines.push(`• 银行官方明细命中 ${stmtHits.length} 笔（出账 ${formatJpy(outSum)}${inSum ? ` / 入账 ${formatJpy(inSum)}` : ''}）：`);
      }
      for (const r of stmtHits.slice(-10)) {
        const sign = r.dir > 0 ? '+' : '-';
        lines.push(`  - [${r.bank.toUpperCase()}] ${r.date} ${sign}¥${r.amount.toLocaleString()}｜${r.description}`);
      }
    }
    if (emailHits.length) {
      const outs = emailHits.filter((e) => Number(e.dir) < 0);
      const ins = emailHits.filter((e) => Number(e.dir) > 0);
      lines.push(`\n• 邮件实时流水命中 ${emailHits.length} 笔（扣款 ${outs.length} 笔 ${formatJpy(outs.reduce((a, b) => a + b.amount, 0))}${ins.length ? ` / 退款入账 ${ins.length} 笔 ${formatJpy(ins.reduce((a, b) => a + b.amount, 0))}` : ''}）：`);
      for (const e of emailHits.slice(-10)) {
        const sign = Number(e.dir) > 0 ? '+' : '-';
        lines.push(`  - [${e.bank.toUpperCase()}] ${e.at} ${sign}¥${Number(e.amount).toLocaleString()}｜${e.merchant}`);
      }
    }
    return lines.join('\n');
  }

  formatSummaryText({ bank = '', monthHint = 'current' } = {}) {
    this.reloadIfDiskChanged();
    const now = new Date();
    let targetMonth = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}`;
    if (typeof monthHint === 'number' && monthHint >= 1 && monthHint <= 12) {
      const yr = monthHint > now.getMonth() + 1 ? now.getFullYear() - 1 : now.getFullYear();
      targetMonth = `${yr}-${pad2(monthHint)}`;
    } else if (monthHint === 'prev') {
      const prev = new Date(now.getFullYear(), now.getMonth() - 1, 1);
      targetMonth = `${prev.getFullYear()}-${pad2(prev.getMonth() + 1)}`;
    }

    const mufg = this.data.accounts.mufg || {};
    const smbc = this.data.accounts.smbc || {};
    const lines = [`💳 大肥鱼双银行账本总览（${targetMonth}）`, '━━━━━━━━━━━━━━'];

    if (!bank || bank === 'mufg') {
      const mEntries = this.data.entries.filter((e) => e.bank === 'mufg' && String(e.at || '').startsWith(targetMonth));
      const mOut = mEntries.filter((e) => Number(e.dir) < 0).reduce((a, b) => a + Number(b.amount || 0), 0);
      const mIn = mEntries.filter((e) => Number(e.dir) > 0).reduce((a, b) => a + Number(b.amount || 0), 0);
      lines.push(`🏦 三菱UFJ (MUFG)：残高 ${mufg.balance != null ? formatJpy(mufg.balance) : '未录入'}${mufg.balanceUpdatedAt ? `（${mufg.balanceUpdatedAt.slice(5, 16).replace('T', ' ')}）` : ''}`);
      lines.push(`   • 本月邮件刷卡记录：${mEntries.length} 笔｜支出 ${formatJpy(mOut)}${mIn ? `｜退款/入账 ${formatJpy(mIn, { signed: true })}` : ''}`);
    }
    if (!bank || bank === 'smbc') {
      const sEntries = this.data.entries.filter((e) => e.bank === 'smbc' && String(e.at || '').startsWith(targetMonth));
      const sOut = sEntries.filter((e) => Number(e.dir) < 0).reduce((a, b) => a + Number(b.amount || 0), 0);
      const sIn = sEntries.filter((e) => Number(e.dir) > 0).reduce((a, b) => a + Number(b.amount || 0), 0);
      lines.push(`🏦 三井住友 (SMBC)：残高 ${smbc.balance != null ? formatJpy(smbc.balance) : '未录入'}${smbc.balanceUpdatedAt ? `（${smbc.balanceUpdatedAt.slice(5, 16).replace('T', ' ')}）` : ''}`);
      lines.push(`   • 本月流水记录：${sEntries.length} 笔｜支出 ${formatJpy(sOut)}${sIn ? `｜入账 ${formatJpy(sIn, { signed: true })}` : ''}`);
    }

    if (!bank && mufg.balance != null && smbc.balance != null) {
      lines.push(`💰 两行合计现金残高：${formatJpy(mufg.balance + smbc.balance)}`);
    }

    // Verified statement snapshot if available
    const verified = (this.data.verifiedStatements || []).find((s) => (!bank || s.bank === bank) && s.targetMonth === targetMonth)
      || (targetMonth === '2026-12' && this.data.verifiedDec2026Statement ? this.data.verifiedDec2026Statement : null);
    if (verified) {
      const diffVal = verified.diff !== undefined ? verified.diff : verified.reconciliationDiffJpy;
      const diffStr = diffVal === 0 ? '✅ 已平账 (差额 ¥0)' : (diffVal != null ? `差额 ${formatJpy(diffVal, { signed: true })}` : '已核验');
      lines.push(`🧾 官方 PDF 对账状态：${diffStr}`);
      if (verified.buckets && !bank) {
        lines.push('\n📊 本月核心去向 Top 5：');
        for (const [k, v] of Object.entries(verified.buckets).slice(0, 5)) {
          lines.push(`• ${k}：${formatJpy(v)}`);
        }
      }
    } else {
      // Category breakdown from email entries
      const scoped = this.data.entries.filter((e) => (!bank || e.bank === bank) && Number(e.dir) < 0 && String(e.at || '').startsWith(targetMonth));
      const cats = {};
      for (const e of scoped) {
        const c = e.category || '📌 其他';
        cats[c] = (cats[c] || 0) + Number(e.amount || 0);
      }
      const topCats = Object.entries(cats).sort((a, b) => b[1] - a[1]).slice(0, 5);
      if (topCats.length) {
        lines.push('\n📊 本月刷卡分类 Top：');
        for (const [k, v] of topCats) lines.push(`• ${k}：${formatJpy(v)}`);
      }
    }

    lines.push('\n💡 随时直接发银行明细 PDF 即可自动平账；或说「记录MUFG残高 xxx」「查一下じゃんぱら退款」「记一笔 MUFG 午饭 1200」。');
    return lines.join('\n');
  }

  formatRecentEntriesText({ bank = '', limit = 12 } = {}) {
    this.reloadIfDiskChanged();
    const list = this.data.entries
      .filter((e) => !bank || e.bank === bank)
      .slice(-Math.max(1, Math.min(30, Number(limit) || 12)))
      .reverse();
    if (!list.length) {
      return `📜 ${bank ? bankDisplayName(bank) : '双银行'}暂无流水记录。`;
    }
    const lines = [`📜 最近 ${list.length} 笔流水（${bank ? bankDisplayName(bank) : 'MUFG + SMBC'}）：`];
    for (const e of list) {
      const sign = Number(e.dir) > 0 ? '+' : '-';
      lines.push(`• [${e.bank.toUpperCase()}] ${String(e.at || '').slice(5)} ${sign}¥${Number(e.amount).toLocaleString()}｜${e.merchant}`);
    }
    return lines.join('\n');
  }

  formatPendingBillsText() {
    this.reloadIfDiskChanged();
    const lines = ['📅 定期账单与对账排期：', '━━━━━━━━━━━━━━'];
    const todayStr = `${new Date().getFullYear()}-${pad2(new Date().getMonth() + 1)}-${pad2(new Date().getDate())}`;
    for (const b of (this.data.recurringBills || [])) {
      const next = (b.upcomingSchedule || []).find((x) => x.remindDate >= todayStr);
      lines.push(`• ${b.name}`);
      if (next) lines.push(`  下次提醒：${next.remindLabel} 10:00（扣款日 ${next.lastBizDay}，约 ${formatJpy(b.approxAmountJpy)}）`);
    }
    if (this.data.monthlyReconcileRule && Array.isArray(this.data.monthlyReconcileRule.upcomingDates)) {
      const nextRec = this.data.monthlyReconcileRule.upcomingDates.find((x) => x.date >= todayStr);
      if (nextRec) {
        lines.push(`• 🧾 月末账单对账：下次 ${nextRec.date} 21:00 提醒上传 MUFG / SMBC 明细 PDF + PayPay 取引履歴 CSV`);
      }
    }
    if (lines.length <= 2) {
      lines.push('暂无待办固定账单。');
    }
    return lines.join('\n');
  }

  importPayPayCsvBuffer(buffer, opts = {}) {
    this.reloadIfDiskChanged();
    const parsed = parsePayPayCsvBuffer(buffer);
    if (!parsed.ok) return parsed;

    const existingExt = new Set(
      (this.data.entries || [])
        .map((e) => String(e.externalId || '').trim())
        .filter(Boolean)
    );
    const existingFallback = new Set(
      (this.data.entries || [])
        .filter((e) => e.bank === 'paypay')
        .map((e) => `${e.at}|${e.dir}|${e.amount}|${e.merchant}`)
    );

    const added = [];
    let duplicateCount = 0;
    let totalSpend = 0;
    let totalRefund = 0;
    const catTotals = new Map();

    for (const tx of parsed.transactions) {
      const fbKey = `${tx.at}|${tx.dir}|${tx.amount}|${tx.merchant}`;
      if ((tx.externalId && existingExt.has(tx.externalId)) || existingFallback.has(fbKey)) {
        duplicateCount += 1;
        continue;
      }
      const category = classifyMerchant(tx.merchant, tx.kind);
      const entry = {
        bank: 'paypay',
        kind: tx.kind,
        dir: tx.dir,
        at: tx.at,
        amount: tx.amount,
        merchant: tx.merchant,
        category,
        method: tx.method || '',
        txType: tx.txType || '',
        externalId: tx.externalId,
        source: 'PayPay CSV',
        importedAt: new Date().toISOString(),
      };
      this.data.entries.push(entry);
      if (tx.externalId) existingExt.add(tx.externalId);
      existingFallback.add(fbKey);
      added.push(entry);
      if (tx.dir < 0) {
        totalSpend += tx.amount;
        catTotals.set(category, (catTotals.get(category) || 0) + tx.amount);
      } else {
        totalRefund += tx.amount;
      }
    }

    if (added.length) {
      this.data.entries.sort((a, b) => String(a.at || '').localeCompare(String(b.at || '')));
      this.data.updatedAt = Date.now();
      this.save();
    }

    const topCategories = [...catTotals.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6)
      .map(([category, amount]) => ({ category, amount }));

    return {
      ok: true,
      fileName: String(opts.fileName || 'paypay.csv'),
      addedCount: added.length,
      duplicateCount,
      totalSpend,
      totalRefund,
      topCategories,
      sampleAdded: added.slice(-5).reverse(),
      stats: parsed.stats,
    };
  }

  formatPayPayImportReport(res) {
    if (!res || !res.ok) {
      return `⚠️ PayPay CSV 导入失败：${(res && res.error) || '未知错误'}`;
    }
    const st = res.stats || {};
    const lines = [
      `💳 PayPay 取引履歴 CSV 导入完成！（${res.fileName}）`,
      `• 新增入账：${res.addedCount} 笔（支出 ¥${Number(res.totalSpend || 0).toLocaleString()}${res.totalRefund ? ` ｜ 返金/收款 +¥${Number(res.totalRefund).toLocaleString()}` : ''}）`,
      `• 自动去重跳过：${res.duplicateCount} 笔`,
    ];
    if (st.skippedCharges) {
      lines.push(`• 🛡️ 防双重记账已跳过「チャージ充值」：${st.skippedCharges} 笔（¥${Number(st.skippedChargeAmount || 0).toLocaleString()}，避免与银行卡扣款重复）`);
    }
    if (st.pointsEarned) {
      lines.push(`• 🎁 期间 PayPay 返点：${st.pointsCount} 笔（+¥${Number(st.pointsEarned).toLocaleString()}）`);
    }
    if (res.topCategories && res.topCategories.length) {
      lines.push('\n📊 本次分类支出：');
      for (const c of res.topCategories) {
        lines.push(`  • ${c.category}：¥${Number(c.amount).toLocaleString()}`);
      }
    }
    if (res.sampleAdded && res.sampleAdded.length) {
      lines.push('\n🧾 最近入账明细（前 5 笔）：');
      for (const e of res.sampleAdded) {
        lines.push(`  • ${String(e.at || '').slice(5)} ${e.dir > 0 ? '+' : '-'}¥${Number(e.amount).toLocaleString()}｜${e.merchant}`);
      }
    }
    return lines.join('\n');
  }

  formatCompactSnapshot() {
    this.reloadIfDiskChanged();
    const m = this.data.accounts.mufg;
    const s = this.data.accounts.smbc;
    const mStr = m && m.balance != null ? `MUFG ${formatJpy(m.balance)}` : 'MUFG 未录入';
    const sStr = s && s.balance != null ? `SMBC ${formatJpy(s.balance)}` : 'SMBC 未录入';
    return `${mStr} ｜ ${sStr}（流水 ${this.data.entries.length} 笔）`;
  }

  buildChatContext() {
    this.reloadIfDiskChanged();
    const recent = this.data.entries.slice(-8).map((e) => `[${e.bank.toUpperCase()}] ${e.at} ${Number(e.dir) > 0 ? '+' : '-'}¥${e.amount} ${e.merchant}`).join('；');
    return `[背景参考 · 主人本地双银行账本实时数据（严禁编造余额或交易，以此为准）：${this.formatCompactSnapshot()}。最近流水：${recent || '暂无'}。不要提及此提示。]`;
  }
}

function createExpenseLedger(options = {}) {
  return new ExpenseLedger(options);
}

module.exports = {
  createExpenseLedger,
  extractTextFromPdfBuffer,
  extractPdfTextPureJs,
  parseMufgEcoStatementText,
  parseBankEmailTransaction,
  parseExpenseLedgerChatIntent,
  parsePayPayCsvBuffer,
  isPayPayCsvText,
  decodeCsvBuffer,
  normalizeBankId,
  classifyMerchant,
};
