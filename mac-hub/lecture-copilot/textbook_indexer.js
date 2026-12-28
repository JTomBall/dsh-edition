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
      // Matches Ohara / Japanese printed page markers like "－90－", "- 12 -", "— 45 —"
      const m = line.match(/^[－ー—\-–−\s]{1,4}(\d{1,3})[－ー—\-–−\s]{1,4}$/);
      if (m) {
        const n = Number(m[1]);
        if (n >= 1 && n <= 400) return n;
      }
      const m2 = line.match(/^(?:[Pp]\.?|頁)\s*(\d{1,3})$/);
      if (m2) {
        const n = Number(m2[1]);
        if (n >= 1 && n <= 400) return n;
      }
    }
    return null;
  }

  /**
   * Match spoken Japanese transcript against a textbook's pages.
   * Returns top-K relevant pages plus whether an explicit page cue was spoken.
   * Automatically resolves real printed page numbers inside merged multi-PDF bundles
   * and suppresses bogus huge virtual page numbers (>400).
   */
  function matchRelevantPages(book, transcript, { prevPage = 0, topK = 3 } = {}) {
    if (!book || !Array.isArray(book.pages) || !book.pages.length) {
      return { pages: [], explicitPages: [], bestPage: prevPage || 0 };
    }

    const isMultiPdfBundle = book.pages.length > 450;
    const maxSanePage = isMultiPdfBundle ? 400 : Math.min(book.pages.length, 600);
    const explicitPages = detectExplicitPageMentions(transcript, prevPage, maxSanePage);
    const spokenTerms = extractJapaneseTerms(transcript);
    const spokenBigrams = extractBigrams(transcript);

    const resolveDisplayPage = (p) => {
      const printed = extractPrintedPageNumber(p.text || '');
      if (printed) return printed;
      if (!isMultiPdfBundle && p.page <= maxSanePage) return p.page;
      if (isMultiPdfBundle && p.page <= 400) return p.page;
      return null;
    };

    const scored = book.pages.map((p) => {
      let score = 0;
      const pText = p.text || '';
      const dispPage = resolveDisplayPage(p);
      if (dispPage && explicitPages.includes(dispPage)) {
        score += 100;
      } else if (!isMultiPdfBundle && explicitPages.includes(p.page)) {
        score += 100;
      }
      if (pText) {
        for (const t of spokenTerms) {
          if (pText.includes(t)) score += t.length >= 3 ? 6 : 3;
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
      // Continuity boost: professors usually move forward 0..3 pages at a time
      if (prevPage > 0 && dispPage) {
        const diff = dispPage - prevPage;
        if (diff === 0) score += 4.5;
        else if (diff === 1) score += 4.0;
        else if (diff === 2 || diff === 3) score += 2.0;
        else if (diff === -1) score += 1.5;
      }
      return { page: p, dispPage, score };
    });

    scored.sort((a, b) => b.score - a.score);
    const selected = [];
    const seen = new Set();

    // Always include explicit pages first (preferring printed page match in multi-PDF bundles)
    for (const ep of explicitPages) {
      const foundItem = scored.find((it) => it.dispPage === ep) || scored.find((it) => it.page.page === ep);
      if (foundItem && !seen.has(foundItem.page.page)) {
        const pNum = foundItem.dispPage || (foundItem.page.page <= maxSanePage ? foundItem.page.page : ep);
        selected.push({ ...foundItem.page, rawPage: foundItem.page.page, page: pNum, score: 100 });
        seen.add(foundItem.page.page);
      }
    }
    const minScore = explicitPages.length ? 0.5 : (isMultiPdfBundle ? 12 : 4);
    for (const item of scored) {
      if (selected.length >= topK) break;
      if (seen.has(item.page.page)) continue;
      if (item.score < minScore) break;
      if (!item.dispPage) continue; // Never surface bogus merged virtual page numbers like P.2540
      selected.push({ ...item.page, rawPage: item.page.page, page: item.dispPage, score: Number(item.score.toFixed(2)) });
      seen.add(item.page.page);
    }

    const bestPage = selected.length ? selected[0].page : 0;
    return { pages: selected, explicitPages, bestPage };
  }

  return {
    listBooks,
    getBook,
    deleteBook,
    ingestPdfBuffer,
    matchRelevantPages,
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
