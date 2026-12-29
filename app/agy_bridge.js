/* ===========================================================================
 * 大肥鱼自用版专属 · Google Antigravity 首席参谋桥接模块（Windows & Mac mini 通用）
 * ---------------------------------------------------------------------------
 * 仅用于 DSH 自用版（asus-local）与 Mac mini 家庭中枢（mac-hub），不进入公开统合版。
 * 严格通过官方 Antigravity CLI（`agy`）无头流式接口调用：
 * - 复用本机 Google Antigravity 统一登录认证与订阅额度（零额外 API 费用）
 * - 默认走「首席参谋模式（advisor）」：不强制 --mode auto，保留创造性、洞察力与
 *   安全边界，随时可通过 /agy mode 切换为实战编辑（exec）或全权委托（full）
 * - 支持 --conversation <id> 多轮持久化、实时 typing 脉冲、携带大肥鱼实时情报快照
 *   会诊（/consult 或 /agy brief）、跨端同步到 Mac mini M4 Pro
 * =========================================================================== */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFile } = require('child_process');

const MODE_META = Object.freeze({
  advisor: {
    id: 'advisor',
    label: '🧠 首席参谋（创造性规划与洞察，安全不乱动文件）',
    shortLabel: '首席参谋',
    cliArgs: [], // 默认自然模式，不强制 --mode auto
  },
  exec: {
    id: 'exec',
    label: '✍️ 实战编辑（可直接修改工作区代码与文档）',
    shortLabel: '实战编辑',
    cliArgs: ['--mode', 'accept-edits'],
  },
  full: {
    id: 'full',
    label: '⚡ 全权委托（允许直接读写与执行命令）',
    shortLabel: '全权委托',
    cliArgs: ['--dangerously-skip-permissions'],
  },
});

const DIRECTIVE_TYPES = Object.freeze([
  'FISH_SAY',
  'FISH_REMIND',
  'FISH_CAL',
  'FISH_WATCH_MARKET',
  'FISH_WATCH_PRICE',
  'FISH_PKG',
  'FISH_MAIL',
  'FISH_PORTFOLIO',
  'FISH_GUARD',
  'FISH_LEDGER',
  'FISH_PUSH',
  'FISH_CMD',
]);
const DIRECTIVE_TYPE_SET = new Set(DIRECTIVE_TYPES);

/**
 * 从参谋回复中安全解析白名单隐藏指令标签：[[FISH_<TYPE>:{...}]]
 * 使用括号配平扫描 JSON 对象，避免内容中含方括号或嵌套数组时被普通正则截断。
 */
function extractDirectives(rawText) {
  const src = String(rawText || '');
  if (!src.includes('[[FISH_')) {
    return { cleanText: src, directives: [] };
  }
  const directives = [];
  const spans = [];
  let cursor = 0;

  while (cursor < src.length) {
    const start = src.indexOf('[[FISH_', cursor);
    if (start < 0) break;
    const colonIdx = src.indexOf(':', start + 2);
    if (colonIdx < 0 || colonIdx - start > 40) {
      cursor = start + 7;
      continue;
    }
    const type = src.slice(start + 2, colonIdx).trim().toUpperCase();
    if (!DIRECTIVE_TYPE_SET.has(type)) {
      cursor = colonIdx + 1;
      continue;
    }
    // 跳过冒号后的空白，找到 JSON 起始 '{'
    let j = colonIdx + 1;
    while (j < src.length && /\s/.test(src[j])) j += 1;
    if (src[j] !== '{') {
      cursor = j + 1;
      continue;
    }
    let depth = 0;
    let inStr = false;
    let escaped = false;
    let jsonEnd = -1;
    for (let k = j; k < src.length; k += 1) {
      const ch = src[k];
      if (inStr) {
        if (escaped) {
          escaped = false;
        } else if (ch === '\\') {
          escaped = true;
        } else if (ch === '"') {
          inStr = false;
        }
        continue;
      }
      if (ch === '"') {
        inStr = true;
      } else if (ch === '{') {
        depth += 1;
      } else if (ch === '}') {
        depth -= 1;
        if (depth === 0) {
          jsonEnd = k;
          break;
        }
      }
    }
    if (jsonEnd < 0) {
      cursor = j + 1;
      continue;
    }
    let closePos = jsonEnd + 1;
    while (closePos < src.length && /\s/.test(src[closePos])) closePos += 1;
    if (src.slice(closePos, closePos + 2) !== ']]') {
      cursor = jsonEnd + 1;
      continue;
    }
    const jsonRaw = src.slice(j, jsonEnd + 1);
    let payload = null;
    try {
      const parsed = JSON.parse(jsonRaw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        payload = parsed;
      }
    } catch {}
    if (payload) {
      directives.push({ type, payload });
      spans.push([start, closePos + 2]);
      cursor = closePos + 2;
    } else {
      cursor = closePos + 2;
    }
  }

  if (!spans.length) {
    return { cleanText: src, directives: [] };
  }
  let out = '';
  let last = 0;
  for (const [s, e] of spans) {
    out += src.slice(last, s);
    last = e;
  }
  out += src.slice(last);
  const cleanText = out
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return { cleanText, directives };
}

/**
 * 构造子进程 env：在 Windows 上保留原有 Path 大小写键名，避免 spread 后写 env.PATH
 * 覆盖掉 System32 / WindowsPowerShell 导致子进程找不到 powershell。
 */
function buildChildEnv(bin) {
  const env = { ...process.env };
  if (process.platform === 'win32') {
    const agyDir = path.dirname(bin);
    const pathKey = Object.keys(env).find((k) => k.toLowerCase() === 'path') || 'PATH';
    const curPath = String(env[pathKey] || '');
    if (agyDir && agyDir !== '.' && !curPath.toLowerCase().includes(agyDir.toLowerCase())) {
      env[pathKey] = curPath ? `${agyDir};${curPath}` : agyDir;
    }
  }
  return env;
}

function normalizeMode(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (s === 'exec' || s === 'edit' || s === 'edits' || s === '实战' || s === '编辑') return 'exec';
  if (s === 'full' || s === 'all' || s === 'yolo' || s === '全权' || s === '放行') return 'full';
  return 'advisor';
}

function resolveAgyBinary(customPath = '') {
  const candidates = [];
  if (customPath) candidates.push(String(customPath).trim());
  if (process.env.AGY_BIN) candidates.push(String(process.env.AGY_BIN).trim());
  if (process.platform === 'win32') {
    const localApp = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    candidates.push(path.join(localApp, 'agy', 'bin', 'agy.exe'));
    candidates.push(path.join(os.homedir(), '.local', 'bin', 'agy.exe'));
  } else {
    candidates.push(path.join(os.homedir(), '.local', 'bin', 'agy'));
    candidates.push('/opt/homebrew/bin/agy');
    candidates.push('/usr/local/bin/agy');
  }
  for (const p of candidates) {
    if (!p) continue;
    try {
      if (fs.existsSync(p) && fs.statSync(p).isFile()) return p;
    } catch {}
  }
  return process.platform === 'win32' ? 'agy.exe' : 'agy';
}

function defaultWorkspaceDir() {
  if (process.platform === 'win32') {
    const pref = 'f:\\DSH\\2026 12 03 →gemini';
    try {
      if (fs.existsSync(pref) && fs.statSync(pref).isDirectory()) return pref;
    } catch {}
  } else {
    const macCandidates = [
      path.join(os.homedir(), 'fishpet-hub'),
      path.join(os.homedir(), 'Workspace'),
    ];
    for (const c of macCandidates) {
      try {
        if (fs.existsSync(c) && fs.statSync(c).isDirectory()) return c;
      } catch {}
    }
  }
  return os.homedir();
}

function readJsonSafe(file, fallback = {}) {
  try {
    if (file && fs.existsSync(file)) {
      return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) || fallback;
    }
  } catch {}
  return fallback;
}

function writeJsonSafe(file, data) {
  if (!file) return false;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n', 'utf8');
    return true;
  } catch {
    return false;
  }
}

function formatHm(date = new Date()) {
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

function execSimple(bin, args, timeoutMs = 10000) {
  return new Promise((resolve) => {
    try {
      execFile(bin, args, { timeout: timeoutMs, windowsHide: true, maxBuffer: 512 * 1024 }, (err, stdout, stderr) => {
        resolve({
          ok: !err,
          code: err && typeof err.code === 'number' ? err.code : (err ? 1 : 0),
          stdout: String(stdout || '').trim(),
          stderr: String(stderr || '').trim(),
          error: err ? String(err.message || err) : '',
        });
      });
    } catch (e) {
      resolve({ ok: false, code: 1, stdout: '', stderr: '', error: String((e && e.message) || e) });
    }
  });
}

function createAgyBridge(options = {}) {
  const stateFile = options.stateFile || path.join(os.homedir(), '.fishpet-agy-bridge.json');
  const hostLabel = String(options.hostLabel || (process.platform === 'darwin' ? 'Mac mini 永续家庭中枢' : 'Windows 主力电脑'));
  const petName = String(options.petName || '大肥鱼');
  const log = typeof options.log === 'function' ? options.log : () => {};
  const getContextSnapshot = typeof options.getContextSnapshot === 'function' ? options.getContextSnapshot : async () => '';
  const onDirective = typeof options.onDirective === 'function' ? options.onDirective : null;
  const onTurnComplete = typeof options.onTurnComplete === 'function' ? options.onTurnComplete : null;
  const onEscalationComplete = typeof options.onEscalationComplete === 'function' ? options.onEscalationComplete : null;
  // 2026-12-22：将默认硬超时上限从 4 分钟延长至 20 分钟（1200s），配合阶梯间隔心跳与活跃续命看门狗
  const defaultTimeoutSec = Math.max(120, Number(options.timeoutSec) || 1200);
  const idleAbortSec = Math.max(180, Number(options.idleAbortSec) || 360); // 彻底无任何输出满 6 分钟才判假死中止
  const HEARTBEAT_STEPS_SEC = [30, 45, 60, 90, 120, 180]; // 递增阶梯进度提醒间隔（30s -> +45s -> +60s -> +90s -> +120s -> 每180s）

  const persisted = readJsonSafe(stateFile, {});
  const persistedWatch = persisted.usageWatch && typeof persisted.usageWatch === 'object' ? persisted.usageWatch : {};
  const persistedEsc = persisted.escalation && typeof persisted.escalation === 'object' ? persisted.escalation : {};
  const state = {
    binPath: String(persisted.binPath || ''),
    cwd: String(persisted.cwd || '') || defaultWorkspaceDir(),
    mode: normalizeMode(persisted.mode || 'advisor'),
    model: String(persisted.model || ''),
    conversationId: String(persisted.conversationId || ''),
    turnCount: Number(persisted.turnCount) || 0,
    lastActiveAt: Number(persisted.lastActiveAt) || 0,
    history: Array.isArray(persisted.history) ? persisted.history.slice(0, 8) : [],
    deferredInterjections: Array.isArray(persisted.deferredInterjections) ? persisted.deferredInterjections.slice(-10) : [],
    activeTurn: (persisted.activeTurn && typeof persisted.activeTurn === 'object' && persisted.activeTurn.prompt) ? persisted.activeTurn : null,
    usageWatch: {
      enabled: persistedWatch.enabled !== false, // 默认开启额度重置提醒（Telegram + Bark）
      pendingResets: persistedWatch.pendingResets && typeof persistedWatch.pendingResets === 'object' ? persistedWatch.pendingResets : {},
      notifiedKeys: persistedWatch.notifiedKeys && typeof persistedWatch.notifiedKeys === 'object' ? persistedWatch.notifiedKeys : {},
      lastCheckedAt: Number(persistedWatch.lastCheckedAt) || 0,
    },
    escalation: {
      enabled: persistedEsc.enabled !== false, // 默认开启事件反向唤醒（异动自动快评）
      cooldownMinutes: Math.max(5, Math.min(240, Number(persistedEsc.cooldownMinutes) || 30)),
      quietStartHour: Number.isFinite(Number(persistedEsc.quietStartHour)) ? Number(persistedEsc.quietStartHour) : 0,
      quietEndHour: Number.isFinite(Number(persistedEsc.quietEndHour)) ? Number(persistedEsc.quietEndHour) : 7,
      lastFiredByKey: persistedEsc.lastFiredByKey && typeof persistedEsc.lastFiredByKey === 'object' ? persistedEsc.lastFiredByKey : {},
    },
  };

  let activeRun = null; // { child, startedAt, promptPreview, aborted, forceAbort }
  let pendingInterjections = []; // [{ chatId, prompt, forceNew, includeContext, isLocked, notifier, queuedAt }]
  let interruptRequestedForQueue = false;
  const busyFlagFile = stateFile ? path.join(path.dirname(stateFile), 'agy-busy.flag') : '';

  function setBusyFlag(busy) {
    if (!busyFlagFile) return;
    try {
      if (busy) {
        fs.mkdirSync(path.dirname(busyFlagFile), { recursive: true });
        fs.writeFileSync(busyFlagFile, JSON.stringify({ pid: process.pid, at: Date.now() }), 'utf8');
      } else if (fs.existsSync(busyFlagFile)) {
        fs.unlinkSync(busyFlagFile);
      }
    } catch {}
  }

  function syncPendingInterjectionsToDisk() {
    try {
      state.deferredInterjections = pendingInterjections.slice(-10).map((it) => ({
        chatId: it.chatId,
        prompt: it.prompt,
        forceNew: Boolean(it.forceNew),
        includeContext: Boolean(it.includeContext),
        isLocked: it.isLocked !== false,
        queuedAt: Number(it.queuedAt) || Date.now(),
      }));
      saveState();
    } catch {}
  }
  let activeEscalation = null; // { startedAt, key }
  let lastEscalationBrief = null; // { at, category, title, summary, analysis }
  let usagePollTimer = null;
  let usageTickTimer = null;
  let usageResetHandler = null;
  let usageRefreshing = false;

  function saveState() {
    writeJsonSafe(stateFile, state);
  }

  function getBinary() {
    return resolveAgyBinary(state.binPath);
  }

  function getWorkingDir() {
    if (state.cwd) {
      try {
        if (fs.existsSync(state.cwd) && fs.statSync(state.cwd).isDirectory()) return state.cwd;
      } catch {}
    }
    state.cwd = defaultWorkspaceDir();
    return state.cwd;
  }

  function setWorkingDir(nextDir) {
    const resolved = path.resolve(String(nextDir || '').trim().replace(/^~(?=$|[\\/])/, os.homedir()));
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
      return { ok: false, error: `目录不存在：${resolved}` };
    }
    state.cwd = resolved;
    saveState();
    return { ok: true, cwd: state.cwd };
  }

  function setMode(rawMode) {
    state.mode = normalizeMode(rawMode);
    saveState();
    return MODE_META[state.mode];
  }

  function setModel(rawModel) {
    const val = String(rawModel || '').trim();
    state.model = /^(default|auto|none|reset|默认|清空)$/i.test(val) ? '' : val;
    saveState();
    return state.model;
  }

  function resetConversation() {
    const prev = state.conversationId;
    state.conversationId = '';
    state.turnCount = 0;
    saveState();
    return prev;
  }

  const chatLogFile = stateFile ? path.join(path.dirname(stateFile), 'hakimi-chat-log.json') : '';
  let liveRunMeta = null;

  function loadChatLog() {
    if (!chatLogFile || !fs.existsSync(chatLogFile)) return [];
    try {
      const raw = JSON.parse(fs.readFileSync(chatLogFile, 'utf8'));
      return Array.isArray(raw && raw.items) ? raw.items : (Array.isArray(raw) ? raw : []);
    } catch { return []; }
  }

  function cleanDisplayPrompt(raw) {
    let s = String(raw || '').trim();
    if (!s) return { prompt: '', attachments: [] };
    s = s.replace(/^<USER_REQUEST>\s*/i, '').replace(/\s*<\/USER_REQUEST>[\s\S]*$/i, '').trim();
    s = s.replace(/^\[Telegram\s*·[^\]]+\]\s*/i, '').trim();
    s = s.replace(/^\[主人在上一轮执行期间[^\]]+\]\s*/i, '').trim();
    s = s.replace(/^\[主人中途打断了[^\]]+\]\s*/i, '').trim();
    const atts = [];
    // Extract filenames from FishPet inbox paths
    const pathMatches = s.matchAll(/fishpet-agy-inbox[\\/]\d+-([^\s，,\]\n]+)/gi);
    for (const m of pathMatches) {
      if (m[1]) atts.push(m[1].trim());
    }
    // Convert single-file wrapper into clean caption
    const singleNote = s.match(/主人附言[：:]\s*([\s\S]+)$/);
    if (singleNote && /\[主人通过\s*(?:Telegram|J\.A\.R\.V\.I\.S\.)/.test(s)) {
      s = singleNote[1].trim();
    } else if (/^\[主人通过\s*(?:Telegram|J\.A\.R\.V\.I\.S\.)[^\]]+\]$/.test(s)) {
      s = atts.length ? `📎 发送了 ${atts.join(', ')}` : '📎 发送了图片/附件';
    } else {
      // Multi-item interjection list: simplify embedded file blocks line by line
      s = s.replace(/\[主人通过\s*(?:Telegram|J\.A\.R\.V\.I\.S\.)[^\]]+\]\s*(?:主人附言[：:]\s*)?/g, '📷 ');
    }
    return { prompt: s.trim().slice(0, 4000), attachments: [...new Set(atts)] };
  }

  let transcriptCache = { convId: '', mtimeMs: 0, size: 0, items: [] };
  function readAntigravityTranscriptTurns(conversationId, limit = 80) {
    const cid = String(conversationId || '').trim();
    if (!cid) return [];
    const filePath = path.join(os.homedir(), '.gemini', 'antigravity-cli', 'brain', cid, '.system_generated', 'logs', 'transcript.jsonl');
    try {
      if (!fs.existsSync(filePath)) return [];
      const st = fs.statSync(filePath);
      if (transcriptCache.convId === cid && transcriptCache.mtimeMs === st.mtimeMs && transcriptCache.size === st.size) {
        return transcriptCache.items.slice(-limit);
      }
      // Read tail (up to 4 MB) so parsing stays instant even on long sessions
      const maxBytes = 4 * 1024 * 1024;
      const startPos = Math.max(0, st.size - maxBytes);
      const len = st.size - startPos;
      const fd = fs.openSync(filePath, 'r');
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, startPos);
      fs.closeSync(fd);
      let text = buf.toString('utf8');
      if (startPos > 0) {
        const nl = text.indexOf('\n');
        if (nl >= 0) text = text.slice(nl + 1);
      }
      const lines = text.split('\n');
      const turns = [];
      let curUser = null;
      let curReply = '';
      let curReplyAt = '';
      let curRespIdx = 0;

      const flushTurn = () => {
        if (!curUser || !curReply) return;
        const cleaned = cleanDisplayPrompt(curUser.raw);
        if (!cleaned.prompt && !cleaned.attachments.length) return;
        const atIso = curReplyAt || curUser.at || new Date().toISOString();
        const isTg = /\[Telegram\s*·/i.test(curUser.raw);
        const isJarvis = /J\.A\.R\.V\.I\.S\.\s*网页端/.test(curUser.raw);
        turns.push({
          id: `tr_${curUser.idx}_${curRespIdx}`,
          at: new Date(Date.parse(atIso) || Date.now()).toISOString(),
          source: isJarvis ? 'jarvis' : (isTg ? 'telegram' : 'antigravity'),
          prompt: cleaned.prompt,
          reply: curReply.slice(0, 24000),
          durationSec: 0,
          conversationId: cid,
          attachments: cleaned.attachments,
          ok: true,
        });
      };

      for (const rawLine of lines) {
        const ln = rawLine.trim();
        if (!ln || ln[0] !== '{') continue;
        let obj;
        try { obj = JSON.parse(ln); } catch { continue; }
        if (obj.type === 'USER_INPUT' && obj.source === 'USER_EXPLICIT') {
          flushTurn();
          curUser = { idx: Number(obj.step_index) || 0, at: String(obj.created_at || ''), raw: String(obj.content || '') };
          curReply = '';
          curReplyAt = '';
          curRespIdx = 0;
        } else if (obj.type === 'PLANNER_RESPONSE' && curUser && typeof obj.content === 'string' && obj.content.trim()) {
          // Always prefer the latest non-empty final assistant reply for this user turn
          curReply = obj.content.trim();
          curReplyAt = String(obj.created_at || curUser.at || '');
          curRespIdx = Number(obj.step_index) || 0;
        }
      }
      flushTurn();
      transcriptCache = { convId: cid, mtimeMs: st.mtimeMs, size: st.size, items: turns.slice(-120) };
      return transcriptCache.items.slice(-limit);
    } catch {
      return [];
    }
  }

  function appendChatLog(entry) {
    if (!chatLogFile || !entry) return;
    try {
      const items = loadChatLog();
      const cleaned = cleanDisplayPrompt(entry.prompt || '');
      const mergedAtts = [...new Set([...(Array.isArray(entry.attachments) ? entry.attachments : []), ...cleaned.attachments])];
      items.push({
        id: entry.id || ('hk_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6)),
        at: new Date(Date.parse(entry.at || '') || Date.now()).toISOString(),
        source: String(entry.source || 'telegram'),
        prompt: (cleaned.prompt || String(entry.prompt || '')).slice(0, 4000),
        reply: String(entry.reply || '').slice(0, 24000),
        durationSec: Number(entry.durationSec) || 0,
        conversationId: String(entry.conversationId || state.conversationId || ''),
        attachments: mergedAtts,
        ok: entry.ok !== false,
      });
      const trimmed = items.slice(-120);
      fs.mkdirSync(path.dirname(chatLogFile), { recursive: true });
      fs.writeFileSync(chatLogFile, JSON.stringify({ version: 1, updatedAt: new Date().toISOString(), items: trimmed }, null, 2) + '\n', 'utf8');
    } catch (e) {
      log('hakimi chat log write err: ' + ((e && e.message) || e));
    }
  }

  function formatStepStage(stepType) {
    const s = String(stepType || '').trim();
    if (!s) return '思考执行中';
    if (s === '整理回复' || s === 'agent_response') return '整理回复中';
    if (/think|thought/i.test(s)) return '深度思考中';
    if (/read_file|view_file/i.test(s)) return '读取文件中';
    if (/edit_file|write_file|replace/i.test(s)) return '修改代码中';
    if (/run_command|bash|shell|exec/i.test(s)) return '执行命令中';
    if (/search|grep|find/i.test(s)) return '检索信息中';
    if (/tool/i.test(s)) return '调用工具中';
    return s.length <= 16 ? s : '执行步骤中';
  }

  const runIdleCallbacks = [];
  function onRunIdle(fn) {
    if (typeof fn === 'function' && !runIdleCallbacks.includes(fn)) {
      runIdleCallbacks.push(fn);
    }
  }
  function notifyRunIdle() {
    for (const fn of runIdleCallbacks) {
      try { fn(); } catch {}
    }
  }

  function getChatLog(limit = 60) {
    const maxN = Math.max(1, Math.min(120, Number(limit) || 60));
    const localItems = loadChatLog().map((it) => {
      const cleaned = cleanDisplayPrompt(it.prompt || '');
      return {
        ...it,
        at: new Date(Date.parse(it.at || '') || 0).toISOString(),
        prompt: cleaned.prompt || String(it.prompt || ''),
        attachments: [...new Set([...(Array.isArray(it.attachments) ? it.attachments : []), ...cleaned.attachments])],
      };
    });
    const transcriptItems = readAntigravityTranscriptTurns(state.conversationId, maxN);
    // Merge transcript turns + local chat log, deduplicating turns with matching reply prefix or close timestamp
    const merged = [...transcriptItems];
    for (const loc of localItems) {
      const locTs = Date.parse(loc.at || '') || 0;
      const locReplyHead = String(loc.reply || '').replace(/\s+/g, '').slice(0, 40);
      const dup = merged.some((t) => {
        if (t.id === loc.id) return true;
        const tTs = Date.parse(t.at || '') || 0;
        const tReplyHead = String(t.reply || '').replace(/\s+/g, '').slice(0, 40);
        if (locReplyHead && tReplyHead && locReplyHead === tReplyHead && Math.abs(locTs - tTs) < 300000) return true;
        return false;
      });
      if (!dup) merged.push(loc);
    }
    merged.sort((a, b) => (Date.parse(a.at || '') || 0) - (Date.parse(b.at || '') || 0));
    const items = merged.slice(-maxN);
    const now = Date.now();
    const busy = Boolean(activeRun || activeEscalation);
    const workState = activeRun ? 'working' : (activeEscalation ? 'escalating' : 'idle');
    let liveRun = null;
    if (activeRun || liveRunMeta) {
      const base = liveRunMeta || {};
      const startedAt = (activeRun && activeRun.startedAt) || base.startedAt || now;
      const lastAct = (activeRun && activeRun.lastActivityAt) || startedAt;
      liveRun = {
        runId: base.runId || ('run_' + startedAt.toString(36)),
        source: base.source || (activeRun && activeRun.source) || 'telegram',
        prompt: cleanDisplayPrompt(base.prompt || (activeRun && activeRun.promptPreview) || '当前任务').prompt || '当前任务',
        attachments: Array.isArray(base.attachments) ? base.attachments : [],
        startedAt,
        elapsedSec: Math.max(0, Math.round((now - startedAt) / 1000)),
        stepCount: Number((activeRun && activeRun.stepCount) || 0),
        stage: formatStepStage((activeRun && activeRun.lastStepLabel) || ''),
        lastActivitySec: Math.max(0, Math.round((now - lastAct) / 1000)),
      };
    }
    const tgQueueItems = pendingInterjections.map((q, idx) => ({
      id: 'tgq_' + idx + '_' + (q.queuedAt || now),
      source: 'telegram',
      prompt: summarizeInterjectionPreview(q.prompt || ''),
      queuedAt: q.queuedAt || now,
    }));
    return {
      conversationId: state.conversationId || '',
      mode: state.mode || 'advisor',
      workState,
      busy,
      liveRun,
      telegramQueueCount: tgQueueItems.length,
      telegramQueueItems: tgQueueItems,
      total: items.length,
      items,
    };
  }

  function recordHistory(convId, preview) {
    if (!convId) return;
    const cleanPrev = String(preview || '').replace(/\s+/g, ' ').trim().slice(0, 40);
    const filtered = state.history.filter((h) => h && h.id !== convId);
    filtered.unshift({ id: convId, preview: cleanPrev, at: Date.now() });
    state.history = filtered.slice(0, 8);
  }

  async function checkEnvironment() {
    const bin = getBinary();
    const ver = await execSimple(bin, ['--version'], 8000);
    if (!ver.ok) {
      return {
        installed: false,
        binPath: bin,
        version: '',
        loggedIn: false,
        accountLine: '',
        error: ver.error || ver.stderr || 'agy CLI 未安装',
      };
    }
    const login = await execSimple(bin, ['login', '--status'], 8000);
    return {
      installed: true,
      binPath: bin,
      version: (ver.stdout || '').split(/\r?\n/)[0].trim(),
      loggedIn: login.ok && login.code === 0,
      accountLine: (login.stdout || login.stderr || '').split(/\r?\n/)[0].trim(),
      error: '',
    };
  }

  function formatLocalReset(isoStr) {
    const ms = Date.parse(String(isoStr || ''));
    if (!Number.isFinite(ms)) return '';
    const d = new Date(ms);
    const now = new Date();
    const sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
    const tmr = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    const isTmr = d.getFullYear() === tmr.getFullYear() && d.getMonth() === tmr.getMonth() && d.getDate() === tmr.getDate();
    const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    if (sameDay) return `今天 ${hm}`;
    if (isTmr) return `明天 ${hm}`;
    return `${d.getMonth() + 1}/${d.getDate()} ${hm}`;
  }

  function formatCountdown(ms) {
    const diffSec = Math.max(0, Math.round((Number(ms) - Date.now()) / 1000));
    if (diffSec < 60) return '不到 1 分钟后';
    const totalMin = Math.floor(diffSec / 60);
    const days = Math.floor(totalMin / 1440);
    const hrs = Math.floor((totalMin % 1440) / 60);
    const mins = totalMin % 60;
    if (days > 0) return `${days}天${hrs}小时后`;
    if (hrs > 0) return mins > 0 ? `${hrs}小时${mins}分后` : `${hrs}小时后`;
    return `${mins}分钟后`;
  }

  async function fetchUsage() {
    const bin = getBinary();
    const res = await execSimple(bin, ['usage', '--json'], 12000);
    if (!res.ok || !res.stdout) {
      return { ok: false, error: res.stderr || res.error || '无法查询额度（请确认 agy CLI 已登录）', groups: [], buckets: [] };
    }
    let parsed = null;
    try {
      const lines = res.stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      parsed = JSON.parse(lines[lines.length - 1]);
    } catch (e) {
      return { ok: false, error: '解析 agy usage JSON 失败', groups: [], buckets: [] };
    }
    if (!parsed || parsed.status !== 'SUCCESS' || !parsed.command || !parsed.command.data) {
      return { ok: false, error: (parsed && parsed.error) || '额度接口返回异常', groups: [], buckets: [] };
    }
    const groups = Array.isArray(parsed.command.data.groups) ? parsed.command.data.groups : [];
    const buckets = [];
    for (const g of groups) {
      const gName = String(g.name || '');
      for (const b of (Array.isArray(g.buckets) ? g.buckets : [])) {
        const frac = Number(b.remaining_fraction);
        const pct = Number.isFinite(frac) ? Math.round(frac * 1000) / 10 : null;
        const resetTime = b.reset_time ? String(b.reset_time) : '';
        const resetMs = resetTime ? Date.parse(resetTime) : 0;
        const win = String(b.window || '');
        buckets.push({
          id: String(b.id || `${gName}:${win}`),
          groupName: gName,
          window: win,
          windowLabel: win === '5h' ? '5小时额度' : (win === 'weekly' ? '每周额度' : (b.name || win)),
          remainingFraction: Number.isFinite(frac) ? frac : 1,
          remainingPct: pct,
          resetTime,
          resetMs: Number.isFinite(resetMs) ? resetMs : 0,
        });
      }
    }
    return { ok: true, groups, buckets, checkedAt: Date.now() };
  }

  function formatUsageText(usageRes, { compact = false } = {}) {
    if (!usageRes || !usageRes.ok) {
      return `⚠️ 获取反重力额度失败：${(usageRes && usageRes.error) || '未知错误'}`;
    }
    const lines = compact ? [] : ['📊 反重力（Antigravity）实时额度（0 消耗）'];
    for (const g of usageRes.groups) {
      const gLabel = /gemini/i.test(g.name) ? 'Gemini 模型组' : (/claude|gpt/i.test(g.name) ? 'Claude / GPT 模型组' : g.name);
      if (!compact) lines.push(`\n▸ ${gLabel}`);
      const gBuckets = usageRes.buckets.filter((b) => b.groupName === g.name);
      for (const b of gBuckets) {
        const pctText = b.remainingPct != null ? `${b.remainingPct.toFixed(b.remainingPct % 1 === 0 ? 0 : 1)}%` : '--';
        const resetPart = b.resetMs > Date.now()
          ? `（重置：${formatLocalReset(b.resetTime)} · ${formatCountdown(b.resetMs)}）`
          : (b.remainingFraction >= 0.999 ? '（满血）' : '');
        if (compact) {
          if (b.remainingFraction < 0.999 || /gemini/i.test(g.name)) {
            lines.push(`  · ${gLabel} ${b.windowLabel}：${pctText}${resetPart}`);
          }
        } else {
          lines.push(`• ${b.windowLabel}：${pctText}${resetPart}`);
        }
      }
    }
    if (!compact) {
      const alertOn = state.usageWatch.enabled !== false;
      const upcoming = Object.values(state.usageWatch.pendingResets || {})
        .filter((x) => x && x.resetMs > Date.now())
        .sort((a, b) => a.resetMs - b.resetMs);
      const nextNote = upcoming.length
        ? `下次提醒：${formatLocalReset(upcoming[0].resetTime)}（${upcoming[0].windowLabel}）`
        : '当前满血，额度消耗后自动挂载重置闹钟';
      lines.push(`\n🔔 额度重置提醒（Telegram + Bark）：${alertOn ? '已开启' : '已关闭'} · ${nextNote}`);
    }
    return lines.join('\n');
  }

  function setResetAlertEnabled(enabled) {
    state.usageWatch.enabled = enabled !== false;
    saveState();
    return state.usageWatch.enabled;
  }

  function setEscalationEnabled(enabled) {
    state.escalation.enabled = enabled !== false;
    saveState();
    return state.escalation.enabled;
  }

  function setEscalationCooldown(minutes) {
    const n = Math.max(5, Math.min(240, Math.round(Number(minutes) || 30)));
    state.escalation.cooldownMinutes = n;
    saveState();
    return n;
  }

  function isQuietHourNow(now = new Date()) {
    const startH = Number(state.escalation.quietStartHour);
    const endH = Number(state.escalation.quietEndHour);
    if (!Number.isFinite(startH) || !Number.isFinite(endH) || startH === endH) return false;
    const h = now.getHours();
    if (startH < endH) return h >= startH && h < endH;
    return h >= startH || h < endH;
  }

  async function syncUsageWatchState({ allowTrigger = true } = {}) {
    if (usageRefreshing) return null;
    usageRefreshing = true;
    try {
      const u = await fetchUsage();
      if (!u.ok) return u;
      const now = Date.now();
      state.usageWatch.lastCheckedAt = now;
      const pending = state.usageWatch.pendingResets || {};
      const notified = state.usageWatch.notifiedKeys || {};
      const byId = new Map(u.buckets.map((b) => [b.id, b]));
      const fired = [];

      // 1. 检查已登记的倒计时桶是否已过重置时间（留 15 秒缓冲让远端刷新完毕）
      for (const [bid, rec] of Object.entries(pending)) {
        if (!rec || !rec.resetMs) {
          delete pending[bid];
          continue;
        }
        if (now >= rec.resetMs + 15000) {
          const cur = byId.get(bid);
          const alreadyKey = `${bid}@${rec.resetTime}`;
          const newPct = cur && cur.remainingPct != null ? cur.remainingPct : 100;
          const resetConfirmed = !cur || cur.resetTime !== rec.resetTime || cur.remainingFraction >= 0.99 || (rec.lastPct != null && newPct >= rec.lastPct + 5);
          if (resetConfirmed) {
            delete pending[bid];
            if (allowTrigger && state.usageWatch.enabled !== false && !notified[alreadyKey]) {
              notified[alreadyKey] = now;
              fired.push({
                bucketId: bid,
                groupName: rec.groupName,
                groupLabel: /gemini/i.test(rec.groupName) ? 'Gemini 模型组' : (/claude|gpt/i.test(rec.groupName) ? 'Claude / GPT 模型组' : rec.groupName),
                window: rec.window,
                windowLabel: rec.windowLabel,
                resetTime: rec.resetTime,
                newPct,
              });
            }
          }
        }
      }

      // 2. 登记当前已消耗且带未来重置时间的桶
      for (const b of u.buckets) {
        if (b.remainingFraction < 0.995 && b.resetMs > now) {
          pending[b.id] = {
            groupName: b.groupName,
            window: b.window,
            windowLabel: b.windowLabel,
            resetTime: b.resetTime,
            resetMs: b.resetMs,
            lastPct: b.remainingPct,
          };
        } else if (b.remainingFraction >= 0.999 && pending[b.id] && pending[b.id].resetMs > now + 60000) {
          delete pending[b.id];
        }
      }

      // 清理 14 天前的去重记录
      for (const [k, ts] of Object.entries(notified)) {
        if (now - Number(ts || 0) > 14 * 86400 * 1000) delete notified[k];
      }
      state.usageWatch.pendingResets = pending;
      state.usageWatch.notifiedKeys = notified;
      saveState();

      if (fired.length && typeof usageResetHandler === 'function') {
        const fullUsageText = formatUsageText(u);
        for (const ev of fired) {
          log(`agy_bridge quota reset alert fired: ${ev.bucketId} newPct=${ev.newPct}`);
          try {
            await usageResetHandler({ ...ev, fullUsageText, usage: u });
          } catch (e) {
            log('agy_bridge usageResetHandler err: ' + ((e && e.message) || e));
          }
        }
      }
      return u;
    } finally {
      usageRefreshing = false;
    }
  }

  function startUsageWatcher({ onResetAlert, pollIntervalMs = 3 * 60 * 1000 } = {}) {
    if (typeof onResetAlert === 'function') usageResetHandler = onResetAlert;
    stopUsageWatcher();
    // 启动 5 秒后首次抓取并挂上倒计时（不消耗模型额度）
    const bootTimer = setTimeout(() => {
      syncUsageWatchState({ allowTrigger: true }).catch(() => {});
    }, 5000);
    if (bootTimer && typeof bootTimer.unref === 'function') bootTimer.unref();

    usagePollTimer = setInterval(() => {
      syncUsageWatchState({ allowTrigger: true }).catch(() => {});
    }, Math.max(60000, pollIntervalMs));
    if (usagePollTimer && typeof usagePollTimer.unref === 'function') usagePollTimer.unref();

    // 每 20 秒轻量检查内存里的 resetMs，到点即刻刷新并秒推提醒
    usageTickTimer = setInterval(() => {
      if (state.usageWatch.enabled === false) return;
      const now = Date.now();
      const due = Object.values(state.usageWatch.pendingResets || {}).some((r) => r && r.resetMs && now >= r.resetMs + 15000);
      if (due) syncUsageWatchState({ allowTrigger: true }).catch(() => {});
    }, 20000);
    if (usageTickTimer && typeof usageTickTimer.unref === 'function') usageTickTimer.unref();
    log('agy_bridge usage reset watcher started');
  }

  function stopUsageWatcher() {
    if (usagePollTimer) { clearInterval(usagePollTimer); usagePollTimer = null; }
    if (usageTickTimer) { clearInterval(usageTickTimer); usageTickTimer = null; }
  }

  function killChildTree(child) {
    if (!child) return;
    const pid = child.pid;
    if (process.platform === 'win32' && pid) {
      // Windows 下 child.kill() 仅杀顶层进程，子进程（shell/语言服务/工具）若继续占着 stdout/stderr 管道，
      // 会导致 Node 的 close 事件迟迟不触发、任务卡死且无法真正中止；必须用 taskkill /T /F 杀整棵进程树。
      try {
        const killer = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], {
          windowsHide: true,
          stdio: 'ignore',
        });
        killer.on('error', () => {
          try { child.kill('SIGKILL'); } catch {}
        });
      } catch {
        try { child.kill('SIGKILL'); } catch {}
      }
      try { child.stdout && child.stdout.destroy(); } catch {}
      try { child.stderr && child.stderr.destroy(); } catch {}
    } else {
      try { child.kill('SIGTERM'); } catch {}
      setTimeout(() => {
        try {
          if (child && child.exitCode === null) child.kill('SIGKILL');
        } catch {}
      }, 1500);
    }
  }

  function stop() {
    if (!activeRun || !activeRun.child) return false;
    const runRef = activeRun;
    runRef.aborted = true;
    const child = runRef.child;
    killChildTree(child);
    // 兜底：若底层句柄异常延迟未触发 close/exit，1.8s 后强制结束 Promise 并释放 activeRun，避免卡死后续对话
    setTimeout(() => {
      try {
        if (typeof runRef.forceAbort === 'function') runRef.forceAbort();
      } catch {}
    }, 1800);
    log(`agy_bridge aborted active run pid=${child.pid || 'unknown'}`);
    return true;
  }

  function buildDirectivePromptBlock() {
    if (!onDirective) return '';
    return [
      `[参谋→${petName} 隐藏指令协议（已激活 · 含只读安全模式均可用）]`,
      `当主人明确要求或确有必要由${petName}立即执行本地动作时，可在回复末尾附带以下白名单标签（每条独占一行、严格合法 JSON，回复送出前会自动执行并剥离标签，正文中无需展示原始标签）：`,
      `• [[FISH_SAY:{"text":"要播报的事实内容","polish":true}]] — 桌面冒泡并通过外部云端声源 API 用大肥鱼口癖朗读`,
      `• [[FISH_REMIND:{"action":"add|remove|list","time":"YYYY-MM-DD HH:MM 或 +30m 或 每天 08:30","label":"提醒事项或删除关键词","id":"可选ID","urgent":false}]] — 新增/删除/查询提醒（删除时自动同步移除 iCloud 对应日程）`,
      `• [[FISH_CAL:{"action":"add|delete|update","title":"日程标题或匹配关键词","start":"YYYY-MM-DD HH:MM","end":"YYYY-MM-DD HH:MM(可选)","date":"可选YYYY-MM-DD","newTitle":"修改后标题(可选)","origin":"起点(可选)","destination":"终点(可选)","timeMode":"arrive|depart","notes":"备注(可选)","all":false}]] — 增删改 iCloud/本地日历（删日程自动清关联提醒；含起终点自动生成 Google Maps 精确路线）`,
      `• [[FISH_WATCH_MARKET:{"action":"add|remove|mute|unmute","symbol":"如 1346.T / NVDA / ^N225","name":"可选别名"}]] — 管理自选行情`,
      `• [[FISH_WATCH_PRICE:{"action":"add|remove","url":"海外商品URL或序号/关键词","targetPrice":可选数字}]] — 管理海外商品盯梢`,
      `• [[FISH_PKG:{"action":"list|add|done|refresh","trackingNo":"快递单号","carrier":"yamato|sagawa|japanpost|amazon|auto","itemName":"商品名"}]] — 查询/录入/刷新/签收快递追踪卡片`,
      `• [[FISH_MAIL:{"action":"scan"}]] — 巡检 Gmail 收件箱抓快递并生成分类归档预览`,
      `• [[FISH_PORTFOLIO:{"action":"buy|sell|remove","symbol":"如 MX225 / 1346.T","price":59480,"qty":10,"unit":"口","at":"可选YYYY-MM-DD HH:MM","note":"可选"}]] — 记录持仓买卖并追踪实时收益`,
      `• [[FISH_GUARD:{"action":"add|pause|rearm|remove","symbol":"如 MX225 / 1346.T","mode":"fixed|trailing","metricType":"pct|pnl|price","armValue":10,"floorValue":9.5,"trailDrop":1.5}]] — 设置/管理达标上膛→回落抛售锁盈哨兵`,
      `• [[FISH_LEDGER:{"action":"set_balance|add_entry","bank":"mufg|smbc","amount":588386,"dir":-1,"merchant":"可选商户说明"}]] — 同步更新 MUFG/SMBC 残高或记一笔收支`,
      `• [[FISH_PUSH:{"title":"推送标题","body":"推送正文","urgent":false,"bark":true}]] — 触发 Bark 强提醒`,
      `• [[FISH_CMD:{"text":"要转交${petName}本体执行的斜杠命令或自然口语，如 /home、/ac 22、/hair、/cal、/restart、删除日程 买粗大券"}]] — 万能指挥桥：保持当前 /agy 对话模式不切换，直接调度${petName}本体执行其全部已解锁能力（/restart 会在本轮回复送达后再安全热重启；自动屏蔽 /agy 与 /work 防递归）`,
      `克制原则：非必要不乱发标签；纯讨论/脑暴时不要附加任何标签。`,
    ].join('\n');
  }

  function buildStrategistPrompt({ userPrompt, isNewSession, snapshotText, modeId }) {
    const nowTag = `${new Date().toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit', weekday: 'short' })} ${formatHm()}`;
    const snapBlock = snapshotText
      ? `\n\n【${petName}实时情报快照】\n${snapshotText.slice(0, 2200)}`
      : '';
    const directiveBlock = buildDirectivePromptBlock();
    if (isNewSession) {
      return [
        `[身份与通道设定]`,
        `你是 Google Antigravity，此刻作为「${petName}的首席参谋」常驻在主人的「${hostLabel}」上，正通过 Telegram 直接与主人对话（当前时间：${nowTag}，当前权限模式：${MODE_META[modeId].shortLabel}）。`,
        `风格要求：`,
        `1. 富有创造性、想象力与战略洞察力——不要像冷冰冰的客服或机械脚本；敢于提出更好的替代思路、串联生活/技术/家居/投资灵感，给出真正有启发性的建议。`,
        `2. 适配手机 Telegram 阅读：语言自然精炼、重点清晰（善用短段落与列表），避免无意义的客套或大段冗长废话。`,
        `3. 你和${petName}是搭档：${petName}负责日常陪伴、闹钟、行情盯梢与家居执行，你负责出谋划策、深度分析、创意脑暴与硬核攻关。`,
        directiveBlock,
        snapBlock ? snapBlock.trim() : '',
        ``,
        `[主人发来的消息]`,
        userPrompt,
      ].filter((line, idx, arr) => !(line === '' && arr[idx - 1] === '')).join('\n');
    }
    if (snapBlock) {
      return `[Telegram · ${nowTag}]${snapBlock}\n\n[主人发来的消息]\n${userPrompt}`;
    }
    return `[Telegram · ${nowTag}]\n${userPrompt}`;
  }

  /**
   * 方案 3：大肥鱼 → 参谋 事件反向唤醒（独立无状态快评，不污染主会话、不抢占用户手动对话）
   */
  async function escalateEvent({
    category = 'general',
    dedupeKey = '',
    title = '',
    summary = '',
    details = '',
    severe = false,
    ignoreQuietHours = false,
    timeoutSec = 32,
  } = {}) {
    if (state.escalation.enabled === false) {
      return { ok: false, skipped: 'disabled' };
    }
    if (!severe && !ignoreQuietHours && isQuietHourNow()) {
      return { ok: false, skipped: 'quiet_hours' };
    }
    if (activeRun || activeEscalation) {
      log(`agy_bridge escalate skipped (busy) key=${dedupeKey || category}`);
      return { ok: false, skipped: 'busy' };
    }

    const key = String(dedupeKey || category || 'general').trim();
    const now = Date.now();
    const baseCooldownMs = Math.max(5, Number(state.escalation.cooldownMinutes) || 30) * 60 * 1000;
    const cooldownMs = severe ? Math.max(10 * 60 * 1000, Math.round(baseCooldownMs / 2)) : baseCooldownMs;
    const lastFired = Number((state.escalation.lastFiredByKey || {})[key]) || 0;
    if (lastFired > 0 && now - lastFired < cooldownMs) {
      return { ok: false, skipped: 'cooldown', nextAllowedAt: lastFired + cooldownMs };
    }

    const bin = getBinary();
    const cwd = getWorkingDir();
    let snapshotText = '';
    try {
      snapshotText = String((await getContextSnapshot()) || '').trim();
    } catch {}

    const nowTag = `${new Date().toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit', weekday: 'short' })} ${formatHm()}`;
    const prompt = [
      `[${petName}事件反向唤醒 · 独立快评（非主会话）]`,
      `当前时间：${nowTag}（主机：${hostLabel}）。${petName}刚刚监控到一条高价值实时异动，请你作为「首席参谋」在 15 秒内给出极简、高洞察的快评，将直接拼接到手机通知卡片下方发给主人。`,
      ``,
      `【触发事件】`,
      `类别：${category}${severe ? '（高优先级）' : ''}`,
      title ? `标题：${title}` : '',
      summary ? `摘要：${summary}` : '',
      details ? `细节：\n${String(details).slice(0, 900)}` : '',
      snapshotText ? `\n【同期实时情报快照】\n${snapshotText.slice(0, 1400)}` : '',
      ``,
      `【输出硬性要求】`,
      `1. 严格控制在 3 行以内、总字数 ≤ 180 字，适合手机锁屏/Telegram 通知一眼扫完：`,
      `   • 定性/归因：一句话点出关键原因或信号强弱`,
      `   • 关联影响：结合快照里的汇率/关联标的/负载给出交叉视角`,
      `   • 行动建议：给出清晰可执行的一步建议（观望 / 关注位 / 下手 / 排查）`,
      `2. 不要客套、不要重复原警报标题、严禁输出任何 [[FISH_*]] 指令标签、不要调用耗时工具。`,
    ].filter(Boolean).join('\n');

    const safeTimeout = Math.max(15, Math.min(60, Number(timeoutSec) || 32));
    const args = [
      '-p', prompt,
      '--output-format', 'stream-json',
      '--print-timeout', `${safeTimeout}s`,
    ];
    if (state.model) args.push('--model', state.model);

    log(`agy_bridge escalate spawn cat=${category} key=${key} severe=${severe}`);
    activeEscalation = { startedAt: now, key };

    return new Promise((resolve) => {
      let stdoutBuf = '';
      let deltaAccum = '';
      let finalEnvelope = null;
      let settled = false;

      const finish = (result) => {
        if (settled) return;
        settled = true;
        activeEscalation = null;
        resolve(result);
      };

      let child;
      try {
        child = spawn(bin, args, {
          cwd,
          env: buildChildEnv(bin),
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
      } catch (e) {
        finish({ ok: false, error: String((e && e.message) || e) });
        return;
      }

      const hardTimer = setTimeout(() => {
        try { child.kill('SIGTERM'); } catch {}
        finish({ ok: false, skipped: 'timeout' });
      }, (safeTimeout + 5) * 1000);
      if (hardTimer && typeof hardTimer.unref === 'function') hardTimer.unref();

      const parseLine = (rawLine) => {
        const line = String(rawLine || '').trim();
        if (!line || line[0] !== '{') return;
        let obj;
        try { obj = JSON.parse(line); } catch { return; }
        if (!obj || typeof obj !== 'object') return;
        if (obj.event === 'step_update' && obj.step_update) {
          const su = obj.step_update;
          if (su.step_type === 'agent_response' && typeof su.text_delta === 'string') {
            deltaAccum += su.text_delta;
          }
        } else if (obj.event === 'result' && obj.result) {
          finalEnvelope = obj.result;
        }
      };

      child.stdout.on('data', (chunk) => {
        stdoutBuf += chunk.toString('utf8');
        let idx;
        while ((idx = stdoutBuf.indexOf('\n')) >= 0) {
          const line = stdoutBuf.slice(0, idx);
          stdoutBuf = stdoutBuf.slice(idx + 1);
          parseLine(line);
        }
      });

      child.on('error', (err) => {
        clearTimeout(hardTimer);
        finish({ ok: false, error: String((err && err.message) || err) });
      });

      child.on('close', (code) => {
        clearTimeout(hardTimer);
        if (stdoutBuf.trim()) parseLine(stdoutBuf);
        const elapsedSec = (Date.now() - now) / 1000;
        const rawResp = String((finalEnvelope && finalEnvelope.response) || deltaAccum || '').trim();
        const { cleanText } = extractDirectives(rawResp);
        const analysis = cleanText.trim();
        if (!analysis || (finalEnvelope && finalEnvelope.status && finalEnvelope.status !== 'SUCCESS' && !analysis)) {
          log(`agy_bridge escalate empty/err key=${key} code=${code}`);
          finish({ ok: false, error: 'empty_escalation_response' });
          return;
        }
        // 记录冷却并清理 7 天前旧键
        const map = state.escalation.lastFiredByKey || {};
        map[key] = Date.now();
        for (const [k, ts] of Object.entries(map)) {
          if (Date.now() - Number(ts || 0) > 7 * 86400 * 1000) delete map[k];
        }
        state.escalation.lastFiredByKey = map;
        saveState();

        lastEscalationBrief = {
          at: Date.now(),
          category,
          title,
          summary,
          analysis,
        };
        if (onEscalationComplete) {
          try { onEscalationComplete({ category, title, summary, analysis }); } catch {}
        }
        log(`agy_bridge escalate done key=${key} dur=${elapsedSec.toFixed(1)}s chars=${analysis.length}`);
        finish({ ok: true, analysis, durationSec: elapsedSec });
      });
    });
  }

  /**
   * 规则 #15：四段式质量门禁 · 哈基米无状态审核器（初审 / DSH 纠偏后复查）
   * - 不污染主会话（不带 --conversation），只读审核不随意改文件
   * - 严格返回结构化 VERDICT: PASS | FAIL + SUMMARY + ISSUES + FIX_INSTRUCTION
   */
  async function auditLocalWork({
    taskKey = 'general',
    title = '',
    localSummary = '',
    evidence = '',
    isRecheck = false,
    previousIssues = '',
    dshFixSummary = '',
    timeoutSec = 75,
  } = {}) {
    if (activeRun) {
      return { ok: false, skipped: 'busy', error: '哈基米当前正在执行主会话任务，稍后再审' };
    }
    const bin = getBinary();
    const cwd = getWorkingDir();
    const nowTag = `${new Date().toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit', weekday: 'short' })} ${formatHm()}`;
    const prompt = [
      `[${petName}质量门禁 · 哈基米${isRecheck ? '复查（DSH 纠偏后）' : '首次审核'}（独立无状态，只读勿改文件）]`,
      `当前时间：${nowTag}（主机：${hostLabel}）。`,
      `规则：先本地 → 哈基米审核 → 发现明显错误则交 DSH 处理一次 → 再交哈基米复查 → 通过后以后只走本地或 DSH。`,
      ``,
      `【待审任务】`,
      `Key：${taskKey}`,
      `名称：${title || taskKey}`,
      localSummary ? `本地执行摘要：\n${String(localSummary).slice(0, 1200)}` : '',
      evidence ? `落盘/实测证据：\n${String(evidence).slice(0, 2000)}` : '',
      isRecheck && previousIssues ? `【初审指出的明显错误】\n${String(previousIssues).slice(0, 800)}` : '',
      isRecheck && dshFixSummary ? `【DSH 本次纠偏处理结果】\n${String(dshFixSummary).slice(0, 1200)}` : '',
      ``,
      `【审核标准】`,
      `• 只关注「明显错误」（例如：嘴上说改了但实际配置未变、数据/日期/区服明显错乱、接口报错空数据、功能缺失或明显逻辑 bug）。`,
      `• 吹毛求疵的小优化不算 FAIL；只要核心功能真实落盘且结果正确，请果断判 PASS 放行毕业！`,
      `• 严禁输出 [[FISH_*]] 指令标签。`,
      ``,
      `【必须严格按以下 4 行格式输出】`,
      `VERDICT: PASS 或 FAIL`,
      `SUMMARY: 一句话审核结论（≤ 80 字）`,
      `ISSUES: 若 PASS 填 无；若 FAIL 简述明显错误（≤ 120 字）`,
      `FIX_INSTRUCTION: 若 PASS 填 无；若 FAIL 给出给 DSH 的明确一次性修复指引（≤ 180 字）`,
    ].filter(Boolean).join('\n');

    const safeTimeout = Math.max(25, Math.min(120, Number(timeoutSec) || 75));
    const args = [
      '-p', prompt,
      '--output-format', 'stream-json',
      '--print-timeout', `${safeTimeout}s`,
    ];
    if (state.model) args.push('--model', state.model);

    log(`agy_bridge audit spawn key=${taskKey} recheck=${Boolean(isRecheck)}`);
    const startedAt = Date.now();

    return new Promise((resolve) => {
      let stdoutBuf = '';
      let deltaAccum = '';
      let finalEnvelope = null;
      let settled = false;
      const finish = (res) => {
        if (settled) return;
        settled = true;
        resolve(res);
      };

      let child;
      try {
        child = spawn(bin, args, {
          cwd,
          env: buildChildEnv(bin),
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
      } catch (e) {
        finish({ ok: false, error: String((e && e.message) || e) });
        return;
      }

      const hardTimer = setTimeout(() => {
        try { child.kill('SIGTERM'); } catch {}
        finish({ ok: false, skipped: 'timeout', error: '审核超时' });
      }, (safeTimeout + 8) * 1000);
      if (hardTimer && typeof hardTimer.unref === 'function') hardTimer.unref();

      const parseLine = (rawLine) => {
        const line = String(rawLine || '').trim();
        if (!line || line[0] !== '{') return;
        let obj;
        try { obj = JSON.parse(line); } catch { return; }
        if (!obj || typeof obj !== 'object') return;
        if (obj.event === 'step_update' && obj.step_update) {
          const su = obj.step_update;
          if (su.step_type === 'agent_response' && typeof su.text_delta === 'string') {
            deltaAccum += su.text_delta;
          }
        } else if (obj.event === 'result' && obj.result) {
          finalEnvelope = obj.result;
        }
      };

      child.stdout.on('data', (chunk) => {
        stdoutBuf += chunk.toString('utf8');
        let idx;
        while ((idx = stdoutBuf.indexOf('\n')) >= 0) {
          const line = stdoutBuf.slice(0, idx);
          stdoutBuf = stdoutBuf.slice(idx + 1);
          parseLine(line);
        }
      });

      child.on('error', (err) => {
        clearTimeout(hardTimer);
        finish({ ok: false, error: String((err && err.message) || err) });
      });

      child.on('close', (code) => {
        clearTimeout(hardTimer);
        if (stdoutBuf.trim()) parseLine(stdoutBuf);
        const rawResp = String((finalEnvelope && finalEnvelope.response) || deltaAccum || '').trim();
        const { cleanText } = extractDirectives(rawResp);
        const txt = cleanText.trim();
        if (!txt) {
          finish({ ok: false, error: `empty_audit_response (code=${code})` });
          return;
        }
        const vMatch = txt.match(/VERDICT\s*[:：]\s*(PASS|FAIL)/i);
        const sMatch = txt.match(/SUMMARY\s*[:：]\s*([^\n]+)/i);
        const iMatch = txt.match(/ISSUES\s*[:：]\s*([^\n]+)/i);
        const fMatch = txt.match(/FIX_INSTRUCTION\s*[:：]\s*([\s\S]+)/i);
        let verdict = vMatch ? vMatch[1].toUpperCase() : '';
        if (!verdict) {
          verdict = /(?:FAIL|不通过|未通过|明显错误|有误)/i.test(txt) ? 'FAIL' : 'PASS';
        }
        const summary = (sMatch ? sMatch[1] : txt.split('\n')[0]).trim();
        const issues = iMatch ? iMatch[1].trim() : (verdict === 'FAIL' ? summary : '无');
        const fixInstruction = fMatch ? fMatch[1].trim().slice(0, 320) : (verdict === 'FAIL' ? issues : '无');
        const durationSec = (Date.now() - startedAt) / 1000;
        log(`agy_bridge audit done key=${taskKey} recheck=${Boolean(isRecheck)} verdict=${verdict} dur=${durationSec.toFixed(1)}s`);
        finish({
          ok: true,
          verdict,
          summary,
          issues,
          fixInstruction,
          rawText: txt,
          durationSec,
        });
      });
    });
  }

  async function ask(userPrompt, opts = {}) {
    const cleanPrompt = String(userPrompt || '').trim();
    if (!cleanPrompt) return { ok: false, error: '消息内容不能为空哦～' };
    if (activeRun) {
      const sec = Math.max(1, Math.round((Date.now() - activeRun.startedAt) / 1000));
      return {
        ok: false,
        busy: true,
        error: `反重力参谋正在处理上一条任务（已进行 ${sec} 秒：「${activeRun.promptPreview}」），稍等片刻或点下方中断按钮～`,
      };
    }

    const bin = getBinary();
    const cwd = getWorkingDir();
    const modeId = normalizeMode(opts.mode || state.mode);
    const modeInfo = MODE_META[modeId];
    const isNewSession = Boolean(opts.forceNew || !state.conversationId);
    const timeoutSec = Math.max(30, Number(opts.timeoutSec) || defaultTimeoutSec);

    let snapshotText = '';
    if (isNewSession || opts.includeContext) {
      try {
        snapshotText = String((await getContextSnapshot()) || '').trim();
      } catch (e) {
        log('agy_bridge snapshot err: ' + ((e && e.message) || e));
      }
    }

    const finalPrompt = buildStrategistPrompt({
      userPrompt: cleanPrompt,
      isNewSession,
      snapshotText,
      modeId,
    });

    const args = [
      '-p', finalPrompt,
      '--output-format', 'stream-json',
      '--print-timeout', `${timeoutSec}s`,
      ...modeInfo.cliArgs,
    ];
    if (!isNewSession && state.conversationId) {
      args.push('--conversation', state.conversationId);
    }
    if (state.model) {
      args.push('--model', state.model);
    }

    log(`agy_bridge spawn mode=${modeId} new=${isNewSession} cwd=${cwd} prompt=${cleanPrompt.slice(0, 40)}`);

    return new Promise((resolve) => {
      let stdoutBuf = '';
      let stderrBuf = '';
      let deltaAccum = '';
      let detectedConvId = isNewSession ? '' : state.conversationId;
      let finalEnvelope = null;
      let lastActivityAt = Date.now();
      let stepCount = 0;
      let lastStepLabel = '思考规划';
      let heartbeatStepIdx = 0;
      let heartbeatTimer = null;
      let watchdogTimer = null;
      let idleWarnStage = 0; // 0 -> 1(120s) -> 2(240s) -> 3(abort@360s)
      let stallAborted = false;

      const formatElapsedLabel = (ms) => {
        const sec = Math.max(1, Math.round(ms / 1000));
        if (sec < 60) return `${sec}秒`;
        const m = Math.floor(sec / 60);
        const s = sec % 60;
        return s > 0 ? `${m}分${s}秒` : `${m}分钟`;
      };

      const emitProgress = (msg, extra = {}) => {
        if (typeof opts.onProgress !== 'function' || !msg) return;
        try { opts.onProgress(msg, extra); } catch {}
      };

      const clearTimers = () => {
        if (heartbeatTimer) { clearTimeout(heartbeatTimer); heartbeatTimer = null; }
        if (watchdogTimer) { clearInterval(watchdogTimer); watchdogTimer = null; }
      };

      const scheduleNextHeartbeat = () => {
        const delaySec = HEARTBEAT_STEPS_SEC[Math.min(heartbeatStepIdx, HEARTBEAT_STEPS_SEC.length - 1)];
        heartbeatStepIdx += 1;
        heartbeatTimer = setTimeout(() => {
          heartbeatTimer = null;
          if (!activeRun || activeRun.child !== child) return;
          const now = Date.now();
          const elapsedStr = formatElapsedLabel(now - activeRun.startedAt);
          const idleSec = Math.round((now - lastActivityAt) / 1000);
          const stepInfo = stepCount > 0 ? ` · ${stepCount}步` : '';
          const idleInfo = idleSec > 45 ? ` · 静默${idleSec}s` : '';
          emitProgress(
            `🐱 思考中 · ${elapsedStr}${stepInfo}${idleInfo}`,
            { showStopButton: true, replaceable: true }
          );
          scheduleNextHeartbeat();
        }, delaySec * 1000);
        if (heartbeatTimer && typeof heartbeatTimer.unref === 'function') heartbeatTimer.unref();
      };

      const env = buildChildEnv(bin);

      let child;
      try {
        child = spawn(bin, args, {
          cwd,
          env,
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
      } catch (spawnErr) {
        resolve({
          ok: false,
          error: `无法启动 agy CLI（${bin}）：${(spawnErr && spawnErr.message) || spawnErr}`,
        });
        return;
      }

      let settled = false;
      const finish = (payload) => {
        if (settled) return;
        settled = true;
        clearTimers();
        if (activeRun && activeRun.child === child) activeRun = null;
        resolve(payload);
        setTimeout(() => {
          if (!activeRun && !pendingInterjections.length) notifyRunIdle();
        }, 120);
      };

      activeRun = {
        child,
        startedAt: Date.now(),
        lastActivityAt: Date.now(),
        stepCount: 0,
        lastStepLabel: '准备启动',
        source: String(opts.source || 'telegram'),
        promptPreview: String(opts.displayPrompt || cleanPrompt).replace(/\s+/g, ' ').slice(0, 36),
        aborted: false,
        forceAbort: () => finish({ ok: false, aborted: true, error: '⏹ 已中断当前反重力任务。' }),
      };

      // 启动阶梯间隔心跳 + 无输出失活看门狗（活跃输出自动续命直至 20 分钟总上限）
      scheduleNextHeartbeat();
      watchdogTimer = setInterval(() => {
        if (!activeRun || activeRun.child !== child) {
          clearTimers();
          return;
        }
        const idleSec = (Date.now() - lastActivityAt) / 1000;
        if (idleSec >= idleAbortSec) {
          stallAborted = true;
          clearTimers();
          log(`agy_bridge stall watchdog abort after ${Math.round(idleSec)}s idle`);
          killChildTree(child);
          setTimeout(() => {
            if (detectedConvId) {
              state.conversationId = detectedConvId;
              state.lastActiveAt = Date.now();
              saveState();
            }
            finish({
              ok: false,
              status: 'STALL_TIMEOUT',
              conversationId: detectedConvId,
              error: `⚠️ 反重力参谋连续 ${Math.round(idleAbortSec / 60)} 分钟无任何新输出，已自动安全中止。${detectedConvId ? '当前会话上下文已保留，直接发一句「继续」即可无缝续接～' : ''}`,
            });
          }, 1800);
          return;
        }
        if (idleSec >= 240 && idleWarnStage < 2) {
          idleWarnStage = 2;
          emitProgress(`⏳ 反重力参谋已连续 4 分钟无新输出，继续等待中（再满 ${Math.max(1, Math.round((idleAbortSec - 240) / 60))} 分钟无响应将自动中止）…`, { showStopButton: true });
        } else if (idleSec >= 120 && idleWarnStage < 1) {
          idleWarnStage = 1;
          emitProgress('⏳ 反重力参谋正在深度思考（已静默 2 分钟），仍在耐心等待中…', { showStopButton: true });
        }
      }, 15000);
      if (watchdogTimer && typeof watchdogTimer.unref === 'function') watchdogTimer.unref();

      const parseLine = (rawLine) => {
        const line = String(rawLine || '').trim();
        if (!line || line[0] !== '{') return;
        let obj;
        try { obj = JSON.parse(line); } catch { return; }
        if (!obj || typeof obj !== 'object') return;
        // 只要收到合法事件即刷新活跃时间，自动续命并重置失活预警
        lastActivityAt = Date.now();
        idleWarnStage = 0;
        if (activeRun && activeRun.child === child) {
          activeRun.lastActivityAt = lastActivityAt;
        }
        if (obj.conversation_id) detectedConvId = String(obj.conversation_id);
        if (obj.event === 'step_update' && obj.step_update) {
          const su = obj.step_update;
          if (su.conversation_id) detectedConvId = String(su.conversation_id);
          if (su.step_type === 'agent_response' && typeof su.text_delta === 'string') {
            deltaAccum += su.text_delta;
            lastStepLabel = '整理回复';
            if (activeRun && activeRun.child === child) activeRun.lastStepLabel = lastStepLabel;
          } else if (su.step_type && su.step_type !== 'user_input' && su.step_type !== 'agent_response' && su.step_type !== 'checkpoint') {
            stepCount += 1;
            lastStepLabel = String(su.step_type);
            if (activeRun && activeRun.child === child) {
              activeRun.stepCount = stepCount;
              activeRun.lastStepLabel = lastStepLabel;
            }
          }
        } else if (obj.event === 'result' && obj.result) {
          finalEnvelope = obj.result;
          if (obj.result.conversation_id) detectedConvId = String(obj.result.conversation_id);
        }
      };

      child.stdout.on('data', (chunk) => {
        lastActivityAt = Date.now();
        idleWarnStage = 0;
        stdoutBuf += chunk.toString('utf8');
        let idx;
        while ((idx = stdoutBuf.indexOf('\n')) >= 0) {
          const line = stdoutBuf.slice(0, idx);
          stdoutBuf = stdoutBuf.slice(idx + 1);
          parseLine(line);
        }
      });

      child.stderr.on('data', (chunk) => {
        if (stderrBuf.length < 16000) stderrBuf += chunk.toString('utf8');
      });

      const runRefForEvents = activeRun;

      child.on('error', (err) => {
        const wasAborted = runRefForEvents && runRefForEvents.aborted;
        if (wasAborted) {
          finish({ ok: false, aborted: true, error: '⏹ 已中断当前反重力任务。' });
          return;
        }
        finish({
          ok: false,
          error: `启动 agy CLI 失败：${(err && err.message) || err}。请确认本机已安装 agy（Windows: irm https://antigravity.google/cli/install.ps1 | iex；Mac: curl -fsSL https://antigravity.google/cli/install.sh | bash）。`,
        });
      });

      child.on('exit', () => {
        if (runRefForEvents && runRefForEvents.aborted) {
          if (detectedConvId) {
            state.conversationId = detectedConvId;
            state.lastActiveAt = Date.now();
            saveState();
          }
          finish({ ok: false, aborted: true, conversationId: detectedConvId, error: '⏹ 已中断当前反重力任务。' });
        }
      });

      child.on('close', (code) => {
        if (stdoutBuf.trim()) parseLine(stdoutBuf);
        const runRef = runRefForEvents;
        const elapsedSec = runRef ? ((Date.now() - runRef.startedAt) / 1000) : 0;

        if (runRef && runRef.aborted) {
          if (detectedConvId) {
            state.conversationId = detectedConvId;
            state.lastActiveAt = Date.now();
            saveState();
          }
          finish({ ok: false, aborted: true, conversationId: detectedConvId, error: '⏹ 已中断当前反重力任务。' });
          return;
        }

        if (stallAborted) {
          if (detectedConvId) {
            state.conversationId = detectedConvId;
            state.lastActiveAt = Date.now();
            saveState();
          }
          finish({
            ok: false,
            status: 'STALL_TIMEOUT',
            conversationId: detectedConvId,
            error: `⚠️ 反重力参谋连续 ${Math.round(idleAbortSec / 60)} 分钟无任何新输出，已自动安全中止。${detectedConvId ? '当前会话上下文已保留，直接发一句「继续」即可无缝续接～' : ''}`,
          });
          return;
        }

        const status = String((finalEnvelope && finalEnvelope.status) || (code === 0 ? 'SUCCESS' : 'ERROR'));
        const text = String((finalEnvelope && finalEnvelope.response) || deltaAccum || '').trim();
        const errMsg = String((finalEnvelope && finalEnvelope.error) || '').trim();
        const durationSec = (finalEnvelope && typeof finalEnvelope.duration_seconds === 'number')
          ? finalEnvelope.duration_seconds
          : elapsedSec;
        const usage = (finalEnvelope && finalEnvelope.usage) || null;

        if (detectedConvId) {
          state.conversationId = detectedConvId;
          state.turnCount = (isNewSession ? 1 : state.turnCount + 1);
          state.lastActiveAt = Date.now();
          if (isNewSession) recordHistory(detectedConvId, cleanPrompt);
          saveState();
        }

        if (status !== 'SUCCESS' && !text) {
          const stderrTip = stderrBuf.trim().split(/\r?\n/).slice(-4).join('\n');
          const needLogin = /authentication required|not logged in|sign in/i.test(errMsg + '\n' + stderrTip);
          const isPrintTimeout = /print timeout/i.test(errMsg + '\n' + stderrTip);
          finish({
            ok: false,
            status,
            conversationId: detectedConvId,
            error: needLogin
              ? '⚠️ 本机 agy CLI 尚未登录，请先在电脑终端运行一次 `agy login` 完成 Google 授权。'
              : (isPrintTimeout
                ? `⚠️ 本次复杂任务已达到 ${Math.round(timeoutSec / 60)} 分钟单轮等待上限（已完成 ${stepCount} 步），进度已保存在会话中；直接发一句「继续」即可接着做完～`
                : `⚠️ 反重力执行未完成（${status}）：${errMsg || stderrTip || `退出码 ${code}`}`),
          });
          return;
        }

        // 检查无头模式下是否有被温和拦截的权限提示，给用户一个友好提示（不刷屏）
        let permNote = '';
        if (/permission|soft-denied|requires approval|not allowed/i.test(stderrBuf) && modeId === 'advisor') {
          permNote = '\n\n💡 注：当前处于「首席参谋」安全模式，如有写文件或命令操作被温和拦截，可点下方切换为「实战编辑 / 全权委托」后让我直接动手。';
        }

        log(`agy_bridge done status=${status} conv=${(detectedConvId || '').slice(0, 8)} dur=${durationSec.toFixed(1)}s chars=${text.length}`);
        const finalText = (text || '（反重力已完成本轮思考，未返回文本内容）') + permNote;
        liveRunMeta = null;
        appendChatLog({
          source: opts.source || 'telegram',
          prompt: opts.displayPrompt || cleanPrompt,
          reply: finalText,
          durationSec,
          conversationId: detectedConvId,
          attachments: opts.attachments || [],
          ok: true,
        });
        finish({
          ok: true,
          status,
          text: finalText,
          conversationId: detectedConvId,
          durationSec,
          usage,
          modeId,
          isNewSession,
        });
      });
    });
  }

  function buildReplyMarkup(isLocked) {
    const row1 = [
      { text: '✨ 新开话题', callback_data: 'agy:new' },
      { text: '📋 带情报会诊', callback_data: 'agy:brief' },
      { text: '📊 查额度', callback_data: 'agy:usage' },
    ];
    const row2 = isLocked
      ? [
          { text: '💬 切回大肥鱼', callback_data: 'agy:chat' },
          { text: `⚙️ 模式:${MODE_META[state.mode].shortLabel}`, callback_data: 'agy:mode:cycle' },
        ]
      : [
          { text: '🧠 锁定参谋对话', callback_data: 'agy:lock' },
          { text: `⚙️ 模式:${MODE_META[state.mode].shortLabel}`, callback_data: 'agy:mode:cycle' },
        ];
    const row3 = [
      { text: '⚡ 进入 J.A.R.V.I.S. ↗', url: 'https://ajaymac-mini.tail0429d3.ts.net/' },
    ];
    return { inline_keyboard: [row1, row2, row3] };
  }

  function buildUsageMarkup() {
    const on = state.usageWatch.enabled !== false;
    return {
      inline_keyboard: [
        [
          { text: '🔄 刷新额度', callback_data: 'agy:usage' },
          { text: on ? '🔕 关闭重置提醒' : '🔔 开启重置提醒', callback_data: 'agy:alert:toggle' },
        ],
        [
          { text: '💰 查 DSH/DeepSeek 余额', callback_data: 'dsbal:refresh' },
        ],
      ],
    };
  }

  function buildBusyMarkup() {
    return {
      inline_keyboard: [[
        { text: '⏹ 中断', callback_data: 'agy:stop' },
        { text: '⚡ J.A.R.V.I.S. ↗', url: 'https://ajaymac-mini.tail0429d3.ts.net/' },
      ]],
    };
  }

  function buildInterjectionMarkup(count = 1) {
    const goLabel = count > 1 ? `⚡ 立即打断并执行这 ${count} 条` : '⚡ 立即打断并切到这条';
    return {
      inline_keyboard: [
        [{ text: goLabel, callback_data: 'agy:interrupt_now' }],
        [
          { text: '⏹ 仅中断当前任务', callback_data: 'agy:stop' },
          { text: '🗑 撤回插话', callback_data: 'agy:drop_queue' },
        ],
      ],
    };
  }

  function buildEscalationMarkup() {
    const on = state.escalation.enabled !== false;
    return {
      inline_keyboard: [[
        { text: on ? '🔕 关闭异动快评' : '🚨 开启异动快评', callback_data: 'agy:escalate:toggle' },
        { text: '📋 立即带情报会诊', callback_data: 'agy:brief' },
      ]],
    };
  }

  function formatStatusText(envInfo, usageInfo = null) {
    const escOn = state.escalation.enabled !== false;
    const lines = [
      `🧠 反重力首席参谋 · 状态面板（${hostLabel}）`,
      `• CLI：${envInfo.installed ? `✅ v${envInfo.version}（${envInfo.binPath}）` : `❌ 未找到（${envInfo.error}）`}`,
      `• 账号：${envInfo.loggedIn ? `✅ ${envInfo.accountLine || '已认证'}` : '⚠️ 未登录（终端跑 agy login）'}`,
      `• 权限模式：${MODE_META[state.mode].label}`,
      `• 工作目录：${getWorkingDir()}`,
      `• 模型覆盖：${state.model || '跟随 Antigravity 默认模型'}`,
      `• 当前会话：${state.conversationId ? `${state.conversationId.slice(0, 8)}…（已聊 ${state.turnCount} 轮）` : '尚未开始（下次发消息自动建立）'}`,
      `• 运行状态：${activeRun ? `🏃 思考/执行中（${Math.round((Date.now() - activeRun.startedAt) / 1000)} 秒${pendingInterjections.length ? ` · 待接插话 ${pendingInterjections.length} 条` : ''}）` : (activeEscalation ? '🚨 后台异动快评中' : '🟢 待命中')}`,
      `• 超时与守护：活跃自动续命上限 ${Math.round(defaultTimeoutSec / 60)} 分钟（无输出 ${Math.round(idleAbortSec / 60)} 分钟自动熔断 · 阶梯静默心跳）`,
      `• 参谋指令桥：${onDirective ? '✅ 已开通（口癖播报 / 提醒与日历增删改 / 盯梢 / 账本 / 万能指挥桥 FISH_CMD）' : '⚪ 未挂载'}`,
      `• 异动反向唤醒：${escOn ? `🚨 已开启（冷却 ${state.escalation.cooldownMinutes} 分钟 · 夜间 ${state.escalation.quietStartHour}:00-${state.escalation.quietEndHour}:00 静默常规事件）` : '🔕 已关闭'}`,
      `• 重置提醒：${state.usageWatch.enabled !== false ? '🔔 已开启（Telegram + Bark）' : '🔕 已关闭'}`,
    ];
    if (usageInfo && usageInfo.ok) {
      const compact = formatUsageText(usageInfo, { compact: true });
      if (compact) lines.push('• 实时额度：\n' + compact);
    }
    return lines.join('\n');
  }

  function summarizeInterjectionPreview(rawPrompt) {
    const s = String(rawPrompt || '').trim();
    const batchM = s.match(/^\[主人通过 Telegram 组团发来共\s*(\d+)\s*份图片\/附件[\s\S]*?\](?:\s*主人附言：([\s\S]*))?$/);
    if (batchM) {
      const cap = String(batchM[2] || '').replace(/\s+/g, ' ').trim();
      return `📎 ${batchM[1]} 份图片/附件${cap ? `（${cap.slice(0, 30)}${cap.length > 30 ? '…' : ''}）` : ''}`;
    }
    const singleM = s.match(/^\[主人通过 Telegram 发来一张\/一份([^，\]]+)[\s\S]*?\](?:\s*主人附言：([\s\S]*))?$/);
    if (singleM) {
      const cap = String(singleM[2] || '').replace(/\s+/g, ' ').trim();
      return `📎 ${singleM[1]}${cap ? `（${cap.slice(0, 30)}${cap.length > 30 ? '…' : ''}）` : ''}`;
    }
    const flat = s.replace(/\s+/g, ' ');
    return flat.slice(0, 44) + (flat.length > 44 ? '…' : '');
  }

  function resumeDeferredInterjections({ notifier } = {}) {
    if (!notifier) return false;
    const now = Date.now();
    const interrupted = (state.activeTurn && state.activeTurn.prompt && state.activeTurn.chatId
      && (now - (Number(state.activeTurn.startedAt) || 0) < 60 * 60 * 1000))
      ? { ...state.activeTurn }
      : null;
    const rawDeferred = Array.isArray(state.deferredInterjections) ? state.deferredInterjections : [];
    const fresh = rawDeferred.filter((it) => it && it.prompt && it.chatId && (now - (Number(it.queuedAt) || 0) < 30 * 60 * 1000));
    state.activeTurn = null;
    state.deferredInterjections = [];
    saveState();
    if (!interrupted && !fresh.length) return false;

    const targetChatId = (fresh.length ? fresh[fresh.length - 1].chatId : interrupted.chatId);
    const isLocked = fresh.length ? (fresh[fresh.length - 1].isLocked !== false) : (interrupted.isLocked !== false);
    const includeContext = Boolean((interrupted && interrupted.includeContext) || fresh.some((it) => it.includeContext));
    const forceNew = fresh.some((it) => it.forceNew);

    const blocks = [];
    if (interrupted) {
      blocks.push(
        `[大肥鱼刚刚热重启完成 —— 检测到上一轮任务在回复送达前被中断，严禁停工！请立刻先对比最近日志、git status/diff 与上下文，查明上一轮工程是否已完成或半截中断，自动补全所有未完成工程并向主人汇报]\n`
        + `• 被中断的原任务：${interrupted.prompt}`
      );
    }
    if (fresh.length === 1) {
      blocks.push(`[热重启前主人插话补充（同时顺手核对日志与上下文确认无未完成工程）]\n${fresh[0].prompt}`);
    } else if (fresh.length > 1) {
      blocks.push(
        `[热重启前主人连续插话补充了 ${fresh.length} 条消息（同时顺手核对日志与上下文确认无未完成工程）]\n`
        + fresh.map((it, idx) => `${idx + 1}. ${it.prompt}`).join('\n')
      );
    }
    const mergedPrompt = blocks.join('\n\n');

    setImmediate(async () => {
      try {
        if (typeof notifier.sendTelegramMessage === 'function') {
          const notice = interrupted && fresh.length
            ? `🔄 热重启恢复：检测到上轮任务被中断 + ${fresh.length} 条插话，正在自动比对日志/上下文并无缝续做…`
            : (interrupted
              ? `🔄 热重启恢复：检测到上轮任务「${summarizeInterjectionPreview(interrupted.prompt)}」在回复前被中断，正在自动比对日志/上下文继续完成未竟工程…`
              : (fresh.length > 1
                ? `🔄 热重启完成，正在自动续接重启前的 ${fresh.length} 条插话并核对未完成工程…`
                : `🔄 热重启完成，正在自动续接你的插话：「${summarizeInterjectionPreview(fresh[0].prompt)}」…`));
          await notifier.sendTelegramMessage(notice, { chatId: targetChatId, silent: true }).catch(() => {});
        }
        await runAndDeliver({
          chatId: targetChatId,
          prompt: mergedPrompt,
          notifier,
          forceNew,
          includeContext,
          isLocked,
        });
      } catch (e) {
        log('agy_bridge resumeDeferredInterjections err: ' + ((e && e.message) || e));
      }
    });
    return true;
  }

  function drainPendingInterjections(wasInterrupted = false) {
    if (!pendingInterjections.length || activeRun) return false;
    const batch = pendingInterjections.splice(0);
    syncPendingInterjectionsToDisk();
    const last = batch[batch.length - 1];
    const mergedPrompt = batch.length === 1
      ? (wasInterrupted
          ? `[主人中途打断了上一轮执行，转而要求]\n${batch[0].prompt}`
          : `[主人在上一轮执行期间插话补充]\n${batch[0].prompt}`)
      : (wasInterrupted
          ? `[主人中途打断了上一轮执行，并连续补充了 ${batch.length} 条指令]\n`
          : `[主人在上一轮执行期间连续插话补充了 ${batch.length} 条消息]\n`)
        + batch.map((item, idx) => `${idx + 1}. ${item.prompt}`).join('\n');

    const includeContext = batch.some((item) => item.includeContext);
    const forceNew = batch.some((item) => item.forceNew);

    setImmediate(async () => {
      try {
        if (!wasInterrupted && last.notifier && typeof last.notifier.sendTelegramMessage === 'function') {
          await last.notifier.sendTelegramMessage(
            batch.length > 1
              ? `💬 上一轮已完成，正在无缝接上你刚才的 ${batch.length} 条插话…`
              : `💬 上一轮已完成，正在无缝接上你的插话：「${summarizeInterjectionPreview(batch[0].prompt)}」…`,
            { chatId: last.chatId, silent: true }
          ).catch(() => {});
        }
        await runAndDeliver({
          chatId: last.chatId,
          prompt: mergedPrompt,
          notifier: last.notifier,
          forceNew,
          includeContext,
          isLocked: last.isLocked,
        });
      } catch (e) {
        log('agy_bridge drainPendingInterjections err: ' + ((e && e.message) || e));
      }
    });
    return true;
  }

  async function runAndDeliver({ chatId, prompt, notifier, forceNew = false, includeContext = false, isLocked = false }) {
    const cleanPrompt = String(prompt || '').trim();
    if (!cleanPrompt) {
      await notifier.sendTelegramMessage('消息内容不能为空哦～', { chatId });
      return { ok: false, error: '消息内容不能为空哦～' };
    }

    // 执行中插话通道：绝不丢消息！纯“停/别做了”直接秒中断，其余自动排队并附「⚡ 立即打断并切到这条」一键按钮
    if (activeRun && activeRun.child) {
      if (/^(?:停|停下|停一下|先停|先停一下|别做了|不要做了|停止|中断|中止|取消任务|stop|cancel|abort)[!！。.~～]*$/i.test(cleanPrompt)) {
        interruptRequestedForQueue = false;
        pendingInterjections = [];
        syncPendingInterjectionsToDisk();
        stop();
        await notifier.sendTelegramMessage('⏹ 收到，正在立即中断当前反重力任务…', { chatId });
        return { ok: true, stopRequested: true };
      }

      if (pendingInterjections.length >= 10) pendingInterjections.shift();
      pendingInterjections.push({
        chatId,
        prompt: cleanPrompt,
        forceNew,
        includeContext,
        isLocked,
        notifier,
        queuedAt: Date.now(),
      });
      syncPendingInterjectionsToDisk();
      const count = pendingInterjections.length;
      const sec = Math.max(1, Math.round((Date.now() - activeRun.startedAt) / 1000));
      const preview = summarizeInterjectionPreview(cleanPrompt);
      await notifier.sendTelegramMessage(
        `💬 收到你的插话（已暂存排队第 ${count} 条 · 当前任务已运行 ${sec}s）：\n「${preview}」\n\n`
        + `• 等当前任务跑完会自动无缝接上；\n`
        + `• 如果很急，点下方按钮立刻打断并切到这条 👇`,
        {
          chatId,
          silent: true,
          replyMarkup: buildInterjectionMarkup(count),
        }
      );
      return { ok: true, queued: true, queueLength: count };
    }

    let typingTimer = null;
    setBusyFlag(true);
    state.activeTurn = {
      chatId: String(chatId || ''),
      prompt: cleanPrompt.slice(0, 2000),
      preview: summarizeInterjectionPreview(cleanPrompt),
      startedAt: Date.now(),
      isLocked: Boolean(isLocked),
      includeContext: Boolean(includeContext),
    };
    saveState();
    const pulseTyping = () => {
      if (notifier && typeof notifier.sendChatAction === 'function') {
        notifier.sendChatAction('typing', chatId).catch(() => {});
      }
    };
    pulseTyping();
    typingTimer = setInterval(pulseTyping, 4500);
    if (typingTimer && typeof typingTimer.unref === 'function') typingTimer.unref();

    let res;
    let progressMsgId = null;
    let progressPending = true;
    // 收到指令立刻先回「收到，正在处理」并复用同一条消息做后续进度心跳，完成后自动清理防刷屏
    notifier.sendTelegramMessage('👌 收到，正在处理中…', {
      chatId,
      silent: true,
      replyMarkup: buildBusyMarkup(),
    }).then((r) => {
      progressPending = false;
      if (r && r.ok && r.messageId) progressMsgId = r.messageId;
    }).catch(() => { progressPending = false; });
    try {
      res = await ask(cleanPrompt, {
        forceNew,
        includeContext,
        onProgress: (note, extra = {}) => {
          const markup = extra.showStopButton ? buildBusyMarkup() : undefined;
          if (extra.replaceable && progressMsgId && typeof notifier.editTelegramMessageText === 'function') {
            notifier.editTelegramMessageText(chatId, progressMsgId, note, markup).catch(() => {});
            return;
          }
          if (extra.replaceable && progressPending) return;
          if (extra.replaceable) progressPending = true;
          notifier.sendTelegramMessage(note, {
            chatId,
            silent: true,
            replyMarkup: markup,
          }).then((r) => {
            if (extra.replaceable) {
              progressPending = false;
              if (r && r.ok && r.messageId) progressMsgId = r.messageId;
            }
          }).catch(() => { if (extra.replaceable) progressPending = false; });
        },
      });
    } finally {
      if (typingTimer) clearInterval(typingTimer);
      if (progressMsgId && typeof notifier.deleteTelegramMessage === 'function') {
        notifier.deleteTelegramMessage(chatId, progressMsgId).catch(() => {});
      }
    }

    if (!res.ok) {
      state.activeTurn = null;
      saveState();
      setBusyFlag(false);
      // 若是用户点击「⚡ 立即打断并切到这条」触发的中断，直接无缝切入排队插话，不发多余报错
      if (res.aborted && interruptRequestedForQueue && pendingInterjections.length > 0) {
        interruptRequestedForQueue = false;
        drainPendingInterjections(true);
        return res;
      }
      interruptRequestedForQueue = false;
      await notifier.sendTelegramMessage(res.error || '反重力暂时没有响应。', {
        chatId,
        replyMarkup: res.busy ? buildBusyMarkup() : (res.aborted ? buildReplyMarkup(isLocked) : undefined),
      });
      if (!res.aborted && pendingInterjections.length > 0) {
        drainPendingInterjections(false);
      }
      return res;
    }

    // 方案 1：解析并执行参谋附带的隐藏白名单指令标签 [[FISH_*:{...}]]
    let deliveryText = res.text;
    const directiveResults = [];
    const afterDeliverCallbacks = [];
    let hadExplicitSay = false;
    let willRestart = false;
    if (onDirective) {
      const extracted = extractDirectives(res.text);
      if (extracted.directives.length) {
        deliveryText = extracted.cleanText;
        const MAX_DIRECTIVES_PER_TURN = 12;
        const capped = extracted.directives.slice(0, MAX_DIRECTIVES_PER_TURN);
        for (const dir of capped) {
          if (String(dir.type || '').toUpperCase() === 'FISH_SAY') hadExplicitSay = true;
          try {
            const execRes = await onDirective(dir, { chatId, notifier });
            if (execRes && typeof execRes.afterDeliver === 'function') {
              afterDeliverCallbacks.push(execRes.afterDeliver);
              willRestart = true;
            }
            if (execRes && execRes.ok) {
              directiveResults.push(`✅ ${execRes.summary || dir.type}`);
            } else {
              directiveResults.push(`⚠️ ${(execRes && (execRes.summary || execRes.error)) || `${dir.type} 执行未完成`}`);
            }
          } catch (e) {
            log(`agy_bridge directive ${dir.type} err: ` + ((e && e.message) || e));
            directiveResults.push(`⚠️ ${dir.type} 出错：${(e && e.message) || '未知错误'}`);
          }
        }
        if (extracted.directives.length > MAX_DIRECTIVES_PER_TURN) {
          directiveResults.push(`ℹ️ 其余 ${extracted.directives.length - MAX_DIRECTIVES_PER_TURN} 条指令已限流跳过`);
        }
      }
    }

    const durTag = typeof res.durationSec === 'number' && res.durationSec > 0
      ? `${res.durationSec.toFixed(1)}s`
      : '';
    const head = `🧠 反重力参谋${res.isNewSession ? '（新会话）' : ''}${durTag ? ` · ${durTag}` : ''}`;
    let footer = '';
    if (directiveResults.length) {
      const hasWarn = directiveResults.some((l) => l.startsWith('⚠️'));
      const okLines = [
        `🐟 ${petName}（立正敬礼）：收到哈基米指挥！这就给你办妥啦～`,
        `🐟 ${petName}（拍拍鱼鳍）：听从首席参谋调度，任务漂漂亮亮完成！`,
        `🐟 ${petName}（游过来交差）：哼哼，这点小事包在本鱼身上，搞定啦～`,
        `🐟 ${petName}（元气报到）：遵命！已按指挥同步办好，请主人检阅～`,
        `🐟 ${petName}（亮出小本本）：收到指令秒速执行完毕，夸夸我嘛～`,
        `🐟 ${petName}（甩甩尾巴）：配合默契！后台已经全部同步落地啦～`,
      ];
      const warnLines = [
        `🐟 ${petName}（挠挠头汇报）：听从指挥去办啦，不过有一项卡壳了，汇报如下～`,
        `🐟 ${petName}（眨眨眼交差）：收到调度已尽力执行，下面这几项请主人看一眼哦～`,
      ];
      const pool = hasWarn ? warnLines : okLines;
      const ackHeader = pool[Math.floor(Math.random() * pool.length)];
      footer = `\n\n${ackHeader}\n` + directiveResults.map((l) => `• ${l}`).join('\n');
    }
    const body = (deliveryText || `（已通知${petName}执行完毕）`) + footer;
    await notifier.sendTelegramMessage(`${head}\n\n${body}`, {
      chatId,
      replyMarkup: buildReplyMarkup(isLocked),
    });
    state.activeTurn = null;
    saveState();
    setBusyFlag(false);
    res.directiveResults = directiveResults;
    if (onTurnComplete) {
      try {
        onTurnComplete({
          prompt: cleanPrompt,
          replyText: deliveryText,
          directiveResults,
          isNewSession: res.isNewSession,
          durationSec: typeof res.durationSec === 'number' ? res.durationSec : 0,
          hadExplicitSay,
          willRestart,
        });
      } catch {}
    }
    if (afterDeliverCallbacks.length > 0) {
      if (pendingInterjections.length > 0) {
        // 本轮即将热重启：将插话队列持久化落盘，绝不盲目起新进程被重启腰斩，重启回来后自动续接！
        const toDefer = pendingInterjections.splice(0).map((it) => ({
          chatId: it.chatId,
          prompt: it.prompt,
          forceNew: Boolean(it.forceNew),
          includeContext: Boolean(it.includeContext),
          isLocked: it.isLocked !== false,
          queuedAt: Number(it.queuedAt) || Date.now(),
        }));
        state.deferredInterjections = [...(state.deferredInterjections || []), ...toDefer].slice(-10);
        saveState();
        await notifier.sendTelegramMessage(
          `💬 已安全暂存你的 ${toDefer.length} 条插话，等大肥鱼热重启回来（约 4 秒）立刻自动续接执行！`,
          { chatId, silent: true }
        ).catch(() => {});
      }
      for (const cb of afterDeliverCallbacks) {
        try { cb(); } catch (e) { log('agy_bridge afterDeliver err: ' + ((e && e.message) || e)); }
      }
    } else if (pendingInterjections.length > 0) {
      drainPendingInterjections(false);
    }
    return res;
  }

  function formatHelpText() {
    return (
      `🧠 反重力首席参谋 · 下级指令速查：\n`
      + `• /agy — 锁定常驻反重力对话模式（直接打字畅聊）\n`
      + `• /agy <想法/问题> — 单次找参谋出主意（保留上下文）\n`
      + `• /consult [问题] 或 /agy brief [问题] — 带大肥鱼实时情报会诊\n`
      + `• /agy status（或 /agy_status）— 状态面板（CLI/模式/指令桥/异动唤醒/额度）\n`
      + `• /agy mode [advisor|exec|full]（或 /agy_mode）— 切换权限模式（首席参谋 / 实战编辑 / 全权委托）\n`
      + `• /agy usage（或 /agy_usage）— 查看剩余额度与重置倒计时（0 消耗）\n`
      + `• /agy alert [on|off]（或 /agy_alert）— 开关额度重置自动提醒（Telegram + Bark）\n`
      + `• /agy escalate [on|off|cooldown <分钟>]（或 /agy_escalate）— 开关/调冷却：大肥鱼异动反向唤醒快评\n`
      + `• /agy new [问题]（或 /agy_new）— 清空上下文，新开一段参谋会话\n`
      + `• /agy cwd [路径]（或 /agy_cwd）— 查看或切换工作区目录\n`
      + `• /agy model [模型名|default]（或 /agy_model）— 切换或恢复默认模型\n`
      + `• /agy stop（或 /agy_stop）— 中断正在执行的任务\n`
      + `• /agy help（或 /agy_help）— 查看本速查表\n\n`
      + `⏱ 长任务守护与插话：单轮活跃自动续命上限 20 分钟（无输出 6 分钟熔断）；任务运行中可直接发消息插话（自动排队接续，或一键「⚡ 立即打断并切到这条」），直接发「停 / 别做了」亦可秒中断。\n`
      + `🔀 自动交接：在任意模式直接喊「大肥鱼 / 哈基米 / 主工作区」自动切换通道并转达。\n`
      + `🔗 参谋→${petName} 指令桥已内置（只读模式也可用）：直接用自然语言让我让${petName}桌面口癖播报、定提醒、写带 Google Maps 路线的 iCloud 日程、记持仓、设锁盈抛售哨兵、增删行情/商品盯梢或发 Bark 强提醒即可。`
    );
  }

  async function handleTelegramCommand({ chatId, text, notifier, getTarget, setTarget }) {
    let trimmed = String(text || '').trim();
    const isLocked = typeof getTarget === 'function' && getTarget() === 'agy';

    // 0. 兼容 Telegram 菜单下级快捷指令：/agy_<subcmd> [参数] → /agy <subcmd> [参数]
    const subAlias = trimmed.match(/^\/agy_([a-z]+)(?:@\w+)?(?:\s+([\s\S]+))?$/i);
    if (subAlias) {
      const sub = String(subAlias[1] || '').toLowerCase();
      const rest = String(subAlias[2] || '').trim();
      trimmed = rest ? `/agy ${sub} ${rest}` : `/agy ${sub}`;
    }

    // 1. /consult [问题] → 快捷带大肥鱼实时情报会诊
    const consultMatch = trimmed.match(/^\/consult(@\w+)?(?:\s+([\s\S]+))?$/i);
    if (consultMatch) {
      const q = String(consultMatch[2] || '').trim()
        || '结合大肥鱼刚刚给你的实时情报（日程、行情、提醒、状态），从参谋视角给我几条今天最值得关注或有创意的建议吧！';
      await runAndDeliver({ chatId, prompt: q, notifier, includeContext: true, isLocked });
      return true;
    }

    // 2. /agy 及子命令
    const agyMatch = trimmed.match(/^\/agy(@\w+)?(?:\s+([\s\S]+))?$/i);
    if (!agyMatch) return false;

    const arg = String(agyMatch[2] || '').trim();

    // /agy（无参数）→ 切换为常驻反重力参谋模式并附下级分支提示
    if (!arg) {
      if (typeof setTarget === 'function') setTarget('agy');
      const envInfo = await checkEnvironment();
      const convHint = state.conversationId
        ? `当前续接会话 ${state.conversationId.slice(0, 8)}…（${state.turnCount} 轮）`
        : '下次发消息将开启新参谋会话';
      const escState = state.escalation.enabled !== false ? `🚨 已开（${state.escalation.cooldownMinutes}m冷却）` : '🔕 已关';
      await notifier.sendTelegramMessage(
        `🧠 已切入「反重力首席参谋」常驻模式（${hostLabel}）！\n`
        + `• 状态：${envInfo.installed && envInfo.loggedIn ? `✅ 就绪（v${envInfo.version}）` : '⚠️ 请先检查 CLI 登录状态（发 /agy_status）'}\n`
        + `• 模式：${MODE_META[state.mode].label}\n`
        + `• 会话：${convHint}\n`
        + `• 异动唤醒：${escState}\n\n`
        + `📌 常用下级分支（直接点按或输入）：\n`
        + `• /agy_status 状态面板 ｜ /agy_mode 切权限模式\n`
        + `• /agy_usage 查额度 ｜ /agy_alert 额度重置提醒\n`
        + `• /agy_escalate 异动反向唤醒 ｜ /consult 带情报会诊\n`
        + `• /agy_new 新话题 ｜ /agy_stop 中断 ｜ /agy_help 全指令\n\n`
        + `现在直接发消息就全都直达我这边（随时发 /chat 切回${petName}）！`,
        {
          chatId,
          replyMarkup: {
            inline_keyboard: [
              [
                { text: '✨ 新开话题', callback_data: 'agy:new' },
                { text: '📋 带情报会诊', callback_data: 'agy:brief' },
                { text: '📊 查额度', callback_data: 'agy:usage' },
              ],
              [
                { text: '🚨 异动唤醒', callback_data: 'agy:escalate:toggle' },
                { text: `⚙️ 模式:${MODE_META[state.mode].shortLabel}`, callback_data: 'agy:mode:cycle' },
                { text: '📖 全部指令', callback_data: 'agy:help' },
              ],
              [
                { text: `💬 切回${petName}`, callback_data: 'agy:chat' },
              ],
            ],
          },
        }
      );
      return true;
    }

    // /agy help
    if (/^(?:help|帮助|\?)$/i.test(arg)) {
      await notifier.sendTelegramMessage(formatHelpText(), {
        chatId,
        replyMarkup: buildReplyMarkup(isLocked),
      });
      return true;
    }

    // /agy usage / quota
    if (/^(?:usage|quota|limit|额度|剩余额度|余额)$/i.test(arg)) {
      const u = await syncUsageWatchState({ allowTrigger: false }) || await fetchUsage();
      await notifier.sendTelegramMessage(formatUsageText(u), {
        chatId,
        replyMarkup: buildUsageMarkup(),
      });
      return true;
    }

    // /agy alert [on|off]
    const alertM = arg.match(/^(?:alert|notify|remind|提醒|重置提醒)(?:\s+(.+))?$/i);
    if (alertM) {
      const aArg = String(alertM[1] || '').trim().toLowerCase();
      if (/^(on|1|true|开|开启|打开)$/i.test(aArg)) setResetAlertEnabled(true);
      else if (/^(off|0|false|关|关闭)$/i.test(aArg)) setResetAlertEnabled(false);
      const on = state.usageWatch.enabled !== false;
      await notifier.sendTelegramMessage(
        on
          ? '🔔 反重力额度重置提醒：已开启（每次 5 小时 / 每周额度满血重置时自动推送 Telegram + Bark）'
          : '🔕 反重力额度重置提醒：已关闭（可随时发 /agy alert on 重新开启）',
        { chatId, replyMarkup: buildUsageMarkup() }
      );
      return true;
    }

    // /agy escalate [on|off|cooldown <min>]
    const escM = arg.match(/^(?:escalate|auto|异动|快评|唤醒|反向唤醒)(?:\s+(.+))?$/i);
    if (escM) {
      const eArg = String(escM[1] || '').trim();
      const cdM = eArg.match(/^(?:cooldown|cd|冷却)\s+(\d{1,3})$/i);
      if (cdM) {
        const mins = setEscalationCooldown(Number(cdM[1]));
        await notifier.sendTelegramMessage(`⏱ 已调整异动反向唤醒冷却时间为 ${mins} 分钟（高优先级异动冷却减半）。`, {
          chatId,
          replyMarkup: buildEscalationMarkup(),
        });
        return true;
      }
      if (/^(on|1|true|开|开启|打开)$/i.test(eArg)) setEscalationEnabled(true);
      else if (/^(off|0|false|关|关闭)$/i.test(eArg)) setEscalationEnabled(false);
      const on = state.escalation.enabled !== false;
      await notifier.sendTelegramMessage(
        (on
          ? `🚨 大肥鱼事件反向唤醒：已开启\n• 触发源：行情异动 / 海外商品补货降价 / 主力机高温警报\n• 冷却：同标的 ${state.escalation.cooldownMinutes} 分钟（高优事件减半）\n• 夜间静默：${state.escalation.quietStartHour}:00 - ${state.escalation.quietEndHour}:00（高优硬件高温除外）`
          : '🔕 大肥鱼事件反向唤醒：已关闭（发 /agy escalate on 可重新开启）')
        + '\n\n调冷却示例：/agy escalate cooldown 20',
        { chatId, replyMarkup: buildEscalationMarkup() }
      );
      return true;
    }

    // /agy status
    if (/^(?:status|状态|info)$/i.test(arg)) {
      const [envInfo, usageInfo] = await Promise.all([
        checkEnvironment(),
        syncUsageWatchState({ allowTrigger: false }).catch(() => null),
      ]);
      await notifier.sendTelegramMessage(formatStatusText(envInfo, usageInfo), {
        chatId,
        replyMarkup: activeRun ? buildBusyMarkup() : buildReplyMarkup(isLocked),
      });
      return true;
    }

    // /agy stop / cancel
    if (/^(?:stop|cancel|abort|停止|中断)$/i.test(arg)) {
      const stopped = stop();
      await notifier.sendTelegramMessage(
        stopped ? '⏹ 正在中断当前反重力任务…' : '当前没有正在运行的反重力任务哦～',
        { chatId }
      );
      return true;
    }

    // /agy new [prompt]
    const newM = arg.match(/^(?:new|reset|clear|新会话|新话题)(?:\s+([\s\S]+))?$/i);
    if (newM) {
      resetConversation();
      if (typeof setTarget === 'function') setTarget('agy');
      const nextPrompt = String(newM[1] || '').trim();
      if (!nextPrompt) {
        await notifier.sendTelegramMessage('✨ 已开启全新参谋会话并自动切入「反重力参谋」模式！现在直接打字就会发给我啦～（发 /chat 随时切回大肥鱼）', {
          chatId,
          replyMarkup: buildReplyMarkup(true),
        });
        return true;
      }
      await runAndDeliver({ chatId, prompt: nextPrompt, notifier, forceNew: true, isLocked: true });
      return true;
    }

    // /agy brief [prompt]
    const briefM = arg.match(/^(?:brief|consult|会诊|参谋)(?:\s+([\s\S]+))?$/i);
    if (briefM) {
      const q = String(briefM[1] || '').trim()
        || '结合大肥鱼最新的实时情报快照，给我做一次有洞察力的参谋简评和创意建议吧！';
      await runAndDeliver({ chatId, prompt: q, notifier, includeContext: true, isLocked });
      return true;
    }

    // /agy mode [advisor|exec|full]
    const modeM = arg.match(/^(?:mode|模式)(?:\s+(.+))?$/i);
    if (modeM) {
      const mArg = String(modeM[1] || '').trim();
      if (!mArg) {
        await notifier.sendTelegramMessage(
          `当前反重力权限模式：${MODE_META[state.mode].label}\n\n可选模式：\n`
          + `• advisor：${MODE_META.advisor.label}\n`
          + `• exec：${MODE_META.exec.label}\n`
          + `• full：${MODE_META.full.label}`,
          {
            chatId,
            replyMarkup: {
              inline_keyboard: [[
                { text: '🧠 首席参谋', callback_data: 'agy:mode:advisor' },
                { text: '✍️ 实战编辑', callback_data: 'agy:mode:exec' },
                { text: '⚡ 全权委托', callback_data: 'agy:mode:full' },
              ]],
            },
          }
        );
        return true;
      }
      const nextInfo = setMode(mArg);
      await notifier.sendTelegramMessage(`✅ 已切换反重力权限模式：${nextInfo.label}`, { chatId });
      return true;
    }

    // /agy cwd [dir]
    const cwdM = arg.match(/^(?:cwd|dir|cd|目录)(?:\s+([\s\S]+))?$/i);
    if (cwdM) {
      const dirArg = String(cwdM[1] || '').trim();
      if (!dirArg) {
        await notifier.sendTelegramMessage(`📂 当前反重力工作目录：\n${getWorkingDir()}\n\n发 /agy cwd <路径> 可切换目录。`, { chatId });
        return true;
      }
      const r = setWorkingDir(dirArg);
      await notifier.sendTelegramMessage(r.ok ? `📂 已切换反重力工作目录：\n${r.cwd}` : `⚠️ ${r.error}`, { chatId });
      return true;
    }

    // /agy model [slug]
    const modelM = arg.match(/^(?:model|模型)(?:\s+([\s\S]+))?$/i);
    if (modelM) {
      const modArg = String(modelM[1] || '').trim();
      if (!modArg) {
        await notifier.sendTelegramMessage(`🤖 当前反重力模型：${state.model || '跟随 Antigravity 默认设置'}\n发 /agy model <模型名> 切换，或 /agy model default 恢复默认。`, { chatId });
        return true;
      }
      const saved = setModel(modArg);
      await notifier.sendTelegramMessage(saved ? `🤖 已指定反重力模型：${saved}` : '🤖 已恢复跟随 Antigravity 默认模型。', { chatId });
      return true;
    }

    // 其他情况：直接作为参谋提问正文发送
    await runAndDeliver({ chatId, prompt: arg, notifier, isLocked });
    return true;
  }

  async function handleTelegramCallback({ chatId, messageId, text, callbackQueryId, data, notifier, getTarget, setTarget, onSwitchChat }) {
    const parts = String(data || '').split(':');
    if (parts[0] !== 'agy') return false;
    const act = parts[1] || '';

    if (act === 'new') {
      pendingInterjections = [];
      interruptRequestedForQueue = false;
      resetConversation();
      if (typeof setTarget === 'function') setTarget('agy');
      await notifier.answerCallbackQuery(callbackQueryId, '✨ 已新开话题并锁定反重力参谋');
      await notifier.sendTelegramMessage('✨ 已清空上一轮上下文并自动切入「反重力首席参谋」模式！\n现在直接打字就会发给我啦～（随时点下方或发 /chat 切回大肥鱼）', {
        chatId,
        replyMarkup: buildReplyMarkup(true),
      });
      return true;
    }
    if (act === 'lock') {
      if (typeof setTarget === 'function') setTarget('agy');
      await notifier.answerCallbackQuery(callbackQueryId, '🧠 已锁定反重力参谋模式');
      await notifier.sendTelegramMessage('🧠 已切入常驻「反重力首席参谋」模式，现在直接打字就直达我啦～（发 /chat 随时切回大肥鱼）', {
        chatId,
        replyMarkup: buildReplyMarkup(true),
      });
      return true;
    }
    if (act === 'chat') {
      if (typeof onSwitchChat === 'function') {
        await onSwitchChat();
      } else if (typeof setTarget === 'function') {
        setTarget('chat');
      }
      await notifier.answerCallbackQuery(callbackQueryId, '💬 已切回大肥鱼陪聊');
      return true;
    }
    if (act === 'help') {
      await notifier.answerCallbackQuery(callbackQueryId, '📖 已展开 /agy 指令速查');
      const isLocked = typeof getTarget === 'function' && getTarget() === 'agy';
      await notifier.sendTelegramMessage(formatHelpText(), {
        chatId,
        replyMarkup: buildReplyMarkup(isLocked),
      });
      return true;
    }
    if (act === 'stop') {
      interruptRequestedForQueue = false;
      const dropped = pendingInterjections.length;
      pendingInterjections = [];
      const ok = stop();
      await notifier.answerCallbackQuery(callbackQueryId, ok ? '⏹ 已发出中断指令，正在停止任务' : '当前无运行中任务');
      if (messageId && typeof notifier.editTelegramMessageText === 'function') {
        const base = String(text || '🧠 反重力参谋执行中').replace(/\n+(?:⏹ 已收到中断指令|⚡ 已打断上一轮|🗑 已撤回)[\s\S]*$/, '');
        await notifier.editTelegramMessageText(
          chatId,
          messageId,
          base + (ok
            ? `\n\n⏹ 已收到中断指令，正在强制中止当前反重力任务…${dropped > 0 ? `（同时已清空 ${dropped} 条暂存插话）` : ''}`
            : '\n\nℹ️ 当前已无运行中的反重力任务')
        ).catch(() => {});
      }
      return true;
    }
    if (act === 'interrupt_now') {
      if (!pendingInterjections.length) {
        await notifier.answerCallbackQuery(callbackQueryId, '插话已执行或已清空');
        if (messageId && typeof notifier.editTelegramMessageText === 'function') {
          await notifier.editTelegramMessageText(chatId, messageId, String(text || '插话') + '\n\nℹ️ 该插话已处理').catch(() => {});
        }
        return true;
      }
      if (activeRun && activeRun.child) {
        interruptRequestedForQueue = true;
        stop();
        await notifier.answerCallbackQuery(callbackQueryId, '⚡ 正在打断上一轮并切到你的插话…');
        if (messageId && typeof notifier.editTelegramMessageText === 'function') {
          const base = String(text || '💬 插话').replace(/\n+⚡ 已打断上一轮[\s\S]*$/, '');
          await notifier.editTelegramMessageText(
            chatId,
            messageId,
            base + '\n\n⚡ 已打断上一轮任务，正在立刻切入执行你的插话…'
          ).catch(() => {});
        }
      } else {
        await notifier.answerCallbackQuery(callbackQueryId, '上一轮刚结束，立刻执行你的插话');
        if (messageId && typeof notifier.editTelegramMessageText === 'function') {
          await notifier.editTelegramMessageText(chatId, messageId, String(text || '💬 插话') + '\n\n⚡ 正在执行你的插话…').catch(() => {});
        }
        drainPendingInterjections(false);
      }
      return true;
    }
    if (act === 'drop_queue') {
      const dropped = pendingInterjections.length;
      pendingInterjections = [];
      syncPendingInterjectionsToDisk();
      interruptRequestedForQueue = false;
      await notifier.answerCallbackQuery(callbackQueryId, dropped > 0 ? `🗑 已撤回 ${dropped} 条插话` : '当前没有排队的插话');
      if (messageId && typeof notifier.editTelegramMessageText === 'function') {
        const base = String(text || '💬 插话').replace(/\n+🗑 已撤回[\s\S]*$/, '');
        await notifier.editTelegramMessageText(
          chatId,
          messageId,
          base + '\n\n🗑 已撤回这条插话（原任务不受影响继续执行）'
        ).catch(() => {});
      }
      return true;
    }
    if (act === 'brief') {
      await notifier.answerCallbackQuery(callbackQueryId, '📋 正在拉取实时情报请参谋分析…');
      const isLocked = typeof getTarget === 'function' && getTarget() === 'agy';
      await runAndDeliver({
        chatId,
        prompt: '结合大肥鱼最新的实时情报（日程、行情、提醒、状态），从参谋角度给我几条今天最实用或最有意思的建议吧！',
        notifier,
        includeContext: true,
        isLocked,
      });
      return true;
    }
    if (act === 'usage') {
      await notifier.answerCallbackQuery(callbackQueryId, '📊 正在查询实时额度…');
      const u = await syncUsageWatchState({ allowTrigger: false }) || await fetchUsage();
      await notifier.sendTelegramMessage(formatUsageText(u), {
        chatId,
        replyMarkup: buildUsageMarkup(),
      });
      return true;
    }
    if (act === 'alert') {
      const nextOn = parts[2] === 'on' ? true : (parts[2] === 'off' ? false : !(state.usageWatch.enabled !== false));
      setResetAlertEnabled(nextOn);
      await notifier.answerCallbackQuery(callbackQueryId, nextOn ? '🔔 已开启重置提醒' : '🔕 已关闭重置提醒');
      await notifier.sendTelegramMessage(
        nextOn
          ? '🔔 反重力额度重置提醒已开启（到点自动推送 Telegram + Bark）'
          : '🔕 反重力额度重置提醒已关闭',
        { chatId, replyMarkup: buildUsageMarkup() }
      );
      return true;
    }
    if (act === 'escalate') {
      const sub = parts[2] || 'toggle';
      if (sub === 'consult') {
        await notifier.answerCallbackQuery(callbackQueryId, '🧠 正在拉起参谋深聊这条异动…');
        const isLocked = typeof getTarget === 'function' && getTarget() === 'agy';
        const ctxPrompt = lastEscalationBrief
          ? `围绕刚刚大肥鱼反向唤醒的这条异动展开深度分析并给出下一步执行方案：\n标题：${lastEscalationBrief.title}\n摘要：${lastEscalationBrief.summary}\n此前快评：${lastEscalationBrief.analysis}`
          : '结合大肥鱼最新的实时行情、海外商品盯梢和主力机状态，给我做一次深度局势评估和下一步建议吧！';
        await runAndDeliver({
          chatId,
          prompt: ctxPrompt,
          notifier,
          includeContext: true,
          isLocked,
        });
        return true;
      }
      const nextOn = sub === 'on' ? true : (sub === 'off' ? false : !(state.escalation.enabled !== false));
      setEscalationEnabled(nextOn);
      await notifier.answerCallbackQuery(callbackQueryId, nextOn ? '🚨 已开启异动快评' : '🔕 已关闭异动快评');
      await notifier.sendTelegramMessage(
        nextOn
          ? `🚨 大肥鱼事件反向唤醒已开启（冷却 ${state.escalation.cooldownMinutes} 分钟）`
          : '🔕 大肥鱼事件反向唤醒已关闭',
        { chatId, replyMarkup: buildEscalationMarkup() }
      );
      return true;
    }
    if (act === 'mode') {
      const sub = parts[2] || 'cycle';
      let nextMode;
      if (sub === 'cycle') {
        const order = ['advisor', 'exec', 'full'];
        const idx = order.indexOf(state.mode);
        nextMode = order[(idx + 1) % order.length];
      } else {
        nextMode = sub;
      }
      const info = setMode(nextMode);
      await notifier.answerCallbackQuery(callbackQueryId, `已切换：${info.shortLabel}`);
      await notifier.sendTelegramMessage(`⚙️ 反重力参谋权限模式已切换为：${info.label}`, { chatId });
      return true;
    }

    await notifier.answerCallbackQuery(callbackQueryId);
    return true;
  }

  return {
    getBinary,
    getWorkingDir,
    setWorkingDir,
    setMode,
    setModel,
    resetConversation,
    checkEnvironment,
    fetchUsage,
    formatUsageText,
    setResetAlertEnabled,
    setEscalationEnabled,
    setEscalationCooldown,
    escalateEvent,
    auditLocalWork,
    syncUsageWatchState,
    startUsageWatcher,
    stopUsageWatcher,
    ask,
    stop,
    getChatLog,
    appendChatLog,
    setLiveRunMeta: (m) => { liveRunMeta = m; },
    onRunIdle,
    isBusy: () => Boolean(activeRun || activeEscalation),
    getState: () => ({ ...state, modeMeta: MODE_META[state.mode], busy: Boolean(activeRun), escalating: Boolean(activeEscalation) }),
    runAndDeliver,
    resumeDeferredInterjections,
    handleTelegramCommand,
    handleTelegramCallback,
  };
}

module.exports = {
  createAgyBridge,
  resolveAgyBinary,
  normalizeMode,
  extractDirectives,
  DIRECTIVE_TYPES,
  MODE_META,
};
