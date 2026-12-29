'use strict';

/**
 * Japanese Tax Accountant (税理士 · 簿記論 / 財務諸表論) ASR Homophone Fixer
 * & Pre-PDF Live Web-Search Terminology Verification Engine
 * -------------------------------------------------------------------------
 * 1. Deterministic Homophone Guardrail: Immediately fixes notorious Japanese
 *    Whisper ASR homophones (e.g. 全TB/全TV -> 前T/B, 5TB/5TV -> 後T/B,
 *    募金論 -> 簿記論, 生産表 -> 精算表, 環状復元 -> 勘定復元, 機種 -> 期首).
 * 2. Live Web-Search Fact-Check Gate: Before compiling notes/PDF, queries
 *    Japanese Wikipedia & DuckDuckGo for extracted abbreviations and accounting
 *    terms (with local JSON cache) so unverified or misheard terms are verified
 *    and corrected before rendering Markdown/HTML/PDF.
 */

const fs = require('node:fs');
const path = require('node:path');

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

// High-precision Japanese accounting ASR homophone corrections (order matters)
const DETERMINISTIC_RULES = [
  // Trial Balance abbreviations (ぜんTB -> 前T/B, ごTB -> 後T/B)
  [/全\s*T\s*\/?\s*B/gi, '前T/B'],
  [/全\s*T\s*\/?\s*V/gi, '前T/B'],
  [/全\s*ティービー/g, '前T/B'],
  [/前\s*T\s*\/?\s*V/gi, '前T/B'],
  [/前TB\b/g, '前T/B'],
  [/(?:5|５|五|ご)\s*T\s*\/?\s*[BV]/gi, '後T/B'],
  [/後TB\b/g, '後T/B'],
  // Financial statement abbreviations
  [/TLBS|ＴＬＢＳ/g, 'P/L・B/S'],
  [/BSPL|ＢＳＰＬ/g, 'B/S・P/L'],
  [/PLBS|ＰＬＢＳ/g, 'P/L・B/S'],
  // Subject & core book names
  [/募金論|牧論|簿記ろん/g, '簿記論'],
  [/財務諸評論|財務所表論|財表論/g, '財務諸表論'],
  [/決算整理前3票|決算整理前残高資産表/g, '決算整理前残高試算表'],
  [/決算整理後残高資産表/g, '決算整理後残高試算表'],
  [/残高資産表/g, '残高試算表'],
  [/合計資産表/g, '合計試算表'],
  [/生産表/g, '精算表'],
  [/相関上元(?:値|帳)|総勘定元値/g, '総勘定元帳'],
  [/仕分け調|仕分帳/g, '仕訳帳'],
  [/仕分け(?=(?:を|に|の|が|する|し|て|と|で|は|も|欄|問))/g, '仕訳'],
  // Account & period homophones
  [/環状復元|感情復元|勘定服元/g, '勘定復元'],
  [/仕入れ?(?:環状|環境|感情)/g, '仕入勘定'],
  [/繰り?越し?商品(?:環状|環境|感情)/g, '繰越商品勘定'],
  [/総額計算書/g, '損益計算書'],
  [/売上減価/g, '売上原価'],
  [/3分4|三分4|３分４/g, '三分法'],
  [/財布利替え|財布り替え|再振替え/g, '再振替'],
  [/繰り述べ|繰述べ/g, '繰延べ'],
  [/欲期/g, '翌期'],
  [/機種(?=(?:が|に|の|、|，|・|から|残高|商品|棚卸|再振替|取引))/g, '期首'],
  [/機中(?=(?:が|に|の|、|，|・|取引|支払|仕入))/g, '期中'],
  [/機末(?=(?:が|に|の|、|，|・|残高|商品|棚卸|修正|整理))/g, '期末'],
  [/機種の(?:再振替|財布利替え)/g, '期首の再振替'],
  [/資産表(?=(?:を|に|の|が|作成|問題))/g, '試算表'],
  [/前T\/B（残高試算表）/g, '前T/B（決算整理前残高試算表）'],
];

function fixAccountingHomophones(text) {
  let out = String(text || '');
  if (!out) return '';
  for (const [rx, rep] of DETERMINISTIC_RULES) {
    out = out.replace(rx, rep);
  }
  return out;
}

function loadCache(cacheFile) {
  try {
    if (cacheFile && fs.existsSync(cacheFile)) {
      return JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
    }
  } catch {}
  return {};
}

function saveCache(cacheFile, data) {
  if (!cacheFile) return;
  try {
    fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
    fs.writeFileSync(cacheFile, JSON.stringify(data, null, 2) + '\n', 'utf8');
  } catch {}
}

function extractCandidateTerms(entries = [], vocabRows = [], rawText = '') {
  const set = new Set();
  // Always verify key abbreviations present in the lecture
  const combined = [
    rawText,
    ...entries.map((e) => [e.section, e.textbookRef, ...(e.teacherExtras || []), ...(e.examAlerts || [])].join(' ')),
  ].join('\n');

  const abbrMatches = combined.match(/(?:前|後|決算整理前|決算整理後)?T\/?B|P\/?L|B\/?S|C\/?F|三分法|精算表|勘定復元|再振替仕訳|繰延べ|見越し|経過勘定|貸倒引当金|減価償却累計額|売上原価|棚卸減耗損|商品評価損|有価証券評価損益|繰延税金資産|退職給付引当金|資産除去債務|減損会計/gi) || [];
  for (const m of abbrMatches) {
    const norm = fixAccountingHomophones(m.trim());
    if (norm.length >= 2) set.add(norm);
  }
  for (const v of vocabRows || []) {
    const jp = fixAccountingHomophones((v && v.jp) || '').trim();
    if (jp && jp.length >= 2 && jp.length <= 20) set.add(jp);
  }
  return [...set].slice(0, 10);
}

async function searchJapaneseAccountingTerm(term) {
  const clean = String(term || '').trim();
  if (!clean) return null;

  // Map common Ohara shorthand to canonical search query
  const queryMap = {
    '前T/B': '決算整理前残高試算表 前TB 簿記',
    '後T/B': '決算整理後残高試算表 後TB 簿記',
    'P/L': '損益計算書 PL 簿記',
    'B/S': '貸借対照表 BS 簿記',
    'C/F': 'キャッシュ・フロー計算書',
  };
  const q = queryMap[clean] || `${clean} 簿記 会計`;

  // 1. Japanese Wikipedia OpenSearch / Search API (fast, authoritative, clean JSON)
  try {
    const wikiUrl = `https://ja.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(q)}&srlimit=2&utf8=1&format=json`;
    const res = await fetch(wikiUrl, {
      headers: { 'User-Agent': UA },
      signal: AbortSignal.timeout(6000),
    });
    if (res.ok) {
      const j = await res.json();
      const top = j && j.query && Array.isArray(j.query.search) && j.query.search[0];
      if (top && top.title) {
        const snippet = String(top.snippet || '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim().slice(0, 120);
        return {
          term: clean,
          canonical: top.title,
          snippet,
          source: 'ja.wikipedia.org',
          verifiedAt: new Date().toISOString(),
        };
      }
    }
  } catch {}

  // 2. Fallback: DuckDuckGo HTML lite snippet
  try {
    const ddgUrl = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(q)}`;
    const res = await fetch(ddgUrl, {
      headers: { 'User-Agent': UA, 'Accept-Language': 'ja,zh-CN;q=0.8' },
      signal: AbortSignal.timeout(7000),
    });
    if (res.ok) {
      const html = await res.text();
      const mTitle = html.match(/class="result__a"[^>]*>([^<]+)</i);
      const mSnip = html.match(/class="result__snippet"[^>]*>([\s\S]*?)<\/a>/i);
      const title = mTitle ? mTitle[1].replace(/\s+/g, ' ').trim() : '';
      const snippet = mSnip ? mSnip[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim().slice(0, 120) : '';
      if (title || snippet) {
        return {
          term: clean,
          canonical: title.slice(0, 50) || clean,
          snippet,
          source: 'duckduckgo',
          verifiedAt: new Date().toISOString(),
        };
      }
    }
  } catch {}

  return null;
}

async function verifyLectureTermsBeforePdf({ entries = [], vocabRows = [], rawText = '', cacheFile = '' } = {}) {
  const candidates = extractCandidateTerms(entries, vocabRows, rawText);
  if (!candidates.length) return { verified: [], glossaryBlock: '' };

  const cache = loadCache(cacheFile);
  const now = Date.now();
  const verified = [];
  let cacheDirty = false;

  // Always inject canonical T/B clarification when T/B appears
  const hasTB = candidates.some((c) => /T\/?B/i.test(c));

  for (const term of candidates.slice(0, 8)) {
    const cached = cache[term];
    if (cached && cached.verifiedAt && (now - Date.parse(cached.verifiedAt)) < 30 * 24 * 3600 * 1000) {
      verified.push(cached);
      continue;
    }
    const found = await searchJapaneseAccountingTerm(term);
    if (found) {
      cache[term] = found;
      cacheDirty = true;
      verified.push(found);
    }
  }

  if (cacheDirty) saveCache(cacheFile, cache);

  const lines = [];
  if (hasTB) {
    lines.push('- **前T/B**（ぜんティービー）＝ **決算整理前残高試算表**（绝不可误写为「全TB」或「全TV」）');
    lines.push('- **後T/B**（ごティービー）＝ **決算整理後残高試算表**（绝不可误写为「5TB」或「5TV」）');
  }
  for (const v of verified) {
    if (v.term === '前T/B' || v.term === '後T/B') continue;
    lines.push(`- **${v.term}**（核验条目：${v.canonical}｜${v.source}）：${v.snippet}`);
  }

  return {
    verified,
    glossaryBlock: lines.length
      ? `【生成笔记/PDF 前已联网检索核验的标准日本会计术语（必须严格以此为准，自动纠偏同音 ASR 错字）】\n${lines.join('\n')}`
      : '',
  };
}

module.exports = {
  fixAccountingHomophones,
  extractCandidateTerms,
  searchJapaneseAccountingTerm,
  verifyLectureTermsBeforePdf,
};
