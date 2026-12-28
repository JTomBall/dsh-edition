'use strict';

/**
 * Textbook PDF Indexer & Page-Anchor Retriever
 * - Extracts page-by-page text via `pdftotext` (Poppler) or Python `pypdf` fallback
 * - Automatically detects scanned/low-text pages and supports GLM-4V OCR via `pdftoppm`
 * - Builds a Japanese terminology glossary + Whisper initial_prompt bias string
 * - Matches live spoken Japanese transcripts to exact textbook pages (explicit page refs + token/bigram overlap + continuity)
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');

function execFileAsync(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    execFile(cmd, args, { maxBuffer: 50 * 1024 * 1024, timeout: 120000, ...opts }, (err, stdout, stderr) => {
      resolve({
        ok: !err,
        error: err ? (err.message || String(err)) : '',
        stdout: String(stdout || ''),
        stderr: String(stderr || ''),
      });
    });
  });
}

function normalizeJaText(text) {
  return String(text || '')
    .replace(/\r\n/g, '\n')
    .replace(/\u3000/g, ' ')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// Convert Japanese full-width digits and basic kanji numbers (1..999) into Arabic integers for page detection
function parseJapaneseNumber(raw) {
  const s = String(raw || '')
    .replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0))
    .trim();
  if (/^\d{1,4}$/.test(s)) return Number(s);
  const digitMap = { '〇': 0, '零': 0, '一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8, '九': 9 };
  const unitMap = { '十': 10, '百': 100 };
  let total = 0;
  let current = 0;
  let matchedAny = false;
  for (const ch of s) {
    if (Object.prototype.hasOwnProperty.call(digitMap, ch)) {
      current = digitMap[ch];
      matchedAny = true;
    } else if (Object.prototype.hasOwnProperty.call(unitMap, ch)) {
      const u = unitMap[ch];
      total += (current || 1) * u;
      current = 0;
      matchedAny = true;
    } else {
      return null;
    }
  }
  if (!matchedAny) return null;
  total += current;
  return total > 0 && total <= 2000 ? total : null;
}

function detectExplicitPageMentions(transcript, prevPage = 0, totalPages = 9999) {
  const s = String(transcript || '');
  const found = [];

  // Relative page cues ("次のページ", "前のページ")
  if (prevPage > 0) {
    if (/次(?:の)?(?:ページ|頁)/.test(s) && prevPage + 1 <= totalPages) found.push(prevPage + 1);
    if (/前(?:の)?(?:ページ|頁)/.test(s) && prevPage - 1 >= 1) found.push(prevPage - 1);
  }

  // Explicit page numbers: "32ページ", "３２頁", "P.32", "三十二ページ", "ページ32"
  const regexes = [
    /([0-9０-９]{1,4}|[一二三四五六七八九十百〇零]{1,6})\s*(?:ページ|頁|p\b)/gi,
    /(?:ページ|頁|P\.?)\s*([0-9０-９]{1,4})/gi,
  ];
  for (const re of regexes) {
    let m;
    while ((m = re.exec(s)) !== null) {
      const n = parseJapaneseNumber(m[1]);
      if (n && n >= 1 && n <= totalPages) found.push(n);
    }
  }
  return [...new Set(found)];
}

// Extract informative Japanese keywords (Kanji compounds, Katakana words, alphanumeric codes)
function extractJapaneseTerms(text) {
  const s = String(text || '');
  const terms = [];
  const re = /([\u4E00-\u9FFF]{2,8}|[\u30A0-\u30FFー]{3,14}|[A-Za-z][A-Za-z0-9_-]{2,16})/g;
  let m;
  while ((m = re.exec(s)) !== null) {
    terms.push(m[1]);
  }
  return terms;
}

function extractBigrams(text) {
  const clean = String(text || '')
    .replace(/[\s、。,.!?！？「」『』()（）\[\]【】・:：;；/\\\-—_0-9０-９]/g, '');
  const out = new Set();
  for (let i = 0; i < clean.length - 1; i++) {
    out.add(clean.slice(i, i + 2));
  }
  return out;
}

function guessHeading(pageText, pageNum) {
  const lines = String(pageText || '').split('\n').map((l) => l.trim()).filter(Boolean);
  for (const line of lines.slice(0, 6)) {
    if (line.length >= 2 && line.length <= 42 && !/^\d+$/.test(line)) {
      return line;
    }
  }
  return `P.${pageNum}`;
}

function buildGlossaryFromPages(pages, maxTerms = 45) {
  const stopWords = new Set([
    'について', 'こと', 'もの', 'ため', '場合', 'ページ', '問題', '確認', 'まとめ',
    '次ページ', '以下', '以上', '参照', '図表', '例題', '演習', '解説', '回答',
  ]);
  const counts = new Map();
  for (const p of pages) {
    const terms = extractJapaneseTerms(p.text || '');
    const seenOnPage = new Set();
    for (const t of terms) {
      if (stopWords.has(t)) continue;
      counts.set(t, (counts.get(t) || 0) + (seenOnPage.has(t) ? 0.35 : 1));
      seenOnPage.add(t);
    }
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, maxTerms)
    .map(([term]) => term);
}

function buildWhisperPrompt(title, glossaryTerms) {
  const head = title ? `講義「${title}」の専門用語: ` : '講義の専門用語: ';
  let out = head;
  for (const term of glossaryTerms || []) {
    const next = out.length === head.length ? term : `、${term}`;
    if ((out + next).length > 210) break;
    out += next;
  }
  return out;
}

async function extractPdfPagesRaw(pdfPath, pythonBin = 'python3') {
  // 1. Primary: Poppler `pdftotext` (extremely fast & preserves form-feed page breaks)
  const poppler = await execFileAsync('pdftotext', ['-layout', pdfPath, '-']);
  if (poppler.ok && poppler.stdout) {
    const rawPages = poppler.stdout.split('\f');
    if (rawPages.length > 1 && !rawPages[rawPages.length - 1].trim()) {
      rawPages.pop();
    }
    return {
      ok: true,
      method: 'pdftotext',
      pages: rawPages.map((txt, idx) => ({
        page: idx + 1,
        text: normalizeJaText(txt),
        ocr: false,
      })),
    };
  }

  // 2. Fallback: Python `pypdf`
  const pyCode = [
    'import json, sys',
    'from pypdf import PdfReader',
    'r = PdfReader(sys.argv[1])',
    'pages = [{"page": i+1, "text": (p.extract_text() or "").strip(), "ocr": False} for i, p in enumerate(r.pages)]',
    'print(json.dumps(pages, ensure_ascii=False))',
  ].join('\n');
  const pyRes = await execFileAsync(pythonBin, ['-c', pyCode, pdfPath]);
  if (pyRes.ok && pyRes.stdout.trim()) {
    try {
      const arr = JSON.parse(pyRes.stdout.trim());
      return {
        ok: true,
        method: 'pypdf',
        pages: arr.map((p) => ({ page: p.page, text: normalizeJaText(p.text), ocr: false })),
      };
    } catch {}
  }

  return {
    ok: false,
    error: poppler.error || pyRes.error || 'pdf-extract-unavailable (install poppler or pypdf)',
    pages: [],
  };
}

function createTextbookStore({ booksDir, aiService, pythonBin = 'python3', log = () => {} }) {
  fs.mkdirSync(booksDir, { recursive: true });

  function bookJsonPath(bookId) {
    return path.join(booksDir, bookId, 'book.json');
  }

  function listBooks() {
    const out = [];
    let entries = [];
    try { entries = fs.readdirSync(booksDir, { withFileTypes: true }); } catch { return []; }
    for (const ent of entries) {
      if (!ent.isDirectory()) continue;
      const jp = path.join(booksDir, ent.name, 'book.json');
      if (!fs.existsSync(jp)) continue;
      try {
        const meta = JSON.parse(fs.readFileSync(jp, 'utf8'));
        out.push({
          id: meta.id,
          title: meta.title,
          fileName: meta.fileName,
          pageCount: meta.pageCount || (meta.pages ? meta.pages.length : 0),
          ocrPendingPages: meta.ocrPendingPages || 0,
          glossaryCount: (meta.glossary || []).length,
          whisperPrompt: meta.whisperPrompt || '',
          createdAt: meta.createdAt,
        });
      } catch {}
    }
    return out.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  }

  function getBook(bookId) {
    if (!bookId) return null;
    const jp = bookJsonPath(bookId);
    if (!fs.existsSync(jp)) return null;
    try {
      return JSON.parse(fs.readFileSync(jp, 'utf8'));
    } catch {
      return null;
    }
  }

  function deleteBook(bookId) {
    const dir = path.join(booksDir, String(bookId || '').replace(/[^a-zA-Z0-9_-]/g, ''));
    if (!dir || !fs.existsSync(dir)) return false;
    fs.rmSync(dir, { recursive: true, force: true });
    return true;
  }

  async function ocrSinglePage(pdfPath, pageNum, tmpDir) {
    if (!aiService || typeof aiService.vision !== 'function') return '';
    const prefix = path.join(tmpDir, `p_${pageNum}`);
    const render = await execFileAsync('pdftoppm', [
      '-png', '-r', '140', '-f', String(pageNum), '-l', String(pageNum), pdfPath, prefix,
    ]);
    if (!render.ok) return '';
    const pngs = fs.readdirSync(tmpDir).filter((f) => f.startsWith(`p_${pageNum}`) && f.endsWith('.png'));
    if (!pngs.length) return '';
    const pngPath = path.join(tmpDir, pngs[0]);
    try {
      const b64 = fs.readFileSync(pngPath).toString('base64');
      const vRes = await aiService.vision({
        imageBase64: 'data:image/png;base64,' + b64,
        prompt: 'これは日本語の教科書の1ページです。見出し・本文・表・図中の語句・数式を省略せず、そのまま正確に日本語テキストとして書き起こしてください。解説や前置きは不要です。',
        maxTokens: 900,
        timeoutMs: 45000,
      });
      return vRes && vRes.ok ? normalizeJaText(vRes.text) : '';
    } finally {
      try { fs.unlinkSync(pngPath); } catch {}
    }
  }

  async function ingestPdfBuffer({ buffer, fileName = 'textbook.pdf', title = '', maxImmediateOcrPages = 15 }) {
    const id = 'bk_' + Date.now().toString(36) + '_' + crypto.randomBytes(3).toString('hex');
    const dir = path.join(booksDir, id);
    fs.mkdirSync(dir, { recursive: true });
    const safeFileName = path.basename(String(fileName || 'textbook.pdf')).replace(/[^\w.\-\u3040-\u30FF\u4E00-\u9FFF]/g, '_');
    const pdfPath = path.join(dir, safeFileName.endsWith('.pdf') ? safeFileName : safeFileName + '.pdf');
    fs.writeFileSync(pdfPath, buffer);

    const extracted = await extractPdfPagesRaw(pdfPath, pythonBin);
    if (!extracted.ok) {
      return { ok: false, error: extracted.error };
    }

    const pages = extracted.pages.map((p) => ({
      page: p.page,
      heading: guessHeading(p.text, p.page),
      text: p.text,
      ocr: false,
    }));

    // Detect scanned pages with very little selectable text
    const lowTextPages = pages.filter((p) => (p.text || '').length < 30);
    let ocrPendingPages = lowTextPages.length;
    const cleanTitle = String(title || safeFileName.replace(/\.pdf$/i, '')).trim();

    const saveMeta = () => {
      const glossary = buildGlossaryFromPages(pages, 45);
      const book = {
        id,
        title: cleanTitle,
        fileName: safeFileName,
        pdfPath,
        extractMethod: extracted.method,
        pageCount: pages.length,
        ocrPendingPages,
        glossary,
        whisperPrompt: buildWhisperPrompt(cleanTitle, glossary),
        createdAt: new Date().toISOString(),
        pages,
      };
      fs.writeFileSync(bookJsonPath(id), JSON.stringify(book, null, 2), 'utf8');
      return book;
    };

    const initialBook = saveMeta();

    // Background OCR for scanned pages so upload returns quickly
    if (lowTextPages.length > 0 && aiService && typeof aiService.vision === 'function') {
      const targets = lowTextPages.slice(0, maxImmediateOcrPages);
      log(`textbook ${id}: ${lowTextPages.length} scanned pages detected, starting background OCR for first ${targets.length}`);
      (async () => {
        const tmpDir = path.join(dir, '_ocr_tmp');
        fs.mkdirSync(tmpDir, { recursive: true });
        try {
          for (const target of targets) {
            const txt = await ocrSinglePage(pdfPath, target.page, tmpDir);
            if (txt) {
              target.text = txt;
              target.heading = guessHeading(txt, target.page);
              target.ocr = true;
            }
            ocrPendingPages = Math.max(0, ocrPendingPages - 1);
            saveMeta();
          }
        } catch (err) {
          log(`textbook ${id} OCR err: ${(err && err.message) || err}`);
        } finally {
          try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
        }
      })();
    }

    return { ok: true, book: initialBook };
  }

  function extractPrintedPageNumber(text) {
    const lines = String(text || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const probe = [...lines.slice(0, 3), ...lines.slice(-2)];
    for (const line of probe) {
      const m = line.match(/^[－ー—\-–−\s]{1,4}(\d{1,3})[－ー—\-–−\s]{1,4}$/);
      if (m) {
        const n = Number(m[1]);
        if (n >= 1 && n <= 450) return n;
      }
      const m2 = line.match(/^(?:[Pp]\.?|頁)\s*(\d{1,3})$/);
      if (m2) {
        const n = Number(m2[1]);
        if (n >= 1 && n <= 450) return n;
      }
    }
    return null;
  }

  function toHalfWidthDigits(s) {
    return String(s || '')
      .replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xFEE0))
      .replace(/[－ー—–−]/g, '-')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function classifySubBookKind(title) {
    const t = String(title || '');
    if (/過去試験問題集|過去問/.test(t)) return 'past_exam';
    if (/問題集|トレーニング|確認テスト/.test(t)) return 'problem';
    if (/要点チェック|直前対策テキスト/.test(t)) return 'review';
    return 'textbook';
  }

  function cleanSubBookTitle(rawLine, fallbackTitle) {
    let s = toHalfWidthDigits(String(rawLine || ''));
    const beforeIssue = s.split('■発行年月日')[0] || s;
    s = beforeIssue
      .replace(/^\d{4}\s*年受験対策\s*/, '')
      .replace(/^(?:簿記論|財務諸表論)\s*/, '')
      .replace(/（一発合格・短期合格）/g, '')
      .replace(/\s*-\s*/g, '-')
      .replace(/\s+/g, ' ')
      .trim();
    if (!s || s.length > 48) return fallbackTitle || '教材';
    return s;
  }

  function extractChapterHeading(text) {
    const head = String(text || '').slice(0, 260);
    const lines = head.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(0, 6);
    const joined = lines.join(' ');
    const m = joined.match(/第\s*[０-９0-9]{1,2}\s*章[^\n。]{0,28}/);
    if (m) {
      const ch = toHalfWidthDigits(m[0]).replace(/\s+/g, ' ').trim();
      // Grab adjacent topic name if "第X章" stood alone after the topic line (Ohara chapter cover layout)
      if (ch.length <= 5 && lines.length >= 2) {
        const topic = lines.find((l) => l.length >= 2 && l.length <= 24 && !/^第\s*[０-９0-9]+\s*章/.test(l) && !/^[－\-0-9]+$/.test(l));
        if (topic) return `${ch} ${toHalfWidthDigits(topic)}`;
      }
      return ch;
    }
    return '';
  }

  const structuralCache = new Map();

  function buildStructuralIndex(book) {
    if (!book || !Array.isArray(book.pages) || !book.pages.length) {
      return { subBooks: [], pageMeta: [] };
    }
    const cacheKey = `${book.id || 'bk'}:${book.pages.length}`;
    if (structuralCache.has(cacheKey)) return structuralCache.get(cacheKey);

    const pages = book.pages;
    const isMerged = pages.length > 450;
    const colophons = [];
    if (isMerged) {
      for (let i = 0; i < pages.length; i++) {
        const txt = String(pages[i].text || '');
        if (/■発行年月日/.test(txt) || (/大原出版/.test(txt) && /初版発行|発行所/.test(txt))) {
          const title = cleanSubBookTitle(txt.slice(0, 140), book.title);
          // Merge duplicate consecutive colophon pages (e.g. rawP.2580 & 2581)
          if (colophons.length && pages[i].page - colophons[colophons.length - 1].endRaw <= 2) {
            colophons[colophons.length - 1].endRaw = pages[i].page;
          } else {
            colophons.push({ title, kind: classifySubBookKind(title), endRaw: pages[i].page });
          }
        }
      }
    }

    const subBooks = [];
    if (colophons.length) {
      let prevEnd = 0;
      for (const c of colophons) {
        subBooks.push({
          title: c.title,
          kind: c.kind,
          startRaw: prevEnd + 1,
          endRaw: c.endRaw,
        });
        prevEnd = c.endRaw;
      }
      if (prevEnd < pages[pages.length - 1].page) {
        subBooks.push({
          title: book.title || '教材',
          kind: 'textbook',
          startRaw: prevEnd + 1,
          endRaw: pages[pages.length - 1].page,
        });
      }
    } else {
      subBooks.push({
        title: book.title || '教材',
        kind: classifySubBookKind(book.title),
        startRaw: 1,
        endRaw: pages[pages.length - 1].page,
      });
    }

    let sbIdx = 0;
    let activeChapter = '';
    let lastSubBookTitle = '';
    const pageMeta = pages.map((p) => {
      while (sbIdx < subBooks.length - 1 && p.page > subBooks[sbIdx].endRaw) sbIdx += 1;
      const sb = subBooks[sbIdx];
      if (sb.title !== lastSubBookTitle) {
        lastSubBookTitle = sb.title;
        activeChapter = '';
      }
      const ch = extractChapterHeading(p.text || '');
      if (ch) activeChapter = ch;
      const printed = extractPrintedPageNumber(p.text || '');
      const dispPage = printed || (!isMerged && p.page <= 600 ? p.page : (p.page <= 400 ? p.page : null));
      return {
        rawPage: p.page,
        dispPage,
        subBook: sb.title,
        subBookKind: sb.kind,
        chapter: activeChapter,
        hasChapterCover: Boolean(ch),
      };
    });

    const result = { subBooks, pageMeta, isMerged };
    structuralCache.set(cacheKey, result);
    return result;
  }

  function detectExerciseMentions(transcript) {
    const t = toHalfWidthDigits(String(transcript || ''));
    const cues = [];
    const wantProblem = /問題集|計算問題集|トレーニング|練習問題|確認テスト|総合問題/.test(t);
    const wantPastExam = /過去問|過去試験|本試験|第\s*\d{2}\s*回/.test(t);
    const patterns = [
      /(?:計算)?問題集[^\d]{0,8}(?:[Pp]\.?|ページ)?\s*(\d{1,3})/g,
      /(?:問題|設例|例題|問)\s*(\d{1,2}(?:-\d{1,2})?)/g,
      /第\s*(\d{1,2})\s*(?:問|回)/g,
    ];
    for (const re of patterns) {
      let m;
      while ((m = re.exec(t)) !== null) {
        cues.push(m[0].trim());
      }
    }
    return { wantProblem, wantPastExam, cues: [...new Set(cues)].slice(0, 6) };
  }

  function findLinkedExercises(book, primaryMatch, transcript = '', { maxLinks = 3 } = {}) {
    if (!book || !Array.isArray(book.pages) || !book.pages.length) return [];
    const idx = buildStructuralIndex(book);
    const exIndices = [];
    for (let i = 0; i < idx.pageMeta.length; i++) {
      const k = idx.pageMeta[i].subBookKind;
      if (k === 'problem' || k === 'past_exam') exIndices.push(i);
    }
    if (!exIndices.length) return [];

    const exMention = detectExerciseMentions(transcript);
    const chapterClean = String((primaryMatch && primaryMatch.chapter) || '')
      .replace(/^第\s*\d+\s*章\s*/, '')
      .replace(/[ⅠⅡⅢⅣⅤ（）()]/g, ' ')
      .trim();
    const seedText = [
      chapterClean,
      (primaryMatch && primaryMatch.heading) || '',
      transcript,
    ].filter(Boolean).join(' ');
    const terms = extractJapaneseTerms(seedText).filter((w) => w.length >= 2 && !/^(計算|問題|テキスト|ページ|確認|解答|解説|試験|税理士|大原|勉強|授業)$/.test(w));
    if (!terms.length && !exMention.cues.length) return [];

    const scored = [];
    for (const i of exIndices) {
      const p = book.pages[i];
      const meta = idx.pageMeta[i];
      if (!meta.dispPage) continue;
      const pText = p.text || '';
      if (!pText || pText.length < 40) continue;
      // Skip pure TOC/cover pages
      if (/問題集の利用方法|チェック欄|■発行年月日/.test(pText.slice(0, 220))) continue;

      let score = 0;
      const headSlice = pText.slice(0, 280);
      if (chapterClean && chapterClean.length >= 2 && pText.includes(chapterClean)) {
        score += headSlice.includes(chapterClean) ? 28 : 16;
      }
      for (const cue of exMention.cues) {
        if (pText.includes(cue)) score += 22;
      }
      let termHits = 0;
      for (const t of terms.slice(0, 14)) {
        if (pText.includes(t)) {
          termHits += 1;
          score += headSlice.includes(t) ? (t.length >= 4 ? 10 : 6) : (t.length >= 4 ? 5 : 3);
        }
      }
      if (exMention.wantProblem && meta.subBookKind === 'problem') score += 8;
      if (exMention.wantPastExam && meta.subBookKind === 'past_exam') score += 8;
      if (meta.subBookKind === 'problem') score += 3; // Slightly prefer structured 計算問題集 over past exam
      if (score >= 16 && (termHits >= 2 || (chapterClean && pText.includes(chapterClean)) || exMention.cues.length > 0)) {
        scored.push({ i, p, meta, score });
      }
    }

    scored.sort((a, b) => b.score - a.score);
    const out = [];
    const seenSubBookPage = new Set();
    let pastExamCount = 0;
    for (const it of scored) {
      if (out.length >= maxLinks) break;
      if (it.meta.subBookKind === 'past_exam' && pastExamCount >= 1) continue;
      const nearKey = `${it.meta.subBook}:${Math.floor(it.meta.dispPage / 4)}`;
      if (seenSubBookPage.has(nearKey)) continue;
      seenSubBookPage.add(nearKey);
      if (it.meta.subBookKind === 'past_exam') pastExamCount += 1;
      const snippetHeading = guessHeading(it.p.text, it.meta.dispPage).slice(0, 32);
      out.push({
        subBook: it.meta.subBook,
        kind: it.meta.subBookKind,
        printedPage: it.meta.dispPage,
        rawPage: it.meta.rawPage,
        heading: snippetHeading,
        label: `${it.meta.subBook} · P.${it.meta.dispPage}`,
      });
    }
    return out;
  }

  function searchBookPages(book, query, { kind = 'all', limit = 12 } = {}) {
    if (!book || !Array.isArray(book.pages) || !book.pages.length) return [];
    const q = toHalfWidthDigits(String(query || '')).trim();
    if (!q) return [];
    const idx = buildStructuralIndex(book);
    const qPageMatch = q.match(/^(?:[Pp]\.?|頁)?\s*(\d{1,3})$/);
    const targetPageNum = qPageMatch ? Number(qPageMatch[1]) : 0;
    const tokens = q.split(/\s+/).filter(Boolean);
    const terms = [...new Set([...tokens, ...extractJapaneseTerms(q)])];

    const scored = [];
    for (let i = 0; i < book.pages.length; i++) {
      const p = book.pages[i];
      const meta = idx.pageMeta[i];
      if (kind !== 'all') {
        if (kind === 'textbook' && meta.subBookKind !== 'textbook' && meta.subBookKind !== 'review') continue;
        if (kind === 'problem' && meta.subBookKind !== 'problem' && meta.subBookKind !== 'past_exam') continue;
        if (kind === 'past_exam' && meta.subBookKind !== 'past_exam') continue;
      }
      const txt = p.text || '';
      if (!txt) continue;
      let score = 0;
      if (targetPageNum && meta.dispPage === targetPageNum) score += 80;
      if (txt.includes(q)) score += 35;
      if (meta.chapter && meta.chapter.includes(q)) score += 28;
      if (meta.subBook && meta.subBook.includes(q)) score += 16;
      for (const t of terms) {
        if (t.length >= 2 && txt.includes(t)) {
          score += txt.slice(0, 260).includes(t) ? 10 : 5;
        }
      }
      if (score >= 10) {
        const hitPos = txt.indexOf(q) >= 0 ? txt.indexOf(q) : Math.max(0, txt.indexOf(tokens[0] || ''));
        const start = Math.max(0, hitPos - 30);
        const snippet = txt.slice(start, start + 140).replace(/\s+/g, ' ').trim();
        scored.push({
          rawPage: meta.rawPage,
          printedPage: meta.dispPage || meta.rawPage,
          subBook: meta.subBook,
          subBookKind: meta.subBookKind,
          chapter: meta.chapter,
          heading: guessHeading(txt, meta.dispPage || meta.rawPage),
          snippet,
          score,
        });
      }
    }
    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, Math.max(1, Math.min(30, Number(limit) || 12)));
  }

  /**
   * Two-stage hybrid ASR -> PDF matching:
   * 1) Full-text sub-book & chapter lock (with active continuity across chunks)
   * 2) Spoken page-number lock disambiguated inside the active/requested sub-book
   * 3) Automatic Textbook <-> Exercise linking across 計算問題集 / 過去試験問題集
   */
  function matchRelevantPages(book, transcript, { prevPage = 0, prevRawPage = 0, prevSubBook = '', prevChapter = '', topK = 3 } = {}) {
    if (!book || !Array.isArray(book.pages) || !book.pages.length) {
      return { pages: [], explicitPages: [], bestPage: prevPage || 0, linkedExercises: [] };
    }

    const idx = buildStructuralIndex(book);
    const isMultiPdfBundle = idx.isMerged;
    const maxSanePage = isMultiPdfBundle ? 450 : Math.min(book.pages.length, 600);
    const explicitPages = detectExplicitPageMentions(transcript, prevPage, maxSanePage);
    const exMention = detectExerciseMentions(transcript);
    const spokenTerms = extractJapaneseTerms(transcript);
    const spokenBigrams = extractBigrams(transcript);
    const wantTheory = /理論テキスト|理論編/.test(transcript);
    const wantCheckNote = /要点チェック/.test(transcript);
    const wantTextbook = /テキスト/.test(transcript) && !exMention.wantProblem;

    const scored = book.pages.map((p, i) => {
      let score = 0;
      const pText = p.text || '';
      const meta = idx.pageMeta[i];
      const dispPage = meta.dispPage;

      // Sub-book intent bias (keeps textbook lectures locked to textbook sub-books unless teacher explicitly asks for 問題集/過去問)
      if (exMention.wantProblem && meta.subBookKind === 'problem') score += 14;
      else if (exMention.wantPastExam && meta.subBookKind === 'past_exam') score += 14;
      else if (wantTheory && /理論テキスト/.test(meta.subBook)) score += 14;
      else if (wantCheckNote && /要点チェック/.test(meta.subBook)) score += 14;
      else if (!exMention.wantProblem && !exMention.wantPastExam && meta.subBookKind === 'textbook') score += 7;
      else if (wantTextbook && meta.subBookKind === 'textbook') score += 10;

      // Active sub-book & chapter continuity (chapter lock!)
      if (prevSubBook && meta.subBook === prevSubBook) score += 7;
      if (prevChapter && meta.chapter && meta.chapter === prevChapter) score += 6;
      if (prevRawPage > 0) {
        const rawDiff = meta.rawPage - prevRawPage;
        if (rawDiff === 0) score += 5;
        else if (rawDiff >= 1 && rawDiff <= 3) score += 4.5;
        else if (rawDiff >= -2 && rawDiff < 0) score += 2.5;
      }

      // Explicit spoken page number (boosted strongly inside the preferred/current sub-book)
      if (dispPage && explicitPages.includes(dispPage)) {
        score += 100;
        if (prevSubBook && meta.subBook === prevSubBook) score += 15;
      } else if (!isMultiPdfBundle && explicitPages.includes(p.page)) {
        score += 100;
      }

      // Full-text chapter heading & accounting term scoring
      if (pText) {
        const chClean = meta.chapter ? meta.chapter.replace(/^第\s*\d+\s*章\s*/, '') : '';
        if (chClean && chClean.length >= 2 && transcript.includes(chClean)) {
          score += 14;
        }
        for (const t of spokenTerms) {
          if (pText.includes(t)) score += t.length >= 3 ? 6 : 3;
          if (chClean && chClean.includes(t) && t.length >= 2) score += 5;
        }
        if (spokenBigrams.size > 0) {
          let hits = 0;
          const pBigrams = extractBigrams(pText);
          for (const bg of spokenBigrams) {
            if (pBigrams.has(bg)) hits += 1;
          }
          score += (hits / Math.max(8, spokenBigrams.size)) * 18;
        }
      }

      if (prevPage > 0 && dispPage && (!prevSubBook || meta.subBook === prevSubBook)) {
        const diff = dispPage - prevPage;
        if (diff === 0) score += 4.5;
        else if (diff === 1) score += 4.0;
        else if (diff === 2 || diff === 3) score += 2.0;
        else if (diff === -1) score += 1.5;
      }
      return { page: p, meta, dispPage, score };
    });

    scored.sort((a, b) => b.score - a.score);
    const selected = [];
    const seen = new Set();

    for (const ep of explicitPages) {
      // Pick the highest-scoring candidate matching printed page ep (respects active sub-book & topic!)
      const foundItem = scored.find((it) => it.dispPage === ep) || scored.find((it) => it.page.page === ep);
      if (foundItem && !seen.has(foundItem.page.page)) {
        const pNum = foundItem.dispPage || (foundItem.page.page <= maxSanePage ? foundItem.page.page : ep);
        selected.push({
          ...foundItem.page,
          rawPage: foundItem.page.page,
          page: pNum,
          subBook: foundItem.meta.subBook,
          subBookKind: foundItem.meta.subBookKind,
          chapter: foundItem.meta.chapter,
          score: Number(foundItem.score.toFixed(2)),
        });
        seen.add(foundItem.page.page);
      }
    }
    const minScore = explicitPages.length ? 0.5 : (isMultiPdfBundle ? 16 : 4);
    for (const item of scored) {
      if (selected.length >= topK) break;
      if (seen.has(item.page.page)) continue;
      if (item.score < minScore) break;
      if (!item.dispPage) continue;
      selected.push({
        ...item.page,
        rawPage: item.page.page,
        page: item.dispPage,
        subBook: item.meta.subBook,
        subBookKind: item.meta.subBookKind,
        chapter: item.meta.chapter,
        score: Number(item.score.toFixed(2)),
      });
      seen.add(item.page.page);
    }

    const best = selected.length ? selected[0] : null;
    const linkedExercises = best ? findLinkedExercises(book, best, transcript, { maxLinks: 3 }) : [];
    return {
      pages: selected,
      explicitPages,
      bestPage: best ? best.page : 0,
      bestRawPage: best ? best.rawPage : 0,
      subBook: best ? best.subBook : '',
      chapter: best ? best.chapter : '',
      linkedExercises,
    };
  }

  return {
    listBooks,
    getBook,
    deleteBook,
    ingestPdfBuffer,
    matchRelevantPages,
    buildStructuralIndex,
    findLinkedExercises,
    searchBookPages,
  };
}

module.exports = {
  createTextbookStore,
  detectExplicitPageMentions,
  parseJapaneseNumber,
  extractJapaneseTerms,
  buildGlossaryFromPages,
  buildWhisperPrompt,
};
