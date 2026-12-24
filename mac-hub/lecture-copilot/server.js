#!/usr/bin/env node
/* ===========================================================================
 * 大肥鱼 · M4 Mac mini 日语课堂实时副驾驶服务端（lecture-copilot）
 * ---------------------------------------------------------------------------
 * 架构特性：
 * - 复用 ~/fishpet-hub-data/hub-config.json 的 apiToken 与 pet-notify.json 的 Telegram 通道
 * - 复用 ../app/ai_service.js（GLM 文本 + GLM-4V 视觉 OCR / 黑板识别）
 * - M4 Apple Silicon 本机常驻 mlx-whisper（asr_worker.py）零费用加速日语语音转写
 * - PDF 课本按页索引 + 日语术语表提取 + 显式页码/内容锚定 + 课后 Markdown/HTML 自动归档
 * =========================================================================== */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');

const APP_DIR = path.resolve(__dirname, '..', '..', 'app');
const DATA_DIR = process.env.FISHPET_HUB_DATA_DIR
  ? path.resolve(process.env.FISHPET_HUB_DATA_DIR)
  : path.join(os.homedir(), 'fishpet-hub-data');
const LECTURE_DATA_DIR = process.env.LECTURE_COPILOT_DATA_DIR
  ? path.resolve(process.env.LECTURE_COPILOT_DATA_DIR)
  : path.join(DATA_DIR, 'lecture-copilot');
const BOOKS_DIR = path.join(LECTURE_DATA_DIR, 'books');
const SESSIONS_DIR = path.join(LECTURE_DATA_DIR, 'sessions');
const CONFIG_FILE = path.join(LECTURE_DATA_DIR, 'config.json');
const LOG_FILE = path.join(LECTURE_DATA_DIR, 'lecture.log');
const WEB_UI_FILE = path.join(__dirname, 'web-ui', 'index.html');

fs.mkdirSync(BOOKS_DIR, { recursive: true });
fs.mkdirSync(SESSIONS_DIR, { recursive: true });

function log(msg) {
  const ts = new Date().toISOString().slice(11, 19);
  const line = `[lecture ${ts}] ${String(msg || '').trim()}\n`;
  try { fs.appendFileSync(LOG_FILE, line, 'utf8'); } catch {}
  process.stdout.write(line);
}

function readJsonSafe(file, fallback = {}) {
  try {
    if (fs.existsSync(file)) {
      return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) || fallback;
    }
  } catch {}
  return fallback;
}

function detectVenvPython() {
  const candidates = [
    process.env.LECTURE_PYTHON_BIN || '',
    path.join(LECTURE_DATA_DIR, 'venv', 'bin', 'python3'),
    path.join(LECTURE_DATA_DIR, 'venv', 'Scripts', 'python.exe'),
    '/opt/homebrew/bin/python3',
    'python3',
  ].filter(Boolean);
  for (const cand of candidates) {
    if (cand === 'python3') return cand;
    try {
      if (fs.existsSync(cand)) return cand;
    } catch {}
  }
  return 'python3';
}

function detectGoogleDriveNotesDir() {
  const explicit = String(process.env.LECTURE_GDRIVE_DIR || '').trim();
  if (explicit) return explicit;
  if (process.platform === 'darwin') {
    const cloudDir = path.join(os.homedir(), 'Library', 'CloudStorage');
    try {
      if (fs.existsSync(cloudDir)) {
        for (const ent of fs.readdirSync(cloudDir)) {
          if (!ent.startsWith('GoogleDrive-')) continue;
          for (const sub of ['My Drive', 'マイドライブ']) {
            const driveRoot = path.join(cloudDir, ent, sub);
            if (fs.existsSync(driveRoot)) {
              return path.join(driveRoot, 'LectureNotes');
            }
          }
        }
      }
    } catch {}
  }
  return '';
}

function loadConfig() {
  const hubCfg = readJsonSafe(path.join(DATA_DIR, 'hub-config.json'), {});
  const raw = readJsonSafe(CONFIG_FILE, {});
  const apiToken = String(process.env.LECTURE_API_TOKEN || raw.apiToken || hubCfg.apiToken || '').trim()
    || crypto.randomBytes(24).toString('hex');

  const cfg = {
    httpBind: String(process.env.LECTURE_HTTP_BIND || raw.httpBind || '0.0.0.0'),
    httpPort: Number(process.env.LECTURE_HTTP_PORT || raw.httpPort || 18795),
    apiToken,
    asrMode: String(process.env.LECTURE_ASR_MODE || raw.asrMode || 'mlx-local'),
    asrPort: Number(process.env.LECTURE_ASR_PORT || raw.asrPort || 18796),
    whisperModel: String(process.env.LECTURE_WHISPER_MODEL || raw.whisperModel || 'mlx-community/whisper-large-v3-turbo'),
    cloudAsrApiKey: String(process.env.LECTURE_CLOUD_ASR_KEY || raw.cloudAsrApiKey || ''),
    cloudAsrEndpoint: String(raw.cloudAsrEndpoint || ''),
    cloudAsrModel: String(raw.cloudAsrModel || 'whisper-large-v3-turbo'),
    chunkSeconds: Number(raw.chunkSeconds) || 40,
    gdriveDir: String(raw.gdriveDir || detectGoogleDriveNotesDir()),
    autoPushTelegram: raw.autoPushTelegram !== false,
  };

  if (!fs.existsSync(CONFIG_FILE)) {
    fs.writeFileSync(CONFIG_FILE, JSON.stringify({
      httpBind: cfg.httpBind,
      httpPort: cfg.httpPort,
      asrMode: cfg.asrMode,
      asrPort: cfg.asrPort,
      whisperModel: cfg.whisperModel,
      chunkSeconds: cfg.chunkSeconds,
      gdriveDir: cfg.gdriveDir,
      autoPushTelegram: cfg.autoPushTelegram,
    }, null, 2) + '\n', 'utf8');
  }
  return cfg;
}

const aiService = require(path.join(APP_DIR, 'ai_service'));
try { aiService.configure({ userDataDir: DATA_DIR }); } catch {}

const { createTextbookStore } = require('./textbook_indexer');
const { createAsrClient } = require('./asr_client');
const { createNoteSynthesizer } = require('./note_synthesizer');

// Push finished lecture notes to Telegram directly using FishPet's pet-notify.json
async function pushLectureToTelegram({ summary, markdownPath, fileName }) {
  const notifyCfg = readJsonSafe(path.join(DATA_DIR, 'pet-notify.json'), {});
  const tg = (notifyCfg && notifyCfg.telegram) || {};
  const botToken = String(tg.botToken || '').trim();
  const chatId = String(tg.chatId || '').trim();
  if (!botToken || !chatId) {
    return { ok: false, skipped: 'telegram-not-configured' };
  }
  try {
    await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text: summary }),
      signal: AbortSignal.timeout(20000),
    });
    if (markdownPath && fs.existsSync(markdownPath)) {
      const form = new FormData();
      form.append('chat_id', chatId);
      form.append('document', new Blob([fs.readFileSync(markdownPath)], { type: 'text/markdown' }), fileName || path.basename(markdownPath));
      form.append('caption', '📘 完整对照课本精讲笔记（Markdown）');
      await fetch(`https://api.telegram.org/bot${botToken}/sendDocument`, {
        method: 'POST',
        body: form,
        signal: AbortSignal.timeout(30000),
      });
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: (err && err.message) || 'telegram-push-error' };
  }
}

function readRawBody(req, maxBytes = 80 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('payload-too-large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readJsonBody(req, maxBytes = 25 * 1024 * 1024) {
  const buf = await readRawBody(req, maxBytes);
  if (!buf.length) return {};
  return JSON.parse(buf.toString('utf8'));
}

function createLectureServer(overrides = {}) {
  const config = { ...loadConfig(), ...overrides };
  const pythonBin = overrides.pythonBin || detectVenvPython();

  const textbooks = createTextbookStore({
    booksDir: BOOKS_DIR,
    aiService,
    pythonBin,
    log,
  });

  const asr = createAsrClient({
    pythonBin,
    port: config.asrPort,
    model: config.whisperModel,
    mode: config.asrMode,
    cloudApiKey: config.cloudAsrApiKey,
    cloudEndpoint: config.cloudAsrEndpoint,
    cloudModel: config.cloudAsrModel,
    log,
  });

  const synth = createNoteSynthesizer({ aiService });

  // Session state & SSE subscribers
  const sseClients = new Map(); // sessionId -> Set<res>
  const sessionQueues = new Map(); // sessionId -> Promise chain

  function sessionDir(sessionId) {
    const safe = String(sessionId || '').replace(/[^a-zA-Z0-9_-]/g, '');
    return path.join(SESSIONS_DIR, safe);
  }

  function sessionJsonPath(sessionId) {
    return path.join(sessionDir(sessionId), 'session.json');
  }

  function loadSession(sessionId) {
    const p = sessionJsonPath(sessionId);
    if (!fs.existsSync(p)) return null;
    try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; }
  }

  function saveSession(session) {
    const dir = sessionDir(session.id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(sessionJsonPath(session.id), JSON.stringify(session, null, 2), 'utf8');
  }

  function listSessions() {
    let entries = [];
    try { entries = fs.readdirSync(SESSIONS_DIR, { withFileTypes: true }); } catch { return []; }
    const out = [];
    for (const ent of entries) {
      if (!ent.isDirectory()) continue;
      const s = loadSession(ent.name);
      if (!s) continue;
      out.push({
        id: s.id,
        title: s.title,
        bookId: s.bookId || '',
        bookTitle: s.bookTitle || '',
        status: s.status,
        startedAt: s.startedAt,
        finishedAt: s.finishedAt || '',
        currentPage: s.currentPage || 0,
        chunkCount: (s.chunks || []).length,
        entryCount: (s.entries || []).filter((e) => e.status !== 'chitchat').length,
        confusedCount: (s.confused || []).length,
        boardCount: (s.boards || []).length,
        hasNotes: Boolean(s.finalNotes && s.finalNotes.markdownPath),
      });
    }
    return out.sort((a, b) => String(b.startedAt || '').localeCompare(String(a.startedAt || '')));
  }

  function emitSse(sessionId, eventName, payload) {
    const set = sseClients.get(sessionId);
    if (!set || !set.size) return;
    const frame = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const res of [...set]) {
      try {
        res.write(frame);
      } catch {
        set.delete(res);
      }
    }
  }

  function enqueueSessionTask(sessionId, fn) {
    const prev = sessionQueues.get(sessionId) || Promise.resolve();
    const next = prev.then(fn, fn);
    sessionQueues.set(sessionId, next.catch(() => {}));
    return next;
  }

  function isAuthorized(req, urlObj) {
    const auth = String(req.headers.authorization || '');
    if (auth === `Bearer ${config.apiToken}`) return true;
    const qToken = urlObj.searchParams.get('token') || '';
    if (qToken && qToken === config.apiToken) return true;
    return false;
  }

  async function processChunkInternal(sessionId, { audioBuffer, chunkIndex, elapsedSec, ext = 'm4a' }) {
    const session = loadSession(sessionId);
    if (!session) return { ok: false, statusCode: 404, error: 'session-not-found' };

    // Deduplicate retries from offline queue
    const existing = (session.chunks || []).find((c) => Number(c.chunkIndex) === Number(chunkIndex));
    if (existing) {
      return { ok: true, duplicate: true, chunk: existing };
    }

    const dir = sessionDir(sessionId);
    const chunksDir = path.join(dir, 'chunks');
    fs.mkdirSync(chunksDir, { recursive: true });
    const safeExt = String(ext || 'm4a').replace(/[^a-zA-Z0-9]/g, '') || 'm4a';
    const audioPath = path.join(chunksDir, `chunk_${String(chunkIndex).padStart(4, '0')}.${safeExt}`);
    fs.writeFileSync(audioPath, audioBuffer);

    const book = session.bookId ? textbooks.getBook(session.bookId) : null;
    const initialPrompt = book ? book.whisperPrompt : '';

    const asrRes = await asr.transcribe(audioPath, { language: 'ja', initialPrompt });
    if (!asrRes.ok) {
      return { ok: false, statusCode: 502, error: asrRes.error || 'asr-failed' };
    }

    const transcript = String(asrRes.text || '').trim();
    const match = book
      ? textbooks.matchRelevantPages(book, transcript, { prevPage: session.currentPage || 0, topK: 3 })
      : { pages: [], explicitPages: [], bestPage: session.currentPage || 0 };

    const chunkRecord = {
      chunkIndex: Number(chunkIndex),
      elapsedSec: Number(elapsedSec) || 0,
      audioFile: path.basename(audioPath),
      text: transcript,
      silent: Boolean(asrRes.silent || !transcript),
      page: match.bestPage || null,
      explicitPages: match.explicitPages || [],
      asrElapsedMs: asrRes.elapsedMs || 0,
      receivedAt: new Date().toISOString(),
    };

    session.chunks = session.chunks || [];
    session.chunks.push(chunkRecord);
    session.durationSec = Math.max(Number(session.durationSec) || 0, Number(elapsedSec) || 0);
    if (match.bestPage) session.currentPage = match.bestPage;

    let entry = null;
    if (!chunkRecord.silent && transcript.length >= 4) {
      const recentTx = session.chunks.slice(-4, -1).filter((c) => c.text);
      const analyzed = await synth.analyzeChunk({
        bookTitle: (book && book.title) || session.title,
        matchedPages: match.pages,
        recentTranscripts: recentTx,
        transcript,
        elapsedSec: chunkRecord.elapsedSec,
      });

      if (analyzed.ok && !analyzed.skipped) {
        entry = {
          id: 'en_' + chunkRecord.chunkIndex,
          chunkIndex: chunkRecord.chunkIndex,
          elapsedSec: chunkRecord.elapsedSec,
          status: analyzed.status,
          page: analyzed.page || match.bestPage || null,
          section: analyzed.section || '',
          textbookRef: analyzed.textbookRef || '',
          teacherExtras: analyzed.teacherExtras || [],
          examAlerts: analyzed.examAlerts || [],
          vocab: analyzed.vocab || [],
          rawJa: transcript,
          createdAt: new Date().toISOString(),
        };
        if (entry.page) session.currentPage = entry.page;
        session.entries = session.entries || [];
        session.entries.push(entry);
      }
    }

    saveSession(session);
    emitSse(sessionId, 'chunk', { chunk: chunkRecord, entry, currentPage: session.currentPage || 0 });
    return { ok: true, chunk: chunkRecord, entry, currentPage: session.currentPage || 0 };
  }

  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, `http://${req.headers.host || '127.0.0.1'}`);

    // CORS headers for iPad / Safari / local Web UI
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-Book-Title, X-File-Name, X-Chunk-Index, X-Elapsed-Sec, X-File-Ext');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      return res.end();
    }

    const sendJson = (code, obj) => {
      res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(obj));
    };

    try {
      // Public Web UI shell (token entered in browser & stored in localStorage)
      if ((u.pathname === '/' || u.pathname === '/index.html') && req.method === 'GET') {
        if (fs.existsSync(WEB_UI_FILE)) {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          return res.end(fs.readFileSync(WEB_UI_FILE, 'utf8'));
        }
        return sendJson(200, { ok: true, service: 'fishpet-lecture-copilot' });
      }

      if (u.pathname === '/api/health' && req.method === 'GET') {
        const asrHealth = await asr.health();
        return sendJson(200, {
          ok: true,
          service: 'fishpet-lecture-copilot',
          port: config.httpPort,
          platform: process.platform,
          arch: process.arch,
          asr: asrHealth,
          booksCount: textbooks.listBooks().length,
          sessionsCount: listSessions().length,
          activeSession: listSessions().find((s) => s.status === 'recording') || null,
        });
      }

      if (!isAuthorized(req, u)) {
        return sendJson(401, { ok: false, error: 'unauthorized' });
      }

      // === Books API ===
      if (u.pathname === '/api/books' && req.method === 'GET') {
        return sendJson(200, { ok: true, books: textbooks.listBooks() });
      }

      if (u.pathname === '/api/books/upload' && req.method === 'POST') {
        const ct = String(req.headers['content-type'] || '').toLowerCase();
        let buffer;
        let fileName = 'textbook.pdf';
        let title = '';
        if (ct.includes('application/json')) {
          const body = await readJsonBody(req, 80 * 1024 * 1024);
          if (!body.pdfBase64) return sendJson(400, { ok: false, error: 'missing-pdfBase64' });
          const cleanB64 = String(body.pdfBase64).replace(/^data:[^;]+;base64,/, '');
          buffer = Buffer.from(cleanB64, 'base64');
          fileName = String(body.fileName || 'textbook.pdf');
          title = String(body.title || '');
        } else {
          buffer = await readRawBody(req, 80 * 1024 * 1024);
          fileName = decodeURIComponent(String(req.headers['x-file-name'] || 'textbook.pdf'));
          title = decodeURIComponent(String(req.headers['x-book-title'] || ''));
        }
        if (!buffer || !buffer.length) return sendJson(400, { ok: false, error: 'empty-pdf' });
        const result = await textbooks.ingestPdfBuffer({ buffer, fileName, title });
        if (!result.ok) return sendJson(500, result);
        const b = result.book;
        log(`uploaded textbook ${b.id}: ${b.title} (${b.pageCount} pages, ${b.glossary.length} terms)`);
        return sendJson(200, {
          ok: true,
          book: {
            id: b.id,
            title: b.title,
            fileName: b.fileName,
            pageCount: b.pageCount,
            ocrPendingPages: b.ocrPendingPages,
            glossary: b.glossary,
            whisperPrompt: b.whisperPrompt,
            createdAt: b.createdAt,
          },
        });
      }

      const bookMatch = u.pathname.match(/^\/api\/books\/([a-zA-Z0-9_-]+)$/);
      if (bookMatch) {
        const bookId = bookMatch[1];
        if (req.method === 'GET') {
          const book = textbooks.getBook(bookId);
          if (!book) return sendJson(404, { ok: false, error: 'book-not-found' });
          return sendJson(200, {
            ok: true,
            book: {
              ...book,
              pages: (book.pages || []).map((p) => ({
                page: p.page,
                heading: p.heading,
                chars: (p.text || '').length,
                ocr: Boolean(p.ocr),
                preview: String(p.text || '').slice(0, 140),
              })),
            },
          });
        }
        if (req.method === 'DELETE') {
          const deleted = textbooks.deleteBook(bookId);
          return sendJson(deleted ? 200 : 404, { ok: deleted });
        }
      }

      // === Sessions API ===
      if (u.pathname === '/api/sessions' && req.method === 'GET') {
        return sendJson(200, { ok: true, sessions: listSessions() });
      }

      if (u.pathname === '/api/sessions/start' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const bookId = String(body.bookId || '').trim();
        const book = bookId ? textbooks.getBook(bookId) : null;
        const id = 'lec_' + new Date().toISOString().slice(0, 10).replace(/-/g, '') + '_' + crypto.randomBytes(3).toString('hex');
        const session = {
          id,
          title: String(body.title || (book ? book.title : '日语课堂')).trim(),
          bookId: book ? book.id : '',
          bookTitle: book ? book.title : '',
          status: 'recording',
          startedAt: new Date().toISOString(),
          finishedAt: '',
          durationSec: 0,
          currentPage: Number(body.startPage) || 0,
          chunks: [],
          entries: [],
          confused: [],
          boards: [],
          finalNotes: null,
        };
        saveSession(session);
        log(`session started: ${session.id} (${session.title})`);
        return sendJson(200, { ok: true, session });
      }

      // SSE stream
      const streamMatch = u.pathname.match(/^\/api\/sessions\/([a-zA-Z0-9_-]+)\/stream$/);
      if (streamMatch && req.method === 'GET') {
        const sid = streamMatch[1];
        const session = loadSession(sid);
        if (!session) return sendJson(404, { ok: false, error: 'session-not-found' });
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
        });
        if (!sseClients.has(sid)) sseClients.set(sid, new Set());
        sseClients.get(sid).add(res);
        res.write(`event: snapshot\ndata: ${JSON.stringify(session)}\n\n`);
        const hb = setInterval(() => {
          try { res.write(': ping\n\n'); } catch {}
        }, 20000);
        req.on('close', () => {
          clearInterval(hb);
          const s = sseClients.get(sid);
          if (s) s.delete(res);
        });
        return;
      }

      // Upload audio chunk
      const chunkMatch = u.pathname.match(/^\/api\/sessions\/([a-zA-Z0-9_-]+)\/chunk$/);
      if (chunkMatch && req.method === 'POST') {
        const sid = chunkMatch[1];
        const ct = String(req.headers['content-type'] || '').toLowerCase();
        let audioBuffer;
        let chunkIndex = 0;
        let elapsedSec = 0;
        let ext = 'm4a';
        if (ct.includes('application/json')) {
          const body = await readJsonBody(req, 25 * 1024 * 1024);
          if (!body.audioBase64) return sendJson(400, { ok: false, error: 'missing-audioBase64' });
          audioBuffer = Buffer.from(String(body.audioBase64).replace(/^data:[^;]+;base64,/, ''), 'base64');
          chunkIndex = Number(body.chunkIndex) || 0;
          elapsedSec = Number(body.elapsedSec) || 0;
          ext = String(body.ext || 'm4a');
        } else {
          audioBuffer = await readRawBody(req, 25 * 1024 * 1024);
          chunkIndex = Number(req.headers['x-chunk-index']) || 0;
          elapsedSec = Number(req.headers['x-elapsed-sec']) || 0;
          ext = String(req.headers['x-file-ext'] || 'm4a');
        }
        if (!audioBuffer || !audioBuffer.length) return sendJson(400, { ok: false, error: 'empty-audio' });

        const out = await enqueueSessionTask(sid, () =>
          processChunkInternal(sid, { audioBuffer, chunkIndex, elapsedSec, ext })
        );
        return sendJson(out.ok ? 200 : (out.statusCode || 500), out);
      }

      // "Confused" instant rescue
      const confusedMatch = u.pathname.match(/^\/api\/sessions\/([a-zA-Z0-9_-]+)\/confused$/);
      if (confusedMatch && req.method === 'POST') {
        const sid = confusedMatch[1];
        const body = await readJsonBody(req);
        const session = loadSession(sid);
        if (!session) return sendJson(404, { ok: false, error: 'session-not-found' });

        const recent = (session.chunks || []).filter((c) => c.text).slice(-3);
        const book = session.bookId ? textbooks.getBook(session.bookId) : null;
        const recentText = recent.map((c) => c.text).join('\n');
        const match = book
          ? textbooks.matchRelevantPages(book, recentText, { prevPage: session.currentPage || 0, topK: 2 })
          : { pages: [] };

        const exp = await synth.explainConfused({
          bookTitle: (book && book.title) || session.title,
          matchedPages: match.pages,
          recentTranscripts: recent,
          question: String(body.question || '').trim(),
        });
        const record = {
          id: 'cf_' + Date.now().toString(36),
          elapsedSec: Number(body.elapsedSec) || session.durationSec || 0,
          question: String(body.question || '').trim(),
          page: exp.page || session.currentPage || null,
          explanation: exp.explanation,
          createdAt: new Date().toISOString(),
        };
        session.confused = session.confused || [];
        session.confused.push(record);
        saveSession(session);
        emitSse(sid, 'confused', record);
        return sendJson(200, { ok: true, confused: record });
      }

      // Blackboard / slide capture
      const boardMatch = u.pathname.match(/^\/api\/sessions\/([a-zA-Z0-9_-]+)\/board$/);
      if (boardMatch && req.method === 'POST') {
        const sid = boardMatch[1];
        const body = await readJsonBody(req, 20 * 1024 * 1024);
        const session = loadSession(sid);
        if (!session) return sendJson(404, { ok: false, error: 'session-not-found' });
        if (!body.imageBase64) return sendJson(400, { ok: false, error: 'missing-imageBase64' });

        const cleanB64 = String(body.imageBase64).replace(/^data:[^;]+;base64,/, '');
        const boardsDir = path.join(sessionDir(sid), 'boards');
        fs.mkdirSync(boardsDir, { recursive: true });
        const imgName = `board_${Date.now()}.jpg`;
        fs.writeFileSync(path.join(boardsDir, imgName), Buffer.from(cleanB64, 'base64'));

        const book = session.bookId ? textbooks.getBook(session.bookId) : null;
        const matchedPages = book && session.currentPage
          ? [book.pages.find((p) => p.page === session.currentPage)].filter(Boolean)
          : [];

        const vis = await synth.analyzeBlackboard({
          imageBase64: cleanB64,
          bookTitle: (book && book.title) || session.title,
          matchedPages,
          note: String(body.note || '').trim(),
        });

        const record = {
          id: 'bd_' + Date.now().toString(36),
          elapsedSec: Number(body.elapsedSec) || session.durationSec || 0,
          page: session.currentPage || null,
          imageFile: imgName,
          note: String(body.note || '').trim(),
          summary: vis.summary,
          createdAt: new Date().toISOString(),
        };
        session.boards = session.boards || [];
        session.boards.push(record);
        saveSession(session);
        emitSse(sid, 'board', record);
        return sendJson(200, { ok: true, board: record });
      }

      // Finish session & synthesize final notes
      const finishMatch = u.pathname.match(/^\/api\/sessions\/([a-zA-Z0-9_-]+)\/finish$/);
      if (finishMatch && req.method === 'POST') {
        const sid = finishMatch[1];
        const out = await enqueueSessionTask(sid, async () => {
          const session = loadSession(sid);
          if (!session) return { ok: false, statusCode: 404, error: 'session-not-found' };
          const book = session.bookId ? textbooks.getBook(session.bookId) : null;
          const finalRes = await synth.synthesizeFinalNotes({ session, book });

          const dir = sessionDir(sid);
          const safeTitle = String(session.title || 'lecture').replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 40);
          const dateTag = session.startedAt.slice(0, 10);
          const mdName = `${dateTag}_${safeTitle}_${finalRes.pageRange.replace(/[^\w.-]/g, '')}.md`;
          const htmlName = mdName.replace(/\.md$/, '.html');
          const mdPath = path.join(dir, mdName);
          const htmlPath = path.join(dir, htmlName);
          fs.writeFileSync(mdPath, finalRes.markdown, 'utf8');
          fs.writeFileSync(htmlPath, finalRes.html, 'utf8');

          let gdriveSavedPath = '';
          if (config.gdriveDir) {
            try {
              fs.mkdirSync(config.gdriveDir, { recursive: true });
              gdriveSavedPath = path.join(config.gdriveDir, mdName);
              fs.writeFileSync(gdriveSavedPath, finalRes.markdown, 'utf8');
            } catch (e) {
              log('gdrive export failed: ' + ((e && e.message) || e));
              gdriveSavedPath = '';
            }
          }

          let telegramPush = { ok: false, skipped: 'disabled' };
          if (config.autoPushTelegram) {
            telegramPush = await pushLectureToTelegram({
              summary: finalRes.telegramSummary,
              markdownPath: mdPath,
              fileName: mdName,
            });
          }

          session.status = 'finished';
          session.finishedAt = new Date().toISOString();
          session.finalNotes = {
            pageRange: finalRes.pageRange,
            markdownPath: mdPath,
            htmlPath,
            markdownFile: mdName,
            gdriveSavedPath,
            telegramPush,
            telegramSummary: finalRes.telegramSummary,
          };
          saveSession(session);
          emitSse(sid, 'finished', session.finalNotes);
          log(`session finished: ${sid} -> ${mdName}`);
          return {
            ok: true,
            session,
            finalNotes: session.finalNotes,
            markdown: finalRes.markdown,
          };
        });
        return sendJson(out.ok ? 200 : (out.statusCode || 500), out);
      }

      // Export Markdown / HTML
      const exportMatch = u.pathname.match(/^\/api\/sessions\/([a-zA-Z0-9_-]+)\/export\.(md|html)$/);
      if (exportMatch && req.method === 'GET') {
        const [, sid, fmt] = exportMatch;
        const session = loadSession(sid);
        if (!session || !session.finalNotes) return sendJson(404, { ok: false, error: 'notes-not-ready' });
        const target = fmt === 'md' ? session.finalNotes.markdownPath : session.finalNotes.htmlPath;
        if (!target || !fs.existsSync(target)) return sendJson(404, { ok: false, error: 'file-missing' });
        const ct = fmt === 'md' ? 'text/markdown; charset=utf-8' : 'text/html; charset=utf-8';
        res.writeHead(200, {
          'Content-Type': ct,
          'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(path.basename(target))}`,
        });
        return res.end(fs.readFileSync(target));
      }

      // Get full session detail
      const sessionMatch = u.pathname.match(/^\/api\/sessions\/([a-zA-Z0-9_-]+)$/);
      if (sessionMatch && req.method === 'GET') {
        const session = loadSession(sessionMatch[1]);
        if (!session) return sendJson(404, { ok: false, error: 'session-not-found' });
        return sendJson(200, { ok: true, session });
      }

      sendJson(404, { ok: false, error: 'not-found' });
    } catch (err) {
      log('http err: ' + ((err && err.stack) || err));
      sendJson(500, { ok: false, error: (err && err.message) || 'internal-error' });
    }
  });

  function start() {
    asr.startLocalWorker();
    server.listen(config.httpPort, config.httpBind, () => {
      log(`lecture-copilot listening on http://${config.httpBind}:${config.httpPort} (asr=${config.asrMode}:${config.whisperModel})`);
    });
    return server;
  }

  function stop() {
    asr.stop();
    try { server.close(); } catch {}
  }

  return { server, start, stop, config, textbooks, asr, synth };
}

if (require.main === module) {
  const app = createLectureServer();
  app.start();
  const onExit = () => {
    log('shutting down lecture-copilot...');
    app.stop();
    process.exit(0);
  };
  process.on('SIGINT', onExit);
  process.on('SIGTERM', onExit);
}

module.exports = { createLectureServer, loadConfig };
