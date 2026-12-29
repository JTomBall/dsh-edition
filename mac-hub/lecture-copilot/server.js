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

  function isTrustedLanOrTailnet(rawAddr) {
    const ip = String(rawAddr || '').replace(/^::ffff:/, '');
    if (!ip) return false;
    if (ip === '127.0.0.1' || ip === '::1') return true;
    return /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(ip);
  }

  function isAuthorized(req, urlObj) {
    if (isTrustedLanOrTailnet(req.socket && req.socket.remoteAddress)) return true;
    const auth = String(req.headers.authorization || '');
    if (auth === `Bearer ${config.apiToken}`) return true;
    const qToken = urlObj.searchParams.get('token') || '';
    if (qToken && qToken === config.apiToken) return true;
    return false;
  }

  async function renderTextbookPageImage(book, rawPage, widthPx = 1180) {
    if (!book || !book.pdfPath || !fs.existsSync(book.pdfPath)) return null;
    const pNum = Math.max(1, Math.min(Number(book.pageCount || 9999), Math.floor(Number(rawPage) || 0)));
    if (!pNum) return null;
    const cacheDir = path.join(path.dirname(book.pdfPath), 'page_cache');
    fs.mkdirSync(cacheDir, { recursive: true });
    const w = Math.max(480, Math.min(1800, Math.floor(Number(widthPx) || 1180)));
    const outPath = path.join(cacheDir, `p_${pNum}_${w}.jpg`);
    if (fs.existsSync(outPath) && fs.statSync(outPath).size > 1500) return outPath;
    const renderBin = path.join(__dirname, 'pdf_render_page');
    if (!fs.existsSync(renderBin)) return null;
    try {
      await new Promise((resolve, reject) => {
        require('child_process').execFile(
          renderBin,
          [book.pdfPath, String(pNum), outPath, String(w)],
          { timeout: 15000 },
          (err) => err ? reject(err) : resolve()
        );
      });
      if (fs.existsSync(outPath) && fs.statSync(outPath).size > 1500) return outPath;
    } catch (e) {
      log('renderTextbookPageImage err: ' + ((e && e.message) || e));
    }
    return null;
  }

  let latestLectureSignal = null;

  function detectSessionSubject(s) {
    const txt = `${(s && s.title) || ''} ${(s && s.bookTitle) || ''}`;
    if (/財務諸表|財表|财表/.test(txt)) return '財務諸表論';
    if (/簿記|簿记/.test(txt)) return '簿記論';
    return 'その他';
  }

  function emitSseToFinishedViewers(event, payload, excludeSid = '') {
    for (const [sid, set] of sseClients.entries()) {
      if (!set || !set.size || sid === excludeSid) continue;
      const s = loadSession(sid);
      if (s && s.status === 'finished') {
        emitSse(sid, event, payload);
      }
    }
  }

  async function processChunkInternal(sessionId, { audioBuffer, chunkIndex, elapsedSec, ext = 'm4a' }) {
    let targetSid = sessionId;
    let session = loadSession(targetSid);
    if (!session) return { ok: false, statusCode: 404, error: 'session-not-found' };
    let redirectedSessionId = '';

    // Never drop or corrupt audio posted by a stale tab still pointed at an already-finished session
    if (session.status === 'finished') {
      const allNow = listSessions();
      const activeRec = (latestLectureSignal && latestLectureSignal.sessionId
        && allNow.find((s) => s.id === latestLectureSignal.sessionId && s.status === 'recording'))
        || allNow.find((s) => s.status === 'recording');
      if (activeRec) {
        targetSid = activeRec.id;
        session = loadSession(targetSid);
        redirectedSessionId = targetSid;
        log(`chunk auto-redirected from finished ${sessionId} -> active ${targetSid} (${session.title})`);
        emitSse(sessionId, 'rollover', {
          oldSessionId: sessionId,
          newSessionId: targetSid,
          title: session.title,
          subject: detectSessionSubject(session),
        });
      } else {
        const sigFresh = latestLectureSignal && (Date.now() - Number(latestLectureSignal.at || 0) < 4 * 3600 * 1000);
        const newId = 'lec_' + new Date().toISOString().slice(0, 10).replace(/-/g, '') + '_' + crypto.randomBytes(3).toString('hex');
        const newTitle = (sigFresh && latestLectureSignal.fullTitle)
          ? latestLectureSignal.fullTitle
          : `${session.title}（续录 ${new Date().toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit' })}）`;
        const newSess = {
          id: newId,
          title: newTitle,
          bookId: (sigFresh && latestLectureSignal.bookId) || session.bookId || '',
          bookTitle: (sigFresh && latestLectureSignal.bookTitle) || session.bookTitle || '',
          status: 'recording',
          startedAt: new Date().toISOString(),
          finishedAt: '',
          durationSec: 0,
          currentPage: 0,
          chunks: [],
          entries: [],
          confused: [],
          boards: [],
          finalNotes: null,
        };
        saveSession(newSess);
        targetSid = newId;
        session = newSess;
        redirectedSessionId = newId;
        log(`chunk auto-created fresh session ${newId} (${newTitle}) from finished ${sessionId}`);
        emitSse(sessionId, 'rollover', {
          oldSessionId: sessionId,
          newSessionId: newId,
          title: newSess.title,
          subject: detectSessionSubject(newSess),
        });
      }
    }

    const audioHash = crypto.createHash('sha1').update(audioBuffer).digest('hex').slice(0, 12);
    let effectiveChunkIndex = Number(chunkIndex) || 0;
    let effectiveElapsedSec = Number(elapsedSec) || 0;

    // Smart deduplication: only skip exact-same audio retries; never drop brand-new audio when chunkIndex restarts at 0
    const existing = (session.chunks || []).find((c) => Number(c.chunkIndex) === effectiveChunkIndex);
    if (existing) {
      const sameHash = existing.audioHash && existing.audioHash === audioHash;
      const veryRecentNoHash = !existing.audioHash && existing.receivedAt
        && (Date.now() - Date.parse(existing.receivedAt) < 90 * 1000);
      if (sameHash || veryRecentNoHash) {
        return { ok: true, duplicate: true, chunk: existing, ...(redirectedSessionId ? { redirectedSessionId } : {}) };
      }
      const maxIdx = (session.chunks || []).reduce((m, c) => Math.max(m, Number(c.chunkIndex) || 0), -1);
      effectiveChunkIndex = maxIdx + 1;
      effectiveElapsedSec = Math.max(effectiveElapsedSec, (Number(session.durationSec) || 0) + 30);
      log(`chunk index collision on ${targetSid}: remapped ${chunkIndex} -> ${effectiveChunkIndex} (new audioHash=${audioHash})`);
    }

    const dir = sessionDir(targetSid);
    const chunksDir = path.join(dir, 'chunks');
    fs.mkdirSync(chunksDir, { recursive: true });
    const safeExt = String(ext || 'm4a').replace(/[^a-zA-Z0-9]/g, '') || 'm4a';
    const audioPath = path.join(chunksDir, `chunk_${String(effectiveChunkIndex).padStart(4, '0')}.${safeExt}`);
    fs.writeFileSync(audioPath, audioBuffer);

    const book = session.bookId ? textbooks.getBook(session.bookId) : null;
    const initialPrompt = book ? book.whisperPrompt : '';

    const asrRes = await asr.transcribe(audioPath, { language: 'ja', initialPrompt });
    if (!asrRes.ok) {
      return { ok: false, statusCode: 502, error: asrRes.error || 'asr-failed' };
    }

    const transcript = String(asrRes.text || '').trim();
    const match = book
      ? textbooks.matchRelevantPages(book, transcript, {
          prevPage: session.currentPage || 0,
          prevRawPage: session.currentRawPage || 0,
          prevSubBook: session.currentSubBook || '',
          prevChapter: session.currentChapter || '',
          topK: 3,
        })
      : { pages: [], explicitPages: [], bestPage: session.currentPage || 0, linkedExercises: [] };

    const chunkRecord = {
      chunkIndex: effectiveChunkIndex,
      elapsedSec: effectiveElapsedSec,
      audioFile: path.basename(audioPath),
      audioHash,
      text: transcript,
      silent: Boolean(asrRes.silent || !transcript),
      page: match.bestPage || null,
      explicitPages: match.explicitPages || [],
      asrElapsedMs: asrRes.elapsedMs || 0,
      receivedAt: new Date().toISOString(),
    };

    session.chunks = session.chunks || [];
    session.chunks.push(chunkRecord);
    session.durationSec = Math.max(Number(session.durationSec) || 0, effectiveElapsedSec);
    // Page-jump guard: only advance session.currentPage on explicit spoken page numbers or nearby non-chitchat matches (<=400)
    const hasExplicitPage = Array.isArray(match.explicitPages) && match.explicitPages.length > 0;
    const isSanePageJump = (cand) => {
      const c = Number(cand || 0);
      if (!c || c < 1 || c > 400) return false;
      if (hasExplicitPage) return true;
      const prev = Number(session.currentPage || 0);
      if (!prev) return c <= 400;
      return Math.abs(c - prev) <= 60;
    };
    if (hasExplicitPage && isSanePageJump(match.bestPage)) session.currentPage = match.bestPage;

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
        const isOrientationSection = /ガイダンス|確認シート|自己紹介|雑談|寒暄|音声確認|授業開始前|课程结束|杂音/i.test(String(analyzed.section || ''));
        const candPage = isOrientationSection ? null : (analyzed.page || (isSanePageJump(match.bestPage) ? match.bestPage : null));
        const safePage = (analyzed.status === 'chitchat' || isOrientationSection) ? null : (isSanePageJump(candPage) ? candPage : (isSanePageJump(session.currentPage) ? session.currentPage : null));
        const matchedBest = safePage
          ? ((match.pages || []).find((p) => Number(p.page) === Number(safePage)) || (match.pages && match.pages[0]))
          : null;
        const safeRawPage = safePage && matchedBest ? (Number(matchedBest.rawPage || matchedBest.page) || null) : null;
        const safeSubBook = safePage && matchedBest ? String(matchedBest.subBook || '') : '';
        const safeChapter = safePage && matchedBest ? String(matchedBest.chapter || '') : '';
        const safeLinkedExercises = (safePage && !isOrientationSection && analyzed.status !== 'chitchat' && Array.isArray(match.linkedExercises))
          ? match.linkedExercises.slice(0, 3)
          : [];
        entry = {
          id: 'en_' + chunkRecord.chunkIndex,
          chunkIndex: chunkRecord.chunkIndex,
          elapsedSec: chunkRecord.elapsedSec,
          status: analyzed.status,
          page: safePage,
          rawPage: safeRawPage,
          subBook: safeSubBook,
          chapter: safeChapter,
          linkedExercises: safeLinkedExercises,
          section: analyzed.section || '',
          textbookRef: analyzed.textbookRef || '',
          teacherExtras: analyzed.teacherExtras || [],
          examAlerts: analyzed.examAlerts || [],
          vocab: analyzed.vocab || [],
          rawJa: transcript,
          createdAt: new Date().toISOString(),
        };
        if (entry.page && entry.status !== 'chitchat') {
          session.currentPage = entry.page;
          if (safeRawPage) session.currentRawPage = safeRawPage;
          if (safeSubBook) session.currentSubBook = safeSubBook;
          if (safeChapter) session.currentChapter = safeChapter;
        }
        if (book && safeRawPage && entry.status !== 'chitchat') {
          renderTextbookPageImage(book, safeRawPage, 1180).catch(() => {});
          if (safeLinkedExercises.length && safeLinkedExercises[0].rawPage) {
            renderTextbookPageImage(book, safeLinkedExercises[0].rawPage, 1180).catch(() => {});
          }
        }
        session.entries = session.entries || [];
        session.entries.push(entry);
      }
    }

    saveSession(session);
    emitSse(targetSid, 'chunk', { chunk: chunkRecord, entry, currentPage: session.currentPage || 0 });
    return {
      ok: true,
      sessionId: targetSid,
      ...(redirectedSessionId ? { redirectedSessionId } : {}),
      effectiveChunkIndex,
      chunk: chunkRecord,
      entry,
      currentPage: session.currentPage || 0,
    };
  }

  async function finishSessionById(sid) {
    return enqueueSessionTask(sid, async () => {
      const session = loadSession(sid);
      if (!session) return { ok: false, statusCode: 404, error: 'session-not-found' };
      const book = session.bookId ? textbooks.getBook(session.bookId) : null;
      const pageSnapshots = [];
      if (book) {
        const seenRaw = new Set();
        for (const e of (session.entries || [])) {
          if (!e || e.status === 'chitchat' || !e.page || !e.rawPage) continue;
          const rp = Number(e.rawPage);
          if (!rp || seenRaw.has(rp)) continue;
          seenRaw.add(rp);
          const jpgPath = await renderTextbookPageImage(book, rp, 1120);
          if (jpgPath && fs.existsSync(jpgPath)) {
            pageSnapshots.push({
              page: Number(e.page),
              rawPage: rp,
              section: String(e.section || '').trim(),
              dataUri: 'data:image/jpeg;base64,' + fs.readFileSync(jpgPath).toString('base64'),
            });
          }
          if (pageSnapshots.length >= 16) break;
        }
        pageSnapshots.sort((a, b) => a.page - b.page);
      }
      const finalRes = await synth.synthesizeFinalNotes({ session, book, pageSnapshots });

      const dir = sessionDir(sid);
      const safeTitle = String(session.title || 'lecture').replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 48);
      const dateTag = session.startedAt.slice(0, 10);
      const pageSuffix = finalRes.hasRealPages ? `_${finalRes.pageRange.replace(/[^\w.-]/g, '')}` : '';
      const baseName = `${dateTag}_${safeTitle}${pageSuffix}`;
      const mdName = `${baseName}.md`;
      const htmlName = `${baseName}.html`;
      const pdfName = `${baseName}.pdf`;
      const mdPath = path.join(dir, mdName);
      const htmlPath = path.join(dir, htmlName);
      const pdfPath = path.join(dir, pdfName);
      fs.writeFileSync(mdPath, finalRes.markdown, 'utf8');
      fs.writeFileSync(htmlPath, finalRes.html, 'utf8');

      let generatedPdfPath = '';
      const chromeBin = [
        '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
        '/Applications/Chromium.app/Contents/MacOS/Chromium',
      ].find((p) => fs.existsSync(p));
      if (chromeBin) {
        try {
          await new Promise((resolve, reject) => {
            require('child_process').execFile(
              chromeBin,
              ['--headless=new', '--disable-gpu', '--no-sandbox', '--no-pdf-header-footer', `--print-to-pdf=${pdfPath}`, `file://${htmlPath}`],
              { timeout: 30000 },
              (err) => err ? reject(err) : resolve()
            );
          });
          if (fs.existsSync(pdfPath) && fs.statSync(pdfPath).size > 1000) {
            generatedPdfPath = pdfPath;
          }
        } catch (e) {
          log('pdf render failed: ' + ((e && e.message) || e));
        }
      }

      let gdriveSavedPath = '';
      if (config.gdriveDir) {
        try {
          fs.mkdirSync(config.gdriveDir, { recursive: true });
          const srcToCopy = generatedPdfPath || mdPath;
          gdriveSavedPath = path.join(config.gdriveDir, path.basename(srcToCopy));
          fs.copyFileSync(srcToCopy, gdriveSavedPath);
        } catch (e) {
          log('gdrive export failed: ' + ((e && e.message) || e));
          gdriveSavedPath = '';
        }
      }

      let telegramPush = { ok: false, skipped: 'disabled' };
      if (config.autoPushTelegram) {
        telegramPush = await pushLectureToTelegram({
          summary: finalRes.telegramSummary,
          markdownPath: generatedPdfPath || mdPath,
          fileName: generatedPdfPath ? pdfName : mdName,
        });
      }

      session.status = 'finished';
      session.finishedAt = new Date().toISOString();
      session.finalNotes = {
        pageRange: finalRes.pageRange,
        markdownPath: mdPath,
        htmlPath,
        pdfPath: generatedPdfPath,
        markdownFile: mdName,
        pdfFile: generatedPdfPath ? pdfName : '',
        gdriveSavedPath,
        telegramPush,
        telegramSummary: finalRes.telegramSummary,
      };
      saveSession(session);
      emitSse(sid, 'finished', session.finalNotes);
      log(`session finished: ${sid} -> ${generatedPdfPath ? pdfName : mdName}`);
      return {
        ok: true,
        session,
        finalNotes: session.finalNotes,
        markdown: finalRes.markdown,
      };
    });
  }

  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, `http://${req.headers.host || '127.0.0.1'}`);

    // CORS headers for iPad / Safari / local Web UI + Chrome Private Network Access (SharePoint HTTPS -> 127.0.0.1 signal)
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Private-Network', 'true');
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
          latestSignal: latestLectureSignal,
        });
      }

      // Loopback-only automatic lecture title/rollover signal from SharePoint auto-next script
      if (u.pathname === '/api/lecture-signal' && (req.method === 'GET' || req.method === 'POST')) {
        const remIp = String((req.socket && req.socket.remoteAddress) || '');
        const isLoopback = remIp === '127.0.0.1' || remIp === '::1' || remIp === '::ffff:127.0.0.1';
        if (!isLoopback && !isAuthorized(req, u)) {
          return sendJson(401, { ok: false, error: 'unauthorized' });
        }
        let payload = {};
        if (req.method === 'POST') {
          try { payload = await readJsonBody(req, 64 * 1024); } catch {}
        }
        const rawTitle = String(payload.title || u.searchParams.get('title') || '').replace(/\.mp4$/i, '').replace(/\s+/g, ' ').trim();
        const rawSubj = String(payload.subject || u.searchParams.get('subject') || '').trim();
        const evType = String(payload.event || u.searchParams.get('event') || 'playing').trim();
        if (!rawTitle) return sendJson(200, { ok: true, ignored: 'empty-title' });

        const normSubj = /財務諸表|財表|财表/.test(`${rawSubj} ${rawTitle}`)
          ? '財務諸表論'
          : (/簿記|簿记/.test(`${rawSubj} ${rawTitle}`) ? '簿記論' : 'その他');
        const fullTitle = (normSubj !== 'その他' && !new RegExp(normSubj.slice(0, 2)).test(rawTitle))
          ? `${rawTitle}（${normSubj}）`
          : rawTitle;
        const normKey = (s) => String(s || '').replace(/\.mp4$/i, '').replace(/[\s\u3000（）()_]/g, '').toLowerCase();

        const allBooks = textbooks.listBooks();
        const matchedBook = allBooks.find((b) => {
          if (normSubj === '財務諸表論') return /財務諸表|財表|财表/.test(b.title);
          if (normSubj === '簿記論') return /簿記|簿记/.test(b.title);
          return false;
        }) || null;

        const allSessions = listSessions();

        // 1) Exact same title is already recording -> reuse it (and gently notify idle/finished viewers)
        const sameTitleRec = allSessions.find((s) =>
          s.status === 'recording' && (normKey(s.title) === normKey(fullTitle) || normKey(s.title) === normKey(rawTitle))
        );
        if (sameTitleRec) {
          latestLectureSignal = {
            title: rawTitle, fullTitle: sameTitleRec.title, subject: normSubj,
            bookId: sameTitleRec.bookId || (matchedBook ? matchedBook.id : ''),
            bookTitle: sameTitleRec.bookTitle || (matchedBook ? matchedBook.title : ''),
            sessionId: sameTitleRec.id, at: Date.now(),
          };
          emitSseToFinishedViewers('rollover', {
            oldSessionId: '', newSessionId: sameTitleRec.id, title: sameTitleRec.title, subject: normSubj,
          }, sameTitleRec.id);
          return sendJson(200, { ok: true, action: 'same-lecture', sessionId: sameTitleRec.id, title: sameTitleRec.title });
        }

        // 2) Same subject has an active recording session with a different title -> rename (if empty) or rollover
        const subjRecording = allSessions.find((s) => s.status === 'recording' && detectSessionSubject(s) === normSubj);
        if (subjRecording) {
          const curSess = loadSession(subjRecording.id);
          const dryCount = ((curSess && curSess.entries) || []).filter((e) => e.status !== 'chitchat').length;
          if (curSess && dryCount <= 2 && (curSess.chunks || []).length <= 4) {
            curSess.title = fullTitle;
            if (!curSess.bookId && matchedBook) {
              curSess.bookId = matchedBook.id;
              curSess.bookTitle = matchedBook.title;
            }
            saveSession(curSess);
            latestLectureSignal = {
              title: rawTitle, fullTitle, subject: normSubj,
              bookId: curSess.bookId, bookTitle: curSess.bookTitle,
              sessionId: curSess.id, at: Date.now(),
            };
            emitSse(curSess.id, 'snapshot', curSess);
            log(`lecture-signal renamed ${curSess.id} -> ${fullTitle}`);
            return sendJson(200, { ok: true, action: 'renamed', sessionId: curSess.id, title: fullTitle });
          }
          const newId = 'lec_' + new Date().toISOString().slice(0, 10).replace(/-/g, '') + '_' + crypto.randomBytes(3).toString('hex');
          const newSess = {
            id: newId,
            title: fullTitle,
            bookId: matchedBook ? matchedBook.id : (curSess ? curSess.bookId : ''),
            bookTitle: matchedBook ? matchedBook.title : (curSess ? curSess.bookTitle : ''),
            status: 'recording',
            startedAt: new Date().toISOString(),
            finishedAt: '',
            durationSec: 0,
            currentPage: 0,
            chunks: [],
            entries: [],
            confused: [],
            boards: [],
            finalNotes: null,
          };
          saveSession(newSess);
          latestLectureSignal = {
            title: rawTitle, fullTitle, subject: normSubj,
            bookId: newSess.bookId, bookTitle: newSess.bookTitle,
            sessionId: newId, at: Date.now(),
          };
          log(`lecture-signal rollover (${normSubj}): ${subjRecording.id} -> ${newId} (${fullTitle}) event=${evType}`);
          const rollPayload = { oldSessionId: subjRecording.id, newSessionId: newId, title: fullTitle, subject: normSubj };
          emitSse(subjRecording.id, 'rollover', rollPayload);
          emitSseToFinishedViewers('rollover', rollPayload, newId);
          finishSessionById(subjRecording.id).catch((e) => log('auto-finish err: ' + ((e && e.message) || e)));
          return sendJson(200, { ok: true, action: 'rollover', oldSessionId: subjRecording.id, newSessionId: newId, title: fullTitle });
        }

        // 3) No active recording for this subject yet: avoid re-cloning an already-finished identical lecture unless forced
        const sameTitleFinished = allSessions.find((s) =>
          s.status === 'finished' && (normKey(s.title) === normKey(fullTitle) || normKey(s.title) === normKey(rawTitle))
        );
        if (sameTitleFinished && evType !== 'force') {
          latestLectureSignal = {
            title: rawTitle, fullTitle: sameTitleFinished.title, subject: normSubj,
            bookId: sameTitleFinished.bookId || (matchedBook ? matchedBook.id : ''),
            bookTitle: sameTitleFinished.bookTitle || (matchedBook ? matchedBook.title : ''),
            sessionId: sameTitleFinished.id, at: Date.now(),
          };
          return sendJson(200, { ok: true, action: 'already-finished', sessionId: sameTitleFinished.id, title: sameTitleFinished.title });
        }

        // 4) Brand-new lecture detected while idle/archived -> auto-create recording session & pull open tabs over!
        const newId = 'lec_' + new Date().toISOString().slice(0, 10).replace(/-/g, '') + '_' + crypto.randomBytes(3).toString('hex');
        const newSess = {
          id: newId,
          title: fullTitle,
          bookId: matchedBook ? matchedBook.id : '',
          bookTitle: matchedBook ? matchedBook.title : '',
          status: 'recording',
          startedAt: new Date().toISOString(),
          finishedAt: '',
          durationSec: 0,
          currentPage: 0,
          chunks: [],
          entries: [],
          confused: [],
          boards: [],
          finalNotes: null,
        };
        saveSession(newSess);
        latestLectureSignal = {
          title: rawTitle, fullTitle, subject: normSubj,
          bookId: newSess.bookId, bookTitle: newSess.bookTitle,
          sessionId: newId, at: Date.now(),
        };
        log(`lecture-signal auto-created (${normSubj}): ${newId} (${fullTitle}) book=${newSess.bookTitle || 'none'} event=${evType}`);
        emitSseToFinishedViewers('rollover', {
          oldSessionId: '', newSessionId: newId, title: fullTitle, subject: normSubj,
        }, newId);
        return sendJson(200, {
          ok: true,
          action: 'created',
          sessionId: newId,
          title: fullTitle,
          subject: normSubj,
          bookId: newSess.bookId,
          bookTitle: newSess.bookTitle,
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

      if (u.pathname === '/api/books/import-url' && req.method === 'POST') {
        const body = await readJsonBody(req, 2 * 1024 * 1024);
        const rawUrl = String(body.url || '').trim();
        const customTitle = String(body.title || '').trim();
        const mergeFolder = body.mergeFolder !== false;
        if (!rawUrl || !/^https?:\/\//i.test(rawUrl)) {
          return sendJson(400, { ok: false, error: '请输入有效的 Google Drive 文件/文件夹分享链接或 PDF 直链' });
        }

        const fetchBytes = async (targetUrl, timeoutMs = 120000) => {
          const resp = await fetch(targetUrl, {
            redirect: 'follow',
            headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36' },
            signal: AbortSignal.timeout(timeoutMs),
          });
          const ab = await resp.arrayBuffer();
          return {
            ok: resp.ok,
            status: resp.status,
            ct: String(resp.headers.get('content-type') || ''),
            cd: String(resp.headers.get('content-disposition') || ''),
            buf: Buffer.from(ab),
          };
        };

        const downloadOneGdriveOrUrl = async (targetUrl, fileIdHint = '', fallbackName = 'imported.pdf') => {
          let dlUrl = targetUrl;
          let gdId = fileIdHint;
          if (!gdId) {
            const mf = targetUrl.match(/drive\.google\.com\/file\/d\/([a-zA-Z0-9_-]{10,})/i)
              || targetUrl.match(/drive\.google\.com\/(?:open|uc)\?[^#]*\bid=([a-zA-Z0-9_-]{10,})/i)
              || targetUrl.match(/drive\.usercontent\.google\.com\/download\?[^#]*\bid=([a-zA-Z0-9_-]{10,})/i);
            const md = targetUrl.match(/docs\.google\.com\/(document|presentation|spreadsheets)\/d\/([a-zA-Z0-9_-]{10,})/i);
            if (mf) {
              gdId = mf[1];
              dlUrl = `https://drive.usercontent.google.com/download?id=${encodeURIComponent(gdId)}&export=download&confirm=t`;
            } else if (md) {
              gdId = md[2];
              dlUrl = `https://docs.google.com/${md[1]}/d/${encodeURIComponent(gdId)}/export?format=pdf`;
            }
          } else {
            dlUrl = `https://drive.usercontent.google.com/download?id=${encodeURIComponent(gdId)}&export=download&confirm=t`;
          }

          let dl = await fetchBytes(dlUrl);
          if (gdId && dl.buf.length > 0 && dl.buf.subarray(0, 5).toString('ascii') !== '%PDF-') {
            const html = dl.buf.toString('utf8', 0, Math.min(dl.buf.length, 65536));
            const uuidM = html.match(/name="uuid"\s+value="([^"]+)"/i);
            const confM = html.match(/name="confirm"\s+value="([^"]+)"/i);
            if (uuidM || confM) {
              const q = new URLSearchParams({
                id: gdId,
                export: 'download',
                confirm: confM ? confM[1] : 't',
              });
              if (uuidM) q.set('uuid', uuidM[1]);
              dl = await fetchBytes(`https://drive.usercontent.google.com/download?${q.toString()}`);
            }
          }
          if (!dl.ok || dl.buf.length < 16 || dl.buf.subarray(0, 5).toString('ascii') !== '%PDF-') {
            return { ok: false, status: dl.status, isPdf: false };
          }
          let fileName = fallbackName;
          const fnStar = dl.cd.match(/filename\*\s*=\s*(?:UTF-8''|utf-8'')([^;\r\n]+)/i);
          const fnPlain = dl.cd.match(/filename\s*=\s*"?([^";\r\n]+)"?/i);
          if (fnStar) {
            try { fileName = decodeURIComponent(fnStar[1].trim()); } catch {}
          } else if (fnPlain) {
            fileName = fnPlain[1].trim();
          }
          if (!/\.pdf$/i.test(fileName)) fileName += '.pdf';
          return { ok: true, buf: dl.buf, fileName };
        };

        const mergePdfBuffersViaPython = async (bufList) => {
          const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lec-merge-'));
          try {
            const inPaths = [];
            for (let i = 0; i < bufList.length; i++) {
              const p = path.join(tmpDir, `${String(i).padStart(4, '0')}.pdf`);
              fs.writeFileSync(p, bufList[i]);
              inPaths.push(p);
            }
            const outPath = path.join(tmpDir, 'merged.pdf');
            const pyBin = process.env.LECTURE_PYTHON_BIN || 'python3';
            const pyCode = [
              'import sys',
              'from pypdf import PdfWriter',
              'w = PdfWriter()',
              'for p in sys.argv[2:]:',
              '    try: w.append(p)',
              '    except Exception as e: print("skip", p, e, file=sys.stderr)',
              'with open(sys.argv[1], "wb") as f: w.write(f)',
            ].join('\n');
            await new Promise((resolve, reject) => {
              const cp = require('child_process').execFile(pyBin, ['-c', pyCode, outPath, ...inPaths], { timeout: 120000 }, (err) => {
                if (err) reject(err); else resolve();
              });
              cp.on('error', reject);
            });
            return fs.readFileSync(outPath);
          } finally {
            try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
          }
        };

        // Case A: Google Drive Folder share link
        const mFolder = rawUrl.match(/drive\.google\.com\/drive\/(?:u\/\d+\/)?folders\/([a-zA-Z0-9_-]{10,})/i);
        if (mFolder) {
          const folderId = mFolder[1];
          let resourceKey = '';
          try {
            const parsedU = new URL(rawUrl);
            resourceKey = parsedU.searchParams.get('resourcekey') || parsedU.searchParams.get('resourceKey') || '';
          } catch {}
          const rkQuery = resourceKey ? `&resourcekey=${encodeURIComponent(resourceKey)}` : '';

          let html = '';
          let lastStatus = 0;
          let folderTitle = customTitle || '';
          const found = [];
          const seenIds = new Set();

          // Strategy 1: embeddedfolderview (fast, clean HTML when publicly shared)
          const listRes = await fetchBytes(`https://drive.google.com/embeddedfolderview?id=${encodeURIComponent(folderId)}${rkQuery}#list`, 30000);
          lastStatus = listRes.status;
          if (listRes.ok) {
            html = listRes.buf.toString('utf8');
            const titleM = html.match(/<title>([^<]+)<\/title>/i);
            if (!folderTitle && titleM) folderTitle = titleM[1].replace(/\s*-\s*Google Drive\s*$/i, '').trim();
            const entryRe = /href="https:\/\/drive\.google\.com\/file\/d\/([a-zA-Z0-9_-]{10,})\/view[^"]*"[^>]*>[\s\S]*?<div[^>]*class="flip-entry-title"[^>]*>([^<]+)<\/div>/gi;
            let em;
            while ((em = entryRe.exec(html)) !== null) {
              const fid = em[1];
              const fname = em[2].replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"').trim();
              if (!seenIds.has(fid)) {
                seenIds.add(fid);
                found.push({ id: fid, name: fname });
              }
            }
          }

          // Strategy 2: fallback to standard drive/folders page (works even when embeddedfolderview returns 401/403 on some shared folders)
          if (!found.length) {
            const mainUrl = `https://drive.google.com/drive/folders/${encodeURIComponent(folderId)}?usp=sharing${rkQuery}`;
            const mainRes = await fetchBytes(mainUrl, 30000);
            lastStatus = mainRes.status || lastStatus;
            if (mainRes.ok) {
              const mHtml = mainRes.buf.toString('utf8');
              const isLoginWall = /accounts\.google\.com\/(?:v3\/signin|ServiceLogin)/i.test(mHtml);
              if (!isLoginWall) {
                const tM = mHtml.match(/<title>([^<]+)<\/title>/i);
                if (!folderTitle && tM) folderTitle = tM[1].replace(/\s*-\s*Google Drive\s*$/i, '').trim();
                // Extract pairs of [fileId, filename.pdf] from Google Drive's serialized _DRIVE_ivd JSON blob
                const unescaped = mHtml
                  .replace(/\\x22/g, '"')
                  .replace(/\\x5b/g, '[')
                  .replace(/\\x5d/g, ']')
                  .replace(/\\u003d/g, '=')
                  .replace(/\\u0026/g, '&');
                const pdfPairRe = /\["([a-zA-Z0-9_-]{20,45})"\s*,\s*\[[^\]]*\]\s*,\s*"([^"\\]{1,180}\.pdf)"/gi;
                let pm;
                while ((pm = pdfPairRe.exec(unescaped)) !== null) {
                  if (pm[1] !== folderId && !seenIds.has(pm[1])) {
                    seenIds.add(pm[1]);
                    found.push({ id: pm[1], name: pm[2].trim() });
                  }
                }
                if (!found.length) {
                  const altRe = /drive\.google\.com\/file\/d\/([a-zA-Z0-9_-]{15,})/gi;
                  let am;
                  while ((am = altRe.exec(unescaped)) !== null) {
                    if (am[1] !== folderId && !seenIds.has(am[1])) {
                      seenIds.add(am[1]);
                      found.push({ id: am[1], name: `file-${found.length + 1}.pdf` });
                    }
                  }
                }
              } else {
                lastStatus = 401;
              }
            }
          }

          if (!folderTitle) folderTitle = `GDrive-${folderId.slice(0, 6)}`;

          if (!found.length) {
            const authHint = (lastStatus === 401 || lastStatus === 403)
              ? `该 Google Drive 文件夹当前为「受限/私密权限」（HTTP ${lastStatus}），服务器无登录态无法读取。请在 Google Drive 右键该文件夹 →「共享」→ 将常规访问权限改为「知道链接的任何人（查看者）」后再重试，或直接点上方「📂 选整个文件夹」本地上传。`
              : '未能从该 Google Drive 文件夹读取到 PDF 文件列表（请确认文件夹已设为「知道链接的任何人可查看」，且 PDF 直接放在该文件夹内而非嵌套子文件夹）。';
            return sendJson(lastStatus === 401 || lastStatus === 403 ? 403 : 400, { ok: false, error: authHint });
          }

          found.sort((a, b) => a.name.localeCompare(b.name, 'ja', { numeric: true }));
          const pdfs = [];
          let totalBytes = 0;
          for (const item of found.slice(0, 50)) {
            const one = await downloadOneGdriveOrUrl('', item.id, item.name);
            if (one.ok) {
              totalBytes += one.buf.length;
              if (totalBytes > 250 * 1024 * 1024) break;
              pdfs.push({ name: one.fileName || item.name, buf: one.buf });
            }
          }
          if (!pdfs.length) {
            return sendJson(400, { ok: false, error: `文件夹里找到 ${found.length} 个项目，但均不是可公开下载的 PDF 文件` });
          }

          if (mergeFolder && pdfs.length > 1) {
            const mergedBuf = await mergePdfBuffersViaPython(pdfs.map((x) => x.buf));
            const result = await textbooks.ingestPdfBuffer({
              buffer: mergedBuf,
              fileName: `${folderTitle}.pdf`,
              title: folderTitle,
            });
            if (!result.ok) return sendJson(500, result);
            const b = result.book;
            log(`imported merged GDrive folder ${b.id}: ${b.title} (${pdfs.length} PDFs -> ${b.pageCount} pages, ${b.glossary.length} terms)`);
            return sendJson(200, {
              ok: true,
              folderMode: 'merged',
              importedCount: pdfs.length,
              cachedBytes: mergedBuf.length,
              book: {
                id: b.id, title: b.title, fileName: b.fileName,
                pageCount: b.pageCount, ocrPendingPages: b.ocrPendingPages,
                glossary: b.glossary, whisperPrompt: b.whisperPrompt, createdAt: b.createdAt,
              },
            });
          } else {
            const booksOut = [];
            for (const p of pdfs) {
              const r = await textbooks.ingestPdfBuffer({
                buffer: p.buf,
                fileName: p.name,
                title: p.name.replace(/\.pdf$/i, ''),
              });
              if (r.ok && r.book) booksOut.push({ id: r.book.id, title: r.book.title, pageCount: r.book.pageCount, glossary: r.book.glossary });
            }
            log(`imported GDrive folder batch: ${booksOut.length} separate books`);
            return sendJson(200, {
              ok: true,
              folderMode: 'separate',
              importedCount: booksOut.length,
              cachedBytes: totalBytes,
              books: booksOut,
              book: booksOut[0] || null,
            });
          }
        }

        // Case B: Single Google Drive file or direct PDF URL
        const single = await downloadOneGdriveOrUrl(rawUrl, '', customTitle ? `${customTitle}.pdf` : 'imported.pdf');
        if (!single.ok) {
          return sendJson(400, {
            ok: false,
            error: '下载到的不是 PDF 文件（常见原因：Google Drive 链接未设为「知道链接的任何人可查看」）',
          });
        }
        if (single.buf.length > 150 * 1024 * 1024) {
          return sendJson(413, { ok: false, error: 'PDF 文件超过 150MB 限制' });
        }
        const title = customTitle || single.fileName.replace(/\.pdf$/i, '');
        const result = await textbooks.ingestPdfBuffer({ buffer: single.buf, fileName: single.fileName, title });
        if (!result.ok) return sendJson(500, result);
        const b = result.book;
        log(`imported textbook from URL ${b.id}: ${b.title} (${b.pageCount} pages, ${b.glossary.length} terms, ${(single.buf.length / 1048576).toFixed(1)}MB)`);
        return sendJson(200, {
          ok: true,
          cachedBytes: single.buf.length,
          book: {
            id: b.id, title: b.title, fileName: b.fileName,
            pageCount: b.pageCount, ocrPendingPages: b.ocrPendingPages,
            glossary: b.glossary, whisperPrompt: b.whisperPrompt, createdAt: b.createdAt,
          },
        });
      }

      if (u.pathname === '/api/books/upload-merge' && req.method === 'POST') {
        const body = await readJsonBody(req, 160 * 1024 * 1024);
        const files = Array.isArray(body.files) ? body.files : [];
        const customTitle = String(body.title || '').trim() || '合并课本';
        if (!files.length) return sendJson(400, { ok: false, error: '未收到任何 PDF 文件' });
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lec-upmerge-'));
        try {
          const sorted = [...files].sort((a, b) => String(a.fileName || '').localeCompare(String(b.fileName || ''), 'ja', { numeric: true }));
          const inPaths = [];
          for (let i = 0; i < sorted.length; i++) {
            const buf = Buffer.from(String(sorted[i].pdfBase64 || '').replace(/^data:[^;]+;base64,/, ''), 'base64');
            if (buf.length > 16 && buf.subarray(0, 5).toString('ascii') === '%PDF-') {
              const p = path.join(tmpDir, `${String(i).padStart(4, '0')}.pdf`);
              fs.writeFileSync(p, buf);
              inPaths.push(p);
            }
          }
          if (!inPaths.length) return sendJson(400, { ok: false, error: '所选文件夹内没有有效的 PDF 文件' });
          let finalBuf;
          if (inPaths.length === 1) {
            finalBuf = fs.readFileSync(inPaths[0]);
          } else {
            const outPath = path.join(tmpDir, 'merged.pdf');
            const pyBin = process.env.LECTURE_PYTHON_BIN || 'python3';
            const pyCode = 'import sys\nfrom pypdf import PdfWriter\nw=PdfWriter()\nfor p in sys.argv[2:]:\n  try: w.append(p)\n  except Exception: pass\nwith open(sys.argv[1],"wb") as f: w.write(f)\n';
            await new Promise((resolve, reject) => {
              require('child_process').execFile(pyBin, ['-c', pyCode, outPath, ...inPaths], { timeout: 120000 }, (err) => err ? reject(err) : resolve());
            });
            finalBuf = fs.readFileSync(outPath);
          }
          const result = await textbooks.ingestPdfBuffer({ buffer: finalBuf, fileName: `${customTitle}.pdf`, title: customTitle });
          if (!result.ok) return sendJson(500, result);
          const b = result.book;
          log(`uploaded merged local folder ${b.id}: ${b.title} (${inPaths.length} PDFs -> ${b.pageCount} pages)`);
          return sendJson(200, {
            ok: true,
            importedCount: inPaths.length,
            book: { id: b.id, title: b.title, fileName: b.fileName, pageCount: b.pageCount, ocrPendingPages: b.ocrPendingPages, glossary: b.glossary },
          });
        } finally {
          try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
        }
      }

      const bookSearchMatch = u.pathname.match(/^\/api\/books\/([a-zA-Z0-9_-]+)\/search$/);
    if (bookSearchMatch && req.method === 'GET') {
      const bookId = bookSearchMatch[1];
      const book = textbooks.getBook(bookId);
      if (!book) return sendJson(404, { ok: false, error: 'book-not-found' });
      const q = String(u.searchParams.get('q') || '').trim();
      const kind = String(u.searchParams.get('kind') || 'all').trim();
      const limit = Number(u.searchParams.get('limit')) || 12;
      const results = q ? textbooks.searchBookPages(book, q, { kind, limit }) : [];
      const struct = textbooks.buildStructuralIndex(book);
      return sendJson(200, { ok: true, query: q, kind, subBooks: struct.subBooks, results });
    }

    const bookPageImgMatch = u.pathname.match(/^\/api\/books\/([a-zA-Z0-9_-]+)\/page-image\/(\d+)$/);
      if (bookPageImgMatch && req.method === 'GET') {
        const [, bookId, rawPageStr] = bookPageImgMatch;
        const book = textbooks.getBook(bookId);
        if (!book) return sendJson(404, { ok: false, error: 'book-not-found' });
        const widthPx = Number(u.searchParams.get('w')) || 1180;
        const jpgPath = await renderTextbookPageImage(book, Number(rawPageStr), widthPx);
        if (!jpgPath || !fs.existsSync(jpgPath)) return sendJson(404, { ok: false, error: 'page-render-unavailable' });
        res.writeHead(200, {
          'Content-Type': 'image/jpeg',
          'Cache-Control': 'public, max-age=86400',
        });
        return res.end(fs.readFileSync(jpgPath));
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
        const out = await finishSessionById(sid);
        return sendJson(out.ok ? 200 : (out.statusCode || 500), out);
      }

      // Export Markdown / HTML / PDF
      const exportMatch = u.pathname.match(/^\/api\/sessions\/([a-zA-Z0-9_-]+)\/export\.(md|html|pdf)$/);
      if (exportMatch && req.method === 'GET') {
        const [, sid, fmt] = exportMatch;
        const session = loadSession(sid);
        if (!session || !session.finalNotes) return sendJson(404, { ok: false, error: 'notes-not-ready' });
        const target = fmt === 'md'
          ? session.finalNotes.markdownPath
          : (fmt === 'pdf' ? session.finalNotes.pdfPath : session.finalNotes.htmlPath);
        if (!target || !fs.existsSync(target)) return sendJson(404, { ok: false, error: 'file-missing' });
        const ct = fmt === 'md'
          ? 'text/markdown; charset=utf-8'
          : (fmt === 'pdf' ? 'application/pdf' : 'text/html; charset=utf-8');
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
