/* ===========================================================================
 * 大肥鱼桌宠 —— 非官方个人实验分支
 * ---------------------------------------------------------------------------
 * 源码来源：https://github.com/ygc06/fishpet-release
 * 本分支修改者：JTomBall
 *
 * 声明：未获原作者明确授权，仅供小范围测试交流，请勿商用或二次分发。
 *       原作者如有异议，请通过仓库 issue 联系，将立即停止分发并配合处理。
 *
 * 素材：Live2D「大肥鱼」角色模型、贴图、原角色形象版权归角色原作者
 *       （神宫凉子 / 霓虹猫_NeonNeko 等），详见《素材来源与授权说明.md》。
 *       第三方组件（Electron / Live2D Cubism / PixiJS / ws 等）各自受其许可证约束。
 * =========================================================================== */
// JTomBall和她刚出生的肥鱼仔

// DSH 小肥鱼 —— Electron 主进程
// 个人情绪和聊天记忆不在这里；主进程负责窗口、Agent 通道与云端语音。
const {
  app,
  BrowserWindow,
  desktopCapturer,
  ipcMain,
  screen,
  Menu,
  Tray,
  nativeImage,
  globalShortcut,
  shell,
  powerMonitor,
  Notification,
  safeStorage,
  net,
} = require('electron');
const path = require('path');
const fs = require('fs');
const { execFile } = require('child_process');
const localServer = require('./server');
const { AgentTransport, readBridgeDiscovery } = require('./agent_transport');
const { createAgentState, reduceAgentState } = require('./agent_state');
const { createActivityMonitor } = require('./activity_monitor');
const { createVoiceTts } = require('./voice_tts');
const { createUpdater } = require('./updater');
const { ensureDshSetup, publicDshStatus } = require('./dsh_setup');
const weather = require('./weather');
const vision = require('./vision');
const calendar = require('./calendar');
const { createChatArchiveManager } = require('./chat_archive');
const { createDshTrayController } = require('./dsh_tray');
const { createWhatsNewController } = require('./whats_new');
const hwmon = require('./hwmon');

if (process.env.PET_USER_DATA) {
  app.setPath('userData', path.resolve(process.env.PET_USER_DATA));
} else {
  // Pick the profile by install folder: FishPet -> fishpet (DSH), FishPet-GLM -> FishPet-GLM.
  const installRoot = path.basename(path.resolve(__dirname, '..'));
  const profile = /FishPet-GLM$/i.test(installRoot) ? 'FishPet-GLM' : 'fishpet';
  app.setPath('userData', path.join(app.getPath('appData'), profile));
}
// 桌宠是全屏透明置顶窗口，GPU 合成曾经抢走视频播放器的 overlay 层，
// 导致看视频时一点桌宠画面就变黑 —— 所以以前是直接 disableHardwareAcceleration()。
//
// 但那等于把 Live2D 的每一个像素都丢给 CPU 软件光栅化（WARP），实测 GPU 进程
// 常驻吃掉约 7 个核，是这台机器持续高负载、CPU 温度压不下来的直接原因之一。
// 现在改回硬件加速，并放行 GPU 黑名单；如果又出现「看视频变黑」，再单独针对
// 那个场景降级，而不是让桌宠一直烧 CPU。
// app.disableHardwareAcceleration();
app.commandLine.appendSwitch('ignore-gpu-blocklist');
app.commandLine.appendSwitch('js-flags', '--max-old-space-size=192');
app.commandLine.appendSwitch('disk-cache-size', '1048576');
app.commandLine.appendSwitch('disable-features', 'MediaRouter,SpellcheckService');
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

const LOG = path.join(app.getPath('userData'), 'pet-boot.log');
// 日志不再每次启动清空：保留现场，排障时才看得到上一次更新/崩溃写过什么。
// 超过上限就轮转，只留一代 .old，且**先删旧的 .old**再改名，避免占两份空间。
const LOG_ROTATE_BYTES = 2 * 1024 * 1024;
let logBytes = 0;

function rotateLog() {
  try { fs.rmSync(LOG + '.old', { force: true }); } catch (e) {}
  try { fs.renameSync(LOG, LOG + '.old'); } catch (e) {}
  logBytes = 0;
}

function log(m) {
  try {
    const line = new Date().toISOString().slice(11, 19) + ' ' + m + String.fromCharCode(10);
    fs.appendFileSync(LOG, line);
    logBytes += Buffer.byteLength(line);
    if (logBytes > LOG_ROTATE_BYTES) rotateLog();
  } catch (e) {}
}
try {
  logBytes = fs.statSync(LOG).size;
  if (logBytes > LOG_ROTATE_BYTES) rotateLog();
} catch (e) {
  logBytes = 0;
}
process.on('uncaughtException', (e) => log('UNCAUGHT ' + (e && e.stack || e)));
process.on('unhandledRejection', (e) => log('REJECT ' + (e && e.stack || e)));

const ROOT = path.join(__dirname, '..');
let PORT = 0;            // 真的端口在 listen 之后才知道（0 = 让系统分一个空的）

const POS_FILE = path.join(app.getPath('userData'), 'pet-pos.json');
let petModelPos = null; // 模型在屏幕上的最后位置（用于重启后恢复，不用每次拖）
const PREFS_FILE = path.join(app.getPath('userData'), 'pet-prefs.json');
const AGENT_CONFIG_FILE = path.join(app.getPath('userData'), 'agent-bridge.json');
const VOICE_CONFIG_FILE = path.join(app.getPath('userData'), 'pet-voice.json');
const DEFAULT_W = 460;
const DEFAULT_H = 660;
const CHAT_RESERVE = 360;   // 左右各留一张聊天卡的透明画布空间
const EMOTION_WINDOW_W = 440;
const EMOTION_WINDOW_H = 566;
const DEFAULT_MODEL_SIZE = 100;
const MIN_MODEL_SIZE = 60;
const MAX_MODEL_SIZE = 120;
const DEFAULT_FORM_INDEX = 1;
const DEFAULT_WINDOW_LAYER = 'top';
const LAYER_RECOVERY_ACCELERATOR = 'CommandOrControl+Alt+Shift+T';
const WINDOW_EDGE_GAP = 8;
const MODEL_SCREEN_EDGE_GAP = 220;

function normalizeModelSize(value) {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return DEFAULT_MODEL_SIZE;
  return Math.max(MIN_MODEL_SIZE, Math.min(MAX_MODEL_SIZE, n));
}

function normalizeWindowLayer(value) {
  return value === 'bottom' ? 'bottom' : DEFAULT_WINDOW_LAYER;
}

// 手工编辑过的 json 常带 UTF-8 BOM（Windows 记事本 / PowerShell Set-Content 都会写），
// JSON.parse 会因此抛错，被上层 catch 吞掉后静默回退默认值 —— 这里统一剥掉。
function readJsonFile(file) {
  const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  return JSON.parse(text);
}

function loadPrefs() {
  try {
    const j = readJsonFile(PREFS_FILE);
    const savedForm = Number(j.form);
    return {
      form: Number.isFinite(savedForm)
        ? Math.max(0, Math.min(2, Math.round(savedForm)))
        : DEFAULT_FORM_INDEX,
      drag: j.drag !== false,
      modelSize: normalizeModelSize(j.modelSize),
      windowLayer: normalizeWindowLayer(j.windowLayer),
      activityAwareness: j.activityAwareness !== false,
      voiceEnabled: j.voiceEnabled !== false,
      targetFps: j.targetFps,
      renderQuality: j.renderQuality,
      mouseFollow: j.mouseFollow !== false,
      calendarFeeds: Array.isArray(j.calendarFeeds) ? j.calendarFeeds : [],
      calendarOutlook: j.calendarOutlook === true,
      dshAutoHideOnMinimize: j.dshAutoHideOnMinimize !== false,
      lastSeenVersion: typeof j.lastSeenVersion === 'string' ? j.lastSeenVersion.trim() : '',
    };
  } catch (e) {
    return {
      form: DEFAULT_FORM_INDEX,
      drag: true,
      modelSize: DEFAULT_MODEL_SIZE,
      windowLayer: DEFAULT_WINDOW_LAYER,
      activityAwareness: true,
      voiceEnabled: true,
      targetFps: 24,
      renderQuality: 'medium',
      mouseFollow: true,
      calendarFeeds: [],
      calendarOutlook: false,
      dshAutoHideOnMinimize: true,
      lastSeenVersion: '',
    };
  }
}

// 每位 Windows 用户独立的 Apple ICS / 日历账号隔离区（位于 %APPDATA%\<profile>\user-accounts\apple-ics.json）
// 绝不存放在安装目录 app/ 内，全新安装时默认空白，不随补丁或安装包分发。
const USER_ACCOUNTS_DIR = path.join(app.getPath('userData'), 'user-accounts');
const CHAT_ARCHIVE_DIR = path.join(USER_ACCOUNTS_DIR, 'chat-archives');
const chatArchive = createChatArchiveManager({ archiveDir: CHAT_ARCHIVE_DIR, log });
const APPLE_ICS_FILE = path.join(USER_ACCOUNTS_DIR, 'apple-ics.json');

function showWindowsSystemNotification(title, body) {
  try {
    if (!Notification || !Notification.isSupported || !Notification.isSupported()) return false;
    const iconPath = path.join(__dirname, '..', 'FishPet.ico');
    const n = new Notification({
      title: String(title || '大肥鱼').slice(0, 80),
      body: String(body || '').slice(0, 240),
      icon: fs.existsSync(iconPath) ? iconPath : undefined,
      silent: false,
    });
    n.on('click', () => {
      try {
        if (typeof togglePetVisibility === 'function' && petHidden) togglePetVisibility(true);
      } catch {}
    });
    n.show();
    return true;
  } catch {
    return false;
  }
}

function encryptVaultSecret(plain) {
  const s = String(plain || '').trim();
  if (!s) return { enc: '', plain: '' };
  try {
    if (safeStorage && typeof safeStorage.isEncryptionAvailable === 'function' && safeStorage.isEncryptionAvailable()) {
      return { enc: safeStorage.encryptString(s).toString('base64'), plain: '' };
    }
  } catch {}
  return { enc: '', plain: s };
}

function decryptVaultSecret(entry) {
  if (!entry || typeof entry !== 'object') return '';
  if (entry.appPasswordEnc) {
    try {
      if (safeStorage && typeof safeStorage.isEncryptionAvailable === 'function' && safeStorage.isEncryptionAvailable()) {
        return safeStorage.decryptString(Buffer.from(String(entry.appPasswordEnc), 'base64'));
      }
    } catch {}
  }
  return String(entry.appPassword || '').trim();
}

function emptyAppleCaldav() {
  return {
    enabled: false,
    appleId: '',
    appPasswordEnc: '',
    appPassword: '',
    calendarHomeUrl: '',
    writeCalendarUrl: '',
    writeCalendarName: '',
    calendars: [],
  };
}

function loadCalendarAccountVault() {
  const blank = { feeds: [], outlookEnabled: false, appleCaldav: emptyAppleCaldav() };
  try {
    if (fs.existsSync(APPLE_ICS_FILE)) {
      const j = JSON.parse(fs.readFileSync(APPLE_ICS_FILE, 'utf8').replace(/^\uFEFF/, '')) || {};
      const ac = j.appleCaldav && typeof j.appleCaldav === 'object' ? j.appleCaldav : {};
      return {
        feeds: Array.isArray(j.feeds) ? j.feeds : [],
        outlookEnabled: j.outlookEnabled === true,
        appleCaldav: {
          ...emptyAppleCaldav(),
          enabled: ac.enabled === true,
          appleId: String(ac.appleId || '').trim(),
          appPasswordEnc: String(ac.appPasswordEnc || '').trim(),
          appPassword: String(ac.appPassword || '').trim(),
          calendarHomeUrl: String(ac.calendarHomeUrl || '').trim(),
          writeCalendarUrl: String(ac.writeCalendarUrl || '').trim(),
          writeCalendarName: String(ac.writeCalendarName || '').trim(),
          calendars: Array.isArray(ac.calendars) ? ac.calendars : [],
        },
      };
    }
  } catch (e) {}
  return blank;
}

function saveCalendarAccountVault(next) {
  try {
    fs.mkdirSync(USER_ACCOUNTS_DIR, { recursive: true, mode: 0o700 });
    const ac = next.appleCaldav && typeof next.appleCaldav === 'object' ? next.appleCaldav : emptyAppleCaldav();
    const payload = {
      version: 2,
      updatedAt: Date.now(),
      feeds: Array.isArray(next.feeds) ? next.feeds : [],
      outlookEnabled: next.outlookEnabled === true,
      appleCaldav: {
        enabled: ac.enabled === true,
        appleId: String(ac.appleId || '').trim(),
        appPasswordEnc: String(ac.appPasswordEnc || '').trim(),
        appPassword: ac.appPasswordEnc ? '' : String(ac.appPassword || '').trim(),
        calendarHomeUrl: String(ac.calendarHomeUrl || '').trim(),
        writeCalendarUrl: String(ac.writeCalendarUrl || '').trim(),
        writeCalendarName: String(ac.writeCalendarName || '').trim(),
        calendars: Array.isArray(ac.calendars) ? ac.calendars : [],
      },
    };
    fs.writeFileSync(APPLE_ICS_FILE, JSON.stringify(payload, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
    return true;
  } catch (e) {
    return false;
  }
}

function applyAppleCaldavConfig() {
  const ac = calendarAccountVault.appleCaldav || emptyAppleCaldav();
  const pw = decryptVaultSecret(ac);
  if (calendar.appleCaldav && typeof calendar.appleCaldav.configure === 'function') {
    calendar.appleCaldav.configure({
      enabled: ac.enabled === true,
      appleId: ac.appleId,
      appPassword: pw,
      calendarHomeUrl: ac.calendarHomeUrl,
      writeCalendarUrl: ac.writeCalendarUrl,
      writeCalendarName: ac.writeCalendarName,
      calendars: ac.calendars,
    });
  }
}

function publicAppleCaldavState() {
  const ac = calendarAccountVault.appleCaldav || emptyAppleCaldav();
  const hasPassword = Boolean(ac.appPasswordEnc || ac.appPassword);
  return {
    enabled: ac.enabled === true,
    appleId: ac.appleId,
    hasPassword,
    encrypted: Boolean(ac.appPasswordEnc),
    writeCalendarUrl: ac.writeCalendarUrl,
    writeCalendarName: ac.writeCalendarName,
    calendars: Array.isArray(ac.calendars) ? ac.calendars : [],
    canWrite: Boolean(calendar.appleCaldav && calendar.appleCaldav.canWrite()),
  };
}

async function syncReminderToAppleCalendar({ id = '', label, at, notes = '由大肥鱼同步写入' }) {
  try {
    if (!calendar.appleCaldav || !calendar.appleCaldav.canWrite()) return null;
    const startDate = new Date(Number(at));
    if (!Number.isFinite(startDate.getTime())) return null;
    const endDate = new Date(startDate.getTime() + 30 * 60000);
    const res = await calendar.appleCaldav.createEvent({
      subject: String(label || '大肥鱼的提醒'),
      start: startDate,
      end: endDate,
      notes,
      alarmMinutes: 0,
    });
    if (res && res.ok) {
      log('apple caldav synced reminder -> ' + (res.calendarName || 'iCloud') + ' ' + label);
      if (id && typeof reminderCenter !== 'undefined' && reminderCenter) {
        reminderCenter.setIcloudEventUrl(id, res.eventUrl);
      }
      return res;
    }
  } catch (error) {
    log('apple caldav sync failed: ' + ((error && error.message) || 'unknown'));
  }
  return null;
}

let petPrefs = loadPrefs();
let calendarAccountVault = loadCalendarAccountVault();
// 一次性平滑迁移：若旧版 pet-prefs.json 里残留订阅链接，迁入独立隔离区并清空旧字段
if (!fs.existsSync(APPLE_ICS_FILE) && Array.isArray(petPrefs.calendarFeeds) && petPrefs.calendarFeeds.length > 0) {
  calendarAccountVault = {
    feeds: petPrefs.calendarFeeds,
    outlookEnabled: petPrefs.calendarOutlook === true,
  };
  saveCalendarAccountVault(calendarAccountVault);
  petPrefs.calendarFeeds = [];
  savePrefs();
}
// 日程数据源配置：仅从用户独立隔离区读取 ICS 订阅列表 + Outlook 开关
calendar.configure({
  feeds: calendarAccountVault.feeds,
  outlookEnabled: calendarAccountVault.outlookEnabled === true,
});
const voiceTts = createVoiceTts({
  configFile: VOICE_CONFIG_FILE,
  log: (line) => log('voice ' + line),
});

function voiceStatus() {
  const status = voiceTts.status(petPrefs.voiceEnabled !== false);
  return {
    enabled: status.enabled,
    available: status.available,
    cloud: true,
    provider: status.provider,
    providerLabel: status.providerLabel,
    voice: status.voice,
  };
}

function loadAgentTransport() {
  let config = {};
  try {
    config = readJsonFile(AGENT_CONFIG_FILE) || {};
  } catch (e) {}
  try {
    return new AgentTransport({
      endpoint: config.endpoint,
      token: config.token,
      glm: config.glm,
      log: (line) => log('agent ' + line),
    });
  } catch (error) {
    log('agent bridge config rejected: ' + (error && error.message));
    return new AgentTransport();
  }
}

const agentTransport = loadAgentTransport();
const PROACTIVE_PRESENCE_INTERVAL_MS = 15_000;
const PROACTIVE_PRESENCE_START_DELAY_MS = 12_000;

let proactiveEnabled = false;
let proactiveBridgeAvailable = false;
let proactiveChatBound = false;
let proactivePresenceTimer = null;
let proactivePresenceStartTimer = null;
let proactivePresenceInFlight = false;

function savePrefs() {
  try { fs.writeFileSync(PREFS_FILE, JSON.stringify(petPrefs)); } catch (e) {}
}

let win = null;
let emotionWin = null;
let drag = null;   // {dx, dy}
let chatLayout = null;   // {baseBounds, side, ...}
// 主窗口固定覆盖当前显示器工作区，桌宠的虚拟窗口位置单独保存。
// 聊天框拖动只改 DOM 坐标，不再动态放大/缩小系统窗口。
let stageBounds = null;
let emotionDrag = null;
let emotionManualForSession = false;
let emotionWindowSize = {
  width: EMOTION_WINDOW_W,
  height: EMOTION_WINDOW_H,
};

const updater = createUpdater({
  app,
  installDir: ROOT,
  log,
    notify: (event) => {
    if (win && !win.isDestroyed()) {
      try {
        win.webContents.send('pet:update-event', event);
      } catch (error) {
        log('update event send failed ' + ((error && error.message) || 'unknown'));
      }
    }
    try {
      if (event && event.available === 'yes' && event.phase !== 'downloading' && event.phase !== 'installing' && typeof promptUpdateInChat === 'function') {
        promptUpdateInChat(event);
      }
    } catch {}
  },
  relaunch: () => app.quit(),
});

function appInfoSnapshot() {
  const dsh = publicDshStatus();
  let discovery = { ok: false, error: 'no-bridge' };
  try {
    discovery = readBridgeDiscovery();
  } catch (error) {
    discovery = { ok: false, error: (error && error.message) || 'bridge-discovery-failed' };
  }
  return {
    version: app.getVersion(),
    installPath: ROOT,
    installed: path.basename(path.dirname(process.execPath)) === 'runtime',
    // 本地版（FishPet-GLM）不展示 DSH 工作看板：它没有桥数据源。
    localEdition: /FishPet-GLM$/i.test(ROOT),
    dshInstalled: dsh.installed,
    dshProfileFound: dsh.profileFound,
    dshPluginInstalled: dsh.pluginInstalled,
    dshNeedsSetup: dsh.needsSetup,
    bridgeDiscovered: discovery.ok === true,
    source: discovery.ok ? discovery.source : 'discovery',
  };
}

function fishPetRendererPids() {
  const ids = new Set([process.pid]);
  for (const target of [win, emotionWin]) {
    if (!target || target.isDestroyed()) continue;
    try {
      const rendererPid = Number(target.webContents.getOSProcessId());
      if (Number.isInteger(rendererPid) && rendererPid > 0) ids.add(rendererPid);
    } catch {
      /* 窗口正在销毁时没有 renderer pid */
    }
  }
  return ids;
}

const activityMonitor = createActivityMonitor({
  enabled: petPrefs.activityAwareness !== false,
  isSelfProcess: (pid) => fishPetRendererPids().has(Number(pid)),
  log: (code) => log('activity ' + code),
  onChange: (snapshot) => {
    if (!win || win.isDestroyed()) return;
    try {
      win.webContents.send('pet:activity', snapshot);
    } catch (error) {
      log('activity event failed ' + ((error && error.message) || 'unknown'));
    }
  },
});

let dshSetupTimer = null;
let dshSetupStartTimer = null;
let dshSetupInFlight = false;

async function prepareDshInBackground() {
  if (dshSetupInFlight) return;
  const current = publicDshStatus();
  if (!current.installed || !current.profileFound || !current.needsSetup) return;
  dshSetupInFlight = true;
  try {
    const result = await ensureDshSetup({ appRoot: ROOT });
    log(
      'dsh auto setup action=' + (result?.action || 'unknown') +
      ' ok=' + (result?.ok === true ? 'yes' : 'no') +
      ' error=' + String(result?.error || ''),
    );
    if (result?.action === 'installed' && win && !win.isDestroyed()) {
      win.webContents.send('pet:dsh-setup-event', result);
    }
  } catch (error) {
    log('dsh auto setup failed ' + (error?.message || error));
  } finally {
    dshSetupInFlight = false;
  }
}

function startDshAutoSetup() {
  if (dshSetupTimer || dshSetupStartTimer) return;
  dshSetupStartTimer = setTimeout(() => {
    dshSetupStartTimer = null;
    prepareDshInBackground();
  }, 4_000);
  dshSetupTimer = setInterval(prepareDshInBackground, 5 * 60 * 1000);
  dshSetupStartTimer.unref?.();
  dshSetupTimer.unref?.();
}

function stopDshAutoSetup() {
  if (dshSetupStartTimer) clearTimeout(dshSetupStartTimer);
  if (dshSetupTimer) clearInterval(dshSetupTimer);
  dshSetupStartTimer = null;
  dshSetupTimer = null;
}

// ---------------------------------------------------------------------------
// Agent 通道：SSE 推送 → 主进程状态机 → 渲染层
// ---------------------------------------------------------------------------
const AGENT_CHANNELS = Object.freeze(['chat', 'work']);
const agentStates = {
  chat: createAgentState(),
  work: createAgentState(),
};
const agentStreams = { chat: null, work: null };
const agentNotifyKeys = {
  chat: new Set(),
  work: new Set(),
};

function normalizeAgentChannel(value) {
  const channel = String(value || '').trim().toLowerCase();
  return AGENT_CHANNELS.includes(channel) ? channel : 'work';
}

function sendAgentEvent(payload) {
  if (!win || win.isDestroyed()) return false;
  try {
    win.webContents.send('pet:agent-event', payload);
    return true;
  } catch (error) {
    log('agent event send failed ' + ((error && error.message) || 'unknown'));
    return false;
  }
}

function emitAgentNotify(notify, channel = 'work') {
  if (!notify || !notify.key) return;
  const name = normalizeAgentChannel(channel);
  const keys = agentNotifyKeys[name];
  if (keys.has(notify.key)) return;
  keys.add(notify.key);
  sendAgentEvent({
    kind: 'notify',
    channel: name,
    notifyKind: notify.notifyKind || '',
    key: notify.key,
    turn: Number(notify.turn) || 0,
    detail: notify.detail || '',
    id: notify.id == null ? '' : String(notify.id),
  });
}

const recentScreenRequests = new Map();
let pendingScreenLook = null;

function clampNumber(value, minimum, maximum, fallback) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.max(minimum, Math.min(maximum, number));
}

function screenRequestError(error) {
  const code = String((error && error.code) || (error && error.message) || 'screen-capture-failed');
  return code.replace(/[^a-z0-9-]/gi, '-').slice(0, 80) || 'screen-capture-failed';
}

function notifyScreenLook(request) {
  if (!win || win.isDestroyed()) return;
  const payload = {
    requestId: String(request && request.requestId || ''),
    at: Date.now(),
    reason: 'screen-request',
  };
  pendingScreenLook = payload;
  try {
    win.webContents.send('pet:screen-look', payload);
  } catch (error) {
    log('screen look event failed ' + ((error && error.message) || 'unknown'));
  }
}

function localScreenActivityBlockReason(activity) {
  if (!activity || typeof activity !== 'object') return 'activity-unavailable';
  const state = String(activity.state || '').toLowerCase();
  if (state === 'locked') return 'screen-locked';
  if (state === 'idle' && Number(activity.idleSec) >= 300) return 'user-away';
  if (state !== 'active') return 'activity-unavailable';
  const appId = String(activity.app?.id || '').toLowerCase();
  if (appId === 'private' || String(activity.app?.category || '').toLowerCase() === 'private') {
    return 'private-app';
  }
  return '';
}

// Foreground window's monitor rect via Win32 (used to pick which screen to
// capture). Falls back to null on any failure.
function getForegroundMonitorRect() {
  const ps = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
  const script = path.join(__dirname, 'foreground-display.ps1');
  return new Promise((resolve) => {
    execFile(
      ps,
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script],
      { timeout: 5000, windowsHide: true },
      (error, stdout) => {
        if (error) {
          resolve(null);
          return;
        }
        const parts = String(stdout || '').trim().split(',').map((v) => Number(v));
        if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) {
          resolve(null);
          return;
        }
        resolve({ left: parts[0], top: parts[1], right: parts[2], bottom: parts[3] });
      },
    );
  });
}

async function captureDisplayForAgent(request) {
  if (process.platform !== 'win32') {
    throw Object.assign(new Error('screen-capture-unsupported'), {
      code: 'screen-capture-unsupported',
    });
  }
  const blocked = localScreenActivityBlockReason(activityMonitor.agentActivity());
  if (blocked) {
    throw Object.assign(new Error(blocked), { code: blocked });
  }
  const cursor = screen.getCursorScreenPoint();
  let display = screen.getDisplayNearestPoint(cursor);
  try {
    const fg = await getForegroundMonitorRect();
    if (fg) {
      const matched = screen.getDisplayMatching({
        x: fg.left,
        y: fg.top,
        width: fg.right - fg.left,
        height: fg.bottom - fg.top,
      });
      if (matched) display = matched;
    }
  } catch (error) {
    // keep the cursor display
  }
  const maxWidth = clampNumber(request.maxWidth, 640, 1600, 1600);
  const maxHeight = clampNumber(request.maxHeight, 400, 1200, 1000);
  const quality = Math.round(clampNumber(request.quality, 50, 90, 82));
  const maxBytes = clampNumber(request.maxBytes, 256 * 1024, 2 * 1024 * 1024, 2 * 1024 * 1024);
  const displayWidth = Math.max(1, Number(display.size?.width) || Number(display.bounds?.width) || 1);
  const displayHeight = Math.max(1, Number(display.size?.height) || Number(display.bounds?.height) || 1);
  const scale = Math.min(1, maxWidth / displayWidth, maxHeight / displayHeight);
  const thumbWidth = Math.max(1, Math.round(displayWidth * scale));
  const thumbHeight = Math.max(1, Math.round(displayHeight * scale));

  const sources = await desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: { width: thumbWidth, height: thumbHeight },
    fetchWindowIcons: false,
  });
  const displayIndex = screen.getAllDisplays().findIndex(
    (item) => String(item.id) === String(display.id),
  );
  const source = sources.find(
    (item) => String(item.display_id || '') === String(display.id),
  ) || (displayIndex >= 0 ? sources[displayIndex] : null)
    || (sources.length === 1 ? sources[0] : null);
  if (!source || !source.thumbnail || source.thumbnail.isEmpty()) {
    throw Object.assign(new Error('screen-display-unavailable'), {
      code: 'screen-display-unavailable',
    });
  }

  let image = source.thumbnail;
  const requestedSize = image.getSize();
  if (requestedSize.width !== thumbWidth || requestedSize.height !== thumbHeight) {
    image = image.resize({
      width: thumbWidth,
      height: thumbHeight,
      quality: 'good',
    });
  }
  let size = image.getSize();
  let jpeg = image.toJPEG(quality);
  if (jpeg.length > maxBytes && size.width > 640) {
    const shrink = Math.min(1, 1280 / size.width);
    const width = Math.max(1, Math.round(size.width * shrink));
    const height = Math.max(1, Math.round(size.height * shrink));
    image = image.resize({ width, height, quality: 'good' });
    size = image.getSize();
    jpeg = image.toJPEG(Math.min(quality, 74));
  }
  if (jpeg.length === 0 || jpeg.length > maxBytes) {
    throw Object.assign(new Error('screen-image-too-large'), {
      code: 'screen-image-too-large',
    });
  }
  return {
    requestId: request.requestId,
    mediaType: 'image/jpeg',
    width: size.width,
    height: size.height,
    data: jpeg.toString('base64'),
  };
}

async function respondToScreenRequest(request) {
  const requestId = String(request && request.requestId || '').trim();
  if (!requestId) return;
  let frame;
  // The display thumbnail is still captured by desktopCapturer below. This
  // event only lets the Live2D renderer settle its gaze before the frame is
  // taken, so a requested screenshot sees her deliberately looking forward.
  notifyScreenLook(request);
  await new Promise((resolve) => setTimeout(resolve, 420));
  try {
    frame = await captureDisplayForAgent(request);
  } catch (error) {
    const code = screenRequestError(error);
    const reported = await agentTransport.screenFrame({ requestId, error: code });
    log('screen request failed ' + code + ' report=' + (reported?.ok === true ? 'yes' : 'no'));
    return;
  }
  const sent = await agentTransport.screenFrame(frame);
  if (!sent || sent.ok === false) {
    log('screen frame upload failed ' + ((sent && sent.error) || 'bridge-unavailable'));
  }
}

// 轨迹比较：长度或任一段的 kind/text 变了，渲染层就该收到新的一帧。
// 4 段满了之后新段会挤掉最旧的一段，长度不变但内容变了，所以不能只比 length。
function stagesChanged(before, after) {
  const a = Array.isArray(before) ? before : [];
  const b = Array.isArray(after) ? after : [];
  if (a.length !== b.length) return true;
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i] || {};
    const y = b[i] || {};
    if (x.kind !== y.kind || x.text !== y.text) return true;
  }
  return false;
}

function handleAgentMessage(message) {
  if (!message || typeof message !== 'object') return;
  const channel = normalizeAgentChannel(message.channel);
  const tagged = { ...message, channel };
  if (channel === 'chat') {
    if (tagged.kind === 'connection') {
      proactiveBridgeAvailable = tagged.connected === true;
    } else if (tagged.kind === 'snapshot') {
      proactiveBridgeAvailable = true;
      if (tagged.binding && tagged.binding.sessionId) proactiveChatBound = true;
    }
  }

  // 插件自己发的 notify：直接转给渲染层，key 去重，避免和本地状态机各播一次。
  if (tagged.kind === 'notify') {
    emitAgentNotify(tagged, channel);
    return;
  }
  if (tagged.kind === 'screen-request') {
    if (channel !== 'chat' || !tagged.requestId) return;
    const now = Date.now();
    for (const [id, expiresAt] of recentScreenRequests) {
      if (expiresAt <= now) recentScreenRequests.delete(id);
    }
    if (recentScreenRequests.has(tagged.requestId)) return;
    recentScreenRequests.set(
      tagged.requestId,
      now + clampNumber(tagged.timeoutMs, 5_000, 30_000, 15_000) + 5_000,
    );
    respondToScreenRequest(tagged).catch((error) => {
      log('screen request handler failed ' + ((error && error.message) || 'unknown'));
    });
    return;
  }

  const previous = agentStates[channel];
  let reduced;
  try {
    reduced = reduceAgentState(previous, tagged);
  } catch (error) {
    log(channel + ' agent state reduce failed ' + ((error && error.message) || 'unknown'));
    return;
  }
  agentStates[channel] = reduced.state;
  const nextState = agentStates[channel];

  const isStateFrame = tagged.kind === 'state';
  if (!isStateFrame) sendAgentEvent(tagged);

  // 脉冲是一次性动作：只有产生 pulse effect 的那一帧带 pulse，其余帧一律 null。
  let pulse = null;
  for (const effect of reduced.effects || []) {
    if (!effect) continue;
    if (effect.kind === 'truncated') {
      log('agent turn truncated at turn ' + effect.turn);
      continue;
    }
    if (effect.kind === 'pulse') {
      pulse = effect;
      continue;
    }
    if (effect.kind === 'notify') emitAgentNotify(effect, channel);
  }

  if (
    isStateFrame ||
    pulse ||
    previous.phase !== nextState.phase ||
    previous.turn !== nextState.turn ||
    previous.tool !== nextState.tool ||
    stagesChanged(previous.stages, nextState.stages)
  ) {
    sendAgentEvent({
      kind: 'state',
      channel,
      phase: nextState.phase,
      turn: nextState.turn,
      tool: nextState.tool,
      stages: nextState.stages || [],
      pulse: pulse ? { phase: pulse.phase, key: pulse.key, pick: pulse.pick } : null,
    });
  }
}

function startAgentStream(channel = 'work') {
  const name = normalizeAgentChannel(channel);
  if (agentStreams[name]) return;
  if (!win || win.isDestroyed()) return;
  agentStreams[name] = agentTransport.stream({
    channel: name,
    onMessage: handleAgentMessage,
  });
  log(name + ' agent stream armed endpoint=' + agentTransport.describe().endpoint);
}

function stopAgentStream(channel) {
  const names = channel == null ? AGENT_CHANNELS : [normalizeAgentChannel(channel)];
  for (const name of names) {
    const stream = agentStreams[name];
    if (!stream) continue;
    agentStreams[name] = null;
    try {
      stream.close();
    } catch (error) {
      log(name + ' agent stream close failed ' + ((error && error.message) || 'unknown'));
    }
    log(name + ' agent stream stopped');
  }
}

function restartAgentStream(channel, resumePhase) {
  const name = normalizeAgentChannel(channel);
  stopAgentStream(name);
  agentStates[name] = Object.assign(createAgentState(), {
    phase: resumePhase || 'idle',
    turn: null,
    tool: null,
  });
  agentNotifyKeys[name].clear();
  // 重开流等于换了一段记录：轨迹从空开始，别把上一段的轨迹带过来。
  sendAgentEvent({
    kind: 'state',
    channel: name,
    phase: agentStates[name].phase,
    turn: agentStates[name].turn,
    tool: agentStates[name].tool,
    stages: agentStates[name].stages || [],
    pulse: null,
  });
  startAgentStream(name);
}

function shutdownAgent() {
  stopProactivePresenceHeartbeat();
  stopAgentStream();
  recentScreenRequests.clear();
  for (const channel of AGENT_CHANNELS) {
    agentStates[channel] = createAgentState();
    agentNotifyKeys[channel].clear();
  }
}

async function primeAgent() {
  try {
    const status = await agentTransport.status();
    applyProactiveTracking(status);
    log('agent status ok=' + status.ok + ' connected=' + status.connected +
      ' chat=' + (status.bindings?.chat?.sessionId ? 'yes' : 'no') +
      ' work=' + (status.bindings?.work?.sessionId ? 'yes' : 'no'));
  } catch (error) {
    proactiveBridgeAvailable = false;
    proactiveChatBound = false;
    log('agent status failed ' + ((error && error.message) || 'unknown'));
  }
}

async function guardAgent(fn, fallback) {
  try {
    const value = await fn();
    if (value && typeof value === 'object') return value;
    return { ...fallback };
  } catch (error) {
    return { ...fallback, error: (error && error.message) || 'agent-ipc-failed' };
  }
}

function applyProactiveTracking(status) {
  if (!status || typeof status !== 'object') {
    proactiveBridgeAvailable = false;
    proactiveChatBound = false;
    return;
  }
  proactiveBridgeAvailable = status.ok !== false
    && status.connected === true
    && status.dsh !== false;
  proactiveChatBound = Boolean(status.bindings?.chat?.sessionId);
  if (status.proactive && typeof status.proactive === 'object') {
    proactiveEnabled = status.proactive.enabled === true;
  }
}

async function sendProactivePresence() {
  if (
    proactivePresenceInFlight
    || !proactiveEnabled
    || !proactiveBridgeAvailable
    || !proactiveChatBound
  ) {
    return { ok: false, skipped: true };
  }
  proactivePresenceInFlight = true;
  try {
    const activity = activityMonitor.agentActivity();
    const result = await agentTransport.proactivePresence(activity);
    if (!result || result.ok === false) {
      log('proactive presence skipped ' + ((result && result.error) || 'bridge-unavailable'));
    }
    return result;
  } catch (error) {
    log('proactive presence failed ' + ((error && error.message) || 'unknown'));
    return { ok: false, accepted: false, error: 'presence-failed' };
  } finally {
    proactivePresenceInFlight = false;
  }
}

function startProactivePresenceHeartbeat() {
  if (proactivePresenceTimer || proactivePresenceStartTimer) return;
  proactivePresenceStartTimer = setTimeout(() => {
    proactivePresenceStartTimer = null;
    sendProactivePresence();
  }, PROACTIVE_PRESENCE_START_DELAY_MS);
  proactivePresenceTimer = setInterval(
    () => sendProactivePresence(),
    PROACTIVE_PRESENCE_INTERVAL_MS,
  );
}

function stopProactivePresenceHeartbeat() {
  if (proactivePresenceStartTimer) clearTimeout(proactivePresenceStartTimer);
  if (proactivePresenceTimer) clearInterval(proactivePresenceTimer);
  proactivePresenceStartTimer = null;
  proactivePresenceTimer = null;
  proactivePresenceInFlight = false;
}

function startupItemIdentity() {
  return {
    path: process.execPath,
    args: app.isPackaged ? [] : [app.getAppPath()],
  };
}

function getAutoStartEnabled() {
  try {
    const identity = startupItemIdentity();
    return !!app.getLoginItemSettings(identity).openAtLogin;
  } catch (e) {
    log('auto-start query failed ' + (e && e.message));
    return false;
  }
}

function applyWindowLayer(layer) {
  const next = normalizeWindowLayer(layer);
  if (!win || win.isDestroyed()) return next;
  if (next === 'bottom') {
    win.setAlwaysOnTop(false);
    win.setFocusable(false);
    win.blur();
  } else {
    win.setFocusable(true);
    win.setAlwaysOnTop(true, 'screen-saver');
  }
  if (emotionWin && !emotionWin.isDestroyed()) {
    emotionWin.setFocusable(true);
    if (next === 'bottom') emotionWin.setAlwaysOnTop(false);
    else emotionWin.setAlwaysOnTop(true, 'screen-saver');
  }
  if (!petHidden) enforceSkipTaskbar(win);
  log('window-layer ' + next);
  return next;
}

function loadPos() {
  let saved = null;
  try {
    const j = readJsonFile(POS_FILE);
    if (typeof j.modelX === 'number' && typeof j.modelY === 'number') {
      petModelPos = { x: Math.round(j.modelX), y: Math.round(j.modelY) };
    }
    if (typeof j.x === 'number' && typeof j.y === 'number') {
      const w = Number(j.w) || DEFAULT_W;
      const h = Number(j.h) || DEFAULT_H;
      // 聊天卡必须始终有可用的透明画布。旧版只保存角色小窗，后来的动态伸缩
      // 版本也可能把大画布裁成了小窗；两种情况都围绕角色中心恢复固定画布。
      // 开关聊天不再调用 setBounds，避免系统窗口先移动、模型下一帧才重排的闪动。
      const targetW = j.wide === true
        ? Math.max(w, DEFAULT_W + CHAT_RESERVE * 2)
        : Math.max(w, DEFAULT_W) + CHAT_RESERVE * 2;
      saved = {
        x: Math.round(j.x + w / 2 - targetW / 2),
        y: j.y,
        w: targetW,
        h,
      };
    }
  } catch (e) {}

  if (!saved) {
    const wa = screen.getPrimaryDisplay().workArea;
    saved = {
      x: wa.x + wa.width - DEFAULT_W - 24 - CHAT_RESERVE,
      y: wa.y + wa.height - DEFAULT_H - 12,
      w: DEFAULT_W + CHAT_RESERVE * 2,
      h: DEFAULT_H,
    };
  }

  // 显示器缩放、分辨率或显示器数量变化后，旧坐标可能让角色跑到屏幕外，
  // 只剩一条透明窗口边缘。窗口横向本来就会比屏幕宽，所以只把角色锚点
  // （启动时位于窗口中心）和角色底部所在的窗口底边夹回最近的显示器。
  const requested = {
    x: Math.round(saved.x),
    y: Math.round(saved.y),
    width: Math.max(1, Math.round(saved.w)),
    height: Math.max(1, Math.round(saved.h)),
  };
  const wa = screen.getDisplayMatching(requested).workArea;
  const h = Math.min(requested.height, Math.max(1, wa.height - WINDOW_EDGE_GAP * 2));
  const minY = wa.y + WINDOW_EDGE_GAP;
  const maxY = wa.y + wa.height - WINDOW_EDGE_GAP - h;
  const horizontalGap = Math.min(
    Math.ceil(MODEL_SCREEN_EDGE_GAP * petPrefs.modelSize / DEFAULT_MODEL_SIZE),
    Math.floor(wa.width / 3)
  );
  const modelCenterX = requested.x + requested.width / 2;
  const fittedCenterX = Math.min(
    Math.max(modelCenterX, wa.x + horizontalGap),
    wa.x + wa.width - horizontalGap
  );
  const pos = {
    x: Math.round(fittedCenterX - requested.width / 2),
    y: Math.min(Math.max(requested.y, minY), Math.max(minY, maxY)),
    w: requested.width,
    h,
    wide: true,
  };
  if (pos.x !== requested.x || pos.y !== requested.y || pos.w !== requested.width || pos.h !== requested.height) {
    log('position recovered saved=' + JSON.stringify(requested) + ' actual=' +
      JSON.stringify({ x: pos.x, y: pos.y, w: pos.w, h: pos.h }) +
      ' workArea=' + JSON.stringify(wa));
  }
  return pos;
}

function savePos() {
  if (!win || !stageBounds) return;
  try {
    const b = stageBounds;
    const out = { x: b.x, y: b.y, w: b.width, h: b.height, wide: true };
    if (petModelPos) {
      out.modelX = petModelPos.x;
      out.modelY = petModelPos.y;
    }
    fs.writeFileSync(POS_FILE, JSON.stringify(out));
  } catch (e) {}
}

// PET_WINDOW_COMPACT：把窗口水平位置钳制在工作区内，并尽量让模型居中
function clampWindowX(stageBounds, workArea, width) {
  const w = Math.min(width, workArea.width);
  const centerX = stageBounds && Number.isFinite(stageBounds.x)
    ? stageBounds.x + (stageBounds.width || 0) / 2
    : workArea.x + workArea.width / 2;
  const desired = Math.round(centerX - w / 2);
  return Math.max(workArea.x, Math.min(workArea.x + workArea.width - w, desired));
}
function createWindow() {
  const pos = loadPos();
  stageBounds = {
    x: pos.x,
    y: pos.y,
    width: pos.w || DEFAULT_W,
    height: pos.h || DEFAULT_H,
  };
  // PET_MODEL_STAGE：窗口必须落在「模型锚点」所在的那块屏上。
  // 旧逻辑按存档窗口矩形选屏，可跨屏拖拽只移动窗口、不更新那个矩形，
  // 重启后窗口回到旧屏、模型锚点却仍是另一块屏的坐标，模型被窗口裁掉——看起来就是鱼消失了。
  const anchorPoint = petModelPos
    ? { x: Math.round(petModelPos.x), y: Math.round(petModelPos.y) }
    : {
        x: Math.round(stageBounds.x + stageBounds.width / 2),
        y: Math.round(stageBounds.y + stageBounds.height / 2),
      };
  const anchorDisplay = screen.getDisplayNearestPoint(anchorPoint);
  // PET_BOUNDS：用 bounds（含任务栏区）而不是 workArea，避免窗口高被扣 48px 导致脚被裁
  const workArea = anchorDisplay.workArea;
  const topmost = petPrefs.windowLayer !== 'bottom';
  win = new BrowserWindow({
    // PET_WINDOW_COMPACT：只覆盖模型附近区域，避免全屏透明窗口压制视频 overlay
    // PET_WINDOW_RATIO：宽高都用同一系数，保持与屏幕同心
    width: Math.min(Math.round(workArea.width * 0.99), workArea.width),
    height: anchorDisplay.bounds.height, // 用物理屏幕高，脚可画到底
    // 窗口固定居中（模型在窗口内自由移动）
    x: workArea.x + Math.round((workArea.width - Math.min(Math.round(workArea.width * 0.99), workArea.width)) / 2),
    y: workArea.y,
    transparent: true,
    frame: false,
    resizable: false,
    hasShadow: false,
    skipTaskbar: true, // 从任务栏和 Alt+Tab 隐藏
    icon: path.join(__dirname, '..', 'FishPet.ico'),
    focusable: false,
    alwaysOnTop: topmost,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });
  applyWindowLayer(petPrefs.windowLayer);
  win.setMenu(null);
  const pageQuery = String(process.env.PET_QUERY || '').replace(/^[?&]+/, '');
  const pageUrl = `http://127.0.0.1:${PORT}/app/index.html` +
    (pageQuery ? '?' + pageQuery : '');
  win.loadURL(pageUrl);
  log('loadURL ' + pageUrl);

  // 页面加载失败时别留一个「透明但什么都没有」的窗——那看起来就像什么都没发生
  win.webContents.on('did-fail-load', (_e, code, desc, url) => {
    log('fail-load ' + code + ' ' + desc + ' ' + url);
    const msg = '\u80d6\u9c7c\u7a97\u53e3\u52a0\u8f7d\u5931\u8d25\uff1a' + code + ' ' + desc;
    win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(
      '<body style="margin:0;background:#fff;font:14px/1.6 sans-serif;color:#333;padding:18px">' + msg + '</body>'));
  });
  win.webContents.on('render-process-gone', (_e, d) => log('render-gone ' + JSON.stringify(d)));
  win.webContents.on('console-message', (_e, level, message, line, sourceId) => {
    log('PAGE[' + level + '] ' + message + ' @' + (sourceId || '') + ':' + line);
  });
  win.webContents.on('preload-error', (_e, p, err) => log('PRELOAD_ERR ' + p + ' ' + (err && err.message)));
  win.webContents.on('did-finish-load', () => {
    log('did-finish-load bounds=' + JSON.stringify(win.getBounds()) + ' visible=' + win.isVisible());
    try {
      win.webContents.send('pet:update-event', updater.state());
    } catch (error) {
      log('update state send failed ' + ((error && error.message) || 'unknown'));
    }
  });

  // 默认整窗穿透，页面在鼠标移到她身上时打开
  win.setIgnoreMouseEvents(true, { forward: true });


  // 调试用：PET_SHOT=路径 时，加载完等待后截一张窗内画面就退出；
  // PET_SHOT_DELAY 可覆盖默认 6000ms，方便观察低频待机行为。
  if (process.env.PET_SHOT) {
    win.webContents.once('did-finish-load', () => {
      log('did-finish-load');
      const shotDelay = Math.max(1000, Math.min(30000,
        Number(process.env.PET_SHOT_DELAY) || 6000));
      setTimeout(async () => {
        try {
          const img = await win.webContents.capturePage();
          fs.writeFileSync(process.env.PET_SHOT, img.toPNG());
          console.log('SHOT_OK ' + process.env.PET_SHOT);
        } catch (e) {
          console.error('SHOT_ERR ' + e.message);
        }
        app.quit();
      }, shotDelay);
    });
  }

  startCursorFeed();
  savePos();
  win.on('focus', touchPetFocus);
  win.on('blur', touchPetFocus);
  win.on('show', () => enforceSkipTaskbar(win));
  win.on('closed', () => {
    pendingScreenLook = null;
    if (emotionWin && !emotionWin.isDestroyed()) emotionWin.destroy();
    emotionWin = null;
    win = null;
    stopAgentStream();
  });
}

function emotionWindowBounds(anchor) {
  const base = stageBounds || {
    x: 0,
    y: 0,
    width: DEFAULT_W,
    height: DEFAULT_H,
  };
  const left = Number(anchor && anchor.left);
  const top = Number(anchor && anchor.top);
  const height = Number(anchor && anchor.height);
  const chatWidth = Number(anchor && anchor.panelWidth);
  const point = {
    x: Math.round(Number.isFinite(left) ? left : base.x),
    y: Math.round(Number.isFinite(top) ? top : base.y),
  };
  const wa = screen.getDisplayNearestPoint(point).workArea;
  const width = Math.min(EMOTION_WINDOW_W, Math.max(1, wa.width - 16));
  const fittedHeight = Math.min(
    Number.isFinite(height) && height > 0 ? Math.round(height) : EMOTION_WINDOW_H,
    Math.max(1, wa.height - 16)
  );
  const placeOnLeft = point.x - (wa.x + 8) >= width + 8;
  const desiredX = placeOnLeft
    ? point.x - width
    : point.x + (Number.isFinite(chatWidth) ? Math.max(0, chatWidth) : 0) + 8;
  const desiredY = Number.isFinite(top) ? Math.round(top) : base.y;
  const x = Math.max(
    wa.x + 8,
    Math.min(wa.x + wa.width - width - 8, desiredX)
  );
  const y = Math.max(
    wa.y + 8,
    Math.min(
      wa.y + wa.height - fittedHeight - 8,
      desiredY
    )
  );
  return { x: Math.round(x), y: Math.round(y), width, height: fittedHeight };
}

function setEmotionWindowBounds(bounds) {
  if (!emotionWin || emotionWin.isDestroyed()) return;
  emotionWin.setBounds(bounds);
}

function sendEmotionWindowState(open) {
  if (!win || win.isDestroyed()) return;
  win.webContents.send('pet:emotion-window-state', !!open);
}

function hideEmotionWindow() {
  emotionDrag = null;
  emotionManualForSession = false;
  if (emotionWin && !emotionWin.isDestroyed()) { try { emotionWin.destroy(); } catch {} emotionWin = null; }
  sendEmotionWindowState(false);
}

function showEmotionWindow(anchor) {
  if (!win || win.isDestroyed()) return null;
  emotionDrag = null;
  emotionManualForSession = false;
  const bounds = emotionWindowBounds(anchor);
  emotionWindowSize = { width: bounds.width, height: bounds.height };
  if (!emotionWin || emotionWin.isDestroyed()) {
    emotionWin = new BrowserWindow({
      ...bounds,
      show: false,
      transparent: true,
      frame: false,
      resizable: false,
      hasShadow: false,
      skipTaskbar: true, // 从任务栏和 Alt+Tab 隐藏
    icon: path.join(__dirname, '..', 'FishPet.ico'),
      alwaysOnTop: petPrefs.windowLayer !== 'bottom',
      backgroundColor: '#00000000',
      webPreferences: {
        preload: path.join(__dirname, 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false,
      },
    });
    emotionWin.setMenu(null);
    emotionWin.webContents.on('did-finish-load', () => {
      if (!emotionWin || emotionWin.isDestroyed()) return;
      emotionWin.webContents.send('pet:emotion-window-open');
      emotionWin.showInactive();
      sendEmotionWindowState(true);
    });
    emotionWin.webContents.on('did-fail-load', (_e, code, desc, url) => {
      log('emotion-window fail-load ' + code + ' ' + desc + ' ' + url);
      hideEmotionWindow();
    });
    emotionWin.webContents.on('console-message', (_e, level, message, line, sourceId) => {
      log('EMOTION[' + level + '] ' + message + ' @' + (sourceId || '') + ':' + line);
    });
    emotionWin.on('closed', () => {
      emotionWin = null;
      sendEmotionWindowState(false);
    });
    emotionWin.loadURL(`http://127.0.0.1:${PORT}/app/emotion-window.html`);
  } else {
    setEmotionWindowBounds(bounds);
    if (emotionWin.webContents.isLoading()) return bounds;
    emotionWin.webContents.send('pet:emotion-window-open');
    emotionWin.showInactive();
    sendEmotionWindowState(true);
  }
  applyWindowLayer(petPrefs.windowLayer);
  return bounds;
}

ipcMain.handle('pet:emotion-window-open', (_event, anchor) => showEmotionWindow(anchor));
ipcMain.on('pet:emotion-window-close', () => hideEmotionWindow());
ipcMain.on('pet:emotion-window-position', (_event, anchor) => {
  if (!emotionWin || emotionWin.isDestroyed() || !emotionWin.isVisible()) return;
  // 用户接手拖动后，本次打开期间不再让聊天框自动把它拉回去。
  if (emotionManualForSession || emotionDrag) return;
  setEmotionWindowBounds(emotionWindowBounds(anchor));
});
ipcMain.on('pet:emotion-window-drag-start', (_event, point) => {
  if (!emotionWin || emotionWin.isDestroyed() || !emotionWin.isVisible()) return;
  const screenX = Number(point && point.screenX);
  const screenY = Number(point && point.screenY);
  if (!Number.isFinite(screenX) || !Number.isFinite(screenY)) return;
  const bounds = emotionWin.getBounds();
  emotionManualForSession = true;
  emotionDrag = {
    screenX,
    screenY,
    windowX: bounds.x,
    windowY: bounds.y,
    width: emotionWindowSize.width,
    height: emotionWindowSize.height,
  };
  emotionWin.setBounds({
    x: bounds.x,
    y: bounds.y,
    width: emotionWindowSize.width,
    height: emotionWindowSize.height,
  });
});
ipcMain.on('pet:emotion-window-drag-move', (_event, point) => {
  if (
    !emotionWin ||
    emotionWin.isDestroyed() ||
    !emotionWin.isVisible() ||
    !emotionDrag
  ) return;
  const screenX = Number(point && point.screenX);
  const screenY = Number(point && point.screenY);
  if (!Number.isFinite(screenX) || !Number.isFinite(screenY)) return;
  const wa = screen.getDisplayNearestPoint({ x: Math.round(screenX), y: Math.round(screenY) }).workArea;
  const desiredX = emotionDrag.windowX + screenX - emotionDrag.screenX;
  const desiredY = emotionDrag.windowY + screenY - emotionDrag.screenY;
  const x = Math.max(
    wa.x,
    Math.min(wa.x + wa.width - emotionDrag.width, desiredX)
  );
  const y = Math.max(
    wa.y,
    Math.min(wa.y + wa.height - emotionDrag.height, desiredY)
  );
  emotionWin.setBounds({
    x: Math.round(x),
    y: Math.round(y),
    width: emotionWindowSize.width,
    height: emotionWindowSize.height,
  });
});
ipcMain.on('pet:emotion-window-drag-end', () => {
  if (emotionWin && !emotionWin.isDestroyed() && emotionDrag) {
    const [x, y] = emotionWin.getPosition();
    emotionWin.setBounds({
      x,
      y,
      width: emotionWindowSize.width,
      height: emotionWindowSize.height,
    });
  }
  emotionDrag = null;
});
ipcMain.on('pet:emotion-window-dismissed', () => hideEmotionWindow());

// 全局光标：窗口是鼠标穿透的，收不到 mousemove；主进程直接读屏幕坐标喂给画面
let cursorTimer = null;
function startCursorFeed() {
  if (cursorTimer) clearInterval(cursorTimer);
  cursorTimer = setInterval(() => {
    try {
      // 不再检查 isVisible：截图工具会让窗口短暂"不可见"，导致光标流中断、穿透卡死
      if (!win || win.isDestroyed()) return;
      const p = screen.getCursorScreenPoint();
      const b = win.getBounds();
      const lx = p.x - b.x;
      const ly = p.y - b.y;
      const nx = (lx / Math.max(1, b.width)) * 2 - 1;
      const ny = (ly / Math.max(1, b.height)) * 2 - 1;
      const inside = p.x >= b.x && p.x <= b.x + b.width && p.y >= b.y && p.y <= b.y + b.height;
      win.webContents.send('pet:cursor', {
        x: nx, y: ny, inside,
        sx: p.x, sy: p.y,
        lx, ly,
        bx: b.x, by: b.y, bw: b.width, bh: b.height,
      });
    } catch (e) { }
  }, 16);
}

// 只有面板需要键盘输入时才接受焦点；其余时间不夺焦，避免打断视频播放
ipcMain.on('pet:set-focusable', (_e, focusable) => {
  if (!win || win.isDestroyed()) return;
  try { win.setFocusable(Boolean(focusable)); win.setSkipTaskbar(true); } catch (e) {}
});
ipcMain.on('pet:ignore', (_e, ignore) => {
  if (!win) return;
  if (ignore) win.setIgnoreMouseEvents(true, { forward: true });
  else win.setIgnoreMouseEvents(false);
});

ipcMain.handle('pet:ics-icon', async () => {
  // 取出系统给 .ics 关联的真实图标（多半是 Outlook 日历图标），转成 dataURL 给界面用
  let tmpFile = '';
  try {
    const fsLocal = require('fs');
    tmpFile = path.join(app.getPath('temp'), 'fishpet-ics-icon.ics');
    fsLocal.writeFileSync(tmpFile, 'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nEND:VCALENDAR\r\n', 'utf8');
    const icon = await app.getFileIcon(tmpFile, { size: 'normal' });
    const dataUrl = icon.isEmpty() ? '' : icon.toDataURL();
    return dataUrl ? { ok: true, dataUrl } : { ok: false, error: 'empty-icon' };
  } catch (error) {
    return { ok: false, error: String((error && error.message) || error) };
  } finally {
    try { if (tmpFile) require('fs').unlinkSync(tmpFile); } catch (e) {}
  }
});

ipcMain.handle('pet:get-form', () => petPrefs.form);

// ---------- 渲染表现：帧率 / 渲染质量 / 鼠标跟随 ----------
const RENDER_FPS_OPTIONS = [15, 24, 30, 60];
const RENDER_QUALITY_OPTIONS = ['low', 'medium', 'high'];

function normalizeRenderFps(value) {
  const numeric = Number(value);
  return RENDER_FPS_OPTIONS.includes(numeric) ? numeric : 24;
}

function normalizeRenderQuality(value) {
  const text = String(value || '').toLowerCase();
  return RENDER_QUALITY_OPTIONS.includes(text) ? text : 'medium';
}

function renderSettingsSnapshot() {
  return {
    fps: normalizeRenderFps(petPrefs.targetFps),
    quality: normalizeRenderQuality(petPrefs.renderQuality),
    mouseFollow: petPrefs.mouseFollow !== false,
  };
}

ipcMain.handle('pet:get-render', () => renderSettingsSnapshot());

ipcMain.handle('pet:set-render', (_event, patch) => {
  if (patch && typeof patch === 'object') {
    if ('fps' in patch) petPrefs.targetFps = normalizeRenderFps(patch.fps);
    if ('quality' in patch) petPrefs.renderQuality = normalizeRenderQuality(patch.quality);
    if ('mouseFollow' in patch) petPrefs.mouseFollow = patch.mouseFollow !== false;
    savePrefs();
  }
  const snapshot = renderSettingsSnapshot();
  try {
    if (win && !win.isDestroyed()) {
      win.webContents.send('pet:render-changed', snapshot);
    }
  } catch (e) {}
  refreshTrayMenu();
  return snapshot;
});
// ---------- 日历订阅配置（ICS 多源） ----------
ipcMain.handle('pet:get-calendar-config', () => calendar.configSnapshot());

ipcMain.handle('pet:set-calendar-config', (_event, patch) => {
  if (patch && typeof patch === 'object') {
    if (Array.isArray(patch.feeds)) {
      calendarAccountVault.feeds = patch.feeds
        .filter((item) => item && String(item.url || '').trim())
        .map((item) => ({
          name: String(item.name || '').trim() || '日历',
          url: String(item.url || '').trim(),
          enabled: item.enabled !== false,
        }))
        .slice(0, 8);
    }
    if ('outlookEnabled' in patch) {
      calendarAccountVault.outlookEnabled = patch.outlookEnabled === true;
    }
    saveCalendarAccountVault(calendarAccountVault);
    if (Array.isArray(petPrefs.calendarFeeds) && petPrefs.calendarFeeds.length) {
      petPrefs.calendarFeeds = [];
      savePrefs();
    }
    calendar.configure({
      feeds: calendarAccountVault.feeds,
      outlookEnabled: calendarAccountVault.outlookEnabled === true,
    });
    // 订阅源变了，缓存作废，下一次刷新立刻拉新的
    try { require('./calendar-ics').clearCache(); } catch (e) {}
  }
  return calendar.configSnapshot();
});

ipcMain.handle('pet:apple-caldav-get', () => {
  applyAppleCaldavConfig();
  return publicAppleCaldavState();
});

ipcMain.handle('pet:apple-caldav-discover', async (_event, payload) => {
  const p = payload && typeof payload === 'object' ? payload : {};
  const ac = calendarAccountVault.appleCaldav || emptyAppleCaldav();
  const appleId = String(typeof p.appleId === 'string' ? p.appleId : (ac.appleId || '')).trim();
  const rawPass = String(p.appPassword || '').trim();
  const appPassword = (rawPass && !rawPass.includes('••••')) ? rawPass : decryptVaultSecret(ac);
  const res = await calendar.appleCaldav.discover(appleId, appPassword);
  if (!res || !res.ok) {
    return {
      ok: false,
      errorCode: (res && res.errorCode) || 'ERR_UNKNOWN',
      error: (res && res.error) || '连接失败',
      detail: (res && res.detail) || '',
      state: publicAppleCaldavState(),
    };
  }
  const sec = encryptVaultSecret(appPassword);
  const pickUrl = (ac.writeCalendarUrl && res.calendars.some((c) => c.url === ac.writeCalendarUrl))
    ? ac.writeCalendarUrl
    : (res.calendars[0] ? res.calendars[0].url : '');
  const pickCal = res.calendars.find((c) => c.url === pickUrl) || res.calendars[0] || null;
  calendarAccountVault.appleCaldav = {
    enabled: true,
    appleId,
    appPasswordEnc: sec.enc,
    appPassword: sec.plain,
    calendarHomeUrl: res.calendarHomeUrl,
    writeCalendarUrl: pickCal ? pickCal.url : '',
    writeCalendarName: pickCal ? pickCal.name : '',
    calendars: res.calendars,
  };
  saveCalendarAccountVault(calendarAccountVault);
  applyAppleCaldavConfig();
  try { refreshTodayCache(true); } catch {}
  return { ok: true, calendars: res.calendars, state: publicAppleCaldavState() };
});

ipcMain.handle('pet:apple-caldav-save', (_event, patch) => {
  const p = patch && typeof patch === 'object' ? patch : {};
  const ac = { ...(calendarAccountVault.appleCaldav || emptyAppleCaldav()) };
  if (typeof p.enabled === 'boolean') ac.enabled = p.enabled;
  if (typeof p.appleId === 'string') ac.appleId = p.appleId.trim();
  if (typeof p.appPassword === 'string') {
    const trimmed = p.appPassword.trim();
    if (trimmed === '__CLEAR__') {
      ac.appPasswordEnc = '';
      ac.appPassword = '';
    } else if (trimmed && !trimmed.includes('••••')) {
      const sec = encryptVaultSecret(trimmed);
      ac.appPasswordEnc = sec.enc;
      ac.appPassword = sec.plain;
    }
  }
  if (typeof p.writeCalendarUrl === 'string') {
    ac.writeCalendarUrl = p.writeCalendarUrl.trim();
    const found = (ac.calendars || []).find((c) => c.url === ac.writeCalendarUrl);
    ac.writeCalendarName = found ? found.name : String(p.writeCalendarName || ac.writeCalendarName || '');
  }
  calendarAccountVault.appleCaldav = ac;
  saveCalendarAccountVault(calendarAccountVault);
  applyAppleCaldavConfig();
  try { refreshTodayCache(true); } catch {}
  return publicAppleCaldavState();
});

ipcMain.on('pet:set-form', (_e, form) => {
  petPrefs.form = Math.max(0, Math.min(2, Number(form) || 0));
  savePrefs();
  refreshTrayMenu();
});

// 记录模型最后在屏幕上的位置，重启后直接恢复，不用每次重新拖。
ipcMain.on('pet:set-model-pos', (_e, x, y) => {
  const px = Number(x);
  const py = Number(y);
  if (!Number.isFinite(px) || !Number.isFinite(py)) return;
  petModelPos = { x: Math.round(px), y: Math.round(py) };
  savePos();
});
ipcMain.handle('pet:get-model-pos', () => petModelPos);

ipcMain.handle('pet:get-drag', () => petPrefs.drag !== false);
ipcMain.on('pet:set-drag', (_e, enabled) => {
  petPrefs.drag = !!enabled;
  if (!petPrefs.drag) drag = null;
  savePrefs();
});

ipcMain.handle('pet:get-model-size', () => normalizeModelSize(petPrefs.modelSize));
ipcMain.on('pet:set-model-size', (_e, size) => {
  petPrefs.modelSize = normalizeModelSize(size);
  savePrefs();
});

ipcMain.handle('pet:get-auto-start', () => getAutoStartEnabled());
ipcMain.handle('pet:set-auto-start', (_e, enabled) => {
  const next = !!enabled;
  const identity = startupItemIdentity();
  app.setLoginItemSettings({ ...identity, openAtLogin: next });
  const actual = getAutoStartEnabled();
  log('auto-start ' + next + ' actual=' + actual);
  return actual;
});

ipcMain.handle('pet:get-window-layer', () => normalizeWindowLayer(petPrefs.windowLayer));
ipcMain.handle('pet:set-window-layer', (_e, layer) => {
  const next = normalizeWindowLayer(layer);
  petPrefs.windowLayer = next;
  savePrefs();
  return applyWindowLayer(next);
});

ipcMain.handle('pet:get-activity', () => activityMonitor.snapshot());
// 「状态」分页：硬件快照（CPU / 内存 / 主板热区），数据来自本机，不依赖 DSH。
ipcMain.handle('pet:hwmon', async () => {
  try {
    const hw = await hwmon.readSnapshot();
    return { ok: true, value: hw, line: hwmon.formatSnapshot(hw) };
  } catch (error) {
    return { ok: false, error: (error && error.message) || 'hwmon-failed' };
  }
});

// 「今日」分页：天气 / 日程 / 计时 / 提醒。天气与日历带 10 分钟缓存，
// 首次调用立即返回（可能还是空），后台刷新后由界面轮询取到。
const TODAY_TTL_MS = 10 * 60 * 1000;          // 天气 / 日程有效期
const LOCATION_TTL_MS = 6 * 60 * 60 * 1000;   // 定位很慢，单独缓存 6 小时
const TODAY_CACHE_FILE = path.join(app.getPath('userData'), 'today-cache.json');
const todayCache = {
  weather: null, weatherAt: 0,
  calendar: null, calendarAt: 0,
  location: null, locationAt: 0,
  refreshing: false,
};

// 磁盘缓存：重启后立刻有值，避免切到「今日」时先看到一片空白
function loadTodayCache() {
  try {
    const saved = JSON.parse(fs.readFileSync(TODAY_CACHE_FILE, 'utf8'));
    if (!saved || typeof saved !== 'object') return;
    if (saved.weather) { todayCache.weather = saved.weather; todayCache.weatherAt = Number(saved.weatherAt) || 0; }
    if (saved.calendar) { todayCache.calendar = saved.calendar; todayCache.calendarAt = Number(saved.calendarAt) || 0; }
    if (saved.location) { todayCache.location = saved.location; todayCache.locationAt = Number(saved.locationAt) || 0; }
  } catch {
    // 首次运行没有缓存文件，正常
  }
}

let todaySaveTimer = null;
function saveTodayCache() {
  if (todaySaveTimer) return;
  todaySaveTimer = setTimeout(() => {
    todaySaveTimer = null;
    try {
      fs.writeFileSync(TODAY_CACHE_FILE, JSON.stringify({
        weather: todayCache.weather, weatherAt: todayCache.weatherAt,
        calendar: todayCache.calendar, calendarAt: todayCache.calendarAt,
        location: todayCache.location, locationAt: todayCache.locationAt,
      }), 'utf8');
    } catch {
      // 写不进去就算了
    }
  }, 500);
}

async function resolveLocation(force) {
  const now = Date.now();
  if (!force && todayCache.location && now - todayCache.locationAt < LOCATION_TTL_MS) {
    return todayCache.location;
  }
  try {
    const location = await weather.locateOrDefault();
    todayCache.location = location;
    todayCache.locationAt = now;
    return location;
  } catch {
    return todayCache.location || null;
  }
}

function buildTodaySnapshot() {
  const now = Date.now();
  const timers = [];
  for (const [id, entry] of activeTimers) {
    // 保留负值：负数表示已超时，界面据此切到正计时
    timers.push({ id, label: entry.label, remainMs: entry.endsAt - now });
  }
  const reminders = [];
  for (const [id, entry] of activeReminders) {
    reminders.push({ id, at: entry.at, timeText: entry.timeText, inMs: Math.max(0, entry.at - now) });
  }
  reminders.sort((a, b) => a.at - b.at);
  return {
    weather: todayCache.weather ? { ok: true, value: todayCache.weather } : { ok: false, pending: true },
    calendar: todayCache.calendar ? { ok: true, value: todayCache.calendar } : { ok: false, pending: true },
    timers,
    reminders,
    stopwatch: stopwatchStart ? { running: true, elapsedMs: now - stopwatchStart } : { running: false, elapsedMs: 0 },
    clock: now,
  };
}

async function refreshTodayCache(force) {
  if (todayCache.refreshing) return;
  todayCache.refreshing = true;
  const now = Date.now();
  const jobs = [];
  if (force || !todayCache.weather || now - todayCache.weatherAt > TODAY_TTL_MS) {
    jobs.push((async () => {
      const location = await resolveLocation(force);
      const w = await weather.fetchWeather(location || {});
      todayCache.weather = w;
      todayCache.weatherAt = Date.now();
      saveTodayCache();
    })().catch((e) => log('today weather failed ' + ((e && e.message) || 'unknown'))));
  }
  if (force || !todayCache.calendar || now - todayCache.calendarAt > TODAY_TTL_MS) {
    jobs.push(calendar.readDay()
      .then((ev) => { todayCache.calendar = ev; todayCache.calendarAt = Date.now(); saveTodayCache(); })
      .catch((e) => log('today calendar failed ' + ((e && e.message) || 'unknown'))));
  }
  await Promise.allSettled(jobs);
  todayCache.refreshing = false;
}

// force=true：界面手动刷新，等到数据落定再返回；
// 否则立即返回缓存（可能过期），后台静默更新，切换分页永远不转圈。
ipcMain.handle('pet:today', async (_event, options) => {
  const force = Boolean(options && options.force);
  const autoRefresh = petPrefs.todayAutoRefresh !== false;
  if (force) {
    await refreshTodayCache(true);
  } else if (autoRefresh) {
    refreshTodayCache(false);
  }
  return buildTodaySnapshot();
});

// 今日分页的自动刷新开关：不带参数=读取；带参数=设置并持久化
ipcMain.handle('pet:today-auto', (_event, enabled) => {
  if (enabled !== undefined) {
    petPrefs.todayAutoRefresh = enabled !== false;
    savePrefs();
  }
  return { autoRefresh: petPrefs.todayAutoRefresh !== false };
});

// UI 直接设定倒计时（秒级），以及取消
function formatTimerLabel(totalSeconds) {
  const h = Math.floor(totalSeconds / 3600);
  const m = Math.floor((totalSeconds % 3600) / 60);
  const s = totalSeconds % 60;
  return String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0');
}

ipcMain.handle('pet:timer-start', (_event, seconds) => {
  const total = Math.max(1, Math.min(24 * 3600, Math.round(Number(seconds) || 0)));
  const id = 'timer-' + Date.now();
  const durationMs = total * 1000;
  const label = formatTimerLabel(total);
  const handle = setTimeout(() => {
    const entry = activeTimers.get(id);
    if (entry) entry.firedAt = Date.now();
    emitChatTurn('叮咚～' + label + ' 的倒计时到了！');
    showWindowsSystemNotification('大肥鱼 · 倒计时到点', '叮咚～' + label + ' 的倒计时到了！');
    log('timer fired (ui) ' + total + 's');
  }, durationMs);
  activeTimers.set(id, { handle, endsAt: Date.now() + durationMs, label });
  emitChatTurn('好～倒计时 ' + label + '，到点我会叫你的。');
  log('timer started (ui) ' + total + 's');
  return { ok: true, total };
});

ipcMain.handle('pet:timer-cancel', () => {
  const had = activeTimers.size > 0;
  if (had) cancelTimers();
  return { ok: true, had };
});

// 秒表控制：start = 开始/继续，pause = 暂停，reset = 归零
ipcMain.handle('pet:stopwatch', (_event, action) => {
  if (action === 'start') stopwatchRun();
  else if (action === 'pause') stopwatchPause();
  else if (action === 'reset') stopwatchReset();
  return stopwatchStatus();
});
ipcMain.handle('pet:set-activity-awareness', (_e, enabled) => {
  const next = enabled !== false;
  petPrefs.activityAwareness = next;
  savePrefs();
  return activityMonitor.setEnabled(next);
});
ipcMain.handle('pet:clear-activity', () => activityMonitor.clear());

ipcMain.handle('pet:get-voice', () => voiceStatus());
ipcMain.handle('pet:set-voice-enabled', (_event, enabled) => {
  petPrefs.voiceEnabled = enabled !== false;
  savePrefs();
  if (!petPrefs.voiceEnabled) log('voice disabled by user');
  return voiceStatus();
});
ipcMain.handle('pet:tts-synthesize', (event, payload) => {
  if (!win || win.isDestroyed() || event.sender !== win.webContents) {
    return { ok: false, reason: 'invalid-sender' };
  }
  const value = typeof payload === 'string'
    ? payload
    : String((payload && payload.text) || '');
  const emotion = payload && typeof payload === 'object'
    ? String(payload.emotion || '')
    : '';
  return voiceTts.synthesize(value, {
    enabled: petPrefs.voiceEnabled !== false,
    emotion,
  });
});

// 透明窗口可以有一部分伸出显示器；界面层据此夹回当前屏幕的可用区域。
ipcMain.handle('pet:display-layout', () => {
  if (!win || win.isDestroyed()) return null;
  const bounds = win.getBounds();
  const base = stageBounds || bounds;
  const anchor = {
    x: base.x + Math.round(base.width / 2),
    y: base.y + Math.round(base.height / 2),
  };
  const display = screen.getDisplayNearestPoint({
    x: anchor.x,
    y: anchor.y,
  });
  return {
    bounds,
    stageBounds: { ...base },
    workArea: display.workArea,
    scaleFactor: display.scaleFactor,
  };
});

// 聊天卡以模型为锚点做一次性的左右分栏。右侧放不下时，把透明窗口向左扩展，
// 而不是让面板持续贴边或压在模型上；模型在屏幕上的位置保持不变。
ipcMain.handle('pet:begin-chat-layout', (_e, payload) => {
  if (!win || win.isDestroyed()) return null;
  if (chatLayout) {
    return {
      ...chatLayout,
      bounds: win.getBounds(),
    };
  }

  const baseBounds = stageBounds || win.getBounds();
  const panelWidth = Math.min(360, Math.max(220, Number(payload && payload.panelWidth) || 360));
  const gap = Math.max(8, Number(payload && payload.gap) || 12);
  const margin = Math.max(8, Number(payload && payload.margin) || 12);
  const fallback = {
    left: baseBounds.x + baseBounds.width / 2 - 120,
    right: baseBounds.x + baseBounds.width / 2 + 120,
    top: baseBounds.y,
    bottom: baseBounds.y + baseBounds.height,
  };
  const model = payload && payload.modelScreen ? payload.modelScreen : fallback;
  const display = screen.getDisplayNearestPoint({
    x: Math.round((model.left + model.right) / 2),
    y: Math.round((model.top + model.bottom) / 2),
  });
  const workArea = display.workArea;
  const leftRoom = Math.max(0, model.left - workArea.x - margin);
  const rightRoom = Math.max(0, workArea.x + workArea.width - model.right - margin);
  const needed = panelWidth + gap;
  const side = rightRoom >= needed
    ? 'right'
    : leftRoom >= needed
      ? 'left'
      : (leftRoom >= rightRoom ? 'left' : 'right');
  // 主窗口启动时已经覆盖工作区；开聊天和拖动面板都不再改系统窗口尺寸。
  const nextBounds = win.getBounds();
  chatLayout = { baseBounds, side, panelWidth, gap, margin, modelScreen: model, workArea };
  return {
    ...chatLayout,
    bounds: nextBounds,
  };
});

ipcMain.handle('pet:end-chat-layout', () => {
  if (!win || win.isDestroyed() || !chatLayout) return null;
  const baseBounds = stageBounds || chatLayout.baseBounds;
  chatLayout = null;
  return { bounds: win.getBounds(), stageBounds: { ...baseBounds } };
});

ipcMain.on('pet:dragStart', (_e, sx, sy) => {
  if (!win || !stageBounds || petPrefs.drag === false) {
    drag = null;
    return;
  }
  const wb = win.getBounds();
  drag = {
    startX: sx,
    startY: sy,
    winX: wb.x,
    winY: wb.y,
    width: wb.width,
    height: wb.height,
    modelWidth: stageBounds.width,
    modelHeight: stageBounds.height,
  };
});

ipcMain.on('pet:dragMove', (_e, sx, sy) => {
  if (!win || !drag || !stageBounds) return;
  const display = screen.getDisplayNearestPoint({ x: Math.round(sx), y: Math.round(sy) });
  const wa = display.workArea;
  // PET_WINDOW_COMPACT：窗口按鼠标增量水平移动，始终保持紧凑宽度，不再撑成全屏
  const dx = sx - drag.startX;
  const dy = sy - drag.startY;
  // 允许窗口拖出屏幕边界，模型可推到边缘/屏幕外一部分
  const overflow = Math.round(drag.width * 0.5);
  const targetX = Math.max(wa.x - overflow, Math.min(wa.x + wa.width - drag.width + overflow, drag.winX + dx));
  const bounds = {
    x: Math.round(targetX),
    y: Math.round(Math.max(wa.y - Math.round(drag.height * 0.5), Math.min(wa.y + wa.height - Math.min(drag.height, wa.height) + Math.round(drag.height * 0.5), drag.winY + dy))),
    width: Math.min(drag.width, wa.width),
    height: Math.min(drag.height, wa.height),
  };
  try {
    const current = win.getBounds();
    if (current.x !== bounds.x || current.y !== bounds.y ||
        current.width !== bounds.width || current.height !== bounds.height) {
      win.setBounds(bounds);
    }
  } catch (error) {
    log('stage move failed: ' + ((error && error.message) || 'unknown'));
  }
  // 模型固定在窗口中央，窗口动模型跟着动；同步 stageBounds 供存档使用
  stageBounds = {
    x: bounds.x + bounds.width / 2 - drag.modelWidth / 2,
    y: stageBounds.y,
    width: drag.modelWidth,
    height: drag.modelHeight,
  };
  win.webContents.send('pet:stage-bounds', {
    stageBounds: { ...stageBounds },
    workArea: wa,
  });
});

ipcMain.on('pet:move-stage-to', (_e, dir) => {
  if (!win || win.isDestroyed() || !dir) return;
  const b = win.getBounds();
  const current = screen.getDisplayMatching(b);
  const all = screen.getAllDisplays();
  const curCx = current.bounds.x + current.bounds.width / 2;
  const curCy = current.bounds.y + current.bounds.height / 2;

  let candidates = all.filter((d) => d.id !== current.id);
  if (dir.outLeft) candidates = candidates.filter((d) => d.bounds.x + d.bounds.width <= current.bounds.x + 10);
  else if (dir.outRight) candidates = candidates.filter((d) => d.bounds.x >= current.bounds.x + current.bounds.width - 10);
  else if (dir.outTop) candidates = candidates.filter((d) => d.bounds.y + d.bounds.height <= current.bounds.y + 10);
  else if (dir.outBottom) candidates = candidates.filter((d) => d.bounds.y >= current.bounds.y + current.bounds.height - 10);
  else return;

  if (candidates.length === 0) return;
  candidates.sort((a, c) => {
    const da = Math.hypot((a.bounds.x + a.bounds.width / 2) - curCx, (a.bounds.y + a.bounds.height / 2) - curCy);
    const dc = Math.hypot((c.bounds.x + c.bounds.width / 2) - curCx, (c.bounds.y + c.bounds.height / 2) - curCy);
    return da - dc;
  });
  const targetDisplay = candidates[0];
  const twa = targetDisplay.workArea;
  const nextW = Math.min(Math.round(twa.width * 0.99), twa.width);
  const nextH = targetDisplay.bounds.height;
  const next = {
    x: twa.x + Math.round((twa.width - nextW) / 2),
    y: twa.y,
    width: nextW,
    height: nextH,
  };
  try { win.setBounds(next); } catch {}
  try { win.setSkipTaskbar(true); } catch {}
  // 窗口换了屏，模型框必须同步换屏，避免 savePos() 写入旧屏矩形。
  const modelW = (stageBounds && stageBounds.width) || next.width;
  const modelH = (stageBounds && stageBounds.height) || next.height;
  stageBounds = {
    x: Math.round(next.x + next.width / 2 - modelW / 2),
    y: next.y,
    width: modelW,
    height: modelH,
  };
  win.webContents.send('pet:stage-bounds', {
    bounds: { ...next },
    stageBounds: { ...stageBounds },
    workArea: twa,
    jumpedDir: dir,
  });
  log('stage jumped to display ' + targetDisplay.id + ' bounds=' + JSON.stringify(next));
});
ipcMain.on('pet:dragEnd', () => { drag = null; savePos(); });

ipcMain.handle('pet:app-info', () => appInfoSnapshot());
ipcMain.handle('pet:update-status', () => updater.state());

ipcMain.handle('pet:agent-status', async () => {
  const status = await guardAgent(
    () => agentTransport.status(),
    {
      ok: false,
      connected: false,
      dsh: false,
      binding: null,
      bindings: { chat: null, work: null },
      phase: 'offline',
    }
  );
  applyProactiveTracking(status);
  // 自愈：已经连着、也绑了会话，但没有事件流（例如在别处绑定、或流意外断掉且没重连上）。
  // 没有流就只能靠 2.6s 轮询，相位会卡住不动。
  if (status && status.ok && status.connected) {
    for (const channel of AGENT_CHANNELS) {
      const bound = status.bindings && status.bindings[channel];
      if (bound && !agentStreams[channel]) startAgentStream(channel);
    }
  }
  const dsh = publicDshStatus();
  return {
    ...status,
    dshInstallation: dsh,
    standaloneMode: !dsh.installed,
  };
});
ipcMain.handle('pet:agent-subscribe', async () => {
  // Renderer 注册 pet:agent-event 后显式握手，确保 connection 与 snapshot
  // 不会在页面订阅之前发送并丢失。
  const status = await guardAgent(
    () => agentTransport.status(),
    { ok: false, connected: false, dsh: false, bindings: { chat: null, work: null } },
  );
  applyProactiveTracking(status);
  const started = [];
  if (status && status.ok && status.connected) {
    for (const channel of AGENT_CHANNELS) {
      if (status.bindings && status.bindings[channel]) {
        // 即便轮询自愈已经抢先建流，也在这个握手点重连一次，
        // 把当前 snapshot 重放到已注册的 renderer 监听器。
        restartAgentStream(channel, 'idle');
        started.push(channel);
      }
    }
  }
  // A screen request can race page boot. Replay the latest request once the
  // renderer has explicitly registered its listeners and finished the model
  // boot handshake.
  if (pendingScreenLook && Date.now() - pendingScreenLook.at < 8000) {
    try {
      win.webContents.send('pet:screen-look', pendingScreenLook);
    } catch (error) {
      log('pending screen look replay failed ' + ((error && error.message) || 'unknown'));
    }
  }
  pendingScreenLook = null;
  return { ok: true, connected: !!status?.connected, started };
});
ipcMain.handle('pet:agent-sessions', (_event, payload) => {
  const channel = normalizeAgentChannel(payload && payload.channel);
  return guardAgent(
    () => agentTransport.sessions({ channel }),
    { ok: false, sessions: [], channel }
  );
});
ipcMain.handle('pet:emotion-dashboard', () => guardAgent(
  () => agentTransport.emotionDashboard(),
  { ok: false, value: null, error: 'emotion-dashboard-unavailable' }
));
ipcMain.handle('pet:get-proactive', async () => {
  const result = await guardAgent(
    () => agentTransport.proactive(),
    { ok: false, value: null, error: 'proactive-unavailable' },
  );
  if (result?.value && typeof result.value === 'object') {
    proactiveEnabled = result.value.enabled === true;
  }
  return result;
});
ipcMain.handle('pet:get-screen', () => guardAgent(
  () => agentTransport.screen(),
  { ok: false, value: null, error: 'screen-unavailable' },
));
ipcMain.handle('pet:set-screen', (_event, enabled) => guardAgent(
  () => agentTransport.setScreen(enabled === true),
  { ok: false, value: null, error: 'screen-unavailable' },
));
ipcMain.handle('pet:set-proactive', async (_event, patch) => {
  const result = await guardAgent(
    () => agentTransport.setProactive(patch || {}),
    { ok: false, value: null, error: 'proactive-unavailable' },
  );
  if (result?.value && typeof result.value === 'object') {
    proactiveEnabled = result.value.enabled === true;
    if (proactiveEnabled) sendProactivePresence();
  }
  return result;
});
ipcMain.handle('pet:agent-bind', async (_event, payload) => {
  const channel = normalizeAgentChannel(payload && payload.channel);
  const result = await guardAgent(
    () => agentTransport.bind({ ...(payload || {}), channel }),
    { ok: false, binding: null }
  );
  if (channel === 'chat') {
    proactiveChatBound = Boolean(result && result.ok && result.binding?.sessionId);
    if (proactiveChatBound && proactiveEnabled) sendProactivePresence();
  }
  if (result && result.ok) restartAgentStream(channel, 'idle');
  return result;
});
ipcMain.handle('pet:agent-unbind', async (_event, payload) => {
  const channel = normalizeAgentChannel(payload && payload.channel);
  const result = await guardAgent(
    () => agentTransport.unbind({ ...(payload || {}), channel }),
    { ok: false }
  );
  // 解绑后没有可跟随的会话：不再重开事件流（那会拿到 409），
  // 直接把桌宠摆回「已连接·未选会话」，避免状态灯说成「DSH 未连接」。
  if (result && result.ok) {
    if (channel === 'chat') proactiveChatBound = false;
    stopAgentStream(channel);
    agentStates[channel] = Object.assign(createAgentState(), {
      phase: 'unbound',
      turn: null,
      tool: null,
    });
    agentNotifyKeys[channel].clear();
    sendAgentEvent({ kind: 'connection', channel, connected: true, reason: 'unbound' });
    sendAgentEvent({
      kind: 'state',
      channel,
      phase: 'unbound',
      turn: null,
      tool: null,
      stages: agentStates[channel].stages || [],
      pulse: null,
    });
  }
  return result;
});
// Calendar intents: read schedule (injected to DSH) or add appointment / local reminder.
const CALENDAR_READ_PATTERN = /(今天|明天|后天|大后天|这周|本周|下周|周末|这几天|最近|接下来几天|待会儿|今晚|明早).*(安排|日程|行程|计划|事情|有啥事|有什么事|有空|忙不忙|开会|会议|约了|课表|什么课|啥课|上课|待办)|看看日历|查一下日历|我的日程|日程是什么|有什么安排|最近有啥安排|今天忙不忙/i;
const CALENDAR_ADD_PATTERN = /记一下|帮我记|加个?日程|添个?日程|新建日程|写进日历|放进日历|放进日程|记到日历|排进日程|安排一下|帮我排一下/i;

async function readCalendarContext(text) {
  const raw = String(text || '');
  const now = new Date();
  let label = '今天';
  let events = [];
  if (/这周|本周|下周|周末|这几天|最近|接下来几天/.test(raw)) {
    label = '近期';
    const end = new Date(now.getTime() + 6 * 24 * 60 * 60 * 1000);
    events = await calendar.readRange(now, end);
  } else if (/大后天/.test(raw)) {
    label = '大后天';
    const d = new Date(now.getTime() + 3 * 24 * 60 * 60 * 1000);
    events = await calendar.readDay(d);
  } else if (/后天/.test(raw)) {
    label = '后天';
    const d = new Date(now.getTime() + 2 * 24 * 60 * 60 * 1000);
    events = await calendar.readDay(d);
  } else if (/明天|明早|明晚/.test(raw)) {
    label = '明天';
    const d = new Date(now.getTime() + 24 * 60 * 60 * 1000);
    events = await calendar.readDay(d);
  } else {
    events = await calendar.readDay(now);
  }
  const line = calendar.formatEvents(events);
  const reminders = [];
  for (const r of activeReminders.values()) {
    reminders.push(r.timeText + (r.label ? ' ' + r.label : ''));
  }
  const timers = [];
  for (const t of activeTimers.values()) {
    if (!t.firedAt) {
      const left = Math.max(0, Math.round((t.endsAt - Date.now()) / 1000));
      timers.push(`${t.label}（剩 ${left} 秒）`);
    }
  }
  const parts = [];
  parts.push(`日历日程（${label}）：${line || '暂无日程安排'}`);
  if (reminders.length) parts.push('本机定时提醒：' + reminders.join('、'));
  if (timers.length) parts.push('进行中倒计时：' + timers.join('、'));
  return parts.join('；');
}

async function handleCalendarAddIntent(text) {
  try {
    const parsed = parseAppointment(text);
    if (!parsed) {
      emitChatTurn('你想让我记什么呀？告诉我时间和事情，比如「记一下 明天下午3点 开会」。');
      return;
    }
    const snap = calendar.configSnapshot ? calendar.configSnapshot() : { outlookEnabled: false };
    if (snap.outlookEnabled || (calendar.appleCaldav && calendar.appleCaldav.canWrite())) {
      const created = await calendar.createEvent(parsed.subject, parsed.start, parsed.end, '由大肥鱼记录');
      if (created && created.ok) {
        emitChatTurn('记好啦～' + created.start + ' 的「' + created.subject + '」，到时候我会提醒你的。');
        return;
      }
    }
    const delay = parsed.start.getTime() - Date.now();
    const timeText = calendar.formatDate(parsed.start) + ' ' + calendar.formatTime(parsed.start);
    if (delay > 0 && delay <= 7 * 24 * 60 * 60 * 1000) {
      const reminderId = 'reminder-' + parsed.start.getTime();
      const handle = setTimeout(() => {
        activeReminders.delete(reminderId);
        const calMsg = '「' + parsed.subject + '」时间到啦，现在 ' + calendar.formatTime(parsed.start) + ' 了。';
        emitChatTurn(calMsg);
        showWindowsSystemNotification('大肥鱼 · 日程提醒', calMsg);
        log('local calendar reminder fired ' + parsed.subject);
      }, delay);
      activeReminders.set(reminderId, { handle, at: parsed.start.getTime(), timeText: calendar.formatTime(parsed.start), label: parsed.subject });
      emitChatTurn('好～已设为桌宠提醒：' + timeText + '「' + parsed.subject + '」，到点我会叫你的。');
    } else {
      emitChatTurn('这个时间已经过去或超过 7 天啦，给我一个未来 7 天内的时间我就能准时提醒你～');
    }
  } catch (error) {
    log('calendar add intent failed: ' + ((error && error.message) || 'unknown'));
    emitChatTurn('（日历那边记不上……你可以换种说法让我设个本机提醒）');
  }
}

function parseAppointment(text) {
  // 清洗口语触发前缀，并兼容 今晚/明早/明晚 与 点半/点一刻
  const cleaned = String(text || '')
    .replace(/^(?:请|麻烦)?(?:帮我)?(?:记一下|帮我记|加个?日程|添个?日程|新建日程|写进日历|放进日历|放进日程|记到日历|排进日程|安排一下|帮我排一下)[：:\s，,]*/i, '')
    .trim();
  const m = cleaned.match(/(今天|明天|后天|大后天|今晚|明早|明晚)?\s*(上午|下午|晚上|早上|凌晨)?\s*(\d{1,2})\s*(?:[:：]\s*(\d{1,2})|点\s*(半|一刻|\d{1,2})?\s*分?)\s*(.+)?/);
  if (!m) return null;
  const rawDay = m[1] || '今天';
  const dayWord = (rawDay === '明早' || rawDay === '明晚') ? '明天' : (rawDay === '今晚' ? '今天' : rawDay);
  const inferredAmpm = (rawDay === '今晚' || rawDay === '明晚') ? '晚上' : (rawDay === '明早' ? '早上' : '');
  const ampm = m[2] || inferredAmpm;
  let hour = Number(m[3]);
  const rawMin = m[4] || m[5] || '';
  const minute = rawMin === '半' ? 30 : (rawMin === '一刻' ? 15 : Number(rawMin || 0));
  if (!Number.isFinite(hour) || hour > 23 || minute > 59) return null;
  if ((ampm === '下午' || ampm === '晚上') && hour < 12) hour += 12;
  const subject = String(m[6] || '')
    .replace(/^(?:提醒我|提醒一下|叫我|喊我|帮我记|记一下|加个?日程|添个?日程|写进日历|放进日历|放进日程|记到日历|排进日程|安排一下|帮我排一下|的)[：:\s，,]*/i, '')
    .replace(/[。！!~～\s]+$/, '')
    .trim();
  if (!subject) return null;
  const base = new Date();
  if (dayWord === '明天') base.setDate(base.getDate() + 1);
  if (dayWord === '后天') base.setDate(base.getDate() + 2);
  if (dayWord === '大后天') base.setDate(base.getDate() + 3);
  base.setHours(hour, minute, 0, 0);
  const end = new Date(base.getTime() + 60 * 60 * 1000);
  return { start: base, end, subject };
}

const SCREEN_LOOK_PATTERN = /看看(我的|一下)?屏幕|看(一下|看)屏幕|帮我看(一下|看)?(屏幕|这个|画面|报错|代码|页面)|看看(这个|那个|我现在)|你看我|我在干嘛|看看我在干嘛|能看看我的屏幕|桌面.*看看|屏幕上/i;
const SCREEN_LOOK_DESCRIBE_PROMPT = '请用自然、简洁的中文概括这张电脑画面的大致主题（2~3句）。'
  + '重点提炼明显的报错、正在看的内容或页面主题即可；'
  + '对于任何聊天记录、账号邮箱、密码密钥、个人隐私或具体敏感细节请模糊化略过，不要逐条罗列界面元素。';

// Idle screen comment: after 30 minutes without keyboard/mouse input, peek at
// the screen once and say something. One-hour cooldown between triggers.
const IDLE_TRIGGER_SECONDS = 30 * 60;
const IDLE_COOLDOWN_MS = 60 * 60 * 1000;
let lastPetFocusAt = Date.now();
let lastIdleTriggerAt = 0;
let idleScreenTimer = null;

function touchPetFocus() {
  lastPetFocusAt = Date.now();
}

async function isDshScreenAllowed() {
  try {
    const res = await agentTransport.screen();
    if (res && res.ok !== false && res.value && typeof res.value === 'object') {
      if (res.value.enabled === false) {
        return { ok: false, message: '屏幕查看权限目前是关闭的，可以在设置里打开「屏幕按需查看」哦。' };
      }
      if (res.value.reason === 'daily-limit') {
        return { ok: false, message: '今天看屏幕的次数已经用完啦，明天再看哦。' };
      }
    }
  } catch {}
  return { ok: true };
}

async function idleScreenComment() {
  try {
    const gate = await isDshScreenAllowed();
    if (!gate.ok) {
      log('idle screen comment skipped (permission closed)');
      return;
    }
    notifyScreenLook({ requestId: 'dsh-idle-' + Date.now() });
    await new Promise((resolve) => setTimeout(resolve, 350));
    const frame = await captureDisplayForAgent({
      maxWidth: 1280,
      maxHeight: 800,
      quality: 80,
    });
    const comment = await vision.describeImage(
      frame.data,
      '主人已经好一会儿没理你了，你悄悄瞄了一眼电脑画面。用一两句话轻声顺口聊一句你的模糊印象：'
      + '语气自然柔软，带点好奇或小委屈，像平时陪在旁边随口搭话；'
      + '不要提具体过了多少分钟，不要逐条念界面元素，也不要提账号、密码或聊天内容等任何私密细节。',
    );
    log('idle screen comment: ' + String(comment || '').slice(0, 80));
    emitChatTurn(comment || '（半小时没理我了……你在忙什么呀？）');
  } catch (error) {
    log('idle screen comment failed: ' + ((error && error.message) || 'unknown'));
  }
}

// Daily brief: once per day after 08:00, report the day's schedule.
const DAILY_BRIEF_PATTERN = true;
let dailyBriefDay = '';
function startDailyBrief() {
  setInterval(async () => {
    try {
      const now = new Date();
      const dayKey = now.toDateString();
      if (now.getHours() < 8) return;
      if (dailyBriefDay === dayKey) return;
      dailyBriefDay = dayKey;
      const events = await calendar.readDay();
      const line = calendar.formatEvents(events);
      emitChatTurn(line
        ? '早上好～今天的安排：' + line + '。'
        : '早上好～今天没有安排，悠闲的一天呢。');
      log('daily brief sent (' + (line || 'empty') + ')');
    } catch (error) {
      log('daily brief failed: ' + ((error && error.message) || 'unknown'));
    }
  }, 60 * 1000);
  if (typeof timerRef !== 'undefined') {}
  log('daily brief scheduled (08:00+)');
}

function startIdleScreenWatch() {
  if (idleScreenTimer) return;
  lastPetFocusAt = Date.now();
  idleScreenTimer = setInterval(async () => {
    try {
      if (win && !win.isDestroyed() && win.isFocused()) {
        lastPetFocusAt = Date.now();
        return;
      }
      const unfocusedSec = Math.floor((Date.now() - lastPetFocusAt) / 1000);
      if (unfocusedSec < IDLE_TRIGGER_SECONDS) return;
      if (Date.now() - lastIdleTriggerAt < IDLE_COOLDOWN_MS) return;
      // 主人真离开电脑（>=5分钟无键鼠）或锁屏/隐私软件时不浪费冷却，等主人在电脑前忙别的事时再偷看
      const sysIdle = powerMonitor ? powerMonitor.getSystemIdleTime() : 0;
      if (sysIdle >= 300) return;
      const blocked = localScreenActivityBlockReason(activityMonitor.agentActivity());
      if (blocked) return;
      lastIdleTriggerAt = Date.now();
      log('idle screen trigger (unfocused=' + unfocusedSec + 's)');
      await idleScreenComment();
    } catch (error) {
      log('idle screen check failed: ' + ((error && error.message) || 'unknown'));
    }
  }, 60 * 1000);
  if (idleScreenTimer && typeof idleScreenTimer.unref === 'function') {
    idleScreenTimer.unref();
  }
  log('idle screen watch started (30min unfocused trigger, 60min cooldown)');
}


// Daily brief: the 08:00 scheduled task writes daily-brief.json; watch it and
// announce the day's schedule once.
const DAILY_BRIEF_FILE = require('path').join(process.env.APPDATA || '', 'FishPet', 'daily-brief.json');
let dailyBriefSeen = 0;
function startDailyBriefWatch() {
  try {
    if (!fs.existsSync(DAILY_BRIEF_FILE)) return;
    fs.watchFile(DAILY_BRIEF_FILE, { interval: 30000 }, (curr) => {
      try {
        if (!curr || !curr.mtimeMs || curr.mtimeMs === dailyBriefSeen) return;
        dailyBriefSeen = curr.mtimeMs;
        const data = JSON.parse(fs.readFileSync(DAILY_BRIEF_FILE, 'utf8'));
        if (!data || data.ok !== true) return;
        const events = Array.isArray(data.events) ? data.events : [];
        const line = events.map((e) => String(e.start || '').slice(11, 16) + ' ' + String(e.subject || '')).join('；');
        log('daily brief: ' + (line || 'empty'));
        emitChatTurn(line ? '今天的安排：' + line + '。' : '今天没有安排，悠闲的一天呢～');
      } catch (error) {
        log('daily brief read failed: ' + ((error && error.message) || 'unknown'));
      }
    });
    log('daily brief watch started');
  } catch (error) {
    log('daily brief watch failed: ' + ((error && error.message) || 'unknown'));
  }
}

// Dismiss watch: the toast "知道了" button runs dismiss-handler.ps1 which
// writes dismiss.json; the pet answers with a voice line.
const DISMISS_FILE = require('path').join(process.env.APPDATA || '', 'FishPet', 'dismiss.json');
let dismissSeen = 0;
function startDismissWatch() {
  try {
    if (!fs.existsSync(DISMISS_FILE)) return;
    fs.watchFile(DISMISS_FILE, { interval: 5000 }, (curr) => {
      try {
        if (!curr || !curr.mtimeMs || curr.mtimeMs === dismissSeen) return;
        dismissSeen = curr.mtimeMs;
        const data = JSON.parse(fs.readFileSync(DISMISS_FILE, 'utf8'));
        if (!data || data.kind !== 'ack') return;
        const lines = ['嗯，记得哦～', '那我盯着你哦，别忘了。', '好～记得休息一下'];
        emitChatTurn(lines[Math.floor(Math.random() * lines.length)]);
        log('dismiss acknowledged');
      } catch (error) {
        log('dismiss read failed: ' + ((error && error.message) || 'unknown'));
      }
    });
    log('dismiss watch started');
  } catch (error) {
    log('dismiss watch failed: ' + ((error && error.message) || 'unknown'));
  }
}

// Simple one-shot timers: "计时 5 分钟" / "倒计时 30 秒" / "取消计时".
const TIMER_PATTERN = /(计时|倒计时|倒数|定时|定个?)\s*(\d+)\s*(个?小时|分钟|分|秒钟|秒)/i;
const TIMER_CANCEL = /(取消计时|停止计时|取消倒计时|停止倒计时)/i;
const activeTimers = new Map();

function timerDurationMs(amount, unit) {
  const u = String(unit || '');
  if (/秒/.test(u)) return amount * 1000;
  if (/小时|钟头/.test(u)) return amount * 3600000;
  return amount * 60000;
}

function startTimer(text) {
  const m = String(text || '').match(TIMER_PATTERN);
  if (!m) return false;
  const amount = Number(m[2]);
  const unit = m[3];
  if (!Number.isFinite(amount) || amount <= 0) return false;
  const id = 'timer-' + Date.now();
  const durationMs = timerDurationMs(amount, unit);
  const handle = setTimeout(() => {
    // 不删除：保留条目让界面继续正计时（超时多久）
    const entry = activeTimers.get(id);
    if (entry) entry.firedAt = Date.now();
    emitChatTurn('叮咚～' + amount + unit + '到了！');
    showWindowsSystemNotification('大肥鱼 · 倒计时到点', '叮咚～' + amount + unit + '到了！');
    log('timer fired ' + amount + unit);
  }, durationMs);
  // 记下到期时间与标签，「今日」分页据此算剩余秒数
  activeTimers.set(id, { handle, endsAt: Date.now() + durationMs, label: amount + unit });
  emitChatTurn('好～计时' + amount + unit + '，到点我会叫你的。');
  log('timer started ' + amount + unit);
  return true;
}

function cancelTimers() {
  if (activeTimers.size === 0) return false;
  for (const entry of activeTimers.values()) clearTimeout(entry.handle);
  activeTimers.clear();
  emitChatTurn('计时取消啦。');
  return true;
}

// Stopwatch: "开始计时" ... "计时结束" reports the elapsed time.
const STOPWATCH_START = /(开始计时|计时开始|启动计时|开始记时)/i;
const STOPWATCH_END = /(计时结束|结束计时|停止计时|计时停止|记时结束)/i;

// 秒表状态机：支持 开始 / 暂停 / 继续 / 停止 / 归零
let stopwatchStart = 0;
let stopwatchAccum = 0;
let stopwatchRunning = false;

function stopwatchElapsedMs() {
  return stopwatchAccum + (stopwatchRunning ? Date.now() - stopwatchStart : 0);
}

function stopwatchRun() {
  if (stopwatchRunning) return false;
  stopwatchStart = Date.now();
  stopwatchRunning = true;
  return true;
}

function stopwatchPause() {
  if (!stopwatchRunning) return false;
  stopwatchAccum += Date.now() - stopwatchStart;
  stopwatchRunning = false;
  return true;
}

function stopwatchReset() {
  stopwatchStart = 0;
  stopwatchAccum = 0;
  stopwatchRunning = false;
}

function stopwatchStatus() {
  return { running: stopwatchRunning, elapsedMs: stopwatchElapsedMs() };
}

function startStopwatch() {
  if (!stopwatchRun()) {
    emitChatTurn('秒表已经在跑了呢。');
    return;
  }
  emitChatTurn('好～开始计时了，结束的时候说一声。');
  log('stopwatch started');
}

function endStopwatch() {
  const elapsed = stopwatchElapsedMs();
  if (!elapsed) {
    emitChatTurn('还没开始计时呢，先说「开始计时」嘛。');
    return;
  }
  stopwatchPause();
  stopwatchReset();
  const totalSec = Math.round(elapsed / 1000);
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  const human = min > 0 ? min + ' 分 ' + sec + ' 秒' : sec + ' 秒';
  emitChatTurn('这次用了 ' + human + '。');
  log('stopwatch stopped: ' + human);
}


// 桌宠自己（Electron 各进程）的资源占用，用于「你自己的占用是多少」这类问题。
function petSelfUsage() {
  try {
    const metrics = app.getAppMetrics();
    if (!Array.isArray(metrics) || metrics.length === 0) return null;
    let memKB = 0;
    let cpu = 0;
    for (const item of metrics) {
      if (!item) continue;
      if (item.memory && Number.isFinite(item.memory.workingSetSize)) {
        memKB += item.memory.workingSetSize;
      }
      if (item.cpu && Number.isFinite(item.cpu.percentCPUUsage)) {
        cpu += item.cpu.percentCPUUsage;
      }
    }
    if (!memKB && !cpu) return null;
    return {
      memMB: Math.round(memKB / 1024),
      cpuPercent: Math.round(cpu * 10) / 10,
    };
  } catch {
    return null;
  }
}
// Hardware monitor: chat queries + automatic overload alerts.
const HWMON_PATTERN = /(CPU|处理器|显卡|GPU|内存|硬件|温度|负载|占用|占多少|风扇).*(多少|温度|状态|占用|使用率|怎么样|高不高|热不热|转多快)|硬件状态|内存占用|CPU\s*温度|显卡温度|电脑(热不热|烫不烫|卡不卡|负载高不高)|看看(温度|电脑状态|硬件)|你.*(占|吃|用).*(多少|内存|CPU|资源)|桌宠.*(占用|内存|CPU)/i;
const TOP_MEM_PATTERN = /(谁|什么|哪个|哪几个|哪些|啥).*(吃|占|耗|用).*(内存|RAM|运存)|内存.*(谁|什么|哪个|最高|最大|前几|排行|排行榜|占用最高|大户|被谁)|(最吃|最占|最耗)内存|查一?下.*内存.*(排行|占用|进程|应用|程序)/i;
const TOP_CPU_PATTERN = /(谁|什么|哪个|哪几个|哪些|啥).*(吃|占|耗|用).*(CPU|处理器|算力)|(CPU|处理器).*(谁|什么|哪个|最高|最大|前几|排行|排行榜|占用最高|大户|被谁)|(最吃|最占|最耗)(CPU|处理器)|查一?下.*(CPU|处理器).*(排行|占用|进程|应用|程序)/i;
const DEFAULT_PET_NAME = '大肥鱼';
const RENAME_FORBID_CONTEXT_RE = /(?:文件|文件夹|文档|电脑|变量|函数|分支|窗口|群名|微信|QQ|项目|仓库|脚本|代码|表格|目录)/i;
const RENAME_RESET_RE = /^(?:请|帮我|麻烦)?(?:把?(?:你的?)?(?:名字|昵称))?(?:改回|恢复|重置)(?:为|成)?(?:默认|原来的?|大肥鱼)(?:名字|昵称)?[吧呀呢哦~～!！。.]*$/i;
const RENAME_BAD_WORDS = new Set(['什么', '啥', '谁', '吗', '呢', '吧', '好不好', '可以吗', '行不行', '名字', '昵称', '大名', '小名', '怎么', '哪', '哪个', '这个', '那个', '自己', '你', '我']);
function sanitizePetName(raw) {
  const s = String(raw || '').replace(/[\u0000-\u001f\u007f<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 16);
  if (!s || s === DEFAULT_PET_NAME || s === '默认') return '';
  return s;
}
function getPetName() {
  const custom = (petPrefs && typeof petPrefs.petName === 'string') ? sanitizePetName(petPrefs.petName) : '';
  return custom || DEFAULT_PET_NAME;
}
function applyPetName(raw) {
  const custom = sanitizePetName(raw);
  petPrefs.petName = custom;
  savePrefs();
  const name = getPetName();
  const isCustom = Boolean(custom);
  try { if (tray && !tray.isDestroyed()) tray.setToolTip(name); } catch {}
  try { if (win && !win.isDestroyed()) win.webContents.send('pet:name-changed', { name, isCustom }); } catch {}
  log('pet name updated name=' + name + ' custom=' + isCustom);
  return { ok: true, name, isCustom };
}
function parseRenamePetIntent(text) {
  const s = String(text || '').trim();
  if (!s || s.length > 40 || RENAME_FORBID_CONTEXT_RE.test(s)) return null;
  if (RENAME_RESET_RE.test(s)) return { action: 'reset', name: '' };
  const patterns = [
    /^(?:以后|从现在起|今后)?(?:我)?(?:就)?叫你[「“"『]?([^\s，。！？,.!?「」“”"『』]{1,16})[」”"』]?(?:吧|好不好|好吗|哦|啦|呀)?[!！。.~～]*$/,
    /^(?:请|帮我)?(?:给你|帮你|把你的?(?:名字|昵称)|把你|替你)?(?:改名叫|改名字叫|改名为|改名成|改成|命名为|改名叫作|改名|换个?名叫|起个?名叫)[：:\s]*[「“"『]?([^\s，。！？,.!?「」“”"『』]{1,16})[」”"』]?(?:吧|好不好|好吗|哦|啦|呀)?[!！。.~～]*$/,
    /^(?:你的?(?:名字|昵称)(?:以后)?(?:改成|改为|叫|叫作))[「“"『]?([^\s，。！？,.!?「」“”"『』]{1,16})[」”"』]?(?:吧|好不好|好吗|哦|啦|呀)?[!！。.~～]*$/,
  ];
  for (const re of patterns) {
    const hit = s.match(re);
    if (hit && hit[1]) {
      const cand = hit[1].replace(/[吧呀呢哦啦哈]+$/, '').trim();
      if (!cand || cand.length > 16 || RENAME_BAD_WORDS.has(cand) || /(?:什么|啥|怎么|哪[个里些]?|谁|好不好|行不行|可以吗|吗|[?？])/.test(cand)) return null;
      return { action: 'set', name: cand };
    }
  }
  return null;
}
ipcMain.handle('pet:name-get', () => ({ ok: true, name: getPetName(), isCustom: Boolean(petPrefs && petPrefs.petName) }));
ipcMain.handle('pet:name-set', (_e, raw) => applyPetName(raw));
const VERSION_QUERY_PATTERN = /^(?!.*(?:windows|win1[01]|操作系统|系统版本|显卡|驱动|bios|主板|python|node\.?js|java|chrome|edge|浏览器|微信|qq|游戏|steam|手机|ios|android|安卓|deepseek|glm|模型|dsh)).*(?:版本号|什么版本|哪个版本|哪一?个?版本|几版本|当前版本|现在.*版本|你是(?:第)?几版|你现在(?:第)?几版|大肥鱼(?:现在)?(?:第)?几版|你是(?:什么|哪个)版|查一?下?版本|看看版本|(?:是不是|是否|有没有|你是|这是|现在是).{0,4}最新版|你.*version|\bversion\b)/i;
function getPetVersionInfo() {
  let raw = '1.49';
  try {
    const p = JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8'));
    if (p && p.version) raw = String(p.version).trim();
  } catch {}
  const clean = raw.replace(/^(?:fu-)?v/i, '');
  const tag = 'v' + clean;
  return { raw, tag, display: tag + '（大肥鱼桌宠 DSH 公开版）' };
}
let hwAlertLastAt = 0;

async function hwmonReply() {
  try {
    const hw = await hwmon.readSnapshot();
    const line = hwmon.formatSnapshot(hw);
    if (line) emitChatTurn('硬件状态：' + line + '。');
    else emitChatTurn('硬件传感器读不出来呢……');
  } catch (error) {
    log('hwmon read failed: ' + ((error && error.message) || 'unknown'));
    emitChatTurn('硬件传感器读不出来呢……');
  }
}

// 以最高权限注册 LHM 的开机自启任务：即使用户 UAC 设置异常、桌宠没有提权成功，
// 传感器进程也能在登录后静默起来，桌宠照常从 8085 读数据。
function ensureLhmTask() {
  try {
    const fsLocal = require('fs');
    const pathLocal = require('path');
    const { execFileSync } = require('child_process');
    const vbs = pathLocal.join(__dirname, '..', 'lhm-hidden.vbs');
    if (!fsLocal.existsSync(vbs)) return;
    try {
      execFileSync('schtasks', ['/query', '/tn', 'FishPet-LHM'], { stdio: 'ignore', windowsHide: true });
      return; // 已存在
    } catch {
      // 不存在，继续创建
    }
    execFileSync('schtasks', [
      '/create', '/tn', 'FishPet-LHM',
      '/tr', 'wscript.exe "' + vbs + '"',
      '/sc', 'onlogon', '/rl', 'highest', '/f',
    ], { stdio: 'ignore', windowsHide: true });
    log('lhm task registered');
  } catch (error) {
    // 非管理员时创建会失败，属正常情况（AppCompatFlags 会负责提权）
    log('lhm task setup skipped: ' + ((error && error.message) || 'unknown'));
  }
}
function startHwAlerts() {
  setInterval(async () => {
    try {
      const hw = await hwmon.readLightSnapshot();
      if (!hw || hw.ok !== true) return;
      const now = Date.now();
      if (now - hwAlertLastAt < 10 * 60 * 1000) return;
      const cpu = Number(hw.cpuLoad);
      const memRatio = Number(hw.memUsedGB) / Math.max(1, Number(hw.memTotalGB));
      if (Number.isFinite(cpu) && cpu >= 95) {
        hwAlertLastAt = now;
        emitChatTurn('警报！CPU 已经 ' + cpu + '% 了，你是不是开太多了？');
        showWindowsSystemNotification('大肥鱼 · CPU 过载警报', 'CPU 已经 ' + cpu + '% 了！');
        log('hw alert: cpu ' + cpu + '%');
      } else if (Number.isFinite(memRatio) && memRatio >= 0.92) {
        hwAlertLastAt = now;
        emitChatTurn('警报！内存快满了，' + hw.memUsedGB + '/' + hw.memTotalGB + ' GB 了。');
        showWindowsSystemNotification('大肥鱼 · 内存爆满警报', '内存快满了，' + hw.memUsedGB + '/' + hw.memTotalGB + ' GB 了。');
        log('hw alert: memory ' + hw.memUsedGB + '/' + hw.memTotalGB + 'GB');
      }
    } catch (error) {
      /* silent */
    }
  }, 60 * 1000);
  log('hardware alerts started');
}

// Absolute-time reminder: "23点38分提醒我" / "明天下午3点提醒我喝水" → self-scheduled.
const ABS_REMIND_PATTERN = /(今天|明天|后天|今晚|明早|明晚)?\s*(上午|下午|晚上|早上|凌晨)?\s*(\d{1,2})\s*(?:[:：]\s*(\d{1,2})|点\s*(半|一刻|\d{1,2})?\s*分?)\s*(?:提醒我|提醒一下|叫我|喊我|别忘了|记得)(.*)/i;
const REMINDER_LABEL = '大肥鱼的提醒';
const activeReminders = new Map();

function startAbsoluteReminder(text) {
  const m = String(text || '').match(ABS_REMIND_PATTERN);
  if (!m) return false;
  const rawDay = m[1] || '今天';
  const dayWord = (rawDay === '明早' || rawDay === '明晚') ? '明天' : (rawDay === '今晚' ? '今天' : rawDay);
  const inferredAmpm = (rawDay === '今晚' || rawDay === '明晚') ? '晚上' : (rawDay === '明早' ? '早上' : '');
  const ampm = m[2] || inferredAmpm;
  let hour = Number(m[3]);
  const rawMin = m[4] || m[5] || '';
  const minute = rawMin === '半' ? 30 : (rawMin === '一刻' ? 15 : Number(rawMin || 0));
  if (!Number.isFinite(hour) || hour > 23 || minute > 59) return false;
  if ((ampm === '下午' || ampm === '晚上') && hour < 12) hour += 12;
  const subject = String(m[6] || '').replace(/^[：:\s，,。！!]+/, '').trim();
  const label = subject || REMINDER_LABEL;
  const base = new Date();
  if (dayWord === '明天') base.setDate(base.getDate() + 1);
  if (dayWord === '后天') base.setDate(base.getDate() + 2);
  base.setHours(hour, minute, 0, 0);
  let delay = base.getTime() - Date.now();
  if (delay <= 0) {
    base.setDate(base.getDate() + 1);
    delay = base.getTime() - Date.now();
  }
  const timeText = String(hour).padStart(2, '0') + ':' + String(minute).padStart(2, '0');
  const reminderId = 'reminder-' + base.getTime();
  const handle = setTimeout(() => {
    activeReminders.delete(reminderId);
    const msg = '「' + label + '」时间到啦，' + timeText + ' 了。';
    emitChatTurn(msg);
    showWindowsSystemNotification('大肥鱼 · 定时提醒', msg);
    log('absolute reminder fired ' + timeText + ' ' + label);
  }, delay);
  activeReminders.set(reminderId, { handle, at: base.getTime(), timeText, label });
  syncReminderToAppleCalendar({ label, at: base.getTime() }).catch(() => {});
  emitChatTurn('好～「' + label + '」' + timeText + ' 会提醒你。');
  log('absolute reminder set ' + timeText + ' (' + label + ') in ' + Math.round(delay / 1000) + 's');
  return true;
}

function formatCurrentTimeTag(now = new Date()) {
  const y = now.getFullYear();
  const m = now.getMonth() + 1;
  const d = now.getDate();
  const weekdays = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  const wd = weekdays[now.getDay()] || '';
  const hh = now.getHours();
  const mm = String(now.getMinutes()).padStart(2, '0');
  const period = hh < 5 ? '凌晨' : hh < 9 ? '早上' : hh < 11 ? '上午' : hh < 14 ? '中午' : hh < 18 ? '下午' : hh < 22 ? '晚上' : '深夜';
  return `[背景参考 · 当前时间 ${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')} ${wd} ${String(hh).padStart(2, '0')}:${mm}（${period}），自然参考即可，无需提及此提示]`;
}

// Startup greeting: report the current time + greeting once per launch.
function startupGreeting() {
  try {
    const now = new Date();
    const hour = now.getHours();
    const time = String(hour).padStart(2, '0') + ':' + String(now.getMinutes()).padStart(2, '0');
    let greeting;
    if (hour < 5) greeting = '这么晚了还没睡呀……';
    else if (hour < 11) greeting = '早上好～';
    else if (hour < 14) greeting = '中午好～';
    else if (hour < 18) greeting = '下午好～';
    else if (hour < 22) greeting = '晚上好～';
    else greeting = '夜深了，注意休息～';
    emitChatTurn('现在是 ' + time + '，' + greeting + getPetName() + '上线啦。');
    log('startup greeting at ' + time);
  } catch (error) {
    log('startup greeting failed: ' + ((error && error.message) || 'unknown'));
  }
}

// Shutdown goodbye: hold the quit briefly so the voice can say bye.
let goodbyeStarted = false;
function installGoodbye() {
  const { app: electronApp } = require('electron');
  electronApp.on('before-quit', (event) => {
    if (goodbyeStarted) return;
    goodbyeStarted = true;
    event.preventDefault();
    try {
      const hour = new Date().getHours();
      const bye = (hour >= 21 || hour < 5) ? '晚安，明天见～' : '拜拜，下次见～';
      emitChatTurn(bye);
    } catch {}
    setTimeout(() => {
      try { activityMonitor.dispose(); updater.dispose(); stopDshAutoSetup(); shutdownAgent(); } catch {}
      electronApp.exit(0);
    }, 4000);
  });
}
function emitChatTurn(text) {
  const stamp = Date.now();
  const turn = stamp % 100000;
  sendAgentEvent({
    kind: 'event', channel: 'chat', type: 'turn/start', seq: stamp, data: { turn },
  });
  sendAgentEvent({
    kind: 'event', channel: 'chat', type: 'assistant/message',
    seq: stamp + 1, data: { text: String(text || ''), turn },
  });
  sendAgentEvent({
    kind: 'event', channel: 'chat', type: 'turn/end',
    seq: stamp + 2, data: { reason: 'completed' },
  });
}

const UPDATE_CHECK_CHAT_PATTERN = /^(?!.*(?:windows|win1[01]|系统|显卡|驱动|bios|主板|python|node|chrome|edge|浏览器|微信|qq|游戏|steam|手机|ios|android|安卓)).*(?:检查更新|查一?下?更新|有没有新版本|有新版本吗|有更新吗|能更新吗|检测更新)/i;
const UPDATE_NOW_CHAT_PATTERN = /^(?!.*(?:windows|win1[01]|系统|显卡|驱动|bios|主板|python|node|chrome|edge|浏览器|微信|qq|游戏|steam|手机|ios|android|安卓)).*(?:(?:开始|立即|马上|现在|帮我|给我)?(?:下载)?(?:更新|升级)(?:补丁|一下|下|吧|桌宠|大肥鱼|小肥鱼)|(?:更新|升级)(?:桌宠|大肥鱼|小肥鱼|补丁)|下载更新补丁|一键更新)/i;
const UPDATE_CONFIRM_PATTERN = /^(?:好|好的|好呀|好哒|好滴|行|可以|嗯|嗯嗯|同意|确认|要|要的|更新|开始更新|下载更新|更新吧|开始吧|现在更新|下载吧|升级|升级吧|装吧|冲|ok|yes)[啊呀呢吧哦~～!！。.]*$/i;
const UPDATE_DECLINE_PATTERN = /^(?:不用|不要|暂不|暂时不|先不|先不用|算了|不了|晚点|待会|稍后|以后再说|下次吧|不用更新|先不更新|暂时不用|no|cancel)[啊呀呢吧哦~～!！。.]*$/i;
const UPDATE_OFFER_TTL_MS = 30 * 60 * 1000;
let pendingUpdateOffer = null;
let lastPromptedUpdateVersion = '';

function hasActiveUpdateOffer() {
  if (!pendingUpdateOffer) return false;
  if (Date.now() - pendingUpdateOffer.askedAt > UPDATE_OFFER_TTL_MS) {
    pendingUpdateOffer = null;
    return false;
  }
  return true;
}

function promptUpdateInChat(stateOrResult, opts = {}) {
  const st = stateOrResult || (typeof updater !== 'undefined' ? updater.state() : null);
  if (!st || st.available !== 'yes') return false;
  const nextVer = String(st.latest || st.version || '').trim();
  if (!nextVer) return false;
  if (!opts.force && lastPromptedUpdateVersion === nextVer) return false;
  lastPromptedUpdateVersion = nextVer;
  pendingUpdateOffer = {
    version: nextVer,
    askedAt: Date.now(),
    inProgress: false,
  };
  const curVer = typeof getPetVersionInfo === 'function' ? getPetVersionInfo().tag : '';
  const curPart = curVer ? ('（当前 ' + curVer + '）') : '';
  emitChatTurn('叮咚～刚查到有新版本 ' + nextVer + curPart + '！要不要现在开始下载更新补丁呀？直接回我「更新」或「好」就行，不急的话回「暂不」或「不用」～');
  log('chat update offer prompted next=' + nextVer);
  return true;
}

async function startChatPatchUpdate(targetVer) {
  if (pendingUpdateOffer && pendingUpdateOffer.inProgress) {
    emitChatTurn('已经在为你下载更新补丁啦，稍等一小会儿就好～');
    return;
  }
  const ver = String(targetVer || (updater.state() && updater.state().latest) || '新版本').trim();
  pendingUpdateOffer = { version: ver, askedAt: Date.now(), inProgress: true };
  emitChatTurn('收到！正在为你下载 ' + ver + ' 更新补丁，下载校验完成后会自动重启回来～');
  log('chat-triggered update install started target=' + ver);
  try {
    const res = await updater.install();
    if (res && res.ok === false) {
      if (pendingUpdateOffer) pendingUpdateOffer.inProgress = false;
      emitChatTurn('哎呀，下载更新补丁失败了（' + (res.message || res.error || '网络异常') + '），稍后可以再跟我说「更新」重试，或在设置里手动检查～');
    }
  } catch (error) {
    if (pendingUpdateOffer) pendingUpdateOffer.inProgress = false;
    emitChatTurn('更新补丁下载出错了：' + ((error && error.message) || '未知错误') + '，稍后可以再跟我说「更新」重试哦～');
  }
}

async function handleChatUpdateCheck(autoInstallIfFound) {
  try {
    const res = await updater.check(true);
    if (res && res.available === 'yes') {
      const nextVer = String(res.latest || res.version || '新版本').trim();
      if (autoInstallIfFound) {
        await startChatPatchUpdate(nextVer);
      } else {
        promptUpdateInChat(res, { force: true });
      }
      return;
    }
    if (res && res.error) {
      emitChatTurn('检查更新时网络有点卡（' + (res.message || res.error) + '），稍后再试试吧～');
      return;
    }
    const curVer = typeof getPetVersionInfo === 'function' ? getPetVersionInfo().tag : '当前版本';
    emitChatTurn('刚查过了，' + curVer + ' 已经是最新的啦，暂时不用更新～');
  } catch (error) {
    emitChatTurn('检查更新失败了：' + ((error && error.message) || '网络异常') + '，稍后再试一次吧～');
  }
}


// 模糊冲突反问与选项消歧状态机（公开通用能力）
const { createIntentDisambiguator } = require('./intent_disambig');
const intentDisambig = createIntentDisambiguator({
  hasPublicUpdate: true,
});

async function handlePetAgentSend(payload, sendOpts = {}) {
  touchPetFocus();
  const channel = normalizeAgentChannel(payload && payload.channel);
  const outbound = { ...(payload || {}), channel };
  const rawText = String(outbound.text || '');
  const trimmedText = rawText.trim();
  const localAck = () => ({
    ok: true,
    accepted: true,
    requestId: String((payload && payload.requestId) || ''),
    channel,
    binding: null,
    bindings: null,
  });

  if (channel === 'chat') {
  const skipDisambig = Boolean(sendOpts && sendOpts.skipDisambig);
  const forceNormalChat = Boolean(sendOpts && sendOpts.forceNormalChat);
  const forcedIntent = String((sendOpts && sendOpts.forcedIntent) || '');

  async function executeDisambiguatedOption(opt) {
    const act = opt && opt.action;
    if (act === 'restart_pet') {
      const line = '好呀，我先眨个眼重启一下，马上回来～';
      emitChatTurn(line);
      setTimeout(() => restartPetApp('chat'), 1400);
      return localAck();
    }
    if (act === 'rename_reset') {
      const res = applyPetName('');
      const line = '好呀，那我还是叫回「' + res.name + '」啦～';
      emitChatTurn(line);
      return localAck();
    }
    if (act === 'rename_hint') {
      const line = '直接跟我说「以后叫你 xxx」（例如：以后叫你小蓝），或者在「设置 → 外观 → 桌宠昵称」里改名就行啦～';
      emitChatTurn(line);
      return localAck();
    }
    if (act === 'stopwatch_end') {
      endStopwatch();
      return localAck();
    }
    if (act === 'timer_cancel') {
      if (!cancelTimers()) emitChatTurn('现在没有正在运行的倒计时哦。');
      return localAck();
    }
    if (act === 'timer_and_stopwatch_cancel') {
      cancelTimers();
      if (stopwatchRunning) endStopwatch();
      else emitChatTurn('好哒，已经全部停止啦～');
      return localAck();
    }
    if (act === 'update_check') {
      emitChatTurn('好呀，我这就帮你查一下有没有新版本…');
      handleChatUpdateCheck(false);
      return localAck();
    }
    if (act === 'hw_temp') {
      return await handlePetAgentSend({ ...payload, text: '请告诉我现在本机 CPU 和显卡的硬件温度' }, { skipDisambig: true, forcedIntent: 'hw_temp' });
    }
    if (act === 'hw_status') {
      return await handlePetAgentSend({ ...payload, text: '请告诉我现在的本机硬件状态' }, { skipDisambig: true, forcedIntent: 'hw_status' });
    }
    if (act === 'hw_top_mem') {
      return await handlePetAgentSend({ ...payload, text: '现在谁最吃内存' }, { skipDisambig: true, forcedIntent: 'hw_top_mem' });
    }
    if (act === 'hw_top_cpu') {
      return await handlePetAgentSend({ ...payload, text: '现在谁最吃 CPU' }, { skipDisambig: true, forcedIntent: 'hw_top_cpu' });
    }
    if (act === 'weather_now') {
      return await handlePetAgentSend({ ...payload, text: '查询当地现在的室外天气和气温' }, { skipDisambig: true, forcedIntent: 'weather_now' });
    }
    if (act === 'calendar_read') {
      return await handlePetAgentSend({ ...payload, text: '看看今天的日程安排' }, { skipDisambig: true, forcedIntent: 'calendar_read' });
    }
    if (act === 'version_query') {
      return await handlePetAgentSend({ ...payload, text: '你现在的版本号是多少' }, { skipDisambig: true, forcedIntent: 'version_query' });
    }
    return null;
  }

  if (!skipDisambig) {
    const resolved = intentDisambig.resolveReply(trimmedText);
    if (resolved.status === 'invalid_index') {
      const line = '没有这个编号哦，直接回 1~' + resolved.max + '，或者回 0 取消/正常聊就行啦～';
      emitChatTurn(line);
      return localAck();
    }
    if (resolved.status === 'cancelled') {
      const line = '好哒，那就先不操作啦～';
      emitChatTurn(line);
      return localAck();
    }
    if (resolved.status === 'fallback_chat') {
      log('intent disambig -> fallback_chat: ' + resolved.originalText);
      return await handlePetAgentSend({ ...payload, text: resolved.originalText }, { skipDisambig: true, forceNormalChat: true });
    }
    if (resolved.status === 'selected') {
      log('intent disambig -> selected #' + resolved.index + ' (' + resolved.option.action + ')');
      const handled = await executeDisambiguatedOption(resolved.option);
      if (handled) return handled;
    }
    const ambig = intentDisambig.detect(trimmedText, {
      stopwatchRunning,
      activeTimerCount: activeTimers.size,
      hwmonHit: HWMON_PATTERN.test(rawText),
      weatherHit: weather.wantsWeather(rawText),
    });
    if (ambig && ambig.promptText) {
      log('intent disambig -> prompt topic=' + ambig.pending.topic + ' options=' + ambig.pending.options.length);
      emitChatTurn(ambig.promptText);
      return localAck();
    }
  }

    if (!forceNormalChat && !forcedIntent) {
        if (RESTART_PET_PATTERN.test(trimmedText)) {
      emitChatTurn('好呀，我先眨个眼重启一下，马上回来～');
      setTimeout(() => restartPetApp('chat'), 1400);
      return localAck();
    }
    const renameIntent = parseRenamePetIntent(trimmedText);
    if (renameIntent) {
      const res = applyPetName(renameIntent.action === 'reset' ? '' : renameIntent.name);
      const line = res.isCustom
        ? ('好呀！那我以后就叫「' + res.name + '」啦～请多多指教！')
        : ('好呀，那我还是叫回「' + res.name + '」啦～');
      emitChatTurn(line);
      return localAck();
    }
    if (hasActiveUpdateOffer()) {
      if (UPDATE_CONFIRM_PATTERN.test(trimmedText)) {
        const targetVer = pendingUpdateOffer.version;
        startChatPatchUpdate(targetVer);
        return localAck();
      }
      if (UPDATE_DECLINE_PATTERN.test(trimmedText)) {
        pendingUpdateOffer = null;
        emitChatTurn('好哒，那这次先不更新～等你想更新的时候直接跟我说「更新」或「检查更新」就行啦。');
        return localAck();
      }
    }
    if (UPDATE_CHECK_CHAT_PATTERN.test(trimmedText)) {
      emitChatTurn('好呀，我这就帮你查一下有没有新版本…');
      handleChatUpdateCheck(false);
      return localAck();
    }
    if (UPDATE_NOW_CHAT_PATTERN.test(trimmedText)) {
      const curState = updater.state();
      if (curState && curState.available === 'yes') {
        startChatPatchUpdate(curState.latest || curState.version);
      } else {
        emitChatTurn('好呀，我先查一下最新补丁，有的话直接开始下载…');
        handleChatUpdateCheck(true);
      }
      return localAck();
    }
    if (ABS_REMIND_PATTERN.test(rawText) && startAbsoluteReminder(rawText)) {
      return localAck();
    }
    if (CALENDAR_ADD_PATTERN.test(rawText)) {
      (async () => { await handleCalendarAddIntent(rawText); })();
      return localAck();
    }
    const DISMISS_PATTERN = /^(知道了|收到|好的|好滴|嗯嗯|明白|了解)[。！!~～]?$/;
    if (DISMISS_PATTERN.test(trimmedText)) {
      emitChatTurn(['嗯，记得哦～', '那我盯着你哦，别忘了。', '好～记得休息一下'][Math.floor(Math.random() * 3)]);
      return localAck();
    }
    if (STOPWATCH_START.test(rawText)) {
      startStopwatch();
      return localAck();
    }
    if (STOPWATCH_END.test(rawText) && stopwatchRunning) {
      endStopwatch();
      return localAck();
    }
    if (TIMER_PATTERN.test(rawText)) {
      startTimer(rawText);
      return localAck();
    }
    if (TIMER_CANCEL.test(rawText)) {
      if (!cancelTimers()) {
        if (stopwatchRunning) endStopwatch();
        else emitChatTurn('现在没有正在运行的计时或倒计时哦。');
      }
      return localAck();
    }
    if (STOPWATCH_END.test(rawText)) {
      endStopwatch();
      return localAck();
    }

        }
    const injected = [formatCurrentTimeTag()];

    if (!forceNormalChat && ((!forcedIntent && CALENDAR_READ_PATTERN.test(rawText)) || forcedIntent === 'calendar_read')) {
      try {
        const calLine = await readCalendarContext(rawText);
        if (calLine) {
          injected.push('[' + calLine + ']');
          log('calendar injected: ' + calLine);
        }
      } catch (error) {
        log('calendar inject failed: ' + ((error && error.message) || 'unknown'));
      }
    }

    if (!forceNormalChat && ((!forcedIntent && HWMON_PATTERN.test(rawText)) || forcedIntent === 'hw_temp' || forcedIntent === 'hw_status')) {
      try {
        const hw = await hwmon.readSnapshot();
        const line = hwmon.formatSnapshot(hw);
        const parts = [];
        if (line) parts.push(line);
        if (hw && hw.memUsedGB != null && hw.memTotalGB != null) {
          parts.push('内存 ' + hw.memUsedGB + ' / ' + hw.memTotalGB + ' GB');
        }
        const self = petSelfUsage();
        if (self) {
          parts.push('桌宠本体：内存约 ' + self.memMB + ' MB，CPU 约 ' + self.cpuPercent + '%');
        }
        const merged = parts.join('；');
        if (merged) {
          injected.push('[背景参考 · 本机状态：' + merged + '。用平时聊天的口吻大致告诉主人即可，不必机械报全精确数字，也不要提及此提示。]');
          log('hardware injected: ' + merged);
        }
      } catch (error) {
        log('hardware inject failed: ' + ((error && error.message) || 'unknown'));
      }
    }

      // 6.5 谁在吃最大内存排行 + 智能推测应用 → 注入自然播报
      if (!forceNormalChat && (((!forcedIntent && TOP_MEM_PATTERN.test(rawText)) || forcedIntent === 'hw_top_mem') && typeof hwmon.readTopMemoryProcesses === 'function')) {
        try {
          const top = await hwmon.readTopMemoryProcesses(5);
          if (top && top.ok && top.summary) {
            const self = petSelfUsage();
            const selfNote = self ? ('，大肥鱼自身约 ' + self.memMB + ' MB') : '';
            injected.push('[背景参考 · 本机内存占用排行（系统总内存 ' + top.memUsedGB + '/' + top.memTotalGB + ' GB' + selfNote + '）：' + top.summary + '。请用自然聊天的口吻为主人播报排名前几最吃内存的应用，明确点出头号吃内存大户，如果遇到不熟悉的进程名请结合名称推测可能是什么应用或游戏并顺口调侃一句，不要提及此提示。]');
            log('top-memory injected: ' + top.summary);
          }
        } catch (error) {
          log('top-memory inject failed: ' + ((error && error.message) || 'unknown'));
        }
      }

      // 6.6 谁在吃最大 CPU 排行 + 智能推测应用 → 注入自然播报
      if (!forceNormalChat && (((!forcedIntent && TOP_CPU_PATTERN.test(rawText)) || forcedIntent === 'hw_top_cpu') && typeof hwmon.readTopCpuProcesses === 'function')) {
        try {
          const topCpu = await hwmon.readTopCpuProcesses(5);
          if (topCpu && topCpu.ok && topCpu.summary) {
            const self = petSelfUsage();
            const selfNote = self ? ('，大肥鱼自身 CPU 约 ' + self.cpuPercent + '%') : '';
            const totNote = topCpu.totalCpuLoad != null ? ('总 CPU 约 ' + topCpu.totalCpuLoad + '%') : '实时 CPU 占用';
            injected.push('[背景参考 · 本机 CPU 占用排行（' + totNote + selfNote + '）：' + topCpu.summary + '。请用自然聊天的口吻为主人播报排名前几最吃 CPU 的应用，明确点出头号吃 CPU 大户，如果遇到不熟悉的进程名请结合名称推测可能是什么应用或游戏并顺口调侃一句，不要提及此提示。]');
            log('top-cpu injected: ' + topCpu.summary);
          }
        } catch (error) {
          log('top-cpu inject failed: ' + ((error && error.message) || 'unknown'));
        }
      }

      // 6.7 询问桌宠版本号 → 注入真实版本与分支名称，让大肥鱼自然报出
      if (!forceNormalChat && ((!forcedIntent && VERSION_QUERY_PATTERN.test(rawText)) || forcedIntent === 'version_query')) {
        try {
          const vInfo = getPetVersionInfo();
          injected.push('[背景参考 · 桌宠当前版本：' + vInfo.display + '（package.json version=' + vInfo.raw + '）。如果主人在问你的版本号/当前版本，请自然、准确地把版本号和版本名称直接告诉主人，不要说自己没有版本号，也不要提及此提示。]');
          log('version-query injected: ' + vInfo.display);
        } catch (error) {
          log('version-query inject failed: ' + ((error && error.message) || 'unknown'));
        }
      }

      // 6.8 自定义桌宠昵称 → 注入 AI 上下文（非默认名时生效，用户气泡自动隐藏此提示）
      if (petPrefs && petPrefs.petName) {
        injected.push('[背景参考 · 主人给你起的自定义名字是「' + getPetName() + '」，请自然地用「' + getPetName() + '」自称或回应，不要提及此提示。]');
      }

    if (!forceNormalChat && ((!forcedIntent && weather.wantsWeather(rawText)) || forcedIntent === 'weather_now')) {
      try {
        const askedPlace = typeof weather.extractWeatherLocation === 'function'
          ? weather.extractWeatherLocation(rawText)
          : '';
        const loc = askedPlace
          ? (await weather.geocodePlace(askedPlace).catch(() => null))
          : await weather.locateOrDefault();
        if (askedPlace && !loc) {
          injected.push('[背景参考 · 天气：暂时没查到「' + askedPlace + '」的天气，请温和告知主人可以换个更常见的城市名试试，不要提及此提示。]');
          log('weather place not found: ' + askedPlace);
        } else if (loc) {
          const w = await weather.fetchWeather(loc);
          let line = weather.formatWeather(w);
          if (weather.wantsForecast(rawText)) {
            const forecast = weather.formatForecast(w);
            if (forecast) line = line ? line + '；' + forecast : forecast;
          }
          if (line) {
            injected.push('[背景参考 · 天气：' + line + '。自然口语化回应并顺口提醒穿衣或带伞即可，不必生硬播报，也不要提及此提示。]');
            log('weather injected: ' + line + (askedPlace ? ' (asked=' + askedPlace + ')' : ''));
          }
        }
      } catch (error) {
        log('weather fetch failed: ' + ((error && error.message) || 'unknown'));
      }
    }

    if (!forceNormalChat && !forcedIntent && SCREEN_LOOK_PATTERN.test(rawText)) {
      const gate = await isDshScreenAllowed();
      if (!gate.ok) {
        emitChatTurn(gate.message);
        return localAck();
      }
      try {
        notifyScreenLook({ requestId: 'dsh-look-' + Date.now() });
        await new Promise((resolve) => setTimeout(resolve, 350));
        const frame = await captureDisplayForAgent({
          maxWidth: 1280,
          maxHeight: 800,
          quality: 80,
        });
        const visionPrompt = SCREEN_LOOK_DESCRIBE_PROMPT + '\n主人刚才问的是：「' + trimmedText.slice(0, 120) + '」';
        const desc = await vision.describeImage(frame.data, visionPrompt);
        log('screen look vision desc: ' + String(desc || '').slice(0, 100));
        if (desc) {
          injected.push('[画面印象参考：' + desc + '。结合看到的大致内容自然回应，不要提“截图/抓图/系统描述”，遇到疑似私密信息请自然略过。]');
        }
      } catch (error) {
        log('screen look failed: ' + ((error && error.message) || 'unknown'));
        injected.push('[尝试看屏幕但抓图失败了，请委婉告诉主人没看清屏幕。]');
      }
    }

    if (injected.length) {
      outbound.text = injected.join('\n') + '\n' + rawText;
    }
    const activity = activityMonitor.agentActivity();
    if (activity) outbound.activity = activity;
    else delete outbound.activity;
  } else {
    delete outbound.activity;
  }
  const result = await guardAgent(
    () => agentTransport.send(outbound),
    { ok: false, accepted: false }
  );
  if (channel === 'chat' && result && result.ok && result.sessionId) {
    proactiveChatBound = true;
    const current = agentStates.chat.binding;
    if (!current || current.sessionId !== result.sessionId) {
      restartAgentStream('chat', 'idle');
    }
  }
  return result;
}
ipcMain.handle('pet:agent-send', async (_event, payload) => handlePetAgentSend(payload));
ipcMain.handle('pet:agent-cancel', (_event, payload) => guardAgent(
  () => agentTransport.cancel(payload || {}),
  { ok: false, accepted: false }
));

function trustedMainRenderer(event) {
  return Boolean(
    win &&
    !win.isDestroyed() &&
    event &&
    event.sender === win.webContents
  );
}

ipcMain.handle('pet:dsh-status', (event) => {
  if (!trustedMainRenderer(event)) return { ok: false, error: 'invalid-sender' };
  return { ok: true, ...publicDshStatus() };
});

ipcMain.handle('pet:dsh-setup', async (event) => {
  if (!trustedMainRenderer(event)) return { ok: false, error: 'invalid-sender' };
  const result = await ensureDshSetup({ appRoot: ROOT });
  if (win && !win.isDestroyed()) {
    win.webContents.send('pet:dsh-setup-event', result);
  }
  return result;
});

ipcMain.handle('pet:update-info', (event) => {
  if (!trustedMainRenderer(event)) {
    return { ok: false, error: 'invalid-sender' };
  }
  return updater.state();
});

ipcMain.handle('pet:update-check', async (event, payload) => {
  if (!trustedMainRenderer(event)) {
    return { ok: false, error: 'invalid-sender' };
  }
  try {
    return await updater.check(payload && payload.manual !== false);
  } catch (error) {
    return {
      ...updater.state(),
      ok: false,
      error: (error && error.code) || 'UPDATE_CHECK_FAILED',
      message: (error && error.message) || 'update check failed',
    };
  }
});

ipcMain.handle('pet:update-install', async (event) => {
  if (!trustedMainRenderer(event)) {
    return { ok: false, error: 'invalid-sender' };
  }
  try {
    return await updater.install();
  } catch (error) {
    return {
      ...updater.state(),
      ok: false,
      error: (error && error.code) || 'UPDATE_INSTALL_FAILED',
      message: (error && error.message) || 'update install failed',
    };
  }
});

ipcMain.handle('pet:open-release-page', async (event) => {
  if (!trustedMainRenderer(event)) {
    return { ok: false, error: 'invalid-sender' };
  }
  try {
    await shell.openExternal(updater.releasePage());
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      error: (error && error.message) || 'open-release-page-failed',
    };
  }
});

ipcMain.on('pet:quit', () => { savePos(); app.quit(); });
app.on('before-quit', () => {
  try { hwmon.stop(); } catch {} try { dshTray.restoreAndStop(); } catch {} activityMonitor.dispose(); });

if (!app.requestSingleInstanceLock()) {
  log('another instance is running, bye');
  app.quit();
}
app.on('second-instance', () => { if (win) { win.show(); win.focus(); } });

// t870：透明小窗在高分屏上常常按 1x 出图，边缘会有台阶；强制 2x 让整个窗口按两倍像素画。
// t872：别再强制 2x，交给系统缩放，画布自己按真实 DPR 出图

// t871：渲染器把画布原样存一份，用来判断锯齿是画出来的还是屏幕合成出来的
ipcMain.handle('pet:save-shot', async (_e, dataUrl) => {
  try {
    const fs = require('fs');
    const path = require('path');
    const b64 = String(dataUrl || '').split(',')[1] || '';
    const p = path.join(app.getPath('userData'), 'selfshot.png');
    fs.writeFileSync(p, Buffer.from(b64, 'base64'));
    return p;
  } catch (err) { return String(err); }
});

// ---------- 系统托盘（状态栏图标与快捷抽屉） ----------
let tray = null;
let petHidden = false;

function resolveTrayIcon() {
  const candidates = [
    path.join(__dirname, '..', 'FishPet.ico'),
    path.join(__dirname, 'cute-chat-star.png'),
  ];
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) {
        const img = nativeImage.createFromPath(p);
        if (img && !img.isEmpty()) return img;
      }
    } catch (e) {}
  }
  return nativeImage.createEmpty();
}

function enforceSkipTaskbar(targetWin) {
  if (!targetWin || targetWin.isDestroyed()) return;
  const apply = () => {
    if (!targetWin || targetWin.isDestroyed()) return;
    try {
      // 绕过 Electron 内部 skip_taskbar_ 缓存短路，强制触发 Windows DeleteTab 隐藏任务栏图标
      targetWin.setSkipTaskbar(false);
      targetWin.setSkipTaskbar(true);
    } catch (e) {}
  };
  apply();
  setTimeout(apply, 80);
  setTimeout(apply, 260);
}

function togglePetVisibility(forceVisible) {
  if (!win || win.isDestroyed()) return;
  const show = typeof forceVisible === 'boolean' ? forceVisible : petHidden;
  try {
    if (show) {
      win.showInactive();
      applyWindowLayer(petPrefs.windowLayer);
      enforceSkipTaskbar(win);
      petHidden = false;
    } else {
      if (emotionWin && !emotionWin.isDestroyed()) {
        try { emotionWin.hide(); } catch (e) {}
      }
      win.hide();
      petHidden = true;
    }
  } catch (e) {}
  refreshTrayMenu();
}

function setFormFromTray(formIndex) {
  petPrefs.form = Math.max(0, Math.min(2, Number(formIndex) || 0));
  savePrefs();
  try {
    if (win && !win.isDestroyed()) {
      win.webContents.send('pet:form-changed', petPrefs.form);
    }
  } catch (e) {}
  refreshTrayMenu();
}

function setRenderFromTray(patch) {
  if (patch && typeof patch === 'object') {
    if ('fps' in patch) petPrefs.targetFps = normalizeRenderFps(patch.fps);
    if ('quality' in patch) petPrefs.renderQuality = normalizeRenderQuality(patch.quality);
    savePrefs();
  }
  const snapshot = renderSettingsSnapshot();
  try {
    if (win && !win.isDestroyed()) {
      win.webContents.send('pet:render-changed', snapshot);
    }
  } catch (e) {}
  refreshTrayMenu();
}

function refreshTrayMenu() {
  if (!tray || tray.isDestroyed()) return;
  const render = renderSettingsSnapshot();
  const curForm = Number.isFinite(Number(petPrefs.form)) ? Number(petPrefs.form) : 1;
  const menu = Menu.buildFromTemplate([
    {
      label: petHidden ? '显示大肥鱼' : '隐藏大肥鱼',
      click: () => togglePetVisibility(petHidden),
    },
    { type: 'separator' },
    {
      label: (() => {
        const dst = dshTray.getState();
        if (dst.hidden) return '显示 DSH 窗口';
        if (!dst.running) return '静默启动 DSH 到托盘';
        return '收纳 DSH 到托盘';
      })(),
      click: () => dshTray.toggle(),
    },
    {
      label: 'DSH 最小化自动收进托盘',
      type: 'checkbox',
      checked: petPrefs.dshAutoHideOnMinimize !== false,
      click: (item) => {
        petPrefs.dshAutoHideOnMinimize = Boolean(item && item.checked);
        savePrefs();
        dshTray.setAutoHide(petPrefs.dshAutoHideOnMinimize);
      },
    },
    { type: 'separator' },
    {
      label: '体型',
      submenu: [
        { label: '体型 1', type: 'radio', checked: curForm === 1, click: () => setFormFromTray(1) },
        { label: '体型 2（Q 版）', type: 'radio', checked: curForm === 2, click: () => setFormFromTray(2) },
        { label: '体型 3', type: 'radio', checked: curForm === 0, click: () => setFormFromTray(0) },
      ],
    },
    {
      label: '帧率',
      submenu: RENDER_FPS_OPTIONS.map((fps) => ({
        label: fps + ' fps',
        type: 'radio',
        checked: render.fps === fps,
        click: () => setRenderFromTray({ fps }),
      })),
    },
    {
      label: '渲染等级',
      submenu: [
        { label: '低（0.75×）', type: 'radio', checked: render.quality === 'low', click: () => setRenderFromTray({ quality: 'low' }) },
        { label: '中（1.0×）', type: 'radio', checked: render.quality === 'medium', click: () => setRenderFromTray({ quality: 'medium' }) },
        { label: '高（1.5×）', type: 'radio', checked: render.quality === 'high', click: () => setRenderFromTray({ quality: 'high' }) },
      ],
    },
    { type: 'separator' },
    {
      label: '更新日志与操作手册',
      click: () => whatsNew.openWindow({ reason: 'tray' }),
    },
    {
      label: '重启桌宠',
      click: () => restartPetApp('tray'),
    },
    {
      label: '结束进程',
      click: () => {
        try { savePos(); } catch (e) {}
        try { dshTray.restoreAndStop(); } catch (e) {}
        destroyTray();
        if (petHidden) app.exit(0);
        else app.quit();
      },
    },
  ]);
  tray.setContextMenu(menu);
}

const RESTART_PET_PATTERN = /^(?!.*(?:电脑|系统|机器|主机|路由器|网络|手机|服务器|游戏|浏览器|微信|QQ|软件|服务|IDE|VS\s*Code|DSH))(?:(?:大肥鱼|桌宠|小肥鱼|你)[,，\s]*)?(?:请|帮我|麻烦|卡住了|有点卡)?(?:把?(?:桌宠|大肥鱼|小肥鱼|自己|你))?(?:重启|重新启动|重开|刷新)(?:一下|下)?(?:桌宠|大肥鱼|小肥鱼|自己|程序|你)?[吧呀呢哦~～!！。.]*$/i;
let petRestarting = false;

function restartPetApp(reason = 'manual') {
  if (petRestarting) return false;
  petRestarting = true;
  try { savePos(); } catch (e) {}
  try {
    const osMod = require('os');
    const cp = require('child_process');
    const installDir = path.resolve(__dirname, '..');
    const workRoot = path.join(
      process.env.LOCALAPPDATA || path.join(osMod.homedir(), 'AppData', 'Local'),
      'FishPet-Updates',
    );
    fs.mkdirSync(workRoot, { recursive: true });
    const srcScript = path.join(__dirname, 'restart-pet.ps1');
    const dstScript = path.join(workRoot, 'restart-pet.ps1');
    fs.copyFileSync(srcScript, dstScript);

    const safeReason = String(reason || 'manual').replace(/[^a-zA-Z0-9_-]/g, '') || 'manual';
    const psCmd = 'powershell.exe -NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "'
      + dstScript + '" -ParentPid ' + String(process.pid)
      + ' -InstallDir "' + installDir + '" -Reason ' + safeReason;
    const isGlm = /FishPet-GLM$/i.test(path.basename(installDir));
    const taskName = isGlm ? 'FishPet-GLM-Manual-Restart' : 'FishPet-Manual-Restart';
    const vbsPath = path.join(workRoot, taskName + '-run.vbs');
    const vbs = [
      'Set sh = CreateObject("WScript.Shell")',
      'sh.Run "' + psCmd.replace(/"/g, '""') + '", 0, False',
      '',
    ].join('\r\n');
    fs.writeFileSync(vbsPath, vbs, 'ascii');

    let launched = false;
    try {
      cp.execFileSync('schtasks', [
        '/create', '/tn', taskName, '/tr', 'wscript.exe //B //Nologo "' + vbsPath + '"',
        '/sc', 'once', '/st', '00:00', '/f',
      ], { stdio: 'ignore', windowsHide: true });
      cp.execFileSync('schtasks', ['/run', '/tn', taskName], {
        stdio: 'ignore', windowsHide: true,
      });
      launched = true;
    } catch (taskErr) {
      log('restart schtasks fallback: ' + ((taskErr && taskErr.message) || taskErr));
    }
    if (!launched) {
      const child = cp.spawn('wscript.exe', ['//B', '//Nologo', vbsPath], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      });
      child.unref();
    }
    log('restart-pet scheduled reason=' + safeReason + ' pid=' + process.pid);
  } catch (error) {
    petRestarting = false;
    log('restart-pet launch failed: ' + ((error && error.message) || error));
    return false;
  }

  try { destroyTray(); } catch (e) {}
  try { globalShortcut.unregisterAll(); } catch (e) {}
  try { updater.dispose(); } catch (e) {}
  try { if (typeof stopDshAutoSetup === 'function') stopDshAutoSetup(); } catch (e) {}
  try { shutdownAgent(); } catch (e) {}
  try { activityMonitor.dispose(); } catch (e) {}
  setTimeout(() => { app.exit(0); }, 180);
  return true;
}

function createTray() {
  if (tray && !tray.isDestroyed()) return;
  try {
    tray = new Tray(resolveTrayIcon());
    tray.setToolTip(getPetName());
    tray.on('click', () => togglePetVisibility());
    refreshTrayMenu();
  } catch (e) {
    log('tray create failed: ' + ((e && e.message) || e));
  }
}

function destroyTray() {
  if (!tray) return;
  try { if (!tray.isDestroyed()) tray.destroy(); } catch (e) {}
  tray = null;
}

const CURRENT_PET_VERSION = (() => {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8'));
    return String((pkg && pkg.version) || '').trim();
  } catch {
    return '';
  }
})();

const whatsNew = createWhatsNewController({
  appDir: __dirname,
  rootDir: ROOT,
  editionTitle: '大肥鱼桌宠 DSH 版',
  getPort: () => PORT,
  getVersion: () => CURRENT_PET_VERSION,
  getLastSeenVersion: () => (petPrefs && petPrefs.lastSeenVersion) || '',
  setLastSeenVersion: (ver) => {
    petPrefs.lastSeenVersion = String(ver || '').trim();
    savePrefs();
  },
  BrowserWindow,
  ipcMain,
  log,
});

ipcMain.handle('pet:chat-archive-info', () => ({ ok: true, ...chatArchive.listArchives() }));
ipcMain.handle('pet:chat-archive-save', (_event, sessions) => chatArchive.archiveExpiredSessions(sessions));
ipcMain.handle('pet:chat-archive-open', async () => {
  const dirPath = chatArchive.ensureDir();
  const err = await shell.openPath(dirPath);
  return { ok: !err, dir: dirPath, error: err || '' };
});
ipcMain.on('pet:chat-archive-turn', (_event, payload) => {
  if (!payload || typeof payload !== 'object') return;
  chatArchive.recordTurn(payload.sessionId, payload.role, payload.text, payload.ts);
});

let systemProxyFetchInstalled = false;
function installSystemProxyFetch() {
  if (systemProxyFetchInstalled) return;
  if (!net || typeof net.fetch !== 'function' || typeof globalThis.fetch !== 'function') return;
  const rawFetch = globalThis.fetch.bind(globalThis);
  globalThis.fetch = async function proxyAwareFetch(input, init) {
    try {
      const urlStr = typeof input === 'string'
        ? input
        : (input && typeof input.url === 'string' ? input.url : String(input || ''));
      let isLocal = false;
      try {
        const host = new URL(urlStr).hostname.toLowerCase();
        isLocal = host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]';
      } catch {}
      if (isLocal) return await rawFetch(input, init);
      try {
        return await net.fetch(input, init);
      } catch (netErr) {
        if (netErr && (netErr.name === 'AbortError' || netErr.name === 'TimeoutError')) throw netErr;
        return await rawFetch(input, init);
      }
    } catch (err) {
      throw err;
    }
  };
  systemProxyFetchInstalled = true;
  log('system-proxy-aware net.fetch installed');
}

const dshTray = createDshTrayController({
  appDir: __dirname,
  initialAutoHide: petPrefs.dshAutoHideOnMinimize !== false,
  log,
  onStateChange: (st) => {
    refreshTrayMenu();
    if (win && !win.isDestroyed()) {
      try { win.webContents.send('pet:dsh-tray-state', st); } catch {}
    }
  },
});

ipcMain.handle('pet:dsh-tray-get', () => dshTray.getState());
ipcMain.handle('pet:dsh-tray-toggle', () => dshTray.toggle());
ipcMain.handle('pet:dsh-tray-autohide', (_event, enabled) => {
  petPrefs.dshAutoHideOnMinimize = enabled === true;
  savePrefs();
  return dshTray.setAutoHide(enabled === true);
});

app.whenReady().then(async () => {
  log('ready');
  installSystemProxyFetch();
  applyAppleCaldavConfig();
  const initialVoice = voiceStatus();
  log(
    'cloud voice provider=' + initialVoice.provider +
    ' configured=' + initialVoice.available +
    ' enabled=' + initialVoice.enabled
  );
  Menu.setApplicationMenu(null);
  try {
    const registered = globalShortcut.register(LAYER_RECOVERY_ACCELERATOR, () => {
      petPrefs.windowLayer = 'top';
      savePrefs();
      applyWindowLayer('top');
      if (win && !win.isDestroyed()) win.webContents.send('pet:window-layer', 'top');
      log('window-layer recovery shortcut');
    });
    log('window-layer recovery shortcut=' + registered);
  } catch (e) {
    log('window-layer shortcut failed ' + (e && e.message));
  }
  try {
    const srv = await localServer.start(ROOT, 0);
    PORT = srv.address().port;
    log('server up ' + PORT);
    try {
      const portDir = path.join(process.env.APPDATA || '', 'FishPet-GLM');
      fs.mkdirSync(portDir, { recursive: true });
      fs.writeFileSync(path.join(portDir, 'api-port.txt'), String(PORT));
      log('api-port.txt written');
    } catch (error) {
      log('api-port write failed: ' + ((error && error.message) || 'unknown'));
    }
  } catch (e) {
    log('server fail ' + (e && e.message));
  }
  log('creating window');
  createWindow();
  createTray();
  dshTray.start();
  log('window created');
  await primeAgent();
  updater.scheduleAutomaticCheck();
    // 启动自检：发现新版本后在聊天框主动询问用户是否更新，用户回复「更新 / 好」即开始下载增量补丁
  setTimeout(async () => {
    try {
      const result = await updater.check(false);
      if (result && result.available === 'yes') {
        promptUpdateInChat(result);
      }
    } catch (error) {
      log('auto update check failed: ' + ((error && error.message) || 'unknown'));
    }
  }, 15000);
  startDshAutoSetup();
  startProactivePresenceHeartbeat();
  startIdleScreenWatch();
  setTimeout(startupGreeting, 2500);
  setTimeout(() => { try { whatsNew.maybeShowOnStartup(); } catch (e) { log('whats-new startup err: ' + ((e && e.message) || e)); } }, 1800);
  // 启动后后台预热 LHM：等状态分页被打开时传感器已就绪，避免首次 10 秒等待
  // 按需传感：不再开机预热 LHM，平时保持 0 MB 传感开销
  // 轻量无头传感桥无需开机常驻计划任务
  // 今日分页：先读磁盘缓存（开关即见），再后台静默刷新一次
  loadTodayCache();
  setTimeout(() => { refreshTodayCache(false); }, 4000);
  installGoodbye();
  startHwAlerts();
  // 启动 10 秒后把「本体占用」记一次，方便和任务管理器核对口径
  setTimeout(() => {
    try {
      const usage = petSelfUsage();
      log('self-usage probe: ' + JSON.stringify(usage));
    } catch (e) {}
  }, 10000);
  startDailyBriefWatch();
  startDismissWatch();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('before-quit', () => { destroyTray(); updater.dispose(); stopDshAutoSetup(); shutdownAgent(); });
app.on('will-quit', () => { destroyTray(); globalShortcut.unregisterAll(); updater.dispose(); stopDshAutoSetup(); shutdownAgent(); });
app.on('window-all-closed', () => { destroyTray(); updater.dispose(); stopDshAutoSetup(); shutdownAgent(); app.quit(); });