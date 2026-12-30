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
const { shouldWebSearch, quickWebSearch, formatWebSearchContext } = require('./web_search');
const routePlanner = require('./route_planner');
const { createVoiceTts } = require('./voice_tts');
const { createMobileNotifier } = require('./mobile_notify');
const { createTelegramBotExt } = require('./telegram_bot_ext');
const docScanner = require('./doc_scanner');
const { createMailParcelManager, parseMailParcelChatIntent } = require('./mail_parcel_manager');
const { createExpenseLedger, parseExpenseLedgerChatIntent } = require('./expense_ledger');
const { createPriceWatch, parsePriceWatchChatIntent } = require('./price_watch');
const { createReminderCenter, parseReminderText, formatHm, formatReminderWhen, reminderQueryReply, matchReminderAckReply, buildRecentReminderContext } = require('./reminder_center');
const { createGameCalendarService } = require('./game_calendar');
const { createSlgTrackerService } = require('./slg_tracker');
const { createGameDailyTracker } = require('./game_daily_tracker');
const { createHealthFitnessTracker } = require('./health_fitness_tracker');
const { createUnifiedContextDb } = require('./unified_context_db');
const { createQqPetSyncClient } = require('./qq_pet_sync');
const { createBackupVault } = require('./backup_vault');
const { createRollbackManager } = require('./rollback_manager');
const { createMegaBackupClient } = require('./mega_backup');
const { createUpdater } = require('./updater');
const publicDshStatus = () => ({ dshInstalled: false, dshProfileFound: false, dshPluginInstalled: false, dshNeedsSetup: false, dshSetupState: 'deepseek-direct' });
const ensureDshSetup = async () => ({ ok: true, action: 'deepseek-direct' });
const weather = require('./weather');
const aiService = require('./ai_service');
const { createAssociativeBrain } = require('./associative_brain');
const vision = require('./vision');
try {
  aiService.configure({
    userDataDir: app.getPath('userData'),
    lowBalanceFloor: 1.5,
    getDeepSeekCredentials: () => {
      try {
        if (typeof decryptDeepSeekKey === 'function' && typeof deepSeekVaultState !== 'undefined' && deepSeekVaultState) {
          const k = decryptDeepSeekKey(deepSeekVaultState);
          if (k) {
            return {
              apiKey: k,
              endpoint: deepSeekVaultState.endpoint || DEFAULT_DS_ENDPOINT,
              model: deepSeekVaultState.model || DEFAULT_DS_MODEL,
            };
          }
        }
      } catch {}
      return null;
    },
  });
  global.fishPetAi = aiService;
} catch {}
const calendar = require('./calendar');
const { createChatArchiveManager } = require('./chat_archive');
const { createWhatsNewController } = require('./whats_new');
const hwmon = require('./hwmon');
const { createHwConfigStore } = require('./hw_config');
function ensureRunAsAdminCompat() {
  if (process.platform !== 'win32') return;
  if (process.env.FISHPET_NO_RUNASADMIN === '1' || process.env.FISHPET_DRYRUN === '1') return;
  const exe = String(process.execPath || '');
  if (!/electron\.exe$/i.test(exe)) return;
  try {
    const { execFile } = require('child_process');
    execFile('reg.exe', [
      'add',
      'HKCU\\Software\\Microsoft\\Windows NT\\CurrentVersion\\AppCompatFlags\\Layers',
      '/v', exe,
      '/t', 'REG_SZ',
      '/d', '~ RUNASADMIN',
      '/f',
    ], { windowsHide: true, timeout: 4000 }, () => {});
  } catch {}
}
ensureRunAsAdminCompat();
let createUacWatcher = null;
try { ({ createUacWatcher } = require('./uac_watcher')); } catch { createUacWatcher = null; }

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
const NOTIFY_CONFIG_FILE = path.join(app.getPath('userData'), 'pet-notify.json');
const REMINDERS_FILE = path.join(app.getPath('userData'), 'pet-reminders.json');
const BACKUP_VAULT_DIR = fs.existsSync('F:\\DSH')
  ? 'F:\\DSH\\FishPet-Vault'
  : fs.existsSync('E:\\DSH')
    ? 'E:\\DSH\\FishPet-Vault'
    : path.join(app.getPath('documents'), 'FishPet-Vault');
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
      mapProvider: routePlanner.normalizeProviderId(j.mapProvider || 'google'),
      lastSeenVersion: String(j.lastSeenVersion || '').trim(),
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
      mapProvider: 'google',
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
    calendar.appleCaldav.log = log;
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
      dataDir: app.getPath('userData'),
      getActivity: () => (typeof activityMonitor !== 'undefined' && activityMonitor ? activityMonitor.agentActivity() : null),
      glm: config.glm,
      log: (line) => log('agent ' + line),
    });
  } catch (error) {
    log('deepseek transport init failed: ' + (error && error.message));
    return new AgentTransport({ dataDir: app.getPath('userData') });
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
    if (!win || win.isDestroyed()) return;
    try {
      win.webContents.send('pet:update-event', event);
    } catch (error) {
      log('update event send failed ' + ((error && error.message) || 'unknown'));
    }
  },
  relaunch: () => { app.relaunch(); app.quit(); },
  beforeApply: async () => {
    try { if (typeof activityMonitor !== 'undefined' && activityMonitor) activityMonitor.setEnabled(false); } catch {}
    try { if (typeof hwmon !== 'undefined' && hwmon && typeof hwmon.stop === 'function') hwmon.stop(); } catch {}
    await new Promise((r) => setTimeout(r, 250));
  },
  onApplyFailed: () => {
    try {
      if (typeof activityMonitor !== 'undefined' && activityMonitor && petPrefs && petPrefs.activityAwareness !== false) {
        activityMonitor.setEnabled(true);
      }
    } catch {}
  },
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
  if (name === 'work' && /^(completed|done|failed|error|approval)$/i.test(String(notify.notifyKind || ''))) {
    const kind = String(notify.notifyKind || '').toLowerCase();
    if (kind !== 'approval') {
      return;
    }
    const workTitle = getWorkBindingTitle();
    if (!canTelegramReceiveChannel('work')) {
      enqueueHeldMessage({
        channel: 'work',
        kind: 'work_approval',
        at: Date.now(),
        title: workTitle,
        body: `【${workTitle}】有一项操作需要你确认`,
      });
      return;
    }
    pushMobileNotification({
      event: 'workDone',
      title: '大肥鱼 · 主工作区通知',
      body: `【${workTitle}】有一项操作需要你确认`,
      priority: 'urgent',
    });
  }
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

let recentChatContext = [];
let pendingUserChatTurn = null;
let lastKnownIcloudEvents = [];
const executedCalActions = new Set();

function rememberIcloudEvents(events) {
  const list = (Array.isArray(events) ? events : []).filter((e) => e && e.source === 'icloud' && e.eventUrl);
  if (list.length) lastKnownIcloudEvents = list.slice(0, 20);
}

async function ensureKnownIcloudEvents() {
  if (lastKnownIcloudEvents.length) return lastKnownIcloudEvents;
  if (!calendar.appleCaldav || !calendar.appleCaldav.isConfigured()) return [];
  try {
    const now = new Date();
    const end30 = new Date(now.getTime() + 29 * 24 * 60 * 60 * 1000);
    const evs = await calendar.readRange(now, end30);
    rememberIcloudEvents(evs);
  } catch {}
  return lastKnownIcloudEvents;
}

function parseCalTagAttrs(rawAttrs) {
  const norm = String(rawAttrs || '')
    .replace(/[“”„‟＂]/g, '"')
    .replace(/[‘’‚‛＇]/g, "'")
    .replace(/＝/g, '=');
  const attrs = {};
  const re = /([a-zA-Z_]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s\]]+))/g;
  let m;
  while ((m = re.exec(norm)) !== null) {
    const rawVal = m[2] !== undefined ? m[2] : (m[3] !== undefined ? m[3] : m[4]);
    attrs[m[1].toLowerCase()] = String(rawVal || '').replace(/^["'“”‘’]+|["'“”‘’]+$/g, '').trim();
  }
  return attrs;
}

function parseLocalDateTimeStr(str, fallbackBaseDate) {
  const s = String(str || '').trim();
  if (!s) return null;
  let m = s.match(/^(\d{4})[-\/](\d{1,2})[-\/](\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
  if (m) {
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4] || 0), Number(m[5] || 0), Number(m[6] || 0), 0);
    return Number.isFinite(d.getTime()) ? d : null;
  }
  const base = (fallbackBaseDate instanceof Date && Number.isFinite(fallbackBaseDate.getTime())) ? fallbackBaseDate : new Date();
  m = s.match(/^(\d{1,2})[-\/](\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
  if (m) {
    const d = new Date(base.getFullYear(), Number(m[1]) - 1, Number(m[2]), Number(m[3] || 0), Number(m[4] || 0), Number(m[5] || 0), 0);
    return Number.isFinite(d.getTime()) ? d : null;
  }
  m = s.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (m) {
    const d = new Date(base.getFullYear(), base.getMonth(), base.getDate(), Number(m[1]), Number(m[2]), Number(m[3] || 0), 0);
    return Number.isFinite(d.getTime()) ? d : null;
  }
  return null;
}

function extractFirstHttpUrl(text) {
  const m = String(text || '').match(/https?:\/\/[^\s<>"'\]）)」』]+/i);
  if (!m) return '';
  return m[0].replace(/[.,;!?，。！？；：]+$/g, '');
}

function getDefaultMapProviderId() {
  return routePlanner.normalizeProviderId((petPrefs && petPrefs.mapProvider) || 'google');
}

function resolveRouteUrlForAction({ attrs = {}, rawNotes = '', proseUrl = '', proseText = '', targetUrl = '', startDate = null, endDate = null }) {
  const preferredProvider = routePlanner.normalizeProviderId(attrs.map || attrs.provider || getDefaultMapProviderId());
  const rawOrigin = String(attrs.origin || attrs.from || '').trim();
  const rawDest = String(attrs.destination || attrs.dest || attrs.to || '').trim();
  const explicitArrive = parseLocalDateTimeStr(attrs.arrive_by || attrs.arrive || attrs.arrival, startDate || endDate);
  const explicitDepart = parseLocalDateTimeStr(attrs.depart_at || attrs.depart || attrs.time, startDate);
  const explicitMode = String(attrs.time_mode || attrs.timemode || '').trim();
  const timeMode = explicitMode
    ? routePlanner.normalizeTimeMode(explicitMode)
    : (explicitArrive ? 'arrive' : routePlanner.detectTimeModeFromText(rawNotes + ' ' + proseText));
  const travelMode = routePlanner.normalizeTravelMode(attrs.travel_mode || attrs.travelmode || attrs.mode || 'transit');
  const targetTime = timeMode === 'arrive'
    ? (explicitArrive || endDate || startDate || new Date())
    : (explicitDepart || startDate || new Date());

  const rawExtractedUrl = extractFirstHttpUrl(attrs.url) || extractFirstHttpUrl(rawNotes) || proseUrl || String(targetUrl || '').trim();
  if (rawOrigin && rawDest) {
    const built = routePlanner.buildRoutePlanUrl({
      provider: preferredProvider,
      origin: rawOrigin,
      destination: rawDest,
      time: targetTime,
      timeMode,
      travelMode,
    });
    if (built && built.ok) return { ...built, rawExtractedUrl };
  }
  if (rawExtractedUrl) {
    const up = routePlanner.upgradeRouteUrl(rawExtractedUrl, {
      preferredProvider: attrs.map || attrs.provider ? preferredProvider : undefined,
      departureTime: startDate || explicitDepart,
      arrivalTime: explicitArrive || (timeMode === 'arrive' ? (endDate || startDate) : null),
      timeMode,
      travelMode: (attrs.travel_mode || attrs.travelmode || attrs.mode) ? travelMode : undefined,
    });
    return { ...up, rawExtractedUrl };
  }
  return { ok: false, url: '', rawExtractedUrl: '' };
}

function guardFutureCalendarDates(startDate, endDate, rawTextContext = '') {
  if (!startDate || typeof startDate.getTime !== 'function' || !Number.isFinite(startDate.getTime())) {
    return { start: startDate, end: endDate, correctedYear: false };
  }
  const now = new Date();
  const pastThreshold = now.getTime() - 14 * 24 * 60 * 60 * 1000;
  // 若模型误写往年（如 2026 年误写 2025-12-10），且用户未明确要求往年，则自动纠偏到最近的未来年份
  if (startDate.getTime() < pastThreshold && !new RegExp(`\\b${startDate.getFullYear()}\\b`).test(String(rawTextContext || ''))) {
    const durMs = (endDate && typeof endDate.getTime === 'function' && Number.isFinite(endDate.getTime()))
      ? Math.max(15 * 60000, endDate.getTime() - startDate.getTime())
      : 30 * 60000;
    const oldYear = startDate.getFullYear();
    let cand = new Date(now.getFullYear(), startDate.getMonth(), startDate.getDate(), startDate.getHours(), startDate.getMinutes(), startDate.getSeconds(), 0);
    if (cand.getTime() < pastThreshold) {
      cand = new Date(now.getFullYear() + 1, startDate.getMonth(), startDate.getDate(), startDate.getHours(), startDate.getMinutes(), startDate.getSeconds(), 0);
    }
    log(`cal-action year-autocorrect ${oldYear} -> ${cand.getFullYear()}`);
    return { start: cand, end: new Date(cand.getTime() + durMs), correctedYear: true };
  }
  return { start: startDate, end: endDate, correctedYear: false };
}

async function executeAssistantCalendarTags(rawText, turnKey = '') {
  const src = String(rawText || '');
  const tagRe = /\[\[(CAL_UPDATE|CAL_DELETE|CAL_CREATE|ROUTE_PLAN|LEDGER_ADD|REMIND_ADD|MAIL_ARCHIVE_EXEC)\b([^\]]*)\]\]/gi;
  const matches = [...src.matchAll(tagRe)];
  if (!matches.length) return false;
  const proseWithoutTags = src.replace(tagRe, ' ');
  const proseUrl = extractFirstHttpUrl(proseWithoutTags);
  const lastUserTurn = recentChatContext.slice().reverse().find((t) => t && t.role === 'user');
  const userPromptText = lastUserTurn ? String(lastUserTurn.text || '') : '';
  const hasCalAction = matches.some((m) => m[1].toUpperCase().startsWith('CAL_'));
  if (hasCalAction) {
    if (!calendar.appleCaldav || !calendar.appleCaldav.isConfigured()) {
      emitChatTurn('⚠️ Apple iCloud 日历当前未连接，无法写入修改。');
      return true;
    }
    await ensureKnownIcloudEvents();
  }
  const notices = [];
  for (const m of matches) {
    const rawTag = m[1].toUpperCase();
    const action = rawTag.startsWith('CAL_') ? rawTag.slice(4) : rawTag;
    const attrs = parseCalTagAttrs(m[2]);
    const dedupKey = `${turnKey}|${action}|${JSON.stringify(attrs)}`;
    if (executedCalActions.has(dedupKey)) continue;
    executedCalActions.add(dedupKey);
    if (executedCalActions.size > 40) executedCalActions.clear();
    log('cal-action executing ' + action + ' ' + JSON.stringify(attrs));
    try {
      if (action === 'LEDGER_ADD') {
        if (typeof expenseLedger !== 'undefined' && expenseLedger) {
          const bank = /smbc|三井/i.test(String(attrs.bank || '')) ? 'smbc' : 'mufg';
          const dir = String(attrs.dir || '-1').trim() === '1' || /收入|入账|退款/i.test(String(attrs.dir || '')) ? 1 : -1;
          const amount = Number(String(attrs.amount || '').replace(/[^\d.]/g, ''));
          const merchant = String(attrs.merchant || attrs.title || attrs.note || '消费').trim();
          if (amount > 0) {
            const r = expenseLedger.addEntry({ bank, dir, amount, merchant, date: attrs.date || undefined, source: 'ai-tag' });
            if (r && r.ok) notices.push(`✅ 已写入 ${bank.toUpperCase()} 账本：${dir > 0 ? '+' : '-'}¥${amount.toLocaleString()}｜${merchant}`);
            else notices.push(`⚠️ 记账失败：${(r && r.error) || '参数异常'}`);
          }
        }
        continue;
      }
      if (action === 'REMIND_ADD') {
        const label = String(attrs.label || attrs.title || '').trim();
        const dt = parseLocalDateTimeStr(attrs.time || attrs.at || attrs.start);
        if (label && dt && !isNaN(dt.getTime())) {
          const item = reminderCenter.add({
            at: dt.getTime(),
            label,
            repeat: attrs.repeat === 'daily' ? 'daily' : 'none',
            urgent: /^(?:true|1|yes)$/i.test(String(attrs.urgent || '')),
            source: 'ai-tag',
          });
          if (item) {
            syncReminderToAppleCalendar(item).catch(() => {});
            notices.push(`⏰ 已设好提醒：${formatReminderWhen(item)}「${item.label}」`);
          }
        }
        continue;
      }
      if (action === 'MAIL_ARCHIVE_EXEC') {
        if (typeof mailParcel !== 'undefined' && mailParcel && typeof mailParcel.executeArchivePlan === 'function') {
          const pid = String(attrs.plan_id || attrs.planId || '').trim();
          if (pid) {
            const r = await mailParcel.executeArchivePlan(pid);
            notices.push(r && r.ok
              ? `✅ 已执行邮箱安全归档（移动 ${r.totalMoved || r.moved || 0} 封，0 删信）`
              : `⚠️ 执行归档失败：${(r && r.error) || '归档预览已过期，可重新扫一次邮箱'}`);
          }
        }
        continue;
      }
      if (action === 'ROUTE_PLAN') {
        const refRaw = parseLocalDateTimeStr(attrs.time || attrs.start || attrs.depart_at || attrs.arrive_by);
        const refDate = guardFutureCalendarDates(refRaw, null, userPromptText).start;
        const routeInfo = resolveRouteUrlForAction({
          attrs,
          rawNotes: '',
          proseUrl,
          proseText: proseWithoutTags,
          startDate: refDate,
          endDate: refDate,
        });
        if (routeInfo && routeInfo.ok && routeInfo.url) {
          const routeTitle = routeInfo.origin && routeInfo.destination
            ? `${routeInfo.origin} → ${routeInfo.destination}`
            : '规划路线';
          const label = `${routeInfo.providerName || 'Google Maps'} 规划路线：${routeTitle}${routeInfo.timeLabel ? `（${routeInfo.timeLabel}）` : ''}`;
          notices.push(`🗺️ [${label}](<${routeInfo.url}>)`);
        }
        continue;
      }
      if (action === 'UPDATE') {
        const idx = Number(attrs.idx || attrs.index || 1) - 1;
        let target = (idx >= 0 && idx < lastKnownIcloudEvents.length) ? lastKnownIcloudEvents[idx] : lastKnownIcloudEvents[0];
        if (!target) {
          calendar.appleCaldav.clearCache();
          await ensureKnownIcloudEvents();
          target = (idx >= 0 && idx < lastKnownIcloudEvents.length) ? lastKnownIcloudEvents[idx] : lastKnownIcloudEvents[0];
        }
        if (!target || !target.eventUrl) {
          notices.push('⚠️ 没找到要修改的 iCloud 日程条目。');
          continue;
        }
        const oldStart = Number.isFinite(target.startMs) ? new Date(target.startMs) : parseLocalDateTimeStr(target.start);
        const oldEnd = Number.isFinite(target.endMs) ? new Date(target.endMs) : (oldStart ? new Date(oldStart.getTime() + 30 * 60000) : null);
        const durMs = (oldStart && oldEnd) ? Math.max(15 * 60000, oldEnd.getTime() - oldStart.getTime()) : 30 * 60000;
        const rawNewStart = parseLocalDateTimeStr(attrs.start, oldStart) || oldStart;
        const rawNewEnd = parseLocalDateTimeStr(attrs.end, rawNewStart || oldStart) || (rawNewStart ? new Date(rawNewStart.getTime() + durMs) : oldEnd);
        const guarded = guardFutureCalendarDates(rawNewStart, rawNewEnd, userPromptText);
        const newStart = guarded.start;
        const newEnd = guarded.end;
        const newSubject = String(attrs.subject || attrs.title || target.subject || '').trim() || target.subject;
        const rawNotes = String(attrs.notes || attrs.desc || attrs.description || '').replace(/\\n/g, '\n').trim();
        const routeInfo = resolveRouteUrlForAction({
          attrs,
          rawNotes,
          proseUrl,
          proseText: proseWithoutTags,
          targetUrl: target.url,
          startDate: newStart,
          endDate: newEnd,
        });
        const upgradedUrl = (routeInfo && routeInfo.url) || '';
        const rawExtractedUrl = (routeInfo && routeInfo.rawExtractedUrl) || '';
        const providerName = (routeInfo && routeInfo.providerName) || 'Google Maps';
        const timeLabel = (routeInfo && routeInfo.timeLabel) || (calendar.formatDate(newStart).slice(5) + ' ' + calendar.formatTime(newStart) + ' 出发');
        let finalNotes = rawNotes || String(target.notes || '').trim();
        if (upgradedUrl && rawExtractedUrl && finalNotes.includes(rawExtractedUrl)) {
          finalNotes = finalNotes.split(rawExtractedUrl).join(upgradedUrl);
        }
        if (!finalNotes) {
          finalNotes = upgradedUrl ? (`${providerName} 规划路线（${timeLabel}）：\n` + upgradedUrl) : '由大肥鱼同步修改';
        }
        const finalLocation = String(attrs.location || target.location || '').trim();
        const res = await calendar.appleCaldav.updateEvent(target.eventUrl, {
          uid: target.uid,
          etag: target.etag,
          sequence: target.sequence,
          subject: newSubject,
          start: newStart,
          end: newEnd,
          notes: finalNotes,
          url: upgradedUrl,
          location: finalLocation,
        });
        if (res && res.ok) {
          calendar.appleCaldav.clearCache();
          try { await refreshTodayCache(true); } catch {}
          await ensureKnownIcloudEvents();
          const afterStr = calendar.formatDate(newStart).slice(5) + ' ' + calendar.formatTime(newStart);
          const extraTip = upgradedUrl
            ? `\n[${providerName} 规划路线（${timeLabel}）](<${upgradedUrl}>)（已同步写入日历 URL 栏与詳細备注）`
            : (rawNotes ? '（已更新备注）' : '');
          notices.push(`✅ 已真实同步修改 iCloud 日历「${target.feedName || 'iCloud'}」：${afterStr}「${newSubject}」${extraTip}`);
        } else {
          notices.push(`⚠️ iCloud 日历修改失败：${(res && res.error) || '服务器拒绝'}`);
        }
      } else if (action === 'DELETE') {
        const idx = Number(attrs.idx || attrs.index || 1) - 1;
        const target = (idx >= 0 && idx < lastKnownIcloudEvents.length) ? lastKnownIcloudEvents[idx] : lastKnownIcloudEvents[0];
        if (!target || !target.eventUrl) {
          notices.push('⚠️ 没找到要删除的 iCloud 日程条目。');
          continue;
        }
        const res = await calendar.appleCaldav.deleteEvent(target.eventUrl);
        if (res && res.ok) {
          calendar.appleCaldav.clearCache();
          try { await refreshTodayCache(true); } catch {}
          lastKnownIcloudEvents = lastKnownIcloudEvents.filter((e) => e.eventUrl !== target.eventUrl);
          notices.push(`✅ 已真实从 iCloud 日历删除：${String(target.start || '').slice(5, 16)}「${target.subject}」`);
        } else {
          notices.push(`⚠️ 删除 iCloud 日历失败（HTTP ${(res && res.status) || 'ERR'}）`);
        }
      } else if (action === 'CREATE') {
        const rawStart = parseLocalDateTimeStr(attrs.start);
        const subject = String(attrs.subject || attrs.title || '').trim();
        if (!rawStart || !subject) {
          notices.push('⚠️ 新建 iCloud 日程缺少有效时间或标题。');
          continue;
        }
        const rawEnd = parseLocalDateTimeStr(attrs.end, rawStart) || new Date(rawStart.getTime() + 30 * 60000);
        const guarded = guardFutureCalendarDates(rawStart, rawEnd, userPromptText);
        const start = guarded.start;
        const end = guarded.end;
        const rawNotes = String(attrs.notes || attrs.desc || attrs.description || '').replace(/\\n/g, '\n').trim();
        const routeInfo = resolveRouteUrlForAction({
          attrs,
          rawNotes,
          proseUrl,
          proseText: proseWithoutTags,
          startDate: start,
          endDate: end,
        });
        const upgradedUrl = (routeInfo && routeInfo.url) || '';
        const rawExtractedUrl = (routeInfo && routeInfo.rawExtractedUrl) || '';
        const providerName = (routeInfo && routeInfo.providerName) || 'Google Maps';
        const timeLabel = (routeInfo && routeInfo.timeLabel) || (calendar.formatDate(start).slice(5) + ' ' + calendar.formatTime(start) + ' 出发');
        let finalNotes = rawNotes;
        if (upgradedUrl && rawExtractedUrl && finalNotes.includes(rawExtractedUrl)) {
          finalNotes = finalNotes.split(rawExtractedUrl).join(upgradedUrl);
        }
        if (!finalNotes) {
          finalNotes = upgradedUrl ? (`${providerName} 规划路线（${timeLabel}）：\n` + upgradedUrl) : '由大肥鱼同步写入';
        }
        const finalLocation = String(attrs.location || '').trim();
        const res = calendar.appleCaldav && calendar.appleCaldav.canWrite()
          ? await calendar.appleCaldav.createEvent({ subject, start, end, notes: finalNotes, url: upgradedUrl, location: finalLocation })
          : await calendar.createEvent(subject, start, end, finalNotes);
        if (res && res.ok) {
          calendar.appleCaldav.clearCache();
          try { await refreshTodayCache(true); } catch {}
          await ensureKnownIcloudEvents();
          const afterStr = calendar.formatDate(start).slice(5) + ' ' + calendar.formatTime(start);
          const extraTip = upgradedUrl
            ? `\n[${providerName} 规划路线（${timeLabel}）](<${upgradedUrl}>)（已同步写入日历 URL 栏与詳細备注）`
            : (rawNotes ? '（已写入备注）' : '');
          notices.push(`✅ 已真实写入 iCloud 日历「${res.calendarName || 'iCloud'}」：${afterStr}「${subject}」${extraTip}`);
        } else {
          notices.push('⚠️ 写入 iCloud 日历失败。');
        }
      }
    } catch (err) {
      log('cal-action failed: ' + ((err && err.message) || 'unknown'));
      notices.push('⚠️ 执行 iCloud 日历同步时出错：' + ((err && err.message) || '网络异常'));
    }
  }
  if (notices.length) {
    const joined = notices.join('\n');
    emitChatTurn(joined);
    if (lastTelegramChatActivity && (Date.now() - lastTelegramChatActivity.at < 90000) && mobileNotifier && mobileNotifier.telegramReady()) {
      const tgText = joined.replace(/\[([^\]]+)\]\(<(https?:\/\/[^>]+)>\)/g, '$1\n$2');
      mobileNotifier.sendTelegramMessage(tgText, { chatId: lastTelegramChatActivity.chatId }).catch(() => {});
    }
  }
  return true;
}
function sanitizeContextSnippet(text) {
  return String(text || '')
    .replace(/\[(?:背景参考|画面印象参考|当前时间|日历日程)[^\]]*\]/g, '')
    .replace(/<[｜|\s]+DSML[｜|\s]+(?:function_)?calls\b[^>]*>[\s\S]*?<\/[｜|\s]+DSML[｜|\s]+(?:function_)?calls>/gi, '')
    .replace(/<\/?[｜|\s]+DSML[｜|\s]+[^>]*>/gi, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 180);
}
function pushRecentChatTurn(role, text) {
  const clean = sanitizeContextSnippet(text);
  if (!clean) return;
  const last = recentChatContext[recentChatContext.length - 1];
  if (last && last.role === role && last.text === clean) return;
  recentChatContext.push({ role, text: clean, at: Date.now() });
  if (recentChatContext.length > 6) recentChatContext = recentChatContext.slice(-6);
}

async function rescueEmptyChatTurn(snap) {
  if (!snap || !snap.rawText) return;
  try {
    const historyLines = recentChatContext
      .slice(-4)
      .map((t) => `${t.role === 'user' ? '主人' : getPetName()}：${t.text}`)
      .join('\n');
    const promptParts = [];
    if (historyLines) promptParts.push('最近对话：\n' + historyLines);
    if (snap.injectedText) promptParts.push('本轮实时背景事实：\n' + snap.injectedText);
    promptParts.push('主人刚刚说：' + snap.rawText);
    const res = await aiService.complete({
      systemPrompt: `你是桌宠「${getPetName()}」，温柔自然、简短口语化（1~3 句）。严格依据「本轮实时背景事实」直接回答主人，若事实里写着 Apple iCloud 日历已连接并支持双向读写，就明确告诉主人可以改（让主人说出目标时间/标题或要删哪条即可）；不要编造没查到的事，不要输出任何标签或代码。`,
      prompt: promptParts.join('\n\n'),
      maxTokens: 180,
      timeoutMs: 6500,
    });
    const reply = stripDsmlArtifacts((res && (res.text || res.content)) || (typeof res === 'string' ? res : ''));
    if (reply) {
      log('chat empty-turn rescued via aiService len=' + reply.length);
      emitChatTurn(reply);
      return;
    }
  } catch (err) {
    log('chat empty-turn rescue failed: ' + ((err && err.message) || 'unknown'));
  }
  emitChatTurn('唔，刚才我卡壳了一下没把话说出来～可以再告诉我一遍你要查什么或改成几点吗？');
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
      if (Array.isArray(tagged.recent) && tagged.recent.length > 0) {
        const seeded = [];
        for (const item of tagged.recent.slice(-6)) {
          if (!item || (item.role !== 'user' && item.role !== 'assistant')) continue;
          const clean = sanitizeContextSnippet(item.text);
          if (clean) seeded.push({ role: item.role, text: clean, at: Date.now() });
        }
        if (seeded.length) recentChatContext = seeded.slice(-6);
      }
    } else if (tagged.kind === 'event' && tagged.data && typeof tagged.data === 'object') {
      if (tagged.type === 'user/message') {
        pushRecentChatTurn('user', tagged.data.text);
      } else if (tagged.type === 'assistant/message') {
        const rawTxt = String(tagged.data.text || '');
        if (/\[\[(?:CAL_(?:UPDATE|DELETE|CREATE)|ROUTE_PLAN|LEDGER_ADD|REMIND_ADD|MAIL_ARCHIVE_EXEC)\b/i.test(rawTxt)) {
          if (pendingUserChatTurn) pendingUserChatTurn.rescued = true;
          executeAssistantCalendarTags(rawTxt, String(tagged.seq || tagged.data.turn || Date.now())).catch(() => {});
        }
        const cleanTxt = stripDsmlArtifacts(rawTxt);
        if (pendingUserChatTurn) {
          pendingUserChatTurn.rawMsgLen += rawTxt.length;
          pendingUserChatTurn.cleanMsgLen += cleanTxt.length;
        }
        if (cleanTxt) pushRecentChatTurn('assistant', cleanTxt);
      } else if (tagged.type === 'turn/end') {
        const reason = String((tagged.data.reason && tagged.data.reason.kind) || tagged.data.reason || '');
        const snap = pendingUserChatTurn;
        if (snap) {
          log(`chat turn/end reason=${reason || 'done'} rawLen=${snap.rawMsgLen} cleanLen=${snap.cleanMsgLen}`);
          const isErrOrCancel = /error|fail|abort|cancel|interrupt/i.test(reason);
          const fresh = (Date.now() - snap.at) < 90_000;
          if (!isErrOrCancel && fresh && !snap.rescued && snap.cleanMsgLen === 0) {
            snap.rescued = true;
            pendingUserChatTurn = null;
            rescueEmptyChatTurn(snap).catch(() => {});
          } else {
            pendingUserChatTurn = null;
            if (!isErrOrCancel && snap.cleanMsgLen > 0) {
              const lastAsst = [...recentChatContext].reverse().find((t) => t && t.role === 'assistant');
              associativeBrain.refreshSuggestions({
                recentTurns: recentChatContext,
                recentActions: recentLocalActions,
                userText: snap.rawText || '',
                assistantText: (lastAsst && lastAsst.text) || '',
              }).catch(() => {});
            }
          }
        }
      }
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
  if (!isStateFrame) {
    sendAgentEvent(tagged);
    if (channel === 'chat') captureTelegramChatFrame(tagged);
    if (channel === 'work') captureWorkTurnFrame(tagged);
  }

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

let autoStartManager = null;
function getAutoStartManager() {
  if (!autoStartManager) {
    try {
      const { createAutoStartManager } = require('./autostart_task');
      autoStartManager = createAutoStartManager({
        app,
        taskName: 'FishPet-Fu-AutoStart',
        companionTasks: ['FishPet-DSH'],
        log,
      });
    } catch (e) {
      log('autostart_task load failed: ' + ((e && e.message) || e));
      autoStartManager = null;
    }
  }
  return autoStartManager;
}

function startupItemIdentity() {
  return {
    path: process.execPath,
    args: app.isPackaged ? [] : [app.getAppPath()],
  };
}

function getAutoStartEnabled() {
  try {
    const mgr = getAutoStartManager();
    if (mgr) return !!mgr.getEnabled();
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
  if (gameCalendarWin && !gameCalendarWin.isDestroyed()) {
    gameCalendarWin.setFocusable(true);
    if (next === 'bottom') gameCalendarWin.setAlwaysOnTop(false);
    else gameCalendarWin.setAlwaysOnTop(true, 'screen-saver', 1);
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
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(String(url || ''))) {
      shell.openExternal(url).catch(() => {});
    }
    return { action: 'deny' };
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
  let renderCrashCount = 0;
  win.webContents.on('render-process-gone', (_e, d) => {
    log('render-gone ' + JSON.stringify(d));
    // 2026-12-07：渲染进程崩溃后自动重载，避免桌宠变成空白窗口「消失」
    if (!d || d.reason === 'clean-exit') return;
    renderCrashCount += 1;
    if (renderCrashCount > 3) { log('render-gone recover skipped: too many crashes'); return; }
    setTimeout(() => {
      try {
        if (!win.isDestroyed() && win.webContents && !win.webContents.isDestroyed()) {
          log('render-gone recover #' + renderCrashCount + ': reload');
          win.reload();
        }
      } catch (e) { log('render-gone recover failed: ' + ((e && e.message) || e)); }
    }, 2000);
  });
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
  applyDeepSeekConfig();
  applyMegaBackupConfig();
  return publicAppleCaldavState();
});

const MEGA_VAULT_FILE = path.join(USER_ACCOUNTS_DIR, 'mega-vault.json');
const megaBackup = createMegaBackupClient({ log: (line) => log(line) });

function loadMegaVault() {
  const blank = { enabled: false, email: '', passwordEnc: '', password: '', remoteRoot: 'FishPet-Vault', lastQuota: '' };
  try {
    if (fs.existsSync(MEGA_VAULT_FILE)) {
      const j = JSON.parse(fs.readFileSync(MEGA_VAULT_FILE, 'utf8').replace(/^\uFEFF/, '')) || {};
      return {
        ...blank,
        enabled: j.enabled === true,
        email: String(j.email || '').trim(),
        passwordEnc: String(j.passwordEnc || '').trim(),
        password: String(j.password || '').trim(),
        remoteRoot: String(j.remoteRoot || 'FishPet-Vault').trim() || 'FishPet-Vault',
        lastQuota: String(j.lastQuota || '').trim(),
      };
    }
  } catch {}
  return blank;
}

let megaVaultState = loadMegaVault();

function saveMegaVault(next) {
  try {
    fs.mkdirSync(USER_ACCOUNTS_DIR, { recursive: true, mode: 0o700 });
    const payload = {
      version: 1,
      updatedAt: Date.now(),
      enabled: next.enabled === true,
      email: String(next.email || '').trim(),
      passwordEnc: String(next.passwordEnc || '').trim(),
      password: next.passwordEnc ? '' : String(next.password || '').trim(),
      remoteRoot: String(next.remoteRoot || 'FishPet-Vault').trim() || 'FishPet-Vault',
      lastQuota: String(next.lastQuota || '').trim(),
    };
    fs.writeFileSync(MEGA_VAULT_FILE, JSON.stringify(payload, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
    return true;
  } catch {
    return false;
  }
}

function decryptMegaPassword(st) {
  if (!st || typeof st !== 'object') return '';
  if (st.passwordEnc) {
    try {
      if (safeStorage && typeof safeStorage.isEncryptionAvailable === 'function' && safeStorage.isEncryptionAvailable()) {
        return safeStorage.decryptString(Buffer.from(String(st.passwordEnc), 'base64'));
      }
    } catch {}
  }
  return String(st.password || '').trim();
}

function applyMegaBackupConfig() {
  megaBackup.configure({
    enabled: megaVaultState.enabled === true,
    email: megaVaultState.email,
    password: decryptMegaPassword(megaVaultState),
    remoteRoot: megaVaultState.remoteRoot,
  });
}

function publicMegaState() {
  return {
    enabled: megaVaultState.enabled === true,
    available: megaBackup.available(),
    configured: megaBackup.isConfigured(),
    email: megaVaultState.email,
    hasPassword: Boolean(megaVaultState.passwordEnc || megaVaultState.password),
    encrypted: Boolean(megaVaultState.passwordEnc),
    remoteRoot: megaVaultState.remoteRoot || 'FishPet-Vault',
    localRoot: BACKUP_VAULT_DIR,
    lastQuota: megaVaultState.lastQuota || '',
  };
}

ipcMain.handle('pet:mega-get', () => {
  applyMegaBackupConfig();
  return publicMegaState();
});

ipcMain.handle('pet:mega-save', (_event, patch) => {
  const p = patch && typeof patch === 'object' ? patch : {};
  const next = { ...megaVaultState };
  if (typeof p.enabled === 'boolean') next.enabled = p.enabled;
  if (typeof p.email === 'string') next.email = p.email.trim();
  if (typeof p.password === 'string') {
    const trimmed = p.password.trim();
    if (trimmed === '__CLEAR__') {
      next.passwordEnc = '';
      next.password = '';
      next.lastQuota = '';
    } else if (trimmed && !trimmed.includes('••••')) {
      const sec = encryptVaultSecret(trimmed);
      next.passwordEnc = sec.enc;
      next.password = sec.plain;
    }
  }
  megaVaultState = next;
  saveMegaVault(megaVaultState);
  applyMegaBackupConfig();
  return publicMegaState();
});

ipcMain.handle('pet:mega-test', async (_event, payload) => {
  const p = payload && typeof payload === 'object' ? payload : {};
  const email = String(typeof p.email === 'string' ? p.email : (megaVaultState.email || '')).trim();
  const rawPass = String(p.password || '').trim();
  const password = (rawPass && !rawPass.includes('••••')) ? rawPass : decryptMegaPassword(megaVaultState);
  log('mega test start email=' + (email ? email.replace(/(^..).+(@.*$)/, '$1***$2') : '(empty)'));
  const res = await megaBackup.testConnection(email, password);
  log('mega test result ok=' + !!(res && res.ok) + (res && res.errorCode ? (' code=' + res.errorCode) : '') + (res && res.error ? (' err=' + res.error) : ''));
  if (!res || !res.ok) {
    return {
      ok: false,
      errorCode: (res && res.errorCode) || 'ERR_UNKNOWN',
      error: (res && res.error) || '连接失败',
      detail: (res && res.detail) || '',
      state: publicMegaState(),
    };
  }
  const sec = encryptVaultSecret(password);
  const quota = (res.usedGB && res.totalGB) ? `已用 ${res.usedGB} / ${res.totalGB} GB` : '';
  megaVaultState = {
    ...megaVaultState,
    enabled: true,
    email,
    passwordEnc: sec.enc,
    password: sec.plain,
    lastQuota: quota,
  };
  saveMegaVault(megaVaultState);
  applyMegaBackupConfig();
  return { ok: true, quota, remoteRoot: res.remoteRoot, state: publicMegaState() };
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
  try { await refreshTodayCache(true); } catch {}
  return { ok: true, calendars: res.calendars, state: publicAppleCaldavState() };
});

ipcMain.handle('pet:apple-caldav-save', async (_event, patch) => {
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
  try { await refreshTodayCache(true); } catch {}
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
  const mgr = getAutoStartManager();
  if (mgr) {
    const actual = mgr.setEnabled(next);
    log('auto-start ' + next + ' actual=' + actual);
    return actual;
  }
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

const hwConfigStore = createHwConfigStore({
  filePath: path.join(app.getPath('userData'), 'hw-alert-config.json'),
  defaults: { cpuTempAlertC: 90 },
});

ipcMain.handle('pet:hw-config-get', () => ({ ok: true, config: hwConfigStore.get() }));
ipcMain.handle('pet:hw-config-set', async (_event, patch) => {
  const next = hwConfigStore.update(patch);
  if (!next.autoFanBoostEnabled && typeof thermalFanBoostActive !== 'undefined' && thermalFanBoostActive) {
    try {
      const restore = await setAllFansPercent(50, Object.keys(thermalSavedFanSpeeds).length ? thermalSavedFanSpeeds : null);
      thermalFanBoostActive = false;
      thermalSavedFanSpeeds = {};
      log('thermal fan restore (disabled by user): ' + (restore.applied.join(', ') || 'none'));
    } catch {}
  }
  return { ok: true, config: next };
});
ipcMain.handle('pet:hw-config-reset', () => ({ ok: true, config: hwConfigStore.reset() }));

// 「今日」分页：天气 / 日程 / 计时 / 提醒。天气与日历带 10 分钟缓存，
// 首次调用立即返回（可能还是空），后台刷新后由界面轮询取到。
const TODAY_TTL_MS = 10 * 60 * 1000;          // 天气 / 日程有效期
const LOCATION_TTL_MS = 6 * 60 * 60 * 1000;   // 定位很慢，单独缓存 6 小时
const TODAY_CACHE_FILE = path.join(app.getPath('userData'), 'today-cache.json');
const todayCache = {
  weather: null, weatherAt: 0,
  calendar: null, calendarUpcoming: null, calendarAt: 0,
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
    if (Array.isArray(saved.calendarUpcoming)) { todayCache.calendarUpcoming = saved.calendarUpcoming; }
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
        calendar: todayCache.calendar, calendarUpcoming: todayCache.calendarUpcoming, calendarAt: todayCache.calendarAt,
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
  const seenRemIds = new Set();
  if (typeof reminderCenter !== 'undefined' && reminderCenter) {
    for (const r of reminderCenter.listUpcoming()) {
      seenRemIds.add(r.id);
      reminders.push({
        id: r.id,
        at: r.at,
        timeText: r.repeat === 'daily' ? ('每天 ' + r.timeText) : r.timeText,
        label: r.label,
        inMs: Math.max(0, r.at - now),
      });
    }
  }
  for (const [id, entry] of activeReminders) {
    if (seenRemIds.has(id)) continue;
    reminders.push({ id, at: entry.at, timeText: entry.timeText, label: entry.label, inMs: Math.max(0, entry.at - now) });
  }
  reminders.sort((a, b) => a.at - b.at);
  const ac = calendarAccountVault.appleCaldav || emptyAppleCaldav();
  const icloudConnected = Boolean(calendar.appleCaldav && typeof calendar.appleCaldav.isConfigured === 'function' && calendar.appleCaldav.isConfigured());
  const icloudCanWrite = Boolean(calendar.appleCaldav && typeof calendar.appleCaldav.canWrite === 'function' && calendar.appleCaldav.canWrite());
  const feedsCount = Array.isArray(calendarAccountVault.feeds)
    ? calendarAccountVault.feeds.filter((f) => f && String(f.url || '').trim() && f.enabled !== false).length
    : 0;
  return {
    weather: todayCache.weather ? { ok: true, value: todayCache.weather } : { ok: false, pending: true },
    calendar: todayCache.calendar ? { ok: true, value: todayCache.calendar } : { ok: false, pending: true },
    calendarUpcoming: Array.isArray(todayCache.calendarUpcoming) ? todayCache.calendarUpcoming : [],
    calendarSources: {
      icloud: icloudConnected,
      icloudCanWrite,
      icloudCount: Array.isArray(ac.calendars) ? ac.calendars.length : 0,
      icloudWriteName: String(ac.writeCalendarName || ''),
      feedsCount,
      outlook: calendarAccountVault.outlookEnabled === true,
    },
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
  if (force || !todayCache.calendar || !Array.isArray(todayCache.calendarUpcoming) || now - todayCache.calendarAt > TODAY_TTL_MS) {
    jobs.push((async () => {
      const startDay = new Date();
      const end7 = new Date(startDay.getTime() + 6 * 24 * 60 * 60 * 1000);
      const all7 = await calendar.readRange(startDay, end7);
      rememberIcloudEvents(all7);
      const todayPrefix = calendar.formatDate(startDay);
      const todayEvs = all7.filter((e) => String(e.start || '').startsWith(todayPrefix));
      todayCache.calendar = todayEvs;
      todayCache.calendarUpcoming = all7.slice(0, 12);
      todayCache.calendarAt = Date.now();
      saveTodayCache();
    })().catch((e) => log('today calendar failed ' + ((e && e.message) || 'unknown'))));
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
    const msg = '叮咚～' + label + ' 的倒计时到了！';
    emitChatTurn(msg);
    pushMobileNotification({ event: 'reminder', title: '大肥鱼 · 倒计时到点', body: msg, priority: 'normal' });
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
  // 以窗口真实中心查屏，避免跨屏过渡或不同分辨率/DPI 时 stageBounds 滞后导致 bounds 与 workArea 错屏。
  const anchor = {
    x: bounds.x + Math.round(bounds.width / 2),
    y: bounds.y + Math.round(bounds.height / 2),
  };
  const display = screen.getDisplayNearestPoint({
    x: anchor.x,
    y: anchor.y,
  });
  const base = stageBounds || bounds;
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

let stageJumpSettleTimer = null;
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
  const calcDisplayRect = (disp) => {
    const twa = disp.workArea;
    const nextW = Math.min(Math.round(twa.width * 0.99), twa.width);
    const nextH = disp.bounds.height;
    return {
      twa,
      rect: {
        x: twa.x + Math.round((twa.width - nextW) / 2),
        y: twa.y,
        width: nextW,
        height: nextH,
      },
    };
  };
  const { twa, rect: next } = calcDisplayRect(targetDisplay);
  // Windows 下 resizable:false 窗口跨不同 DPI 缩放比显示器时，单次 setBounds 会沿用旧屏缩放导致尺寸错乱；
  // 临时放开 resizable 并做二次落位校正，确保窗口真实尺寸与目标屏完全一致。
  try { win.setResizable(true); } catch {}
  try { win.setBounds(next); } catch {}
  try { win.setSkipTaskbar(true); } catch {}
  // 窗口换了屏，stageBounds 同步采用新屏尺寸与位置，避免旧屏宽高残留。
  stageBounds = { ...next };
  win.webContents.send('pet:stage-bounds', {
    bounds: { ...next },
    stageBounds: { ...stageBounds },
    workArea: twa,
    jumpedDir: dir,
  });
  if (stageJumpSettleTimer) {
    clearTimeout(stageJumpSettleTimer);
    stageJumpSettleTimer = null;
  }
  const targetId = targetDisplay.id;
  stageJumpSettleTimer = setTimeout(() => {
    stageJumpSettleTimer = null;
    if (!win || win.isDestroyed()) return;
    try {
      const freshDisp = screen.getAllDisplays().find((d) => d.id === targetId) || targetDisplay;
      const { twa: freshTwa, rect: freshRect } = calcDisplayRect(freshDisp);
      const cur = win.getBounds();
      const drifted = Math.abs(cur.x - freshRect.x) > 2
        || Math.abs(cur.y - freshRect.y) > 2
        || Math.abs(cur.width - freshRect.width) > 2
        || Math.abs(cur.height - freshRect.height) > 2;
      if (drifted) {
        win.setBounds(freshRect);
        log('stage jump DPI settle corrected bounds ' + JSON.stringify(cur) + ' -> ' + JSON.stringify(freshRect));
      }
      try { win.setResizable(false); } catch {}
      try { win.setSkipTaskbar(true); } catch {}
      const settled = win.getBounds();
      stageBounds = { ...settled };
      win.webContents.send('pet:stage-bounds', {
        bounds: { ...settled },
        stageBounds: { ...stageBounds },
        workArea: freshTwa,
        settledAfterJump: true,
      });
    } catch {}
  }, 65);
  log('stage jumped to display ' + targetDisplay.id + ' bounds=' + JSON.stringify(next));
});
ipcMain.on('pet:dragEnd', () => { drag = null; savePos(); });

ipcMain.handle('pet:app-info', () => appInfoSnapshot());
ipcMain.handle('pet:update-status', () => updater.state());

// ---------- 风扇控制（ASUS 自用版） ----------
// 通过 app/tools/lhm-fanctl.exe 直接操作主板上的 NCT6798D 控制通道，
// 不依赖 Armoury Crate 的界面，也不受它 WebView 起不来的影响。
const FANCTL_EXE = path.join(__dirname, 'tools', 'lhm-fanctl.exe');

function runFanCtl(args, timeoutMs = 20000) {
  return new Promise((resolve) => {
    if (!fs.existsSync(FANCTL_EXE)) {
      resolve({ ok: false, error: 'fanctl-missing' });
      return;
    }
    try {
      execFile(FANCTL_EXE, args, {
        timeout: timeoutMs,
        windowsHide: true,
        maxBuffer: 2 * 1024 * 1024,
      }, (error, stdout) => {
        if (error) {
          resolve({ ok: false, error: String((error && error.message) || error) });
          return;
        }
        const text = String(stdout || '').trim();
        try {
          resolve({ ok: true, value: JSON.parse(text) });
        } catch (e) {
          resolve({ ok: false, error: 'bad-json' });
        }
      });
    } catch (error) {
      resolve({ ok: false, error: String((error && error.message) || error) });
    }
  });
}

ipcMain.handle('pet:fan-list', async () => {
  const result = await runFanCtl(['list']);
  if (!result.ok) return { ok: false, fans: [], error: result.error };
  return { ok: true, fans: Array.isArray(result.value) ? result.value : [] };
});

ipcMain.handle('pet:fan-set', async (_event, payload) => {
  const name = String((payload && payload.name) || '').trim();
  const raw = Number(payload && payload.value);
  if (!name || !Number.isFinite(raw)) return { ok: false, error: 'bad-input' };
  const result = await runFanCtl([
    'set', name, String(Math.max(0, Math.min(100, Math.round(raw)))),
  ]);
  if (!result.ok) return { ok: false, error: result.error };
  return {
    ok: true,
    ...(result.value && typeof result.value === 'object' ? result.value : {}),
  };
});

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
// Calendar intents: read schedule (injected to DSH) or add/modify/delete iCloud event.
const CALENDAR_READ_PATTERN = /(今天|明天|后天|大后天|这周|本周|下周|周末|这几天|最近|接下来几天|待会儿|今晚|明早|现在).*(安排|日程|行程|计划|事情|有啥事|有什么事|有空|忙不忙|开会|会议|约了|课表|什么课|啥课|上课|待办)|看看日历|查一下日历|我的日程|日程是什么|有什么安排|最近有啥安排|今天忙不忙|iCloud|苹果日历|CalDAV|(?:日历|日程|行程).*(?:连|接|同步|里|中|上|状态|看看|查|有啥|有什么|能改|还能改|可以改|改得了|能删)|同步.*日历/i;
const CALENDAR_ADD_PATTERN = /记一下|帮我记|加个?日程|添个?日程|新建日程|写进日历|放进日历|放进日程|记到日历|排进日程|安排一下|帮我排一下|(?:在|往|给)?(?:iCloud|苹果)?日历里?(?:加|添|新建|写)一?[个条项]/i;
const CALENDAR_MODIFY_PATTERN = /(?:日历|日程|行程|iCloud|苹果日历).*(?:改到|改成|改为|换到|换成|修改|改一下|改下|调整到|调到|推迟|延后|提前|改名|改时间|换时间|挪到|移到)|(?:改到|改成|改为|换到|换成|修改|改一下|改下|调整到|调到|推迟|延后|提前|改名|改时间|换时间|挪到|移到).*(?:日历|日程|行程|iCloud|苹果日历)|(?:把|帮我把|将).*(?:日历|日程|行程|iCloud|那条|这条).*(?:改|换|调|推迟|延后|提前|挪|移)/i;
const CALENDAR_DELETE_PATTERN = /(?:删掉|删除|移除|去掉|取消).*(?:日历|日程|行程|iCloud|苹果日历)|(?:把|帮我把|将).*(?:日历|日程|行程|iCloud|那条|这条).*(?:删掉|删除|删了|移除|取消)/i;

function matchesCalendarEventWriteIntent(rawText) {
  const s = String(rawText || '').trim();
  if (!s) return null;
  if (/(?:闹钟|吃药|喝水|本机提醒)/.test(s) && !/(?:日历|日程|行程|iCloud|苹果日历)/i.test(s)) return null;
  if (/(?:还能|能|可以|能不能|可不可以|怎么)(?:改|修改|删|删除|触发).*?[吗？?]?$/.test(s)) return null;
  if (CALENDAR_DELETE_PATTERN.test(s)) return 'delete';
  if (CALENDAR_MODIFY_PATTERN.test(s)) return 'modify';
  const hasIcloud = Boolean(calendar.appleCaldav && typeof calendar.appleCaldav.isConfigured === 'function' && calendar.appleCaldav.isConfigured());
  if (!hasIcloud) return null;
  const hasModifyVerb = /(?:改到|改成|改为|改回|换到|换成|换回|改一下|改下|换一下|修改|调整到|调到|推迟|延后|提前|挪到|移到|改名)/.test(s);
  const hasDeleteVerb = /(?:删掉|删除|删了|移除)/.test(s);
  if (!hasModifyVerb && !hasDeleteVerb) return null;
  const upcoming = Array.isArray(todayCache.calendarUpcoming) ? todayCache.calendarUpcoming : [];
  const lower = s.toLowerCase();
  const hitsUpcomingSubject = upcoming.some((ev) => {
    const subj = String((ev && ev.subject) || '').trim();
    if (!subj || subj.length < 2) return false;
    if (lower.includes(subj.toLowerCase())) return true;
    for (let i = 0; i <= subj.length - 2; i += 1) {
      const bi = subj.slice(i, i + 2).toLowerCase();
      if (bi.trim().length === 2 && lower.includes(bi)) return true;
    }
    return false;
  });
  const hitsTimeOrDay = /(?:明天|后天|大后天|今天|明早|早上|上午|下午|晚上|[一二两三四五六七八九十\d]{1,2}\s*(?:点|[:：]))/.test(s);
  if (hitsUpcomingSubject || (hasModifyVerb && hitsTimeOrDay && /(?:把|换|改|推迟|提前)/.test(s))) {
    return hasDeleteVerb && !hasModifyVerb ? 'delete' : 'modify';
  }
  return null;
}

async function readCalendarContext(text) {
  const raw = String(text || '');
  const now = new Date();
  const askedIcloud = /icloud|苹果日历|caldav|(?:日历|日程|行程).*(?:连|接|同步|状态|还能改|能改|可以改|改得了|能删)|同步.*日历/i.test(raw);
  let label = '今天';
  let events = [];
  if (/这周|本周|下周|周末|这几天|最近|接下来几天/.test(raw)) {
    label = '未来 7 天';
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
  } else if (askedIcloud && !/今天|今日|今晚|待会儿/.test(raw)) {
    // 问 iCloud 连通性或内容且未限定单日时，先查未来 7 天，若空再顺手查未来 30 天
    label = '未来 7 天';
    const end7 = new Date(now.getTime() + 6 * 24 * 60 * 60 * 1000);
    events = await calendar.readRange(now, end7);
    if (!events.length) {
      label = '未来 30 天';
      const end30 = new Date(now.getTime() + 29 * 24 * 60 * 60 * 1000);
      events = await calendar.readRange(now, end30);
    }
  } else {
    events = await calendar.readDay(now);
  }
  const line = calendar.formatEvents(events);
  rememberIcloudEvents(events);
  const icEventsForIdx = (events || []).filter((e) => e && e.source === 'icloud' && e.eventUrl);
  const idxMapLines = icEventsForIdx.slice(0, 8).map((e, i) => `#${i + 1} ${e.start}「${e.subject}」(${e.feedName || 'iCloud'})`);
  const reminders = [];
  if (typeof reminderCenter !== 'undefined' && reminderCenter) {
    for (const r of reminderCenter.listUpcoming()) {
      reminders.push(formatReminderWhen(r) + (r.label ? ' ' + r.label : ''));
    }
  }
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
  const ac = calendarAccountVault.appleCaldav || emptyAppleCaldav();
  const icloudConnected = Boolean(calendar.appleCaldav && typeof calendar.appleCaldav.isConfigured === 'function' && calendar.appleCaldav.isConfigured());
  if (icloudConnected) {
    const names = Array.isArray(ac.calendars) ? ac.calendars.map((c) => c && c.name).filter(Boolean) : [];
    const writeNote = (calendar.appleCaldav && calendar.appleCaldav.canWrite())
      ? (`，双向读写已开启，默认写入「${ac.writeCalendarName || '默认日历'}」。当主人要求新建/修改/删除 iCloud 日历日程时，切勿调 bash/脚本，只需在回复末尾附一行隐藏控制指令，桌宠本体会自动拦截隐藏并真实执行同步：` +
        `修改用 [[CAL_UPDATE idx=编号 start="YYYY-MM-DD HH:MM" subject="标题" origin="起点" destination="终点" time_mode="depart或arrive" arrive_by="YYYY-MM-DD HH:MM" notes="备注" url="https://..."]]，删除用 [[CAL_DELETE idx=编号]]，新建用 [[CAL_CREATE start="YYYY-MM-DD HH:MM" end="YYYY-MM-DD HH:MM" subject="标题" origin="起点" destination="终点" time_mode="depart或arrive" arrive_by="YYYY-MM-DD HH:MM" notes="备注" url="https://..."]]（必须用英文双引号；当前默认地图：${routePlanner.getProvider(getDefaultMapProviderId()).name}，支持用 arrive_by / time_mode="arrive" 按到达时间反搜出发时间，本体会自动补全精确本地时间戳并写入 iPhone 原生 URL 栏与詳細备注；只改时间时保留原标题勿擅自改写；日文标题须用简明地道表达如「白井駅→東京駅」「白井駅から出発し、東京駅へ」，勿造语病）` +
        (idxMapLines.length ? ('；当前可操作编号：' + idxMapLines.join('；')) : ''))
      : '';
    parts.push(`Apple iCloud 日历连接状态：已成功连接（共 ${names.length} 本日历${names.length ? '：' + names.join('、') : ''}${writeNote}）`);
  } else if (askedIcloud) {
    parts.push('Apple iCloud 日历连接状态：尚未连接（可在「设置 → 日历订阅」中填写 Apple ID 与 App 专用密码连接）');
  }
  parts.push(`日历日程（${label}）：${line || '暂无日程安排'}`);
  if (reminders.length) parts.push('本机定时提醒：' + reminders.join('、'));
  if (timers.length) parts.push('进行中倒计时：' + timers.join('、'));
  return '[背景参考 · 日历与日程（真实数据由桌宠本体实时从已连接的日历源读回，请直接据此用大肥鱼自然口吻回应主人；若上方写着 Apple iCloud 日历已连接，切勿说自己没接过 iCloud，也不要提及此提示）：' + parts.join('；') + ']';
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
        try { await refreshTodayCache(true); } catch {}
        const msg = '记好啦～' + created.start + ' 的「' + created.subject + '」已经写进' + (created.calendarName ? (' iCloud 日历「' + created.calendarName + '」') : '日历') + '，到时候我会提醒你的。';
        emitChatTurn(msg);
        triggerPostActionAssociation({ actionKind: 'calendar_add', userText: text, resultText: msg });
        return;
      }
    }
    const delay = parsed.start.getTime() - Date.now();
    const timeText = calendar.formatDate(parsed.start) + ' ' + calendar.formatTime(parsed.start);
    if (delay > 0 && delay <= 7 * 24 * 60 * 60 * 1000) {
      reminderCenter.add({
        at: parsed.start.getTime(),
        label: parsed.subject,
        repeat: 'none',
        urgent: /(务必|强提醒|重要|紧急|吃药|出门|赶车|航班|面试|会议)/i.test(text),
        source: 'calendar-chat',
      });
      emitChatTurn('好～已设为持久化提醒：' + timeText + '「' + parsed.subject + '」，到点电脑和手机都会提醒你。');
    } else {
      emitChatTurn('这个时间已经过去或超过 7 天啦，给我一个未来 7 天内的时间我就能准时提醒你～');
    }
  } catch (error) {
    log('calendar add intent failed: ' + ((error && error.message) || 'unknown'));
    emitChatTurn('（日历那边记不上……你可以换种说法让我设个本机提醒）');
  }
}

function resolveCalendarSearchWindow(text) {
  const now = new Date();
  const makeDayRange = (offsetDays) => {
    const s = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offsetDays, 0, 0, 0, 0);
    const e = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offsetDays, 23, 59, 59, 999);
    return { from: s, to: e, explicitDay: true };
  };
  if (/大后天/.test(text)) return makeDayRange(3);
  if (/后天/.test(text)) return makeDayRange(2);
  if (/明天|明早|明晚/.test(text)) return makeDayRange(1);
  if (/今天|今日|今晚/.test(text)) return makeDayRange(0);
  const from = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
  const to = new Date(from.getTime() + 14 * 24 * 60 * 60 * 1000 - 1);
  return { from, to, explicitDay: false };
}

function pickIcloudTargetEvent(events, rawText) {
  const writable = (events || []).filter((e) => e && e.source === 'icloud' && e.eventUrl);
  if (!writable.length) return { target: null, candidates: [] };
  if (writable.length === 1) return { target: writable[0], candidates: writable };
  const textLower = String(rawText || '').toLowerCase();
  const scored = writable.map((ev) => {
    const subj = String(ev.subject || '').trim();
    let score = 0;
    if (subj && textLower.includes(subj.toLowerCase())) score += 100;
    else if (subj.length >= 2) {
      for (const piece of subj.split(/[\s\-_/、，,]+/).filter((x) => x.length >= 2)) {
        if (textLower.includes(piece.toLowerCase())) score += 40;
      }
      for (let i = 0; i < subj.length - 1; i += 1) {
        const bi = subj.slice(i, i + 2).toLowerCase();
        if (textLower.includes(bi)) { score += 15; break; }
      }
    }
    const hm = String(ev.start || '').slice(11, 16);
    if (hm && textLower.includes(hm)) score += 30;
    return { ev, score };
  }).sort((a, b) => b.score - a.score);
  if (scored[0].score > 0 && (scored.length === 1 || scored[0].score > scored[1].score)) {
    return { target: scored[0].ev, candidates: writable };
  }
  return { target: null, candidates: writable };
}

function parseCalendarModifyChanges(text, targetEv) {
  const raw = String(text || '');
  const baseStart = Number.isFinite(targetEv.startMs) ? new Date(targetEv.startMs) : new Date(String(targetEv.start || '').replace(' ', 'T'));
  const baseEnd = Number.isFinite(targetEv.endMs) ? new Date(targetEv.endMs) : new Date(baseStart.getTime() + 30 * 60000);
  const durMs = Math.max(15 * 60000, baseEnd.getTime() - baseStart.getTime());
  let newStart = new Date(baseStart.getTime());
  let timeChanged = false;
  let subjectChanged = false;
  let newSubject = String(targetEv.subject || '').trim();

  const shiftM = raw.match(/(推迟|延后|往后|晚|提前|往前|早)\s*(半|一|两|二|\d+)\s*(个?小时|钟头|分钟|分)/);
  if (shiftM) {
    const sign = /提前|往前|早/.test(shiftM[1]) ? -1 : 1;
    const numMap = { '半': 0.5, '一': 1, '两': 2, '二': 2 };
    const n = numMap[shiftM[2]] != null ? numMap[shiftM[2]] : Number(shiftM[2]);
    const unitMs = /小时|钟头/.test(shiftM[3]) ? 3600000 : 60000;
    if (Number.isFinite(n) && n > 0) {
      newStart = new Date(baseStart.getTime() + sign * n * unitMs);
      timeChanged = true;
    }
  }

  const afterVerb = raw.match(/(?:改到|改成|改为|换到|换成|调整到|调到|改至)\s*(.+)$/);
  const tail = afterVerb ? afterVerb[1] : raw;
  if (!timeChanged) {
    const now = new Date();
    const dayShiftM = tail.match(/(今天|明天|后天|大后天)/);
    if (dayShiftM) {
      const off = dayShiftM[1] === '明天' ? 1 : (dayShiftM[1] === '后天' ? 2 : (dayShiftM[1] === '大后天' ? 3 : 0));
      newStart.setFullYear(now.getFullYear(), now.getMonth(), now.getDate() + off);
      timeChanged = true;
    }
    const cnNum = (tok) => {
      const map = { '零': 0, '〇': 0, '一': 1, '二': 2, '两': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8, '九': 9, '十': 10 };
      if (/^\d+$/.test(tok)) return Number(tok);
      if (tok in map) return map[tok];
      if (tok.startsWith('十') && tok.length === 2 && tok[1] in map) return 10 + map[tok[1]];
      if (tok.startsWith('二十') && tok.length === 3 && tok[2] in map) return 20 + map[tok[2]];
      if (tok === '二十') return 20;
      return NaN;
    };
    const clockM = tail.match(/(凌晨|早上|早晨|早|上午|中午|下午|傍晚|晚上|晚)?\s*(\d{1,2}|二十[一二三]?|十[一二三四五六七八九]?|[零〇一二两三四五六七八九])\s*(?:[:：]\s*(\d{1,2})|点\s*(半|一刻|三刻|\d{1,2})?\s*分?)/);
    if (clockM) {
      let hh = cnNum(clockM[2]);
      let mm = 0;
      if (clockM[3] != null) mm = Number(clockM[3]) || 0;
      else if (clockM[4] === '半') mm = 30;
      else if (clockM[4] === '一刻') mm = 15;
      else if (clockM[4] === '三刻') mm = 45;
      else if (clockM[4] != null) mm = Number(clockM[4]) || 0;
      const ap = clockM[1] || '';
      if ((ap === '下午' || ap === '傍晚' || ap === '晚上' || ap === '晚') && hh < 12) hh += 12;
      if (ap === '中午' && hh < 11) hh += 12;
      if (Number.isFinite(hh) && hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59) {
        newStart.setHours(hh, mm, 0, 0);
        timeChanged = true;
      }
    }
  }

  const titleM = raw.match(/(?:改名为|改名叫|标题改成|标题改为|名称改成|改成[「“"])([^」”"\n]{1,60})[」”"]?/);
  if (titleM && titleM[1]) {
    const cand = titleM[1].trim();
    if (cand && !/^\d{1,2}[:：点]/.test(cand)) {
      newSubject = cand;
      subjectChanged = true;
    }
  }

  return {
    changed: timeChanged || subjectChanged,
    newStart,
    newEnd: new Date(newStart.getTime() + durMs),
    newSubject,
  };
}

async function handleCalendarModifyIntent(text, { returnOnly = false } = {}) {
  try {
    if (!calendar.appleCaldav || !calendar.appleCaldav.isConfigured()) {
      const msg = '目前还没有连接 Apple iCloud 日历呢，先在「设置 → 日历订阅」里连上 iCloud 就能让我直接帮你改日程啦～';
      if (!returnOnly) emitChatTurn(msg);
      return { ok: false, message: msg };
    }
    const winRange = resolveCalendarSearchWindow(text);
    calendar.appleCaldav.clearCache();
    const events = await calendar.readRange(winRange.from, winRange.to);
    const { target, candidates } = pickIcloudTargetEvent(events, text);
    if (!target) {
      const msg = candidates.length > 1
        ? ('我找到好几条日程：' + candidates.slice(0, 4).map((e, i) => `${i + 1}. ${String(e.start || '').slice(5, 16)}「${e.subject}」`).join('；') + '，你想让我改哪一条呀？把日程名称和目标时间告诉我就能直接改～')
        : '我在你的 iCloud 日历里没找到对应的那条日程呢，可以带上日期和名称再说一遍吗？';
      if (!returnOnly) emitChatTurn(msg);
      return { ok: false, message: msg };
    }
    let parsed = parseCalendarModifyChanges(text, target);
    if (!parsed.changed && aiService && typeof aiService.completeJson === 'function') {
      try {
        const aiRes = await aiService.completeJson({
          systemPrompt: '解析用户想如何修改日历日程，只输出 JSON：{"newDate":"YYYY-MM-DD或空","newTime":"HH:MM或空","newSubject":"新标题或空"}。未提及的字段留空字符串。',
          prompt: `当前时间：${calendar.formatDate(new Date())} ${calendar.formatTime(new Date())}\n原日程：${target.start}「${target.subject}」\n用户说：${text}`,
          timeoutMs: 3500,
        });
        const j = (aiRes && aiRes.json) || aiRes || {};
        if (j && typeof j === 'object') {
          const nextStart = new Date(parsed.newStart.getTime());
          let ok = false;
          if (/^\d{4}-\d{2}-\d{2}$/.test(String(j.newDate || ''))) {
            const [yy, mo, dd] = String(j.newDate).split('-').map(Number);
            nextStart.setFullYear(yy, mo - 1, dd);
            ok = true;
          }
          if (/^\d{1,2}:\d{2}$/.test(String(j.newTime || ''))) {
            const [hh, mm] = String(j.newTime).split(':').map(Number);
            if (hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59) {
              nextStart.setHours(hh, mm, 0, 0);
              ok = true;
            }
          }
          const subj = String(j.newSubject || '').trim();
          const nextSubj = subj && subj !== target.subject ? subj : parsed.newSubject;
          if (subj && subj !== target.subject) ok = true;
          if (ok) {
            const durMs = Math.max(15 * 60000, parsed.newEnd.getTime() - parsed.newStart.getTime());
            parsed = { changed: true, newStart: nextStart, newEnd: new Date(nextStart.getTime() + durMs), newSubject: nextSubj };
          }
        }
      } catch {}
    }
    if (!parsed.changed) {
      const msg = '找到「' + target.subject + '」（' + String(target.start || '').slice(5, 16) + '）啦～你想把它改成几点，或者改成什么标题呢？';
      if (!returnOnly) emitChatTurn(msg);
      return { ok: false, message: msg };
    }
    const res = await calendar.appleCaldav.updateEvent(target.eventUrl, {
      uid: target.uid,
      etag: target.etag,
      sequence: target.sequence,
      subject: parsed.newSubject,
      start: parsed.newStart,
      end: parsed.newEnd,
      notes: '由大肥鱼同步修改',
    });
    if (res && res.ok) {
      try { await refreshTodayCache(true); } catch {}
      const afterStr = calendar.formatDate(parsed.newStart).slice(5) + ' ' + calendar.formatTime(parsed.newStart);
      const beforeStr = String(target.start || '').slice(5, 16);
      const msg = `改好啦～已同步更新你的 iCloud 日历「${target.feedName || 'iCloud'}」：${afterStr}「${parsed.newSubject}」（原 ${beforeStr}），iPhone 日历几秒后就会同步更新～`;
      if (!returnOnly) {
        emitChatTurn(msg);
        triggerPostActionAssociation({ actionKind: 'calendar_modify', userText: text, resultText: msg });
      }
      return { ok: true, message: msg, before: beforeStr, after: afterStr, subject: parsed.newSubject };
    }
    const failMsg = '刚才往 iCloud 写入修改没成功（' + ((res && res.error) || '服务器拒绝') + '），我老实告诉你，还没改进去，你可以稍后再让我试一次。';
    if (!returnOnly) emitChatTurn(failMsg);
    return { ok: false, message: failMsg };
  } catch (error) {
    log('calendar modify intent failed: ' + ((error && error.message) || 'unknown'));
    const errMsg = '修改 iCloud 日历时出了点小异常，这次没改进去，待会儿可以再让我试一下～';
    if (!returnOnly) emitChatTurn(errMsg);
    return { ok: false, message: errMsg };
  }
}

async function handleCalendarDeleteIntent(text) {
  try {
    if (!calendar.appleCaldav || !calendar.appleCaldav.isConfigured()) {
      emitChatTurn('目前还没有连接 Apple iCloud 日历呢，连上以后就能直接帮你删日程啦～');
      return;
    }
    const winRange = resolveCalendarSearchWindow(text);
    calendar.appleCaldav.clearCache();
    const events = await calendar.readRange(winRange.from, winRange.to);
    const { target, candidates } = pickIcloudTargetEvent(events, text);
    if (!target) {
      if (candidates.length > 1) {
        const list = candidates.slice(0, 4).map((e, i) => `${i + 1}. ${String(e.start || '').slice(5, 16)}「${e.subject}」`).join('；');
        emitChatTurn('找到好几条日程：' + list + '，你想让我删哪一条呀？');
      } else {
        emitChatTurn('我在你的 iCloud 日历里没找到要删的那条日程呢。');
      }
      return;
    }
    const res = await calendar.appleCaldav.deleteEvent(target.eventUrl);
    if (res && res.ok) {
      try { await refreshTodayCache(true); } catch {}
      emitChatTurn(`删掉啦～已从你的 iCloud 日历「${target.feedName || 'iCloud'}」移除 ${String(target.start || '').slice(5, 16)}「${target.subject}」。`);
      return;
    }
    emitChatTurn('删除 iCloud 日程没成功（HTTP ' + ((res && res.status) || 'ERR') + '），这条日程目前还在日历里哦。');
  } catch (error) {
    log('calendar delete intent failed: ' + ((error && error.message) || 'unknown'));
    emitChatTurn('删除 iCloud 日程时出了点小异常，这条日程还在日历里哦。');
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
const SCREEN_LOOK_DESCRIBE_PROMPT = '你是桌面伴侣的眼睛。请客观、具体地用 2~3 句话说明这张电脑屏幕截图里主人此刻正在做什么（例如在看什么视频/番剧/直播、玩什么游戏、写什么代码/文档、浏览什么页面、看什么行情或遇到什么报错）。'
  + '必须说出画面里最显眼的真实具体内容，禁止只说“主人在忙/在使用电脑”这类空话；'
  + '仅对密码、密钥、手机号、银行卡或私聊具体原文做打码略过。';

let lastScreenPeekMemory = null;
function buildRecentScreenPeekContext(windowMs = 15 * 60 * 1000) {
  if (!lastScreenPeekMemory || !lastScreenPeekMemory.at) return '';
  const ageMs = Date.now() - lastScreenPeekMemory.at;
  if (ageMs > windowMs || ageMs < 0) return '';
  const mins = Math.max(0, Math.round(ageMs / 60000));
  const ago = mins <= 0 ? '刚刚' : (mins + ' 分钟前');
  return `[背景参考 · 你在${ago}悄悄瞄了一眼主人屏幕，当时看到画面内容是：${lastScreenPeekMemory.desc}；你随口对主人说了一句：「${lastScreenPeekMemory.comment}」。如果主人正在接话回应这件事，请自然衔接你刚看到的画面内容继续聊，不要装作没看过。]`;
}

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
    const act = activityMonitor.agentActivity();
    const appHint = act && (act.app || act.label || act.processName)
      ? ('（当前前台应用参考：' + String(act.app || act.label || act.processName).slice(0, 48) + '）')
      : '';

    // Stage 1（眼睛 · 统一 GLM-4V-Flash）：先客观提取屏幕上真实具体的活动内容，杜绝空泛套话
    const visionDesc = await vision.describeImage(
      frame.data,
      SCREEN_LOOK_DESCRIBE_PROMPT + (appHint ? ('\n' + appHint) : ''),
      { maxTokens: 240, timeoutMs: 30000 },
    );
    log('idle screen vision desc: ' + String(visionDesc || '').slice(0, 120));

    // Stage 2（大脑 · 角色自然搭话）：基于真实画面内容生成贴合大肥鱼人设的 1~2 句悄悄话
    let peekText = '';
    if (visionDesc) {
      try {
        const petName = typeof getPetName === 'function' ? getPetName() : '大肥鱼';
        const personaRes = await aiService.complete({
          forceGlm: true,
          maxTokens: 120,
          temperature: 0.85,
          systemPrompt: '你是住在主人电脑桌面的可爱伴侣「' + petName + '」，说话自然柔软、简短生活化，略带一点好奇或撒娇，绝不用客服腔或播报腔。',
          prompt: '主人好一会儿没理你了，你悄悄瞄了一眼电脑屏幕，看到画面内容是：' + visionDesc + '\n'
            + '请直接对着主人轻声随口聊 1~2 句话：必须自然提到画面里正在做的具体事情（比如某游戏/视频/代码/网页/行情等），像平时陪在旁边随口搭话；'
            + '禁止只说“你在忙吗/我等你”这类不涉及画面内容的空话，不要提“截图/抓图/过了多少分钟”，不要暴露密码或隐私原文。',
        });
        if (personaRes && personaRes.ok && personaRes.text) {
          peekText = String(personaRes.text).trim();
        }
      } catch (e) {
        log('idle screen persona fallback: ' + ((e && e.message) || 'unknown'));
      }
      if (!peekText) peekText = visionDesc;
    }
    if (!peekText) peekText = '（偷偷瞄了一眼屏幕……你在忙什么呀？）';

    // Stage 3（记忆衔接）：保存最近一次偷看记录 15 分钟，主人回话时自动注入 AI 对话上下文
    if (visionDesc) {
      lastScreenPeekMemory = { at: Date.now(), desc: visionDesc, comment: peekText };
    }
    log('idle screen comment: ' + String(peekText || '').slice(0, 100));
    emitChatTurn(peekText);
    pushMobileNotification({
      event: 'idlePeek',
      title: '大肥鱼偷偷看了一眼屏幕',
      body: peekText,
      priority: 'quiet',
    });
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
        const briefMsg = line ? '今天的安排：' + line + '。' : '今天没有安排，悠闲的一天呢～';
        emitChatTurn(briefMsg);
        pushMobileNotification({ event: 'dailyBrief', title: '大肥鱼 · 今日安排', body: briefMsg, priority: 'normal' });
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
    const msg = '叮咚～' + amount + unit + '到了！';
    emitChatTurn(msg);
    pushMobileNotification({ event: 'reminder', title: '大肥鱼 · 倒计时到点', body: msg, priority: 'normal' });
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


// 桌宠自己（Electron 各进程）的真实独占内存占用（优先 privateBytes，避免 5 个进程重复累加共享 DLL 虚报成 2G+）。
function petSelfUsage() {
  try {
    const metrics = app.getAppMetrics();
    if (!Array.isArray(metrics) || metrics.length === 0) return null;
    let memKB = 0;
    let wsKB = 0;
    let cpu = 0;
    for (const item of metrics) {
      if (!item) continue;
      if (item.memory) {
        const priv = item.memory.privateBytes;
        const ws = item.memory.workingSetSize;
        if (Number.isFinite(priv) && priv > 0) memKB += priv;
        else if (Number.isFinite(ws) && ws > 0) memKB += ws;
        if (Number.isFinite(ws) && ws > 0) wsKB += ws;
      }
      if (item.cpu && Number.isFinite(item.cpu.percentCPUUsage)) {
        cpu += item.cpu.percentCPUUsage;
      }
    }
    if (!memKB && !cpu) return null;
    return {
      memMB: Math.round(memKB / 1024),
      workingSetMB: Math.round(wsKB / 1024),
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
  let raw = '1.3';
  try {
    const p = JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8'));
    if (p && p.version) raw = String(p.version).trim();
  } catch {}
  const clean = raw.replace(/^(?:fu-)?v/i, '');
  const tag = 'fu-v' + clean;
  return { raw, tag, display: tag + '（大肥鱼桌宠（给fu的专属版））' };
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
let thermalFanBoostActive = false;
let thermalSavedFanSpeeds = {};

async function setAllFansPercent(targetPct, perChannelMap = null) {
  const listRes = await runFanCtl(['list']);
  const fans = listRes && listRes.ok && Array.isArray(listRes.value) ? listRes.value : [];
  if (!fans.length) return { ok: false, applied: [], saved: {} };
  const saved = {};
  const applied = [];
  for (const f of fans) {
    if (!f || !f.name) continue;
    if (f.value != null && Number.isFinite(Number(f.value))) {
      saved[f.name] = Math.round(Number(f.value));
    }
    const pct = (perChannelMap && perChannelMap[f.name] != null) ? Number(perChannelMap[f.name]) : Number(targetPct);
    const clamped = Math.max(0, Math.min(100, Math.round(pct)));
    const r = await runFanCtl(['set', f.name, String(clamped)]);
    if (r && r.ok) applied.push(f.name + '→' + clamped + '%');
  }
  return { ok: applied.length > 0, applied, saved };
}

function startHwAlerts() {
  setInterval(async () => {
    try {
      const hw = await hwmon.readSnapshot();
      if (!hw || hw.ok !== true) return;
      const cfg = hwConfigStore.get();
      const now = Date.now();
      const cpu = Number(hw.cpuLoad);
      const memRatio = Number(hw.memUsedGB) / Math.max(1, Number(hw.memTotalGB));
      const memPct = Number.isFinite(memRatio) ? memRatio * 100 : NaN;
      const cpuTemp = Number(hw.maxTemp);
      const gpuTemp = Number(hw.gpuTemp);

      if (thermalFanBoostActive) {
        const cpuSafe = !Number.isFinite(cpuTemp) || cpuTemp <= cfg.autoFanCpuRestoreC;
        const gpuSafe = !Number.isFinite(gpuTemp) || gpuTemp <= cfg.autoFanGpuRestoreC;
        if (!cfg.autoFanBoostEnabled || (cpuSafe && gpuSafe)) {
          const restore = await setAllFansPercent(50, Object.keys(thermalSavedFanSpeeds).length ? thermalSavedFanSpeeds : null);
          thermalFanBoostActive = false;
          thermalSavedFanSpeeds = {};
          log('thermal fan restore (silent): ' + (restore.applied.join(', ') || 'none'));
        }
      }

      const isCpuBoost = cfg.autoFanBoostEnabled && Number.isFinite(cpuTemp) && cpuTemp >= cfg.autoFanCpuTriggerC;
      const isGpuBoost = cfg.autoFanBoostEnabled && Number.isFinite(gpuTemp) && gpuTemp >= cfg.autoFanGpuTriggerC;
      if (isCpuBoost || isGpuBoost) {
        if (!thermalFanBoostActive) {
          const boost = await setAllFansPercent(cfg.autoFanTargetPct);
          if (boost.ok) {
            thermalFanBoostActive = true;
            thermalSavedFanSpeeds = boost.saved;
            log('thermal fan auto-' + cfg.autoFanTargetPct + '% (silent): cpu=' + cpuTemp + 'C gpu=' + gpuTemp + 'C ' + boost.applied.join(', '));
          }
        }
      }

      if (!cfg.alertsEnabled) return;
      if (now - hwAlertLastAt < 10 * 60 * 1000) return;

      const isCpuHot = Number.isFinite(cpuTemp) && cpuTemp >= cfg.cpuTempAlertC;
      const isGpuHot = Number.isFinite(gpuTemp) && gpuTemp >= cfg.gpuTempAlertC;
      if (isCpuHot || isGpuHot) {
        hwAlertLastAt = now;
        const msg = isCpuHot
          ? ('警报！CPU 温度飙到 ' + Math.round(cpuTemp) + '°C 了（阈值 ' + cfg.cpuTempAlertC + '°C），快看看散热或风扇！')
          : ('警报！显卡温度飙到 ' + Math.round(gpuTemp) + '°C 了（阈值 ' + cfg.gpuTempAlertC + '°C），注意一下机箱散热哦。');
        emitChatTurn(msg);
        pushMobileNotification({
          event: 'hardwareAlert',
          title: thermalFanBoostActive ? '大肥鱼 · 高温警报（已自动提速散热）' : '大肥鱼 · 高温警报',
          body: msg,
          priority: 'urgent',
        });
        showWindowsSystemNotification('大肥鱼 · 高温警报', msg);
        log('hw alert: temp cpu=' + cpuTemp + 'C gpu=' + gpuTemp + 'C');
      } else if (Number.isFinite(cpu) && cpu >= cfg.cpuLoadAlertPct) {
        hwAlertLastAt = now;
        const msg = '警报！CPU 已经 ' + cpu + '% 了（阈值 ' + cfg.cpuLoadAlertPct + '%），你是不是开太多了？';
        emitChatTurn(msg);
        pushMobileNotification({ event: 'hardwareAlert', title: '大肥鱼 · CPU 过载警报', body: msg, priority: 'urgent' });
        showWindowsSystemNotification('大肥鱼 · CPU 过载警报', msg);
        log('hw alert: cpu ' + cpu + '%');
      } else if (Number.isFinite(memPct) && memPct >= cfg.memAlertPct) {
        hwAlertLastAt = now;
        const msg = '警报！内存快满了，' + hw.memUsedGB + '/' + hw.memTotalGB + ' GB（阈值 ' + cfg.memAlertPct + '%）。';
        emitChatTurn(msg);
        pushMobileNotification({ event: 'hardwareAlert', title: '大肥鱼 · 内存爆满警报', body: msg, priority: 'urgent' });
        showWindowsSystemNotification('大肥鱼 · 内存爆满警报', msg);
        log('hw alert: memory ' + hw.memUsedGB + '/' + hw.memTotalGB + 'GB');
      }
    } catch (error) {
      /* silent */
    }
  }, 30 * 1000);
  log('hardware alerts + configurable thermal fan guard started');
}

// Absolute-time reminder: "23点38分提醒我" / "明天下午3点提醒我喝水" → self-scheduled.
const ABS_REMIND_PATTERN = /(今天|明天|后天|今晚|明早|明晚)?\s*(上午|下午|晚上|早上|凌晨)?\s*(\d{1,2})\s*[点:：]\s*(\d{1,2})?\s*分?\s*(?:提醒我|提醒一下|叫我|喊我|别忘了|记得)(.*)/i;
const REMINDER_LABEL = '大肥鱼的提醒';
const activeReminders = new Map();

function startAbsoluteReminder(text) {
  const parsed = parseReminderText(text, Date.now(), getPetName());
  if (!parsed) return false;
  const item = reminderCenter.add({ ...parsed, source: 'chat' });
  if (item) syncReminderToAppleCalendar(item).catch(() => {});
  if (!item) return false;
  const whenText = formatReminderWhen(item);
  const tag = item.urgent ? '（重要强提醒）' : '';
  emitChatTurn('好～' + whenText + ' 提醒你「' + item.label + '」' + tag + '。');
  log('reminder set id=' + item.id + ' at=' + whenText + ' repeat=' + item.repeat + ' urgent=' + item.urgent + ' label=' + item.label);
  return true;
}

// ---------- 系统电源指令：关机 / 重启 / 注销 / 锁屏（2026-12-07） ----------
// 聊天里需二次确认（30 秒内回「确认」）；Telegram 用明确斜杠命令直接执行。
const POWER_ACTIONS = {
  shutdown: { label: '关机', cmd: ['/s', '/t', '8'], tip: '8 秒后关机' },
  reboot: { label: '重启', cmd: ['/r', '/t', '8'], tip: '8 秒后重启' },
  logoff: { label: '注销', cmd: ['/l'], tip: '马上注销' },
  sleep: { label: '睡眠', cmd: null, tip: '马上进入睡眠' },
  lock: { label: '锁屏', cmd: null, tip: '马上锁屏' },
};
let pendingPowerAction = null;
let pendingPowerAt = 0;

function matchPowerAction(text) {
  const s = String(text || '').trim().replace(/[！!。？?～~\s]+$/, '');
  if (/^(?:执行)?关机(?:指令)?$/.test(s)) return 'shutdown';
  if (/^(?:执行)?重启(?:电脑|指令)?$/.test(s)) return 'reboot';
  if (/^(?:执行)?注销(?:指令)?$/.test(s)) return 'logoff';
  if (/^(?:执行)?(?:睡眠|休眠)(?:电脑|指令)?$/.test(s)) return 'sleep';
  if (/^(?:执行)?锁屏(?:指令)?$/.test(s)) return 'lock';
  return '';
}

function executePowerAction(action) {
  const def = POWER_ACTIONS[action];
  if (!def) return false;
  pendingPowerAction = null;
  try {
    if (action === 'lock') {
      execFile('rundll32.exe', ['user32.dll,LockWorkStation'], { windowsHide: true });
    } else if (action === 'sleep') {
      execFile('powershell.exe', [
        '-NoProfile', '-WindowStyle', 'Hidden', '-Command',
        'Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Application]::SetSuspendState("Suspend", $false, $false)',
      ], { windowsHide: true });
    } else {
      execFile('shutdown.exe', def.cmd, { windowsHide: true });
    }
    log('system power action: ' + action);
    emitChatTurn('好～正在' + def.label + '（' + def.tip + '）。');
    return true;
  } catch (error) {
    log('system power action failed: ' + ((error && error.message) || 'unknown'));
    emitChatTurn('执行' + def.label + '失败了：' + ((error && error.message) || '权限不足') + '。');
    return false;
  }
}

function handlePowerIntent(text) {
  const raw = String(text || '').trim();
  if (!raw || raw.length > 20) return false;
  if (pendingPowerAction && (Date.now() - pendingPowerAt) < 30000) {
    if (/^(确认|确定|执行|好的?|可以|yes|ok)$/i.test(raw)) {
      return executePowerAction(pendingPowerAction);
    }
    pendingPowerAction = null;
  }
  const action = matchPowerAction(raw);
  if (!action) return false;
  const def = POWER_ACTIONS[action];
  pendingPowerAction = action;
  pendingPowerAt = Date.now();
  emitChatTurn('确定要' + def.label + '吗？30 秒内回复「确认」我就执行～');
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

// 联想思维大脑（优先走已配置的 DeepSeek API 额度，低余额/故障自动回退内置免费 GLM）：
// 1) 每轮聊天后动态刷新底部 3 枚快捷联想气泡；
// 2) 本地 0-Token 动作（扫邮箱、查快递、记账、改日历、查盯梢等）完成后自动联想下一步建议与快捷按钮。
const associativeBrain = createAssociativeBrain({
  aiService,
  getPetName: () => (typeof getPetName === 'function' ? getPetName() : '大肥鱼'),
  getCapabilities: () => {
    const caps = [
      'Apple iCloud日历增删改',
      '持久化提醒与每日强提醒',
      '二游更新日历与日课/月卡追踪',
      '三谋/率土独立区服管家',
      '食料库与饮食记录',
      'Google Maps精确到达路线规划',
      '天气与联网速查',
    ];
    try {
      const mSnap = mailParcel && typeof mailParcel.getSnapshot === 'function' ? mailParcel.getSnapshot() : null;
      if (mSnap && ((mSnap.accounts && mSnap.accounts.length > 0) || (mSnap.parcels && mSnap.parcels.length > 0))) {
        caps.push('多邮箱IMAP自动归档与快递追踪');
      }
    } catch {}
    try {
      const lSnap = expenseLedger && typeof expenseLedger.getSnapshot === 'function' ? expenseLedger.getSnapshot() : null;
      if (lSnap && ((lSnap.transactions && lSnap.transactions.length > 0) || (lSnap.banks && Object.values(lSnap.banks).some((b) => b && b.balance != null)))) {
        caps.push('银行记账与账单对账');
      }
    } catch {}
    return caps.join('、');
  },
  onSuggestions: (chips) => {
    try {
      sendAgentEvent({ kind: 'chat_suggestions', channel: 'chat', suggestions: chips });
    } catch {}
  },
  log: (line) => log(line),
});

const assocTelegramPrompts = new Map();
function registerAssocTelegramButtons(chatId, chips) {
  const now = Date.now();
  for (const [k, v] of assocTelegramPrompts.entries()) {
    if (!v || now - v.at > 30 * 60 * 1000) assocTelegramPrompts.delete(k);
  }
  const list = Array.isArray(chips) ? chips.slice(0, 3) : [];
  if (!list.length) return null;
  const row = [];
  for (let i = 0; i < list.length; i++) {
    const tok = Math.random().toString(36).slice(2, 9);
    assocTelegramPrompts.set(tok, { chatId: String(chatId), text: list[i], at: now });
    row.push({ text: '✦ ' + list[i].slice(0, 12), callback_data: 'assoc:' + tok });
  }
  return { inline_keyboard: [row] };
}

const recentLocalActions = [];
function recordLocalActionMemory({ actionKind = 'local_action', userText = '', resultText = '', followUp = '', chips = [], meta = null } = {}) {
  const cleanRes = String(resultText || '').trim();
  if (!cleanRes) return null;
  const entry = {
    at: Date.now(),
    actionKind: String(actionKind || 'local_action'),
    userText: String(userText || '').trim().slice(0, 140),
    resultText: cleanRes.slice(0, 950),
    followUp: String(followUp || '').trim().slice(0, 160),
    chips: Array.isArray(chips) ? chips.slice(0, 3) : [],
    meta: meta && typeof meta === 'object' ? { ...meta } : null,
  };
  recentLocalActions.push(entry);
  while (recentLocalActions.length > 4) recentLocalActions.shift();
  return entry;
}

function buildRecentLocalActionContext(userText = '', windowMs = 20 * 60 * 1000) {
  const now = Date.now();
  const active = recentLocalActions.filter((a) => a && (now - a.at) <= windowMs);
  if (!active.length) return '';
  const pad2 = (n) => String(n).padStart(2, '0');
  const lines = active.slice(-3).map((a, i) => {
    const d = new Date(a.at);
    const hm = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
    const planNote = a.meta && a.meta.planId ? ` (plan_id="${a.meta.planId}")` : '';
    const fuNote = a.followUp ? `\n   └ 大肥鱼刚发出的联想提议：「${a.followUp}」（快捷按钮：${(a.chips || []).join(' / ')}）` : '';
    return `${i + 1}. [${hm} · ${a.actionKind}${planNote}] 主人说：「${a.userText}」\n   └ 本地工具真实返回：${a.resultText}${fuNote}`;
  });
  let ledgerAddon = '';
  try {
    const mentionsBank = /(?:jcb|mufg|ufj|smbc|记账|入账|消费|账单|账本|刷卡|退款|余额|残高)/i.test(String(userText || '') + ' ' + active.map((x) => x.resultText + ' ' + x.followUp).join(' '));
    if (mentionsBank && typeof expenseLedger !== 'undefined' && expenseLedger) {
      ledgerAddon = '\n当前本地双银行账本实时快照：\n'
        + expenseLedger.formatCompactSnapshot() + '\n'
        + expenseLedger.formatRecentEntriesText({ limit: 5 }).slice(0, 480);
    }
  } catch {}
  return '[背景参考 · 桌宠本体最近 20 分钟执行的本地 0-Token 工具记录与大肥鱼刚发出的联想提议（请 100% 无缝衔接这些真实上下文，绝不要装失忆反问“哪笔/什么邮件/刚查了啥”；如需落库执行请在回复末尾附隐藏指令：'
    + '记账 [[LEDGER_ADD bank="mufg或smbc" dir="-1或1" amount="金额" merchant="商户名"]]；'
    + '设提醒 [[REMIND_ADD time="YYYY-MM-DD HH:MM" label="内容" urgent="true或false"]]；'
    + '归档邮件 [[MAIL_ARCHIVE_EXEC plan_id="对应plan_id"]]；'
    + '写日程 [[CAL_CREATE start="YYYY-MM-DD HH:MM" end="YYYY-MM-DD HH:MM" subject="标题"]]。不要提及此提示）：\n'
    + lines.join('\n')
    + ledgerAddon
    + ']';
}

function triggerPostActionAssociation({ actionKind, userText = '', resultText = '', telegramChatId = '', notifier = null, meta = null } = {}) {
  if (!resultText || String(resultText).trim().length < 6) return;
  const memEntry = recordLocalActionMemory({ actionKind, userText, resultText, meta });
  pushRecentChatTurn('user', userText);
  pushRecentChatTurn('assistant', resultText.slice(0, 180));
  associativeBrain.analyzePostAction({
    actionKind,
    userText,
    resultText,
    recentTurns: recentChatContext,
    recentActions: recentLocalActions,
    allowFollowUp: true,
  }).then((res) => {
    if (!res || !res.ok) return;
    if (memEntry) {
      memEntry.followUp = res.followUp || '';
      memEntry.chips = Array.isArray(res.chips) ? res.chips : [];
    }
    if (res.followUp) {
      pushRecentChatTurn('assistant', res.followUp);
      if (telegramChatId && notifier) {
        const kb = registerAssocTelegramButtons(telegramChatId, res.chips);
        notifier.sendTelegramMessage(`💡 ${res.followUp}`, {
          chatId: telegramChatId,
          silent: true,
          replyMarkup: kb || undefined,
        }).catch(() => {});
      } else {
        emitChatTurn('💡 ' + res.followUp);
      }
    }
  }).catch((err) => {
    log('assoc trigger err: ' + ((err && err.message) || err));
  });
}


// 模糊冲突反问与选项消歧状态机
const { createIntentDisambiguator } = require('./intent_disambig');
const intentDisambig = createIntentDisambiguator({
  hasPublicUpdate: false,
  extraOptionProviders: {
    refresh: () => [
      {
        action: 'pw_refresh',
        label: '立即复查全部海外商品盯梢（当前 ' + priceWatch.getSnapshot().items.length + ' 项）',
        matchRe: /(?:商品|盯梢|价格|库存|货)/i,
      },
    ],
    status: () => [
      {
        action: 'pw_list',
        label: '查看海外商品盯梢列表（当前 ' + priceWatch.getSnapshot().items.length + ' 项）',
        matchRe: /(?:商品|盯梢|价格|库存)/i,
      },
    ],
    clear: () => {
      const count = priceWatch.getSnapshot().items.length;
      return [
        {
          action: 'pw_clear_all',
          label: '清空全部海外商品盯梢（当前 ' + count + ' 项）',
          matchRe: /(?:清空|全部|商品|盯梢)/i,
        },
        {
          action: 'pw_list',
          label: '查看当前在盯商品列表（再单独选删哪一项）',
          matchRe: /(?:列表|查看|单独|哪一)/i,
        },
      ];
    },
  },
  customDetectors: [
    (s) => {
      if (/^(?:帮我|请)?(?:更新|更新一下)[吧呀呢哦~～!！。.s]*$/i.test(s)) {
        return {
          topic: 'private_update',
          question: '你想让我更新或查看哪一项呀？（直接回数字就行）',
          options: [
            {
              action: 'pw_refresh',
              label: '立即复查全部海外商品盯梢价格与库存',
              matchRe: /(?:商品|盯梢|价格|库存)/i,
            },
            {
              action: 'version_query',
              label: '查看桌宠当前版本号',
              matchRe: /(?:版本|桌宠)/i,
            },
          ],
        };
      }
      return null;
    },
  ],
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
    if (act === 'pw_list') {
      emitChatTurn('🛍 当前海外商品盯梢列表：\n' + priceWatch.formatBriefText());
      return localAck();
    }
    if (act === 'pw_clear_all') {
      const r = priceWatch.clearAll();
      emitChatTurn(r.count > 0 ? ('好哒，已经帮你清空全部 ' + r.count + ' 个商品盯梢啦～') : '当前本来就没有在盯梢的商品哦～');
      return localAck();
    }
    if (act === 'pw_remove_one') {
      const id = opt.payload && opt.payload.id;
      const r = priceWatch.removeItem(id || '');
      emitChatTurn(r.ok ? ('好哒，已停止盯梢「' + (r.removed.title || r.removed.url) + '」～') : '这条商品已经不在盯梢列表里啦～');
      return localAck();
    }
    if (act === 'pw_refresh') {
      emitChatTurn('好呀，正在为你逐个复查盯梢商品的最新价格和库存，稍等几秒…');
      (async () => {
        await priceWatch.refreshAll({ emitAlerts: true });
        emitChatTurn('🛍 复查完成！当前状态：\n' + priceWatch.formatBriefText());
      })().catch(() => {});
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
    // 0. 聊天快捷重启桌宠 & 三谋/率土独立区服管家指令
    if (RESTART_PET_PATTERN.test(trimmedText)) {
      emitChatTurn('好呀，我先眨个眼重启一下，马上回来～');
      setTimeout(() => restartPetApp('chat'), 1400);
      return localAck();
    }
    if (typeof slgTracker !== 'undefined' && slgTracker && /(?:三谋|三国[:：]?谋定天下|率土|我的区服|查区服|区服列表|解绑区服|切换区服|更新霸业|更新开服日)/.test(trimmedText)) {
      (async () => {
        try {
          const slgReply = await slgTracker.tryHandleChatCommand(trimmedText);
          if (slgReply) emitChatTurn(slgReply);
        } catch {}
      })();
      if (/^(?:帮我|请)?(?:绑定|登记|添加|新增|录入|建档|切换|切到|解绑|删除|更新|修改|我的区服|查区服|区服列表|查三谋|查率土)|(?:查|看|刷新)?(?:三谋|率土)(?:官方)?(?:公告|维护|合服|更新)/.test(trimmedText)
        || (/(?:三谋|率土)/.test(trimmedText) && /(?:提醒|打城|开关|攻城|洛阳|集合|新手期)/.test(trimmedText) && /(?:\d{1,2}\s*[:：]\s*\d{2}|\d{1,2}\s*点|\d+\s*(?:分钟|小时)后)/.test(trimmedText))) {
        return localAck();
      }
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
    // 0.35 聊天面板直接触发 Telegram / 手机推送测试或发送指定消息（本地直接走 mobileNotifier，绝不让 AI 幻觉吐 DSML 工具标签）
    {
      const tgTestRe = /^(?:请|帮我|麻烦)?(?:向我|给我|往我|发到|推到|推送到|给|向|往)?(?:我)?(?:的)?(?:telegram|tg|telebot|电报|手机)(?:里|上)?(?:发|发送|推|推送)(?:一?个|一?条)?(?:测试|test)(?:消息|通知|一下)?[吧呀呢哦~～!！。.\s]*$/i;
      const tgTestRe2 = /^(?:请|帮我|麻烦)?(?:测试|测一下|发个?测试)(?:一下)?(?:telegram|tg|telebot|电报|手机)(?:推送|通知|消息|通道)?[吧呀呢哦~～!！。.\s]*$/i;
      const tgCustomMatch = trimmedText.match(/^(?:请|帮我|麻烦)?(?:向我|给我|往我|发到|推到|推送到|给|向|往)?(?:我)?(?:的)?(?:telegram|tg|telebot|电报)(?:里|上)?(?:发|发送|推|推送)(?:一?条|一?句|消息|通知)?[：:\s]+(.+)$/i);
      if (tgTestRe.test(trimmedText) || tgTestRe2.test(trimmedText)) {
        (async () => {
          if (!mobileNotifier || !mobileNotifier.telegramReady()) {
            emitChatTurn('当前 Telegram 推送还没配置好或未开启哦，去「设置 → 手机推送」检查一下 Bot Token 和 Chat ID 吧～');
            return;
          }
          const now = new Date();
          const hm = String(now.getHours()).padStart(2, '0') + ':' + String(now.getMinutes()).padStart(2, '0');
          const res = await mobileNotifier.sendTelegramMessage(`📱 测试消息来啦！桌面聊天面板 ↔ Telegram 通道畅通 ✅（${hm}）`);
          if (res && res.ok) {
            emitChatTurn('好哒，已经给你的 Telegram 发了一条测试消息啦～手机看一眼收到没！');
          } else {
            emitChatTurn('往 Telegram 发测试消息失败了：' + ((res && (res.error || res.skipped)) || '网络异常'));
          }
        })().catch((e) => emitChatTurn('发 Telegram 测试消息出错了：' + ((e && e.message) || 'unknown')));
        return localAck();
      }
      if (tgCustomMatch && tgCustomMatch[1] && tgCustomMatch[1].trim()) {
        const msgBody = tgCustomMatch[1].trim();
        (async () => {
          if (!mobileNotifier || !mobileNotifier.telegramReady()) {
            emitChatTurn('当前 Telegram 推送还没配置好哦，去「设置 → 手机推送」检查一下吧～');
            return;
          }
          const res = await mobileNotifier.sendTelegramMessage(`💬 来自桌面大肥鱼：\n${msgBody}`);
          if (res && res.ok) {
            emitChatTurn('好哒，已经帮你把「' + msgBody.slice(0, 40) + '」发到 Telegram 啦～');
          } else {
            emitChatTurn('发给 Telegram 失败了：' + ((res && (res.error || res.skipped)) || '网络异常'));
          }
        })().catch((e) => emitChatTurn('发给 Telegram 出错了：' + ((e && e.message) || 'unknown')));
        return localAck();
      }
    }
    const pwIntent = parsePriceWatchChatIntent(trimmedText);
    if (pwIntent) {
      if (pwIntent.action === 'list') {
        emitChatTurn('🛍 当前海外商品盯梢列表：\n' + priceWatch.formatBriefText());
        return localAck();
      }
      if (pwIntent.action === 'clear_all') {
        const r = priceWatch.clearAll();
        emitChatTurn(r.count > 0 ? ('好哒，已经帮你清空全部 ' + r.count + ' 个商品盯梢啦～') : '当前本来就没有在盯梢的商品哦～');
        return localAck();
      }
      if (pwIntent.action === 'remove') {
        const r = priceWatch.removeItem(pwIntent.query);
        if (r.ok) {
          emitChatTurn('好哒，已停止盯梢「' + (r.removed.title || r.removed.url) + '」～');
        } else if (r.needChoice) {
          const snapItems = priceWatch.getSnapshot().items;
          const opts = snapItems.slice(0, 8).map((it) => ({
            action: 'pw_remove_one',
            label: '停止盯梢：' + priceWatch.formatItemSummary(it),
            payload: { id: it.id },
            matchRe: it.siteLabel ? new RegExp(String(it.siteLabel).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i') : null,
          }));
          opts.push({ action: 'pw_clear_all', label: '全部清空盯梢（共 ' + snapItems.length + ' 项）', matchRe: /(?:全部|清空|全删)/i });
          const choice = intentDisambig.openChoice({
            originalText: trimmedText,
            topic: 'pw_remove_choice',
            question: '当前有多个在盯商品，你想停止哪一个呀？（直接回数字就行）',
            zeroLabel: '都不删，先留着',
            zeroMode: 'cancel',
            options: opts,
          });
          emitChatTurn(choice ? choice.promptText : ('当前有多个在盯商品，直接回我「取消盯梢 1」或「清空盯梢」就能删掉哦：\n' + priceWatch.formatBriefText()));
        } else {
          emitChatTurn('没在盯梢列表里找到对应商品哦，你可以发「查看盯梢」看看列表，或发「清空盯梢」全部清掉～');
        }
        return localAck();
      }
      if (pwIntent.action === 'refresh') {
        emitChatTurn('好呀，正在为你逐个复查盯梢商品的最新价格和库存，稍等几秒…');
        (async () => {
          await priceWatch.refreshAll({ emitAlerts: true });
          emitChatTurn('🛍 复查完成！当前状态：\n' + priceWatch.formatBriefText());
        })().catch(() => {});
        return localAck();
      }
      if (pwIntent.action === 'add') {
        emitChatTurn('收到！正在先帮你读取这个商品的当前价格和库存，请稍等几秒…');
        (async () => {
          const r = await priceWatch.addItem({ url: pwIntent.url, targetPrice: pwIntent.targetPrice });
          if (!r || !r.ok) {
            emitChatTurn((r && r.message) || '添加商品盯梢失败了，请检查链接是否完整～');
            return;
          }
          const it = r.item;
          const note = it.lastError ? ('\n（提示：' + it.lastError + '）') : '';
          emitChatTurn('好哒，已经帮你盯上啦！\n' + priceWatch.formatItemSummary(it) + '\n之后每 ' + priceWatch.getSnapshot().config.intervalMinutes + ' 分钟左右会悄悄帮你看一眼，一旦售罄/被买走、补货或价格变动，立刻推消息给你～' + note);
        })().catch((e) => emitChatTurn('读取商品页面时出错了：' + ((e && e.message) || '网络异常')));
        return localAck();
      }
    }
    // 双银行记账/对账口语直达（0 Token）
    const ldgIntent = parseExpenseLedgerChatIntent(trimmedText);
    if (ldgIntent && typeof expenseLedger !== 'undefined' && expenseLedger) {
      if (ldgIntent.action === 'set_balance') {
        const r = expenseLedger.setBalance(ldgIntent.bank, ldgIntent.amount, '桌面口语更新残高');
        emitChatTurn(r.ok ? `✅ 记好啦！${r.label} 残高已更新为 ¥${r.balance.toLocaleString()}\n${expenseLedger.formatCompactSnapshot()}` : `⚠️ ${r.error}`);
        return localAck();
      }
      if (ldgIntent.action === 'add_entry') {
        const r = expenseLedger.addEntry({ bank: ldgIntent.bank, dir: ldgIntent.dir, amount: ldgIntent.amount, merchant: ldgIntent.merchant, source: 'desktop-chat' });
        emitChatTurn(r.ok ? `✅ 已记入 ${ldgIntent.bank.toUpperCase()}：${ldgIntent.dir > 0 ? '+' : '-'}¥${ldgIntent.amount.toLocaleString()}｜${ldgIntent.merchant}` : `⚠️ ${r.error}`);
        return localAck();
      }
      if (ldgIntent.action === 'bills') {
        const outText = expenseLedger.formatPendingBillsText();
        emitChatTurn(outText);
        triggerPostActionAssociation({ actionKind: 'ledger_bills', userText: trimmedText, resultText: outText });
        return localAck();
      }
      if (ldgIntent.action === 'recent') {
        const outText = expenseLedger.formatRecentEntriesText({ bank: ldgIntent.bank, limit: 12 });
        emitChatTurn(outText);
        triggerPostActionAssociation({ actionKind: 'ledger_recent', userText: trimmedText, resultText: outText });
        return localAck();
      }
      if (ldgIntent.action === 'search') {
        const sr = expenseLedger.searchTransactions({ query: ldgIntent.query, amount: ldgIntent.amount });
        const outText = expenseLedger.formatSearchReply(sr, { includeRefundFocus: Boolean(ldgIntent.includeRefundFocus) });
        emitChatTurn(outText);
        triggerPostActionAssociation({ actionKind: 'ledger_search', userText: trimmedText, resultText: outText });
        return localAck();
      }
      const ldgSumText = expenseLedger.formatSummaryText({ bank: ldgIntent.bank || '', monthHint: ldgIntent.monthHint || 'current' });
      emitChatTurn(ldgSumText);
      triggerPostActionAssociation({ actionKind: 'ledger_summary', userText: trimmedText, resultText: ldgSumText });
      return localAck();
    }
    // Gmail 邮箱整理归档 + 快递追踪双路自然口语入口
    const mpIntent = parseMailParcelChatIntent(trimmedText);
    if (mpIntent && typeof mailParcel !== 'undefined' && mailParcel) {
      if (mpIntent.domain === 'parcel' && mpIntent.action === 'done') {
        const r = mailParcel.markParcelDone(mpIntent.query, true);
        emitChatTurn(r.ok ? `✅ 已标记签收完成：${r.parcel.itemName}（${r.parcel.trackingNo}）` : '⚠️ 没找到对应在途快递，说「看看快递」确认序号吧～');
        return localAck();
      }
      if (mpIntent.domain === 'parcel' && (mpIntent.action === 'list' || mpIntent.action === 'list_detailed')) {
        (async () => {
          await mailParcel.hydrateParcelSummaries();
          const outText = '📦 已拉取快递详单（含发出方与邮件货物摘要）：\n\n' + mailParcel.formatParcelsBriefText();
          emitChatTurn(outText);
          triggerPostActionAssociation({ actionKind: 'parcel_list', userText: trimmedText, resultText: outText });
        })().catch(() => emitChatTurn('📦 当前在途快递：\n' + mailParcel.formatParcelsBriefText()));
        return localAck();
      }
      if (mpIntent.domain === 'parcel' && mpIntent.action === 'refresh') {
        emitChatTurn('📦 正在刷新全部在途快递的最新物流节点，稍等几秒…');
        (async () => {
          await mailParcel.refreshAllParcels({ emitAlerts: false });
          const outText = '📦 快递最新状态：\n' + mailParcel.formatParcelsBriefText();
          emitChatTurn(outText);
          triggerPostActionAssociation({ actionKind: 'parcel_refresh', userText: trimmedText, resultText: outText });
        })().catch((e) => emitChatTurn('刷新快递失败：' + ((e && e.message) || '网络异常')));
        return localAck();
      }
      if (mpIntent.domain === 'parcel' && mpIntent.action === 'add') {
        (async () => {
          const r = await mailParcel.addParcel({
            trackingNo: mpIntent.trackingNo,
            carrier: mpIntent.carrier,
            itemName: mpIntent.itemName,
            source: 'manual',
            emitVoice: true,
          });
          if (!r || !r.ok) {
            emitChatTurn('⚠️ 录入快递失败：' + ((r && r.error) || '请检查单号'));
            return;
          }
          if (r.duplicate) return;
          emitChatTurn('✅ 已手动加入快递追踪卡片：\n' + mailParcel.formatParcelLine(r.parcel));
        })().catch((e) => emitChatTurn('录入快递出错：' + ((e && e.message) || '异常')));
        return localAck();
      }
      if (mpIntent.domain === 'mail') {
        if (mpIntent.action === 'digest') {
          const outText = mailParcel.flushMailDigestNow({ slotLabel: '手动提前汇报', emitAlert: false, clearQueue: true }).text;
          emitChatTurn(outText);
          triggerPostActionAssociation({ actionKind: 'mail_digest', userText: trimmedText, resultText: outText });
          return localAck();
        }
        if (!mailParcel.isGmailConfigured()) {
          emitChatTurn('✉️ 还没绑定 Gmail 应用专用密码哦～请在右上角设置面板的「快递追踪 × Gmail 多账号绑定」里填写，或发 /mail_setup！');
          return localAck();
        }
        emitChatTurn('✉️ 正在巡检 Gmail 邮件并自动抓快递单号，稍等几秒…');
        (async () => {
          const r = await mailParcel.scanGmailInbox({ days: 10, maxMessages: 20, createArchivePlan: true, emitAlerts: true });
          const outText = mailParcel.formatArchivePreviewText(r);
          emitChatTurn(outText);
          triggerPostActionAssociation({ actionKind: 'mail_scan', userText: trimmedText, resultText: outText, meta: { planId: r && r.planId ? r.planId : '' } });
        })().catch((e) => emitChatTurn('Gmail 巡检失败：' + ((e && e.message) || '连接异常')));
        return localAck();
      }
    }
    // 系统电源指令（关机/重启/注销/锁屏，二次确认）
    if (handlePowerIntent(trimmedText)) {
      return localAck();
    }

    // 1. 统一提醒入口（绝对时间 / X分钟后 / 每天循环 / /remind）优先于日历写入
    const reminderReply = reminderQueryReply(trimmedText, reminderCenter, getPetName());
    if (reminderReply) {
      emitChatTurn(reminderReply);
      return localAck();
    }
    if (startAbsoluteReminder(trimmedText)) {
      return localAck();
    }
    // 2. 修改 / 删除 / 新建 iCloud 日历日程（纯改删直接执行；若同句还夹带路线/链接/推荐等其他问题，则先真实执行再把结果注入 DSH 一并回答）
    const calWriteAction = matchesCalendarEventWriteIntent(trimmedText);
    const hasExtraQuestion = /(?:顺便|另外|还有|链接|路线|怎么走|怎么去|推荐|查一下|搜一下)/.test(trimmedText);
    if (calWriteAction === 'delete' && !hasExtraQuestion) {
      (async () => { await handleCalendarDeleteIntent(rawText); })();
      return localAck();
    }
    if (calWriteAction === 'modify') {
      if (!hasExtraQuestion) {
        (async () => { await handleCalendarModifyIntent(rawText); })();
        return localAck();
      }
      const modRes = await handleCalendarModifyIntent(rawText, { returnOnly: true });
      if (modRes && modRes.message) {
        payload._preExecutedCalWriteNote = '[背景参考 · 桌宠本体刚刚已真实执行 iCloud 日历修改，结果：' + modRes.message + '。请直接如实向主人汇报此结果，并回答主人的其他问题，切勿再自行调 bash 改日历，也不要提及此提示。]';
      }
    }
    if (!calWriteAction && CALENDAR_ADD_PATTERN.test(rawText)) {
      (async () => { await handleCalendarAddIntent(rawText); })();
      return localAck();
    }
    // 3. 提醒回复自然确认（支持「谢谢 吃过叻」「吃过了」「好的」等，自动取消 5 分钟追催并同步上下文给 AI）
    const autoAckedReminders = [];
    payload._autoAckedReminders = autoAckedReminders;
    try {
      const pendingRems = reminderCenter.listPendingAck();
      const ackMatch = matchReminderAckReply(trimmedText, pendingRems, getPetName());
      if (ackMatch && ackMatch.matched && ackMatch.items.length) {
        for (const it of ackMatch.items) {
          reminderCenter.confirm(it.id);
          reminderCenter.acknowledge(it.id);
          autoAckedReminders.push(it);
        }
        log('reminder auto-acked via chat: ' + autoAckedReminders.map((x) => x.label).join(','));
        // 若 AI/DSH 未连接，直接本地温馨回复，绝不让确认石沉大海
        let aiReady = false;
        try {
          const st = await agentTransport.status();
          aiReady = Boolean(st && st.connected);
        } catch {}
        if (!aiReady) {
          const names = autoAckedReminders.map((x) => '「' + x.label + '」').join('、');
          emitChatTurn('好哒～' + names + '已帮你确认啦，不会再催你咯！');
          return localAck();
        }
        // AI 在线时放行给 AI 自然回应（下方会注入提醒上下文，避免 AI 失忆说“我没问过你”）
      }
    } catch {}
    const DISMISS_PATTERN = /^(知道了|收到|好的|好滴|嗯嗯|明白|了解)[。！!~～]?$/;
    if (!autoAckedReminders.length && DISMISS_PATTERN.test(trimmedText)) {
      try { reminderCenter.acknowledge(); } catch {}
      emitChatTurn(['嗯，记得哦～', '那我盯着你哦，别忘了。', '好～记得休息一下'][Math.floor(Math.random() * 3)]);
      return localAck();
    }
    // 4. 秒表与倒计时（秒表运行中优先响应「停止计时」）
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
    let domainInjected = false;
    if (payload && payload._preExecutedCalWriteNote) {
      injected.push(payload._preExecutedCalWriteNote);
      domainInjected = true;
    }
    try {
      const remCtx = buildRecentReminderContext(reminderCenter, payload._autoAckedReminders || []);
      if (remCtx) injected.push(remCtx);
      const peekCtx = buildRecentScreenPeekContext();
      if (peekCtx) injected.push(peekCtx);
      const localActCtx = buildRecentLocalActionContext(rawText);
      if (localActCtx) injected.push(localActCtx);
    } catch {}

    // 5. 日程查询 → 注入对应日期范围给 DSH 自然回答
    if (!forceNormalChat && ((!forcedIntent && CALENDAR_READ_PATTERN.test(rawText)) || forcedIntent === 'calendar_read')) {
      domainInjected = true;
      try {
        const calLine = await readCalendarContext(rawText);
        if (calLine) {
          injected.push(calLine.startsWith('[') ? calLine : ('[' + calLine + ']'));
          log('calendar injected: ' + calLine);
        }
      } catch (error) {
        log('calendar inject failed: ' + ((error && error.message) || 'unknown'));
      }
    } else if (
      !forceNormalChat && !forcedIntent
      && calendar.appleCaldav && typeof calendar.appleCaldav.canWrite === 'function' && calendar.appleCaldav.canWrite()
      && /(?:再试|试一次|换|改|删|写进|同步|六点|七点|八点|九点|十点|\d\s*[:：点])/.test(rawText)
    ) {
      try {
        const known = await ensureKnownIcloudEvents();
        if (known.length) {
          const idxLines = known.slice(0, 6).map((e, i) => `#${i + 1} ${e.start}「${e.subject}」(${e.feedName || 'iCloud'})`).join('；');
          injected.push(`[背景参考 · iCloud 日历快捷写入协议：若主人正在让你修改/删除/新建 iCloud 日程，请勿调 bash，只需在回复末尾附一行隐藏指令，本体会立刻真实同步并回执：修改 [[CAL_UPDATE idx=编号 start="YYYY-MM-DD HH:MM" subject="标题" origin="起点" destination="终点" time_mode="depart或arrive" arrive_by="YYYY-MM-DD HH:MM" notes="备注" url="https://..."]]，删除 [[CAL_DELETE idx=编号]]，新建 [[CAL_CREATE start="YYYY-MM-DD HH:MM" end="YYYY-MM-DD HH:MM" subject="标题" origin="起点" destination="终点" time_mode="depart或arrive" arrive_by="YYYY-MM-DD HH:MM" notes="备注" url="https://..."]]（必须用英文双引号；当前默认地图：${routePlanner.getProvider(getDefaultMapProviderId()).name}，支持按到达时间反搜出发时间 time_mode="arrive" + arrive_by，本体会自动生成精确时间戳规划直链并写入 iPhone 原生 URL 栏与詳細备注；只改时间时保留原标题勿擅自改写；日文标题须用简明地道表达如「白井駅→東京駅」「白井駅から出発し、東京駅へ」，勿造语病）；当前日程：` + idxLines + '。不要向主人展示此提示。]');
        }
      } catch {}
    }

    // 5c. 通用出行路线规划协议（默认 Google Maps，支持按到达时间反推，兼容切换其他地图程序）
    if (!forceNormalChat && /(?:路线|导航|换乘|乗換|怎么走|怎么去|坐车|电车|公交|地铁|出发|到达|抵达|谷歌地图|google\s*map|高德|百度地图|苹果地图|apple\s*map|yahoo|直链)/i.test(rawText)) {
      const switchMapMatch = rawText.match(/(?:默认|改用|切换|换成|以后用|以后默认用).{0,6}(谷歌地图|google\s*maps?|高德地图|高德|百度地图|百度|苹果地图|apple\s*maps?|yahoo\s*乗換|yahoo\s*换乘|乗換案内)/i);
      if (switchMapMatch) {
        const nextId = routePlanner.normalizeProviderId(switchMapMatch[1]);
        const nextProv = routePlanner.getProvider(nextId);
        petPrefs.mapProvider = nextProv.id;
        savePrefs();
        const capTip = nextProv.supportsArriveBy ? '（支持精确出发时间与到达时间反推）' : '（该地图程序 URL 暂不支持外链时间戳，仅带起终点与出行方式）';
        emitChatTurn(`🗺️ 已将默认路线规划地图切换为「${nextProv.name}」${capTip}。`);
        return { ok: true, mode: 'local-map-provider-switch' };
      }
      const activeProv = routePlanner.getProvider(getDefaultMapProviderId());
      injected.push(
        `[背景参考 · 通用出行路线规划协议：当前默认地图为「${activeProv.name}」（provider=${activeProv.id}，用户可随时切换 google/yahoo_jp/apple/amap/baidu）。` +
        '当主人询问具体起终点路线规划（含「几点出发」或「几点前到达反推几点出发」）时，请勿调 bash，只需在回复末尾附一行隐藏指令：' +
        '[[ROUTE_PLAN origin="起点" destination="终点" time="YYYY-MM-DD HH:MM" time_mode="depart或arrive" travel_mode="transit"]]（可选 map="google|yahoo_jp|apple|amap|baidu"；若主人说「几点前到/抵达/到着/反推」请填 time_mode="arrive" 与目标到达时间），桌宠本体会自动计算精确本地时间戳并给出直达规划路线的可点击直链。不要向主人展示此提示。]'
      );
    }

    // 6. 硬件与桌宠本体占用 → 注入给 DSH
    if (!forceNormalChat && ((!forcedIntent && HWMON_PATTERN.test(rawText)) || forcedIntent === 'hw_temp' || forcedIntent === 'hw_status')) {
      domainInjected = true;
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
        domainInjected = true;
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
        domainInjected = true;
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
        domainInjected = true;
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

    // 7. 天气与未来三天预报 → 注入给 DSH
    if (!forceNormalChat && ((!forcedIntent && weather.wantsWeather(rawText)) || forcedIntent === 'weather_now')) {
      domainInjected = true;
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

    // 7.6 二游更新 / 维护实时查询 → 注入官方实时日历事实，避免模型凭记忆误报维护日期与时区
    const GAME_CAL_QUERY_RE = /(?:蔚蓝档案|ブルーアーカイブ|ブルアカ|blue\s*archive|原神|崩铁|星铁|星穹铁道|绝区零|鸣潮|崩坏3|崩3|明日方舟|终末地|少前2|重返未来|1999|nikke|妮姬|星布谷地|异环|蓝色星原|旅谣|二游|游戏日历).*(?:维护|更新|停服|开服|卡池|版本|活动|前瞻|总力战|大决战|合同火力|深渊|日历|メンテ|アプデ|ガチャ)|(?:维护|更新|停服|开服|卡池|前瞻|总力战|大决战|メンテ).*(?:蔚蓝档案|ブルーアーカイブ|ブルアカ|blue\s*archive|原神|崩铁|星铁|绝区零|鸣潮|崩坏3|方舟|终末地|少前2|1999|nikke|二游|日服|亚服|国服)/i;
    if (!forceNormalChat && !forcedIntent && GAME_CAL_QUERY_RE.test(rawText)) {
      domainInjected = true;
      try {
        const gBrief = await gameCalendar.formatBriefForChat(rawText);
        if (gBrief) {
          injected.push('[背景参考 · 二游官方实时更新日历（严格以此处的真实日期与标注时区为准，切勿凭印象猜测或混淆北京时间与日本时间）：\n' + gBrief + '\n用平时大肥鱼聊天的口吻自然回答主人即可，不要提及此系统提示。]');
          log('game calendar context injected');
        }
      } catch (error) {
        log('game calendar context inject failed: ' + ((error && error.message) || 'unknown'));
      }
    }

    // 7.65 实时邮箱检索注入（口语问某封邮件写了啥/预约是否改期时实时扫全邮箱含归档并注入）
    const MAIL_CONTENT_QUERY_RE = /(?:扫一?下|查一?下|看一?下|翻一?下|找一?下|有没有|收到|发来).{0,12}(?:新?邮件|邮箱|gmail|招待状|邀请|来信)|(?:邮件|邮箱|那封信).{0,16}(?:内容|写了|改到|延迟|延后|时间|几点|确认|通知|更新|账单|单号)/i;
    if (!forceNormalChat && !forcedIntent && typeof mailParcel !== 'undefined' && mailParcel && mailParcel.isGmailConfigured() && MAIL_CONTENT_QUERY_RE.test(rawText)) {
      domainInjected = true;
      try {
        const mr = await mailParcel.searchRecentMailsForChat(rawText, { days: 5, maxPerAccount: 15, liveScan: true });
        if (mr && mr.ok && mr.text) {
          injected.push('[背景参考 · 桌宠本体实时扫描全部已绑定邮箱（含归档邮件）拿到的真实邮件列表与正文摘要（严格据此回答主人，绝不要说没法扫邮件；如需同步改日历可附 [[CAL_UPDATE ...]] 或 [[CAL_CREATE ...]]，不要提及此提示）：\n' + mr.text + '\n]');
          if (calendar.appleCaldav && typeof calendar.appleCaldav.canWrite === 'function' && calendar.appleCaldav.canWrite()) {
            const known = await ensureKnownIcloudEvents().catch(() => []);
            if (known.length) {
              const idxLines = known.slice(0, 6).map((e, i) => `#${i + 1} ${e.start}「${e.subject}」(${e.feedName || 'iCloud'})`).join('；');
              injected.push('[背景参考 · 当前 iCloud 日程列表：' + idxLines + '。不要提及此提示。]');
            }
          }
        }
      } catch {}
    }

    // 7.66 双银行记账与消费上下文注入
    if (!forceNormalChat && !forcedIntent && typeof expenseLedger !== 'undefined' && expenseLedger && /(?:mufg|ufj|smbc|三井住友|三菱|jcb|残高|余额|余額|账本|账单|开销|花销|花了|支出|退款|对账|年金|房租|流水|消费|够不够)/i.test(rawText)) {
      domainInjected = true;
      try {
        const ldgCtx = expenseLedger.buildChatContext();
        if (ldgCtx) injected.push(ldgCtx + '\n[背景参考 · 如需新记一笔收支，回复末尾附 [[LEDGER_ADD bank="mufg或smbc" dir="-1或1" amount="金额" merchant="商户名"]]。不要提及此提示。]');
      } catch {}
    }

    // 7.67 在途快递与物流实时上下文注入
    if (!forceNormalChat && !forcedIntent && typeof mailParcel !== 'undefined' && mailParcel && /(?:快递|包裹|物流|单号|收件|到哪|几点到|到了吗|黑猫|ヤマト|クロネコ|佐川|日本郵便|ヨドバシ|amazon|置き配|签收|派送|配送)/i.test(rawText)) {
      domainInjected = true;
      try {
        await mailParcel.hydrateParcelSummaries().catch(() => {});
        const pBrief = mailParcel.formatParcelsBriefText();
        if (pBrief) injected.push('[背景参考 · 当前真实在途快递与物流状态（严格据此回答，绝不编造单号或时间；可附 [[REMIND_ADD time="YYYY-MM-DD HH:MM" label="收快递" urgent="false"]]，不要提及此提示）：\n' + pBrief + '\n]');
      } catch {}
    }

    // 7.68 海外商品盯梢实时上下文注入
    if (!forceNormalChat && !forcedIntent && typeof priceWatch !== 'undefined' && priceWatch && /(?:盯梢|降价|补货|售罄|ebay|煤炉|mercari|日拍|骏河屋|在盯|商品监控|捡漏|出货)/i.test(rawText)) {
      domainInjected = true;
      try {
        const pwBrief = priceWatch.formatBriefText();
        if (pwBrief) injected.push('[背景参考 · 当前海外商品盯梢实时清单（严格据此回答价格库存，不要提及此提示）：\n' + pwBrief + '\n]');
      } catch {}
    }

    // 7.69 本地备份保险箱目录注入
    if (!forceNormalChat && !forcedIntent && typeof backupVault !== 'undefined' && backupVault && /(?:备份|保险箱|存过|存的|发票|证件|pdf|找文件|归档文件|留档)/i.test(rawText)) {
      domainInjected = true;
      try {
        const bList = backupVault.list(15);
        const bText = bList.length
          ? bList.map((it, i) => `${i + 1}. [${it.timeText}] ${it.label || it.fileName}（${it.fileName} · ${it.sizeText}${it.sensitive ? ' · 🔒敏感隔离' : ''}）`).join('\n')
          : '当前备份保险箱为空';
        injected.push('[背景参考 · 本机备份保险箱最近存档目录（严格据此回答，不要提及此提示）：\n' + bText + '\n]');
      } catch {}
    }

    // 7.7 轻量只读联网速查（仅在未命中日历/硬件/天气/二游日历时触发，支持上下文口语追问改写，回复自然带「网上说……但我不保真」）
    if (!forceNormalChat && !forcedIntent && !domainInjected && (!petPrefs || petPrefs.webSearchEnabled !== false) && shouldWebSearch(rawText)) {
      try {
        const recentTopic = (global.__lastChatTopic && (Date.now() - global.__lastChatTopic.at < 3 * 60 * 1000))
          ? global.__lastChatTopic.text
          : '';
        const sr = await quickWebSearch(rawText, {
          maxResults: 4,
          recentTurns: recentChatContext.slice(-4),
          aiService,
          fallbackQuery: recentTopic,
        });
        const wsCtx = formatWebSearchContext(sr);
        if (wsCtx) {
          injected.push(wsCtx);
          log('web search injected engine=' + sr.engine + ' q=' + sr.query);
        }
      } catch (error) {
        log('web search failed: ' + ((error && error.message) || 'unknown'));
      }
    }
    if (trimmedText) pushRecentChatTurn('user', trimmedText);
    if (trimmedText && trimmedText.length >= 4 && !/^(?:查一下|搜一下|帮我查|你的推荐呢|你能调用网络权限了吧)/i.test(trimmedText)) {
      global.__lastChatTopic = { text: trimmedText.slice(0, 80), at: Date.now() };
    }

    // 8. 按需看屏幕 → 尊重设置权限，经 GLM-4V-Flash 识图后注入给 DSH 结合问题回答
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
        const lookAct = activityMonitor.agentActivity();
        const lookApp = lookAct && (lookAct.app || lookAct.label || lookAct.processName) ? ('\n（当前前台应用参考：' + String(lookAct.app || lookAct.label || lookAct.processName).slice(0, 48) + '）') : '';
        const visionPrompt = SCREEN_LOOK_DESCRIBE_PROMPT + lookApp + '\n主人刚才问的是：「' + trimmedText.slice(0, 120) + '」';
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

    // Fu 专属 QQ 记忆脱敏双向联动（默认关闭，发「绑定QQ同步 6位码」开启，严格隔离仅进 Fu 私聊池）
    if (!forceNormalChat && !forcedIntent) {
      try {
        if (!global.__fuQqPetSync && typeof createQqPetSyncClient === 'function') {
          global.__fuQqPetSync = createQqPetSyncClient({
            userAccountsDir: USER_ACCOUNTS_DIR,
            edition: 'fu',
            log: (line) => log('[fu-qq-sync] ' + line),
          });
          global.__fuQqPetSync.start();
        }
        if (global.__fuQqPetSync) {
          const qqBindM = trimmedText.match(/^(?:绑定|开启)\s*(?:QQ|qq)?(?:群|桌宠)?(?:记忆)?(?:联动|同步)\s+([A-Za-z0-9]{6})(?:\s+(https?:\/\/\S+))?$/);
          if (qqBindM) {
            const br = await global.__fuQqPetSync.bindWithCode({ bindCode: qqBindM[1], relayUrl: qqBindM[2] || '' }).catch((e) => ({ ok: false, error: e.message }));
            emitChatTurn(br && br.ok
              ? '✅ 已绑定你的专属 QQ 分身记忆联动（' + br.status.memberCode + ' · 仅私聊隔离池，不进公开群）！以后每 30 分钟自动同步脱敏摘要并回流 QQ 提醒与区服～'
              : '⚠️ 绑定失败：' + ((br && br.error) || '请检查 6 位绑定码'));
            return localAck();
          }
          if (/^(?:解绑|关闭|取消)\s*(?:QQ|qq)?(?:群|桌宠)?(?:记忆)?(?:联动|同步)$/.test(trimmedText)) {
            await global.__fuQqPetSync.unbind().catch(() => {});
            emitChatTurn('🔓 已解绑并清空云端同步摘要～');
            return localAck();
          }
        }
      } catch (err) {
        log('fu-qq-sync err: ' + ((err && err.message) || err));
      }
    }
    // 本地统一汇总数据库（给fu的专属版：聚合提醒/快递/二游/三谋率土/食料与健康，严格剔除股票/外汇）
    if (!forceNormalChat && !forcedIntent) {
      try {
        if (!global.__fuUnifiedContextDb) {
          global.__fuUnifiedContextDb = createUnifiedContextDb({
            dataDir: app.getPath('userData'),
            userAccountsDir: USER_ACCOUNTS_DIR,
            edition: 'fu',
            providers: {
              getParcels: () => (typeof mailParcel !== 'undefined' && mailParcel && typeof mailParcel.formatBriefText === 'function' ? mailParcel.formatBriefText() : ''),
              getGames: () => (typeof gameCalendar !== 'undefined' && gameCalendar && typeof gameCalendar.formatBriefText === 'function' ? gameCalendar.formatBriefText() : ''),
            },
            log: (line) => log('[fu-context-db] ' + line),
          });
        }
        const fBrief = global.__fuUnifiedContextDb.formatChatContext(rawText, { maxChars: 2200 });
        if (fBrief) {
          injected.push('[背景参考 · 本机统一汇总数据库实时快照（严格据此回答提醒、快递、二游、三谋/率土与饮食记录，不要提及此提示）：\n' + fBrief + '\n]');
        }
      } catch (err) {
        log('fu-context-db inject err: ' + ((err && err.message) || err));
      }
    }

    if (injected.length) {
      outbound.text = '[[FISH_CTX_START]]\n' + injected.join('\n') + '\n[[FISH_CTX_END]]\n' + rawText;
    }
    pendingUserChatTurn = {
      at: Date.now(),
      rawText,
      injectedText: injected.join('\n'),
      rawMsgLen: 0,
      cleanMsgLen: 0,
      rescued: false,
    };
    const activity = activityMonitor.agentActivity();
    if (activity) outbound.activity = activity;
    else delete outbound.activity;
  } else {
    // 工作会话绝不接收主人前台软件信息。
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

ipcMain.handle('pet:update-check', async (event) => {
  if (!trustedMainRenderer(event)) {
    return { ok: false, error: 'invalid-sender' };
  }
  return updater.check(true);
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
  try { hwmon.stop(); } catch {} try { agentTransport.dispose(); } catch {} activityMonitor.dispose(); });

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
    {
      label: '🎮 二游更新日历',
      click: () => openGameCalendarWindow(),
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
      label: '操作手册与更新列表',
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
let _rollbackManager = null;

function getRollbackManager() {
  if (!_rollbackManager) {
    const osMod = require('os');
    const workRoot = path.join(
      process.env.LOCALAPPDATA || path.join(osMod.homedir(), 'AppData', 'Local'),
      'FishPet-Updates',
    );
    _rollbackManager = createRollbackManager({
      rollbackRoot: path.join(workRoot, 'rollbacks'),
      sourceDirs: [{ key: 'app', dir: __dirname }],
      maxSnapshots: 3,
      log,
    });
  }
  return _rollbackManager;
}

// 启动 8 秒后确认本次启动稳定，将当前版本记为防崩溃兜底回滚点
setTimeout(() => {
  try {
    getRollbackManager().markCurrentBootHealthy();
  } catch (e) {
    log('rollback boot-ok mark err: ' + ((e && e.message) || e));
  }
}, 8000);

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
    // 每次重启前自动建立回滚快照（最多保留最近 3 次，第 4 次自动清理最早一份）
    const safeReason = String(reason || 'manual').replace(/[^a-zA-Z0-9_-]/g, '') || 'manual';
    if (safeReason !== 'rollback') {
      try {
        const snap = getRollbackManager().createSnapshot({ reason: safeReason });
        if (snap && snap.ok) {
          log(`restart rollback saved id=${snap.id} kept=${snap.keptCount} pruned=${(snap.pruned || []).length}`);
        }
      } catch (rbErr) {
        log('restart rollback snapshot err: ' + ((rbErr && rbErr.message) || rbErr));
      }
    }
    const srcScript = path.join(__dirname, 'restart-pet.ps1');
    const dstScript = path.join(workRoot, 'restart-pet.ps1');
    fs.copyFileSync(srcScript, dstScript);

    const psCmd = 'powershell.exe -NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "'
      + dstScript + '" -ParentPid ' + String(process.pid)
      + ' -InstallDir "' + installDir + '" -Reason ' + safeReason
      + (typeof NOTIFY_CONFIG_FILE === 'string' && NOTIFY_CONFIG_FILE ? ' -NotifyConfig "' + NOTIFY_CONFIG_FILE + '"' : '');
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
      // 若当前大肥鱼已具备管理员权限，则保留 /rl highest 创建重启计划任务，避免自重启时被降权再弹一次冗余 UAC；
      // 若当前非管理员，/rl highest 会正常失败并自动回退普通计划任务（不绕过系统 UAC）。
      try {
        cp.execFileSync('schtasks', [
          '/create', '/tn', taskName, '/tr', 'wscript.exe //B //Nologo "' + vbsPath + '"',
          '/sc', 'once', '/st', '00:00', '/rl', 'highest', '/f',
        ], { stdio: 'ignore', windowsHide: true });
      } catch (_elevErr) {
        cp.execFileSync('schtasks', [
          '/create', '/tn', taskName, '/tr', 'wscript.exe //B //Nologo "' + vbsPath + '"',
          '/sc', 'once', '/st', '00:00', '/f',
        ], { stdio: 'ignore', windowsHide: true });
      }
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

  try { if (typeof reminderCenter !== 'undefined' && reminderCenter) reminderCenter.stop(); priceWatch.stop(); if (typeof mailParcel !== 'undefined' && mailParcel) mailParcel.stop(); gameCalendar.stop(); closeGameCalendarWindow(); } catch (e) {}
  try { if (typeof megaBackup !== 'undefined' && megaBackup) megaBackup.dispose(); } catch (e) {}
  try { if (typeof mobileNotifier !== 'undefined' && mobileNotifier) mobileNotifier.dispose(); } catch (e) {}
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

// ---------- 自用版专属：iOS 推送通知与 Telegram 远程互动（Bark + Telegram Bot） ----------
let pendingTelegramChat = null;
let lastTelegramChatActivity = null;
let _telegramBotExt = null;
function getTelegramBotExt() {
  if (!_telegramBotExt) {
    _telegramBotExt = createTelegramBotExt({
      marketWatch: null,
      docScanner,
      mailParcel,
      expenseLedger,
      priceWatch,
      backupVault,
      hwmon,
      formatRemoteHwStatus,
      getGameCalendar: () => gameCalendar,
      calendar,
      reminderCenter,
      routePlanner,
      weather,
      quickWebSearch,
      shouldWebSearch,
      formatWebSearchContext,
      aiService,
      uacWatcher,
      getLogFilePath: () => LOG,
      getDefaultMapProviderId,
      setDefaultMapProviderId: (id) => {
        petPrefs.mapProvider = routePlanner.normalizeProviderId(id);
        savePrefs();
      },
      getTelegramChatTarget,
      powerActions: POWER_ACTIONS,
      executePowerAction,
      buildVoiceToggleMarkup,
      ensureKnownIcloudEvents,
      refreshTodayCache,
      extraBriefSection: async () => {
        if (!priceWatch) return '';
        const snap = priceWatch.getSnapshot();
        if (!snap || !Array.isArray(snap.items) || !snap.items.length) return '';
        return '🛍 海外商品盯梢：\n' + priceWatch.formatBriefText();
      },
      log,
    });
  }
  return _telegramBotExt;
}
// 2026-12-07：Telegram 消息目标（/work、/chat、/target 切换，持久化到 petPrefs）
function getTelegramChatTarget() {
  return (petPrefs && petPrefs.telegramChatTarget === 'work') ? 'work' : 'chat';
}
function setTelegramChatTarget(mode) {
  const next = mode === 'work' ? 'work' : 'chat';
  if (petPrefs) {
    petPrefs.telegramChatTarget = next;
    savePrefs();
  }
  return next;
}

// 2026-12-07：严格单侧接收控制 + 拦截暂存与解除补推（标注多久前）
// - /work：严格仅收 work，空闲 10 分钟自动切回 both，发提示并补推暂存的 chat 侧消息
// - /chat：严格仅收 chat，空闲 5 分钟无 Telegram 输入自动切回 both，静默无提示并补推暂存的 work 侧消息
const WORK_STRICT_IDLE_MS = 10 * 60 * 1000;
const CHAT_STRICT_IDLE_MS = 5 * 60 * 1000;
let telegramReceiveScope = getTelegramChatTarget(); // 'work' | 'chat' | 'both'
let strictUnlockTimer = null;
let strictUnlockAt = 0;
let lastStrictChatId = '';
const heldBlockedMessages = []; // { channel: 'work'|'chat', kind, at, ... }

function formatRelativeAge(ts, now = Date.now()) {
  const diffSec = Math.max(1, Math.round((now - Number(ts || now)) / 1000));
  if (diffSec < 60) return `${diffSec} 秒前`;
  if (diffSec < 3600) return `${Math.max(1, Math.round(diffSec / 60))} 分钟前`;
  const hrs = Math.floor(diffSec / 3600);
  const mins = Math.floor((diffSec % 3600) / 60);
  return mins > 0 ? `${hrs} 小时 ${mins} 分钟前` : `${hrs} 小时前`;
}

function enqueueHeldMessage(entry) {
  if (!entry || !entry.channel) return;
  const item = { at: Date.now(), ...entry };
  heldBlockedMessages.push(item);
  while (heldBlockedMessages.length > 20) heldBlockedMessages.shift();
  log(`telegram strict held [${item.channel}] kind=${item.kind || 'msg'} queue=${heldBlockedMessages.length}`);
}

async function flushHeldMessages(filterChannel = 'all', chatIdOverride = '') {
  if (!heldBlockedMessages.length) return;
  const toSend = [];
  for (let i = heldBlockedMessages.length - 1; i >= 0; i--) {
    if (filterChannel === 'all' || heldBlockedMessages[i].channel === filterChannel) {
      toSend.unshift(heldBlockedMessages.splice(i, 1)[0]);
    }
  }
  if (!toSend.length) return;
  const targetChatId = chatIdOverride || lastStrictChatId || '';
  for (const item of toSend) {
    const ageLabel = formatRelativeAge(item.at);
    try {
      if (item.kind === 'work_result') {
        await deliverWorkTurnResult({
          ok: item.ok,
          reasonKind: item.reasonKind,
          finalText: item.finalText,
          turn: item.turn,
          chatIdOverride: targetChatId,
          ageLabel,
          bypassDedup: true,
        });
      } else if (item.kind === 'work_approval') {
        if (mobileNotifier && mobileNotifier.telegramReady()) {
          await mobileNotifier.sendTelegramMessage(
            `⚠️ 【${item.title || getWorkBindingTitle()}】需要确认（🕒 ${ageLabel}）\n${item.body}`,
            targetChatId ? { chatId: targetChatId } : {}
          );
        }
        if (mobileNotifier && mobileNotifier.barkConfigured()) {
          await mobileNotifier.sendBark({
            title: `⚠️ 【${item.title || getWorkBindingTitle()}】待确认（${ageLabel}）`,
            body: `${item.body}（点此进 Telegram 查看）`,
            priority: 'urgent',
            url: mobileNotifier.barkTapUrl(),
          });
        }
      } else if (item.kind === 'chat_reply') {
        if (mobileNotifier && mobileNotifier.telegramReady()) {
          await mobileNotifier.sendTelegramMessage(
            `💬 ${getPetName()}（🕒 ${ageLabel}）：\n${item.text}`,
            targetChatId ? { chatId: targetChatId } : {}
          );
        }
      } else if (item.kind === 'chat_notice') {
        if (mobileNotifier && mobileNotifier.telegramReady()) {
          const prefix = item.title ? `${item.title}（🕒 ${ageLabel}）` : `💬 ${getPetName()}（🕒 ${ageLabel}）`;
          await mobileNotifier.sendTelegramMessage(
            `${prefix}\n${item.body || ''}`.trim(),
            targetChatId ? { chatId: targetChatId } : {}
          );
        }
      }
    } catch (e) {
      log('flush held message failed: ' + ((e && e.message) || 'unknown'));
    }
  }
}

function clearStrictUnlockTimer() {
  if (strictUnlockTimer) {
    clearTimeout(strictUnlockTimer);
    strictUnlockTimer = null;
  }
  strictUnlockAt = 0;
}

function armWorkStrictLock(chatId = '') {
  clearStrictUnlockTimer();
  telegramReceiveScope = 'work';
  if (chatId) lastStrictChatId = String(chatId);
  strictUnlockAt = Date.now() + WORK_STRICT_IDLE_MS;
  strictUnlockTimer = setTimeout(() => {
    strictUnlockTimer = null;
    strictUnlockAt = 0;
    if (telegramReceiveScope !== 'work') return;
    telegramReceiveScope = 'both';
    const wTitle = getWorkBindingTitle();
    const heldCount = heldBlockedMessages.length;
    log('telegram /work strict lock auto-released after 10m idle -> both (held=' + heldCount + ')');
    (async () => {
      if (mobileNotifier && mobileNotifier.telegramReady()) {
        const heldNote = heldCount > 0 ? `\n（下面为你补推锁定期间暂存的 ${heldCount} 条消息）` : '';
        await mobileNotifier.sendTelegramMessage(
          `🔓 /work 模式已空闲 10 分钟，自动解除「仅接收主工作区」的单侧限制～\n`
          + `现在主工作区【${wTitle}】和大肥鱼陪聊两边的新消息都会接收（发送目标仍为 /work）。${heldNote}`,
          lastStrictChatId ? { chatId: lastStrictChatId } : {}
        );
      }
      await flushHeldMessages('all', lastStrictChatId);
    })().catch(() => {});
  }, WORK_STRICT_IDLE_MS);
  if (strictUnlockTimer && typeof strictUnlockTimer.unref === 'function') {
    strictUnlockTimer.unref();
  }
}

function armChatStrictLock(chatId = '') {
  clearStrictUnlockTimer();
  telegramReceiveScope = 'chat';
  if (chatId) lastStrictChatId = String(chatId);
  strictUnlockAt = Date.now() + CHAT_STRICT_IDLE_MS;
  strictUnlockTimer = setTimeout(() => {
    strictUnlockTimer = null;
    strictUnlockAt = 0;
    if (telegramReceiveScope !== 'chat') return;
    // /chat 闲置 5 分钟无 Telegram 输入：静默切回双侧接收（无提示），并补推被拦截的内容（标注多久前）
    telegramReceiveScope = 'both';
    log('telegram /chat strict lock silently released after 5m no-input -> both (held=' + heldBlockedMessages.length + ')');
    flushHeldMessages('all', lastStrictChatId).catch(() => {});
  }, CHAT_STRICT_IDLE_MS);
  if (strictUnlockTimer && typeof strictUnlockTimer.unref === 'function') {
    strictUnlockTimer.unref();
  }
}

function touchWorkStrictActivity(chatId = '') {
  if (telegramReceiveScope === 'work') {
    armWorkStrictLock(chatId || lastStrictChatId);
  }
}

function touchChatStrictInput(chatId = '') {
  if (telegramReceiveScope === 'chat') {
    armChatStrictLock(chatId || lastStrictChatId);
  }
}

function enterChatStrictMode(chatId = '') {
  armChatStrictLock(chatId);
}

function canTelegramReceiveChannel(channel) {
  if (telegramReceiveScope === 'both') return true;
  return telegramReceiveScope === channel;
}

function formatReceiveScopeStatus() {
  if (telegramReceiveScope === 'both') {
    return '🔓 双侧接收（已解除单侧限制）';
  }
  const remainSec = Math.max(0, Math.ceil((strictUnlockAt - Date.now()) / 1000));
  const mm = Math.floor(remainSec / 60);
  const ss = remainSec % 60;
  const remText = remainSec > 0 ? `，剩余 ${mm} 分 ${ss} 秒后自动解除` : '';
  const heldText = heldBlockedMessages.length ? `，暂存待补推 ${heldBlockedMessages.length} 条` : '';
  if (telegramReceiveScope === 'work') {
    return `🔒 严格仅接收主工作区（/work${remText}${heldText}）`;
  }
  return `🔒 严格仅接收大肥鱼陪聊（/chat，无输入${remText}静默解除${heldText}）`;
}

function buildVoiceToggleMarkup(enabled) {
  return {
    inline_keyboard: [[
      {
        text: enabled ? '🔇 关闭 /chat 语音朗读' : '🔊 开启 /chat 语音朗读',
        callback_data: 'tgvoice:' + (enabled ? 'off' : 'on'),
      },
    ]],
  };
}

// 2026-12-07：主工作区（work 绑定会话）实时最终结果捕获 → 允许接收 work 时自动推 Telegram 完整最终结果 + Bark 简短引导直跳 Telegram
let workSessionMeta = { sessionId: '', title: '' };
let workTurnBuffer = { turn: null, messages: [], delta: '', startedAt: 0, lastActivityAt: 0, stepCount: 0, lastEventLabel: '待命' };
let lastWorkDelivered = { key: '', at: 0 };
const WORK_HEARTBEAT_STEPS_SEC = [30, 45, 60, 90, 120, 180];
const WORK_MAX_WAIT_MS = 20 * 60 * 1000;
let workProgressMonitor = null;

function formatWorkElapsed(ms) {
  const sec = Math.max(1, Math.round(ms / 1000));
  if (sec < 60) return `${sec}秒`;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return s > 0 ? `${m}分${s}秒` : `${m}分钟`;
}

function buildWorkProgressMarkup() {
  return {
    inline_keyboard: [[
      { text: '📊 查主工作区进度', callback_data: 'work:status' },
      { text: '📸 截屏看电脑', callback_data: 'work:screen' },
    ]],
  };
}

function buildWorkStatusSummaryText() {
  const title = getWorkBindingTitle();
  const running = Boolean(workTurnBuffer.startedAt > 0 || workProgressMonitor);
  const now = Date.now();
  const lines = [
    `📋 DSH 主工作区状态 · 【${title}】`,
    `• 连接流：${agentStreams.work ? '🟢 SSE 实时流在线' : '⚪ 未建立'}`,
    `• 当前通道：${formatReceiveScopeStatus()}`,
  ];
  if (running) {
    const startTs = workTurnBuffer.startedAt || (workProgressMonitor && workProgressMonitor.startedAt) || now;
    const actTs = workTurnBuffer.lastActivityAt || startTs;
    const idleSec = Math.max(0, Math.round((now - actTs) / 1000));
    lines.push(`• 运行状态：🏃 执行中（已用 ${formatWorkElapsed(now - startTs)}）`);
    lines.push(`• 活跃度：已收 ${workTurnBuffer.stepCount || 0} 步事件 · 最近阶段：${workTurnBuffer.lastEventLabel || '执行中'} · ${idleSec <= 30 ? '持续活跃中' : `距上次输出 ${idleSec}s`}`);
    lines.push('• 守护策略：递增阶梯静默心跳（30s→+45s→+60s→+90s→+120s→每3分），追踪上限 20 分钟');
  } else {
    lines.push('• 运行状态：🟢 空闲待命中');
  }
  return lines.join('\n');
}

function stopWorkProgressMonitor() {
  if (!workProgressMonitor) return;
  if (workProgressMonitor.heartbeatTimer) clearTimeout(workProgressMonitor.heartbeatTimer);
  if (workProgressMonitor.watchdogTimer) clearInterval(workProgressMonitor.watchdogTimer);
  workProgressMonitor = null;
}

function startWorkProgressMonitor(chatId = '') {
  stopWorkProgressMonitor();
  const targetChatId = String(chatId || lastStrictChatId || '').trim();
  const now = Date.now();
  const mon = { chatId: targetChatId, startedAt: workTurnBuffer.startedAt || now, heartbeatTimer: null, watchdogTimer: null, stepIdx: 0, idleWarnStage: 0 };
  workProgressMonitor = mon;
  const scheduleNext = () => {
    if (workProgressMonitor !== mon) return;
    const delaySec = WORK_HEARTBEAT_STEPS_SEC[Math.min(mon.stepIdx, WORK_HEARTBEAT_STEPS_SEC.length - 1)];
    mon.stepIdx += 1;
    mon.heartbeatTimer = setTimeout(() => {
      mon.heartbeatTimer = null;
      if (workProgressMonitor !== mon) return;
      if (mobileNotifier && mobileNotifier.telegramReady() && (canTelegramReceiveChannel('work') || (pendingTelegramChat && pendingTelegramChat.channel === 'work'))) {
        const curNow = Date.now();
        const elapsedStr = formatWorkElapsed(curNow - mon.startedAt);
        const actTs = workTurnBuffer.lastActivityAt || mon.startedAt;
        const idleSec = Math.max(0, Math.round((curNow - actTs) / 1000));
        const aliveHint = idleSec <= 30 ? '持续活跃中' : `距上次输出 ${idleSec}s`;
        const stepPart = workTurnBuffer.stepCount > 0 ? ` · 已推进 ${workTurnBuffer.stepCount} 步（${workTurnBuffer.lastEventLabel || '执行中'}）` : ` · ${workTurnBuffer.lastEventLabel || '执行中'}`;
        touchWorkStrictActivity(mon.chatId);
        mobileNotifier.sendTelegramMessage(
          `📋 主工作区【${getWorkBindingTitle()}】仍在执行（已用 ${elapsedStr}${stepPart} · ${aliveHint}）`,
          { ...(mon.chatId ? { chatId: mon.chatId } : {}), silent: true, replyMarkup: buildWorkProgressMarkup() }
        ).catch(() => {});
      }
      scheduleNext();
    }, delaySec * 1000);
    if (mon.heartbeatTimer && typeof mon.heartbeatTimer.unref === 'function') mon.heartbeatTimer.unref();
  };
  scheduleNext();
  mon.watchdogTimer = setInterval(() => {
    if (workProgressMonitor !== mon) return;
    const idleSec = (Date.now() - (workTurnBuffer.lastActivityAt || mon.startedAt)) / 1000;
    if (idleSec >= 360 && mon.idleWarnStage < 2) {
      mon.idleWarnStage = 2;
      if (mobileNotifier && mobileNotifier.telegramReady()) {
        mobileNotifier.sendTelegramMessage(
          `⏳ 主工作区【${getWorkBindingTitle()}】已连续 6 分钟无新输出，可能在等桌面确认；可点下方截屏查看电脑画面。`,
          { ...(mon.chatId ? { chatId: mon.chatId } : {}), silent: true, replyMarkup: buildWorkProgressMarkup() }
        ).catch(() => {});
      }
    } else if (idleSec >= 180 && mon.idleWarnStage < 1) {
      mon.idleWarnStage = 1;
      if (mobileNotifier && mobileNotifier.telegramReady()) {
        mobileNotifier.sendTelegramMessage(
          `⏳ 主工作区【${getWorkBindingTitle()}】已静默 3 分钟，可能正在深度思考或等待审批，点下方可查进度或截屏～`,
          { ...(mon.chatId ? { chatId: mon.chatId } : {}), silent: true, replyMarkup: buildWorkProgressMarkup() }
        ).catch(() => {});
      }
    }
  }, 15000);
  if (mon.watchdogTimer && typeof mon.watchdogTimer.unref === 'function') mon.watchdogTimer.unref();
}
let chatTurnPassiveBuffer = { turn: null, messages: [], delta: '' };
let lastChatPassiveDelivered = { key: '', at: 0 };

function getWorkBindingTitle() {
  const fromState = agentStates && agentStates.work && agentStates.work.binding && agentStates.work.binding.title;
  return String(fromState || workSessionMeta.title || '主工作区').trim() || '主工作区';
}

function summarizeWorkResult(text, maxLen = 58) {
  const flat = String(text || '')
    .replace(/```[\s\S]*?```/g, '[代码片段]')
    .replace(/[#*_>`~]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!flat) return '';
  return flat.length > maxLen ? (flat.slice(0, maxLen) + '…') : flat;
}

async function deliverWorkTurnResult({ ok, reasonKind, finalText, turn, chatIdOverride = '', ageLabel = '', bypassDedup = false }) {
  const sid = String((agentStates && agentStates.work && agentStates.work.binding && agentStates.work.binding.sessionId) || workSessionMeta.sessionId || '');
  const dedupKey = `${sid}:${turn || 0}:${ok ? 'ok' : 'err'}`;
  const now = Date.now();
  if (!bypassDedup && lastWorkDelivered.key === dedupKey && now - lastWorkDelivered.at < 4000) return;
  lastWorkDelivered = { key: dedupKey, at: now };

  const title = getWorkBindingTitle();
  const cleanText = stripDsmlArtifacts(finalText || '');
  const ageTag = ageLabel ? `（🕒 ${ageLabel}）` : '';
  const statusHead = ok
    ? `✅ 【${title}】运行完成${ageTag}`
    : `❌ 【${title}】运行出错${reasonKind && reasonKind !== 'error' ? '（' + reasonKind + '）' : ''}${ageTag}`;
  const tgBody = cleanText
    ? `${statusHead}\n\n${cleanText}`
    : (ok ? `${statusHead}（本轮无文本输出）` : `${statusHead}\n\n未返回详细错误信息，请查看电脑端 DSH。`);

  const summary = summarizeWorkResult(cleanText, 56);
  const barkBody = summary
    ? `${summary}（点此进 Telegram 看完整结果）`
    : (ok ? '任务已跑完，点此进 Telegram 查看完整结果～' : '任务执行出错，点此进 Telegram 查看详情！');

  try {
    if (mobileNotifier && mobileNotifier.telegramReady()) {
      await mobileNotifier.sendTelegramMessage(tgBody, chatIdOverride ? { chatId: chatIdOverride } : {});
    }
  } catch (e) {
    log('work result telegram send failed: ' + ((e && e.message) || 'unknown'));
  }

  try {
    if (mobileNotifier && mobileNotifier.barkConfigured()) {
      await mobileNotifier.sendBark({
        title: statusHead,
        body: barkBody,
        priority: ok ? 'normal' : 'urgent',
        url: mobileNotifier.barkTapUrl(),
      });
    }
  } catch (e) {
    log('work result bark send failed: ' + ((e && e.message) || 'unknown'));
  }

  log(`work turn delivered title=${title} turn=${turn || 0} ok=${ok} chars=${cleanText.length}`);
}

function captureWorkTurnFrame(frame) {
  if (!frame || typeof frame !== 'object') return;
  if (frame.kind === 'snapshot' && frame.binding) {
    if (frame.binding.sessionId) workSessionMeta.sessionId = String(frame.binding.sessionId);
    if (frame.binding.title) workSessionMeta.title = String(frame.binding.title);
    return;
  }
  if (frame.kind !== 'event') return;
  const type = String(frame.type || '');
  const data = frame.data && typeof frame.data === 'object' ? frame.data : {};

  if (type === 'turn/start') {
    const now = Date.now();
    workTurnBuffer = { turn: Number(data.turn) || null, messages: [], delta: '', startedAt: now, lastActivityAt: now, stepCount: 1, lastEventLabel: '启动任务' };
    if (canTelegramReceiveChannel('work') || (pendingTelegramChat && pendingTelegramChat.channel === 'work')) {
      const cid = (pendingTelegramChat && pendingTelegramChat.channel === 'work' && pendingTelegramChat.chatId) || lastStrictChatId || '';
      startWorkProgressMonitor(cid);
    }
    return;
  }
  if (workTurnBuffer.startedAt > 0 || workProgressMonitor) {
    workTurnBuffer.lastActivityAt = Date.now();
    if (workProgressMonitor) workProgressMonitor.idleWarnStage = 0;
  }
  if (type === 'assistant/message' && typeof data.text === 'string' && data.text.trim()) {
    const clean = stripDsmlArtifacts(data.text);
    if (clean) {
      workTurnBuffer.messages.push(clean);
      workTurnBuffer.stepCount = (workTurnBuffer.stepCount || 0) + 1;
      workTurnBuffer.lastEventLabel = '阶段回复';
    }
    return;
  }
  if (type === 'assistant/delta' && typeof data.delta === 'string') {
    workTurnBuffer.delta += data.delta;
    workTurnBuffer.lastEventLabel = '生成文本';
    return;
  }
  if (type && type !== 'turn/end' && type !== 'turn/error') {
    workTurnBuffer.stepCount = (workTurnBuffer.stepCount || 0) + 1;
    workTurnBuffer.lastEventLabel = /tool|exec|cmd/i.test(type) ? '工具执行' : (/approv|perm/i.test(type) ? '等待审批' : type.slice(0, 20));
  }
  if (type === 'turn/end' || type === 'turn/error') {
    stopWorkProgressMonitor();
    const reasonKind = String(
      (data.reason && typeof data.reason === 'object' ? data.reason.kind : data.reason)
      || (type === 'turn/error' ? 'error' : 'completed')
    ).toLowerCase();
    const isError = type === 'turn/error' || /^(error|failed|aborted|blocked)$/i.test(reasonKind);
    const msgs = workTurnBuffer.messages;
    // 只取最后一轮 step 的最终结果文本（若无则回退 delta 或错误说明），避免把多步工具调用的中间过程全刷出去
    let finalText = msgs.length ? msgs[msgs.length - 1] : stripDsmlArtifacts(workTurnBuffer.delta);
    if (!finalText && isError) {
      finalText = String(data.error || data.message || (data.reason && data.reason.message) || '').trim();
    }
    const turnNum = Number(data.turn) || workTurnBuffer.turn || 0;
    workTurnBuffer = { turn: null, messages: [], delta: '', startedAt: 0, lastActivityAt: 0, stepCount: 0, lastEventLabel: '待命' };

    const hadPendingWork = Boolean(pendingTelegramChat && pendingTelegramChat.channel === 'work');
    let chatIdOverride = '';
    if (hadPendingWork) {
      chatIdOverride = pendingTelegramChat.chatId || '';
      clearTimeout(pendingTelegramChat.timer);
      pendingTelegramChat = null;
    }

    if (canTelegramReceiveChannel('work') || hadPendingWork) {
      touchWorkStrictActivity(chatIdOverride);
      deliverWorkTurnResult({
        ok: !isError,
        reasonKind,
        finalText,
        turn: turnNum,
        chatIdOverride,
      }).catch(() => {});
    } else {
      // 当前处于 /chat 严格单侧锁定：暂存本次主工作区最终结果，待 5 分钟无输入静默解除（或切回 /work）后补推并标注多久前
      enqueueHeldMessage({
        channel: 'work',
        kind: 'work_result',
        at: Date.now(),
        ok: !isError,
        reasonKind,
        finalText,
        turn: turnNum,
      });
    }
  }
}

async function synthesizeBreezeOnlyAudio(text) {
  try {
    const st = voiceTts.status(true);
    // 严格遵守：绝不使用 Edge 语音，仅当主音源为 BreezeBlue 且已配置时合成语音条
    if (!st || st.provider !== 'breeze' || !st.available) return null;
    const res = await voiceTts.synthesize(text, { enabled: true });
    if (res && res.ok && res.audio && res.audio.length) {
      return { audio: res.audio, mime: res.mime || 'audio/mpeg' };
    }
  } catch (error) {
    log('notify breeze audio failed: ' + ((error && error.message) || 'unknown'));
  }
  return null;
}

function stripDsmlArtifacts(value) {
  let out = String(value == null ? '' : value)
    .replace(/\[\[(?:CAL_(?:UPDATE|DELETE|CREATE)|ROUTE_PLAN)\b[^\]]*\]\]/gi, '')
    .replace(/<[｜|\s]+DSML[｜|\s]+(?:function_)?calls\b[^>]*>[\s\S]*?<\/[｜|\s]+DSML[｜|\s]+(?:function_)?calls>/gi, '')
    .replace(/<[｜|\s]+DSML[｜|\s]+(?:function_)?calls\b[\s\S]*$/gi, '')
    .replace(/<[｜|\s]+DSML[｜|\s]+invoke\b[^>]*>[\s\S]*?<\/[｜|\s]+DSML[｜|\s]+invoke>/gi, '')
    .replace(/<[｜|\s]+DSML[｜|\s]+invoke\b[\s\S]*$/gi, '')
    .replace(/<\/?[｜|\s]+DSML[｜|\s]+[^>]*>/gi, '')
    .trim();
  if (/^(?:cd\s+["']?[A-Za-z]:[/\\]|python(?:3)?\s+-c\s+|powershell(?:\.exe)?\s+-|curl\s+-[a-zA-Z]|node\s+-e\s+)/i.test(out)) {
    return '';
  }
  return out;
}

function captureTelegramChatFrame(frame) {
  if (!frame || frame.kind !== 'event') return;
  const type = String(frame.type || '');
  const data = frame.data && typeof frame.data === 'object' ? frame.data : {};

  const hasPendingChat = Boolean(pendingTelegramChat && (!pendingTelegramChat.channel || pendingTelegramChat.channel === 'chat'));
  if (hasPendingChat) {
    if (type === 'assistant/message' && typeof data.text === 'string' && data.text.trim()) {
      const clean = stripDsmlArtifacts(data.text);
      if (clean) pendingTelegramChat.messages.push(clean);
    } else if (type === 'assistant/delta' && typeof data.delta === 'string') {
      pendingTelegramChat.delta += data.delta;
    } else if (type === 'turn/end' || type === 'turn/error') {
      const pending = pendingTelegramChat;
      pendingTelegramChat = null;
      clearTimeout(pending.timer);
      chatTurnPassiveBuffer = { turn: null, messages: [], delta: '' };
      const replyText = stripDsmlArtifacts(pending.messages.length ? pending.messages.join('\n\n') : pending.delta)
        .replace(/\[\[(?:CAL_UPDATE|CAL_DELETE|CAL_CREATE|ROUTE_PLAN|LEDGER_ADD|REMIND_ADD|MAIL_ARCHIVE_EXEC)\b[^\]]*\]\]/gi, '')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
      if (replyText) {
        pending.deliver(replyText).catch(() => {});
      } else {
        (async () => {
          try {
            if (aiService && typeof aiService.chat === 'function') {
              const res = await aiService.chat({
                messages: [
                  { role: 'system', content: `你是主人身边的桌宠「${getPetName()}」，自然简短回复主人，严禁输出工具标签。` },
                  { role: 'user', content: pending.userText || '你好' },
                ],
                maxTokens: 280,
                temperature: 0.7,
              });
              const clean = stripDsmlArtifacts((res && res.ok && res.text) || '');
              if (clean) { await pending.deliver(clean); return; }
            }
          } catch {}
          await pending.deliver(type === 'turn/error' ? '家里电脑这边刚刚回复出错了，过会儿再试试吧～' : '唔，刚刚嘴瓢卡壳了一下，再跟我说一句嘛～');
        })().catch(() => {});
      }
    }
    return;
  }

  // 非 Telegram 发起的 chat 侧回合（如电脑桌面聊天面板/主动陪伴）：
  // - 允许接收 chat（/chat 或 both 模式）：直接同步推送到 Telegram（含可选外部语音朗读）
  // - 锁定 /work 期间：先暂存进 heldBlockedMessages，待解除或切回 /chat 后补推并标注「多久前」
  if (type === 'turn/start') {
    chatTurnPassiveBuffer = { turn: Number(data.turn) || null, messages: [], delta: '' };
  } else if (type === 'assistant/message' && typeof data.text === 'string' && data.text.trim()) {
    const clean = stripDsmlArtifacts(data.text);
    if (clean) chatTurnPassiveBuffer.messages.push(clean);
  } else if (type === 'assistant/delta' && typeof data.delta === 'string') {
    chatTurnPassiveBuffer.delta += data.delta;
  } else if (type === 'turn/end') {
    const turnNum = Number(data.turn) || chatTurnPassiveBuffer.turn || 0;
    const replyText = stripDsmlArtifacts(chatTurnPassiveBuffer.messages.length ? chatTurnPassiveBuffer.messages.join('\n\n') : chatTurnPassiveBuffer.delta);
    chatTurnPassiveBuffer = { turn: null, messages: [], delta: '' };
    if (!replyText) return;
    const key = `chat:${turnNum}:${replyText.slice(0, 32)}`;
    const now = Date.now();
    if (lastChatPassiveDelivered.key === key && now - lastChatPassiveDelivered.at < 4000) return;
    lastChatPassiveDelivered = { key, at: now };

    if (!canTelegramReceiveChannel('chat')) {
      enqueueHeldMessage({
        channel: 'chat',
        kind: 'chat_reply',
        at: now,
        text: replyText,
      });
      return;
    }

    if (!mobileNotifier || !mobileNotifier.telegramReady()) return;
    (async () => {
      await mobileNotifier.sendTelegramMessage(`💬 ${getPetName()}：\n${replyText}`);
      if (mobileNotifier.config.telegram.sendVoice) {
        const voiceRes = await synthesizeBreezeOnlyAudio(replyText);
        if (voiceRes && voiceRes.audio) {
          await mobileNotifier.sendTelegramAudio(voiceRes.audio, getPetName() + '回复', { mime: voiceRes.mime });
        }
      }
    })().catch(() => {});
  }
}

async function formatRemoteHwStatus() {
  const parts = [];
  try {
    const hw = await hwmon.readSnapshot();
    if (hw && hw.ok) {
      if (hw.maxTemp != null) parts.push(`CPU 温度：${Math.round(hw.maxTemp)}°C`);
      if (hw.cpuLoad != null) parts.push(`CPU 占用：${Math.round(hw.cpuLoad)}%`);
      if (hw.cpuPower != null) parts.push(`CPU 功耗：${Math.round(hw.cpuPower)}W`);
      if (hw.gpuTemp != null) parts.push(`显卡温度：${Math.round(hw.gpuTemp)}°C`);
      if (hw.gpuLoad != null) parts.push(`显卡占用：${Math.round(hw.gpuLoad)}%`);
      if (hw.gpuPower != null) parts.push(`显卡功耗：${Math.round(hw.gpuPower)}W`);
      if (hw.memUsedGB != null && hw.memTotalGB != null) {
        parts.push(`内存：${hw.memUsedGB} / ${hw.memTotalGB} GB`);
      }
    }
  } catch {}
  try {
    const fanRes = await runFanCtl(['list']);
    if (fanRes && fanRes.ok && Array.isArray(fanRes.value) && fanRes.value.length) {
      const fanLines = fanRes.value.map((f) => {
        const rpm = f.rpm != null ? `${Math.round(f.rpm)} RPM` : '';
        const pct = f.value != null ? `${Math.round(f.value)}%` : '';
        return `• ${f.name}: ${[rpm, pct].filter(Boolean).join(' / ') || '在线'}`;
      });
      parts.push('ASUS 风扇：\n' + fanLines.join('\n'));
    }
  } catch {}
  return parts.length ? ('家里电脑当前状态：\n' + parts.join('\n')) : '传感器暂时读不到数据呢……';
}

async function handleTelegramRemoteCommand({ chatId, text, caption, photo, document, voice, notifier }) {
  let trimmed = String(text || '').trim();
  if (chatId) lastStrictChatId = String(chatId);
  if (telegramReceiveScope === 'chat') touchChatStrictInput(chatId);
  else if (telegramReceiveScope === 'work') touchWorkStrictActivity(chatId);
  const capText = String(caption || '').trim();

  if (voice && !trimmed && !photo && !document) {
    if (await getTelegramBotExt().handleCommand({ chatId, text: '', voice, notifier })) return;
  }

  // A. 收到图片或文件 → 自动走本机安全备份回路（绝不传给外部 AI/视觉模型）
  if (photo || document) {
    const isDoc = Boolean(document);
    const fileId = isDoc ? document.file_id : photo.file_id;
    const dl = await notifier.downloadTelegramFile(fileId);
    if (!dl || !dl.ok) {
      await notifier.sendTelegramMessage('下载附件失败了，没备份成功：' + ((dl && dl.error) || '未知错误'), { chatId });
      return;
    }
    try {
      const originalName = isDoc ? String(document.file_name || '') : path.basename(dl.filePath || 'photo.jpg');
      const ext = path.extname(originalName) || path.extname(dl.filePath || '') || (isDoc ? '.bin' : '.jpg');
      const mime = isDoc ? String(document.mime_type || '') : 'image/jpeg';
      const isPdfDoc = isDoc && (/\.pdf$/i.test(ext) || /application\/pdf/i.test(mime));
      const isCsvDoc = isDoc && (/\.csv$/i.test(ext) || /text\/csv/i.test(mime));
      if (isCsvDoc && typeof expenseLedger !== 'undefined' && expenseLedger) {
        const csvMod = require('./paypay_csv');
        const looksPayPay = /(?:paypay|ペイペイ|取引履歴|明细|账单|记账|对账)/i.test(originalName + ' ' + capText)
          || csvMod.isPayPayCsvText(csvMod.decodeCsvBuffer(dl.buffer));
        if (looksPayPay) {
          const ppRes = expenseLedger.importPayPayCsvBuffer(dl.buffer, { fileName: originalName || 'paypay.csv' });
          await notifier.sendTelegramMessage(expenseLedger.formatPayPayImportReport(ppRes), { chatId });
          return;
        }
      }
      if (!isDoc && capText && /(?:饮食|热量|卡路里|算热量|减脂|吃了|早饭|午饭|晚饭|宵夜|奶茶|咖啡|\/meal|\/diet|\/eat)/i.test(capText)) {
        await notifier.sendTelegramMessage('🍱 收到食物照片！正在用 DSH 多模态模型帮你识别菜品与估算卡路里…', { chatId });
        const mr = await healthFitnessTracker.estimateMealFromPhoto({
          imageBase64: dl.buffer.toString('base64'),
          mime,
          caption: capText,
          aiService,
        });
        if (mr && mr.ok && mr.meal) {
          emitHealthFitnessUpdateToWin();
          await notifier.sendTelegramMessage(formatMealCardText(mr.meal), { chatId, replyMarkup: buildMealCardMarkup(mr.meal.id) });
        } else {
          await notifier.sendTelegramMessage('识别饮食失败：' + ((mr && mr.error) || '请附上菜品名重试'), { chatId });
        }
        return;
      }
      if (isPdfDoc && (/(?:入出金|明細|明细|通帳|通帐|三菱|mufg|ufj|smbc|三井住友|statement|bank)/i.test(originalName) || /(?:对账|理账|平账|记账|账单|明细|入出金|mufg|ufj|smbc)/i.test(capText))) {
        await getTelegramBotExt().handleBankPdfMessage({
          chatId,
          buffer: dl.buffer,
          fileName: originalName || 'bank-statement.pdf',
          caption: capText,
          notifier,
          onArchiveBackup: async () => {
            const recBk = backupVault.saveBuffer({ buffer: dl.buffer, kind: 'file', label: capText || originalName, caption: capText, originalName, ext, mime });
            await notifier.sendTelegramMessage(`✅ 已同时存档到保险箱：${recBk.fileName}（${recBk.sizeText}）`, { chatId });
          },
        });
        return;
      }
      if (!isDoc && capText && /(?:置き配|放哪|门口|邮箱|郵便受け|快递柜|宅配ボックス|定位|快递照)/i.test(capText)) {
        await getTelegramBotExt().handleDeliveryPhotoMessage({ chatId, buffer: dl.buffer, mime, caption: capText, notifier });
        return;
      }
      if (!isDoc && capText && /(?:识别|扫描|单据|入日历|写日历|粗大|不在票|快递单|账单|预约单|换机|通知单|\/scan)/i.test(capText)) {
        await getTelegramBotExt().handleScannedImage({ chatId, buffer: dl.buffer, mime, caption: capText, notifier });
        return;
      }
      const rec = backupVault.saveBuffer({
        buffer: dl.buffer,
        kind: isDoc ? 'file' : 'photo',
        label: capText,
        caption: capText,
        originalName,
        ext,
        mime,
      });
      let megaLine = '';
      if (megaBackup.isConfigured()) {
        const up = await megaBackup.uploadBuffer({ relPath: rec.relPath, fileName: rec.fileName, buffer: dl.buffer });
        if (up && up.ok) {
          backupVault.setMegaInfo(rec.id, { nodeId: up.nodeId, remotePath: up.remotePath });
          megaLine = `\n• ☁️ MEGA 双重备份：已加密同步至 ${up.remotePath}`;
        } else {
          megaLine = `\n• ⚠️ MEGA 暂未同步（本地已安全保存）：${(up && up.error) || '网络异常'}`;
        }
      }
      const privacyTip = rec.sensitive
        ? '\n🔒 识别为敏感资料，已归入本机 sensitive 隔离区，全程未发给任何外部 AI。'
        : '';
      await notifier.sendTelegramMessage(
        `✅ 已安全备份到家里电脑啦！\n`
        + `• 标签：${rec.label}\n`
        + `• 文件：${rec.fileName}（${rec.sizeText}）\n`
        + `• 校验：sha256 ${rec.sha256.slice(0, 12)}…\n`
        + `• 本地：${rec.fullPath}`
        + megaLine
        + privacyTip,
        {
          chatId,
          replyMarkup: {
            inline_keyboard: [[
              { text: '📋 查看最近备份', callback_data: 'bk:list' },
              { text: '🗑 删除这份备份', callback_data: 'bk:del:' + rec.id },
            ]],
          },
        }
      );
      if (!isDoc) {
        const scanTok = getTelegramBotExt().registerPendingScanBuffer({ chatId, buffer: dl.buffer, mime, caption: capText });
        const mealTok = registerPendingMealPhoto({ chatId, buffer: dl.buffer, mime, caption: capText });
        if (scanTok) {
          await notifier.sendTelegramMessage('💡 如果这张是生活单据/不在票、快递置き配照片，或食物热量照片，可点下方一键识别：', {
            chatId,
            silent: true,
            replyMarkup: {
              inline_keyboard: [
                [{ text: '📄 识别单据入日历', callback_data: 'scan:run:' + scanTok }, { text: '📦 识别快递放哪了', callback_data: 'pkg:photo:' + scanTok }],
                [{ text: '🍱 记饮食 / 估算卡路里', callback_data: 'healthmeal:analyze:' + mealTok }],
              ],
            },
          });
        }
      } else if (isPdfDoc) {
        const pdfTok = getTelegramBotExt().registerPendingPdfBuffer({ chatId, buffer: dl.buffer, fileName: originalName || 'statement.pdf', caption: capText });
        if (pdfTok) {
          await notifier.sendTelegramMessage('💡 如果这份 PDF 是银行入出金明细（MUFG / SMBC），点下方可一键自动平账对账：', {
            chatId,
            silent: true,
            replyMarkup: { inline_keyboard: [[{ text: '🧾 银行明细自动对账', callback_data: 'ldg:reconcile:' + pdfTok }]] },
          });
        }
      }
      emitChatTurn('收到你在手机发来的「' + rec.label + '」，已经安全存进电脑备份箱啦～');
    } catch (error) {
      await notifier.sendTelegramMessage('本地写入备份失败：' + ((error && error.message) || '未知错误'), { chatId });
    }
    return;
  }

  if (!trimmed) return;

  // A-0.5 饮食热量打字修正等待会话（点击「✏️ 打字修正热量 / 口味重算」后直接回文字即可）
  const waitMealRev = pendingMealRevision.get(String(chatId));
  if (waitMealRev) {
    if (waitMealRev.expiresAt < Date.now()) {
      pendingMealRevision.delete(String(chatId));
    } else if (!trimmed.startsWith('/')) {
      pendingMealRevision.delete(String(chatId));
      await notifier.sendTelegramMessage(`🧠 收到修正说明「${trimmed.slice(0, 50)}」，正在结合原菜品与口味重新核算卡路里…`, { chatId });
      const rev = await healthFitnessTracker.reviseMeal({
        mealId: waitMealRev.mealId,
        userNote: trimmed,
        aiService,
      });
      if (rev && rev.ok && rev.meal) {
        emitHealthFitnessUpdateToWin();
        await notifier.sendTelegramMessage(formatMealCardText(rev.meal, '✅ 已按你的说明重新核算热量'), {
          chatId,
          replyMarkup: buildMealCardMarkup(rev.meal.id),
        });
      } else {
        await notifier.sendTelegramMessage('修正失败：' + ((rev && rev.error) || '未知错误'), { chatId });
      }
      return;
    }
  }

  // A-0.6 二游日课 & 月卡/战令命令（/daily /pass /mp /bp）
  if (typeof gameDailyTracker !== 'undefined' && gameDailyTracker) {
    if (await gameDailyTracker.handleTelegramCommand({ chatId, text: trimmed, notifier })) {
      emitGameDailyUpdateToWin();
      return;
    }
  }

  // A-0.7 饮食热量与体重快捷命令（/meal /diet /eat /weight /体重 /workout /运动）
  const mealCmdM = trimmed.match(/^\/(?:meal|diet|eat|饮食)(?:@\w+)?(?:\s+([\s\S]+))?$/i);
  if (mealCmdM) {
    const desc = String(mealCmdM[1] || '').trim();
    if (!desc) {
      const snap = healthFitnessTracker.getDashboardSnapshot();
      const ts = snap.todaySummary || {};
      const meals = snap.todayMeals || [];
      const lines = [
        `🍱 今日饮食与热量记录（${snap.today}）`,
        `• 今日摄入：${ts.intakeKcal || 0} kcal（共 ${ts.mealCount || 0} 餐）`,
        `• 最新体重：${snap.weightSummary && snap.weightSummary.latestKg != null ? snap.weightSummary.latestKg + ' kg' : '未录入'}`,
        ...(meals.length ? ['', ...meals.map((m, i) => `${i + 1}. ${m.dishName} · ${m.caloriesKcal} kcal`)] : ['\n暂无记录：直接发食物照片附言「算热量」，或发 `/meal 鸡胸肉便当少油`']),
      ];
      await notifier.sendTelegramMessage(lines.join('\n'), { chatId });
      return;
    }
    const r = await healthFitnessTracker.estimateMealFromText({ text: desc, aiService });
    if (r && r.ok && r.meal) {
      emitHealthFitnessUpdateToWin();
      await notifier.sendTelegramMessage(formatMealCardText(r.meal), { chatId, replyMarkup: buildMealCardMarkup(r.meal.id) });
    } else {
      await notifier.sendTelegramMessage('记录饮食失败：' + ((r && r.error) || '未知错误'), { chatId });
    }
    return;
  }
  const wtCmdM = trimmed.match(/^\/(?:weight|体重)(?:@\w+)?\s+([0-9.]+)(?:\s+([\s\S]+))?$/i);
  if (wtCmdM) {
    const kg = Number(wtCmdM[1]);
    const note = String(wtCmdM[2] || '').trim();
    const r = healthFitnessTracker.logWeight({ kg, note, source: 'telegram' });
    if (r && r.ok) {
      emitHealthFitnessUpdateToWin();
      await notifier.sendTelegramMessage(`⚖️ 已记录今日体重：${r.entry.kg} kg${note ? '（' + note + '）' : ''}`, { chatId });
    } else {
      await notifier.sendTelegramMessage('记录体重失败：' + ((r && r.error) || '请输入合理数值如 /weight 54.2'), { chatId });
    }
    return;
  }
  const woCmdM = trimmed.match(/^\/(?:workout|运动)(?:@\w+)?\s+([\s\S]+)$/i);
  if (woCmdM) {
    const raw = String(woCmdM[1] || '').trim();
    const minM = raw.match(/(\d{1,3})\s*(?:分|分钟|min|m)\b/i);
    const minutes = minM ? Number(minM[1]) : 30;
    const title = raw.replace(/(\d{1,3})\s*(?:分|分钟|min|m)\b/i, '').trim() || '日常运动';
    const r = healthFitnessTracker.logWorkout({ title, minutes, source: 'telegram' });
    if (r && r.ok) {
      emitHealthFitnessUpdateToWin();
      await notifier.sendTelegramMessage(`🏃 已记录运动：${r.entry.title}（${r.entry.minutes} 分钟）`, { chatId });
    } else {
      await notifier.sendTelegramMessage('记录运动失败：' + ((r && r.error) || '未知错误'), { chatId });
    }
    return;
  }

  // A0. 紧急逃生舱：显式 /restart 与 /rollback 永远优先于所有扩展模块，防止扩展抛错时把远程恢复锁死
  if (/^\/restart(@\w+)?$/i.test(trimmed)) {
    await notifier.sendTelegramMessage('收到，家里电脑上的大肥鱼已建好回滚点，这就重启，几秒后回来～', { chatId });
    setTimeout(() => restartPetApp('telegram'), 700);
    return;
  }
  const rbM = trimmed.match(/^\/rollback(?:@\w+)?(?:\s+(.*))?$/i);
  if (rbM) {
    const arg = String(rbM[1] || '').trim();
    if (!arg || /^(list|ls|状态|列表)$/i.test(arg)) {
      const card = getRollbackManager().formatListCard(getPetName());
      await notifier.sendTelegramMessage(card.text, { chatId, replyMarkup: card.replyMarkup || undefined });
      return;
    }
    const r = getRollbackManager().restoreSnapshot(arg);
    if (!r || !r.ok) {
      await notifier.sendTelegramMessage(`⚠️ 回滚失败：${(r && r.error) || '未知错误'}`, { chatId });
      return;
    }
    await notifier.sendTelegramMessage(`⏪ 已恢复回滚点「${r.id}」（${r.restoredCount} 个文件），正在热重启大肥鱼…`, { chatId });
    setTimeout(() => restartPetApp('rollback'), 700);
    return;
  }

  // B. 备份列表查询（/backups / 口语模糊查询）
  if (
    /^\/backups(@\w+)?$/i.test(trimmed)
    || /^(?:看看|查一下|查看|列出|打开)?(?:我的|最近的?)?(?:备份|备份列表|备份记录|保险箱)(?:里有什么|记录|列表)?[吗呢呀吧？?。]*$/i.test(trimmed)
    || /^(?:我都?(?:存|备份)了(?:什么|些啥|啥)|看看我(?:存|备份)了(?:什么|啥))[吗呢呀？?。]*$/i.test(trimmed)
  ) {
    await sendBackupListToTelegram(notifier, chatId, backupVault.list(10));
    return;
  }

  // C. 检索并取回备份（/find 关键词 / 自然口语查找）
  const findBackupMatch = trimmed.match(/^(?:\/find(?:@\w+)?|(?:请|麻烦|帮我)?(?:找|查|搜|取|取回|翻)(?:一下|下)?(?:之前|上次|刚才|我)?(?:备份|存|保存|留档)的?|(?:找备份|查备份|取备份|取回备份|搜备份))\s*(.+)$/i);
  if (findBackupMatch && findBackupMatch[1] && !/^(?:一下|下)?(?:备份|存一下|留档)$/.test(findBackupMatch[1].trim())) {
    const kw = findBackupMatch[1].replace(/^(?:一下|下|一份|那个|关于|的)+/, '').replace(/(?:发给我|给我看看|在哪|在哪里|给我|吧|呀|呢|哦|[？?。！!])+$/g, '').trim();
    const hits = backupVault.search(kw, 8);
    if (!hits.length) {
      await notifier.sendTelegramMessage(`没找到包含「${kw}」的备份哦～发 /backups 可以看最近全部备份。`, { chatId });
      return;
    }
    if (hits.length === 1) {
      await sendBackupItemToTelegram(notifier, chatId, hits[0].id);
    } else {
      await sendBackupListToTelegram(notifier, chatId, hits, `找到 ${hits.length} 条包含「${kw}」的备份：`);
    }
    return;
  }

  // D. 纯文字备份（支持 /backup、前置「帮我存一下/留个底/备份 xxx」与后置「xxx 帮我备份一下」）
  const textBkPrefix = trimmed.match(/^(?:\/backup(?:@\w+)?|(?:请|麻烦|帮我)?(?:把这(?:个|条|段))?(?:备份|存一下|存进保险箱|记到保险箱|留个底|留档|保存一份|收起来)(?:一下)?)[：:\s]*([\s\S]+)$/i);
  const textBkSuffix = !textBkPrefix ? trimmed.match(/^([\s\S]{2,}?)[，,\s]+(?:请|麻烦)?(?:帮我)?(?:备份|存一下|存进保险箱|记到保险箱|留个底|留档|保存一下)(?:一下)?[吧呀呢哦~～!！。]*$/i) : null;
  if (textBkPrefix || textBkSuffix) {
    const body = String((textBkPrefix ? textBkPrefix[1] : textBkSuffix[1]) || '').trim();
    if (body) {
      const rec = backupVault.saveTextNote(body);
      let megaLine = '';
      if (megaBackup.isConfigured()) {
        const loaded = backupVault.readFile(rec.id);
        if (loaded) {
          const up = await megaBackup.uploadBuffer({ relPath: rec.relPath, fileName: rec.fileName, buffer: loaded.buffer });
          if (up && up.ok) {
            backupVault.setMegaInfo(rec.id, { nodeId: up.nodeId, remotePath: up.remotePath });
            megaLine = `\n• ☁️ MEGA 双重备份：已同步至 ${up.remotePath}`;
          } else {
            megaLine = `\n• ⚠️ MEGA 暂未同步（本地已保存）：${(up && up.error) || '网络异常'}`;
          }
        }
      }
      const privacyTip = rec.sensitive ? '\n🔒 已归入本机 sensitive 隔离区，未发给外部 AI。' : '';
      await notifier.sendTelegramMessage(
        `✅ 文字已备份到家里电脑！\n• 文件：${rec.fileName}（${rec.sizeText}）\n• 本地：${rec.fullPath}${megaLine}${privacyTip}`,
        {
          chatId,
          replyMarkup: {
            inline_keyboard: [[
              { text: '📋 查看最近备份', callback_data: 'bk:list' },
              { text: '🗑 删除这份备份', callback_data: 'bk:del:' + rec.id },
            ]],
          },
        }
      );
      return;
    }
  }

  // 0.05 /chat 模式：双银行记账口语 + 邮箱/快递口语（0 Token 本地直出）
  if (getTelegramChatTarget() !== 'work' && !/^\//.test(trimmed)) {
    const ldgIntent = parseExpenseLedgerChatIntent(trimmed);
    if (ldgIntent) {
      const ldgMarkup = getTelegramBotExt().buildLedgerReplyMarkup();
      if (ldgIntent.action === 'set_balance') {
        const r = expenseLedger.setBalance(ldgIntent.bank, ldgIntent.amount, 'Telegram 口语更新残高');
        await notifier.sendTelegramMessage(r.ok ? `✅ 记好啦！${r.label} 残高已更新为 ¥${r.balance.toLocaleString()}\n\n${expenseLedger.formatCompactSnapshot()}` : `⚠️ ${r.error}`, { chatId, replyMarkup: ldgMarkup });
        return;
      }
      if (ldgIntent.action === 'add_entry') {
        const r = expenseLedger.addEntry({ bank: ldgIntent.bank, dir: ldgIntent.dir, amount: ldgIntent.amount, merchant: ldgIntent.merchant, source: 'telegram-chat' });
        await notifier.sendTelegramMessage(r.ok ? `✅ 已记入 ${ldgIntent.bank.toUpperCase()}：${ldgIntent.dir > 0 ? '+' : '-'}¥${ldgIntent.amount.toLocaleString()}｜${ldgIntent.merchant}` : `⚠️ ${r.error}`, { chatId, replyMarkup: ldgMarkup });
        return;
      }
      if (ldgIntent.action === 'bills') { await notifier.sendTelegramMessage(expenseLedger.formatPendingBillsText(), { chatId, replyMarkup: ldgMarkup }); return; }
      if (ldgIntent.action === 'recent') { await notifier.sendTelegramMessage(expenseLedger.formatRecentEntriesText({ bank: ldgIntent.bank, limit: 12 }), { chatId, replyMarkup: ldgMarkup }); return; }
      if (ldgIntent.action === 'search') {
        const sr = expenseLedger.searchTransactions({ query: ldgIntent.query, amount: ldgIntent.amount });
        await notifier.sendTelegramMessage(expenseLedger.formatSearchReply(sr, { includeRefundFocus: Boolean(ldgIntent.includeRefundFocus) }), { chatId, replyMarkup: ldgMarkup });
        return;
      }
      await notifier.sendTelegramMessage(expenseLedger.formatSummaryText({ bank: ldgIntent.bank || '', monthHint: ldgIntent.monthHint || 'current' }), { chatId, replyMarkup: ldgMarkup });
      return;
    }
    const mpIntent = parseMailParcelChatIntent(trimmed);
    if (mpIntent && mailParcel) {
      if (mpIntent.domain === 'parcel' && mpIntent.action === 'done') {
        const r = mailParcel.markParcelDone(mpIntent.query, true);
        await notifier.sendTelegramMessage(r.ok ? `✅ 已标记签收完成：${r.parcel.itemName}（${r.parcel.trackingNo}）` : '⚠️ 没找到对应在途快递，发 /pkg 看序号吧～', { chatId });
        return;
      }
      if (mpIntent.domain === 'parcel' && (mpIntent.action === 'list' || mpIntent.action === 'list_detailed')) {
        await mailParcel.hydrateParcelSummaries();
        const outText = '📦 在途快递追踪：\n\n' + mailParcel.formatParcelsBriefText();
        await notifier.sendTelegramMessage(outText, { chatId, replyMarkup: { inline_keyboard: [[{ text: '🔄 刷新全部物流', callback_data: 'pkg:refresh:ALL' }, { text: '✉️ 扫邮箱抓单', callback_data: 'mp:clean' }]] } });
        triggerPostActionAssociation({ actionKind: 'parcel_list', userText: trimmed, resultText: outText, telegramChatId: chatId, notifier });
        return;
      }
      if (mpIntent.domain === 'parcel' && mpIntent.action === 'refresh') {
        await mailParcel.refreshAllParcels({ emitAlerts: false });
        const outText = '📦 快递最新状态：\n' + mailParcel.formatParcelsBriefText();
        await notifier.sendTelegramMessage(outText, { chatId });
        triggerPostActionAssociation({ actionKind: 'parcel_refresh', userText: trimmed, resultText: outText, telegramChatId: chatId, notifier });
        return;
      }
      if (mpIntent.domain === 'parcel' && mpIntent.action === 'add') {
        const r = await mailParcel.addParcel({ trackingNo: mpIntent.trackingNo, carrier: mpIntent.carrier, itemName: mpIntent.itemName, source: 'manual', emitVoice: true });
        await notifier.sendTelegramMessage(r && r.ok ? (r.duplicate ? `💡 ${r.duplicateVoice}\n\n${mailParcel.formatParcelLine(r.parcel)}` : `✅ 已加入快递追踪：\n${mailParcel.formatParcelLine(r.parcel)}`) : `⚠️ ${(r && r.error) || '录入失败'}`, { chatId });
        return;
      }
      if (mpIntent.domain === 'mail') {
        if (mpIntent.action === 'digest') {
          const outText = mailParcel.flushMailDigestNow({ slotLabel: '手动提前汇报', emitAlert: false, clearQueue: true }).text;
          await notifier.sendTelegramMessage(outText, { chatId });
          triggerPostActionAssociation({ actionKind: 'mail_digest', userText: trimmed, resultText: outText, telegramChatId: chatId, notifier });
          return;
        }
        if (!mailParcel.isGmailConfigured()) {
          await notifier.sendTelegramMessage('✉️ 还没绑定邮箱授权码哦～发 /mail_setup 查看教程！', { chatId });
          return;
        }
        const r = await mailParcel.scanGmailInbox({ days: 10, maxMessages: 25, createArchivePlan: true, emitAlerts: true });
        const outText = mailParcel.formatArchivePreviewText(r);
        await notifier.sendTelegramMessage(outText, { chatId });
        triggerPostActionAssociation({ actionKind: 'mail_scan', userText: trimmed, resultText: outText, telegramChatId: chatId, notifier, meta: { planId: r && r.planId ? r.planId : '' } });
        return;
      }
    }
  }

  // 0. /reminders 查看/管理待触发提醒
  if (/^\/reminders(@\w+)?$/i.test(trimmed) || (getTelegramChatTarget() !== 'work' && /^(?:看看|查一下|查看)?(?:我的|还有(?:哪些|啥)|我设了哪些)?(?:待办)?提醒(?:列表|事项)?[吗呢呀？?。]*$/i.test(trimmed))) {
    const list = reminderCenter.listUpcoming();
    if (!list.length) {
      await notifier.sendTelegramMessage('目前没有待触发的提醒哦～\n直接发「20分钟后提醒我喝水」或「明天下午3点提醒我开会」就能新建。', { chatId });
      return;
    }
    const lines = list.map((r, i) => {
      const rep = r.repeat === 'daily' ? ' [每天]' : '';
      const urg = r.urgent ? ' 🔔强提醒' : '';
      return `${i + 1}. ${r.dateTimeText}${rep}${urg} — ${r.label}`;
    });
    const buttons = list.slice(0, 8).map((r, i) => ([{
      text: `🗑 取消 #${i + 1}（${r.timeText} ${r.label.slice(0, 10)}）`,
      callback_data: 'rem:del:' + r.id,
    }]));
    await notifier.sendTelegramMessage('当前待触发提醒：\n' + lines.join('\n'), {
      chatId,
      replyMarkup: { inline_keyboard: buttons },
    });
    return;
  }

  // 0.5 /remind 或自然语言设定提醒（双向同步到桌面「今日」页 + 重启持久化）
  const parsedRem = (getTelegramChatTarget() !== 'work' || /^\/remind\b/i.test(trimmed))
    ? parseReminderText(trimmed, Date.now(), getPetName())
    : null;
  if (parsedRem) {
    const item = reminderCenter.add({ ...parsedRem, source: 'telegram' });
    if (item) syncReminderToAppleCalendar(item).catch(() => {});
    if (item) {
      const whenText = formatReminderWhen(item);
      const urgText = item.urgent ? '（已标为重要强提醒：Bark 连续响铃 + 未确认 5 分钟追催）' : '';
      await notifier.sendTelegramMessage(
        `记好啦～会在 ${whenText} 提醒你：「${item.label}」${urgText}\n已同步到家里电脑的大肥鱼「今日」列表。`,
        {
          chatId,
          replyMarkup: { inline_keyboard: [[{ text: '🗑 撤销这条提醒', callback_data: 'rem:del:' + item.id }]] },
        }
      );
      return;
    }
  }
  // 0.7 /price 海外商品盯梢指令与手机转发商品链接自动盯梢
  if (/^\/price(@\w+)?(?:\s+([\s\S]+))?$/i.test(trimmed)) {
    const pm = trimmed.match(/^\/price(@\w+)?(?:\s+([\s\S]+))?$/i);
    const pArg = String((pm && pm[2]) || '').trim();
    try {
      if (!pArg || /^list|列表$/i.test(pArg)) {
        const snap = priceWatch.getSnapshot();
        const items = Array.isArray(snap.items) ? snap.items : [];
        const rows = [];
        if (items.length) {
          rows.push([{ text: '🔄 全部立即复查', callback_data: 'pw:refresh:ALL' }]);
          items.slice(0, 6).forEach((it, idx) => {
            rows.push([
              { text: `🔄 复查 #${idx + 1}`, callback_data: 'pw:refresh:' + it.id },
              { text: `🛑 停盯 #${idx + 1}`, callback_data: 'pw:remove:' + it.id },
            ]);
          });
        }
        await notifier.sendTelegramMessage('🛍 海外商品盯梢列表：\n' + priceWatch.formatBriefText() + '\n\n用法：/price add <商品链接> [目标价] · /price refresh · /price del <序号>', {
          chatId,
          replyMarkup: rows.length ? { inline_keyboard: rows } : undefined,
        });
        return;
      }
      if (/^(?:refresh|刷新|复查)$/i.test(pArg)) {
        await notifier.sendTelegramMessage('🛍 正在逐项复查盯梢商品最新价格与库存，稍等片刻…', { chatId, silent: true });
        await priceWatch.refreshAll({ emitAlerts: false });
        await notifier.sendTelegramMessage('🛍 全部盯梢商品最新状态：\n' + priceWatch.formatBriefText(), {
          chatId,
          replyMarkup: { inline_keyboard: [[{ text: '🔄 再次复查', callback_data: 'pw:refresh:ALL' }]] },
        });
        return;
      }
      const addM = pArg.match(/^(?:add\s+)?(https?:\/\/\S+)(?:\s+[¥￥$£€]?(\d+(?:\.\d{1,2})?))?/i);
      if (addM) {
        const url = addM[1].trim();
        const targetPrice = addM[2] ? Number(addM[2]) : null;
        await notifier.sendTelegramMessage('🛍 正在抓首帧价格与库存并加入盯梢…', { chatId, silent: true });
        const res = await priceWatch.addItem({ url, targetPrice });
        if (!res.ok) {
          await notifier.sendTelegramMessage('⚠️ 添加盯梢失败：' + (res.message || res.error || '链接不可用'), { chatId });
        } else {
          await notifier.sendTelegramMessage(
            `✅ ${res.existed ? '已更新' : '已加入'}海外商品盯梢：\n` + priceWatch.formatItemSummary(res.item),
            {
              chatId,
              replyMarkup: {
                inline_keyboard: [
                  [{ text: '🔗 打开商品页', url: res.item.url }],
                  [
                    { text: '🔄 立即复查', callback_data: 'pw:refresh:' + res.item.id },
                    { text: '🛑 停止盯梢', callback_data: 'pw:remove:' + res.item.id },
                  ],
                ],
              },
            }
          );
        }
        return;
      }
      const ebayM = pArg.match(/^ebay\s+(\S+)\s+(\S+)$/i);
      if (ebayM) {
        const ok = priceWatch.setEbayApiCredentials(ebayM[1], ebayM[2]);
        await notifier.sendTelegramMessage(
          ok
            ? '✅ 已保存 eBay 官方 Browse API 凭据（本机私密存储，0 验证码每天 5,000 次免费）！建议顺手删掉上面含密钥的消息，现在发 /price refresh 即可实测官方通道～'
            : '⚠️ 凭据格式无效，请检查 Client ID 与 Client Secret。',
          { chatId }
        );
        return;
      }
      const delM = pArg.match(/^(?:del|rm|remove|delete|删除|取消)\s+(.+)$/i);
      if (delM) {
        const r = priceWatch.removeItem(delM[1].trim());
        await notifier.sendTelegramMessage(
          r.ok ? `🛑 已停止盯梢：${priceWatch.formatItemSummary(r.removed)}` : '未找到对应的盯梢商品，可先发 /price 查看序号。',
          { chatId }
        );
        return;
      }
      await notifier.sendTelegramMessage('用法：/price（查看列表）、/price add <商品链接> [目标价]、/price refresh、/price del <序号>', { chatId });
    } catch (err) {
      await notifier.sendTelegramMessage('处理商品盯梢指令出错：' + ((err && err.message) || '未知错误'), { chatId });
    }
    return;
  }

  if (getTelegramChatTarget() !== 'work' && !/^\//.test(trimmed)) {
    const pwIntent = parsePriceWatchChatIntent(trimmed);
    if (pwIntent) {
      if (pwIntent.action === 'list') {
        await notifier.sendTelegramMessage('🛍 海外商品盯梢列表：\n' + priceWatch.formatBriefText(), { chatId, replyMarkup: { inline_keyboard: [[{ text: '🔄 全部立即复查', callback_data: 'pw:refresh:ALL' }]] } });
        return;
      }
      if (pwIntent.action === 'clear_all') {
        const r = priceWatch.clearAll();
        await notifier.sendTelegramMessage(r.count > 0 ? `✅ 已清空全部 ${r.count} 个商品盯梢～` : '当前本来就没有在盯梢的商品哦～', { chatId });
        return;
      }
      if (pwIntent.action === 'remove') {
        const r = priceWatch.removeItem(pwIntent.query);
        await notifier.sendTelegramMessage(r.ok ? `🛑 已停止盯梢：${priceWatch.formatItemSummary(r.removed)}` : '没找到对应盯梢商品，发 /price 查看列表序号吧～', { chatId });
        return;
      }
      if (pwIntent.action === 'refresh') {
        await priceWatch.refreshAll({ emitAlerts: false });
        await notifier.sendTelegramMessage('🛍 盯梢商品最新状态：\n' + priceWatch.formatBriefText(), { chatId });
        return;
      }
      if (pwIntent.action === 'add' && pwIntent.url) {
        await notifier.sendTelegramMessage('🛍 识别到海外商品链接，正在抓取价格并加入盯梢…', { chatId, silent: true });
        const res = await priceWatch.addItem({ url: pwIntent.url, targetPrice: pwIntent.targetPrice });
        if (res.ok) {
          await notifier.sendTelegramMessage(
            `✅ ${res.existed ? '已更新' : '已加入'}海外商品盯梢：\n` + priceWatch.formatItemSummary(res.item),
            {
              chatId,
              replyMarkup: {
                inline_keyboard: [
                  [{ text: '🔗 打开商品页', url: res.item.url }],
                  [
                    { text: '🔄 立即复查', callback_data: 'pw:refresh:' + res.item.id },
                    { text: '🛑 停止盯梢', callback_data: 'pw:remove:' + res.item.id },
                  ],
                ],
              },
            }
          );
        } else {
          await notifier.sendTelegramMessage('⚠️ ' + (res.message || '该链接暂不支持商品盯梢'), { chatId });
        }
        return;
      }
    }
  }

  // 0.8 统一扩展指令（/brief /game /today /cal /route /weather /search /sleep /shutdown确认 /uac /notify /logs）
  if (await getTelegramBotExt().handleCommand({ chatId, text: trimmed, voice, notifier })) {
    return;
  }

  // 2026-12-07：诊断——记录进入 /work /chat /voice /target 处理
  try { log('telegram cmd see: ' + trimmed.slice(0, 40)); } catch (e) {}
  // 0. /voice 开关 /chat 外部 API 语音朗读（默认开启）
  {
    const voiceCmd = trimmed.match(/^\/voice(@\w+)?(?:\s+(.*))?$/i);
    if (voiceCmd) {
      const arg = String(voiceCmd[2] || '').trim().toLowerCase();
      if (!arg) {
        const on = notifier.config.telegram.sendVoice !== false;
        await notifier.sendTelegramMessage(
          (on ? '🔊 当前 /chat 语音朗读：已开启（默认，调用 BreezeBlue 外部 API）' : '🔇 当前 /chat 语音朗读：已关闭（仅发送文字）')
          + '\n也可以直接发 /voice on 或 /voice off 切换～',
          { chatId, replyMarkup: buildVoiceToggleMarkup(on) }
        );
        return;
      }
      if (/^(on|1|true|open|enable|开|开启|打开)$/i.test(arg)) {
        notifier.config.telegram.sendVoice = true;
        notifier.saveConfig();
        await notifier.sendTelegramMessage('🔊 已开启 /chat 语音朗读（BreezeBlue 外部 API），之后陪聊回复会自动附带语音条～', {
          chatId,
          replyMarkup: buildVoiceToggleMarkup(true),
        });
        return;
      }
      if (/^(off|0|false|close|disable|关|关闭|静音)$/i.test(arg)) {
        notifier.config.telegram.sendVoice = false;
        notifier.saveConfig();
        await notifier.sendTelegramMessage('🔇 已关闭 /chat 语音朗读，之后陪聊只发文字消息（随时发 /voice 重新打开）～', {
          chatId,
          replyMarkup: buildVoiceToggleMarkup(false),
        });
        return;
      }
      await notifier.sendTelegramMessage('用法：/voice（查看与按钮切换）、/voice on（开启）、/voice off（关闭）', { chatId });
      return;
    }
  }
  // 0. /work（含 /work_status 分支）、/chat 与 /target 双向模式切换
  {
    if (/^\/work_status(@\w+)?$/i.test(trimmed) || /^\/work(@\w+)?\s+status$/i.test(trimmed)) {
      await notifier.sendTelegramMessage(buildWorkStatusSummaryText(), { chatId, replyMarkup: buildWorkProgressMarkup() });
      return;
    }
    const workCmd = trimmed.match(/^\/work(@\w+)?(?:\s+([\s\S]+))?$/i);
    if (workCmd) {
      setTelegramChatTarget('work');
      armWorkStrictLock(chatId);
      try {
        const st = await agentTransport.status();
        if (st && st.bindings && st.bindings.work) {
          if (st.bindings.work.sessionId) workSessionMeta.sessionId = String(st.bindings.work.sessionId);
          if (st.bindings.work.title) workSessionMeta.title = String(st.bindings.work.title);
          if (!agentStreams.work) startAgentStream('work');
        }
      } catch {}
      const inlineTask = String(workCmd[2] || '').trim();
      if (!inlineTask) {
        const wTitle = getWorkBindingTitle();
        await notifier.sendTelegramMessage(
          `📋 已进入 /work 模式，当前主工作区：【${wTitle}】\n`
          + `• 🔒 已锁定严格仅接收主工作区消息（陪聊侧暂存不打扰）；空闲满 10 分钟后自动解除限制并补推暂存消息（标注多久前）\n`
          + `• 每次【${wTitle}】运行结束（成功 / 出错），最终结果发到这里，Bark 发简短摘要引导点进 Telegram\n`
          + `• 现在直接发文字即可下达指令（发 /chat 切回陪聊）`,
          { chatId }
        );
        await flushHeldMessages('work', chatId);
        return;
      }
      // 带参数：先补推可能暂存的 work 消息，再把指令正文交给下方主工作区转发逻辑
      flushHeldMessages('work', chatId).catch(() => {});
      trimmed = inlineTask;
    }
    if (/^\/chat(@\w+)?$/i.test(trimmed)) {
      setTelegramChatTarget('chat');
      enterChatStrictMode(chatId);
      const voiceOn = notifier.config.telegram.sendVoice !== false;
      await notifier.sendTelegramMessage(
        `💬 已切回大肥鱼陪聊模式\n`
        + `• 🔒 严格仅接收陪聊侧消息（主工作区消息先暂存）；闲置 5 分钟无输入将静默切回双侧接收并补推暂存消息（标注多久前）\n`
        + `• ${voiceOn ? '🔊 外部 API 语音朗读：已开启（默认）' : '🔇 外部 API 语音朗读：已关闭'}（随时发 /voice 切换）`,
        { chatId, replyMarkup: buildVoiceToggleMarkup(voiceOn) }
      );
      await flushHeldMessages('chat', chatId);
      return;
    }
    const tm = trimmed.match(/^\/target(@\w+)?(\s+.*)?$/i);
    if (tm) {
      const arg = String(tm[2] || '').trim().toLowerCase();
      const wTitle = getWorkBindingTitle();
      const voiceOn = notifier.config.telegram.sendVoice !== false;
      if (!arg) {
        const cur = getTelegramChatTarget();
        await notifier.sendTelegramMessage(
          '当前发送目标：' + (cur === 'work' ? `📋 主工作区【${wTitle}】` : '💬 大肥鱼陪聊通道')
          + '\n当前接收范围：' + formatReceiveScopeStatus()
          + '\n/chat 语音朗读：' + (voiceOn ? '🔊 已开启' : '🔇 已关闭')
          + '\n\n切换：/work（主工作区）· /chat（陪聊）· /voice（开关朗读）',
          { chatId, replyMarkup: buildVoiceToggleMarkup(voiceOn) }
        );
        return;
      }
      if (arg === 'work') {
        setTelegramChatTarget('work');
        armWorkStrictLock(chatId);
        if (!agentStreams.work) {
          try { startAgentStream('work'); } catch {}
        }
        await notifier.sendTelegramMessage(
          `已切换：📋 主工作区【${wTitle}】\n🔒 严格仅接收主工作区消息，空闲 10 分钟后自动解除限制并补推暂存内容。`,
          { chatId }
        );
        await flushHeldMessages('work', chatId);
        return;
      }
      if (arg === 'chat') {
        setTelegramChatTarget('chat');
        enterChatStrictMode(chatId);
        await notifier.sendTelegramMessage(
          `已切换：💬 大肥鱼陪聊通道\n🔒 严格仅接收陪聊侧消息（5 分钟无输入静默切回双侧并补推暂存内容），语音朗读：${voiceOn ? '🔊 已开启' : '🔇 已关闭'}。`,
          { chatId, replyMarkup: buildVoiceToggleMarkup(voiceOn) }
        );
        await flushHeldMessages('chat', chatId);
        return;
      }
      await notifier.sendTelegramMessage('用法：/target（查看）、/work（切主工作区）、/chat（切陪聊）、/voice（开关朗读）', { chatId });
      return;
    }
  }

  // 1. 系统电源命令：/shutdown /reboot /logoff /lock（明确斜杠命令，直接执行；/restart 留给下方重启桌宠）
  {
    const powerMatch = trimmed.match(/^\/(shutdown|poweroff|reboot|logoff|lock)(@\w+)?$/i);
    if (powerMatch) {
      const actionMap = { shutdown: 'shutdown', poweroff: 'shutdown', reboot: 'reboot', logoff: 'logoff', lock: 'lock' };
      const action = actionMap[powerMatch[1].toLowerCase()];
      const def = POWER_ACTIONS[action];
      await notifier.sendTelegramMessage('收到，' + def.tip + '～', { chatId });
      setTimeout(() => { try { executePowerAction(action); } catch (e) {} }, 800);
      return;
    }
  }

  // 1. /status 或 硬件/温度查询
  if (/^\/status(@\w+)?$/i.test(trimmed) || (getTelegramChatTarget() !== 'work' && /^(?:看看|查一下)?(?:家里)?(?:电脑|硬件)?(?:状态|温度|热不热|怎么样|硬件状态)[吗呢呀？?。]*$/i.test(trimmed))) {
    const reply = await formatRemoteHwStatus();
    await notifier.sendTelegramMessage(reply, { chatId });
    return;
  }

  // 2. /fan 查看或调节 ASUS 风扇
  if (/^\/fan(@\w+)?(\s+.*)?$/i.test(trimmed)) {
    const arg = trimmed.replace(/^\/fan(@\w+)?/i, '').trim();
    const listRes = await runFanCtl(['list']);
    const fans = listRes && listRes.ok && Array.isArray(listRes.value) ? listRes.value : [];
    if (!fans.length) {
      await notifier.sendTelegramMessage('没有读到可控制的 ASUS 风扇通道（确认 lhm-fanctl.exe 可用）。', { chatId });
      return;
    }
    if (!arg) {
      const lines = fans.map((f) => `• ${f.name}: ${f.rpm != null ? Math.round(f.rpm) + ' RPM' : ''}${f.value != null ? ' (' + Math.round(f.value) + '%)' : ''}`);
      await notifier.sendTelegramMessage('当前 ASUS 风扇：\n' + lines.join('\n') + '\n\n用法：/fan 65（全部设为 65%）或 /fan Fan #1 70', { chatId });
      return;
    }
    const numOnly = arg.match(/^(\d{1,3})%?$/);
    if (numOnly) {
      const target = Math.max(0, Math.min(100, Number(numOnly[1])));
      const okNames = [];
      for (const f of fans) {
        if (!f || !f.name) continue;
        const r = await runFanCtl(['set', f.name, String(target)]);
        if (r && r.ok) okNames.push(f.name);
      }
      await notifier.sendTelegramMessage(
        okNames.length ? `已把 ${okNames.join('、')} 调整到 ${target}% 啦～` : '风扇调整失败，请检查管理员权限。',
        { chatId }
      );
      return;
    }
    const named = arg.match(/^(.+?)\s+(\d{1,3})%?$/);
    if (named) {
      const name = named[1].trim();
      const target = Math.max(0, Math.min(100, Number(named[2])));
      const r = await runFanCtl(['set', name, String(target)]);
      await notifier.sendTelegramMessage(
        r && r.ok ? `已把 ${name} 调整到 ${target}%～` : `调节 ${name} 失败：${(r && r.error) || '未知错误'}`,
        { chatId }
      );
      return;
    }
    await notifier.sendTelegramMessage('格式不太对哦～请发 /fan 查看列表，或发 /fan 65 / /fan Fan #1 70。', { chatId });
    return;
  }

  // 3. /screen 远程截屏（受锁屏和隐私软件保护）
  if (/^\/screen(@\w+)?$/i.test(trimmed) || (getTelegramChatTarget() !== 'work' && /^(?:请|麻烦|帮我)?(?:看看|发张|截个?)?(?:家里电脑)?(?:屏幕|截屏|截图)(?:看看|给我)?[吧呀呢哦？?。]*$/i.test(trimmed))) {
    try {
      const gate = await isDshScreenAllowed();
      if (!gate.ok) {
        await notifier.sendTelegramMessage(gate.message || '屏幕查看权限当前已关闭。', { chatId });
        return;
      }
      const frame = await captureDisplayForAgent({ maxWidth: 1280, maxHeight: 800, quality: 78 });
      await notifier.sendTelegramPhoto(frame.data, '家里电脑当前屏幕（' + formatCurrentTimeTag() + '）', { chatId });
    } catch (error) {
      const reason = String((error && error.message) || 'unknown');
      const tip = reason === 'screen-locked'
        ? '电脑目前锁屏了，不能截屏哦。'
        : reason === 'private-app'
          ? '前台是隐私应用，已自动保护不截屏。'
          : '截屏失败：' + reason;
      await notifier.sendTelegramMessage(tip, { chatId });
    }
    return;
  }

  // 4. /say 让电脑上的大肥鱼当场说话
  if (/^\/say(@\w+)?\s+(.+)/i.test(trimmed)) {
    const sentence = trimmed.replace(/^\/say(@\w+)?\s+/i, '').trim();
    emitChatTurn(sentence);
    await notifier.sendTelegramMessage('已经让家里电脑上的我说出口啦：「' + sentence + '」', { chatId });
    return;
  }

  // 4.5 /restart 远程重启家里电脑上的大肥鱼
  if (/^\/restart(@\w+)?$/i.test(trimmed) || (getTelegramChatTarget() !== 'work' && RESTART_PET_PATTERN.test(trimmed))) {
    await notifier.sendTelegramMessage('收到，家里电脑上的大肥鱼已建好回滚点，这就重启，几秒后回来～', { chatId });
    setTimeout(() => restartPetApp('telegram'), 700);
    return;
  }

  // 5. 普通文字：转发给家里大肥鱼 DSH 陪伴会话，把回复（+ 可选 BreezeBlue 语音）送回 iPhone Telegram
  try {
    const st = await agentTransport.status();
    if (!st || !st.connected) {
      try {
        const pendingRems = reminderCenter.listPendingAck();
        const ackMatch = matchReminderAckReply(trimmed, pendingRems, getPetName());
        if (ackMatch && ackMatch.matched && ackMatch.items.length) {
          for (const it of ackMatch.items) {
            reminderCenter.confirm(it.id);
            reminderCenter.acknowledge(it.id);
          }
          const names = ackMatch.items.map((x) => '「' + x.label + '」').join('、');
          await notifier.sendTelegramMessage('好哒～' + names + '已帮你确认啦，不会再催你咯！', { chatId });
          return;
        }
      } catch {}
      await notifier.sendTelegramMessage('家里电脑的 DSH 暂时没连上，不过 /status、/fan、/screen 都可以正常用哦～', { chatId });
      return;
    }
    const targetChannel = getTelegramChatTarget();
    if (targetChannel === 'work') {
      // 用户在 /work 下达新指令时刷新 10 分钟空闲倒计时
      touchWorkStrictActivity(chatId);
    }
    if (st.bindings && st.bindings.work) {
      if (st.bindings.work.sessionId) workSessionMeta.sessionId = String(st.bindings.work.sessionId);
      if (st.bindings.work.title) workSessionMeta.title = String(st.bindings.work.title);
    }
    if (!agentStreams[targetChannel] && st.bindings && st.bindings[targetChannel]) {
      startAgentStream(targetChannel);
    }
    if (pendingTelegramChat) {
      clearTimeout(pendingTelegramChat.timer);
      pendingTelegramChat = null;
    }
    const deliver = async (replyText) => {
      await notifier.sendTelegramMessage(replyText, { chatId });
      if (targetChannel === 'chat' && notifier.config.telegram.sendVoice) {
        const voiceRes = await synthesizeBreezeOnlyAudio(replyText);
        if (voiceRes && voiceRes.audio) {
          await notifier.sendTelegramAudio(voiceRes.audio, '大肥鱼回复', { chatId, mime: voiceRes.mime });
        }
      }
    };
    const timeoutMs = targetChannel === 'work' ? WORK_MAX_WAIT_MS : 45000;
    const timer = setTimeout(() => {
      if (!pendingTelegramChat) return;
      const p = pendingTelegramChat;
      pendingTelegramChat = null;
      if (p.channel === 'work') stopWorkProgressMonitor();
      const partial = p.messages.length ? p.messages.join('\n\n') : p.delta.trim();
      if (partial) p.deliver(partial).catch(() => {});
      else notifier.sendTelegramMessage(
        p.channel === 'work'
          ? `主工作区【${getWorkBindingTitle()}】已运行超过 20 分钟，阶梯心跳先休息一下；完成后仍会自动推送结果～（/work_status 查进度）`
          : '等待回复超时了，待会儿再试一下吧～',
        { chatId, replyMarkup: p.channel === 'work' ? buildWorkProgressMarkup() : undefined }
      ).catch(() => {});
    }, timeoutMs);
    pendingTelegramChat = { chatId, channel: targetChannel, messages: [], delta: '', timer, deliver };
    if (targetChannel === 'work') {
      const now = Date.now();
      workTurnBuffer = { turn: null, messages: [], delta: '', startedAt: now, lastActivityAt: now, stepCount: 0, lastEventLabel: '指令已送达' };
      startWorkProgressMonitor(chatId);
    }

    const tgAcked = [];
    if (targetChannel === 'chat') {
      try {
        const pendingRems = reminderCenter.listPendingAck();
        const ackMatch = matchReminderAckReply(trimmed, pendingRems, getPetName());
        if (ackMatch && ackMatch.matched && ackMatch.items.length) {
          for (const it of ackMatch.items) {
            reminderCenter.confirm(it.id);
            reminderCenter.acknowledge(it.id);
            tgAcked.push(it);
          }
          log('reminder auto-acked via telegram chat: ' + tgAcked.map((x) => x.label).join(','));
        }
      } catch {}
    }
    let tgDomainCtx = '';
    if (targetChannel === 'chat') {
      lastTelegramChatActivity = { chatId, at: Date.now() };
      try {
        tgDomainCtx = await getTelegramBotExt().buildChatContextForTelegram(trimmed);
      } catch {}
      try {
        if (typeof mailParcel !== 'undefined' && mailParcel && mailParcel.isGmailConfigured() && /(?:扫一?下|查一?下|看一?下|翻一?下|找一?下|有没有|收到|发来).{0,12}(?:新?邮件|邮箱|gmail|招待状|邀请|来信)|(?:邮件|邮箱|那封信).{0,16}(?:内容|写了|改到|延迟|延后|时间|几点|确认|通知|更新|账单|单号)/i.test(trimmed)) {
          const mr = await mailParcel.searchRecentMailsForChat(trimmed, { days: 5, maxPerAccount: 15, liveScan: true });
          if (mr && mr.ok && mr.text) {
            tgDomainCtx = [tgDomainCtx, '[背景参考 · 桌宠实时扫描全部邮箱拿到的真实邮件与正文摘要（严格据此回答，切勿说没法扫邮件）：\n' + mr.text + '\n]'].filter(Boolean).join('\n');
          }
        }
      } catch {}
    }
    const tgRemCtx = targetChannel === 'chat'
      ? [buildRecentReminderContext(reminderCenter, tgAcked), buildRecentScreenPeekContext(), buildRecentLocalActionContext(trimmed), tgDomainCtx].filter(Boolean).join('\n')
      : '';
    const timeTag = formatCurrentTimeTag();
    const res = await agentTransport.send({
      channel: targetChannel,
      text: targetChannel === 'work'
        ? trimmed
        : `${timeTag}${tgRemCtx ? '\n' + tgRemCtx : ''}\n[主人正通过 iPhone Telegram 远程发来消息]\n${trimmed}`,
    });
    if (!res || res.ok === false) {
      clearTimeout(timer);
      pendingTelegramChat = null;
      await notifier.sendTelegramMessage(
        targetChannel === 'work'
          ? `发送指令给主工作区【${getWorkBindingTitle()}】失败了（${(res && res.error) || '请确认 DSH 会话在线'}）。`
          : '发送给家里大肥鱼失败了，请确认桌宠聊天会话在线。',
        { chatId }
      );
      return;
    }
    if (targetChannel === 'work') {
      await notifier.sendTelegramMessage(
        `📨 已转交主工作区【${getWorkBindingTitle()}】执行，完成后会把最终结果发给你～`,
        { chatId, silent: true }
      );
    }
  } catch (error) {
    await notifier.sendTelegramMessage('远程对话出错：' + ((error && error.message) || 'unknown'), { chatId });
  }
}

const backupVault = createBackupVault({
  rootDir: BACKUP_VAULT_DIR,
  log: (line) => log(line),
});

async function sendBackupItemToTelegram(notifier, chatId, itemId) {
  const loaded = backupVault.readFile(itemId);
  if (!loaded) {
    await notifier.sendTelegramMessage('这份备份文件已经不在磁盘上了。', { chatId });
    return false;
  }
  const { record, buffer } = loaded;
  const cap = `📦 ${record.label}（${record.timeText} · ${record.sizeText}）`;
  if (record.kind === 'photo') {
    await notifier.sendTelegramPhoto(buffer, cap, { chatId });
  } else {
    await notifier.sendTelegramDocument(buffer, record.fileName, cap, { chatId, mime: record.mime || undefined });
  }
  return true;
}

async function sendBackupListToTelegram(notifier, chatId, list, heading = '家里电脑最近的备份：') {
  if (!list.length) {
    await notifier.sendTelegramMessage('备份保险箱里还没有内容哦～\n直接发任意图片/文件给我，或发「/backup 内容」就会自动安全归档到家里电脑。', { chatId });
    return;
  }
  const lines = list.map((it, i) => {
    const icon = it.sensitive ? '🔒' : (it.kind === 'photo' ? '🖼' : it.kind === 'note' ? '📝' : '📄');
    return `${i + 1}. ${icon} [${it.timeText}] ${it.label}（${it.sizeText}）`;
  });
  const buttons = list.slice(0, 8).map((it, i) => ([
    { text: `📤 取回 #${i + 1}（${it.label.slice(0, 10)}）`, callback_data: 'bk:get:' + it.id },
    { text: '🗑', callback_data: 'bk:del:' + it.id },
  ]));
  await notifier.sendTelegramMessage(heading + '\n' + lines.join('\n'), {
    chatId,
    replyMarkup: { inline_keyboard: buttons },
  });
}

function buildReminderButtons(remId) {
  return {
    inline_keyboard: [[
      { text: '✅ 知道了', callback_data: 'rem:ack:' + remId },
      { text: '⏰ 10分钟后', callback_data: 'rem:snooze:' + remId + ':10' },
      { text: '⏰ 30分钟后', callback_data: 'rem:snooze:' + remId + ':30' },
    ]],
  };
}

const reminderCenter = createReminderCenter({
  storageFile: REMINDERS_FILE,
  log: (line) => log(line),
  readCalendarDay: (d) => calendar.readDay(d),
  calendarLeadMinutes: 10,
  onFire: async (item) => {
    const hm = formatHm(item.at);
    const msg = item.missed
      ? `刚才错过了 ${hm} 的提醒：「${item.label}」，记得处理一下哦～`
      : `「${item.label}」时间到啦，现在 ${hm} 了。${item.repeat === 'daily' ? '（每日提醒已自动排到明天）' : ''}`;
    emitChatTurn(msg);
    showWindowsSystemNotification(item.urgent ? '大肥鱼 · 重要提醒' : '大肥鱼 · 定时提醒', msg);
    let audio = null;
    if (mobileNotifier && mobileNotifier.config.enabled && mobileNotifier.config.telegram.sendVoice) {
      audio = await synthesizeBreezeOnlyAudio(msg);
    }
    pushMobileNotification({
      event: 'reminder',
      title: item.urgent ? '大肥鱼 · 重要提醒' : '大肥鱼 · 定时提醒',
      body: msg,
      priority: 'reminder',
      barkCall: item.urgent === true,
      replyMarkup: buildReminderButtons(item.id),
      audioBytes: audio ? audio.audio : null,
      audioMime: audio ? audio.mime : 'audio/mpeg',
    });
    log('reminder fired id=' + item.id + ' missed=' + !!item.missed + ' label=' + item.label);
  },
  onFollowup: async (item) => {
    const msg = `再轻轻催你一次～「${item.label}」还没点确认哦，别忘啦！`;
    emitChatTurn(msg);
    showWindowsSystemNotification('大肥鱼 · 二次追催', msg);
    pushMobileNotification({
      event: 'reminder',
      title: '大肥鱼 · 二次追催',
      body: msg,
      priority: 'urgent',
      barkCall: true,
      replyMarkup: buildReminderButtons(item.id),
    });
    log('reminder followup fired id=' + item.id + ' label=' + item.label);
  },
  onCalendarDue: async (ev) => {
    const msg = ev.minsLeft > 0
      ? `还有 ${ev.minsLeft} 分钟（${ev.timeText}）有日程：「${ev.label}」，提前准备一下哦～`
      : `日程「${ev.label}」到点了（${ev.timeText}）！`;
    emitChatTurn(msg);
    showWindowsSystemNotification('大肥鱼 · 日程即将开始', msg);
    pushMobileNotification({
      event: 'reminder',
      title: '大肥鱼 · 日程即将开始',
      body: msg,
      priority: 'reminder',
      barkCall: ev.urgent === true,
    });
    log('calendar pre-alert fired ' + ev.timeText + ' ' + ev.label);
  },
});

async function handleTelegramCallback({ chatId, messageId, text, callbackQueryId, data, notifier }) {
  // -1.5 联想思维快捷按钮（assoc:<token>）→ 一键把联想话术发给大肥鱼 /chat 执行
  if (String(data || '').startsWith('assoc:')) {
    const tok = String(data || '').slice(6).trim();
    const entry = assocTelegramPrompts.get(tok);
    if (!entry || entry.chatId !== String(chatId)) {
      await notifier.answerCallbackQuery(callbackQueryId, '这条联想快捷按钮已过期 ⌛');
      return;
    }
    assocTelegramPrompts.delete(tok);
    await notifier.answerCallbackQuery(callbackQueryId, '执行：' + entry.text.slice(0, 16));
    setTelegramChatTarget('chat');
    await handleTelegramRemoteCommand({ chatId, text: entry.text, notifier });
    return;
  }

  // -1. 一键回滚按钮（rb:<snapshotId>）
  if (String(data || '').startsWith('rb:')) {
    const snapId = String(data || '').slice(3).trim();
    const r = getRollbackManager().restoreSnapshot(snapId);
    if (!r || !r.ok) {
      await notifier.answerCallbackQuery(callbackQueryId, (r && r.error) || '回滚失败');
      return;
    }
    await notifier.answerCallbackQuery(callbackQueryId, `已恢复 ${r.id}，正在重启…`);
    await notifier.sendTelegramMessage(`⏪ 已一键恢复回滚点「${r.id}」（${r.restoredCount} 个文件），正在热重启大肥鱼…`, { chatId });
    setTimeout(() => restartPetApp('rollback'), 700);
    return;
  }

  if (typeof gameDailyTracker !== 'undefined' && gameDailyTracker) {
    if (await gameDailyTracker.handleTelegramCallback({ chatId, messageId, callbackQueryId, data, notifier })) {
      emitGameDailyUpdateToWin();
      return;
    }
  }
  if (String(data || '').startsWith('healthmeal:')) {
    const hmParts = String(data || '').split(':');
    const act = hmParts[1] || '';
    const refId = hmParts[2] || '';
    if (act === 'analyze') {
      const entry = pendingMealPhotos.get(refId);
      if (!entry || entry.expiresAt < Date.now()) {
        await notifier.answerCallbackQuery(callbackQueryId, '该照片已过期，请重发一张 ⌛');
        return;
      }
      pendingMealPhotos.delete(refId);
      await notifier.answerCallbackQuery(callbackQueryId, '正在用 DSH 视觉模型估算热量…');
      const mr = await healthFitnessTracker.estimateMealFromPhoto({
        imageBase64: entry.buffer.toString('base64'),
        mime: entry.mime,
        caption: entry.caption,
        aiService,
      });
      if (mr && mr.ok && mr.meal) {
        emitHealthFitnessUpdateToWin();
        await notifier.sendTelegramMessage(formatMealCardText(mr.meal), { chatId, replyMarkup: buildMealCardMarkup(mr.meal.id) });
      } else {
        await notifier.sendTelegramMessage('食物热量识别失败：' + ((mr && mr.error) || '请附上一句菜名重试'), { chatId });
      }
      return;
    }
    if (act === 'revise') {
      pendingMealRevision.set(String(chatId), { mealId: refId, expiresAt: Date.now() + 10 * 60 * 1000 });
      await notifier.answerCallbackQuery(callbackQueryId, '请直接打字回复新热量或口味修正');
      await notifier.sendTelegramMessage('✏️ 请直接回复这条消息：\n• 改数字：直接发 `520` 或 `520大卡`\n• 按口味/份量重算：比如「汤没喝、米饭只吃一半、偏少油」\n大肥鱼会自动结合原菜品重新帮你核算卡路里！', { chatId });
      return;
    }
    if (act === 'del') {
      const dr = healthFitnessTracker.deleteMeal(refId);
      emitHealthFitnessUpdateToWin();
      await notifier.answerCallbackQuery(callbackQueryId, dr && dr.ok ? '已删除该条饮食记录' : '记录不存在');
      return;
    }
  }

  if (await getTelegramBotExt().handleCallback({ chatId, messageId, text, callbackQueryId, data, notifier })) {
    return;
  }
  const parts = String(data || '').split(':');
  if (parts[0] === 'work') {
    if (parts[1] === 'status') {
      await notifier.answerCallbackQuery(callbackQueryId, '正在刷新主工作区状态…');
      await notifier.sendTelegramMessage(buildWorkStatusSummaryText(), { chatId, replyMarkup: buildWorkProgressMarkup() });
      return;
    }
    if (parts[1] === 'screen') {
      await notifier.answerCallbackQuery(callbackQueryId, '📸 正在截屏查看桌面…');
      try {
        const frame = await captureDisplayForAgent({ maxWidth: 1280, maxHeight: 800, quality: 78 });
        await notifier.sendTelegramPhoto(frame.data, `📸 主工作区【${getWorkBindingTitle()}】桌面快照`, { chatId });
      } catch (err) {
        await notifier.sendTelegramMessage('截屏失败：' + ((err && err.message) || 'unknown'), { chatId });
      }
      return;
    }
  }
  if (parts[0] === 'uac') {
    const uAct = parts[1];
    const uId = parts.slice(2).join(':');
    if (uAct === 'mute') {
      if (uacWatcher) uacWatcher.muteCurrent(uId);
      await notifier.answerCallbackQuery(callbackQueryId, '已静音本次 UAC 提醒 🔕');
      if (messageId) {
        await notifier.editTelegramMessageText(chatId, messageId, (text || 'UAC 授权提醒') + '\n\n🔕 已静音本次后续提醒');
      }
      return;
    }
    if (uAct === 'status') {
      const st = uacWatcher ? await uacWatcher.getLiveStatus() : { waiting: false };
      const msg = st.waiting
        ? ('🛡️ UAC 授权仍在等待确认（' + (st.source || '系统审批') + '，已等待约 ' + st.waitedSec + ' 秒）')
        : '✅ 当前没有正在等待的 UAC 授权窗口啦！';
      await notifier.answerCallbackQuery(callbackQueryId, st.waiting ? '仍在等待确认中…' : 'UAC 已关闭 ✅');
      await notifier.sendTelegramMessage(msg, { chatId });
      return;
    }
    if (uAct === 'screen') {
      await notifier.answerCallbackQuery(callbackQueryId, '正在截屏查看桌面…');
      try {
        const frame = await captureDisplayForAgent({ maxWidth: 1280, maxHeight: 800, quality: 78 });
        await notifier.sendTelegramPhoto(
          frame.data,
          '当前电脑桌面（' + formatCurrentTimeTag() + '；注：Windows 安全桌面下的 UAC 弹窗本身可能不出现在截图中）',
          { chatId }
        );
      } catch (err) {
        await notifier.sendTelegramMessage('截屏暂不可用（可能处于 UAC 安全桌面或锁屏状态）：' + ((err && err.message) || 'unknown'), { chatId });
      }
      return;
    }
    await notifier.answerCallbackQuery(callbackQueryId);
    return;
  }
  if (parts[0] === 'uacr') {
    await notifier.answerCallbackQuery(callbackQueryId, '桌宠已完成重启并恢复运行 ✅');
    return;
  }
  if (parts[0] === 'tgvoice') {
    const nextOn = parts[1] === 'on';
    notifier.config.telegram.sendVoice = nextOn;
    notifier.saveConfig();
    await notifier.answerCallbackQuery(callbackQueryId, nextOn ? '已开启 /chat 语音朗读 🔊' : '已关闭 /chat 语音朗读 🔇');
    if (messageId) {
      const baseText = String(text || '').replace(/\n\n(?:🔊|🔇) 已(?:开启|关闭) \/chat 语音朗读.*$/s, '');
      await notifier.editTelegramMessageText(
        chatId,
        messageId,
        baseText + '\n\n' + (nextOn ? '🔊 已开启 /chat 语音朗读（BreezeBlue 外部 API）' : '🔇 已关闭 /chat 语音朗读（仅文字）'),
        buildVoiceToggleMarkup(nextOn)
      );
    }
    return;
  }
  if (parts[0] === 'pw') {
    const pwAction = parts[1];
    const pwId = parts.slice(2).join(':');
    if (pwAction === 'refresh') {
      await notifier.answerCallbackQuery(callbackQueryId, '正在复查商品最新价格与库存…');
      if (pwId && pwId !== 'ALL') {
        const r = await priceWatch.checkOne(pwId, { emitAlerts: false });
        const line = (r && r.item) ? priceWatch.formatItemSummary(r.item) : '该商品已不在盯梢列表中。';
        await notifier.sendTelegramMessage('🛍 最新复查结果：\n' + line, { chatId });
      } else {
        await priceWatch.refreshAll({ emitAlerts: false });
        await notifier.sendTelegramMessage('🛍 全部盯梢商品最新状态：\n' + priceWatch.formatBriefText(), { chatId });
      }
      return;
    }
    if (pwAction === 'muteblocked' && pwId) {
      const r = priceWatch.muteBlockedAlertsForItem(pwId, true);
      await notifier.answerCallbackQuery(callbackQueryId, r.ok ? '已静音该商品的人机验证提示 🔕' : '商品已不在列表');
      if (messageId && r.ok) {
        await notifier.editTelegramMessageText(chatId, messageId, (text || '商品盯梢') + '\n\n🔕 已静音此类验证提醒（真实降价/售罄仍会第一时间推送）');
      }
      return;
    }
    if (pwAction === 'remove' && pwId) {
      const r = priceWatch.removeItem(pwId);
      await notifier.answerCallbackQuery(callbackQueryId, r.ok ? '已停止盯梢该商品 🛑' : '该商品已不在列表');
      if (messageId && r.ok) {
        await notifier.editTelegramMessageText(chatId, messageId, (text || '商品盯梢') + '\n\n🛑 已停止盯梢');
      }
      return;
    }
    await notifier.answerCallbackQuery(callbackQueryId);
    return;
  }
  if (parts[0] === 'bk') {
    const bkAction = parts[1];
    const bkId = parts[2] || '';
    if (bkAction === 'list') {
      await notifier.answerCallbackQuery(callbackQueryId, '正在列出最近备份…');
      await sendBackupListToTelegram(notifier, chatId, backupVault.list(10));
      return;
    }
    if (bkAction === 'get') {
      await notifier.answerCallbackQuery(callbackQueryId, '正在把原件发回你手机…');
      await sendBackupItemToTelegram(notifier, chatId, bkId);
      return;
    }
    if (bkAction === 'del') {
      const oldBk = backupVault.get(bkId);
      const ok = backupVault.remove(bkId);
      if (oldBk && oldBk.megaNodeId && megaBackup.isConfigured()) {
        megaBackup.deleteNode(oldBk.megaNodeId).catch(() => {});
      }
      await notifier.answerCallbackQuery(callbackQueryId, ok ? '已删除该备份 🗑' : '该备份已不存在');
      if (messageId) {
        await notifier.editTelegramMessageText(chatId, messageId, (text || '备份') + (ok ? '\n\n🗑 已从家里电脑删除' : ''));
      }
      return;
    }
    await notifier.answerCallbackQuery(callbackQueryId);
    return;
  }
  if (parts[0] !== 'rem') {
    await notifier.answerCallbackQuery(callbackQueryId);
    return;
  }
  const action = parts[1];
  const remId = parts[2] || '';
  if (action === 'ack') {
    reminderCenter.acknowledge(remId);
    await notifier.answerCallbackQuery(callbackQueryId, '收到确认啦 ✅');
    if (messageId) {
      await notifier.editTelegramMessageText(chatId, messageId, (text || '提醒') + '\n\n✅ 已确认');
    }
    emitChatTurn('好滴，手机上收到你的确认啦～');
    return;
  }
  if (action === 'snooze') {
    const mins = Math.max(1, Number(parts[3]) || 10);
    const next = reminderCenter.snooze(remId, mins);
    const nextHm = next ? formatHm(next.at) : (mins + '分钟后');
    await notifier.answerCallbackQuery(callbackQueryId, `已延后 ${mins} 分钟 ⏰`);
    if (messageId) {
      await notifier.editTelegramMessageText(chatId, messageId, (text || '提醒') + `\n\n⏰ 已贪睡，将于 ${nextHm} 再次提醒`);
    }
    return;
  }
  if (action === 'del') {
    const oldRec = reminderCenter.get(remId);
    const ok = reminderCenter.remove(remId);
    if (oldRec && oldRec.icloudEventUrl && calendar.appleCaldav) {
      calendar.appleCaldav.deleteEvent(oldRec.icloudEventUrl).catch(() => {});
    }
    await notifier.answerCallbackQuery(callbackQueryId, ok ? '已取消该提醒 🗑' : '该提醒已不存在');
    if (messageId) {
      await notifier.editTelegramMessageText(chatId, messageId, (text || '提醒') + (ok ? '\n\n🗑 已取消' : ''));
    }
    return;
  }
  await notifier.answerCallbackQuery(callbackQueryId);
}
const mobileNotifier = createMobileNotifier({
  configFile: NOTIFY_CONFIG_FILE,
  log: (line) => log(line),
  getIdleSeconds: () => {
    try { return powerMonitor ? powerMonitor.getSystemIdleTime() : 0; } catch { return 0; }
  },
  onTelegramCommand: handleTelegramRemoteCommand,
  onTelegramCallback: handleTelegramCallback,
});

const uacWatcher = typeof createUacWatcher === 'function'
  ? createUacWatcher({
      getNotifier: () => mobileNotifier,
      log: (line) => log(line),
    })
  : null;
if (uacWatcher) uacWatcher.start();

function pushMobileNotification(payload) {
  try {
    const ev = String((payload && payload.event) || '');
    if (ev === 'workDone' && !canTelegramReceiveChannel('work')) {
      enqueueHeldMessage({
        channel: 'work',
        kind: 'work_approval',
        at: Date.now(),
        title: getWorkBindingTitle(),
        body: String((payload && payload.body) || ''),
      });
      return;
    }
    if ((ev === 'idlePeek' || ev === 'dailyBrief') && !canTelegramReceiveChannel('chat')) {
      enqueueHeldMessage({
        channel: 'chat',
        kind: 'chat_notice',
        at: Date.now(),
        title: String((payload && payload.title) || ''),
        body: String((payload && payload.body) || ''),
      });
      return;
    }
    mobileNotifier.notify(payload).catch((error) => {
      log('notify dispatch failed: ' + ((error && error.message) || 'unknown'));
    });
  } catch {}
}
const priceWatch = createPriceWatch({
  dataFile: path.join(USER_ACCOUNTS_DIR, 'price-watch.json'),
  BrowserWindow,
  log,
  onUpdate: (snap) => {
    if (win && !win.isDestroyed()) {
      try { win.webContents.send('pet:price-watch-update', snap); } catch {}
    }
  },
  onAlert: (alert) => {
    log('price-watch alert kind=' + alert.kind + ' url=' + alert.url);
    emitChatTurn(alert.chatLine);
    const kbRows = [
      [{ text: '🔗 打开商品页', url: alert.url }],
      [
        { text: '🔄 立即复查', callback_data: 'pw:refresh:' + (alert.item && alert.item.id ? alert.item.id : 'ALL') },
        { text: '🛑 停止盯梢', callback_data: 'pw:remove:' + (alert.item && alert.item.id ? alert.item.id : '') },
      ],
    ];
    if (alert.kind === 'blocked' && alert.item && alert.item.id) {
      kbRows.push([{ text: '🔕 静音此类验证提醒（仍报降价/售罄）', callback_data: 'pw:muteblocked:' + alert.item.id }]);
    }
    pushMobileNotification({
      event: 'priceWatch',
      title: alert.pushTitle,
      body: alert.pushBody,
      priority: alert.severe ? 'urgent' : (alert.quiet ? 'quiet' : 'normal'),
      barkCall: false,
      replyMarkup: { inline_keyboard: kbRows },
    });
  },
});

ipcMain.handle('pet:price-watch-get', () => priceWatch.getSnapshot());
ipcMain.handle('pet:price-watch-save', (_e, patch) => priceWatch.saveConfig(patch || {}));
ipcMain.handle('pet:price-watch-add', async (_e, payload) => await priceWatch.addItem(payload || {}));
ipcMain.handle('pet:price-watch-remove', (_e, id) => priceWatch.removeItem(id));
ipcMain.handle('pet:price-watch-refresh', async (_e, id) => {
  if (id) return await priceWatch.checkOne(id, { emitAlerts: false });
  return await priceWatch.refreshAll({ emitAlerts: false });
});
ipcMain.handle('pet:price-watch-open-url', async (_e, rawUrl) => {
  const u = String(rawUrl || '').trim();
  if (!/^https?:\/\//i.test(u)) return { ok: false };
  await shell.openExternal(u);
  return { ok: true };
});

async function polishMailParcelVoiceLine(rawText) {
  const clean = String(rawText || '').trim();
  if (!clean) return '';
  if (!aiService || typeof aiService.complete !== 'function') return clean;
  try {
    const res = await aiService.complete({
      systemPrompt: '你是桌面宠物「大肥鱼」（活泼、带一点傲娇又贴心照顾主人的小蓝鱼女仆）。请把快递/邮件提醒改写成一段自然俏皮的大肥鱼口语台词，供外部云端语音 API 直接朗读：保留真实快递名、商品名、发出方、状态和位置，避免数字粘连和 Markdown/括号/颜文字，100字以内，只输出最终台词。',
      prompt: clean,
      timeoutMs: 10000,
      maxTokens: 200,
      temperature: 0.65,
    });
    if (res && res.ok && res.text && res.text.trim()) return res.text.trim();
  } catch {}
  return clean;
}

const expenseLedger = createExpenseLedger({
  dataFile: path.join(USER_ACCOUNTS_DIR, 'expense-ledger.json'),
  log,
});
const mailParcel = createMailParcelManager({
  dataFile: path.join(USER_ACCOUNTS_DIR, 'mail-parcel.json'),
  photoDir: path.join(USER_ACCOUNTS_DIR, 'parcel-photos'),
  aiService,
  log,
  onBankEmail: (msg) => {
    try { expenseLedger.ingestEmailMessage(msg); } catch {}
  },
  onUpdate: (snap) => {
    if (win && !win.isDestroyed()) {
      try { win.webContents.send('pet:mail-parcel-update', snap); } catch {}
    }
  },
  onAlert: async (alert) => {
    try {
      log('mail-parcel alert kind=' + (alert.kind || 'info'));
      if (alert.speak && alert.voiceRaw) {
        const spoken = await polishMailParcelVoiceLine(alert.voiceRaw);
        emitChatTurn(spoken);
      }
      if (alert.pushTitle && alert.pushBody) {
        const pId = alert.parcel && alert.parcel.id ? alert.parcel.id : '';
        const rows = [];
        if (pId) {
          const r1 = [
            { text: '🔄 刷物流', callback_data: 'pkg:refresh:' + pId },
            { text: '✅ 标已签收', callback_data: 'pkg:done:' + pId },
          ];
          if (alert.parcel && (alert.parcel.gmailUid || alert.parcel.gmailSnippet)) {
            r1.push({ text: '📄 邮件快照', callback_data: 'pkg:mail:' + pId });
          }
          rows.push(r1);
          if (alert.parcel && alert.parcel.etaDate && !alert.parcel.calendarSynced) {
            rows.push([{ text: '📅 写入 iCloud 日历', callback_data: 'pkg:cal:' + pId }]);
          }
        }
        rows.push([{ text: '📦 全部快递', callback_data: 'pkg:list' }, { text: '✉️ 整理邮箱', callback_data: 'mp:clean' }]);
        if (alert.photoPath && fs.existsSync(alert.photoPath) && typeof mobileNotifier !== 'undefined' && mobileNotifier) {
          try {
            const buf = fs.readFileSync(alert.photoPath);
            await mobileNotifier.sendTelegramPhoto(buf, `${alert.pushTitle}\n${alert.pushBody}`, {
              replyMarkup: { inline_keyboard: rows },
            });
            return;
          } catch {}
        }
        pushMobileNotification({
          event: 'mailParcel',
          title: alert.pushTitle,
          body: alert.pushBody,
          priority: alert.kind === 'parcel_delivered' ? 'urgent' : 'normal',
          barkCall: false,
          replyMarkup: { inline_keyboard: rows },
        });
      }
    } catch (e) {
      log('mail-parcel onAlert err: ' + ((e && e.message) || e));
    }
  },
});

ipcMain.handle('pet:mail-parcel-get', () => mailParcel.getSnapshot());
ipcMain.handle('pet:mail-parcel-save-config', (_e, patch) => mailParcel.saveConfig(patch || {}));
ipcMain.handle('pet:mail-parcel-add-account', (_e, payload) => mailParcel.addOrUpdateGmailAccount(payload || {}));
ipcMain.handle('pet:mail-parcel-remove-account', (_e, query) => mailParcel.removeGmailAccount(query));
ipcMain.handle('pet:mail-parcel-test', async (_e, query) => await mailParcel.testGmailConnection(query || ''));
ipcMain.handle('pet:mail-parcel-scan', async (_e, opts) => await mailParcel.scanGmailInbox(opts || { days: 10, maxMessages: 20, createArchivePlan: true, emitAlerts: true }));
ipcMain.handle('pet:mail-parcel-archive', async (_e, planId) => await mailParcel.executeArchivePlan(planId));
ipcMain.handle('pet:mail-parcel-cancel-plan', (_e, planId) => mailParcel.cancelArchivePlan(planId));
ipcMain.handle('pet:mail-parcel-plan-snapshot', (_e, planId) => mailParcel.getArchivePlanSnapshot(planId));
ipcMain.handle('pet:parcel-email-snapshot', async (_e, id) => await mailParcel.getParcelEmailSnapshot(id));
ipcMain.handle('pet:parcel-add', async (_e, payload) => await mailParcel.addParcel({ ...(payload || {}), source: 'manual', emitVoice: true }));
ipcMain.handle('pet:parcel-refresh', async (_e, id) => id ? await mailParcel.refreshParcel(id, { emitAlerts: false }) : await mailParcel.refreshAllParcels({ emitAlerts: false }));
ipcMain.handle('pet:parcel-done', (_e, payload) => {
  const p = payload && typeof payload === 'object' ? payload : { id: payload, done: true };
  return mailParcel.markParcelDone(p.id, p.done !== false);
});
ipcMain.handle('pet:parcel-remove', (_e, id) => mailParcel.removeParcel(id));
ipcMain.handle('pet:parcel-photo-locate', async (_e, payload) => {
  try {
    const p = payload && typeof payload === 'object' ? payload : {};
    const b64 = String(p.base64 || '').replace(/^data:[^;]+;base64,/, '');
    if (!b64) return { ok: false, error: '未收到图片数据' };
    const buf = Buffer.from(b64, 'base64');
    return await mailParcel.locateDeliveryPhoto({
      buffer: buf,
      mime: p.mime || 'image/jpeg',
      parcelQuery: p.parcelId || '',
      caption: p.caption || '',
      emitVoice: true,
    });
  } catch (e) {
    return { ok: false, error: (e && e.message) || '照片识别失败' };
  }
});
ipcMain.handle('pet:parcel-to-cal', async (_e, id) => {
  const parcel = mailParcel.findParcelByQuery(id);
  if (!parcel) return { ok: false, error: '未找到该快递' };
  if (!parcel.etaDate) return { ok: false, error: '该快递暂无预计送达日期' };
  const hmM = String(parcel.etaWindow || '').match(/(\d{1,2})\s*[:：時]?/);
  const hh = hmM ? Math.min(22, Math.max(7, Number(hmM[1]))) : 9;
  const start = new Date(`${parcel.etaDate}T${String(hh).padStart(2, '0')}:00:00`);
  if (!Number.isFinite(start.getTime())) return { ok: false, error: '日期格式无法解析' };
  const end = new Date(start.getTime() + 2 * 3600 * 1000);
  const res = await calendar.addEvent({
    title: `📦 收快递：${parcel.itemName}`,
    start,
    end,
    notes: `发出方：${parcel.senderName || '未标注'}\n快递：${parcel.carrier}\n单号：${parcel.trackingNo}\n货物摘要：${parcel.cargoSummary || parcel.itemName}`,
  });
  if (res && res.ok) {
    parcel.calendarSynced = true;
    mailParcel.saveConfig({});
  }
  return res || { ok: false, error: '写入日历失败' };
});

let gameCalendarWin = null;
const gameCalendar = createGameCalendarService({
  userDataDir: USER_ACCOUNTS_DIR,
  log: (line) => log('game-cal ' + line),
  polishVoiceText: async (rawText) => {
    const res = await aiService.complete({
      systemPrompt: '你是桌面宠物「大肥鱼」（活泼、有一点傲娇又贴心照顾主人的小蓝鱼女仆）。请把用户给你的二游日程事实清单，改写成一段适合直接通过外部语音 API 朗读的大肥鱼口语播报：1) 保留全部准确天数、游戏名、区服和事件，绝不漏掉也不编造；2) 语气自然俏皮，像在跟主人面对面提醒；3) 纯中文口语标点，不要 Markdown、星号、括号注释或颜文字，不要让数字粘连（例如用「1999的4.2版本」）；4) 简洁顺口，控制在 220 字以内，只输出最终要念出来的台词。',
      prompt: rawText,
      timeoutMs: 12000,
      maxTokens: 320,
      temperature: 0.65,
    });
    return (res && res.ok && res.text) ? res.text : '';
  },
  onUpdate: (snap) => {
    if (win && !win.isDestroyed()) {
      try { win.webContents.send('pet:game-cal-update', snap); } catch {}
    }
    if (gameCalendarWin && !gameCalendarWin.isDestroyed()) {
      try { gameCalendarWin.webContents.send('pet:game-cal-update', snap); } catch {}
    }
  },
  onVoiceAlert: (payload) => {
    if (!payload || !payload.text) return;
    log('game-cal voice-alert speak=' + !!payload.speak + ' auto=' + !!payload.auto);
    if (win && !win.isDestroyed()) {
      try { win.webContents.send('pet:game-cal-alert', payload); } catch {}
    }
    if (payload.auto === true) {
      pushMobileNotification({
        event: 'gameCalendar',
        title: '🎮 二游更新日历提醒',
        body: payload.text,
        priority: 'normal',
        barkCall: false,
        replyMarkup: { inline_keyboard: [[{ text: '🎮 查看近 14 天二游日历', callback_data: 'gc:refresh' }]] },
      });
    }
  },
});

// ── 二游每日日课 & 月卡/战令追踪（严格以二游日历卡片勾选为唯一数据源）──
const gameDailyTracker = createGameDailyTracker({
  stateFile: path.join(USER_ACCOUNTS_DIR, 'game-daily-tracker.json'),
  gameCalendarConfigFile: path.join(USER_ACCOUNTS_DIR, 'game-calendar-config.json'),
  gameCalendarService: gameCalendar,
  log: (line) => log('game-daily ' + line),
});
function getGameDailyPayload() {
  return { ok: true, daily: gameDailyTracker.getDailyStatus(), pass: gameDailyTracker.getPassSummary() };
}
function emitGameDailyUpdateToWin() {
  if (win && !win.isDestroyed()) {
    try { win.webContents.send('pet:game-daily-update', getGameDailyPayload()); } catch {}
  }
}
ipcMain.handle('pet:game-daily-get', () => getGameDailyPayload());
ipcMain.handle('pet:game-daily-toggle', (_e, gameId) => {
  const r = gameDailyTracker.toggleDone(gameId);
  emitGameDailyUpdateToWin();
  return { ...r, ...getGameDailyPayload() };
});
ipcMain.handle('pet:game-daily-all-done', () => {
  const r = gameDailyTracker.markDone('all', { done: true, by: 'manual' });
  emitGameDailyUpdateToWin();
  return { ...r, ...getGameDailyPayload() };
});
ipcMain.handle('pet:game-daily-mp', (_e, payload = {}) => {
  const r = gameDailyTracker.setMonthlyPass(payload.gameId, Number(payload.days) || 30, {
    extend: Boolean(payload.extend),
    billingCurrency: payload.billingCurrency || '',
  });
  emitGameDailyUpdateToWin();
  return { ...r, ...getGameDailyPayload() };
});
ipcMain.handle('pet:game-daily-bp', (_e, payload = {}) => {
  const r = gameDailyTracker.setBattlePass(payload.gameId, {
    endsOn: payload.endsOn || '',
    daysLeft: payload.days != null ? Number(payload.days) : null,
    purchased: payload.purchased !== false,
    billingCurrency: payload.billingCurrency || '',
  });
  emitGameDailyUpdateToWin();
  return { ...r, ...getGameDailyPayload() };
});

// 三谋 / 率土独立区服管家（一服一档隔离，互不串台）
const slgTracker = createSlgTrackerService({
  userDataDir: app.getPath('userData'),
  log: (line) => log('slg-tracker ' + line),
  onChanged: (snap) => {
    if (win && !win.isDestroyed()) {
      try { win.webContents.send('pet:slg-update', snap); } catch {}
    }
  },
  onReminderFired: (rem) => {
    const line = `⚔️ ${rem.serverLabel} 排期提醒：${rem.label} — 到点准备上线集合啦！`;
    try { emitChatTurn(line); } catch {}
  },
});
ipcMain.handle('pet:slg-get', () => slgTracker.getSnapshot());
ipcMain.handle('pet:slg-bind', (_e, payload) => slgTracker.bindServer(payload || {}));
ipcMain.handle('pet:slg-unbind', (_e, serverId) => slgTracker.unbindServer(serverId));
ipcMain.handle('pet:slg-switch', (_e, serverId) => slgTracker.switchServer(serverId));
ipcMain.handle('pet:slg-update', (_e, payload = {}) => slgTracker.updateServer(payload.serverId, payload));
ipcMain.handle('pet:slg-refresh-news', async () => slgTracker.refreshNews({ force: true }));
ipcMain.handle('pet:slg-add-remind', (_e, payload) => slgTracker.addReminder(payload || {}));
ipcMain.handle('pet:slg-del-remind', (_e, remId) => slgTracker.deleteReminder(remId));
setTimeout(() => {
  try {
    const res = gameDailyTracker.evaluateTrigger('pc_boot');
    if (res && res.shouldNotify) {
      if (res.voiceLine) { try { emitChatTurn(res.voiceLine); } catch {} }
      pushMobileNotification({
        event: 'gameCalendar',
        title: '🎮 二游每日日课 & 月卡提醒',
        body: res.cardText,
        priority: 'normal',
        barkCall: false,
        replyMarkup: res.replyMarkup,
      });
    }
  } catch {}
}, 35_000).unref?.();
setInterval(() => {
  try {
    const act = activityMonitor && typeof activityMonitor.agentActivity === 'function' ? activityMonitor.agentActivity() : null;
    const procName = act && (act.processName || act.app || act.label || '');
    if (procName) {
      const autoDone = gameDailyTracker.recordProcessTick([procName], 30);
      if (autoDone && autoDone.length) emitGameDailyUpdateToWin();
    }
  } catch {}
}, 30_000).unref?.();

// ── 本机饮食拍照算热量 & 口味修正 + 体重/运动记录（走 DSH / aiService 额度）──
const healthFitnessTracker = createHealthFitnessTracker({
  storageFile: path.join(USER_ACCOUNTS_DIR, 'health-fitness.json'),
  log: (line) => log('health-fitness ' + line),
});
const pendingMealPhotos = new Map();
const pendingMealRevision = new Map();
function registerPendingMealPhoto({ chatId, buffer, mime, caption }) {
  const tok = crypto.randomBytes(6).toString('hex');
  pendingMealPhotos.set(tok, { chatId: String(chatId), buffer, mime, caption, expiresAt: Date.now() + 15 * 60 * 1000 });
  if (pendingMealPhotos.size > 20) {
    const oldest = pendingMealPhotos.keys().next().value;
    pendingMealPhotos.delete(oldest);
  }
  return tok;
}
function formatMealCardText(meal, prefix = '🍱 已识别并记录这顿饮食') {
  const itemsStr = Array.isArray(meal.items) && meal.items.length
    ? '\n• 拆解：' + meal.items.slice(0, 6).map((it) => `${it.name}${it.portion ? `(${it.portion})` : ''}≈${it.kcal}kcal`).join('、')
    : '';
  const revStr = Array.isArray(meal.revisions) && meal.revisions.length
    ? `\n• ✏️ 修正记录：${meal.initialKcal} → ${meal.caloriesKcal} kcal（${meal.revisions[meal.revisions.length - 1].reason || '已修正'}）`
    : '';
  return [
    `${prefix}：${meal.dishName}`,
    `• 🔥 预估热量：${meal.caloriesKcal} kcal（蛋白 ${meal.proteinG}g · 碳水 ${meal.carbsG}g · 脂肪 ${meal.fatG}g）`,
    meal.tasteNotes ? `• 👅 口味/油脂判断：${meal.tasteNotes}` : '',
    meal.reasoning ? `• 🧠 AI 依据：${meal.reasoning}` : '',
  ].filter(Boolean).join('\n') + itemsStr + revStr;
}
function buildMealCardMarkup(mealId) {
  return {
    inline_keyboard: [[
      { text: '✏️ 打字修正热量 / 口味重算', callback_data: 'healthmeal:revise:' + mealId },
      { text: '🗑 删除', callback_data: 'healthmeal:del:' + mealId },
    ]],
  };
}
function emitHealthFitnessUpdateToWin() {
  if (win && !win.isDestroyed()) {
    try { win.webContents.send('pet:health-fitness-update', healthFitnessTracker.getDashboardSnapshot()); } catch {}
  }
}
ipcMain.handle('pet:health-fitness-get', () => healthFitnessTracker.getDashboardSnapshot());
ipcMain.handle('pet:health-fitness-meal-text', async (_e, payload = {}) => {
  const r = await healthFitnessTracker.estimateMealFromText({ text: payload.text || '', aiService });
  if (r && r.ok) emitHealthFitnessUpdateToWin();
  return { ...r, snapshot: healthFitnessTracker.getDashboardSnapshot() };
});
ipcMain.handle('pet:health-fitness-weight', (_e, payload = {}) => {
  const r = healthFitnessTracker.logWeight({ kg: Number(payload.kg), note: payload.note || '', source: 'desktop' });
  if (r && r.ok) emitHealthFitnessUpdateToWin();
  return { ...r, snapshot: healthFitnessTracker.getDashboardSnapshot() };
});
ipcMain.handle('pet:health-fitness-revise', async (_e, payload = {}) => {
  const r = await healthFitnessTracker.reviseMeal({ mealId: payload.mealId, userNote: payload.userNote || '', manualKcal: Number(payload.manualKcal) || 0, aiService });
  if (r && r.ok) emitHealthFitnessUpdateToWin();
  return { ...r, snapshot: healthFitnessTracker.getDashboardSnapshot() };
});
ipcMain.handle('pet:health-fitness-del', (_e, mealId) => {
  const r = healthFitnessTracker.deleteMeal(mealId);
  emitHealthFitnessUpdateToWin();
  return { ...r, snapshot: healthFitnessTracker.getDashboardSnapshot() };
});

function calcGameCalendarBounds(w = 470, h = 690) {
  let targetDisplay = screen.getPrimaryDisplay();
  let petBounds = null;
  if (win && !win.isDestroyed()) {
    try {
      petBounds = win.getBounds();
      targetDisplay = screen.getDisplayMatching(petBounds);
    } catch {}
  }
  const area = targetDisplay.workArea;
  const clampedW = Math.min(w, Math.max(400, area.width - 24));
  const clampedH = Math.min(h, Math.max(520, area.height - 24));
  let x = Math.round(area.x + (area.width - clampedW) / 2);
  let y = Math.round(area.y + (area.height - clampedH) / 2);
  if (petBounds) {
    const petCenterX = petBounds.x + petBounds.width / 2;
    const screenCenterX = area.x + area.width / 2;
    if (petCenterX >= screenCenterX) {
      x = Math.round(Math.max(area.x + 16, petBounds.x - clampedW - 14));
    } else {
      x = Math.round(Math.min(area.x + area.width - clampedW - 16, petBounds.x + petBounds.width + 14));
    }
    if (x < area.x + 12 || x + clampedW > area.x + area.width - 12) {
      x = Math.round(area.x + (area.width - clampedW) / 2);
    }
    y = Math.round(Math.max(area.y + 16, Math.min(area.y + area.height - clampedH - 16, petBounds.y + (petBounds.height - clampedH) / 2)));
  }
  return { x, y, width: clampedW, height: clampedH, displayId: targetDisplay.id };
}

function openGameCalendarWindow() {
  const target = calcGameCalendarBounds(470, 690);
  if (gameCalendarWin && !gameCalendarWin.isDestroyed()) {
    if (gameCalendarWin.isMinimized()) gameCalendarWin.restore();
    try {
      const curDisp = screen.getDisplayMatching(gameCalendarWin.getBounds());
      if (curDisp && curDisp.id !== target.displayId) {
        gameCalendarWin.setPosition(target.x, target.y);
      }
    } catch {}
    gameCalendarWin.show();
    applyWindowLayer(petPrefs.windowLayer);
    try { gameCalendarWin.moveTop(); } catch {}
    gameCalendarWin.focus();
    return { ok: true, reused: true };
  }
  gameCalendarWin = new BrowserWindow({
    x: target.x, y: target.y, width: target.width, height: target.height,
    minWidth: 400, minHeight: 520,
    parent: (win && !win.isDestroyed() && win.isVisible()) ? win : undefined,
    frame: false,
    transparent: true,
    resizable: true,
    hasShadow: false,
    alwaysOnTop: false,
    skipTaskbar: false,
    title: '二游更新日历 · 大肥鱼',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  gameCalendarWin.on('closed', () => { gameCalendarWin = null; });
  gameCalendarWin.once('ready-to-show', () => {
    if (!gameCalendarWin || gameCalendarWin.isDestroyed()) return;
    applyWindowLayer(petPrefs.windowLayer);
    try { gameCalendarWin.moveTop(); } catch {}
  });
  gameCalendarWin.loadURL(`http://127.0.0.1:${PORT}/app/game-calendar-window.html`);
  applyWindowLayer(petPrefs.windowLayer);
  return { ok: true, reused: false };
}

function closeGameCalendarWindow() {
  if (gameCalendarWin && !gameCalendarWin.isDestroyed()) {
    try { gameCalendarWin.close(); } catch {}
  }
  gameCalendarWin = null;
}

ipcMain.handle('pet:game-cal-open', () => openGameCalendarWindow());
ipcMain.on('pet:game-cal-close', () => closeGameCalendarWindow());
ipcMain.handle('pet:game-cal-get', () => gameCalendar.getSnapshot());
ipcMain.handle('pet:game-cal-refresh', async () => await gameCalendar.refresh(true));
ipcMain.handle('pet:game-cal-config', async (_e, patch) => await gameCalendar.updateConfig(patch || {}));
ipcMain.handle('pet:game-cal-speak', async () => await gameCalendar.speakSummaryNow());
ipcMain.handle('pet:game-cal-remind-add', (_e, payload) => {
  try {
    const p = payload && typeof payload === 'object' ? payload : {};
    const dateStr = String(p.date || '').trim();
    const m = dateStr.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) return { ok: false, reason: '无效日期' };
    let target = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 9, 0, 0, 0);
    const now = Date.now();
    if (target.getTime() <= now) target = new Date(now + 5 * 60 * 1000);
    const label = `${String(p.gameName || '二游')} · ${String(p.title || '更新提醒')}`;
    reminderCenter.add({
      at: target.getTime(),
      label,
      repeat: 'none',
      urgent: false,
      source: 'game-calendar',
    });
    const hh = String(target.getHours()).padStart(2, '0');
    const mm = String(target.getMinutes()).padStart(2, '0');
    return { ok: true, timeText: `${hh}:${mm}` };
  } catch (err) {
    return { ok: false, reason: (err && err.message) || '添加提醒失败' };
  }
});

ipcMain.handle('pet:notify-get', () => mobileNotifier.publicState());
ipcMain.handle('pet:notify-save', (_event, patch) => mobileNotifier.updateConfig(patch || {}));
ipcMain.handle('pet:notify-test', () => mobileNotifier.sendTest());

// ── DeepSeek API 直连加密隔离区（仅存本机 %APPDATA%\user-accounts\deepseek-api.json，绝不进仓库）──
const DEEPSEEK_VAULT_FILE = path.join(USER_ACCOUNTS_DIR, 'deepseek-api.json');
const DEFAULT_DS_ENDPOINT = 'https://api.deepseek.com/v1/chat/completions';
const DEFAULT_DS_MODEL = 'deepseek-chat';

function emptyDeepSeekVault() {
  return {
    apiKeyEnc: '',
    apiKey: '',
    endpoint: DEFAULT_DS_ENDPOINT,
    model: DEFAULT_DS_MODEL,
  };
}

function loadDeepSeekVault() {
  try {
    if (fs.existsSync(DEEPSEEK_VAULT_FILE)) {
      const j = JSON.parse(fs.readFileSync(DEEPSEEK_VAULT_FILE, 'utf8'));
      if (j && typeof j === 'object') {
        return {
          apiKeyEnc: String(j.apiKeyEnc || ''),
          apiKey: String(j.apiKey || ''),
          endpoint: String(j.endpoint || DEFAULT_DS_ENDPOINT).trim() || DEFAULT_DS_ENDPOINT,
          model: String(j.model || DEFAULT_DS_MODEL).trim() || DEFAULT_DS_MODEL,
        };
      }
    }
  } catch (e) {
    log('deepseek vault load err: ' + ((e && e.message) || e));
  }
  return emptyDeepSeekVault();
}

function saveDeepSeekVault(next) {
  try {
    fs.mkdirSync(USER_ACCOUNTS_DIR, { recursive: true });
    fs.writeFileSync(DEEPSEEK_VAULT_FILE, JSON.stringify(next, null, 2) + '\n', 'utf8');
  } catch (e) {
    log('deepseek vault save err: ' + ((e && e.message) || e));
  }
}

let deepSeekVaultState = loadDeepSeekVault();

function decryptDeepSeekKey(st = deepSeekVaultState) {
  if (!st) return '';
  if (st.apiKeyEnc) {
    try {
      if (safeStorage && safeStorage.isEncryptionAvailable && safeStorage.isEncryptionAvailable()) {
        return safeStorage.decryptString(Buffer.from(st.apiKeyEnc, 'base64')).trim();
      }
    } catch {}
  }
  return String(st.apiKey || '').trim();
}

function publicDeepSeekState() {
  const hasKey = Boolean(deepSeekVaultState.apiKeyEnc || deepSeekVaultState.apiKey);
  const info = typeof agentTransport.glmInfo === 'function' ? agentTransport.glmInfo() : {};
  return {
    configured: Boolean(info.configured || hasKey),
    hasKey,
    encrypted: Boolean(deepSeekVaultState.apiKeyEnc),
    endpoint: deepSeekVaultState.endpoint || DEFAULT_DS_ENDPOINT,
    model: deepSeekVaultState.model || DEFAULT_DS_MODEL,
    historyCount: Number(info.historyCount) || 0,
  };
}

function applyDeepSeekConfig() {
  const apiKey = decryptDeepSeekKey(deepSeekVaultState);
  if (typeof agentTransport.configure === 'function') {
    agentTransport.configure({
      apiKey,
      endpoint: deepSeekVaultState.endpoint || DEFAULT_DS_ENDPOINT,
      model: deepSeekVaultState.model || DEFAULT_DS_MODEL,
    });
  }
  log('deepseek direct config applied configured=' + Boolean(apiKey) + ' model=' + (deepSeekVaultState.model || DEFAULT_DS_MODEL));
}

ipcMain.handle('pet:deepseek-get', () => publicDeepSeekState());
ipcMain.handle('pet:deepseek-save', (_event, payload) => {
  const p = payload && typeof payload === 'object' ? payload : {};
  const next = { ...deepSeekVaultState };
  if (typeof p.endpoint === 'string') next.endpoint = p.endpoint.trim() || DEFAULT_DS_ENDPOINT;
  if (typeof p.model === 'string') next.model = p.model.trim() || DEFAULT_DS_MODEL;
  if (p.apiKey === '__CLEAR__') {
    next.apiKeyEnc = '';
    next.apiKey = '';
  } else if (typeof p.apiKey === 'string' && p.apiKey.trim() && !p.apiKey.includes('••••')) {
    const sec = encryptVaultSecret(p.apiKey.trim());
    next.apiKeyEnc = sec.enc;
    next.apiKey = sec.plain;
  }
  deepSeekVaultState = next;
  saveDeepSeekVault(deepSeekVaultState);
  applyDeepSeekConfig();
  restartAgentStream('chat', 'idle');
  return publicDeepSeekState();
});
ipcMain.handle('pet:deepseek-test', async (_event, payload) => {
  const p = payload && typeof payload === 'object' ? payload : {};
  const rawKey = typeof p.apiKey === 'string' ? p.apiKey.trim() : '';
  const apiKey = (rawKey && !rawKey.includes('••••')) ? rawKey : decryptDeepSeekKey(deepSeekVaultState);
  const endpoint = (typeof p.endpoint === 'string' && p.endpoint.trim()) ? p.endpoint.trim() : (deepSeekVaultState.endpoint || DEFAULT_DS_ENDPOINT);
  const model = (typeof p.model === 'string' && p.model.trim()) ? p.model.trim() : (deepSeekVaultState.model || DEFAULT_DS_MODEL);
  if (!apiKey) {
    return { ok: false, errorCode: 'ERR_FIELD_EMPTY', error: '请先输入 DeepSeek API Key（sk-...）', state: publicDeepSeekState() };
  }
  const res = await agentTransport.testConnection({ apiKey, endpoint, model });
  if (!res || !res.ok) {
    return {
      ok: false,
      errorCode: (res && res.errorCode) || 'ERR_UNKNOWN',
      error: (res && res.error) || '连接测试失败',
      detail: (res && res.detail) || '',
      state: publicDeepSeekState(),
    };
  }
  const sec = encryptVaultSecret(apiKey);
  deepSeekVaultState = {
    apiKeyEnc: sec.enc,
    apiKey: sec.plain,
    endpoint,
    model,
  };
  saveDeepSeekVault(deepSeekVaultState);
  applyDeepSeekConfig();
  restartAgentStream('chat', 'idle');
  return {
    ok: true,
    latencyMs: res.latencyMs,
    model: res.model || model,
    state: publicDeepSeekState(),
  };
});
ipcMain.handle('pet:deepseek-clear-history', () => {
  const r = agentTransport.clearHistory();
  restartAgentStream('chat', 'idle');
  return { ok: true, ...r, state: publicDeepSeekState() };
});

const CURRENT_PET_VERSION = (() => {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8'));
    const v = String((pkg && pkg.version) || '').trim();
    return v ? ('fu-v' + v.replace(/^fu-v?/i, '')) : 'fu-v1.2';
  } catch {
    return 'fu-v1.2';
  }
})();

const whatsNew = createWhatsNewController({
  appDir: __dirname,
  rootDir: ROOT,
  editionTitle: '大肥鱼桌宠（给fu的专属版）',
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

app.whenReady().then(async () => {
  log('ready');
  setTimeout(() => {
    try {
      const mgr = getAutoStartManager();
      if (mgr) mgr.migrateOnBoot();
    } catch (e) {
      log('autostart-task boot migrate err: ' + ((e && e.message) || e));
    }
  }, 4500);
  installSystemProxyFetch();
  applyDeepSeekConfig();
  applyAppleCaldavConfig();
  applyMegaBackupConfig();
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
  log('window created');
  await primeAgent();
  updater.scheduleAutomaticCheck();
  if (typeof agentTransport.startBackground === 'function') agentTransport.startBackground();

  startIdleScreenWatch();
  setTimeout(startupGreeting, 2500);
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
  reminderCenter.start();
  priceWatch.start();
  mailParcel.start();
  gameCalendar.start();
  mobileNotifier.syncPolling();
  if (getTelegramChatTarget() === 'work') armWorkStrictLock();
  else armChatStrictLock();
  mobileNotifier.setCommands().catch(() => {});
  setTimeout(() => {
    try { whatsNew.maybeShowOnStartup(); } catch (e) { log('whats-new startup err: ' + ((e && e.message) || e)); }
  }, 1800);
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
}).catch((err) => {
  log('whenReady fatal: ' + ((err && err.stack) || err));
});

app.on('before-quit', () => { if (uacWatcher) { try { uacWatcher.stop(); } catch {} } stopWorkProgressMonitor(); reminderCenter.stop(); priceWatch.stop(); megaBackup.dispose(); mobileNotifier.dispose(); destroyTray(); updater.dispose(); stopDshAutoSetup(); shutdownAgent(); });
app.on('will-quit', () => { stopWorkProgressMonitor(); reminderCenter.stop(); priceWatch.stop(); if (typeof mailParcel !== 'undefined' && mailParcel) mailParcel.stop(); megaBackup.dispose(); mobileNotifier.dispose(); destroyTray(); globalShortcut.unregisterAll(); updater.dispose(); stopDshAutoSetup(); shutdownAgent(); });
app.on('window-all-closed', () => { mobileNotifier.dispose(); destroyTray(); updater.dispose(); stopDshAutoSetup(); shutdownAgent(); app.quit(); });
