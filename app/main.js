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
const os = require('os');
const { execFile } = require('child_process');
const localServer = require('./server');
const { AgentTransport, readBridgeDiscovery } = require('./agent_transport');
const { createAgentState, reduceAgentState } = require('./agent_state');
const { createActivityMonitor } = require('./activity_monitor');
const { createVoiceTts } = require('./voice_tts');
const { createVoiceTheater } = require('./voice_theater');
const { createMobileNotifier } = require('./mobile_notify');
const { createTelegramBotExt } = require('./telegram_bot_ext');
const { createAgyBridge, extractDirectives } = require('./agy_bridge');
const { createQaGateService } = require('./qa_gate');
const { createWatchIntercomServer } = require('./watch_intercom');
const { createDeepSeekBalance } = require('./deepseek_balance');
const { detectAgentHandoff, getTargetLabel, buildSwitchBackMarkup } = require('./agent_handoff');
const { createPriceWatch, parsePriceWatchChatIntent } = require('./price_watch');
const { createGameCalendarService } = require('./game_calendar');
const { createGameDailyTracker } = require('./game_daily_tracker');
const { shouldWebSearch, quickWebSearch, formatWebSearchContext } = require('./web_search');
const routePlanner = require('./route_planner');
const { createReminderCenter, parseReminderText, formatHm, formatReminderWhen, reminderQueryReply, matchReminderAckReply, buildRecentReminderContext } = require('./reminder_center');
const { createBackupVault } = require('./backup_vault');
const { createRollbackManager } = require('./rollback_manager');
const { createMegaBackupClient } = require('./mega_backup');
const { createMarketWatchService } = require('./market_watch');
const { createPortfolioTracker, parsePortfolioChatIntent } = require('./portfolio_tracker');
const { createProfitGuardService, parseGuardChatIntent, formatMetric: formatGuardMetric } = require('./profit_guard');
const { createKabuGateway } = require('./kabu_gateway');
const { createKabuAdvisor } = require('./kabu_advisor');
const { createMarketRitualService } = require('./market_ritual');
const docScanner = require('./doc_scanner');
const { createMailParcelManager, parseMailParcelChatIntent } = require('./mail_parcel_manager');
const { createExpenseLedger, parseExpenseLedgerChatIntent } = require('./expense_ledger');
const careGuide = (() => { try { return require('./care_guide'); } catch { return null; } })();
const { createPersonaCardLoader } = require('./persona_card');
const { createUnifiedContextDb } = require('./unified_context_db');
const { createUpdater } = require('./updater');
const { ensureDshSetup, publicDshStatus } = require('./dsh_setup');
const weather = require('./weather');
const aiService = require('./ai_service');
const { createAssociativeBrain } = require('./associative_brain');
const vision = require('./vision');
try {
  aiService.configure({
    userDataDir: app.getPath('userData'),
    lowBalanceFloor: 1.5,
  });
  global.fishPetAi = aiService;
} catch {}
const calendar = require('./calendar');
const { createChatArchiveManager } = require('./chat_archive');
const { createDshTrayController } = require('./dsh_tray');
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
let _petBootReady = false;
process.on('uncaughtException', (e) => {
  log('UNCAUGHT ' + (e && e.stack || e));
  // 启动阶段未完成前若发生致命同步异常，立刻退出释放单实例锁，避免残留在后台把后续重启全部挡死
  if (!_petBootReady) {
    try { app.exit(1); } catch { process.exit(1); }
  }
});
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
      telegramChatTarget: (j.telegramChatTarget === 'work' || j.telegramChatTarget === 'agy') ? j.telegramChatTarget : 'chat',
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
const voiceTheater = createVoiceTheater({
  stateFile: path.join(USER_ACCOUNTS_DIR, 'voice-theater-state.json'),
  customScriptsFile: path.join(USER_ACCOUNTS_DIR, 'voice-theater-scripts.json'),
  log: (line) => log(line),
});
let nextTheaterForceRequest = null; // { eventId: string, at: number }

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
    if (!win || win.isDestroyed()) return;
    try {
      win.webContents.send('pet:update-event', event);
    } catch (error) {
      log('update event send failed ' + ((error && error.message) || 'unknown'));
    }
  },
  relaunch: () => { app.relaunch(); app.quit(); },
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
    // 成功/出错的最终结果由 captureWorkTurnFrame 统一捕获（允许时立刻推、被 /chat 拦截时入暂存队列待解除补推），这里仅处理审批确认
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


// 2026-12-07：全局会话完成去重（两个 hub 都会广播，按 sessionId 3 秒窗口只推一次）
const globalSessionDoneSeen = new Map();
function handleGlobalSessionDone(tagged) {
  // 2026-12-07：用户要求暂时关闭全局会话推送——只保留本工作区（绑定 work 会话）的工作完成通知。
  // 恢复方法：删掉下面这一行 return。
  return;
  const sessionId = String(tagged.sessionId || '');
  if (!sessionId) return;
  const now = Date.now();
  const last = globalSessionDoneSeen.get(sessionId) || 0;
  if (now - last < 3000) return;
  globalSessionDoneSeen.set(sessionId, now);
  const title = String(tagged.title || '').trim() || '未命名会话';
  const ok = tagged.ok !== false;
  pushMobileNotification({
    event: 'workDone',
    title: '【大肥鱼 · 会话完成】',
    body: '【' + title + '】的' + (ok ? '工作结束了' : '工作出错了'),
    priority: 'normal',
  });
  log('global session done: ' + title + ' (' + (ok ? 'ok' : 'fail') + ')');
}

let recentChatContext = [];
let pendingUserChatTurn = null;
let lastKnownIcloudEvents = [];
const executedCalActions = new Set();

function rememberIcloudEvents(events) {
  const list = (Array.isArray(events) ? events : []).filter((e) => e && e.source === 'icloud' && e.eventUrl);
  if (list.length) {
    lastKnownIcloudEvents = list.slice(0, 20);
  }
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
  const tagRe = /\[\[(CAL_UPDATE|CAL_DELETE|CAL_CREATE|ROUTE_PLAN|LEDGER_ADD|REMIND_ADD|MAIL_ARCHIVE_EXEC|RULE_ADD|RULE_DEL|GAME_CAL_SET|ASK_AGY)\b([^\]]*)\]\]/gi;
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
            const r = expenseLedger.addEntry({ bank, dir, amount, merchant, date: attrs.date || undefined, source: 'dsh-tag' });
            if (r && r.ok) {
              notices.push(`✅ 已写入 ${bank.toUpperCase()} 账本：${dir > 0 ? '+' : '-'}¥${amount.toLocaleString()}｜${merchant}`);
            } else {
              notices.push(`⚠️ 记账失败：${(r && r.error) || '参数异常'}`);
            }
          }
        }
        continue;
      }
      if (action === 'REMIND_ADD') {
        const label = String(attrs.label || attrs.title || '').trim();
        const parsedAt = parseAgyDirectiveDateTime(attrs.time || attrs.at || attrs.start);
        if (label && parsedAt) {
          const item = reminderCenter.add({
            at: parsedAt.date.getTime(),
            label,
            repeat: attrs.repeat === 'daily' ? 'daily' : parsedAt.repeat,
            urgent: /^(?:true|1|yes)$/i.test(String(attrs.urgent || '')),
            source: 'dsh-tag',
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
              ? `✅ 已执行邮箱安全归档（移动 ${r.moved || 0} 封，0 删信）`
              : `⚠️ 执行归档失败：${(r && r.error) || '归档预览已过期，可重新扫一次邮箱'}`);
          }
        }
        continue;
      }
      if (action === 'RULE_ADD') {
        const ruleText = String(attrs.rule || attrs.text || attrs.content || '').trim();
        if (ruleText && typeof fishPersonaCard !== 'undefined' && fishPersonaCard) {
          const r = fishPersonaCard.addRule(ruleText, { actor: 'chat-auto' });
          if (r && r.ok) {
            notifyPersonaWindowUpdated();
            notices.push(r.duplicate
              ? `📌 这条约定已在人格卡里啦：「${r.rule}」`
              : `🎭 已永久写入人格卡约定：「${r.rule}」`);
          }
        }
        continue;
      }
      if (action === 'RULE_DEL') {
        const kw = String(attrs.keyword || attrs.rule || attrs.text || '').trim();
        if (kw && typeof fishPersonaCard !== 'undefined' && fishPersonaCard) {
          const r = fishPersonaCard.removeRule({ keyword: kw }, { actor: 'chat-auto' });
          if (r && r.ok) {
            notifyPersonaWindowUpdated();
            notices.push(`🗑️ 已从人格卡移除约定：「${r.removed}」`);
          }
        }
        continue;
      }
      if (action === 'GAME_CAL_SET') {
        const gameRaw = String(attrs.game || attrs.id || attrs.name || '').trim();
        const enabledRaw = String(attrs.enabled || attrs.on || attrs.state || '').trim().toLowerCase();
        const regionRaw = String(attrs.region || attrs.server || '').trim();
        const enabledVal = /^(?:true|1|yes|on|open|enable|开启|打开|订阅)$/i.test(enabledRaw)
          ? true
          : (/^(?:false|0|no|off|close|disable|stop|停|关闭|停用|停推|取消)$/i.test(enabledRaw) ? false : undefined);
        if (gameRaw && typeof gameCalendar !== 'undefined' && gameCalendar && typeof gameCalendar.setGameSubscription === 'function') {
          const r = await gameCalendar.setGameSubscription({ game: gameRaw, enabled: enabledVal, region: regionRaw || undefined });
          if (r && r.ok) {
            const actLbl = r.enabled ? '已开启订阅' : '已停用推送';
            const regLbl = Array.isArray(r.regions) && r.regions.length ? `（区服：${r.regions.join('/')}）` : '';
            notices.push(`🎮 二游日历已落盘更新：${r.gameName}${regLbl} — ${actLbl}`);
            // 规则 #15：首次未过审时走一遍哈基米审核，过审后以后同类操作直走本地/DSH
            getQaGate().runGate({
              taskKey: 'game_cal:toggle',
              title: '二游日历聊天直改配置',
              localSummary: `大肥鱼通过 [[GAME_CAL_SET]] 将「${r.gameName}」设为 enabled=${r.enabled} regions=${(r.regions || []).join(',')}`,
              evidence: JSON.stringify(r),
            }).catch(() => {});
          } else {
            notices.push(`⚠️ 更新二游日历失败：${(r && r.error) || '未匹配到该游戏'}`);
          }
        }
        continue;
      }
      if (action === 'ASK_AGY') {
        const taskText = String(attrs.task || attrs.prompt || attrs.question || attrs.query || '').trim();
        const taskKey = String(attrs.key || '').trim();
        if (taskText) {
          recordPartnerJournal('fish', 'ask_agy', `${getPetName()}向哈基米发起真实援助申请：「${taskText.slice(0, 72)}」`);
          notices.push(`📨 已真实派单给后台哈基米处理：「${taskText.slice(0, 48)}${taskText.length > 48 ? '…' : ''}」（完成后会自动播报并推送）`);
          const bridge = getAgyBridge();
          const wrappedPrompt = `[${getPetName()}发起的真实反向援助申请]\n`
            + `主人刚刚与${getPetName()}对话时产生了需要你调查/核验/处理的事项，请给出准确可验证的结果：\n${taskText}\n`
            + (taskKey ? `（关联门禁键：${taskKey}；遵循规则#15：先本地→哈基米审核→明显错误交DSH修1次→再复查→通过后以后直走本地或DSH）` : '');
          bridge.ask(wrappedPrompt, { includeContext: true }).then(async (res) => {
            if (!res || !res.ok) {
              const errMsg = `⚠️ 哈基米援助申请未完成：${(res && res.error) || '未知原因'}`;
              emitChatTurn(errMsg);
              if (mobileNotifier && mobileNotifier.telegramReady()) {
                mobileNotifier.sendTelegramMessage(errMsg).catch(() => {});
              }
              return;
            }
            const parsed = extractDirectives(res.text || '');
            const cleanReply = (parsed.cleanText || res.text || '').trim();
            if (cleanReply) {
              const card = `🧠 哈基米已完成${getPetName()}提交的援助申请：\n\n${cleanReply}`;
              if (mobileNotifier && mobileNotifier.telegramReady()) {
                mobileNotifier.sendTelegramMessage(card.slice(0, 3900)).catch(() => {});
              }
              const plainHead = stripPathsAndLinksForVoice(cleanReply).slice(0, 100);
              const fact = `请用俏皮自然的口语告诉主人：哈基米刚才把你托我查的那件事搞定啦，核心结果是：${plainHead}（严禁提文件路径或网址）`;
              const spoken = await polishAgyVoiceLine(fact).catch(() => '');
              emitChatTurn(spoken || `主人，哈基米把刚才那件事查完啦：${plainHead}`);
            }
          }).catch((e) => {
            log('ASK_AGY dispatch err: ' + ((e && e.message) || e));
          });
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
      pushRecentChatTurn('assistant', reply);
      associativeBrain.refreshSuggestions({
        recentTurns: recentChatContext,
        recentActions: recentLocalActions,
        userText: snap.rawText || '',
        assistantText: reply,
      }).catch(() => {});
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
        if (/\[\[(?:CAL_(?:UPDATE|DELETE|CREATE)|ROUTE_PLAN|LEDGER_ADD|REMIND_ADD|MAIL_ARCHIVE_EXEC|RULE_ADD|RULE_DEL|GAME_CAL_SET|ASK_AGY)\b/i.test(rawTxt)) {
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

  // 2026-12-07：全局会话完成（其他会话的 turn/end）→ 推送手机（带标题）
  if (tagged.kind === 'session-done') {
    handleGlobalSessionDone(tagged);
    return;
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
        taskName: 'FishPet-Pet',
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
      emotionWin.show();
      emotionWin.focus();
      sendEmotionWindowState(true);
    });
    emotionWin.webContents.on('did-fail-load', (_e, code, desc, url) => {
      log('persona-window fail-load ' + code + ' ' + desc + ' ' + url);
      hideEmotionWindow();
    });
    emotionWin.webContents.on('console-message', (_e, level, message, line, sourceId) => {
      log('PERSONA[' + level + '] ' + message + ' @' + (sourceId || '') + ':' + line);
    });
    emotionWin.on('closed', () => {
      emotionWin = null;
      sendEmotionWindowState(false);
    });
    emotionWin.loadURL(`http://127.0.0.1:${PORT}/app/persona-window.html`);
  } else {
    setEmotionWindowBounds(bounds);
    if (emotionWin.webContents.isLoading()) return bounds;
    emotionWin.webContents.send('pet:emotion-window-open');
    emotionWin.show();
    emotionWin.focus();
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
    const hw = await hwmon.readSnapshot({ pumpChannel: hwConfigStore.get().pumpChannel });
    return { ok: true, value: hw, line: hwmon.formatSnapshot(hw) };
  } catch (error) {
    return { ok: false, error: (error && error.message) || 'hwmon-failed' };
  }
});

const hwConfigStore = createHwConfigStore({
  filePath: path.join(app.getPath('userData'), 'hw-alert-config.json'),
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
        // 2026-12-06：今日卡片要据此渲染「确认」按钮的可点状态
        confirmed: r.confirmed === true,
        due: r.at <= now,
        repeat: r.repeat,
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

// ---------- 提醒卡片操作（2026-12-06） ----------
// 确认：只有已到点（pendingAck 或 at <= now）的提醒能确认，未到点的返回 not-due。
ipcMain.handle('pet:reminder-confirm', (_event, id) => {
  if (!reminderCenter) return { ok: false, reason: 'no-center' };
  const result = reminderCenter.confirm(String(id || ''));
  if (result && result.ok) log('reminder confirmed from card id=' + result.id + ' label=' + result.label);
  return result || { ok: false, reason: 'unknown' };
});

ipcMain.handle('pet:reminder-cancel', (_event, id) => {
  if (!reminderCenter) return { ok: false, reason: 'no-center' };
  const key = String(id || '');
  const item = reminderCenter.get(key);
  const ok = reminderCenter.remove(key);
  if (ok) log('reminder cancelled from card id=' + key + ' label=' + (item ? item.label : ''));
  return { ok, label: item ? item.label : '' };
});

// 修改：接收一句人话（"晚半小时" / "明天早上" / "改成买牛奶"），解析统一放在主进程，
// 保证卡片输入框和聊天窗口行为完全一致。返回 unparsed 时由渲染层提示「去聊天窗口」。
ipcMain.handle('pet:reminder-update', (_event, id, text) => {
  if (!reminderCenter) return { ok: false, reason: 'no-center' };
  const key = String(id || '');
  const item = reminderCenter.get(key);
  if (!item) return { ok: false, reason: 'not-found' };
  const raw = String(text || '').trim();
  if (!raw) return { ok: false, reason: 'empty' };

  const shift = parseRelativeReminderShift(raw);
  if (shift != null) {
    const updated = reminderCenter.update(key, { at: Math.max(Date.now(), item.at) + shift });
    if (updated) {
      log('reminder card updated id=' + key + ' at=' + formatReminderWhen(updated));
      return { ok: true, updated };
    }
    return { ok: false, reason: 'update-failed' };
  }

  const parsed = parseReminderText(raw + ' 提醒我', Date.now(), getPetName());
  if (parsed) {
    const updated = reminderCenter.update(key, { at: parsed.at });
    if (updated) {
      log('reminder card updated id=' + key + ' at=' + formatReminderWhen(updated));
      return { ok: true, updated };
    }
    return { ok: false, reason: 'update-failed' };
  }

  const label = raw.replace(/^(?:内容|名字)?(?:改成|改为|换成|叫做|叫)[：:\s]*/i, '').trim();
  if (label && label !== raw) {
    const updated = reminderCenter.update(key, { label });
    if (updated) {
      log('reminder card relabeled id=' + key + ' label=' + updated.label);
      return { ok: true, updated };
    }
    return { ok: false, reason: 'update-failed' };
  }

  return { ok: false, reason: 'unparsed' };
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
const DSH_HEALTH_QUERY_RE = /(?:身体|健康|睡了|睡眠|几点醒|刚醒|睡醒|熬夜|心率|静息心率|hrv|血氧|体温|呼吸|步数|苹果手表|apple\s*watch|累不累|恢复|作息|health)/i;
const MAC_HUB_HEALTH_URL = 'http://192.168.1.11:18790/api/health/dsh-context';
let macHubHealthCache = { at: 0, data: null };

const MAC_HUB_BASE_URL = MAC_HUB_HEALTH_URL.replace(/\/api\/health\/dsh-context.*$/, '');
async function callMacHealthFitness(pathname, method = 'GET', bodyObj = null, timeoutMs = 24000) {
  try {
    const headers = {};
    const lanTok = typeof deriveLanPowerToken === 'function' ? deriveLanPowerToken() : '';
    if (lanTok) headers.Authorization = 'Bearer ' + lanTok;
    if (bodyObj) headers['Content-Type'] = 'application/json';
    const resp = await fetch(`${MAC_HUB_BASE_URL}${pathname}`, {
      method,
      headers,
      body: bodyObj ? JSON.stringify(bodyObj) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    });
    const data = await resp.json().catch(() => null);
    return data || { ok: false, error: `HTTP ${resp.status}` };
  } catch (err) {
    return { ok: false, error: (err && err.message) || 'mac-hub-unreachable' };
  }
}

const pendingMealRevision = new Map(); // chatId -> { mealId, dishName, beforeKcal, expiresAt }

function formatMealCardText(meal, prefix = '🍱 已识别并记录这顿饮食') {
  const itemsStr = Array.isArray(meal.items) && meal.items.length
    ? '\n• 拆解：' + meal.items.slice(0, 6).map((it) => `${it.name}${it.portion ? `(${it.portion})` : ''} ~${it.kcal}kcal`).join('、')
    : '';
  const revStr = Array.isArray(meal.revisions) && meal.revisions.length
    ? `\n• ✏️ 修正记录：${meal.initialKcal} → **${meal.caloriesKcal} kcal**（${meal.revisions[meal.revisions.length - 1].reason || '已修正'}）`
    : '';
  return [
    `${prefix}：**${meal.dishName}**`,
    `• 🔥 预估热量：**${meal.caloriesKcal} kcal**（蛋白 ${meal.proteinG}g · 碳水 ${meal.carbsG}g · 脂肪 ${meal.fatG}g）`,
    meal.tasteNotes ? `• 👅 口味/油脂判断：${meal.tasteNotes}` : '',
    meal.reasoning ? `• 🧠 AI 依据：${meal.reasoning}` : '',
    itemsStr,
    revStr,
    '\n👇 觉得偏高/偏低，或实际口味更清淡/更重油/没吃完，点下方按钮直接打字告诉 AI 重算：',
  ].filter(Boolean).join('\n');
}

function buildMealCardMarkup(mealId) {
  return {
    inline_keyboard: [[
      { text: '✏️ 打字修正热量 / 口味重算', callback_data: 'healthmeal:revise:' + mealId },
      { text: '🗑 删除', callback_data: 'healthmeal:del:' + mealId },
    ]],
  };
}

async function fetchMacHubHealthContext(opts = {}) {
  const forceFresh = Boolean(opts && opts.forceFresh);
  const ttlMs = Number(opts && opts.ttlMs) || 90_000;
  const now = Date.now();
  if (!forceFresh && macHubHealthCache.data && (now - macHubHealthCache.at) < ttlMs) {
    return macHubHealthCache.data;
  }
  try {
    const headers = {};
    const lanTok = typeof deriveLanPowerToken === 'function' ? deriveLanPowerToken() : '';
    if (lanTok) headers.Authorization = 'Bearer ' + lanTok;
    const resp = await fetch(MAC_HUB_HEALTH_URL, {
      headers,
      signal: AbortSignal.timeout(1200),
    });
    if (resp && resp.ok) {
      const data = await resp.json();
      if (data && data.ok) {
        macHubHealthCache = { at: now, data };
        return data;
      }
    }
  } catch {}
  return macHubHealthCache.data || null;
}

async function buildHealthContextTagForDsh(opts = {}) {
  if (petPrefs && petPrefs.dshHealthContextEnabled === false) return '';
  const hc = await fetchMacHubHealthContext(opts);
  if (!hc || !hc.ok) return '';
  const parts = [];
  if (hc.sleepHours != null) {
    const winPart = (hc.sleepFrom && hc.sleepTo) ? `（${hc.sleepFrom}→${hc.sleepTo}）` : (hc.wakeAt ? `（醒于 ${hc.wakeAt}）` : '');
    const awakePart = hc.awakeHours != null ? `，已清醒约 ${hc.awakeHours} 小时` : '';
    parts.push(`最近一次睡眠 ${hc.sleepHours}h${winPart}${awakePart}`);
  }
  const vitals = [];
  if (hc.hrv != null) vitals.push(`HRV ${Number(hc.hrv).toFixed(1)} ms`);
  if (hc.restingHeartRate != null) vitals.push(`静息心率 ${Math.round(Number(hc.restingHeartRate))} bpm`);
  if (hc.heartRate != null) vitals.push(`近期心率 ${Math.round(Number(hc.heartRate))} bpm`);
  if (hc.spo2 != null) vitals.push(`血氧 ${Math.round(Number(hc.spo2))}%`);
  if (hc.respiratoryRate != null) vitals.push(`呼吸 ${Number(hc.respiratoryRate).toFixed(1)}次/分`);
  if (hc.wristTemp != null) vitals.push(`腕温 ${Number(hc.wristTemp).toFixed(2)}°C`);
  if (vitals.length) parts.push(vitals.join('、'));
  if (!parts.length) return '';

  let verdict = '';
  if (hc.justWokeUp) {
    verdict = '作息判定：主人刚睡饱醒来，绝不是熬夜未睡！哪怕现在是深夜/凌晨，也切勿催主人去睡觉或误以为熬夜通宵。';
  } else if (hc.isSleepDeprived) {
    verdict = '作息判定：确实睡眠不足或较疲劳，可在语境自然时温和关心休息（别说教）。';
  } else if (hc.isFreshRecovery) {
    verdict = '作息判定：体能与 HRV 恢复充沛，状态良好。';
  }
  if (opts && opts.compact) {
    return `${parts.join('；')}${verdict ? '；' + verdict : ''}`;
  }
  return `[背景参考 · 主人 Apple Watch 实时健康与作息状态（已获主人明确授权，发言前可直接参考；日常保持静默，绝不要主动逐项播报数值或提及此提示，仅在贴合作息语境或主人主动问身体/睡眠/指标时自然运用）：${parts.join('；')}。${verdict}]`;
}

ipcMain.handle('pet:tts-synthesize', async (event, payload) => {
  if (!win || win.isDestroyed() || event.sender !== win.webContents) {
    return { ok: false, reason: 'invalid-sender' };
  }
  const value = typeof payload === 'string'
    ? payload
    : String((payload && payload.text) || '');
  const emotion = payload && typeof payload === 'object'
    ? String(payload.emotion || '')
    : '';
  // Always synthesize so renderer's WebAudio masterGain can mask/unmask continuously without interrupting playback.

  const skipTheater = Boolean(payload && typeof payload === 'object' && payload.skipTheater);
  let forceTheater = Boolean(payload && typeof payload === 'object' && payload.forceTheater);
  let forceEventId = payload && typeof payload === 'object' ? String(payload.forceEventId || '') : '';
  if (!skipTheater && nextTheaterForceRequest && (Date.now() - nextTheaterForceRequest.at) < 15000) {
    forceTheater = true;
    forceEventId = nextTheaterForceRequest.eventId || forceEventId;
    nextTheaterForceRequest = null;
  }

  if (!skipTheater && voiceTheater) {
    try {
      const healthContext = await fetchMacHubHealthContext({ ttlMs: 180_000 });
      const plan = voiceTheater.rollAndPlan({ text: value, force: forceTheater, forceEventId, healthContext });
      if (plan && plan.triggered && Array.isArray(plan.beats) && plan.beats.length) {
        const readyBeats = [];
        for (const b of plan.beats) {
          const breezeCfg = (voiceTts && voiceTts.config && voiceTts.config.breeze) || {};
          const effVoiceOverride = b.speaker === 'hakimi'
            ? (breezeCfg.advisorVoiceId || b.voiceId || '')
            : (b.voiceId || '');
          const effSpeedOverride = b.speaker === 'hakimi'
            ? (Number(breezeCfg.advisorSpeed) || b.speed || 0)
            : (b.speed || 0);
          const synth = await voiceTts.synthesize(b.text, {
            enabled: true,
            emotion: b.emotion || emotion,
            voiceIdOverride: effVoiceOverride,
            speedOverride: effSpeedOverride,
          });
          if (synth && synth.ok && synth.audio) {
            readyBeats.push({
              audio: synth.audio,
              mime: synth.mime || 'audio/mpeg',
              durationEstimate: synth.durationEstimate || 2.0,
              speaker: b.speaker,
              speakerLabel: b.speakerLabel || b.speaker,
              voiceId: b.voiceId || '',
              text: b.text,
              bubblePrefix: b.bubblePrefix || '',
              emotion: b.emotion || '',
              lipSync: b.lipSync !== false,
              pauseAfterMs: Number(b.pauseAfterMs) || 0,
            });
          }
        }
        if (readyBeats.length) {
          const totalEst = readyBeats.reduce((sum, x) => sum + (x.durationEstimate || 2) + ((x.pauseAfterMs || 0) / 1000), 0);
          return {
            ok: true,
            theater: true,
            eventId: plan.eventId,
            eventTitle: plan.eventTitle,
            beats: readyBeats,
            durationEstimate: totalEst,
          };
        }
      }
    } catch (err) {
      log('voice-theater synth fallback: ' + ((err && err.message) || err));
    }
  }

  return voiceTts.synthesize(value, {
    enabled: true,
    emotion,
  });
});
ipcMain.handle('pet:voice-theater-status', () => voiceTheater ? voiceTheater.getStatus() : null);
ipcMain.handle('pet:voice-theater-config', (_event, patch) => voiceTheater ? voiceTheater.updateConfig(patch) : null);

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
  // 复合邮箱/查件/核对问句（例如“扫一下邮箱好像访问又推迟了看看时间对不对”）必须放行给 AI/DSH 结合实时扫描结果一并处理，绝不误拦截为盲改日历
  if (/(?:邮箱|邮件|gmail|扫一?下|翻一?下|快递|包裹|账单|账本)/i.test(s)) return null;
  if (/(?:对不对|是不是|有没有|好像.{0,8}(?:推迟|延后|提前|改了)|看看.{0,12}(?:时间|对不对))/.test(s) && !/^(?:帮我|请|麻烦)?(?:把|删掉|删除|取消|修改|改一下|改下|调到|改到)/.test(s)) return null;
  // 排除本机闹钟提醒与纯询问句
  if (/(?:闹钟|吃药|喝水|本机提醒)/.test(s) && !/(?:日历|日程|行程|iCloud|苹果日历)/i.test(s)) return null;
  if (/(?:还能|能|可以|能不能|可不可以|怎么)(?:改|修改|删|删除|触发).*?[吗？?]?$/.test(s)) return null;
  if (CALENDAR_DELETE_PATTERN.test(s)) return 'delete';
  if (CALENDAR_MODIFY_PATTERN.test(s)) return 'modify';
  // 若已连接 iCloud 且缓存里有近期日程，用户直接点名日程词或「把七点半改到八点」也能命中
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
      // 任意连续 2 字命中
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

  // 1) 相对平移：推迟/延后/晚 X 小时/分钟，或 提前/早 X 小时/分钟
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

  // 2) 目标改到具体日期+时间：改到/改成/换到 [明天/后天/大后天] [上午/下午/晚上] HH:MM / X点半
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

  // 3) 改标题：改名为 / 标题改成 / 改成「xxx」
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
    // 复杂口语兜底：若正则未抠出目标时间/标题，用内置免费模型快速解析 JSON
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
      if (returnOnly) return { ok: false, message: msg };
      emitChatTurn(msg);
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
        const peekHealth = await buildHealthContextTagForDsh({ compact: true }).catch(() => '');
        const personaRes = await aiService.complete({
          forceGlm: true,
          maxTokens: 120,
          temperature: 0.85,
          systemPrompt: fishPersonaCard.buildSystemPrompt(
            '你是住在主人电脑桌面的可爱伴侣「' + petName + '」，说话自然柔软、简短生活化，略带一点好奇或撒娇，绝不用客服腔或播报腔。',
            { charName: petName, taskInstruction: '请用1~2句自然柔软、简短生活化的口吻随口搭话，绝不用客服腔或播报腔。' }
          ),
          prompt: '主人好一会儿没理你了，你悄悄瞄了一眼电脑屏幕，看到画面内容是：' + visionDesc + '\n'
            + (peekHealth ? ('主人当前 Apple Watch 作息参考（仅供把握语气，勿逐项复述）：' + peekHealth + '\n') : '')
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
  let raw = '1.50-asus';
  try {
    const p = JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8'));
    if (p && p.version) raw = String(p.version).trim();
  } catch {}
  const num = raw.replace(/^(?:asus-)?v?/i, '').replace(/-asus$/i, '');
  const tag = 'asus-v' + num;
  return { raw, tag, display: tag + '（大肥鱼桌宠 DSH 自用版）' };
}
let hwAlertLastAt = 0;

async function hwmonReply() {
  try {
    const hw = await hwmon.readSnapshot({ pumpChannel: hwConfigStore.get().pumpChannel });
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
let lastKnownPumpName = '';
let pumpLowStreak = 0;
let pumpAlertActive = false;
let pumpAlertLastAt = 0;

function isProtectedPumpChannel(name) {
  const n = String(name || '').trim().toLowerCase();
  if (!n) return false;
  if (/\b(?:aio|water|liquid|w_?pump|pump)\b/i.test(n)) return true;
  const cfgChan = String((hwConfigStore && hwConfigStore.get().pumpChannel) || '').trim().toLowerCase();
  if (cfgChan && cfgChan !== 'auto' && n === cfgChan) return true;
  if (lastKnownPumpName && n === lastKnownPumpName.toLowerCase()) return true;
  return false;
}

async function setAllFansPercent(targetPct, perChannelMap = null) {
  const listRes = await runFanCtl(['list']);
  const fans = listRes && listRes.ok && Array.isArray(listRes.value) ? listRes.value : [];
  if (!fans.length) return { ok: false, applied: [], saved: {} };
  const saved = {};
  const applied = [];
  for (const f of fans) {
    if (!f || !f.name) continue;
    // 水泵通道受保护，禁止随高温散热升降速（尤其禁止恢复时被拉低到 50%）
    if (isProtectedPumpChannel(f.name)) continue;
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
      const cfg = hwConfigStore.get();
      const hw = await hwmon.readSnapshot({ pumpChannel: cfg.pumpChannel });
      if (!hw || hw.ok !== true) return;
      const now = Date.now();
      const cpu = Number(hw.cpuLoad);
      const memRatio = Number(hw.memUsedGB) / Math.max(1, Number(hw.memTotalGB));
      const memPct = Number.isFinite(memRatio) ? memRatio * 100 : NaN;
      const cpuTemp = Number(hw.maxTemp);
      const gpuTemp = Number(hw.gpuTemp);

      // 水泵停转 / 掉速独立最高优先级守护（不受 10 分钟常规冷却限制）
      if (hw.pump && hw.pump.name) {
        lastKnownPumpName = hw.pump.name;
        const pumpRpm = Number(hw.pump.rpm);
        const minRpm = Number(cfg.pumpMinRpm) || 1200;
        if (cfg.pumpAlertEnabled && Number.isFinite(pumpRpm)) {
          if (pumpRpm <= 0 || pumpRpm < minRpm) {
            pumpLowStreak += 1;
            if (pumpLowStreak >= 2 && (now - pumpAlertLastAt >= 3 * 60 * 1000)) {
              pumpAlertLastAt = now;
              pumpAlertActive = true;
              const isStopped = pumpRpm <= 0;
              const msg = isStopped
                ? `🚨 紧急警报！水冷泵（${hw.pump.name}）转速已掉到 0 RPM（疑似停转），当前 CPU ${Number.isFinite(cpuTemp) ? Math.round(cpuTemp) + '°C' : '--'}，请立刻检查水冷供电或停机防干烧！`
                : `⚠️ 警报！水冷泵（${hw.pump.name}）转速异常偏低（当前 ${Math.round(pumpRpm)} RPM，阈值 ${minRpm} RPM），CPU ${Number.isFinite(cpuTemp) ? Math.round(cpuTemp) + '°C' : '--'}，请立即检查水冷！`;
              const title = isStopped ? '大肥鱼 · 🚨 水泵停转紧急警报' : '大肥鱼 · ⚠️ 水泵低速警报';
              emitChatTurn(msg);
              showWindowsSystemNotification(title, msg);
              dispatchWithAgyEscalation(
                {
                  event: 'hardwareAlert',
                  title,
                  body: msg,
                  priority: 'urgent',
                  barkCall: isStopped,
                },
                {
                  category: 'hardware',
                  dedupeKey: 'hw:pump_stall',
                  title,
                  summary: msg,
                  details: `水泵通道: ${hw.pump.name}，当前转速: ${Math.round(pumpRpm)} RPM（阈值 ${minRpm} RPM），CPU: ${Number.isFinite(cpuTemp) ? Math.round(cpuTemp) + '°C' : '-'}，GPU: ${Number.isFinite(gpuTemp) ? Math.round(gpuTemp) + '°C' : '-'}`,
                  severe: true,
                  ignoreQuietHours: true,
                  timeoutSec: 25,
                }
              );
              log(`hw pump alert: channel=${hw.pump.name} rpm=${pumpRpm} min=${minRpm} cpu=${cpuTemp}C`);
            }
          } else {
            if (pumpAlertActive) {
              const recMsg = `✅ 水冷泵（${hw.pump.name}）转速已恢复正常（${Math.round(pumpRpm)} RPM），CPU ${Number.isFinite(cpuTemp) ? Math.round(cpuTemp) + '°C' : '--'}。`;
              emitChatTurn(recMsg);
              pushMobileNotification({ event: 'hardwareAlert', title: '大肥鱼 · 水泵已恢复正常', body: recMsg, priority: 'normal' });
              log(`hw pump recovered: channel=${hw.pump.name} rpm=${pumpRpm}`);
            }
            pumpLowStreak = 0;
            pumpAlertActive = false;
          }
        }
      }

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
        const alertTitle = thermalFanBoostActive ? '大肥鱼 · 高温警报（已自动提速散热）' : '大肥鱼 · 高温警报';
        emitChatTurn(msg);
        showWindowsSystemNotification('大肥鱼 · 高温警报', msg);
        dispatchWithAgyEscalation(
          {
            event: 'hardwareAlert',
            title: alertTitle,
            body: msg,
            priority: 'urgent',
          },
          {
            category: 'hardware',
            dedupeKey: isCpuHot ? 'hw:cpu_temp' : 'hw:gpu_temp',
            title: alertTitle,
            summary: msg,
            details: `CPU: ${Number.isFinite(cpuTemp) ? Math.round(cpuTemp) + '°C' : '-'} / 负载 ${Number.isFinite(cpu) ? Math.round(cpu) + '%' : '-'}；GPU: ${Number.isFinite(gpuTemp) ? Math.round(gpuTemp) + '°C' : '-'}；内存: ${hw.memUsedGB || '-'}/${hw.memTotalGB || '-'} GB；自动满转散热: ${thermalFanBoostActive ? '已触发' : '未触发'}`,
            severe: true,
            ignoreQuietHours: true,
            timeoutSec: 25,
          }
        );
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

// ---------- 提醒管理：取消 / 修改 / 确认（2026-12-06） ----------
// 解析「晚半小时 / 推迟10分钟 / 提前一小时」这类相对说法，返回毫秒偏移（可为负）。
function parseRelativeReminderShift(text) {
  const t = String(text || '');
  const num = (s) => (s === '半' ? 0.5 : ({ 一: 1, 两: 2, 三: 3, 四: 4, 五: 5 }[s] || Number(s)));
  let m = t.match(/(?:晚|推迟|延后|延迟)\s*(半|一|两|三|四|五|\d+)\s*(分钟|分|小时|个?钟头)/);
  if (m) {
    const n = num(m[1]);
    if (Number.isFinite(n)) return (m[2].includes('小时') || m[2].includes('钟头')) ? n * 3600000 : n * 60000;
  }
  m = t.match(/(?:提前)\s*(半|一|两|三|四|五|\d+)\s*(分钟|分|小时|个?钟头)/);
  if (m) {
    const n = num(m[1]);
    if (Number.isFinite(n)) return -((m[2].includes('小时') || m[2].includes('钟头')) ? n * 3600000 : n * 60000);
  }
  if (/(?:晚点|再晚|稍后|等会|等一会儿|过会儿)/.test(t)) return 30 * 60000;
  return null;
}

// 按「内容关键词 / 时间 / 空（=全部）」匹配待触发的提醒。
function matchUpcomingReminders(hint) {
  const rows = reminderCenter.listUpcoming();
  const q = String(hint || '')
    .replace(/(?:的)?提醒(?:我)?(?:一下)?$/g, '')
    .replace(/[。！!~～\s]+$/g, '')
    .trim();
  if (!q) return rows;
  const byLabel = rows.filter((r) => r.label && (r.label.includes(q) || q.includes(r.label)));
  if (byLabel.length) return byLabel;
  const parsed = parseReminderText(q + '提醒我', Date.now(), getPetName());
  if (parsed) {
    const byTime = rows.filter((r) => Math.abs(r.at - parsed.at) <= 2 * 60 * 1000);
    if (byTime.length) return byTime;
  }
  return [];
}

function formatReminderCandidateList(rows) {
  return rows
    .map((r, i) => (i + 1) + '. ' + formatReminderWhen(r) + ' ' + r.label)
    .join('\n');
}

// 返回 true（或 returnOnly 时的文本）表示这句已经被当作「提醒管理」处理掉了。
function handleReminderManage(text, opts = {}) {
  const raw = String(text || '').trim();
  const returnOnly = Boolean(opts && opts.returnOnly);
  const respond = (msg) => {
    if (returnOnly) return msg;
    emitChatTurn(msg);
    return true;
  };
  if (!raw || raw.length > 60) return false;
  // 复合跨模块请求（同时涉及邮箱/邮件/快递/账本/行情/持仓/天气/路线等）或纯核对问句，交给 AI/DSH 结合全量实时上下文统一处理，绝不硬拦
  if (/(?:邮箱|邮件|gmail|快递|包裹|账单|账本|残高|余额|盯梢|商品|持仓|哨兵|备份|行情|天气|路线|扫一?下|查一?下|翻一?下)/i.test(raw)) return false;
  if (/(?:对不对|是不是|有没有|好像|看看.{0,12}(?:时间|对不对|有没有|是不是))/.test(raw) && !/^(?:帮我|请|麻烦)?(?:把|取消|删掉|删除|修改|改)/.test(raw)) return false;
  // 排除日程/盯梢/哨兵/备份/快递/账单等非提醒对象，避免无「提醒」二字时误拦截
  if (!/提醒|闹钟/.test(raw)) {
    if (/(?:日程|日历|盯梢|商品|哨兵|备份|快递|包裹|账单|订单|交易|持仓|邮件)/.test(raw)) return false;
    if (!/^(?:晚|推迟|延后|提前|改|取消|删掉)/.test(raw)) return false;
    if (!reminderCenter.listUpcoming().length) return false;
  }

  // 1) 取消：取消提醒 / 取消吃药提醒 / 删掉明天8点那个
  let m = raw.match(/^(?:帮我|请|麻烦)?(?:取消|删掉|删除|去掉|关闭)(?:掉|一下)?(?:这个|那条|那个)?(?:的)?(?:提醒|闹钟)?[：:\s，,]*(.*)$/);
  if (m || /^别(?:再)?(?:提醒|叫我|喊我)/.test(raw)) {
    const hint = (m ? m[1] : raw.replace(/^别(?:再)?(?:提醒|叫我|喊我)/, '')).replace(/(?:提醒|闹钟|吧|了|呀|呢|哦)+$/g, '').trim();
    const hits = matchUpcomingReminders(hint);
    if (!hits.length) {
      return respond(hint
        ? ('没找到「' + hint + '」相关的提醒，你可以问我「有哪些提醒」看看现在都有什么～')
        : '现在没有待触发的提醒，不用取消啦～');
    }
    if (hits.length > 1) {
      return respond('现在有 ' + hits.length + ' 条可能相关的提醒：\n' + formatReminderCandidateList(hits) +
        '\n你要取消哪一条？说「取消 + 时间或内容」就行。');
    }
    reminderCenter.remove(hits[0].id);
    log('reminder cancelled id=' + hits[0].id);
    return respond('取消掉啦～' + formatReminderWhen(hits[0]) + '「' + hits[0].label + '」不会再提醒你了。');
  }

  // 2) 修改：把吃药提醒改到9点 / 改成买牛奶 / 晚半小时 / 推迟10分钟
  const isChange = /(?:改到|改成|改为|调整到|换到|推迟到|延后到|提前到|推迟|延后|提前|晚|早点)/.test(raw);
  if (!isChange) return false;
  const hintMatch = raw.match(/^(?:帮我|请|麻烦)?(?:把)?(.*?)(?:提醒|闹钟)?(?:改到|改成|改为|调整到|换到|推迟到|延后到|提前到|推迟|延后|提前|晚|早点)\s*(.*)$/);
  if (!hintMatch) return false;
  const hint = hintMatch[1].trim();
  const changeText = hintMatch[2].trim();
  const hits = matchUpcomingReminders(hint);
  if (!hits.length) {
    if (hint.length > 12 || /(?:\s|，|,|。)/.test(hint) || !/(?:提醒|闹钟)/.test(raw)) return false;
    return respond(hint
      ? ('没找到「' + hint + '」相关的提醒，先告诉我有哪些、或者先把提醒设好再来改吧～')
      : '现在没有待触发的提醒可以改哦。');
  }
  if (hits.length > 1) {
    return respond('现在有 ' + hits.length + ' 条可能相关的提醒：\n' + formatReminderCandidateList(hits) +
      '\n你要改哪一条？说「把 20:00 那个改到 21:00」这样就行。');
  }
  const target = hits[0];
  let nextAt = null;
  let nextLabel = null;
  const shift = parseRelativeReminderShift(raw);
  if (shift != null) {
    const base = Math.max(Date.now(), target.at);
    nextAt = base + shift;
  } else {
    const parsed = parseReminderText((changeText || hint) + ' 提醒我', Date.now(), getPetName());
    if (parsed) nextAt = parsed.at;
  }
  if (nextAt == null && changeText) nextLabel = changeText;
  if (nextAt == null && !nextLabel) {
    return respond('你想把它改到什么时候？可以说「9点」「明天早上」或者「晚半小时」～');
  }
  const updated = reminderCenter.update(target.id, nextAt != null ? { at: nextAt } : { label: nextLabel });
  if (!updated) {
    return respond('修改没成功，可能这条提醒刚刚到期了，先问我「有哪些提醒」看看现状吧。');
  }
  log('reminder updated id=' + updated.id + ' at=' + formatReminderWhen(updated) + ' label=' + updated.label);
  return respond(nextAt != null
    ? ('改好啦～「' + updated.label + '」现在会在 ' + formatReminderWhen(updated) + ' 提醒你。')
    : ('内容改成「' + updated.label + '」啦，时间还是 ' + formatReminderWhen(updated) + '。'));
}

// ---------- 系统电源指令：关机 / 睡眠 / 重启 / 注销 / 锁屏 ----------
// 聊天里需二次确认（30 秒内回「确认」）；Telegram 与 Mac mini 局域网中枢可直接调用。
const POWER_ACTIONS = {
  shutdown: { label: '关机', cmd: ['/s', '/t', '8'], tip: '8 秒后关机' },
  reboot: { label: '重启', cmd: ['/r', '/t', '8'], tip: '8 秒后重启' },
  logoff: { label: '注销', cmd: ['/l'], tip: '马上注销' },
  sleep: { label: '休眠/睡眠', cmd: null, tip: '马上进入休眠睡眠' },
  lock: { label: '锁屏', cmd: null, tip: '马上锁屏' },
  display_off: { label: '全屏息屏', cmd: null, tip: '立即关闭全部显示器省电' },
};

function deriveLanPowerToken() {
  try {
    const cfg = mobileNotifier && mobileNotifier.config && mobileNotifier.config.telegram;
    const botTok = String((cfg && cfg.botToken) || '').trim();
    if (!botTok) return '';
    return require('crypto').createHash('sha256').update('fishpet-lan-power:' + botTok).digest('hex');
  } catch {
    return '';
  }
}

let lanPowerServer = null;
const pcNetStats = {
  lastRx: 0,
  lastTx: 0,
  lastAt: 0,
  samples: [], // last 3 samples of { downKBps, upKBps, at }
  timer: null,
};

function pollPcNetAdapterStatsOnce() {
  return new Promise((resolve) => {
    execFile(
      'powershell.exe',
      [
        '-NoProfile', '-WindowStyle', 'Hidden', '-Command',
        "$s = Get-NetAdapterStatistics -ErrorAction SilentlyContinue | Measure-Object -Property ReceivedBytes,SentBytes -Sum; '{0},{1}' -f [int64]($s | Where-Object Property -eq 'ReceivedBytes').Sum, [int64]($s | Where-Object Property -eq 'SentBytes').Sum",
      ],
      { windowsHide: true, timeout: 4000 },
      (err, stdout) => {
        if (err) return resolve(null);
        const parts = String(stdout || '').trim().split(',');
        const rx = Number(parts[0]);
        const tx = Number(parts[1]);
        if (!Number.isFinite(rx) || !Number.isFinite(tx)) return resolve(null);
        const now = Date.now();
        if (pcNetStats.lastAt > 0 && now > pcNetStats.lastAt) {
          const dtSec = Math.max(0.5, (now - pcNetStats.lastAt) / 1000);
          const downKBps = rx >= pcNetStats.lastRx ? (rx - pcNetStats.lastRx) / 1024 / dtSec : 0;
          const upKBps = tx >= pcNetStats.lastTx ? (tx - pcNetStats.lastTx) / 1024 / dtSec : 0;
          pcNetStats.samples.push({ downKBps, upKBps, at: now });
          if (pcNetStats.samples.length > 3) pcNetStats.samples.shift();
        }
        pcNetStats.lastRx = rx;
        pcNetStats.lastTx = tx;
        pcNetStats.lastAt = now;
        resolve(getPcNetworkActivitySnapshot());
      }
    );
  });
}

const jarvisAgyQueue = [];
function getJarvisQueueFile() {
  try { return path.join(app.getPath('userData'), 'jarvis-agy-queue.json'); } catch { return ''; }
}
function saveJarvisQueueToDisk() {
  const f = getJarvisQueueFile();
  if (!f) return;
  try { fs.writeFileSync(f, JSON.stringify({ updatedAt: Date.now(), items: jarvisAgyQueue }, null, 2) + '\n', 'utf8'); } catch {}
}
function loadJarvisQueueFromDisk() {
  const f = getJarvisQueueFile();
  if (!f || !fs.existsSync(f)) return;
  try {
    const raw = JSON.parse(fs.readFileSync(f, 'utf8'));
    const now = Date.now();
    const fresh = (Array.isArray(raw && raw.items) ? raw.items : []).filter((q) => q && q.promptForAgy && (now - (q.queuedAt || 0)) < 30 * 60 * 1000);
    if (fresh.length) {
      jarvisAgyQueue.push(...fresh);
      log(`jarvis-agy-queue restored ${fresh.length} queued item(s) after restart`);
      setTimeout(() => drainJarvisAgyQueue(), 3500);
    } else {
      try { fs.unlinkSync(f); } catch {}
    }
  } catch {}
}

function isExplicitJarvisBackupIntent(rawText) {
  const t = String(rawText || '').trim();
  if (!t) return false;
  if (/(?:不要|不用|别|无需|不需要)\s*(?:备份|归档|留档|存保险箱)/i.test(t)) return false;
  return /(?:备份|存进?保险箱|放进?保险箱|归档留档|留档|存个?档|存个?备份|大肥鱼备份|交给大肥鱼|backup)/i.test(t);
}

async function syncHakimiMirrorToMac(bridge) {
  try {
    const lanTok = deriveLanPowerToken();
    if (lanTok && bridge && typeof bridge.getChatLog === 'function') {
      await fetch('http://192.168.1.11:18790/api/hakimi/mirror', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + lanTok },
        body: JSON.stringify(bridge.getChatLog(80)),
        signal: AbortSignal.timeout(4000),
      }).catch(() => {});
    }
  } catch {}
}

function executeJarvisAgyJob(bridge, job) {
  if (!bridge || !job) return;
  if (typeof bridge.setLiveRunMeta === 'function') {
    bridge.setLiveRunMeta({
      runId: job.id,
      source: 'jarvis',
      prompt: job.displayPrompt,
      attachments: job.attNames || [],
      startedAt: Date.now(),
    });
  }
  bridge.ask(job.promptForAgy, {
    source: 'jarvis',
    displayPrompt: job.displayPrompt,
    attachments: job.attNames || [],
    includeContext: Boolean(job.includeContext),
  }).then(async (res) => {
    if (typeof bridge.setLiveRunMeta === 'function') bridge.setLiveRunMeta(null);
    if (res && res.ok && res.text && typeof extractDirectives === 'function') {
      try {
        const { directives } = extractDirectives(res.text);
        for (const dir of (directives || [])) {
          await handleAgyDirective(dir, { source: 'jarvis' });
        }
      } catch {}
    } else if (res && !res.ok && typeof bridge.appendChatLog === 'function') {
      bridge.appendChatLog({
        source: 'jarvis',
        prompt: job.displayPrompt,
        reply: res.error || '⚠️ 执行失败',
        attachments: job.attNames || [],
        ok: false,
      });
    }
    await syncHakimiMirrorToMac(bridge);
  }).catch((err) => {
    if (typeof bridge.setLiveRunMeta === 'function') bridge.setLiveRunMeta(null);
    log('jarvis agy/send err: ' + ((err && err.message) || err));
  }).finally(() => {
    setTimeout(() => drainJarvisAgyQueue(), 220);
  });
}

function drainJarvisAgyQueue() {
  if (!jarvisAgyQueue.length) {
    saveJarvisQueueToDisk();
    return;
  }
  const bridge = getAgyBridge();
  if (!bridge || bridge.isBusy()) return;
  const nextJob = jarvisAgyQueue.shift();
  saveJarvisQueueToDisk();
  if (nextJob) executeJarvisAgyJob(bridge, nextJob);
}

function getPcNetworkActivitySnapshot() {
  const recent = pcNetStats.samples.filter((s) => Date.now() - s.at < 90 * 1000);
  if (!recent.length) {
    return { ready: false, downKBps: 0, upKBps: 0, totalKBps: 0, busyDownloading: false };
  }
  const downKBps = recent.reduce((a, b) => a + b.downKBps, 0) / recent.length;
  const upKBps = recent.reduce((a, b) => a + b.upKBps, 0) / recent.length;
  const totalKBps = downKBps + upKBps;
  // 判定为“正在下载/传输”：平均下行 >= 300 KB/s 或 上行 >= 200 KB/s
  const busyDownloading = downKBps >= 300 || upKBps >= 200;
  return {
    ready: true,
    downKBps: Number(downKBps.toFixed(1)),
    upKBps: Number(upKBps.toFixed(1)),
    totalKBps: Number(totalKBps.toFixed(1)),
    busyDownloading,
    sampleCount: recent.length,
  };
}

function startLanPowerBridge() {
  if (lanPowerServer) return;
  try {
    if (!pcNetStats.timer) {
      pollPcNetAdapterStatsOnce().catch(() => {});
      pcNetStats.timer = setInterval(() => { pollPcNetAdapterStatsOnce().catch(() => {}); }, 15000);
      if (pcNetStats.timer.unref) pcNetStats.timer.unref();
    }
    const httpMod = require('http');
    const port = Number(process.env.FISHPET_LAN_POWER_PORT) || 18791;
    lanPowerServer = httpMod.createServer(async (req, res) => {
      const send = (code, obj) => {
        res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(obj));
      };
      if (req.url === '/api/pc/health' && req.method === 'GET') {
        return send(200, { ok: true, host: os.hostname(), platform: process.platform });
      }
      if (req.url === '/api/pc/sync-manifest' && req.method === 'GET') {
        const expected = deriveLanPowerToken();
        const auth = String(req.headers.authorization || '');
        if (!expected || auth !== 'Bearer ' + expected) {
          return send(401, { ok: false, error: 'unauthorized' });
        }
        try {
          const { buildSyncManifest } = require('./sync_diff_guard');
          return send(200, buildSyncManifest({
            appDir: __dirname,
            dataDir: app.getPath('userData'),
            hostLabel: os.hostname(),
          }));
        } catch (err) {
          return send(500, { ok: false, error: (err && err.message) || 'manifest-failed' });
        }
      }
      if (String(req.url || '').startsWith('/api/pc/sync-file') && (req.method === 'GET' || req.method === 'POST')) {
        const expected = deriveLanPowerToken();
        const auth = String(req.headers.authorization || '');
        if (!expected || auth !== 'Bearer ' + expected) {
          return send(401, { ok: false, error: 'unauthorized' });
        }
        const { CORE_JS_MODULES, validateJsSyntax } = require('./sync_diff_guard');
        if (req.method === 'GET') {
          try {
            const uObj = new URL(req.url, 'http://127.0.0.1');
            const fn = path.basename(String(uObj.searchParams.get('name') || '').trim());
            if (!CORE_JS_MODULES.includes(fn)) return send(403, { ok: false, error: 'not-whitelisted' });
            const fp = path.join(__dirname, fn);
            if (!fs.existsSync(fp)) return send(404, { ok: false, error: 'not-found' });
            const content = fs.readFileSync(fp, 'utf8');
            const st = fs.statSync(fp);
            const sha1 = crypto.createHash('sha1').update(Buffer.from(content, 'utf8')).digest('hex').slice(0, 8);
            return send(200, { ok: true, name: fn, sha1, size: Buffer.byteLength(content, 'utf8'), mtimeMs: Math.round(st.mtimeMs), content });
          } catch (err) {
            return send(500, { ok: false, error: (err && err.message) || 'read-failed' });
          }
        }
        const chunks = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => {
          try {
            const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
            const fn = path.basename(String(body.name || '').trim());
            if (!CORE_JS_MODULES.includes(fn)) return send(403, { ok: false, error: 'not-whitelisted' });
            const content = typeof body.content === 'string' ? body.content : '';
            const syn = validateJsSyntax(content, fn);
            if (!syn.ok) return send(400, { ok: false, error: 'syntax-error: ' + syn.error });
            const fp = path.join(__dirname, fn);
            try { if (fs.existsSync(fp)) fs.copyFileSync(fp, fp + '.sync-bak'); } catch {}
            const tmp = fp + '.sync-tmp';
            fs.writeFileSync(tmp, content, 'utf8');
            fs.renameSync(tmp, fp);
            if (body.mtimeMs) {
              try { const mt = new Date(Number(body.mtimeMs)); fs.utimesSync(fp, mt, mt); } catch {}
            }
            const sha1 = crypto.createHash('sha1').update(Buffer.from(content, 'utf8')).digest('hex').slice(0, 8);
            log(`lan sync-file updated ${fn} sha1=${sha1}`);
            return send(200, { ok: true, name: fn, sha1 });
          } catch (err) {
            return send(400, { ok: false, error: (err && err.message) || 'write-failed' });
          }
        });
        return;
      }
      if (String(req.url || '').startsWith('/api/pc/sync-data') && (req.method === 'GET' || req.method === 'POST')) {
        const expected = deriveLanPowerToken();
        const auth = String(req.headers.authorization || '');
        if (!expected || auth !== 'Bearer ' + expected) {
          return send(401, { ok: false, error: 'unauthorized' });
        }
        const ud = app.getPath('userData');
        const DATA_MAP = {
          ledger: path.join(ud, 'user-accounts', 'expense-ledger.json'),
          parcels: path.join(ud, 'user-accounts', 'mail-parcel.json'),
          journal: path.join(ud, 'partner-journal.json'),
        };
        const saveCheckpoint = (key, fp) => {
          try {
            if (!fs.existsSync(fp)) return '';
            const ckRoot = path.join(ud, 'sync-checkpoints');
            const tag = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 15);
            const ckDir = path.join(ckRoot, tag);
            fs.mkdirSync(ckDir, { recursive: true });
            const dest = path.join(ckDir, `${key}.json`);
            fs.copyFileSync(fp, dest);
            // Keep latest 10 checkpoint folders
            const dirs = fs.readdirSync(ckRoot).sort();
            while (dirs.length > 10) {
              const old = dirs.shift();
              try { fs.rmSync(path.join(ckRoot, old), { recursive: true, force: true }); } catch {}
            }
            return dest;
          } catch { return ''; }
        };
        if (req.method === 'GET') {
          try {
            const uObj = new URL(req.url, 'http://127.0.0.1');
            const key = String(uObj.searchParams.get('key') || '').trim();
            const fp = DATA_MAP[key];
            if (!fp) return send(403, { ok: false, error: 'not-whitelisted' });
            if (!fs.existsSync(fp)) return send(404, { ok: false, error: 'not-found' });
            const raw = JSON.parse(fs.readFileSync(fp, 'utf8'));
            const st = fs.statSync(fp);
            // Never expose IMAP credentials from mail-parcel.json
            const safeData = key === 'parcels'
              ? { parcels: raw.parcels || [], processedUids: raw.processedUids || {}, pendingDigest: raw.pendingDigest || [], lastScanAt: raw.lastScanAt || 0 }
              : raw;
            return send(200, { ok: true, key, mtimeMs: Math.round(st.mtimeMs), data: safeData });
          } catch (err) {
            return send(500, { ok: false, error: (err && err.message) || 'read-failed' });
          }
        }
        const chunks = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => {
          try {
            const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
            const key = String(body.key || '').trim();
            const fp = DATA_MAP[key];
            if (!fp || body.data == null) return send(403, { ok: false, error: 'invalid-key-or-data' });
            const ckpt = saveCheckpoint(key, fp);
            let outObj = body.data;
            if (key === 'parcels') {
              let existing = {};
              try { if (fs.existsSync(fp)) existing = JSON.parse(fs.readFileSync(fp, 'utf8')); } catch {}
              outObj = {
                ...existing,
                parcels: Array.isArray(body.data.parcels) ? body.data.parcels : (existing.parcels || []),
                processedUids: (body.data.processedUids && typeof body.data.processedUids === 'object') ? body.data.processedUids : (existing.processedUids || {}),
                pendingDigest: Array.isArray(body.data.pendingDigest) ? body.data.pendingDigest : (existing.pendingDigest || []),
                lastScanAt: Number(body.data.lastScanAt) || existing.lastScanAt || 0,
              };
            }
            fs.mkdirSync(path.dirname(fp), { recursive: true });
            const tmp = fp + '.sync-tmp';
            fs.writeFileSync(tmp, JSON.stringify(outObj, null, 2) + '\n', 'utf8');
            fs.renameSync(tmp, fp);
            log(`lan sync-data updated key=${key} ckpt=${ckpt ? path.basename(path.dirname(ckpt)) : 'none'}`);
            return send(200, { ok: true, key, checkpoint: ckpt });
          } catch (err) {
            return send(400, { ok: false, error: (err && err.message) || 'write-failed' });
          }
        });
        return;
      }
      if (req.url === '/api/pc/desk-presence' && req.method === 'POST') {
        const expected = deriveLanPowerToken();
        const auth = String(req.headers.authorization || '');
        if (!expected || auth !== 'Bearer ' + expected) {
          return send(401, { ok: false, error: 'unauthorized' });
        }
        const chunks = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => {
          try {
            const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
            const triggered = triggerGameDailyCheck('desk_presence', { force: Boolean(body.force) });
            return send(200, { ok: true, triggered: Boolean(triggered && triggered.shouldNotify), reason: (triggered && triggered.reason) || 'notified' });
          } catch (err) {
            return send(400, { ok: false, error: (err && err.message) || 'bad-json' });
          }
        });
        return;
      }
      if (req.url === '/api/pc/game-daily/action' && req.method === 'POST') {
        const expected = deriveLanPowerToken();
        const auth = String(req.headers.authorization || '');
        if (!expected || auth !== 'Bearer ' + expected) {
          return send(401, { ok: false, error: 'unauthorized' });
        }
        const chunks = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => {
          try {
            const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
            const act = String(body.action || '').toLowerCase();
            let r = { ok: false, error: 'unknown-action' };
            if (act === 'toggle' && body.gameId) r = gameDailyTracker.toggleDone(body.gameId);
            else if (act === 'mark' && body.gameId) r = gameDailyTracker.markDone(body.gameId, { done: body.done !== false, by: body.by || 'manual' });
            else if (act === 'all_done') r = gameDailyTracker.markDone('all', { done: true, by: 'manual' });
            else if (act === 'mp' && body.gameId) r = gameDailyTracker.setMonthlyPass(body.gameId, Number(body.days) || 30, { extend: Boolean(body.extend), billingCurrency: body.billingCurrency || '' });
            else if (act === 'mp_ext' && body.gameId) r = gameDailyTracker.setMonthlyPass(body.gameId, 30, { extend: true });
            else if (act === 'bp' && body.gameId) r = gameDailyTracker.setBattlePass(body.gameId, { endsOn: body.endsOn || '', daysLeft: body.days != null ? Number(body.days) : null, purchased: body.purchased !== false, billingCurrency: body.billingCurrency || '' });
            emitGameDailyUpdateToWin();
            return send(r && r.ok ? 200 : 400, { ...r, daily: gameDailyTracker.getDailyStatus(), pass: gameDailyTracker.getPassSummary() });
          } catch (err) {
            return send(400, { ok: false, error: (err && err.message) || 'bad-json' });
          }
        });
        return;
      }
      if (req.url === '/api/pc/activity' && req.method === 'GET') {
        const expected = deriveLanPowerToken();
        const auth = String(req.headers.authorization || '');
        if (!expected || auth !== 'Bearer ' + expected) {
          return send(401, { ok: false, error: 'unauthorized' });
        }
        if (!pcNetStats.samples.length) {
          await pollPcNetAdapterStatsOnce();
          await new Promise((r) => setTimeout(r, 1200));
          await pollPcNetAdapterStatsOnce();
        }
        let idleSeconds = 0;
        try { idleSeconds = powerMonitor ? Number(powerMonitor.getSystemIdleTime()) || 0 : 0; } catch {}
        let agyBusy = false;
        let agyLastActiveAt = 0;
        try {
          if (typeof agyBridge !== 'undefined' && agyBridge) {
            if (typeof agyBridge.isBusy === 'function' && agyBridge.isBusy()) agyBusy = true;
            if (typeof agyBridge.getState === 'function') {
              const st = agyBridge.getState();
              if (st && st.activeTurn && st.activeTurn.startedAt) {
                agyBusy = true;
                agyLastActiveAt = Math.max(agyLastActiveAt, Number(st.activeTurn.startedAt) || 0);
              }
            }
            if (typeof agyBridge.getChatLog === 'function') {
              const logs = agyBridge.getChatLog(1);
              const latest = Array.isArray(logs) && logs.length ? logs[logs.length - 1] : null;
              const ts = latest ? (Number(latest.at || latest.ts) || Date.parse(latest.time || '') || 0) : 0;
              if (ts > 0) agyLastActiveAt = Math.max(agyLastActiveAt, ts);
            }
          }
          const userDataDir = app.getPath('userData');
          const busyFlagPath = path.join(userDataDir, 'agy-busy.flag');
          if (fs.existsSync(busyFlagPath)) {
            const mtime = fs.statSync(busyFlagPath).mtimeMs || 0;
            if (Date.now() - mtime < 25 * 60 * 1000) {
              agyBusy = true;
              agyLastActiveAt = Math.max(agyLastActiveAt, mtime);
            }
          }
          const agyStatePath = path.join(userDataDir, 'agy-bridge.json');
          if (fs.existsSync(agyStatePath)) {
            const mtime = fs.statSync(agyStatePath).mtimeMs || 0;
            agyLastActiveAt = Math.max(agyLastActiveAt, mtime);
          }
        } catch {}
        const agyRecentActive = agyBusy || (agyLastActiveAt > 0 && (Date.now() - agyLastActiveAt) < 20 * 60 * 1000);
        const pcUserActive = idleSeconds < 300;
        return send(200, {
          ok: true,
          host: os.hostname(),
          ...getPcNetworkActivitySnapshot(),
          idleSeconds,
          pcUserActive,
          agyBusy,
          agyLastActiveAt,
          agyRecentActive,
        });
      }
      if (req.url === '/api/pc/speak' && req.method === 'POST') {
        const expected = deriveLanPowerToken();
        const auth = String(req.headers.authorization || '');
        if (!expected || auth !== 'Bearer ' + expected) {
          return send(401, { ok: false, error: 'unauthorized' });
        }
        const chunks = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => {
          try {
            const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
            const speakText = String(body.text || '').trim();
            if (!speakText) return send(400, { ok: false, error: 'empty-text' });
            // 经由桌面大肥鱼原生管线：自动调用 BreezeBlue 外部声源 API + Live2D 口型同步 + 台式机有线 MR3 出声
            emitChatTurn(speakText);
            log(`lan speak relay ok len=${speakText.length} urgent=${Boolean(body.urgent)}`);
            return send(200, { ok: true, relayed: true, length: speakText.length });
          } catch (err) {
            return send(400, { ok: false, error: (err && err.message) || 'bad-json' });
          }
        });
        return;
      }
      if (req.url === '/api/pc/notify' && req.method === 'POST') {
        const expected = deriveLanPowerToken();
        const auth = String(req.headers.authorization || '');
        if (!expected || auth !== 'Bearer ' + expected) {
          return send(401, { ok: false, error: 'unauthorized' });
        }
        const chunks = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => {
          try {
            const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
            const title = String(body.title || '').trim();
            const msgBody = String(body.body || '').trim();
            const text = [title, msgBody].filter(Boolean).join('\n').trim();
            if (!text) return send(400, { ok: false, error: 'empty-notify' });
            emitChatTurn(text.slice(0, 420));
            log(`mac-bridge notify ok event=${body.event || 'general'} len=${text.length}`);
            return send(200, { ok: true, delivered: true });
          } catch (err) {
            return send(400, { ok: false, error: (err && err.message) || 'bad-json' });
          }
        });
        return;
      }
      if (req.url === '/api/pc/voice-switch' && req.method === 'POST') {
        const expected = deriveLanPowerToken();
        const auth = String(req.headers.authorization || '');
        if (!expected || auth !== 'Bearer ' + expected) {
          return send(401, { ok: false, error: 'unauthorized' });
        }
        const chunks = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => {
          try {
            const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
            const role = body.role === 'advisor' ? 'advisor' : 'pet';
            const voiceId = String(body.voiceId || '').trim();
            if (!voiceId) return send(400, { ok: false, error: 'missing-voiceId' });
            let cur = {};
            try { cur = JSON.parse(fs.readFileSync(VOICE_CONFIG_FILE, 'utf8')); } catch {}
            if (!cur.breeze || typeof cur.breeze !== 'object') cur.breeze = {};
            const speedNum = Number(body.speed);
            if (role === 'advisor') {
              cur.breeze.advisorVoiceId = voiceId;
              if (body.voiceName) cur.breeze.advisorVoiceName = String(body.voiceName);
              if (Number.isFinite(speedNum) && speedNum >= 0.6 && speedNum <= 2.0) cur.breeze.advisorSpeed = speedNum;
            } else {
              cur.breeze.voiceId = voiceId;
              if (body.voiceName) cur.breeze.voiceName = String(body.voiceName);
              if (Number.isFinite(speedNum) && speedNum >= 0.6 && speedNum <= 2.0) cur.breeze.speed = speedNum;
            }
            if (Array.isArray(body.voicePresets) && body.voicePresets.length) cur.breeze.voicePresets = body.voicePresets;
            if (Array.isArray(body.advisorPresets) && body.advisorPresets.length) cur.breeze.advisorPresets = body.advisorPresets;
            fs.writeFileSync(VOICE_CONFIG_FILE, JSON.stringify(cur, null, 2) + '\n', 'utf8');
            if (voiceTts && typeof voiceTts.reloadConfig === 'function') voiceTts.reloadConfig();
            log(`lan voice-switch ok role=${role} voiceId=${voiceId}`);
            if (body.testSpeak) {
              const sample = String(body.testText || (role === 'advisor'
                ? '哈基米声线已切换完成，听听看顺不顺耳？'
                : '诶嘿嘿，主人～我换好新声音啦，这样听起来有没有软乎乎的呀？')).trim();
              emitChatTurn(sample);
            }
            return send(200, { ok: true, role, voiceId, voiceName: body.voiceName || '' });
          } catch (err) {
            return send(400, { ok: false, error: (err && err.message) || 'bad-json' });
          }
        });
        return;
      }
      if (req.url === '/api/pc/agy/history' && req.method === 'GET') {
        const expected = deriveLanPowerToken();
        const auth = String(req.headers.authorization || '');
        if (!expected || auth !== 'Bearer ' + expected) {
          return send(401, { ok: false, error: 'unauthorized' });
        }
        const bridge = getAgyBridge();
        const base = (bridge && typeof bridge.getChatLog === 'function')
          ? bridge.getChatLog(80)
          : { items: [], busy: false, workState: 'idle', telegramQueueCount: 0, telegramQueueItems: [] };
        const jQueueItems = jarvisAgyQueue.map((q) => ({
          id: q.id,
          source: 'jarvis',
          prompt: String(q.displayPrompt || '').slice(0, 48),
          attachments: q.attNames || [],
          queuedAt: q.queuedAt,
        }));
        const allQueueItems = [...(base.telegramQueueItems || []), ...jQueueItems];
        return send(200, {
          ok: true,
          host: os.hostname(),
          ...base,
          queueCount: allQueueItems.length,
          queueItems: allQueueItems,
        });
      }
      if (req.url === '/api/pc/agy/queue/clear' && req.method === 'POST') {
        const expected = deriveLanPowerToken();
        const auth = String(req.headers.authorization || '');
        if (!expected || auth !== 'Bearer ' + expected) {
          return send(401, { ok: false, error: 'unauthorized' });
        }
        const cleared = jarvisAgyQueue.length;
        jarvisAgyQueue.length = 0;
        saveJarvisQueueToDisk();
        return send(200, { ok: true, cleared, queueCount: 0 });
      }
      if (req.url === '/api/pc/agy/abort' && req.method === 'POST') {
        const expected = deriveLanPowerToken();
        const auth = String(req.headers.authorization || '');
        if (!expected || auth !== 'Bearer ' + expected) {
          return send(401, { ok: false, error: 'unauthorized' });
        }
        const bridge = getAgyBridge();
        const stopped = bridge && typeof bridge.stop === 'function' ? bridge.stop() : false;
        if (bridge && typeof bridge.setLiveRunMeta === 'function') bridge.setLiveRunMeta(null);
        return send(200, { ok: true, stopped: Boolean(stopped), queueCount: jarvisAgyQueue.length });
      }
      if (req.url === '/api/pc/agy/send' && req.method === 'POST') {
        const expected = deriveLanPowerToken();
        const auth = String(req.headers.authorization || '');
        if (!expected || auth !== 'Bearer ' + expected) {
          return send(401, { ok: false, error: 'unauthorized' });
        }
        const chunks = [];
        let totalLen = 0;
        req.on('data', (c) => {
          totalLen += c.length;
          if (totalLen <= 20 * 1024 * 1024) chunks.push(c);
        });
        req.on('end', () => {
          try {
            const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
            const rawText = String(body.text || '').trim();
            const atts = Array.isArray(body.attachments) ? body.attachments : [];
            if (!rawText && !atts.length) return send(400, { ok: false, error: 'empty-text' });
            const bridge = getAgyBridge();
            if (!bridge) return send(503, { ok: false, error: 'agy-bridge-unavailable' });

            // Rule: Images/files sent from J.A.R.V.I.S. Hakimi chat go to Hakimi by default;
            // ONLY when user explicitly asks to backup/archive -> route to FishPet backup vault.
            const wantBackup = atts.length > 0 && isExplicitJarvisBackupIntent(rawText);
            if (wantBackup && typeof backupVault !== 'undefined' && backupVault && typeof backupVault.saveBuffer === 'function') {
              const savedItems = [];
              for (const a of atts.slice(0, 6)) {
                if (!a || !a.base64) continue;
                const safeName = String(a.name || 'backup.bin').replace(/[^\w.\-\u4e00-\u9fff]/g, '_').slice(0, 80);
                const mime = String(a.mime || 'application/octet-stream');
                const b64 = String(a.base64).replace(/^data:[^;]+;base64,/, '');
                const buf = Buffer.from(b64, 'base64');
                const ext = path.extname(safeName) || (mime.includes('png') ? '.png' : mime.includes('jpeg') || mime.includes('jpg') ? '.jpg' : mime.includes('pdf') ? '.pdf' : '');
                const item = backupVault.saveBuffer({
                  buffer: buf,
                  kind: mime.startsWith('image/') ? 'photo' : 'file',
                  label: rawText,
                  originalName: safeName,
                  ext,
                  mime,
                  caption: rawText,
                });
                savedItems.push(item);
              }
              const summaryLines = savedItems.map((it, idx) => `${idx + 1}. **${it.label || it.fileName}**（\`${it.fileName}\` · ${it.sizeText}${it.sensitive ? ' · 🔒敏感隔离' : ''}）`);
              const replyText = `🐟 已按你的备份指令转交大肥鱼本地备份保险箱归档（共 ${savedItems.length} 份）：\n${summaryLines.join('\n')}`;
              if (typeof bridge.appendChatLog === 'function') {
                bridge.appendChatLog({
                  source: 'jarvis-backup',
                  prompt: rawText || `[备份附件: ${savedItems.map((x) => x.fileName).join(', ')}]`,
                  reply: replyText,
                  attachments: savedItems.map((x) => x.fileName),
                  ok: true,
                });
              }
              syncHakimiMirrorToMac(bridge).catch(() => {});
              return send(200, {
                ok: true,
                routedTo: 'fishpet-backup',
                savedCount: savedItems.length,
                savedNames: savedItems.map((x) => x.fileName),
                message: `已转交大肥鱼备份保险箱（${savedItems.length} 份）`,
              });
            }

            const savedPaths = [];
            const attNames = [];
            if (atts.length) {
              const inboxDir = path.join(os.tmpdir(), 'fishpet-agy-inbox');
              fs.mkdirSync(inboxDir, { recursive: true });
              for (const a of atts.slice(0, 4)) {
                if (!a || !a.base64) continue;
                const safeName = String(a.name || 'upload.bin').replace(/[^\w.\-\u4e00-\u9fff]/g, '_').slice(0, 80);
                const fullPath = path.join(inboxDir, `${Date.now()}-${safeName}`);
                const b64 = String(a.base64).replace(/^data:[^;]+;base64,/, '');
                fs.writeFileSync(fullPath, Buffer.from(b64, 'base64'));
                savedPaths.push(fullPath);
                attNames.push(safeName);
              }
            }

            let promptForAgy = rawText;
            if (savedPaths.length === 1) {
              promptForAgy = `[主人通过 J.A.R.V.I.S. 网页端发来一份图片/附件，已临时保存在本机路径：${savedPaths[0]}，请先用 read_file 查看内容再结合主人的附言回复]${rawText ? '\n主人附言：' + rawText : ''}`;
            } else if (savedPaths.length > 1) {
              promptForAgy = `[主人通过 J.A.R.V.I.S. 网页端组团发来共 ${savedPaths.length} 份图片/附件，已全部临时保存在以下本机路径，请并行用 read_file 一次性读取全部文件并统一分析回复]\n${savedPaths.map((p, i) => `${i + 1}. ${p}`).join('\n')}${rawText ? '\n主人附言：' + rawText : ''}`;
            }

            const job = {
              id: 'jarvis_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 5),
              promptForAgy,
              displayPrompt: rawText || `[附件: ${attNames.join(', ')}]`,
              attNames,
              includeContext: Boolean(body.includeContext),
              queuedAt: Date.now(),
            };

            if (typeof bridge.onRunIdle === 'function' && !bridge.__jarvisQueueHooked) {
              bridge.__jarvisQueueHooked = true;
              bridge.onRunIdle(() => setTimeout(() => drainJarvisAgyQueue(), 200));
            }

            if (bridge.isBusy() || jarvisAgyQueue.length > 0) {
              if (jarvisAgyQueue.length >= 12) jarvisAgyQueue.shift();
              jarvisAgyQueue.push(job);
              saveJarvisQueueToDisk();
              const qPos = jarvisAgyQueue.length;
              return send(200, {
                ok: true,
                accepted: true,
                queued: true,
                runId: job.id,
                queuePosition: qPos,
                queueCount: qPos,
              });
            }

            send(200, { ok: true, accepted: true, queued: false, runId: job.id, queueCount: 0 });
            executeJarvisAgyJob(bridge, job);
          } catch (err) {
            return send(400, { ok: false, error: (err && err.message) || 'bad-json' });
          }
        });
        return;
      }
      if (req.url === '/api/pc/theater' && req.method === 'GET') {
        const expected = deriveLanPowerToken();
        const auth = String(req.headers.authorization || '');
        if (!expected || auth !== 'Bearer ' + expected) {
          return send(401, { ok: false, error: 'unauthorized' });
        }
        return send(200, { ok: true, theater: voiceTheater ? voiceTheater.getStatus() : null });
      }
      if (req.url === '/api/pc/theater' && req.method === 'POST') {
        const expected = deriveLanPowerToken();
        const auth = String(req.headers.authorization || '');
        if (!expected || auth !== 'Bearer ' + expected) {
          return send(401, { ok: false, error: 'unauthorized' });
        }
        const chunks = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => {
          try {
            const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
            const action = String(body.action || 'status').toLowerCase();
            if (action === 'config' && voiceTheater) {
              return send(200, { ok: true, theater: voiceTheater.updateConfig(body.patch || {}) });
            }
            if (action === 'test' && voiceTheater) {
              nextTheaterForceRequest = { eventId: String(body.eventId || ''), at: Date.now() };
              emitChatTurn(String(body.text || '主人，今天记得按时喝水休息哦～'));
              return send(200, { ok: true, triggered: true, eventId: String(body.eventId || ''), theater: voiceTheater.getStatus() });
            }
            return send(200, { ok: true, theater: voiceTheater ? voiceTheater.getStatus() : null });
          } catch (err) {
            return send(400, { ok: false, error: (err && err.message) || 'bad-json' });
          }
        });
        return;
      }
      if (req.url === '/api/pc/screen' && req.method === 'GET') {
        const expected = deriveLanPowerToken();
        const auth = String(req.headers.authorization || '');
        if (!expected || auth !== 'Bearer ' + expected) {
          return send(401, { ok: false, error: 'unauthorized' });
        }
        (async () => {
          try {
            const gate = await isDshScreenAllowed();
            if (!gate.ok) return send(403, { ok: false, error: gate.message || 'screen-disabled' });
            const frame = await captureDisplayForAgent({ maxWidth: 1600, maxHeight: 1000, quality: 82 });
            if (!frame || !frame.data) return send(500, { ok: false, error: 'capture-empty' });
            res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': frame.data.length });
            res.end(frame.data);
          } catch (err) {
            send(500, { ok: false, error: (err && err.message) || 'capture-failed' });
          }
        })();
        return;
      }
      if (req.url === '/api/pc/power' && req.method === 'POST') {
        const expected = deriveLanPowerToken();
        const auth = String(req.headers.authorization || '');
        if (!expected || auth !== 'Bearer ' + expected) {
          return send(401, { ok: false, error: 'unauthorized' });
        }
        const chunks = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => {
          try {
            const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
            const act = String(body.action || '').toLowerCase();
            if (!['sleep', 'shutdown', 'reboot', 'lock', 'display_off'].includes(act)) {
              return send(400, { ok: false, error: 'invalid-action' });
            }
            const def = POWER_ACTIONS[act];
            send(200, { ok: true, action: act, tip: def.tip });
            setTimeout(() => { try { executePowerAction(act); } catch {} }, 600);
          } catch (err) {
            send(400, { ok: false, error: (err && err.message) || 'bad-json' });
          }
        });
        return;
      }
      if (req.url && req.url.startsWith('/api/pc/kabu/')) {
        const expected = deriveLanPowerToken();
        const auth = String(req.headers.authorization || '');
        if (!expected || auth !== 'Bearer ' + expected) {
          return send(401, { ok: false, error: 'unauthorized' });
        }
        if (typeof kabuGateway === 'undefined' || !kabuGateway) {
          return send(503, { ok: false, error: 'kabu-gateway-unavailable' });
        }
        const parsedUrl = new URL(req.url, 'http://127.0.0.1');
        const pName = parsedUrl.pathname;
        if (pName === '/api/pc/kabu/dashboard' && req.method === 'GET') {
          const env = parsedUrl.searchParams.get('env') === 'sim' ? 'sim' : 'live';
          kabuGateway.fetchDashboard(env)
            .then((d) => send(200, d))
            .catch((e) => send(500, { ok: false, error: (e && e.message) || String(e) }));
          return;
        }
        if (pName === '/api/pc/kabu/board' && req.method === 'GET') {
          const sym = parsedUrl.searchParams.get('symbol') || '1346';
          const env = parsedUrl.searchParams.get('env') === 'sim' ? 'sim' : 'live';
          kabuGateway.fetchBoard(sym, env)
            .then((d) => send(d.ok ? 200 : 400, d))
            .catch((e) => send(500, { ok: false, error: (e && e.message) || String(e) }));
          return;
        }
        if (pName === '/api/pc/kabu/advisor' && req.method === 'GET') {
          if (typeof kabuAdvisor === 'undefined' || !kabuAdvisor) return send(503, { ok: false, error: 'kabu-advisor-unavailable' });
          return send(200, kabuAdvisor.getState());
        }
        if (pName === '/api/pc/kabu/guards' && req.method === 'GET') {
          const force = parsedUrl.searchParams.get('fresh') === '1';
          buildDesktopPortfolioGuardSnapshot(force)
            .then((d) => send(200, { ok: true, ...d }))
            .catch((e) => send(500, { ok: false, error: (e && e.message) || String(e) }));
          return;
        }
        if (req.method === 'POST') {
          const chunks = [];
          req.on('data', (c) => chunks.push(c));
          req.on('end', async () => {
            try {
              const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
              if (pName === '/api/pc/kabu/guards/add') {
                const r = profitGuard.addRule(body || {});
                const snap = await buildDesktopPortfolioGuardSnapshot(false);
                return send(r && r.ok ? 200 : 400, { ...r, ...snap });
              }
              if (pName === '/api/pc/kabu/guards/action') {
                const act = String((body && body.action) || '').toLowerCase();
                const id = body && body.id;
                let r = { ok: false, error: 'unsupported-action' };
                if (act === 'rearm') r = profitGuard.rearmRule(id);
                else if (act === 'pause') r = profitGuard.pauseRule(id);
                else if (act === 'del') r = profitGuard.removeRule(id);
                else if (act === 'update') r = profitGuard.updateRule(id, (body && body.patch) || body || {});
                else if (act === 'test') {
                  const ev = profitGuard.buildTestAlert(id);
                  if (ev) await dispatchProfitGuardSellAlert(ev);
                  r = { ok: Boolean(ev) };
                }
                const snap = await buildDesktopPortfolioGuardSnapshot(false);
                return send(r && r.ok ? 200 : 400, { ...r, ...snap });
              }
              if (pName === '/api/pc/kabu/advisor/scan') {
                if (typeof kabuAdvisor === 'undefined' || !kabuAdvisor) return send(503, { ok: false, error: 'kabu-advisor-unavailable' });
                const r = await kabuAdvisor.runScan({ env: body && body.env === 'sim' ? 'sim' : 'live', manual: true, includeDrill: true });
                return send(r && r.ok ? 200 : 400, r);
              }
              if (pName === '/api/pc/kabu/advisor/config') {
                if (typeof kabuAdvisor === 'undefined' || !kabuAdvisor) return send(503, { ok: false, error: 'kabu-advisor-unavailable' });
                return send(200, kabuAdvisor.updateConfig(body || {}));
              }
              if (pName === '/api/pc/kabu/advisor/dismiss') {
                if (typeof kabuAdvisor === 'undefined' || !kabuAdvisor) return send(503, { ok: false, error: 'kabu-advisor-unavailable' });
                return send(200, kabuAdvisor.dismissAdvice(body || {}));
              }
              if (pName === '/api/pc/kabu/advisor/draft') {
                if (typeof kabuAdvisor === 'undefined' || !kabuAdvisor) return send(503, { ok: false, error: 'kabu-advisor-unavailable' });
                const r = kabuAdvisor.createDraftFromAdvice(body || {});
                return send(r && r.ok ? 200 : 400, r);
              }
              if (pName === '/api/pc/kabu/proposal') {
                const res = kabuGateway.createOrderProposal(body || {});
                return send(res.ok ? 200 : 400, { ...res, proposals: kabuGateway.getPendingProposals() });
              }
              if (pName === '/api/pc/kabu/confirm') {
                const res = await kabuGateway.confirmAndSendOrder(body && body.token);
                return send(res.ok ? 200 : 400, { ...res, proposals: kabuGateway.getPendingProposals() });
              }
              if (pName === '/api/pc/kabu/cancel') {
                const res = kabuGateway.cancelProposal(body && body.token);
                return send(res.ok ? 200 : 400, { ...res, proposals: kabuGateway.getPendingProposals() });
              }
              if (pName === '/api/pc/kabu/control') {
                const act = String((body && body.action) || '').toLowerCase();
                if (act === 'freeze') return send(200, await kabuGateway.emergencyStop());
                if (act === 'unfreeze') return send(200, kabuGateway.unfreeze());
                if (act === 'minimize_native') return send(200, await minimizeNativeKabuStation());
                if (act === 'show_native') return send(200, await showNativeKabuStation());
                if (act === 'open_desktop') return send(200, openKabuDeskWindow());
                return send(400, { ok: false, error: 'unsupported-control-action' });
              }
              return send(404, { ok: false, error: 'kabu-endpoint-not-found' });
            } catch (err) {
              return send(400, { ok: false, error: (err && err.message) || 'bad-json' });
            }
          });
          return;
        }
      }
      send(404, { ok: false, error: 'not-found' });
    });
    lanPowerServer.on('error', (err) => {
      log('lan power bridge err: ' + ((err && err.message) || err));
    });
    lanPowerServer.listen(port, '0.0.0.0', () => {
      log('lan power bridge listening on 0.0.0.0:' + port);
      loadJarvisQueueFromDisk();
    });
  } catch (err) {
    log('lan power bridge init err: ' + ((err && err.message) || err));
  }
}
let pendingPowerAction = null;
let pendingPowerAt = 0;

function matchPowerAction(text) {
  const s = String(text || '').trim().replace(/[！!。？?～~\s]+$/, '');
  if (/^(?:执行)?关机(?:指令)?$/.test(s)) return 'shutdown';
  if (/^(?:执行)?重启(?:电脑|指令)?$/.test(s)) return 'reboot';
  if (/^(?:执行)?注销(?:指令)?$/.test(s)) return 'logoff';
  if (/^(?:执行)?(?:睡眠|休眠)(?:电脑|指令)?$/.test(s)) return 'sleep';
  if (/^(?:执行)?锁屏(?:指令)?$/.test(s)) return 'lock';
  if (/^(?:执行)?(?:息屏|关屏幕|关闭显示器)(?:指令)?$/.test(s)) return 'display_off';
  return '';
}

function executePowerAction(action) {
  const def = POWER_ACTIONS[action];
  if (!def) return false;
  pendingPowerAction = null;
  try {
    if (action === 'lock') {
      execFile('rundll32.exe', ['user32.dll,LockWorkStation'], { windowsHide: true });
    } else if (action === 'display_off') {
      execFile('powershell.exe', [
        '-NoProfile', '-WindowStyle', 'Hidden', '-Command',
        'Add-Type -TypeDefinition \'using System; using System.Runtime.InteropServices; public class FishPetDispOff { [DllImport("user32.dll", CharSet=CharSet.Auto)] public static extern IntPtr SendMessageTimeout(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam, uint fuFlags, uint uTimeout, out IntPtr lpdwResult); }\'; $r=[IntPtr]::Zero; [FishPetDispOff]::SendMessageTimeout([IntPtr]0xFFFF, 0x0112, [IntPtr]0xF170, [IntPtr]2, 2, 1000, [ref]$r) | Out-Null',
      ], { windowsHide: true });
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

// Startup greeting: report the current time + health-aware greeting once per launch.
async function startupGreeting() {
  try {
    const now = new Date();
    const hour = now.getHours();
    const time = String(hour).padStart(2, '0') + ':' + String(now.getMinutes()).padStart(2, '0');
    let hc = null;
    try {
      hc = await fetchMacHubHealthContext({ forceFresh: false, ttlMs: 180_000 });
    } catch {}
    let greeting;
    if (hour < 5) {
      if (hc && hc.justWokeUp) {
        const hrs = hc.sleepHours != null ? `刚睡满 ${hc.sleepHours} 小时` : '刚睡饱';
        greeting = `${hrs}充完电醒来精力满满嘛～`;
      } else if (hc && hc.isSleepDeprived) {
        greeting = '看体征有点缺觉啦，忙完这阵早点歇着哦～';
      } else {
        greeting = '这么晚了还没睡呀……';
      }
    } else if (hour < 11) {
      if (hc && hc.isFreshRecovery) greeting = '早上好～昨晚恢复得不错呀，';
      else if (hc && hc.isSleepDeprived) greeting = '早上好～昨晚睡得偏少，今天别太拼啦，';
      else greeting = '早上好～';
    } else if (hour < 14) {
      greeting = (hc && hc.justWokeUp) ? '中午好～刚睡醒状态不错呀，' : '中午好～';
    } else if (hour < 18) {
      greeting = (hc && hc.justWokeUp) ? '下午好～刚睡饱醒来啦，' : '下午好～';
    } else if (hour < 22) {
      greeting = '晚上好～';
    } else {
      if (hc && hc.justWokeUp) {
        const hrs = hc.sleepHours != null ? `刚睡了 ${hc.sleepHours} 小时` : '刚睡饱';
        greeting = `${hrs}醒来精力充沛呀～`;
      } else if (hc && hc.isSleepDeprived) {
        greeting = '夜深了也有点缺觉啦，早点休息哦～';
      } else {
        greeting = '夜深了，注意休息～';
      }
    }
    emitChatTurn('现在是 ' + time + '，' + greeting + getPetName() + '上线啦。');
    log('startup greeting at ' + time + (hc ? ` (justWokeUp=${Boolean(hc.justWokeUp)} sleep=${hc.sleepHours}h)` : ''));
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

// 联想思维大脑（优先走本机 DeepSeek 额度，低余额/故障自动回退免费 GLM）：
// 1) 每轮聊天后动态刷新底部 3 枚快捷联想气泡；
// 2) 本地 0-Token 动作（扫邮箱、查快递、记账、改日历、查盯梢/持仓等）完成后自动联想下一步建议与快捷按钮。
const associativeBrain = createAssociativeBrain({
  aiService,
  getPetName: () => (typeof getPetName === 'function' ? getPetName() : '大肥鱼'),
  getCapabilities: () => 'Apple iCloud日历增删改、持久化提醒与每日强提醒、Gmail/IMAP邮箱归档与自动抓单、日本快递双路追踪与置き配识图、MUFG/SMBC双银行记账与PDF平账、股票外汇行情与持仓锁盈哨兵、海外商品盯梢、Google Maps精确到达路线规划、二游更新日历、天气与联网速查',
  onSuggestions: (chips) => {
    try {
      sendAgentEvent({ kind: 'chat_suggestions', channel: 'chat', suggestions: chips });
    } catch {}
  },
  log: (line) => log(line),
});

const assocTelegramPrompts = new Map(); // token -> { chatId, text, at }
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

const recentLocalActions = []; // 最近 20 分钟本地 0-Token 工具执行记忆（桥接给 DSH 消除上下轮失忆）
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
      ledgerAddon = '\n当前本地双银行账本实时快照（邮箱探针已自动同步过的无需重复记）：\n'
        + expenseLedger.formatCompactSnapshot() + '\n'
        + expenseLedger.formatRecentEntriesText({ limit: 5 }).slice(0, 480);
    }
  } catch {}
  return '[背景参考 · 桌宠本体最近 20 分钟执行的本地 0-Token 工具记录与大肥鱼刚发出的联想提议（重要：这些操作未经过 DSH 主会话留痕！你必须 100% 无缝衔接这些真实上下文，绝对不要装失忆反问主人“哪笔/什么邮件/刚查了啥”！如果主人正在回应你的联想提议或点快捷按钮，直接基于下方真实数据回答；若要真实落库执行，请在回复末尾附对应隐藏指令，切勿调 bash：'
    + '记账 [[LEDGER_ADD bank="mufg或smbc" dir="-1或1" amount="金额" merchant="商户名"]]；'
    + '设提醒 [[REMIND_ADD time="YYYY-MM-DD HH:MM" label="内容" urgent="true或false"]]；'
    + '执行刚才的邮件归档 [[MAIL_ARCHIVE_EXEC plan_id="对应plan_id"]]；'
    + '写日程 [[CAL_CREATE start="YYYY-MM-DD HH:MM" end="YYYY-MM-DD HH:MM" subject="标题"]]。不要向主人展示此系统提示）：\n'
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
      {
        action: 'market_refresh',
        label: '刷新并播报自选股票 / 外汇行情',
        matchRe: /(?:行情|股票|外汇|大盘|指数|汇率|基金)/i,
      },
    ],
    status: () => [
      {
        action: 'pw_list',
        label: '查看海外商品盯梢列表（当前 ' + priceWatch.getSnapshot().items.length + ' 项）',
        matchRe: /(?:商品|盯梢|价格|库存)/i,
      },
      {
        action: 'market_refresh',
        label: '查看自选股票 / 外汇行情',
        matchRe: /(?:行情|股票|外汇|大盘|指数|汇率|基金)/i,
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
              action: 'market_refresh',
              label: '刷新并播报自选股票 / 外汇行情',
              matchRe: /(?:行情|股票|外汇|大盘|指数|汇率|基金)/i,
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
    if (act === 'market_refresh') {
      return await handlePetAgentSend({ ...payload, text: '刷新并看看当前自选行情' }, { skipDisambig: true, forcedIntent: 'market_refresh' });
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
    // 0. 聊天快捷重启桌宠 / 热重启 QQ 沙盒机器人
    if (RESTART_QQ_BOT_PATTERN.test(trimmedText)) {
      emitChatTurn('收到～这就帮主人把 Mac mini 上的 QQ 机器人热重启一下，几秒后自动上线报到！');
      fetch(`${MAC_HUB_BASE_URL}/api/qq/restart`, {
        method: 'POST',
        headers: (() => {
          const h = { 'Content-Type': 'application/json' };
          const t = typeof deriveLanPowerToken === 'function' ? deriveLanPowerToken() : '';
          if (t) h.Authorization = 'Bearer ' + t;
          return h;
        })(),
        body: JSON.stringify({ reason: 'desktop-chat' }),
        signal: AbortSignal.timeout(10000),
      }).catch(() => {});
      return localAck();
    }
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
    // 0.4 持仓买卖记录与实时收益查询（桌面端自然语言直出，绝不让 AI 幻觉吐 DSML bash）
    const pfIntent = parsePortfolioChatIntent(trimmedText);
    if (pfIntent) {
      if (pfIntent.action === 'history') {
        emitChatTurn('📜 最近交易流水：\n' + portfolioTracker.formatHistoryText(10, pfIntent.query));
        return localAck();
      }
      if (pfIntent.action === 'remove') {
        const r = portfolioTracker.removeTrade(pfIntent.target);
        emitChatTurn(
          r.ok
            ? `好哒，已撤销交易记录：${r.removed.name}（${r.removed.symbol}）${r.removed.qty}${r.removed.unit} @ ${r.removed.price}`
            : (r.error || '没找到对应的交易记录哦～')
        );
        return localAck();
      }
      if (pfIntent.action === 'trade') {
        const rec = portfolioTracker.recordTrade({
          side: pfIntent.side,
          symbol: pfIntent.query,
          price: pfIntent.price,
          qty: pfIntent.qty,
          unit: pfIntent.unit,
          at: pfIntent.at,
          source: 'desktop-chat',
        });
        if (!rec.ok) {
          emitChatTurn('记录持仓失败了：' + (rec.error || '请确认标的、单价和数量'));
          return localAck();
        }
        const verb = rec.trade.side === 'sell' ? '卖出' : '购入';
        (async () => {
          const qInfo = await portfolioTracker.ensureLiveQuotes({ forceFresh: true, symbolFilter: rec.trade.symbol });
          const rep = portfolioTracker.computeReport({ quotesMap: qInfo.map, jpyCnyRate: qInfo.jpyCnyRate, symbolFilter: rec.trade.symbol });
          emitChatTurn(`记好啦～已记录${verb} ${rec.trade.name}（${rec.trade.symbol}）${rec.trade.qty}${rec.trade.unit} @ ${rec.trade.price}：\n\n` + portfolioTracker.formatSummaryText(rep));
        })().catch(() => {
          emitChatTurn(`记好啦～已记录${verb} ${rec.trade.name}（${rec.trade.symbol}）${rec.trade.qty}${rec.trade.unit} @ ${rec.trade.price}！`);
        });
        return localAck();
      }
      if (pfIntent.action === 'summary') {
        (async () => {
          const qInfo = await portfolioTracker.ensureLiveQuotes({ forceFresh: true, symbolFilter: pfIntent.query });
          const rep = portfolioTracker.computeReport({ quotesMap: qInfo.map, jpyCnyRate: qInfo.jpyCnyRate, symbolFilter: pfIntent.query });
          const outText = '💰 持仓与实时收益：\n\n' + portfolioTracker.formatSummaryText(rep);
          emitChatTurn(outText);
          triggerPostActionAssociation({ actionKind: 'portfolio_summary', userText: trimmedText, resultText: outText });
        })().catch((e) => emitChatTurn('拉取实时持仓收益出错了：' + ((e && e.message) || '网络异常')));
        return localAck();
      }
    }

    const grdIntent = parseGuardChatIntent(trimmedText);
    if (grdIntent) {
      if (grdIntent.action === 'list') {
        emitChatTurn('🛡 当前锁盈抛售哨兵：\n\n' + profitGuard.formatListText());
        return localAck();
      }
      if (grdIntent.action === 'remove') {
        const r = profitGuard.removeRule(grdIntent.query);
        emitChatTurn(r.ok ? `好哒，已移除 ${r.removed.name} 的锁盈哨兵～` : `没找到对应的锁盈哨兵：${r.error || ''}`);
        return localAck();
      }
      if (grdIntent.action === 'pause') {
        const r = profitGuard.pauseRule(grdIntent.query);
        emitChatTurn(r.ok ? `已暂停 ${r.rule.name} 的锁盈哨兵，想恢复时跟我说重新布防就行～` : `暂停失败：${r.error || ''}`);
        return localAck();
      }
      if (grdIntent.action === 'rearm') {
        const r = profitGuard.rearmRule(grdIntent.query);
        emitChatTurn(r.ok ? `好哒，已重新布防 ${r.rule.name} 的锁盈哨兵啦！` : `重新布防失败：${r.error || ''}`);
        return localAck();
      }
      if (grdIntent.action === 'add') {
        const r = profitGuard.addRule(grdIntent);
        if (!r.ok) {
          emitChatTurn('设置锁盈哨兵失败：' + (r.error || '参数无效'));
        } else {
          const rule = r.rule;
          const floor = profitGuard.computeEffectiveFloor(rule);
          const modeLabel = rule.mode === 'trailing' ? '追踪止盈' : '固定锁盈';
          const bufTip = r.autoBuffered ? '（已自动预留防抖缓冲，防微震误卖）' : '';
          emitChatTurn(`🛡 设好啦！已为 ${rule.name}（${rule.symbol}）开启「${modeLabel}」：达到 ${formatGuardMetric(rule.armValue, rule.metricType, rule.currency)} 上膛，跌破 ${formatGuardMetric(floor, rule.metricType, rule.currency)} 触发三联抛售警报${bufTip}！`);
        }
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
          const outText = '🛍 复查完成！当前状态：\n' + priceWatch.formatBriefText();
          emitChatTurn(outText);
          triggerPostActionAssociation({ actionKind: 'price_watch_refresh', userText: trimmedText, resultText: outText });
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
    // -1.25 MUFG / SMBC 双银行记账、残高更新、商户退款核查（0 Token 本地直出）
    const ldgIntent = parseExpenseLedgerChatIntent(trimmedText);
    if (ldgIntent && typeof expenseLedger !== 'undefined' && expenseLedger) {
      if (ldgIntent.action === 'set_balance') {
        const r = expenseLedger.setBalance(ldgIntent.bank, ldgIntent.amount, '桌面口语更新残高');
        const diffNote = r.diff != null ? `（较上次 ${r.diff >= 0 ? '+' : '-'}¥${Math.abs(r.diff).toLocaleString()}）` : '';
        emitChatTurn(r.ok ? `✅ 记好啦！${r.label} 残高已更新为 ¥${r.balance.toLocaleString()}${diffNote}\n${expenseLedger.formatCompactSnapshot()}` : `⚠️ ${r.error}`);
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
    // -1.2 Gmail 邮箱整理归档 + 快递追踪双路自然口语入口
    const mpIntent = parseMailParcelChatIntent(trimmedText);
    if (mpIntent && typeof mailParcel !== 'undefined' && mailParcel) {
      if (mpIntent.domain === 'parcel' && mpIntent.action === 'done') {
        const r = mailParcel.markParcelDone(mpIntent.query, true);
        emitChatTurn(r.ok ? `✅ 已标记签收完成：${r.parcel.itemName}（${r.parcel.trackingNo}）` : '⚠️ 没找到对应的在途快递，先说「看看快递」确认序号吧～');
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
          if (r.duplicate) {
            // 重复录入已通过 onAlert 触发大肥鱼口癖语音吐槽，此处补充文字回执即可
            return;
          }
          emitChatTurn('✅ 已手动加入快递追踪卡片：\n' + mailParcel.formatParcelLine(r.parcel));
        })().catch((e) => emitChatTurn('录入快递出错：' + ((e && e.message) || '异常')));
        return localAck();
      }
      if (mpIntent.domain === 'mail') {
        if (mpIntent.action === 'digest') {
          const r = mailParcel.flushMailDigestNow({ slotLabel: '手动提前汇报', emitAlert: false, clearQueue: true });
          emitChatTurn(r.text);
          triggerPostActionAssociation({ actionKind: 'mail_digest', userText: trimmedText, resultText: r.text });
          return localAck();
        }
        if (!mailParcel.isGmailConfigured()) {
          emitChatTurn('✉️ 还没配置 Gmail 应用专用密码哦～请在右上角设置面板的「快递追踪 × Gmail 管家」里填一下邮箱和 16 位应用专用密码，或发 /mail_setup <邮箱> <密码>！');
          return localAck();
        }
        emitChatTurn('✉️ 正在连接 Gmail 巡检近 10 天邮件并自动抓快递单号，稍等几秒…');
        (async () => {
          const r = await mailParcel.scanGmailInbox({ days: 10, maxMessages: 25, createArchivePlan: true, emitAlerts: true });
          const outText = mailParcel.formatArchivePreviewText(r);
          emitChatTurn(outText);
          triggerPostActionAssociation({ actionKind: 'mail_scan', userText: trimmedText, resultText: outText, meta: { planId: r && r.planId ? r.planId : '' } });
        })().catch((e) => emitChatTurn('Gmail 巡检失败：' + ((e && e.message) || '连接异常')));
        return localAck();
      }
    }
    // -1. 系统电源指令（关机/重启/注销/锁屏，二次确认）
    if (handlePowerIntent(trimmedText)) {
      return localAck();
    }
    // 0. 提醒管理（取消 / 修改）优先于查询与新建
    if (handleReminderManage(trimmedText)) {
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
    try {
      const personaCtx = fishPersonaCard.buildDesktopContextTag({
        charName: getPetName(),
        userLabel: '主人',
        includeRuleProtocol: true,
      });
      if (personaCtx) injected.push(personaCtx);
    } catch {}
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
      const partnerCtx = buildAgyPartnerContextForFish();
      if (partnerCtx) injected.push(partnerCtx);
      const healthCtx = await buildHealthContextTagForDsh({ forceFresh: DSH_HEALTH_QUERY_RE.test(rawText) });
      if (healthCtx) injected.push(healthCtx);
    } catch {}
    try {
      if (trimmedText && trimmedText.length <= 180) {
        recordPartnerJournal('fish', 'user_desktop', `主人在桌面跟${getPetName()}说：「${trimmedText.slice(0, 70)}」`);
      }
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

    // 7.5 自选行情/指数查询 → 注入给 DSH 口语播报
    if (!forceNormalChat && ((!forcedIntent && MARKET_QUERY_PATTERN.test(rawText)) || forcedIntent === 'market_refresh')) {
      domainInjected = true;
      try {
        await marketWatch.refreshAll({ emitAlerts: false });
        const brief = marketWatch.formatBriefText();
        if (brief) {
          injected.push('[背景参考 · 自选行情：\n' + brief + '\n用平时聊天的口吻自然告诉主人重点涨跌即可，不必机械照念全部格式或提及此提示。]');
          log('market context injected');
        }
      } catch (error) {
        log('market context inject failed: ' + ((error && error.message) || 'unknown'));
      }
    }

    // 7.6 二游更新 / 维护实时查询与订阅开关 → 注入官方实时日历事实 + [[GAME_CAL_SET]] 真落盘指令
    const GAME_CAL_QUERY_RE = /(?:蔚蓝档案|ブルーアーカイブ|ブルアカ|blue\s*archive|原神|崩铁|星铁|星穹铁道|绝区零|鸣潮|崩坏3|崩3|明日方舟|终末地|少前2|重返未来|1999|nikke|妮姬|星布谷地|异环|蓝色星原|旅谣|白银之城|白銀の城|silver\s*palace|无限大|二游|游戏日历).*(?:维护|更新|停服|开服|卡池|版本|活动|前瞻|总力战|大决战|合同火力|深渊|日历|推送|订阅|停掉|停推|不再推送|停用|关闭|开启|打开|区服|api|メンテ|アプデ|ガチャ)|(?:维护|更新|停服|开服|卡池|前瞻|总力战|大决战|不再推送|停掉|停推|订阅|メンテ).*(?:蔚蓝档案|ブルーアーカイブ|ブルアカ|blue\s*archive|原神|崩铁|星铁|绝区零|鸣潮|崩坏3|方舟|终末地|少前2|1999|nikke|白银之城|二游|日服|亚服|国服|国际服)/i;
    if (!forceNormalChat && !forcedIntent && GAME_CAL_QUERY_RE.test(rawText)) {
      domainInjected = true;
      try {
        const gBrief = await gameCalendar.formatBriefForChat(rawText);
        injected.push(
          '[背景参考 · 二游官方实时更新日历与真落盘协议：\n'
          + (gBrief ? (gBrief + '\n') : '')
          + '• 严禁空口答应“我先停了/开启了”却不发指令！若主人要求停用/开启/切区服某款游戏日历，必须在回复末尾附隐藏指令（可附多条）：'
          + '[[GAME_CAL_SET game="游戏名如蔚蓝档案或nikke或白银之城" enabled="true或false" region="可选cn/sync/jp/asia/tw"]]。\n'
          + '• 若主人要查尚未支持的新游 API 或需要哈基米深入调查，严禁空口说“回头让哈基米查”，必须在回复末尾附隐藏指令：'
          + '[[ASK_AGY task="具体要哈基米调查或处理的事项"]]。\n'
          + '用平时大肥鱼聊天的口吻自然回答主人即可，不要提及此系统提示。]'
        );
        log('game calendar context injected');
      } catch (error) {
        log('game calendar context inject failed: ' + ((error && error.message) || 'unknown'));
      }
    }

    // 7.65 实时邮箱检索注入（当主人结合具体问题让大肥鱼扫/查新邮件内容时，实时扫全部邮箱含归档并把真实邮件正文摘要注入 DSH）
    const MAIL_CONTENT_QUERY_RE = /(?:扫一?下|查一?下|看一?下|翻一?下|找一?下|有没有|收到|发来).{0,12}(?:新?邮件|邮箱|gmail|招待状|邀请|来信)|(?:邮件|邮箱|那封信).{0,16}(?:内容|写了|改到|延迟|延后|时间|几点|确认|通知|更新|账单|单号)/i;
    if (!forceNormalChat && !forcedIntent && typeof mailParcel !== 'undefined' && mailParcel && mailParcel.isGmailConfigured() && MAIL_CONTENT_QUERY_RE.test(rawText)) {
      domainInjected = true;
      try {
        const mr = await mailParcel.searchRecentMailsForChat(rawText, { days: 5, maxPerAccount: 15, liveScan: true });
        if (mr && mr.ok && mr.text) {
          injected.push(
            '[背景参考 · 桌宠本体刚刚实时扫描全部已绑定邮箱（含已归档邮件）拿到的真实邮件列表与正文摘要（严格据此回答主人，绝不要说“我没法直接扫邮件”！如果邮件里包含新的预约/访问时间更新且主人想同步改日历，请直接在回复末尾附 [[CAL_UPDATE ...]] 或 [[CAL_CREATE ...]] 隐藏标签，切勿调 bash，也不要提及此提示）：\n'
            + mr.text + '\n]'
          );
          if (calendar.appleCaldav && typeof calendar.appleCaldav.canWrite === 'function' && calendar.appleCaldav.canWrite()) {
            const known = await ensureKnownIcloudEvents().catch(() => []);
            if (known.length) {
              const idxLines = known.slice(0, 6).map((e, i) => `#${i + 1} ${e.start}「${e.subject}」(${e.feedName || 'iCloud'})`).join('；');
              injected.push('[背景参考 · 当前 iCloud 日程列表（需要同步改时间时直接输出 [[CAL_UPDATE idx=编号 start="YYYY-MM-DD HH:MM" end="YYYY-MM-DD HH:MM" subject="标题"]]）：' + idxLines + '。不要提及此提示。]');
            }
          }
          if (/(?:提醒|闹钟|日程|时间|对不对|推迟|延后|提前|改到)/.test(rawText)) {
            const upRems = reminderCenter.listUpcoming().slice(0, 8);
            const remLines = upRems.length
              ? upRems.map((r, i) => `${i + 1}. ${formatReminderWhen(r)}「${r.label}」`).join('；')
              : '当前本机无待触发的本地提醒';
            injected.push('[背景参考 · 当前本机待触发提醒列表（用于与刚扫出的邮件时间逐条核对；如需补设本机提醒可附 [[REMIND_ADD time="YYYY-MM-DD HH:MM" label="内容" urgent="false"]]）：' + remLines + '。不要提及此提示。]');
          }
          log(`mail chat-context injected count=${mr.count} matched=${mr.matchedCount}`);
        }
      } catch (err) {
        log('mail chat-context inject failed: ' + ((err && err.message) || err));
      }
    }

    // 7.66 双银行记账与消费上下文注入（桌面端同步补齐，绝不让大模型编造 MUFG/SMBC 残高或交易）
    if (!forceNormalChat && !forcedIntent && typeof expenseLedger !== 'undefined' && expenseLedger && /(?:mufg|ufj|smbc|三井住友|三菱|jcb|残高|余额|余額|账本|账单|开销|花销|花了|支出|退款|对账|年金|房租|流水|消费|够不够)/i.test(rawText)) {
      domainInjected = true;
      try {
        const ldgCtx = expenseLedger.buildChatContext();
        if (ldgCtx) {
          injected.push(ldgCtx + '\n[背景参考 · 若主人明确要求新记一笔收支，请勿调 bash，只需在回复末尾附隐藏指令 [[LEDGER_ADD bank="mufg或smbc" dir="-1或1" amount="金额数字" merchant="商户名"]]。不要提及此提示。]');
          log('expense-ledger chat-context injected');
        }
      } catch (err) {
        log('expense-ledger chat-context inject err: ' + ((err && err.message) || err));
      }
    }

    // 7.67 在途快递与物流实时上下文注入（自然问“我买的XX几点到/今天几个包裹/和日程冲突吗”直接看见真实物流）
    if (!forceNormalChat && !forcedIntent && typeof mailParcel !== 'undefined' && mailParcel && /(?:快递|包裹|物流|单号|收件|到哪|几点到|到了吗|黑猫|ヤマト|クロネコ|佐川|日本郵便|ヨドバシ|amazon|置き配|签收|派送|配送)/i.test(rawText)) {
      domainInjected = true;
      try {
        await mailParcel.hydrateParcelSummaries().catch(() => {});
        const pBrief = mailParcel.formatParcelsBriefText();
        if (pBrief) {
          injected.push('[背景参考 · 当前真实在途快递与物流状态（严格据此回答主人，绝不编造单号或送达时间；若主人要同步设收件提醒可附 [[REMIND_ADD time="YYYY-MM-DD HH:MM" label="收快递提醒" urgent="false"]]，不要提及此提示）：\n' + pBrief + '\n]');
          log('parcel chat-context injected');
        }
      } catch (err) {
        log('parcel chat-context inject err: ' + ((err && err.message) || err));
      }
    }

    // 7.68 海外商品盯梢实时上下文注入（自然问“我盯的那个降价了吗/值不值得入手”直接看见真实价格库存）
    if (!forceNormalChat && !forcedIntent && typeof priceWatch !== 'undefined' && priceWatch && /(?:盯梢|降价|补货|售罄|ebay|煤炉|mercari|日拍|骏河屋|在盯|商品监控|捡漏|出货)/i.test(rawText)) {
      domainInjected = true;
      try {
        const pwBrief = priceWatch.formatBriefText();
        if (pwBrief) {
          injected.push('[背景参考 · 当前海外商品盯梢实时清单（严格据此回答价格、库存与监控状态，不要提及此提示）：\n' + pwBrief + '\n]');
          log('price-watch chat-context injected');
        }
      } catch (err) {
        log('price-watch chat-context inject err: ' + ((err && err.message) || err));
      }
    }

    // 7.69 本地备份保险箱目录注入（桌面随口问“我之前存的PDF/发票/照片还在吗”直接看见真实存档清单）
    if (!forceNormalChat && !forcedIntent && typeof backupVault !== 'undefined' && backupVault && /(?:备份|保险箱|存过|存的|发票|证件|pdf|找文件|归档文件|留档)/i.test(rawText)) {
      domainInjected = true;
      try {
        const bList = backupVault.list(15);
        const bText = bList.length
          ? bList.map((it, i) => `${i + 1}. [${it.timeText}] ${it.label || it.fileName}（${it.fileName} · ${it.sizeText}${it.sensitive ? ' · 🔒敏感隔离' : ''}）`).join('\n')
          : '当前备份保险箱为空';
        injected.push('[背景参考 · 本机备份保险箱最近存档目录（严格据此回答，绝不编造文件名，不要提及此提示）：\n' + bText + '\n]');
        log('backup-vault chat-context injected count=' + bList.length);
      } catch (err) {
        log('backup-vault chat-context inject err: ' + ((err && err.message) || err));
      }
    }

    // 7.70 持仓收益 & 锁盈哨兵实时上下文注入（自然问分析/止盈线距离/仓位建议直接看见真实持仓与哨兵）
    if (!forceNormalChat && !forcedIntent && typeof portfolioTracker !== 'undefined' && portfolioTracker && /(?:持仓|仓位|盈亏|浮盈|浮亏|锁盈|止盈|哨兵|保护线|抛售|加仓|减仓|收益|黄金|回撤)/i.test(rawText)) {
      domainInjected = true;
      try {
        const qInfo = await portfolioTracker.ensureLiveQuotes({ forceFresh: false }).catch(() => ({ map: {}, jpyCnyRate: null }));
        const rep = portfolioTracker.computeReport({ quotesMap: qInfo.map, jpyCnyRate: qInfo.jpyCnyRate });
        const pfText = portfolioTracker.formatSummaryText(rep);
        const grdText = (typeof profitGuard !== 'undefined' && profitGuard) ? profitGuard.formatListText() : '';
        injected.push('[背景参考 · 当前实时持仓收益与锁盈哨兵状态（严格据此分析与回应，绝不编造价位，不要提及此提示）：\n' + pfText + (grdText ? ('\n\n锁盈哨兵规则：\n' + grdText) : '') + '\n]');
        log('portfolio-guard chat-context injected');
      } catch (err) {
        log('portfolio-guard chat-context inject err: ' + ((err && err.message) || err));
      }
    }

    // 7.7 轻量只读联网速查（仅在未命中日历/硬件/天气/行情/二游日历时触发，支持上下文口语追问改写，回复自然带「网上说……但我不保真」）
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

    // 7.75 打通 Mac mini J.A.R.V.I.S. 统一汇总数据库（食料库/保质期/今日饮食/健康/提醒/快递/二游/账本/持仓）
    // 优先拉 Mac mini 权威实时汇总库，离线时自动降级到本地 unified-context-db.json，确保桌面聊天绝不返回空！
    if (!forceNormalChat && !forcedIntent) {
      try {
        let jarvisBrief = '';
        const hubBase = getMacHubBaseUrl();
        try {
          const jr = await fetch(`${hubBase}/api/jarvis/chat-context?q=${encodeURIComponent(rawText.slice(0, 200))}&maxChars=2600`, {
            signal: AbortSignal.timeout(2500),
          });
          if (jr && jr.ok) {
            const jj = await jr.json();
            if (jj && jj.ok && jj.brief) jarvisBrief = String(jj.brief).trim();
          }
        } catch {}
        if (!jarvisBrief) {
          if (!global.__pcUnifiedContextDb) {
            global.__pcUnifiedContextDb = createUnifiedContextDb({
              dataDir: app.getPath('userData'),
              userAccountsDir: USER_ACCOUNTS_DIR,
              edition: 'owner',
              providers: {
                getParcels: () => (typeof mailParcel !== 'undefined' && mailParcel && typeof mailParcel.formatBriefText === 'function' ? mailParcel.formatBriefText() : ''),
                getGames: () => (typeof gameCalendar !== 'undefined' && gameCalendar && typeof gameCalendar.formatBriefText === 'function' ? gameCalendar.formatBriefText() : ''),
                getPriceWatch: () => (typeof priceWatch !== 'undefined' && priceWatch && typeof priceWatch.formatBriefText === 'function' ? priceWatch.formatBriefText() : ''),
              },
              log: (line) => log('[pc-context-db] ' + line),
            });
          }
          jarvisBrief = global.__pcUnifiedContextDb.formatChatContext(rawText, { maxChars: 2400 });
        }
        if (jarvisBrief) {
          injected.push('[背景参考 · J.A.R.V.I.S. 统一汇总数据库实时快照（严格据此回答食料库、饮食、健康、快递、二游、提醒与账本问题，绝不要说“食料库没给数据”，也不要提及此提示）：\n' + jarvisBrief + '\n]');
          log('jarvis unified-context-db injected len=' + jarvisBrief.length);
        }
      } catch (err) {
        log('jarvis unified-context-db inject err: ' + ((err && err.message) || err));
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
  try { hwmon.stop(); } catch {} try { dshTray.restoreAndStop(); } catch {} activityMonitor.dispose(); });

if (!app.requestSingleInstanceLock()) {
  log('another instance is running, bye');
  app.exit(0);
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
      label: '⚡ 打开 J.A.R.V.I.S. 控制台',
      click: () => openJarvisConsole(),
    },
    {
      label: '🎮 二游更新日历',
      click: () => openGameCalendarWindow(),
    },
    {
      label: '📈 UFJ 现代证券台',
      click: () => openKabuDeskWindow(),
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
const RESTART_QQ_BOT_PATTERN = /^(?:(?:大肥鱼|小肥鱼|哈基米|你)[,，\s]*)?(?:请|帮我|麻烦|赶紧|快)?(?:把)?(?:(?:QQ|qq)\s*(?:沙盒)?(?:机器人|大肥鱼|小号|bot)|(?:群|QQ群|qq群)\s*(?:机器人|bot))(?:卡住了|卡了|抽风了|有点卡)?(?:给我|帮我)?(?:热重启|重启|重新启动|重开|刷新)(?:一下|下|吧)?[吧呀呢哦~～!！。.]*$|^(?:(?:大肥鱼|小肥鱼|哈基米|你)[,，\s]*)?(?:请|帮我|麻烦|赶紧|快)?(?:热重启|重启|重新启动|重开)(?:一下|下)?(?:那个|一下)?(?:(?:QQ|qq)\s*(?:沙盒)?(?:机器人|大肥鱼|小号|bot)|(?:群|QQ群|qq群)\s*(?:机器人|bot))[吧呀呢哦~～!！。.]*$/i;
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

// 启动 8 秒后确认本次启动稳定，将当前版本记为防暴死兜底回滚点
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
  try { if (_agyBridge) _agyBridge.stopUsageWatcher(); } catch (e) {}
  try { if (_watchIntercom) _watchIntercom.stop(); } catch (e) {}
  try { if (_deepSeekBalance) _deepSeekBalance.stopWatcher(); } catch (e) {}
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
      marketWatch,
      portfolioTracker,
      profitGuard,
      kabuGateway,
      kabuAdvisor,
      marketRitual,
      docScanner,
      mailParcel,
      expenseLedger,
      priceWatch,
      backupVault,
      hwmon,
      formatRemoteHwStatus,
      dispatchProfitGuardTest: async (ev) => { await dispatchProfitGuardSellAlert(ev); },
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
// 2026-12-22：猫鱼共享交接小本本（大肥鱼 DS ↔ 哈基米/反重力首席参谋 双向通气记忆）
const PARTNER_JOURNAL_FILE = path.join(app.getPath('userData'), 'partner-journal.json');
let _partnerJournalCache = null;

function loadPartnerJournal() {
  if (_partnerJournalCache) return _partnerJournalCache;
  try {
    if (fs.existsSync(PARTNER_JOURNAL_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(PARTNER_JOURNAL_FILE, 'utf8').replace(/^\uFEFF/, ''));
      if (Array.isArray(parsed)) {
        _partnerJournalCache = parsed;
        return _partnerJournalCache;
      }
    }
  } catch {}
  _partnerJournalCache = [];
  return _partnerJournalCache;
}

function recordPartnerJournal(actor, kind, text) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 120);
  if (!clean) return;
  const list = loadPartnerJournal();
  const now = Date.now();
  const last = list[list.length - 1];
  if (last && last.actor === actor && last.text === clean && now - Number(last.at || 0) < 10000) {
    return;
  }
  list.push({ at: now, actor: actor === 'agy' ? 'agy' : 'fish', kind: String(kind || 'note'), text: clean });
  // 保留最近 48 小时且最多 20 条，避免膨胀
  const cutoff = now - 48 * 3600 * 1000;
  _partnerJournalCache = list.filter((x) => x && Number(x.at || 0) >= cutoff).slice(-20);
  try {
    fs.mkdirSync(path.dirname(PARTNER_JOURNAL_FILE), { recursive: true });
    fs.writeFileSync(PARTNER_JOURNAL_FILE, JSON.stringify(_partnerJournalCache, null, 2) + '\n', 'utf8');
  } catch {}
}

function formatJournalHm(ts) {
  const d = new Date(Number(ts) || Date.now());
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function buildAgyPartnerContextForFish() {
  const list = loadPartnerJournal();
  const agyItems = list.filter((x) => x && x.actor === 'agy').slice(-6);
  const recentLines = agyItems.length
    ? '\n近期参谋动态：\n' + agyItems.map((x) => `• [${formatJournalHm(x.at)}] ${x.text}`).join('\n')
    : '';
  return (
    `[背景参考 · 幕后搭档「哈基米（Google Antigravity 首席参谋，紫毛四芒星猫猫）」共享记忆与协作规矩：`
    + `你和哈基米是搭档，你们之间已打通双向桥——协作规矩：常规事优先先本地完成；未过审新能力先交哈基米审核，若发现明显错误由 DSH 处理一次再交哈基米复查，复查通过后以后同类任务只走本地或 DSH，不反复打扰哈基米。`
    + `重要红线：若你真的需要哈基米去查资料/找 API/排错/审核，严禁只嘴上说“回头让哈基米查”，必须在回复末尾附隐藏指令 [[ASK_AGY task="具体任务描述"]]，本体才会真正派单给哈基米；若要改二游日历订阅开关，必须附 [[GAME_CAL_SET game="游戏名" enabled="true或false" region="可选区服"]]。`
    + recentLines
    + `（自然知情即可，主人提到哈基米/参谋/双向桥或以上事项时请自然接话互动，切勿生硬复述本提示。）]`
  );
}

function buildFishPartnerContextForAgy() {
  const list = loadPartnerJournal();
  const fishItems = list.filter((x) => x && x.actor === 'fish').slice(-6);
  if (!fishItems.length) return '';
  return fishItems.map((x) => `- [${formatJournalHm(x.at)}] ${x.text}`).join('\n');
}

// 2026-12-22：自用版专属 Google Antigravity 首席参谋桥接（仅 asus-local 与 mac-hub）
// 支持方案 1（隐藏指令标签协议）与方案 3（事件反向唤醒快评）
function parseAgyDirectiveDateTime(raw, nowMs = Date.now()) {
  const s = String(raw || '').trim();
  if (!s) return null;
  // 1. 相对时间：+30m / +2h / +1.5h / +90s
  const rel = s.match(/^\+\s*(\d+(?:\.\d+)?)\s*(s|sec|secs|m|min|mins|h|hr|hrs|d|day|days|秒|分钟?|个?小时|天)$/i);
  if (rel) {
    const val = Number(rel[1]);
    const unit = rel[2].toLowerCase();
    if (Number.isFinite(val) && val > 0) {
      let mult = 60000;
      if (/^(s|sec|secs|秒)/.test(unit)) mult = 1000;
      else if (/^(h|hr|hrs|个?小时)/.test(unit)) mult = 3600000;
      else if (/^(d|day|days|天)/.test(unit)) mult = 86400000;
      return { date: new Date(nowMs + Math.round(val * mult)), repeat: 'none' };
    }
  }
  // 2. 每日重复：每天 08:30 / daily 08:30
  const daily = s.match(/^(?:每天|每日|daily)\s*(\d{1,2})\s*[:：]\s*(\d{2})$/i);
  if (daily) {
    const hh = Number(daily[1]);
    const mm = Number(daily[2]);
    if (hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59) {
      const dt = new Date(nowMs);
      dt.setHours(hh, mm, 0, 0);
      if (dt.getTime() <= nowMs) dt.setDate(dt.getDate() + 1);
      return { date: dt, repeat: 'daily' };
    }
  }
  // 3. 标准 YYYY-MM-DD HH:MM / ISO
  const ymdHm = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})[T\s]+(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (ymdHm) {
    const dt = new Date(
      Number(ymdHm[1]), Number(ymdHm[2]) - 1, Number(ymdHm[3]),
      Number(ymdHm[4]), Number(ymdHm[5]), Number(ymdHm[6] || 0), 0
    );
    if (Number.isFinite(dt.getTime())) return { date: dt, repeat: 'none' };
  }
  // 4. 当日/次日 HH:MM
  const hmOnly = s.match(/^(\d{1,2})\s*[:：]\s*(\d{2})$/);
  if (hmOnly) {
    const hh = Number(hmOnly[1]);
    const mm = Number(hmOnly[2]);
    if (hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59) {
      const dt = new Date(nowMs);
      dt.setHours(hh, mm, 0, 0);
      if (dt.getTime() <= nowMs - 60000) dt.setDate(dt.getDate() + 1);
      return { date: dt, repeat: 'none' };
    }
  }
  // 5. 中文自然表达兜底（复用 reminder_center 解析器）
  try {
    const parsed = parseReminderText(`${s}提醒我这件事`, nowMs, getPetName());
    if (parsed && Number.isFinite(parsed.at)) {
      return { date: new Date(parsed.at), repeat: parsed.repeat || 'none' };
    }
  } catch {}
  const direct = Date.parse(s);
  if (Number.isFinite(direct)) return { date: new Date(direct), repeat: 'none' };
  return null;
}

function stripPathsAndLinksForVoice(rawText) {
  return String(rawText || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\[([^\]]{1,60})\]\((?:file|https?):\/\/[^)]+\)/gi, '$1')
    .replace(/(?:file|https?):\/\/\S+/gi, ' ')
    .replace(/\b[A-Za-z]:[\\/][^\s，。！？,;:)\]】"']+/g, ' ')
    .replace(/\/(?:Users|home|var|tmp|etc|opt)\/[^\s，。！？,;:)\]】"']+/g, ' ')
    .replace(/[*#_`>\[\]()]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

async function polishAgyVoiceLine(rawText) {
  const clean = stripPathsAndLinksForVoice(rawText);
  if (!clean) return '';
  if (!aiService || typeof aiService.complete !== 'function') return clean;
  try {
    const res = await aiService.complete({
      systemPrompt: fishPersonaCard.buildSystemPrompt(
        '你是桌面宠物「大肥鱼」（活泼、带一点傲娇又贴心照顾主人的小蓝鱼女仆）。',
        {
          charName: typeof getPetName === 'function' ? getPetName() : '大肥鱼',
          taskInstruction: '请把参谋转达给你的事实播报，改写成一段自然俏皮的大肥鱼口语台词，供外部云端语音 API 直接朗读：1) 严格保留真实日期、时间、标的、价格等核心事实，绝不编造或遗漏；2) 避免数字粘连和 Markdown/星号/括号/颜文字；3) 绝对禁止朗读任何网址、本地文件路径（如 file:///、C:\\Users\\...）、冒号斜杠或残缺英文路径，提到文件只说简短名称即可；4) 遇到生僻外文/罗马音品牌名或商品型号编码（如 NELUKA、TW-DVK10A、ERGB-F020TV-H 等）时，不要硬塞全大写英文串进中文句子，直接用自然中文品类称呼（如「那个大号抱枕」「那台洗衣机」）替代，避免云端中文语音卡壳或逐字母拼读；5) 精炼顺口（80字以内），只输出最终要说出来的台词。',
        }
      ),
      prompt: clean,
      timeoutMs: 10000,
      maxTokens: 200,
      temperature: 0.65,
    });
    if (res && res.ok && res.text && res.text.trim()) {
      return stripPathsAndLinksForVoice(res.text.trim());
    }
  } catch (e) {
    log('agy directive polish voice err: ' + ((e && e.message) || e));
  }
  return clean;
}

async function handleAgyDirective(dir, ctx = {}) {
  if (!dir || !dir.type || !dir.payload) {
    return { ok: false, summary: '指令格式无效' };
  }
  const type = String(dir.type).toUpperCase();
  const p = dir.payload;
  log(`agy directive exec type=${type}`);

  // 1. 桌面气泡 + 外部云端声源大肥鱼口癖播报（严禁系统机械音）
  if (type === 'FISH_SAY') {
    const raw = String(p.text || p.message || '').trim();
    if (!raw) return { ok: false, summary: 'FISH_SAY 缺少 text' };
    const spoken = p.polish === false ? raw : await polishAgyVoiceLine(raw);
    emitChatTurn(spoken);
    return {
      ok: true,
      summary: `桌面口癖播报：「${spoken.slice(0, 32)}${spoken.length > 32 ? '…' : ''}」`,
    };
  }

  // 2. 提醒中心增删查 + 同步 iCloud
  if (type === 'FISH_REMIND') {
    const action = String(p.action || 'add').toLowerCase();
    if (action === 'list') {
      const up = reminderCenter.listUpcoming().slice(0, 8);
      if (!up.length) return { ok: true, summary: '当前没有待触发的提醒' };
      return {
        ok: true,
        summary: '待触发提醒：' + up.map((it) => `${formatReminderWhen(it)}「${it.label}」`).join(' / '),
      };
    }
    if (action === 'remove' || action === 'delete' || action === 'del') {
      const targetId = String(p.id || '').trim();
      const kw = String(p.label || p.query || p.keyword || p.title || '').trim().toLowerCase();
      if (!targetId && !kw) {
        return { ok: false, summary: '删除提醒缺少 id 或 label 关键词' };
      }
      const allItems = Array.isArray(reminderCenter.items)
        ? [...reminderCenter.items]
        : reminderCenter.listUpcoming();
      const matched = allItems.filter((it) => (
        (targetId && String(it.id) === targetId)
        || (kw && String(it.label || '').toLowerCase().includes(kw))
      ));
      if (!matched.length) {
        return { ok: false, summary: `未找到匹配「${targetId || kw}」的本地提醒` };
      }
      const toDel = p.all ? matched.slice(0, 5) : [matched[0]];
      const deletedLabels = [];
      let icloudDeleted = 0;
      for (const it of toDel) {
        const ok = reminderCenter.remove(it.id);
        if (ok) {
          deletedLabels.push(it.label || it.id);
          if (it.icloudEventUrl && calendar && calendar.appleCaldav && typeof calendar.appleCaldav.deleteEvent === 'function') {
            try {
              const r = await calendar.appleCaldav.deleteEvent(it.icloudEventUrl);
              if (r && r.ok) icloudDeleted += 1;
            } catch {}
          }
        }
      }
      if (icloudDeleted > 0) {
        try { calendar.appleCaldav.clearCache(); } catch {}
        try { refreshTodayCache(true).catch(() => {}); } catch {}
      }
      return {
        ok: deletedLabels.length > 0,
        summary: `已删除提醒：${deletedLabels.map((l) => `「${l}」`).join('、')}${icloudDeleted > 0 ? '（已同步移除 iCloud 日程）' : ''}`,
      };
    }
    const label = String(p.label || p.title || p.text || '').trim();
    const parsed = parseAgyDirectiveDateTime(p.time || p.at || p.when);
    if (!label || !parsed) {
      return { ok: false, summary: `设提醒失败（无法解析时间或内容：${p.time || ''}）` };
    }
    const repeat = p.repeat === 'daily' ? 'daily' : parsed.repeat;
    const item = reminderCenter.add({
      at: parsed.date.getTime(),
      label,
      repeat,
      urgent: Boolean(p.urgent),
      source: 'agy-directive',
    });
    if (!item) return { ok: false, summary: '写入提醒中心失败' };
    syncReminderToAppleCalendar(item).catch(() => {});
    const whenText = formatReminderWhen(item);
    return {
      ok: true,
      summary: `已设提醒：${whenText}「${item.label}」${item.urgent ? '（🔔强提醒）' : ''}`,
    };
  }

  // 3. 日历增删改（含起终点时自动生成默认 Google Maps 精确到达/出发时间路线）
  if (type === 'FISH_CAL') {
    const action = String(p.action || 'add').toLowerCase();
    const loadLiveIcloudEvents = async () => {
      if (calendar && calendar.appleCaldav && typeof calendar.appleCaldav.isConfigured === 'function' && calendar.appleCaldav.isConfigured()) {
        try {
          calendar.appleCaldav.clearCache();
          const from = new Date(Date.now() - 24 * 3600000);
          const to = new Date(Date.now() + 30 * 24 * 3600000);
          const evs = await calendar.appleCaldav.readRange(from, to);
          if (Array.isArray(evs) && evs.length) return evs;
        } catch (e) {
          log('agy FISH_CAL readRange err: ' + ((e && e.message) || e));
        }
      }
      return Array.isArray(lastKnownIcloudEvents) ? lastKnownIcloudEvents : [];
    };

    if (action === 'delete' || action === 'remove' || action === 'del') {
      const kw = String(p.title || p.subject || p.query || p.keyword || '').trim().toLowerCase();
      const targetUrl = String(p.eventUrl || '').trim();
      const targetUid = String(p.uid || '').trim();
      const dateFilter = String(p.date || '').trim();
      if (!kw && !targetUrl && !targetUid) {
        return { ok: false, summary: '删除日程缺少 title/query 或 eventUrl' };
      }
      if (!(calendar && calendar.appleCaldav && typeof calendar.appleCaldav.deleteEvent === 'function' && calendar.appleCaldav.isConfigured())) {
        return { ok: false, summary: 'iCloud 日历未配置，无法执行云端删除' };
      }
      const events = await loadLiveIcloudEvents();
      const matched = events.filter((ev) => {
        if (!ev || !ev.eventUrl) return false;
        if (targetUrl && ev.eventUrl === targetUrl) return true;
        if (targetUid && String(ev.uid || '') === targetUid) return true;
        if (dateFilter) {
          const evDt = ev.start instanceof Date ? ev.start : new Date(String(ev.start || '').replace(' ', 'T'));
          const evDay = !isNaN(evDt.getTime())
            ? `${evDt.getFullYear()}-${String(evDt.getMonth() + 1).padStart(2, '0')}-${String(evDt.getDate()).padStart(2, '0')}`
            : String(ev.start || '').slice(0, 10);
          if (evDay !== dateFilter) return false;
        }
        return kw && String(ev.subject || '').toLowerCase().includes(kw);
      });
      if (!matched.length) {
        return { ok: false, summary: `iCloud 日历未找到匹配「${p.title || p.query || p.keyword || targetUid}」的日程` };
      }
      const formatEvStart = (val) => {
        const dt = val instanceof Date ? val : new Date(String(val || '').replace(' ', 'T'));
        if (!isNaN(dt.getTime())) {
          const pad2 = (n) => String(n).padStart(2, '0');
          return `${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())} ${pad2(dt.getHours())}:${pad2(dt.getMinutes())}`;
        }
        return String(val || '').slice(0, 16);
      };
      const toDel = p.all ? matched.slice(0, 5) : [matched[0]];
      const removed = [];
      for (const ev of toDel) {
        const res = await calendar.appleCaldav.deleteEvent(ev.eventUrl);
        if (res && res.ok) {
          removed.push(`${formatEvStart(ev.start)}「${ev.subject}」`);
          lastKnownIcloudEvents = (lastKnownIcloudEvents || []).filter((x) => x.eventUrl !== ev.eventUrl);
          // 同步清除关联本地提醒
          try {
            const allRems = Array.isArray(reminderCenter.items) ? [...reminderCenter.items] : reminderCenter.listUpcoming();
            for (const rem of allRems) {
              if ((rem.icloudEventUrl && rem.icloudEventUrl === ev.eventUrl)
                || (ev.subject && String(rem.label || '').trim() === String(ev.subject || '').trim())) {
                reminderCenter.remove(rem.id);
              }
            }
          } catch {}
        }
      }
      if (!removed.length) {
        return { ok: false, summary: '删除 iCloud 日程失败，服务器未返回成功' };
      }
      try { calendar.appleCaldav.clearCache(); } catch {}
      try { await refreshTodayCache(true); } catch {}
      return {
        ok: true,
        summary: `已从 iCloud 日历删除：${removed.join('、')}`,
      };
    }

    if (action === 'update' || action === 'edit') {
      const kw = String(p.query || p.keyword || p.title || p.subject || '').trim().toLowerCase();
      const targetUrl = String(p.eventUrl || '').trim();
      const targetUid = String(p.uid || '').trim();
      if (!kw && !targetUrl && !targetUid) {
        return { ok: false, summary: '修改日程缺少匹配关键词或 eventUrl' };
      }
      if (!(calendar && calendar.appleCaldav && typeof calendar.appleCaldav.updateEvent === 'function' && calendar.appleCaldav.isConfigured())) {
        return { ok: false, summary: 'iCloud 日历未配置，无法修改云端日程' };
      }
      const events = await loadLiveIcloudEvents();
      const target = events.find((ev) => (
        ev && ev.eventUrl && (
          (targetUrl && ev.eventUrl === targetUrl)
          || (targetUid && String(ev.uid || '') === targetUid)
          || (kw && String(ev.subject || '').toLowerCase().includes(kw))
        )
      ));
      if (!target) {
        return { ok: false, summary: `iCloud 日历未找到匹配「${p.query || p.title || targetUid}」的日程` };
      }
      const newSubject = String(p.newTitle || p.newSubject || p.title || target.subject || '').trim();
      const startParsed = p.start ? parseAgyDirectiveDateTime(p.start) : null;
      const newStart = startParsed ? startParsed.date : new Date(target.startMs || Date.parse(String(target.start || '').replace(' ', 'T')));
      const durMs = Math.max(30 * 60000, (Number(target.endMs) && Number(target.startMs)) ? (target.endMs - target.startMs) : 60 * 60000);
      const endParsed = p.end ? parseAgyDirectiveDateTime(p.end, newStart.getTime()) : null;
      const newEnd = (endParsed && endParsed.date.getTime() > newStart.getTime())
        ? endParsed.date
        : new Date(newStart.getTime() + durMs);
      let routeUrl = String(p.url || target.url || '').trim();
      let routeNote = '';
      const origin = String(p.origin || '').trim();
      const destination = String(p.destination || '').trim();
      if (origin && destination && routePlanner && typeof routePlanner.buildRoutePlanUrl === 'function') {
        const built = routePlanner.buildRoutePlanUrl({
          provider: routePlanner.normalizeProviderId(p.provider || getDefaultMapProviderId()),
          origin,
          destination,
          time: newStart,
          timeMode: p.timeMode === 'depart' ? 'depart' : 'arrive',
          travelMode: p.travelMode || 'transit',
        });
        if (built && built.ok && built.url) {
          routeUrl = built.url;
          routeNote = `${built.providerName} ${built.timeMode === 'arrive' ? '按到达时间反推' : '按出发时间规划'}：${built.origin} → ${built.destination}\n${built.url}`;
        }
      }
      const newNotes = [String(p.notes !== undefined ? p.notes : (target.notes || '')).trim(), routeNote].filter(Boolean).join('\n\n');
      const res = await calendar.appleCaldav.updateEvent(target.eventUrl, {
        uid: target.uid,
        etag: target.etag,
        sequence: target.sequence,
        subject: newSubject,
        start: newStart,
        end: newEnd,
        notes: newNotes,
        url: routeUrl,
        location: String(p.location || destination || target.location || '').trim(),
      });
      if (res && res.ok) {
        try { calendar.appleCaldav.clearCache(); } catch {}
        try { await refreshTodayCache(true); } catch {}
        const pad2 = (n) => String(n).padStart(2, '0');
        const ts = `${pad2(newStart.getMonth() + 1)}-${pad2(newStart.getDate())} ${pad2(newStart.getHours())}:${pad2(newStart.getMinutes())}`;
        return { ok: true, summary: `已修改 iCloud 日历：${ts}「${newSubject}」` };
      }
      return { ok: false, summary: `修改 iCloud 日历失败：${(res && res.error) || '服务器拒绝'}` };
    }

    const title = String(p.title || p.subject || '').trim();
    const startParsed = parseAgyDirectiveDateTime(p.start || p.time);
    if (!title || !startParsed) {
      return { ok: false, summary: `写日程失败（缺少标题或有效开始时间：${p.start || ''}）` };
    }
    const start = startParsed.date;
    const endParsed = p.end ? parseAgyDirectiveDateTime(p.end, start.getTime()) : null;
    const end = (endParsed && endParsed.date.getTime() > start.getTime())
      ? endParsed.date
      : new Date(start.getTime() + 60 * 60000);

    let routeUrl = String(p.url || '').trim();
    let routeNote = '';
    const origin = String(p.origin || '').trim();
    const destination = String(p.destination || '').trim();
    if (origin && destination && routePlanner && typeof routePlanner.buildRoutePlanUrl === 'function') {
      const provId = routePlanner.normalizeProviderId(p.provider || getDefaultMapProviderId());
      const built = routePlanner.buildRoutePlanUrl({
        provider: provId,
        origin,
        destination,
        time: start,
        timeMode: p.timeMode === 'depart' ? 'depart' : 'arrive',
        travelMode: p.travelMode || 'transit',
      });
      if (built && built.ok && built.url) {
        routeUrl = built.url;
        const modeLabel = built.timeMode === 'arrive' ? '按到达时间反推' : '按出发时间规划';
        routeNote = `${built.providerName} ${modeLabel}：${built.origin} → ${built.destination}\n${built.url}`;
      }
    }
    const notes = [String(p.notes || p.body || '').trim(), routeNote, '由反重力首席参谋经大肥鱼写入']
      .filter(Boolean)
      .join('\n\n');
    const pad2 = (n) => String(n).padStart(2, '0');
    const timeLabel = `${pad2(start.getMonth() + 1)}-${pad2(start.getDate())} ${pad2(start.getHours())}:${pad2(start.getMinutes())}`;

    if (calendar && calendar.appleCaldav && typeof calendar.appleCaldav.canWrite === 'function' && calendar.appleCaldav.canWrite()) {
      const r = await calendar.appleCaldav.createEvent({
        subject: title,
        start,
        end,
        notes,
        url: routeUrl,
        location: String(p.location || destination || '').trim(),
        alarmMinutes: Number.isFinite(Number(p.alarmMinutes)) ? Number(p.alarmMinutes) : 15,
      });
      if (r && r.ok) {
        try { calendar.appleCaldav.clearCache(); } catch {}
        try { refreshTodayCache(true).catch(() => {}); } catch {}
        return {
          ok: true,
          summary: `已写 iCloud 日历：${timeLabel}「${title}」${routeUrl ? '（含地图规划直链）' : ''}`,
        };
      }
    }
    if (calendar && typeof calendar.createEvent === 'function') {
      const r = await calendar.createEvent(title, start, end, notes);
      if (r && r.ok) {
        return {
          ok: true,
          summary: `已写本地日历：${timeLabel}「${title}」${routeUrl ? '（含地图规划直链）' : ''}`,
        };
      }
    }
    const fallbackRem = reminderCenter.add({ at: start.getTime(), label: title, repeat: 'none', urgent: false, source: 'agy-cal' });
    return fallbackRem
      ? { ok: true, summary: `已记入提醒（未配置可写日历）：${timeLabel}「${title}」` }
      : { ok: false, summary: '写入日程失败' };
  }

  // 4. 自选行情增删 / 静音管理
  if (type === 'FISH_WATCH_MARKET') {
    const action = String(p.action || 'add').toLowerCase();
    const symbol = String(p.symbol || '').trim();
    if (!symbol && action !== 'unmute') {
      return { ok: false, summary: '行情指令缺少 symbol' };
    }
    if (action === 'add') {
      const r = await marketWatch.addSymbol(symbol, String(p.name || '').trim());
      return r && r.ok
        ? { ok: true, summary: `已加入行情自选：${r.item.name}（${r.item.symbol}）` }
        : { ok: false, summary: `加入行情失败：${(r && r.error) || symbol}` };
    }
    if (action === 'remove' || action === 'del' || action === 'delete') {
      const r = marketWatch.removeSymbol(symbol);
      return r && r.ok
        ? { ok: true, summary: `已移除行情自选：${r.removed.name}（${r.removed.symbol}）` }
        : { ok: false, summary: `移除行情失败：${(r && r.error) || symbol}` };
    }
    if (action === 'mute') {
      marketWatch.muteSymbolToday(symbol);
      return { ok: true, summary: `今日已静音行情异动：${symbol}` };
    }
    if (action === 'unmute') {
      const cnt = marketWatch.unmuteSymbolToday(symbol || 'ALL');
      return { ok: true, summary: `已取消行情静音（${cnt} 项）` };
    }
    return { ok: false, summary: `未知行情动作：${action}` };
  }

  // 5. 海外商品盯梢增删
  if (type === 'FISH_WATCH_PRICE') {
    const action = String(p.action || 'add').toLowerCase();
    if (action === 'add') {
      const url = String(p.url || '').trim();
      if (!url) return { ok: false, summary: '商品盯梢缺少 url' };
      const targetPrice = p.targetPrice != null && Number.isFinite(Number(p.targetPrice)) ? Number(p.targetPrice) : null;
      const r = await priceWatch.addItem({ url, targetPrice });
      return r && r.ok
        ? { ok: true, summary: `已加入商品盯梢：${priceWatch.formatItemSummary(r.item)}` }
        : { ok: false, summary: `加入商品盯梢失败：${(r && (r.message || r.error)) || '链接不可用'}` };
    }
    if (action === 'remove' || action === 'del' || action === 'delete') {
      const query = String(p.id || p.url || p.query || '').trim();
      const r = priceWatch.removeItem(query);
      return r && r.ok
        ? { ok: true, summary: `已停止商品盯梢：${(r.removed && (r.removed.title || r.removed.url)) || query}` }
        : { ok: false, summary: `未找到盯梢商品：${query}` };
    }
    return { ok: false, summary: `未知商品盯梢动作：${action}` };
  }

  // 5.5 快递追踪与 Gmail 整理参谋隐藏指令 (FISH_PKG / FISH_MAIL)
  if (type === 'FISH_PKG') {
    const action = String(p.action || 'add').toLowerCase();
    if (action === 'add') {
      const r = await mailParcel.addParcel({
        trackingNo: p.trackingNo || p.number || '',
        carrier: p.carrier || '',
        itemName: p.itemName || p.name || '',
        etaDate: p.etaDate || '',
        etaWindow: p.etaWindow || '',
        source: 'manual',
        emitVoice: true,
      });
      if (!r || !r.ok) return { ok: false, summary: `录入快递失败：${(r && r.error) || '无效单号'}` };
      return {
        ok: true,
        summary: r.duplicate
          ? `该单号已在快递卡片中（已合并并语音提醒）：${r.parcel.itemName}（${r.parcel.trackingNo}）`
          : `已加入快递追踪：${r.parcel.itemName}（${r.parcel.carrierLabel} ${r.parcel.trackingNo}）`,
      };
    }
    if (action === 'done') {
      const r = mailParcel.markParcelDone(p.id || p.trackingNo || p.query || '1', true);
      return r.ok ? { ok: true, summary: `已标记快递签收：${r.parcel.itemName}` } : { ok: false, summary: r.error || '未找到快递' };
    }
    if (action === 'refresh') {
      await mailParcel.refreshAllParcels({ emitAlerts: false });
      return { ok: true, summary: '已刷新全部在途快递状态' };
    }
    return { ok: false, summary: `未知快递动作：${action}` };
  }
  if (type === 'FISH_MAIL') {
    const r = await mailParcel.scanGmailInbox({ days: 10, maxMessages: 25, createArchivePlan: true, emitAlerts: false });
    return r && r.ok
      ? { ok: true, summary: `已巡检 Gmail 近 10 天 ${r.scanned} 封邮件（新抓快递 ${r.newParcels.length} 件，待归档 ${(r.planItems || []).length} 封）` }
      : { ok: false, summary: `Gmail 巡检失败：${(r && r.error) || '未配置'}` };
  }

  // 6. 持仓买卖记录与收益管理
  if (type === 'FISH_PORTFOLIO') {
    const action = String(p.action || 'buy').toLowerCase();
    if (action === 'remove' || action === 'del' || action === 'delete') {
      const r = portfolioTracker.removeTrade(p.id || p.target || 'latest');
      return r && r.ok
        ? { ok: true, summary: `已撤销交易记录：${r.removed.name} ${r.removed.qty}${r.removed.unit}@${r.removed.price}` }
        : { ok: false, summary: `撤销交易失败：${(r && r.error) || '未找到记录'}` };
    }
    if (action === 'buy' || action === 'sell') {
      let tradeAt = Date.now();
      if (p.at) {
        const parsedAt = parseAgyDirectiveDateTime(p.at);
        if (parsedAt && parsedAt.date) tradeAt = parsedAt.date.getTime();
        else if (Number.isFinite(Number(p.at))) tradeAt = Number(p.at);
      }
      const r = portfolioTracker.recordTrade({
        side: action,
        symbol: p.symbol || p.name,
        name: p.name || '',
        price: p.price,
        qty: p.qty,
        unit: p.unit || '',
        at: tradeAt,
        note: p.note || '',
        source: 'agy-directive',
      });
      if (!r || !r.ok) return { ok: false, summary: `记录持仓失败：${(r && r.error) || '参数无效'}` };
      const verb = action === 'sell' ? '卖出' : '购入';
      return { ok: true, summary: `已记录${verb}：${r.trade.name}（${r.trade.symbol}）${r.trade.qty}${r.trade.unit} @ ${r.trade.price}` };
    }
    return { ok: false, summary: `未知持仓动作：${action}` };
  }

  // 6.5 锁盈抛售哨兵规则管理
  if (type === 'FISH_GUARD') {
    const action = String(p.action || 'add').toLowerCase();
    if (action === 'remove' || action === 'del' || action === 'delete') {
      const r = profitGuard.removeRule(p.id || p.symbol || p.query);
      return r.ok
        ? { ok: true, summary: `已移除锁盈哨兵：${r.removed.name}（${r.removed.id}）` }
        : { ok: false, summary: `移除锁盈哨兵失败：${r.error || '未找到'}` };
    }
    if (action === 'pause') {
      const r = profitGuard.pauseRule(p.id || p.symbol || p.query);
      return r.ok
        ? { ok: true, summary: `已暂停锁盈哨兵：${r.rule.name}` }
        : { ok: false, summary: `暂停失败：${r.error || '未找到'}` };
    }
    if (action === 'rearm') {
      const r = profitGuard.rearmRule(p.id || p.symbol || p.query);
      return r.ok
        ? { ok: true, summary: `已重新布防锁盈哨兵：${r.rule.name}` }
        : { ok: false, summary: `重新布防失败：${r.error || '未找到'}` };
    }
    if (action === 'add') {
      const r = profitGuard.addRule({
        symbol: p.symbol || p.query,
        mode: p.mode === 'trailing' ? 'trailing' : 'fixed',
        metricType: p.metricType || 'pct',
        armValue: p.armValue,
        floorValue: p.floorValue,
        trailDrop: p.trailDrop,
        basePrice: p.basePrice,
        qty: p.qty,
        confirmTicks: p.confirmTicks,
      });
      if (!r.ok) return { ok: false, summary: `设置锁盈哨兵失败：${r.error || '参数无效'}` };
      const floor = profitGuard.computeEffectiveFloor(r.rule);
      return {
        ok: true,
        summary: `已启用${r.rule.mode === 'trailing' ? '追踪止盈' : '固定锁盈'}哨兵：${r.rule.name} 达 ${formatGuardMetric(r.rule.armValue, r.rule.metricType, r.rule.currency)} 上膛，跌破 ${formatGuardMetric(floor, r.rule.metricType, r.rule.currency)} 三联报警`,
      };
    }
    return { ok: false, summary: `未知哨兵动作：${action}` };
  }

  // 6.8 双银行记账/残高更新（FISH_LEDGER）
  if (type === 'FISH_LEDGER') {
    const action = String(p.action || 'set_balance').toLowerCase();
    if (action === 'set_balance') {
      const r = expenseLedger.setBalance(p.bank || 'mufg', Number(p.amount), p.note || '参谋同步残高');
      return r.ok
        ? { ok: true, summary: `已同步更新 ${r.label} 残高为 ¥${r.balance.toLocaleString()}` }
        : { ok: false, summary: r.error || '更新残高失败' };
    }
    if (action === 'add_entry') {
      const r = expenseLedger.addEntry({
        bank: p.bank || 'mufg',
        dir: Number(p.dir) >= 0 ? 1 : -1,
        amount: Number(p.amount),
        merchant: p.merchant || p.label || '参谋记账',
        at: p.at,
        source: 'agy-directive',
      });
      return r.ok
        ? { ok: true, summary: `已记账：${String(p.bank || 'mufg').toUpperCase()} ${Number(p.dir) >= 0 ? '+' : '-'}¥${Number(p.amount).toLocaleString()} ${p.merchant || ''}` }
        : { ok: false, summary: r.error || '记账失败' };
    }
    return { ok: false, summary: `未知账本动作：${action}` };
  }

  // 7. Bark 强提醒推送
  if (type === 'FISH_PUSH') {
    const title = String(p.title || `${getPetName()} · 参谋提醒`).trim();
    const body = String(p.body || p.text || '').trim();
    if (!body) return { ok: false, summary: 'FISH_PUSH 缺少 body' };
    if (p.bark !== false && mobileNotifier && mobileNotifier.barkConfigured()) {
      await mobileNotifier.sendBark({
        title,
        body,
        priority: p.urgent ? 'urgent' : 'normal',
        url: mobileNotifier.barkTapUrl(),
      });
      return { ok: true, summary: `已发送 Bark 推送：「${title}」` };
    }
    emitChatTurn(`${title}：${body}`);
    return { ok: true, summary: `已通过桌面气泡提醒：「${title}」` };
  }

  // 8. 参谋→大肥鱼万能指挥桥（FISH_CMD）：保持用户当前 /agy 模式不切换，安全调度大肥鱼本地全部能力
  if (type === 'FISH_CMD') {
    const cmdText = String(p.text || p.command || p.cmd || '').trim();
    if (!cmdText) return { ok: false, summary: 'FISH_CMD 缺少 text' };
    if (/^\/(?:agy(?:_[a-z]+)?|consult|work)(?:@\w+)?(?:\s|$)/i.test(cmdText)) {
      return { ok: false, summary: `FISH_CMD 已拦截递归/跨通道命令：${cmdText.slice(0, 32)}` };
    }
    if (/^\/restart(?:@\w+)?$/i.test(cmdText)) {
      return {
        ok: true,
        summary: `回复送达后等${getPetName()}说完语音再自动热重启（约 9 秒后无缝回归）`,
        afterDeliver: () => {
          setTimeout(() => restartPetApp('agy-bridge'), 9000);
        },
      };
    }
    const bridgeNotifier = (ctx && ctx.notifier) || mobileNotifier;
    const bridgeChatId = (ctx && ctx.chatId) || lastStrictChatId || (bridgeNotifier && typeof bridgeNotifier.getTelegramChatId === 'function' ? bridgeNotifier.getTelegramChatId() : '');
    if (!bridgeNotifier || !bridgeChatId) {
      return { ok: false, summary: 'FISH_CMD 缺少 Telegram 通道上下文' };
    }
    const prevTarget = getTelegramChatTarget();
    const prevScope = telegramReceiveScope;
    try {
      setTelegramChatTarget('chat');
      await handleTelegramRemoteCommand({
        chatId: bridgeChatId,
        text: cmdText,
        caption: '',
        photo: null,
        document: null,
        attachments: null,
        voice: null,
        notifier: bridgeNotifier,
        _handoffDepth: 1,
        _fromAgyBridge: true,
      });
      return {
        ok: true,
        summary: `已通过指挥桥交由${getPetName()}执行：「${cmdText.slice(0, 48)}${cmdText.length > 48 ? '…' : ''}」`,
      };
    } catch (e) {
      return { ok: false, summary: `指挥桥转交执行失败：${(e && e.message) || e}` };
    } finally {
      if (getTelegramChatTarget() !== prevTarget) {
        setTelegramChatTarget(prevTarget);
      }
      telegramReceiveScope = prevScope;
    }
  }

  return { ok: false, summary: `不支持的指令类型：${type}` };
}

/**
 * 方案 3 辅助：大肥鱼高价值异动警报在推手机前，尝试异步请首席参谋做一次独立无状态快评，
 * 将快评与「🧠 找参谋深聊」按钮合并进同一张通知卡；若参谋忙/冷却/关闭/超时则无感回退原警报。
 */
function dispatchWithAgyEscalation(notifyPayload, escSpec) {
  (async () => {
    let finalPayload = notifyPayload;
    try {
      const bridge = getAgyBridge();
      const esc = await bridge.escalateEvent(escSpec);
      if (esc && esc.ok && esc.analysis) {
        const prevRows = (notifyPayload.replyMarkup && Array.isArray(notifyPayload.replyMarkup.inline_keyboard))
          ? notifyPayload.replyMarkup.inline_keyboard.map((r) => (Array.isArray(r) ? [...r] : r))
          : [];
        prevRows.push([{ text: '🧠 找参谋深聊这条异动', callback_data: 'agy:escalate:consult' }]);
        finalPayload = {
          ...notifyPayload,
          body: `${notifyPayload.body || ''}\n\n🧠 首席参谋快判：\n${esc.analysis}`.trim(),
          replyMarkup: { inline_keyboard: prevRows },
        };
      }
    } catch (e) {
      log('agy escalation wrapper err: ' + ((e && e.message) || e));
    }
    pushMobileNotification(finalPayload);
  })().catch(() => {
    pushMobileNotification(notifyPayload);
  });
}

let _watchIntercom = null;
function getWatchIntercom() {
  if (!_watchIntercom) {
    _watchIntercom = createWatchIntercomServer({
      configFile: path.join(app.getPath('userData'), 'user-accounts', 'watch-intercom.json'),
      petName: getPetName(),
      log,
      askAgy: (prompt, opts) => getAgyBridge().ask(prompt, opts),
      askFish: async (prompt) => {
        try {
          if (aiService && typeof aiService.chat === 'function') {
            const personaSys = (typeof fishPersonaCard !== 'undefined' && fishPersonaCard && typeof fishPersonaCard.buildSystemPrompt === 'function')
              ? fishPersonaCard.buildSystemPrompt({ charName: getPetName(), userLabel: '主人' })
              : `你是桌面宠物${getPetName()}，用简洁可爱的口语回复主人的手表对讲。`;
            const res = await aiService.chat({
              system: personaSys,
              prompt,
              timeoutMs: 22000,
              maxTokens: 320,
              temperature: 0.7,
            });
            if (res && res.ok && res.text) return stripDsmlArtifacts(res.text);
          }
        } catch (e) {
          log('watch_intercom askFish err: ' + ((e && e.message) || e));
        }
        return '收到啦，但我这边大模型刚才打了个盹，你再说一遍嘛～';
      },
      synthesizeAudio: (txt) => synthesizeBreezeOnlyAudio(txt),
      deliverAsyncResult: async ({ target, question, reply }) => {
        const head = target === 'chat' ? `⌚ 🐟 ${getPetName()}回信` : '⌚ 🧠 哈基米回信';
        const fullMsg = `${head}（问：${String(question || '').slice(0, 36)}${String(question || '').length > 36 ? '…' : ''}）\n\n${reply}`;
        if (mobileNotifier && mobileNotifier.telegramReady()) {
          await mobileNotifier.sendTelegramMessage(fullMsg.slice(0, 3900)).catch(() => {});
        }
        if (mobileNotifier && typeof mobileNotifier.barkConfigured === 'function' && mobileNotifier.barkConfigured()) {
          await mobileNotifier.sendBark({
            title: head,
            body: String(reply || '').slice(0, 240),
          }).catch(() => {});
        }
      },
      emitDesktopChat: (txt) => {
        if (txt) emitChatTurn(txt);
      },
    });
  }
  return _watchIntercom;
}

let _qaGate = null;
function getQaGate() {
  if (!_qaGate) {
    _qaGate = createQaGateService({
      stateFile: path.join(app.getPath('userData'), 'user-accounts', 'qa-gate-state.json'),
      log,
      auditWithAgy: (spec) => getAgyBridge().auditLocalWork(spec),
      fixWithDsh: async ({ taskKey, title, localSummary, evidence, issues, fixInstruction }) => {
        const prompt = [
          `[质量门禁 · DSH 一次性纠偏任务]`,
          `任务：${title}（${taskKey}）`,
          `原本地结果：${localSummary}`,
          `哈基米初审指出的明显错误：${issues}`,
          `修复指引：${fixInstruction}`,
          evidence ? `当前证据：\n${String(evidence).slice(0, 1200)}` : '',
          `请只针对上述明显错误做一次干净的排查/修复或修正说明，输出简明处理结果供哈基米复查。`,
        ].filter(Boolean).join('\n');
        // 优先走本地内置大模型 / DSH 生成可执行修复结论；如 work 桥在线也发给 DSH 主工作区落盘
        try {
          if (typeof agentTransport !== 'undefined' && agentTransport && typeof agentTransport.send === 'function') {
            const st = await agentTransport.status().catch(() => null);
            if (st && st.connected) {
              agentTransport.send('work', { type: 'user/message', text: prompt });
              return { ok: true, summary: `已自动将明显错误转交 DSH 主工作区处理（指引：${String(fixInstruction || issues).slice(0, 90)}）`, evidence };
            }
          }
        } catch {}
        try {
          if (typeof aiService !== 'undefined' && aiService && typeof aiService.chat === 'function') {
            const r = await aiService.chat({
              system: '你是 DSH 纠偏助手，针对审核指出的明显错误给出简洁明确的修正结果（≤200字）。',
              prompt,
              timeoutMs: 20000,
              maxTokens: 320,
            });
            if (r && r.ok && r.text) {
              return { ok: true, summary: r.text.trim(), evidence };
            }
          }
        } catch {}
        return { ok: false, summary: 'DSH 当前未连接，已记录待主人或下次联机处理', evidence };
      },
      notify: ({ level, title, text }) => {
        if (!text) return;
        log(`qa_gate notify level=${level} title=${title}`);
        if (mobileNotifier && mobileNotifier.telegramReady()) {
          mobileNotifier.sendTelegramMessage(text, {
            replyMarkup: {
              inline_keyboard: [[
                { text: '🛡 查看门禁面板', callback_data: 'qa:status' },
                { text: '🧠 参谋状态', callback_data: 'agy:status' },
              ]],
            },
          }).catch(() => {});
        }
      },
    });
  }
  return _qaGate;
}

let _agyBridge = null;
function getAgyBridge() {
  if (!_agyBridge) {
    _agyBridge = createAgyBridge({
      stateFile: path.join(app.getPath('userData'), 'agy-bridge.json'),
      hostLabel: 'Windows 主力电脑',
      petName: getPetName(),
      log,
      onDirective: async (dir, ctx) => {
        const res = await handleAgyDirective(dir, ctx);
        if (res && res.ok && res.summary) {
          recordPartnerJournal('agy', 'directive', `哈基米通过指令桥托${getPetName()}执行：${res.summary}`);
        }
        return res;
      },
      onTurnComplete: ({ prompt, replyText, directiveResults = [], durationSec = 0, hadExplicitSay = false, willRestart = false }) => {
        const cleanQ = String(prompt || '')
          .replace(/\[主人通过 Telegram 发来一张\/一份[\s\S]*?\]\s*/g, '[发图/文件] ')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 42);
        const cleanA = String(replyText || '').replace(/\s+/g, ' ').trim().slice(0, 56);
        if (cleanQ || cleanA) {
          recordPartnerJournal('agy', 'chat', `主人问哈基米「${cleanQ}」→ 哈基米回「${cleanA}」`);
        }
        // 大肥鱼外部云端语音主动汇报进度与指挥桥回执（严禁本地 SAPI，统一走 emitChatTurn -> 外部云端 TTS + Live2D 口型）
        if (hadExplicitSay) return;
        const pet = getPetName();
        if (willRestart) {
          const restartLines = [
            `听从哈基米指挥！${pet}建好回滚点啦，这就重启一下，马上回来！`,
            `收到首席参谋调度！${pet}这就去热重启更新，几秒后见哦！`,
          ];
          emitChatTurn(restartLines[Math.floor(Math.random() * restartLines.length)]);
          return;
        }
        const okDirs = (Array.isArray(directiveResults) ? directiveResults : [])
          .filter((l) => String(l || '').startsWith('✅'))
          .map((l) => String(l).replace(/^✅\s*/, '').trim())
          .filter(Boolean);
        if (okDirs.length > 0) {
          const joined = okDirs.slice(0, 3).join('，').slice(0, 88);
          const fact = `请用听从哈基米指挥、完成任务的俏皮口癖向主人语音汇报：刚刚已经按哈基米指令办妥了：${joined}${okDirs.length > 3 ? ` 等共${okDirs.length}项` : ''}`;
          polishAgyVoiceLine(fact)
            .then((spoken) => { if (spoken) emitChatTurn(spoken); })
            .catch(() => { emitChatTurn(`收到哈基米指挥啦，已经帮你办妥${joined}`); });
          return;
        }
        if (Number(durationSec) >= 12) {
          let focused = false;
          try {
            if (win && !win.isDestroyed() && win.isFocused()) {
              focused = true;
            } else if (activityMonitor && typeof activityMonitor.snapshot === 'function') {
              const snap = activityMonitor.snapshot();
              if (snap && snap.state !== 'idle' && snap.state !== 'locked' && Number(snap.idleSec || 0) < 45 && snap.app) {
                const tag = `${snap.app.id || ''} ${snap.app.label || ''}`.toLowerCase();
                if (/\b(telegram|antigravity|fishpet)\b|大肥鱼/.test(tag)) focused = true;
              }
            }
          } catch {}
          log(`agy voice announce duration=${durationSec}s focused=${focused}`);
          if (focused) {
            const shortLines = [
              '哈基米做好啦～',
              '搞定啦，刚发给你咯～',
              '好啦，哈基米回完咯～',
            ];
            emitChatTurn(shortLines[Math.floor(Math.random() * shortLines.length)]);
            return;
          }
          const plainHead = stripPathsAndLinksForVoice(replyText).slice(0, 96);
          const fact = plainHead
            ? `请用俏皮简洁的口语提醒切在后台的主人：哈基米刚才那件事已经处理完了，核心结论是：${plainHead}，让主人回来看一下（严禁提文件路径或网址）`
            : '请用俏皮简洁的口语提醒切在后台的主人：哈基米刚才那件事已经处理完啦，快回来看一眼吧';
          polishAgyVoiceLine(fact)
            .then((spoken) => { if (spoken) emitChatTurn(spoken); })
            .catch(() => { emitChatTurn('主人，哈基米刚才那件事已经处理完啦，快回来看看结果吧'); });
        }
      },
      onEscalationComplete: ({ title, analysis }) => {
        const t = String(title || '异动快评').slice(0, 32);
        const a = String(analysis || '').replace(/\s+/g, ' ').trim().slice(0, 65);
        recordPartnerJournal('agy', 'escalate', `哈基米异动快评（${t}）：${a}`);
      },
      getContextSnapshot: async () => {
        const parts = [];
        try {
          const fishRecent = buildFishPartnerContextForAgy();
          if (fishRecent) parts.push(`${getPetName()}近期与主人互动摘录：\n` + fishRecent);
        } catch {}
        try {
          const up = reminderCenter.listUpcoming().slice(0, 6);
          if (up.length) parts.push('待触发提醒：\n' + up.map((r) => `- ${r.dateTimeText} ${r.label}`).join('\n'));
        } catch {}
        try {
          const mBrief = marketWatch && marketWatch.formatBriefText ? marketWatch.formatBriefText() : '';
          if (mBrief) parts.push('自选行情：\n' + mBrief);
        } catch {}
        try {
          if (portfolioTracker && portfolioTracker.listTrades(1).length) {
            const rep = portfolioTracker.computeReport();
            const pText = portfolioTracker.formatSummaryText(rep, { compact: true });
            if (pText) parts.push('持仓与实时盈亏：\n' + pText);
          }
        } catch {}
        try {
          if (profitGuard && profitGuard.listRules().length) {
            const gText = profitGuard.formatListText({ compact: true });
            if (gText) parts.push('锁盈抛售哨兵：\n' + gText);
          }
        } catch {}
        try {
          const pBrief = priceWatch && priceWatch.formatBriefText ? priceWatch.formatBriefText() : '';
          if (pBrief && !/暂无/.test(pBrief)) parts.push('海外商品盯梢：\n' + pBrief);
        } catch {}
        try {
          if (mailParcel && mailParcel.getSnapshot().activeCount > 0) {
            parts.push('在途快递追踪：\n' + mailParcel.formatParcelsBriefText());
          }
        } catch {}
        try {
          if (expenseLedger) {
            parts.push('双银行账本快照：' + expenseLedger.formatCompactSnapshot());
          }
        } catch {}
        try {
          const gBrief = gameCalendar && gameCalendar.formatBriefText ? gameCalendar.formatBriefText() : '';
          if (gBrief) parts.push('二游日历：\n' + gBrief.slice(0, 400));
        } catch {}
        try {
          if (typeof gameDailyTracker !== 'undefined' && gameDailyTracker) {
            parts.push('二游日课与月卡/战令：' + gameDailyTracker.formatCompactSnapshot());
          }
        } catch {}
        try {
          const hw = await hwmon.readSnapshot();
          if (hw && hw.ok) {
            const pumpPart = hw.pump && Number.isFinite(Number(hw.pump.rpm)) ? `，水泵 ${Math.round(hw.pump.rpm)} RPM` : '';
            parts.push(`主力机状态：CPU ${hw.maxTemp != null ? Math.round(hw.maxTemp) + '°C' : '-'} / ${hw.cpuLoad != null ? Math.round(hw.cpuLoad) + '%' : '-'}，GPU ${hw.gpuTemp != null ? Math.round(hw.gpuTemp) + '°C' : '-'}${pumpPart}`);
          }
        } catch {}
        try {
          const dsLine = getDeepSeekBalance().formatCompactLine();
          if (dsLine) parts.push(dsLine);
        } catch {}
        try {
          const hcLine = await buildHealthContextTagForDsh({ compact: true });
          if (hcLine) parts.push('Apple Watch 实时健康与作息：' + hcLine);
        } catch {}
        return parts.join('\n\n');
      },
    });
  }
  return _agyBridge;
}

let _deepSeekBalance = null;
function getDeepSeekBalance() {
  if (!_deepSeekBalance) {
    _deepSeekBalance = createDeepSeekBalance({
      configFile: path.join(USER_ACCOUNTS_DIR, 'deepseek-balance.json'),
      hostLabel: '主力电脑',
      log,
    });
  }
  return _deepSeekBalance;
}

// 2026-12-07：Telegram 消息目标（/work、/chat、/agy、/target 切换，持久化到 petPrefs）
function getTelegramChatTarget() {
  const cur = petPrefs && petPrefs.telegramChatTarget;
  if (cur === 'work' || cur === 'agy') return cur;
  return 'chat';
}
function setTelegramChatTarget(mode) {
  const next = (mode === 'work' || mode === 'agy') ? mode : 'chat';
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

async function applyPcChatVoiceToggle(nextOn, { chatId, notifier, messageId = 0, oldText = '', source = 'cmd' } = {}) {
  const enabled = Boolean(nextOn);
  notifier.config.telegram.sendVoice = enabled;
  notifier.saveConfig();
  // 同步通知 Mac mini 中枢保持 sendVoice 状态一致
  try {
    const lanTok = deriveLanPowerToken();
    fetch('http://192.168.1.11:18790/api/jarvis/chat-voice', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(lanTok ? { Authorization: 'Bearer ' + lanTok } : {}) },
      body: JSON.stringify({ sendVoice: enabled }),
      signal: AbortSignal.timeout(3000),
    }).catch(() => {});
  } catch (e) {}
  if (messageId) {
    const baseText = String(oldText || '').replace(/\n\n(?:🔊|🔇) 已(?:开启|关闭) \/chat 语音朗读.*$/s, '');
    await notifier.editTelegramMessageText(
      chatId,
      messageId,
      baseText + '\n\n' + (enabled ? '🔊 已开启 /chat 语音朗读（BreezeBlue 外部 API）' : '🔇 已关闭 /chat 语音朗读（仅文字）'),
      buildVoiceToggleMarkup(enabled)
    ).catch(() => {});
  }
  const spokenLine = enabled
    ? '主人，我已经打开陪聊语音朗读啦，以后聊天的每句话都会用语音说给你听哦！'
    : '收到啦主人，已经关闭陪聊语音朗读，接下来只给你发文字消息哦！';
  const voiceRes = await synthesizeBreezeOnlyAudio(spokenLine);
  let audioSent = false;
  if (voiceRes && voiceRes.audio) {
    const ar = await notifier.sendTelegramAudio(
      voiceRes.audio,
      enabled ? '大肥鱼 · 已开启语音朗读' : '大肥鱼 · 已关闭语音朗读',
      { chatId, mime: voiceRes.mime }
    );
    audioSent = Boolean(ar && ar.ok);
  }
  const pcVoiceAllowed = Boolean(petPrefs && petPrefs.voiceEnabled !== false);
  if (pcVoiceAllowed) {
    try { emitChatTurn(spokenLine); } catch (e) {}
  }
  const srcLabel = source === 'button' ? '按钮切换' : source === 'nl' ? '口语指令' : '命令切换';
  const speakerNote = pcVoiceAllowed
    ? '\n• 🔈 电脑桌面大肥鱼已同步语音播报确认'
    : '\n• 🔇 PC 桌面大肥鱼处于静音锁定，仅发 Telegram 语音条确认';
  const reportText = (enabled
    ? `🔊 【语音朗读回报】已开启 /chat 外部语音朗读（${srcLabel}）`
    : `🔇 【语音朗读回报】已关闭 /chat 外部语音朗读（${srcLabel}）`)
    + `\n• 声源：BreezeBlue 云端外部 API（已同步 Mac mini）`
    + `\n• 语音播报回报：${audioSent ? '✅ 已发送 BreezeBlue 语音条确认' : '⚠️ 外部声源暂未返回音频，已保留文字回报'}`
    + speakerNote
    + `\n• 快捷命令：/voice_on /voice_off /voice`;
  await notifier.sendTelegramMessage(reportText, {
    chatId,
    replyMarkup: buildVoiceToggleMarkup(enabled),
  });
  return { ok: true, enabled, audioSent };
}

// 2026-12-07：主工作区（work 绑定会话）实时最终结果捕获 → 允许接收 work 时自动推 Telegram 完整最终结果 + Bark 简短引导直跳 Telegram
let workSessionMeta = { sessionId: '', title: '' };
let workTurnBuffer = { turn: null, messages: [], delta: '', startedAt: 0, lastActivityAt: 0, stepCount: 0, lastEventLabel: '待命' };
let lastWorkDelivered = { key: '', at: 0 };
const WORK_HEARTBEAT_STEPS_SEC = [30, 45, 60, 90, 120, 180];
const WORK_MAX_WAIT_MS = 20 * 60 * 1000; // 20 分钟单轮追踪上限（活跃自动续命）
let workProgressMonitor = null; // { chatId, startedAt, heartbeatTimer, watchdogTimer, stepIdx, idleWarnStage }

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
    ], [
      { text: '💬 切回大肥鱼', callback_data: 'agy:chat' },
      { text: '🧠 切去哈基米', callback_data: 'agy:lock' },
    ]],
  };
}

function buildWorkStatusSummaryText() {
  const title = getWorkBindingTitle();
  const running = Boolean(workTurnBuffer.startedAt > 0 || workProgressMonitor);
  const now = Date.now();
  const lines = [
    `📋 DSH 主工作区状态 · 【${title}】`,
    `• 连接流：${agentStreams.work ? '🟢 SSE 实时流在线' : '⚪ 未建立（切入 /work 自动拉起）'}`,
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
    lines.push('• 运行状态：🟢 空闲待命中（直接发消息即可向主工作区下达任务）');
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
  const mon = {
    chatId: targetChatId,
    startedAt: workTurnBuffer.startedAt || now,
    heartbeatTimer: null,
    watchdogTimer: null,
    stepIdx: 0,
    idleWarnStage: 0,
  };
  workProgressMonitor = mon;

  const scheduleNext = () => {
    if (workProgressMonitor !== mon) return;
    const delaySec = WORK_HEARTBEAT_STEPS_SEC[Math.min(mon.stepIdx, WORK_HEARTBEAT_STEPS_SEC.length - 1)];
    mon.stepIdx += 1;
    mon.heartbeatTimer = setTimeout(() => {
      mon.heartbeatTimer = null;
      if (workProgressMonitor !== mon) return;
      if (!mobileNotifier || !mobileNotifier.telegramReady()) {
        scheduleNext();
        return;
      }
      const curNow = Date.now();
      const elapsedStr = formatWorkElapsed(curNow - mon.startedAt);
      const actTs = workTurnBuffer.lastActivityAt || mon.startedAt;
      const idleSec = Math.max(0, Math.round((curNow - actTs) / 1000));
      const aliveHint = idleSec <= 30 ? '持续活跃中' : `距上次输出 ${idleSec}s`;
      const stepPart = workTurnBuffer.stepCount > 0 ? ` · 已推进 ${workTurnBuffer.stepCount} 步（${workTurnBuffer.lastEventLabel || '执行中'}）` : ` · ${workTurnBuffer.lastEventLabel || '思考执行中'}`;
      if (canTelegramReceiveChannel('work') || (pendingTelegramChat && pendingTelegramChat.channel === 'work')) {
        touchWorkStrictActivity(mon.chatId);
        mobileNotifier.sendTelegramMessage(
          `📋 主工作区【${getWorkBindingTitle()}】仍在执行（已用 ${elapsedStr}${stepPart} · ${aliveHint}）`,
          {
            ...(mon.chatId ? { chatId: mon.chatId } : {}),
            silent: true,
            replyMarkup: buildWorkProgressMarkup(),
          }
        ).catch(() => {});
      }
      scheduleNext();
    }, delaySec * 1000);
    if (mon.heartbeatTimer && typeof mon.heartbeatTimer.unref === 'function') mon.heartbeatTimer.unref();
  };

  scheduleNext();
  mon.watchdogTimer = setInterval(() => {
    if (workProgressMonitor !== mon) return;
    const curNow = Date.now();
    const actTs = workTurnBuffer.lastActivityAt || mon.startedAt;
    const idleSec = (curNow - actTs) / 1000;
    if (idleSec >= 360 && mon.idleWarnStage < 2) {
      mon.idleWarnStage = 2;
      if (mobileNotifier && mobileNotifier.telegramReady() && (canTelegramReceiveChannel('work') || (pendingTelegramChat && pendingTelegramChat.channel === 'work'))) {
        mobileNotifier.sendTelegramMessage(
          `⏳ 主工作区【${getWorkBindingTitle()}】已连续 6 分钟无新输出，可能在等桌面确认或长脚本卡住；可点下方截屏看电脑画面（完成后结果仍会自动送达）。`,
          { ...(mon.chatId ? { chatId: mon.chatId } : {}), silent: true, replyMarkup: buildWorkProgressMarkup() }
        ).catch(() => {});
      }
    } else if (idleSec >= 180 && mon.idleWarnStage < 1) {
      mon.idleWarnStage = 1;
      if (mobileNotifier && mobileNotifier.telegramReady() && (canTelegramReceiveChannel('work') || (pendingTelegramChat && pendingTelegramChat.channel === 'work'))) {
        mobileNotifier.sendTelegramMessage(
          `⏳ 主工作区【${getWorkBindingTitle()}】已静默 3 分钟（无新事件输出），可能正在深度思考或等待审批，点下方可查进度或截屏查看～`,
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
    if (/tool|exec|cmd|shell/i.test(type)) workTurnBuffer.lastEventLabel = '工具执行';
    else if (/approv|perm/i.test(type)) workTurnBuffer.lastEventLabel = '等待审批';
    else if (/think|reason/i.test(type)) workTurnBuffer.lastEventLabel = '深度思考';
    else workTurnBuffer.lastEventLabel = type.slice(0, 20);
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

async function fallbackTelegramChatReply({ userText = '', domainCtx = '', reason = 'empty' } = {}) {
  const petName = typeof getPetName === 'function' ? getPetName() : '大肥鱼';
  log(`telegram /chat fallback triggered reason=${reason} user="${String(userText || '').slice(0, 40)}"`);
  try {
    if (aiService && typeof aiService.complete === 'function') {
      const capHint = /(?:能干什么|能做什么|有什么功能|新功能|会什么|检查一下你)/.test(String(userText || ''))
        ? '[你当前已实装的真实能力速览：聊天陪伴与外部自然语音、持久化提醒（含每天定时吃药强提醒）、Apple iCloud 日历双向同步、Google Maps 精确到达路线规划、全球天气与联网速查、股票/外汇行情与持仓锁盈哨兵、生活单据拍照入日历、多邮箱通用 IMAP 自动已读归档与定时汇总、日本快递双路自动抓单与置き配识图定位、二游更新日历、电脑硬件温度/风扇控制/远程截屏与休眠关机、以及和首席参谋「哈基米」一键无缝交接棒。请用大肥鱼自然活泼的口吻简短回应，不要编造不存在的能力。]'
        : '';
      const prompt = [
        formatCurrentTimeTag(),
        capHint,
        domainCtx,
        `[主人正通过 Telegram 跟你聊天，刚才底层通道${reason === 'timeout' ? '响应超时' : '返回了空内容/工具噪音'}，由你直接自然接话，不要提及超时/报错/DSML/技术细节]\n主人说：${String(userText || '').trim()}`,
      ].filter(Boolean).join('\n\n');
      const res = await aiService.complete({
        systemPrompt: fishPersonaCard.buildSystemPrompt(
          `你是桌面宠物「${petName}」（活泼、带一点傲娇又贴心照顾主人的小蓝鱼女仆）。`,
          { charName: petName, taskInstruction: '请用自然简洁的中文口语直接回复主人（2到5句），不要输出 Markdown 代码块或工具调用标签。' }
        ),
        prompt,
        timeoutMs: 20000,
        maxTokens: 420,
        temperature: 0.72,
      });
      const clean = stripDsmlArtifacts(res && res.ok ? res.text : '');
      if (clean) return clean;
    }
  } catch (e) {
    log('telegram /chat fallback aiService err: ' + ((e && e.message) || e));
  }
  return reason === 'timeout'
    ? '哎呀刚刚我走神卡壳了一下～你再说一遍，我认真听着呢！'
    : '唔，刚刚嘴瓢卡壳了一下，再跟我说一句嘛～';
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
      const rawJoined = pending.messages.length ? pending.messages.join('\n\n') : pending.delta;
      const replyText = stripDsmlArtifacts(rawJoined)
        .replace(/\[\[(?:CAL_UPDATE|CAL_DELETE|CAL_CREATE|ROUTE_PLAN|LEDGER_ADD|REMIND_ADD|MAIL_ARCHIVE_EXEC|RULE_ADD|RULE_DEL|GAME_CAL_SET|ASK_AGY)\b[^\]]*\]\]/gi, '')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
      if (replyText) {
        pending.deliver(replyText).catch(() => {});
      } else {
        // DSH 返回纯 DSML 幻觉工具调用被剥离为空，或异常空回合：立即走兜底模型自然接话，绝不沉默卡死！
        fallbackTelegramChatReply({
          userText: pending.userText || '',
          domainCtx: pending.domainCtx || '',
          reason: type === 'turn/error' ? 'turn_error' : 'empty_after_strip',
        }).then((fb) => pending.deliver(fb)).catch(() => {});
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
    const replyText = stripDsmlArtifacts(chatTurnPassiveBuffer.messages.length ? chatTurnPassiveBuffer.messages.join('\n\n') : chatTurnPassiveBuffer.delta)
      .replace(/\[\[(?:CAL_UPDATE|CAL_DELETE|CAL_CREATE|ROUTE_PLAN|LEDGER_ADD|REMIND_ADD|MAIL_ARCHIVE_EXEC|RULE_ADD|RULE_DEL|GAME_CAL_SET|ASK_AGY)\b[^\]]*\]\]/gi, '')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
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
  let hwSnap = null;
  try {
    const cfg = hwConfigStore.get();
    const hw = await hwmon.readSnapshot({ pumpChannel: cfg.pumpChannel });
    hwSnap = hw;
    if (hw && hw.ok) {
      if (hw.maxTemp != null) parts.push(`CPU 温度：${Math.round(hw.maxTemp)}°C`);
      if (hw.cpuLoad != null) parts.push(`CPU 占用：${Math.round(hw.cpuLoad)}%`);
      if (hw.cpuPower != null) parts.push(`CPU 功耗：${Math.round(hw.cpuPower)}W`);
      if (hw.gpuTemp != null) parts.push(`显卡温度：${Math.round(hw.gpuTemp)}°C`);
      if (hw.gpuLoad != null) parts.push(`显卡占用：${Math.round(hw.gpuLoad)}%`);
      if (hw.gpuPower != null) parts.push(`显卡功耗：${Math.round(hw.gpuPower)}W`);
      if (hw.pump && Number.isFinite(Number(hw.pump.rpm))) {
        lastKnownPumpName = hw.pump.name;
        const pRpm = Math.round(Number(hw.pump.rpm));
        const minRpm = Number(cfg.pumpMinRpm) || 1200;
        const statusTag = pRpm <= 0 ? '🚨 停转!' : (pRpm < minRpm ? '⚠️ 偏低' : '✅ 正常');
        const pctPart = hw.pump.controlPct != null ? ` / ${Math.round(hw.pump.controlPct)}%` : '';
        parts.push(`💧 水冷泵（${hw.pump.name}）：${pRpm} RPM${pctPart}（${statusTag}）`);
      }
      if (hw.memUsedGB != null && hw.memTotalGB != null) {
        parts.push(`内存：${hw.memUsedGB} / ${hw.memTotalGB} GB`);
      }
    }
  } catch {}
  try {
    const fanRes = await runFanCtl(['list']);
    if (fanRes && fanRes.ok && Array.isArray(fanRes.value) && fanRes.value.length) {
      const fanLines = fanRes.value
        .filter((f) => f && (Number(f.rpm) > 0 || isProtectedPumpChannel(f.name)))
        .map((f) => {
          const rpm = f.rpm != null ? `${Math.round(f.rpm)} RPM` : '';
          const pct = f.value != null ? `${Math.round(f.value)}%` : '';
          const tag = isProtectedPumpChannel(f.name) ? ' [💧水泵·受保护]' : '';
          return `• ${f.name}${tag}: ${[rpm, pct].filter(Boolean).join(' / ') || '在线'}`;
        });
      if (fanLines.length) parts.push('ASUS 风扇：\n' + fanLines.join('\n'));
      // 聊天里问温度/风扇时，把「为什么现在是满转」说清楚（自动拉满是静默的，只在被问到时解释）。
      if (thermalFanBoostActive) {
        const curCfg = hwConfigStore.get();
        parts.push(`（刚才温度超过 ${curCfg.autoFanCpuTriggerC}°C，风扇已经被自动拉满到 ${curCfg.autoFanTargetPct}% 了；降到 ${curCfg.autoFanCpuRestoreC}°C 以下会自己恢复）`);
      }
    } else if (hwSnap && Array.isArray(hwSnap.fans)) {
      const pumpKey = hwSnap.pump ? String(hwSnap.pump.name || '').toLowerCase() : '';
      const activeFans = hwSnap.fans.filter((f) => f && Number(f.value) > 0 && String(f.name || '').toLowerCase() !== pumpKey);
      if (activeFans.length) {
        const fanLines = activeFans.map((f) => {
          const pct = f.controlPct != null ? ` / ${Math.round(f.controlPct)}%` : '';
          return `• ${f.name}: ${Math.round(Number(f.value))} RPM${pct}`;
        });
        parts.push('主板风扇：\n' + fanLines.join('\n'));
      }
    }
  } catch {}
  return parts.length ? ('家里电脑当前状态：\n' + parts.join('\n')) : '传感器暂时读不到数据呢……';
}

// 2026-12-22：/agy 对话模式下隔离文件/图片自动存档，持久化到磁盘防重启丢失，待用户手动确认后再决定给参谋看或交给大肥鱼备份
const PENDING_AGY_ATTACHMENTS_FILE = path.join(app.getPath('userData'), 'pending-agy-attachments.json');
const pendingAgyAttachments = new Map(); // token -> { chatId, isDoc, fileId, originalName, ext, mime, capText, fileSize, items, expiresAt }
const pendingAgyAttachmentNote = new Map(); // chatId -> { token, messageId, origText, expiresAt }
const AGY_ATTACHMENT_TTL_MS = 30 * 60 * 1000;

async function deliverPendingAgyAttachmentToBridge(entry, { chatId, notifier, messageId = null, origText = '' }) {
  const entryItems = Array.isArray(entry.items) && entry.items.length ? entry.items : [entry];
  const savedList = [];
  for (const it of entryItems) {
    const dl = await notifier.downloadTelegramFile(it.fileId);
    if (!dl || !dl.ok) continue;
    const originalName = it.isDoc ? it.originalName : path.basename(dl.filePath || it.originalName || 'photo.jpg');
    const ext = path.extname(originalName) || path.extname(dl.filePath || '') || it.ext;
    try {
      const tmpPath = saveTempAgyAttachment(dl.buffer, originalName, ext);
      savedList.push({ tmpPath, originalName, isDoc: it.isDoc });
    } catch {}
  }
  if (!savedList.length) {
    await notifier.sendTelegramMessage('下载或保存附件失败，暂时无法交给参谋查看。', { chatId });
    return;
  }
  const notePreview = entry.capText ? `\n• 补充备注：${String(entry.capText).slice(0, 120)}` : '';
  if (messageId) {
    await notifier.editTelegramMessageText(
      chatId,
      messageId,
      (origText || '附件处理') + `${notePreview}\n\n🧠 已一次性转交 ${savedList.length} 份附件给哈基米（反重力参谋）统一分析（未写入备份箱）`
    ).catch(() => {});
  }
  let prompt = '';
  if (savedList.length === 1) {
    const one = savedList[0];
    const kindWord = one.isDoc ? `文件（${one.originalName}）` : '图片';
    prompt = entry.capText
      ? `[主人通过 Telegram 发来一张/一份${kindWord}，已临时保存在本机路径：${one.tmpPath}，请先用 read_file 读取该文件再结合主人的附言回复]\n主人附言：${entry.capText}`
      : `[主人通过 Telegram 发来一张/一份${kindWord}，已临时保存在本机路径：${one.tmpPath}，请先用 read_file 查看内容并给出你的分析或回应]`;
  } else {
    const pathLines = savedList.map((s, idx) => `${idx + 1}. ${s.tmpPath}`).join('\n');
    prompt = `[主人通过 Telegram 组团发来共 ${savedList.length} 份图片/附件，已全部临时保存在以下本机路径，请并行用 read_file 一次性读取全部文件并统一整合分析回复]\n${pathLines}`
      + (entry.capText ? `\n主人附言：${entry.capText}` : '');
  }
  await getAgyBridge().runAndDeliver({
    chatId,
    prompt,
    notifier,
    isLocked: getTelegramChatTarget() === 'agy',
  });
}

function loadPendingAgyAttachmentsFromDisk() {
  try {
    if (!fs.existsSync(PENDING_AGY_ATTACHMENTS_FILE)) return;
    const raw = JSON.parse(fs.readFileSync(PENDING_AGY_ATTACHMENTS_FILE, 'utf8'));
    const now = Date.now();
    if (raw && typeof raw === 'object') {
      for (const [k, v] of Object.entries(raw)) {
        if (v && Number(v.expiresAt) > now) pendingAgyAttachments.set(k, v);
      }
    }
  } catch {}
}

function savePendingAgyAttachmentsToDisk() {
  try {
    const obj = {};
    for (const [k, v] of pendingAgyAttachments.entries()) obj[k] = v;
    fs.writeFileSync(PENDING_AGY_ATTACHMENTS_FILE, JSON.stringify(obj), 'utf8');
  } catch {}
}

loadPendingAgyAttachmentsFromDisk();

function cleanupExpiredAgyAttachments() {
  const now = Date.now();
  let changed = false;
  for (const [k, v] of pendingAgyAttachments.entries()) {
    if (!v || v.expiresAt <= now) {
      pendingAgyAttachments.delete(k);
      changed = true;
    }
  }
  if (changed) savePendingAgyAttachmentsToDisk();
}

function formatByteSizeShort(bytes) {
  const n = Number(bytes) || 0;
  if (n <= 0) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

function saveTempAgyAttachment(buffer, originalName, ext) {
  const osMod = require('os');
  const inboxDir = path.join(osMod.tmpdir(), 'fishpet-agy-inbox');
  fs.mkdirSync(inboxDir, { recursive: true });
  // 清理 2 小时前的临时文件，避免占盘
  const cutoff = Date.now() - 2 * 3600 * 1000;
  try {
    for (const f of fs.readdirSync(inboxDir)) {
      const fp = path.join(inboxDir, f);
      try {
        const st = fs.statSync(fp);
        if (st.isFile() && st.mtimeMs < cutoff) fs.unlinkSync(fp);
      } catch {}
    }
  } catch {}
  const base = path.basename(String(originalName || 'attachment'), path.extname(String(originalName || '')))
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .slice(0, 48) || 'attachment';
  const cleanExt = String(ext || '.bin').replace(/[^a-zA-Z0-9._-]/g, '') || '.bin';
  const outName = `${Date.now()}-${base}${cleanExt.startsWith('.') ? cleanExt : '.' + cleanExt}`;
  const outPath = path.join(inboxDir, outName);
  fs.writeFileSync(outPath, buffer);
  return outPath;
}

async function archiveTelegramAttachmentToVault({ chatId, buffer, isDoc, capText, originalName, ext, mime, notifier }) {
  try {
    const rec = backupVault.saveBuffer({
      buffer,
      kind: isDoc ? 'file' : 'photo',
      label: capText,
      caption: capText,
      originalName,
      ext,
      mime,
    });
    let megaLine = '';
    if (megaBackup.isConfigured()) {
      const up = await megaBackup.uploadBuffer({ relPath: rec.relPath, fileName: rec.fileName, buffer });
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
    emitChatTurn('收到你在手机发来的「' + rec.label + '」，已经安全存进电脑备份箱啦～');
    return { ok: true, rec };
  } catch (error) {
    await notifier.sendTelegramMessage('本地写入备份失败：' + ((error && error.message) || '未知错误'), { chatId });
    return { ok: false, error: (error && error.message) || 'unknown' };
  }
}

async function handleTelegramRemoteCommand({ chatId, text, caption, photo, document, attachments, voice, notifier, _handoffDepth = 0, _fromAgyBridge = false }) {
  let trimmed = String(text || '').trim();
  if (chatId) lastStrictChatId = String(chatId);
  // 任意 Telegram 输入均刷新当前单侧模式的空闲倒计时（/chat 5 分钟无输入静默解除；/work 10 分钟空闲解除）
  if (telegramReceiveScope === 'chat') touchChatStrictInput(chatId);
  else if (telegramReceiveScope === 'work') touchWorkStrictActivity(chatId);
  // 不再用 emitChatTurn(assistant/message) 把用户手机消息当大肥鱼发言念出来；走 chat 通道时 DSH 自身会同步 user/message 到面板
  const capText = String(caption || '').trim();

  if (voice && !trimmed && !photo && !document) {
    if (await getTelegramBotExt().handleCommand({ chatId, text: '', voice, notifier })) return;
  }

  // 0. 若主人刚点了附件截停卡的「✍️ 补备注再发」，自动把下一条文字拼到待发附件上一起发给哈基米
  if (trimmed && !photo && !document && !(Array.isArray(attachments) && attachments.length)) {
    const waitMealRev = pendingMealRevision.get(String(chatId));
    if (waitMealRev) {
      if (waitMealRev.expiresAt < Date.now()) {
        pendingMealRevision.delete(String(chatId));
      } else if (/^\/(?:cancel|取消)$/i.test(trimmed)) {
        pendingMealRevision.delete(String(chatId));
        await notifier.sendTelegramMessage('已取消热量修正，原饮食记录保持不变。', { chatId });
        return;
      } else if (!trimmed.startsWith('/')) {
        pendingMealRevision.delete(String(chatId));
        await notifier.sendTelegramMessage(`🧠 正在结合你的口味/份量说明「${trimmed.slice(0, 60)}」交由 AI 重新核算卡路里…`, { chatId, silent: true });
        const rev = await callMacHealthFitness('/api/health/fitness/meal/revise', 'POST', {
          mealId: waitMealRev.mealId,
          userNote: trimmed,
        }, 30000);
        if (rev && rev.ok && rev.meal) {
          await notifier.sendTelegramMessage(
            formatMealCardText(rev.meal, `✅ AI 已完成口味/热量重算（${rev.beforeKcal} → ${rev.afterKcal} kcal）`),
            { chatId, replyMarkup: buildMealCardMarkup(rev.meal.id) }
          );
        } else {
          await notifier.sendTelegramMessage('⚠️ 修正卡路里失败：' + ((rev && rev.error) || 'Mac mini 中枢暂不可达'), { chatId });
        }
        return;
      }
    }

    // 快捷健康指令：/meal、/weight、/workout、/gym
    const mealCmd = trimmed.match(/^\/meal(?:@\w+)?(?:\s+([\s\S]+))?$/i);
    if (mealCmd) {
      const arg = String(mealCmd[1] || '').trim();
      if (!arg) {
        await notifier.sendTelegramMessage(
          '🍱 **饮食记账示范**：\n• 直接拍食物照片发给我 → 点 **「🍱 记饮食/算热量」**\n• 或文字录入：`/meal 豚骨拉面加叉烧 少油 半份面`',
          { chatId }
        );
        return;
      }
      await notifier.sendTelegramMessage('🧠 正在估算餐食热量与三大营养素…', { chatId, silent: true });
      const r = await callMacHealthFitness('/api/health/fitness/meal/text', 'POST', { text: arg }, 28000);
      if (r && r.ok && r.meal) {
        await notifier.sendTelegramMessage(formatMealCardText(r.meal), { chatId, replyMarkup: buildMealCardMarkup(r.meal.id) });
      } else {
        await notifier.sendTelegramMessage('⚠️ 记录饮食失败：' + ((r && r.error) || '中枢暂不可达'), { chatId });
      }
      return;
    }
    const wtCmd = trimmed.match(/^\/weight(?:@\w+)?(?:\s+([\s\S]+))?$/i);
    if (wtCmd) {
      const arg = String(wtCmd[1] || '').trim();
      const nums = arg.match(/(\d+(?:\.\d+)?)/g) || [];
      if (!nums.length) {
        await notifier.sendTelegramMessage('⚖️ 记录体重示范：`/weight 68.4` 或 `/weight 68.4 18.5`（体重kg + 体脂%）', { chatId });
        return;
      }
      const r = await callMacHealthFitness('/api/health/fitness/weight', 'POST', {
        kg: Number(nums[0]),
        bodyFatPct: nums[1] ? Number(nums[1]) : null,
      }, 8000);
      if (r && r.ok && r.weight) {
        await notifier.sendTelegramMessage(`⚖️ 已记录今日体重：**${r.weight.kg} kg**${r.weight.bodyFatPct ? `（体脂 ${r.weight.bodyFatPct}%）` : ''}，已同步到桌宠每日卡片与 J.A.R.V.I.S. 🩺 健康管理。`, { chatId });
      } else {
        await notifier.sendTelegramMessage('⚠️ 记录体重失败：' + ((r && r.error) || '中枢暂不可达'), { chatId });
      }
      return;
    }
    const wkCmd = trimmed.match(/^\/workout(?:@\w+)?(?:\s+([\s\S]+))?$/i);
    if (wkCmd) {
      const arg = String(wkCmd[1] || '').trim();
      if (!arg) {
        await notifier.sendTelegramMessage('🏃 记录运动示范：`/workout 力量训练 45 320`（项目 分钟 消耗kcal）', { chatId });
        return;
      }
      const parts = arg.split(/\s+/);
      const title = parts[0] || '日常训练';
      const minutes = Number(parts[1]) || 30;
      const caloriesKcal = Number(parts[2]) || Math.round(minutes * 6);
      const r = await callMacHealthFitness('/api/health/fitness/workout', 'POST', { title, minutes, caloriesKcal }, 8000);
      if (r && r.ok && r.workout) {
        await notifier.sendTelegramMessage(`🏃 已记录今日运动：**${r.workout.title}** · ${r.workout.minutes} 分钟 · 约 ${r.workout.caloriesKcal} kcal，已同步到健康管理页。`, { chatId });
      } else {
        await notifier.sendTelegramMessage('⚠️ 记录运动失败：' + ((r && r.error) || '中枢暂不可达'), { chatId });
      }
      return;
    }
    const gymCmd = trimmed.match(/^\/gym(?:@\w+)?(?:\s+([\s\S]+))?$/i);
    if (gymCmd) {
      const r = await callMacHealthFitness('/api/health/gyms', 'GET', null, 8000);
      if (r && r.ok && Array.isArray(r.gyms)) {
        const lines = ['🏋️ **双健身房会员接口状态**（已预留 2 个会员槽位）：'];
        for (const g of r.gyms) {
          lines.push(`• #${g.slot} **${g.name}**（${g.status === 'active' ? '已启用' : '待绑定'}）｜本月打卡 ${g.stats.monthVisits} 次${g.monthlyFeeJpy ? `｜月费 ¥${g.monthlyFeeJpy.toLocaleString()}` : ''}${g.stats.costPerVisitJpy ? `（单次 ¥${g.stats.costPerVisitJpy}）` : ''}`);
        }
        lines.push('\n可在 J.A.R.V.I.S.「🩺 健康管理」直接完善两家健身房信息，或一会儿直接告诉我两家健身房名称和会员规则来对接！');
        await notifier.sendTelegramMessage(lines.join('\n'), { chatId });
      } else {
        await notifier.sendTelegramMessage('⚠️ 读取健身房接口失败：' + ((r && r.error) || '中枢暂不可达'), { chatId });
      }
      return;
    }

    const waitNote = pendingAgyAttachmentNote.get(String(chatId));
    if (waitNote) {
      if (waitNote.expiresAt < Date.now()) {
        pendingAgyAttachmentNote.delete(String(chatId));
      } else if (/^\/(?:cancel|取消)$/i.test(trimmed)) {
        pendingAgyAttachmentNote.delete(String(chatId));
        await notifier.sendTelegramMessage('已取消补充备注，附件仍保留在原确认卡中（可直接点按钮处理）。', { chatId });
        return;
      } else if (!trimmed.startsWith('/')) {
        pendingAgyAttachmentNote.delete(String(chatId));
        const attEntry = pendingAgyAttachments.get(waitNote.token);
        if (attEntry && attEntry.chatId === String(chatId)) {
          pendingAgyAttachments.delete(waitNote.token);
          savePendingAgyAttachmentsToDisk();
          attEntry.capText = attEntry.capText ? `${attEntry.capText}\n${trimmed}` : trimmed;
          await notifier.sendTelegramMessage(`✍️ 已附加上备注并连同附件一起交给哈基米查看～`, { chatId, silent: true });
          await deliverPendingAgyAttachmentToBridge(attEntry, {
            chatId,
            notifier,
            messageId: waitNote.messageId,
            origText: waitNote.origText,
          });
          return;
        }
      }
    }
  }

  // A. 收到图片或文件（支持 Telegram 组团多图 media_group_id 合并为一次确认与一次转发）：
  //    - 处于 /agy（反重力参谋）对话模式时：严格隔离自动备份与云端上传，先询问用户要给参谋查看还是交给大肥鱼存档
  //    - 其他模式（/chat、/work）：保持原有本机安全备份回路（绝不传给外部 AI/视觉模型）
  if (photo || document || (Array.isArray(attachments) && attachments.length)) {
    const items = (Array.isArray(attachments) && attachments.length)
      ? attachments.map((it) => ({
          isDoc: Boolean(it.isDoc || it.document),
          fileId: it.fileId || (it.document ? it.document.file_id : (it.photo && it.photo.file_id)),
          originalName: it.rawName || (it.document ? String(it.document.file_name || 'document.bin') : 'photo.jpg'),
          ext: path.extname(it.rawName || (it.document ? String(it.document.file_name || '') : '')) || ((it.isDoc || it.document) ? '.bin' : '.jpg'),
          mime: it.mime || (it.document ? String(it.document.mime_type || 'application/octet-stream') : 'image/jpeg'),
          fileSize: Number(it.fileSize || 0),
        })).filter((it) => it.fileId)
      : [{
          isDoc: Boolean(document),
          fileId: document ? document.file_id : photo.file_id,
          originalName: document ? String(document.file_name || 'document.bin') : 'photo.jpg',
          ext: path.extname(document ? String(document.file_name || '') : '') || (document ? '.bin' : '.jpg'),
          mime: document ? String(document.mime_type || 'application/octet-stream') : 'image/jpeg',
          fileSize: document ? Number(document.file_size || 0) : Number(photo.file_size || 0),
        }];
    if (!items.length) return;
    const first = items[0];
    const isBatch = items.length > 1;
    const isDoc = first.isDoc;
    const fileId = first.fileId;
    const mime = first.mime || (isDoc ? 'application/octet-stream' : 'image/jpeg');
    let effectiveCapText = capText;

    // 附言喊错人交接：例如在大肥鱼 /chat 模式下发截图并附言「哈基米 ...」，自动切给哈基米并把截图一并转交！
    if (effectiveCapText && getTelegramChatTarget() !== 'agy') {
      const capHandoff = detectAgentHandoff(effectiveCapText, getTelegramChatTarget(), getPetName());
      if (capHandoff && capHandoff.toTarget === 'agy') {
        const fromLabel = getTargetLabel(capHandoff.fromTarget, getPetName());
        setTelegramChatTarget('agy');
        clearStrictUnlockTimer();
        telegramReceiveScope = 'both';
        effectiveCapText = capHandoff.forwardedText || effectiveCapText;
        log(`agent attachment handoff ${capHandoff.fromTarget} -> agy alias=${capHandoff.calledAlias}`);
        await notifier.sendTelegramMessage(
          `🔀 检测到图片附言在喊「${capHandoff.calledAlias}」，已自动从 ${fromLabel} 交接给 哈基米（反重力参谋）并准备转交图片～`,
          { chatId, silent: true, replyMarkup: buildSwitchBackMarkup(capHandoff.fromTarget, getPetName()) }
        );
      }
    }

    // 统一智能发图路由菜单：
    // - 处于 /agy 模式时：所有图片与文件均隔离询问；
    // - 处于 /chat 或 /work（大肥鱼）模式时：凡发来图片（非显式打印/课本/单据/快递附言），也弹出三路选人菜单并自动切换目标！
    const isImageItem = items.some((it) => !it.isDoc || /^image\//i.test(String(it.mime || '')));
    const explicitSpecialCap = effectiveCapText && /(?:打印|印一下|打出来|\/print|课本|教材|讲义|教科書|\/lecture|置き配|放哪|门口|邮箱|郵便受け|快递柜|宅配ボックス|定位|快递照|识别单据|扫描单据|单据入日历|\/scan)/i.test(effectiveCapText);
    const shouldShowRouteMenu = (getTelegramChatTarget() === 'agy') || (isImageItem && !explicitSpecialCap);
    if (shouldShowRouteMenu) {
      cleanupExpiredAgyAttachments();
      const token = require('crypto').randomBytes(4).toString('hex');
      const totalSize = items.reduce((a, b) => a + (Number(b.fileSize) || 0), 0);
      pendingAgyAttachments.set(token, {
        chatId: String(chatId),
        isDoc,
        fileId,
        originalName: first.originalName,
        ext: first.ext,
        mime: first.mime,
        capText: effectiveCapText,
        fileSize: totalSize,
        items,
        expiresAt: Date.now() + AGY_ATTACHMENT_TTL_MS,
      });
      savePendingAgyAttachmentsToDisk();
      const sizePart = formatByteSizeShort(totalSize);
      const kindLabel = isBatch
        ? `一组共 ${items.length} 份图片/附件`
        : (isDoc ? `文件「${first.originalName}」` : '图片');
      const curTarget = getTelegramChatTarget();
      const curTargetLabel = curTarget === 'agy'
        ? '🧠 哈基米（反重力参谋）'
        : (curTarget === 'work' ? '🛠️ 大肥鱼主工作区（/work）' : '🐟 大肥鱼闲聊（/chat）');
      const busyTip = getAgyBridge().isBusy()
        ? '\n• ⏳ 哈基米正在处理上一轮，点「发给哈基米」会自动进入插话队列（重启不丢）'
        : '';
      const capLine = (effectiveCapText ? `\n• 附言：${effectiveCapText.slice(0, 120)}` : '') + busyTip;
      const sendBtnText = isBatch ? `🧠 发哈基米·切/agy（${items.length}份）` : '🧠 发哈基米（切 /agy）';
      const noteBtnText = isBatch ? `✍️ 补备注发哈基米（${items.length}份）` : '✍️ 补备注发哈基米';
      const chatBtnText = isBatch ? `🐟 大肥鱼闲聊·切/chat` : '🐟 大肥鱼闲聊（切 /chat）';
      const workBtnText = isBatch ? `🛠️ 大肥鱼工作区·切/work` : '🛠️ 大肥鱼工作区（切 /work）';
      const backupBtnText = isBatch ? `📦 仅存备份箱（${items.length}份）` : '📦 仅存备份箱';
      const attKeyboard = {
        inline_keyboard: [
          [
            { text: sendBtnText, callback_data: 'agyfile:send:' + token },
            { text: noteBtnText, callback_data: 'agyfile:note:' + token },
          ],
          [
            { text: chatBtnText, callback_data: 'agyfile:chat:' + token },
            { text: workBtnText, callback_data: 'agyfile:work:' + token },
          ],
          ...(!isDoc ? [[
            { text: '🍱 记饮食/算热量', callback_data: 'agyfile:meal:' + token },
            { text: isBatch ? '📄 识别首张单据' : '📄 识别单据入日历', callback_data: 'agyfile:scan:' + token },
          ]] : []),
          [
            { text: backupBtnText, callback_data: 'agyfile:backup:' + token },
            { text: isBatch ? '❌ 全部取消' : '❌ 取消丢弃', callback_data: 'agyfile:cancel:' + token },
          ],
        ],
      };
      await notifier.sendTelegramMessage(
        `📎 已暂存${isBatch ? '这组附件' : '这份附件'}（未擅自上传备份，点选后自动切换对应对象）\n`
        + `• 当前对象：${curTargetLabel}\n`
        + `• 附件：${kindLabel}${sizePart ? `（${sizePart}）` : ''}${capLine}\n\n`
        + `请问要发给谁处理？（10 分钟内有效，90 秒未点选会轻轻提醒一次）`,
        { chatId, replyMarkup: attKeyboard }
      );
      // 90s gentle reminder if user forgot to click an action button
      setTimeout(() => {
        const still = pendingAgyAttachments.get(token);
        if (!still || still.expiresAt <= Date.now()) return;
        const waitingNote = pendingAgyAttachmentNote.get(String(chatId));
        if (waitingNote && waitingNote.token === token) return;
        notifier.sendTelegramMessage(
          `⏰ 轻提醒一下：你刚才发来的「${kindLabel}」还没点选去向哦（已等待 90 秒），要发给哈基米、大肥鱼闲聊/工作区还是存备份箱？点下方按钮即可 👇`,
          { chatId, replyMarkup: attKeyboard }
        ).catch(() => {});
      }, 90_000).unref?.();
      return;
    }

    if (isBatch) {
      let okCount = 0;
      const savedNames = [];
      for (const it of items) {
        const dl = await notifier.downloadTelegramFile(it.fileId);
        if (!dl || !dl.ok) continue;
        const originalName = it.isDoc ? it.originalName : path.basename(dl.filePath || it.originalName || 'photo.jpg');
        const ext = path.extname(originalName) || path.extname(dl.filePath || '') || it.ext;
        const rec = getBackupVault().saveBuffer({
          buffer: dl.buffer,
          kind: it.isDoc ? 'file' : 'photo',
          label: capText,
          caption: capText,
          originalName,
          ext,
          mime: it.mime,
        });
        if (rec) {
          okCount += 1;
          savedNames.push(rec.fileName);
          try {
            const mega = getMegaBackup();
            if (mega && mega.isConfigured()) {
              const up = await mega.uploadBuffer({ relPath: rec.relPath, fileName: rec.fileName, buffer: dl.buffer });
              if (up && up.ok) getBackupVault().setMegaInfo(rec.id, { nodeId: up.nodeId, remotePath: up.remotePath });
            }
          } catch {}
        }
      }
      await notifier.sendTelegramMessage(
        `✅ 已批量安全备份 ${okCount}/${items.length} 份附件到本机保险箱！\n• 文件：${savedNames.slice(0, 6).join('、')}${savedNames.length > 6 ? ' 等' : ''}`,
        { chatId }
      );
      return;
    }

    const dl = await notifier.downloadTelegramFile(fileId);
    if (!dl || !dl.ok) {
      await notifier.sendTelegramMessage('下载附件失败了，没备份成功：' + ((dl && dl.error) || '未知错误'), { chatId });
      return;
    }
    const originalName = isDoc ? String(document.file_name || '') : path.basename(dl.filePath || 'photo.jpg');
    const ext = path.extname(originalName) || path.extname(dl.filePath || '') || (isDoc ? '.bin' : '.jpg');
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
    // 若用户直接发来银行入出金明细 PDF（或附言说「对账/账单/理账」），直接本地 0-Token 自动平账对账！
    if (isPdfDoc && (/(?:入出金|明細|明细|通帳|通帐|三菱|mufg|ufj|smbc|三井住友|statement|bank)/i.test(originalName) || /(?:对账|理账|平账|记账|账单|明细|入出金|mufg|ufj|smbc)/i.test(capText))) {
      await getTelegramBotExt().handleBankPdfMessage({
        chatId,
        buffer: dl.buffer,
        fileName: originalName || 'bank-statement.pdf',
        caption: capText,
        notifier,
        onArchiveBackup: async () => {
          await archiveTelegramAttachmentToVault({ chatId, buffer: dl.buffer, isDoc, capText, originalName, ext, mime, notifier });
        },
      });
      return;
    }
    // 若用户发图时附言要求识别快递置き配放置位置（门口/邮箱/快递柜等），直接执行视觉定位
    if (!isDoc && capText && /(?:置き配|放哪|门口|邮箱|郵便受け|快递柜|宅配ボックス|定位|快递照)/i.test(capText)) {
      await getTelegramBotExt().handleDeliveryPhotoMessage({
        chatId,
        buffer: dl.buffer,
        mime,
        caption: capText,
        notifier,
      });
      return;
    }
    // 若用户发图时附言明确要求识别单据/入日历（如「识别」「扫描」「粗大」「不在票」「入日历」「账单」），直接执行拍照识别
    if (!isDoc && capText && /(?:识别|扫描|单据|入日历|写日历|粗大|不在票|快递单|账单|预约单|换机|通知单|\/scan)/i.test(capText)) {
      await getTelegramBotExt().handleScannedImage({
        chatId,
        buffer: dl.buffer,
        mime,
        caption: capText,
        notifier,
        onArchiveBackup: async () => {
          await archiveTelegramAttachmentToVault({ chatId, buffer: dl.buffer, isDoc, capText, originalName, ext, mime, notifier });
        },
      });
      return;
    }
    await archiveTelegramAttachmentToVault({
      chatId,
      buffer: dl.buffer,
      isDoc,
      capText,
      originalName,
      ext,
      mime,
      notifier,
    });
    if (!isDoc) {
      const scanTok = getTelegramBotExt().registerPendingScanBuffer({
        chatId,
        buffer: dl.buffer,
        mime,
        caption: capText,
      });
      if (scanTok) {
        await notifier.sendTelegramMessage('💡 如果这张是日本生活单据/不在票，或快递员拍的置き配照片，可点下方一键视觉识别：', {
          chatId,
          silent: true,
          replyMarkup: {
            inline_keyboard: [[
              { text: '📄 识别单据入日历', callback_data: 'scan:run:' + scanTok },
              { text: '📦 识别快递放哪了', callback_data: 'pkg:photo:' + scanTok },
            ]],
          },
        });
      }
    } else if (isPdfDoc) {
      const pdfTok = getTelegramBotExt().registerPendingPdfBuffer({
        chatId,
        buffer: dl.buffer,
        fileName: originalName || 'statement.pdf',
        caption: capText,
      });
      if (pdfTok) {
        await notifier.sendTelegramMessage('💡 如果这份 PDF 是银行入出金明细（MUFG / SMBC），点下方可一键自动平账对账：', {
          chatId,
          silent: true,
          replyMarkup: {
            inline_keyboard: [[{ text: '🧾 银行明细自动对账', callback_data: 'ldg:reconcile:' + pdfTok }]],
          },
        });
      }
    }
    return;
  }

  if (!trimmed) return;

  // A0. 紧急逃生舱：显式 /restart 与 /rollback 永远优先于所有扩展模块，防止扩展抛错时把远程恢复锁死
  if (/^\/restart(@\w+)?$/i.test(trimmed)) {
    await notifier.sendTelegramMessage('收到，家里电脑上的大肥鱼已建好回滚点，这就重启，几秒后回来～', { chatId });
    setTimeout(() => restartPetApp('telegram'), 700);
    return;
  }
  const rbM = trimmed.match(/^\/rollback(?:@\w+)?(?:\s+(.*))?$/i);
  if (rbM) {
    const arg = String(rbM[1] || '').trim();
    if (!arg || /^(list|ls|lsit|状态|列表)$/i.test(arg)) {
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

  // A1. 多 Agent 喊错人自动交接路由（如在 /agy 中喊「大肥鱼 ...」或在 /chat 中喊「哈基米 ...」）
  if (!_fromAgyBridge && _handoffDepth < 1 && !/^\//.test(trimmed)) {
    const handoff = detectAgentHandoff(trimmed, getTelegramChatTarget(), getPetName());
    if (handoff) {
      const fromLabel = getTargetLabel(handoff.fromTarget, getPetName());
      const toLabel = getTargetLabel(handoff.toTarget, getPetName());
      setTelegramChatTarget(handoff.toTarget);
      if (handoff.toTarget === 'agy') {
        clearStrictUnlockTimer();
        telegramReceiveScope = 'both';
      } else if (handoff.toTarget === 'chat') {
        enterChatStrictMode(chatId);
      } else if (handoff.toTarget === 'work') {
        armWorkStrictLock(chatId);
        try { if (!agentStreams.work) startAgentStream('work'); } catch {}
      }
      log(`agent handoff ${handoff.fromTarget} -> ${handoff.toTarget} alias=${handoff.calledAlias} switchOnly=${handoff.switchOnly}`);
      try {
        recordPartnerJournal(
          handoff.fromTarget === 'agy' ? 'agy' : 'fish',
          'handoff',
          `主人喊「${handoff.calledAlias}」，已自动从${fromLabel}交接给${toLabel}`
        );
      } catch {}
      const switchBackMarkup = buildSwitchBackMarkup(handoff.fromTarget, getPetName());
      if (handoff.switchOnly) {
        await notifier.sendTelegramMessage(
          `🔀 已自动从 ${fromLabel} 交接给 ${toLabel}～现在直接发消息就发给这边啦！`,
          { chatId, replyMarkup: switchBackMarkup }
        );
        if (handoff.toTarget === 'chat' || handoff.toTarget === 'work') {
          flushHeldMessages(handoff.toTarget, chatId).catch(() => {});
        }
        return;
      }
      await notifier.sendTelegramMessage(
        `🔀 检测到你在喊「${handoff.calledAlias}」，已自动从 ${fromLabel} 交接给 ${toLabel} 并转达消息～`,
        { chatId, silent: true, replyMarkup: switchBackMarkup }
      );
      if (handoff.toTarget === 'chat' || handoff.toTarget === 'work') {
        flushHeldMessages(handoff.toTarget, chatId).catch(() => {});
      }
      await handleTelegramRemoteCommand({
        chatId,
        text: handoff.forwardedText,
        caption: '',
        photo: null,
        document: null,
        voice: null,
        notifier,
        _handoffDepth: _handoffDepth + 1,
      });
      return;
    }
  }

  // A2. 反重力首席参谋显式指令（/agy、/agy_* 下级快捷命令、/consult，仅自用版）
  if (/^\/(?:agy(?:_[a-z]+)?|consult)(?:@\w+)?(?:\s|$)/i.test(trimmed)) {
    const handledAgy = await getAgyBridge().handleTelegramCommand({
      chatId,
      text: trimmed,
      notifier,
      getTarget: getTelegramChatTarget,
      setTarget: (nextMode) => {
        setTelegramChatTarget(nextMode);
        if (nextMode === 'agy') {
          clearStrictUnlockTimer();
          telegramReceiveScope = 'both';
        }
      },
    });
    if (handledAgy) return;
  }

  // A2.5 /qa 四段式质量门禁管理（先本地 → 哈基米审 → DSH修1次 → 哈基米复查 → 过审直通）
  if (/^\/qa(?:_(pass|reset|list|status))?(?:@\w+)?(?:\s+([\s\S]+))?$/i.test(trimmed)) {
    const qm = trimmed.match(/^\/qa(?:_(pass|reset|list|status))?(?:@\w+)?(?:\s+([\s\S]+))?$/i);
    const subCmd = String((qm && qm[1]) || '').toLowerCase();
    const restArg = String((qm && qm[2]) || '').trim();
    const gate = getQaGate();
    const markup = {
      inline_keyboard: [[
        { text: '🔄 刷新门禁面板', callback_data: 'qa:status' },
        { text: '🧠 参谋状态', callback_data: 'agy:status' },
      ]],
    };
    const [firstTok, ...otherToks] = restArg.split(/\s+/).filter(Boolean);
    const effectiveSub = subCmd || (/^(pass|reset|list|status)$/i.test(firstTok || '') ? firstTok.toLowerCase() : '');
    const targetKey = subCmd ? restArg : otherToks.join(' ').trim();
    if (effectiveSub === 'pass') {
      if (!targetKey) {
        await notifier.sendTelegramMessage('用法：/qa_pass <任务key>\n示例：/qa_pass game_cal:silverpalace', { chatId, replyMarkup: markup });
        return;
      }
      const r = gate.certify(targetKey, { note: '主人通过 /qa_pass 手动过审，以后直走本地/DSH' });
      await notifier.sendTelegramMessage(`✅ 已将 [${r.record.key}] 标记为过审白名单，以后直走本地 / DSH！`, { chatId, replyMarkup: markup });
      return;
    }
    if (effectiveSub === 'reset') {
      if (!targetKey) {
        await notifier.sendTelegramMessage('用法：/qa_reset <任务key>\n示例：/qa_reset game_cal:silverpalace', { chatId, replyMarkup: markup });
        return;
      }
      const r = gate.revoke(targetKey, '主人通过 /qa_reset 重置，下次执行将重新走哈基米审核');
      await notifier.sendTelegramMessage(`🔄 已重置 [${r.record.key}] 为未过审，下次执行将重新走「先本地 → 哈基米审核」流程。`, { chatId, replyMarkup: markup });
      return;
    }
    await notifier.sendTelegramMessage(gate.formatStatusText(), { chatId, replyMarkup: markup });
    return;
  }

  // A2.6 /watch Apple Watch 原生快捷指令对讲网关状态
  if (/^\/watch(?:@\w+)?(?:\s+.*)?$/i.test(trimmed)) {
    await notifier.sendTelegramMessage(getWatchIntercom().formatStatusText(), {
      chatId,
      replyMarkup: {
        inline_keyboard: [[
          { text: '🔄 刷新对讲网关', callback_data: 'watch:status' },
          { text: '🧠 参谋状态', callback_data: 'agy:status' },
        ]],
      },
    });
    return;
  }

  // A3. DeepSeek / DSH 实时余额与低余额充值预警（/balance 在全模式生效；自然口语仅在 /chat 模式生效且绝不抢银行残高）
  if (await getDeepSeekBalance().handleTelegramCommand({ chatId, text: trimmed, notifier, allowNatural: getTelegramChatTarget() === 'chat' })) {
    return;
  }

  // A4. MUFG / SMBC 双银行记账、残高更新、商户/退款核查（仅 /chat 模式，0 Token 本地直出，优先于通用文字备份与行情正则）
  if (getTelegramChatTarget() === 'chat') {
    const ldgIntent = parseExpenseLedgerChatIntent(trimmed);
    if (ldgIntent) {
      const ldgMarkup = getTelegramBotExt().buildLedgerReplyMarkup();
      if (ldgIntent.action === 'set_balance') {
        const r = expenseLedger.setBalance(ldgIntent.bank, ldgIntent.amount, 'Telegram 口语更新残高');
        const diffNote = r.diff != null ? `（较上次 ${r.diff >= 0 ? '+' : '-'}¥${Math.abs(r.diff).toLocaleString()}）` : '';
        await notifier.sendTelegramMessage(
          r.ok
            ? `✅ 记好啦！${r.label} 残高已更新为 ¥${r.balance.toLocaleString()}${diffNote}\n\n${expenseLedger.formatCompactSnapshot()}`
            : `⚠️ ${r.error}`,
          { chatId, replyMarkup: ldgMarkup }
        );
        return;
      }
      if (ldgIntent.action === 'add_entry') {
        const r = expenseLedger.addEntry({
          bank: ldgIntent.bank,
          dir: ldgIntent.dir,
          amount: ldgIntent.amount,
          merchant: ldgIntent.merchant,
          source: 'telegram-chat',
        });
        await notifier.sendTelegramMessage(
          r.ok
            ? `✅ 已记入 ${ldgIntent.bank.toUpperCase()}：${ldgIntent.dir > 0 ? '+' : '-'}¥${ldgIntent.amount.toLocaleString()}｜${ldgIntent.merchant}`
            : `⚠️ ${r.error}`,
          { chatId, replyMarkup: ldgMarkup }
        );
        return;
      }
      if (ldgIntent.action === 'bills') {
        await notifier.sendTelegramMessage(expenseLedger.formatPendingBillsText(), { chatId, replyMarkup: ldgMarkup });
        return;
      }
      if (ldgIntent.action === 'recent') {
        await notifier.sendTelegramMessage(expenseLedger.formatRecentEntriesText({ bank: ldgIntent.bank, limit: 12 }), { chatId, replyMarkup: ldgMarkup });
        return;
      }
      if (ldgIntent.action === 'search') {
        const sr = expenseLedger.searchTransactions({ query: ldgIntent.query, amount: ldgIntent.amount });
        await notifier.sendTelegramMessage(
          expenseLedger.formatSearchReply(sr, { includeRefundFocus: Boolean(ldgIntent.includeRefundFocus) }),
          { chatId, replyMarkup: ldgMarkup }
        );
        return;
      }
      await notifier.sendTelegramMessage(
        expenseLedger.formatSummaryText({ bank: ldgIntent.bank || '', monthHint: ldgIntent.monthHint || 'current' }),
        { chatId, replyMarkup: ldgMarkup }
      );
      return;
    }
  }

  // B. 备份列表查询（/backups / 口语模糊查询）
  if (
    /^\/backups(@\w+)?$/i.test(trimmed)
    || (getTelegramChatTarget() === 'chat' && (
      /^(?:看看|查一下|查看|列出|打开)?(?:我的|最近的?)?(?:备份|备份列表|备份记录|保险箱)(?:里有什么|记录|列表)?[吗呢呀吧？?。]*$/i.test(trimmed)
      || /^(?:我都?(?:存|备份)了(?:什么|些啥|啥)|看看我(?:存|备份)了(?:什么|啥))[吗呢呀？?。]*$/i.test(trimmed)
    ))
  ) {
    await sendBackupListToTelegram(notifier, chatId, backupVault.list(10));
    return;
  }

  // C. 检索并取回备份（/find 关键词 / 自然口语查找）
  const findBackupMatch = (getTelegramChatTarget() === 'chat' || /^\/find\b/i.test(trimmed))
    ? trimmed.match(/^(?:\/find(?:@\w+)?|(?:请|麻烦|帮我)?(?:找|查|搜|取|取回|翻)(?:一下|下)?(?:之前|上次|刚才|我)?(?:备份|存|保存|留档)的?|(?:找备份|查备份|取备份|取回备份|搜备份))\s*(.+)$/i)
    : null;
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
  const textBkPrefix = (getTelegramChatTarget() === 'chat' || /^\/backup\b/i.test(trimmed))
    ? trimmed.match(/^(?:\/backup(?:@\w+)?|(?:请|麻烦|帮我)?(?:把这(?:个|条|段))?(?:备份|存一下|存进保险箱|记到保险箱|留个底|留档|保存一份|收起来)(?:一下)?)[：:\s]*([\s\S]+)$/i)
    : null;
  const textBkSuffix = (!textBkPrefix && getTelegramChatTarget() === 'chat')
    ? trimmed.match(/^([\s\S]{2,}?)[，,\s]+(?:请|麻烦)?(?:帮我)?(?:备份|存一下|存进保险箱|记到保险箱|留个底|留档|保存一下)(?:一下)?[吧呀呢哦~～!！。]*$/i)
    : null;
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

  // 0. /reminders 查看/管理待触发提醒（/work 或 /agy 模式下仅显式 /reminders 触发）
  if (/^\/reminders(@\w+)?$/i.test(trimmed) || (getTelegramChatTarget() === 'chat' && /^(?:看看|查一下|查看)?(?:我的|还有(?:哪些|啥)|我设了哪些)?(?:待办)?提醒(?:列表|事项)?[吗呢呀？?。]*$/i.test(trimmed))) {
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

  // 0.45 自然语言取消或修改待触发提醒（仅 /chat 模式，补齐与桌面端一致的口语提醒管理）
  if (getTelegramChatTarget() === 'chat' && !/^\//.test(trimmed)) {
    const remManageReply = handleReminderManage(trimmed, { returnOnly: true });
    if (typeof remManageReply === 'string' && remManageReply) {
      await notifier.sendTelegramMessage(remManageReply, { chatId });
      return;
    }
  }

  // 0.5 /remind 或自然语言设定提醒（/work 或 /agy 模式下仅显式 /remind 触发）
  const parsedRem = (getTelegramChatTarget() === 'chat' || /^\/remind\b/i.test(trimmed))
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
  // 0.7 /price 海外商品盯梢指令与手机转发商品链接自动盯梢（自用版专属）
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

  // 仅 /chat 模式下：海外商品盯梢完整自然口语入口（含「帮我盯一下 https://...」「查看盯梢」「刷新盯梢」「清空盯梢」「取消盯梢」）
  if (getTelegramChatTarget() === 'chat' && !/^\//.test(trimmed)) {
    const pwIntent = parsePriceWatchChatIntent(trimmed);
    if (pwIntent) {
      if (pwIntent.action === 'list') {
        await notifier.sendTelegramMessage('🛍 海外商品盯梢列表：\n' + priceWatch.formatBriefText(), {
          chatId,
          replyMarkup: { inline_keyboard: [[{ text: '🔄 全部立即复查', callback_data: 'pw:refresh:ALL' }]] },
        });
        return;
      }
      if (pwIntent.action === 'clear_all') {
        const r = priceWatch.clearAll();
        await notifier.sendTelegramMessage(r.count > 0 ? `✅ 已清空全部 ${r.count} 个商品盯梢～` : '当前本来就没有在盯梢的商品哦～', { chatId });
        return;
      }
      if (pwIntent.action === 'remove') {
        const r = priceWatch.removeItem(pwIntent.query);
        await notifier.sendTelegramMessage(
          r.ok ? `🛑 已停止盯梢：${priceWatch.formatItemSummary(r.removed)}` : '没找到对应盯梢商品，发 /price 查看列表序号吧～',
          { chatId }
        );
        return;
      }
      if (pwIntent.action === 'refresh') {
        await notifier.sendTelegramMessage('🛍 正在复查盯梢商品最新价格与库存，稍等片刻…', { chatId, silent: true });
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

  // 0.8 统一扩展指令（/brief /market增强 /game /today /cal /route /weather /search /sleep /shutdown确认 /uac /notify /logs）
  try {
    if (await getTelegramBotExt().handleCommand({ chatId, text: trimmed, voice, notifier })) {
      return;
    }
  } catch (extErr) {
    log('telegramBotExt.handleCommand error: ' + ((extErr && extErr.stack) || (extErr && extErr.message) || extErr));
    if (/^\//.test(trimmed)) {
      await notifier.sendTelegramMessage('扩展指令执行出错：' + ((extErr && extErr.message) || 'unknown'), { chatId });
      return;
    }
  }

  // 0.81 口语邮箱整理归档、邮件汇总与快递双路追踪（仅 /chat 模式，补齐与桌面端一致的自然口语直达）
  if (getTelegramChatTarget() === 'chat' && !/^\//.test(trimmed)) {
    const mpIntent = parseMailParcelChatIntent(trimmed);
    if (mpIntent && mailParcel) {
      try {
        if (mpIntent.domain === 'parcel' && mpIntent.action === 'done') {
          const r = mailParcel.markParcelDone(mpIntent.query, true);
          await notifier.sendTelegramMessage(
            r.ok ? `✅ 已标记签收完成：${r.parcel.itemName}（${r.parcel.trackingNo}）` : '⚠️ 没找到对应在途快递，发 /pkg 可看序号哦～',
            { chatId }
          );
          return;
        }
        if (mpIntent.domain === 'parcel' && (mpIntent.action === 'list' || mpIntent.action === 'list_detailed')) {
          await mailParcel.hydrateParcelSummaries();
          const snap = mailParcel.getSnapshot();
          const active = (snap.parcels || []).filter((p) => !p.done);
          const rows = [[
            { text: '🔄 刷新全部物流', callback_data: 'pkg:refresh:ALL' },
            { text: '✉️ 扫 Gmail 抓新单', callback_data: 'mp:clean' },
          ]];
          active.slice(0, 5).forEach((p, idx) => {
            rows.push([
              { text: `🔄 #${idx + 1}`, callback_data: 'pkg:refresh:' + p.id },
              { text: `✅ 签收 #${idx + 1}`, callback_data: 'pkg:done:' + p.id },
            ]);
          });
          const outText = `📦 在途快递追踪（共 ${active.length} 件）：\n\n` + mailParcel.formatParcelsBriefText();
          await notifier.sendTelegramMessage(
            outText,
            { chatId, replyMarkup: { inline_keyboard: rows } }
          );
          triggerPostActionAssociation({ actionKind: 'parcel_list', userText: trimmed, resultText: outText, telegramChatId: chatId, notifier });
          return;
        }
        if (mpIntent.domain === 'parcel' && mpIntent.action === 'refresh') {
          await notifier.sendTelegramMessage('📦 正在刷新全部在途快递的最新物流节点，稍等几秒…', { chatId, silent: true });
          await mailParcel.refreshAllParcels({ emitAlerts: false });
          const outText = '📦 快递最新状态：\n' + mailParcel.formatParcelsBriefText();
          await notifier.sendTelegramMessage(outText, {
            chatId,
            replyMarkup: { inline_keyboard: [[{ text: '🔄 再次刷新', callback_data: 'pkg:refresh:ALL' }, { text: '✉️ 扫 Gmail', callback_data: 'mp:clean' }]] },
          });
          triggerPostActionAssociation({ actionKind: 'parcel_refresh', userText: trimmed, resultText: outText, telegramChatId: chatId, notifier });
          return;
        }
        if (mpIntent.domain === 'parcel' && mpIntent.action === 'add') {
          const r = await mailParcel.addParcel({
            trackingNo: mpIntent.trackingNo,
            carrier: mpIntent.carrier,
            itemName: mpIntent.itemName,
            source: 'manual',
            emitVoice: true,
          });
          if (!r || !r.ok) {
            await notifier.sendTelegramMessage('⚠️ 录入快递失败：' + ((r && r.error) || '请检查单号'), { chatId });
            return;
          }
          if (r.duplicate) {
            await notifier.sendTelegramMessage(
              `💡 已自动去重（已触发大肥鱼语音提示）：\n${r.duplicateVoice}\n\n${mailParcel.formatParcelLine(r.parcel)}`,
              {
                chatId,
                replyMarkup: {
                  inline_keyboard: [[
                    { text: '🔄 立即刷物流', callback_data: 'pkg:refresh:' + r.parcel.id },
                    { text: '✅ 标已签收', callback_data: 'pkg:done:' + r.parcel.id },
                  ]],
                },
              }
            );
            return;
          }
          await notifier.sendTelegramMessage(
            `✅ 已加入快递追踪卡片：\n${mailParcel.formatParcelLine(r.parcel)}`,
            {
              chatId,
              replyMarkup: {
                inline_keyboard: [
                  [{ text: '🔗 打开官网查单', url: r.parcel.trackUrl }],
                  [
                    { text: '🔄 刷新物流', callback_data: 'pkg:refresh:' + r.parcel.id },
                    { text: '✅ 标已签收', callback_data: 'pkg:done:' + r.parcel.id },
                  ],
                ],
              },
            }
          );
          return;
        }
        if (mpIntent.domain === 'mail') {
          if (mpIntent.action === 'digest') {
            const r = mailParcel.flushMailDigestNow({ slotLabel: '手动提前汇报', emitAlert: false, clearQueue: true });
            await notifier.sendTelegramMessage(r.text, {
              chatId,
              replyMarkup: {
                inline_keyboard: [[
                  { text: '🧹 立即巡检邮箱', callback_data: 'mp:clean' },
                  { text: '📦 在途快递卡片', callback_data: 'pkg:list' },
                ]],
              },
            });
            triggerPostActionAssociation({ actionKind: 'mail_digest', userText: trimmed, resultText: r.text, telegramChatId: chatId, notifier });
            return;
          }
          if (!mailParcel.isGmailConfigured()) {
            await notifier.sendTelegramMessage('✉️ 还没绑定邮箱应用专用密码哦～先发 /mail_setup 查看绑定教程！', { chatId });
            return;
          }
          await notifier.sendTelegramMessage('✉️ 正在巡检全部已绑定邮箱、抓快递并生成归档预览…', { chatId, silent: true });
          const r = await mailParcel.scanGmailInbox({ days: 10, maxMessages: 25, createArchivePlan: true, emitAlerts: true });
          const rows = [];
          if (r && r.ok && r.planId) {
            rows.push([
              { text: '📋 邮件快照', callback_data: 'mp:snap:' + r.planId },
              { text: '✅ 确认一键归档', callback_data: 'mp:exec:' + r.planId },
              { text: '❌ 取消', callback_data: 'mp:cancel:' + r.planId },
            ]);
          }
          rows.push([{ text: '📦 查看在途快递', callback_data: 'pkg:list' }]);
          const outText = mailParcel.formatArchivePreviewText(r);
          await notifier.sendTelegramMessage(outText, {
            chatId,
            replyMarkup: { inline_keyboard: rows },
          });
          triggerPostActionAssociation({ actionKind: 'mail_scan', userText: trimmed, resultText: outText, telegramChatId: chatId, notifier, meta: { planId: r && r.planId ? r.planId : '' } });
          return;
        }
      } catch (err) {
        await notifier.sendTelegramMessage('处理邮箱/快递请求出错：' + ((err && err.message) || '异常'), { chatId });
        return;
      }
    }
    // 明确要看护肤护发步骤卡或瓶身对照表时 0-Token 直出结构化卡片（细节追问仍放行给 DSH + careGuide 上下文）
    if (careGuide && /^(?:帮我|请)?(?:看看|发一下|查一下|打开)?(?:我的)?(?:早间|早上|晚间|晚上|睡前|洗完澡|每日)?(?:护肤|护发|洗护|造型|护理)(?:手册|步骤|流程|顺序|指南)$|^(?:认一下?瓶子|瓶身对照|防混对照|哪个瓶子是干嘛的)[吗呢呀？?。]*$/i.test(trimmed)) {
      const msg = /早|早上|出门/.test(trimmed)
        ? careGuide.formatMorningRoutine()
        : (/晚|睡前|洗澡/.test(trimmed)
          ? careGuide.formatEveningRoutine()
          : (/瓶|防混/.test(trimmed) ? careGuide.formatBottlesCheatsheet() : careGuide.formatAutoRoutine()));
      await notifier.sendTelegramMessage(msg, {
        chatId,
        replyMarkup: { inline_keyboard: careGuide.getCareButtons() },
      });
      return;
    }
  }

  // 0.82 口语持仓购入记录与实时收益查询（仅 /chat 模式）
  if (getTelegramChatTarget() === 'chat') {
    const pfIntent = parsePortfolioChatIntent(trimmed);
    if (pfIntent) {
      try {
        if (pfIntent.action === 'history') {
          const list = portfolioTracker.listTrades(10, pfIntent.query);
          const rows = list.slice(0, 6).map((t, i) => ([{
            text: `🗑 撤销 #${i + 1}（${t.name} ${t.qty}${t.unit}@${t.price}）`,
            callback_data: 'pos:del:' + t.id,
          }]));
          rows.unshift([{ text: '💰 返回持仓收益', callback_data: 'pos:refresh' }]);
          await notifier.sendTelegramMessage('📜 最近交易流水：\n' + portfolioTracker.formatHistoryText(10, pfIntent.query), {
            chatId,
            replyMarkup: { inline_keyboard: rows },
          });
          return;
        }
        if (pfIntent.action === 'remove') {
          const r = portfolioTracker.removeTrade(pfIntent.target);
          await notifier.sendTelegramMessage(
            r.ok
              ? `🗑 已撤销交易记录：${r.removed.name}（${r.removed.symbol}）${r.removed.qty}${r.removed.unit} @ ${r.removed.price}`
              : `⚠️ ${r.error || '未找到对应记录'}`,
            { chatId }
          );
          return;
        }
        if (pfIntent.action === 'trade') {
          const rec = portfolioTracker.recordTrade({
            side: pfIntent.side,
            symbol: pfIntent.query,
            price: pfIntent.price,
            qty: pfIntent.qty,
            unit: pfIntent.unit,
            at: pfIntent.at,
            source: 'telegram-chat',
          });
          if (!rec.ok) {
            await notifier.sendTelegramMessage('⚠️ 记录持仓失败：' + (rec.error || '请检查标的/单价/数量'), { chatId });
            return;
          }
          const qInfo = await portfolioTracker.ensureLiveQuotes({ forceFresh: true, symbolFilter: rec.trade.symbol });
          const rep = portfolioTracker.computeReport({ quotesMap: qInfo.map, jpyCnyRate: qInfo.jpyCnyRate, symbolFilter: rec.trade.symbol });
          const verb = rec.trade.side === 'sell' ? '卖出' : '购入';
          await notifier.sendTelegramMessage(
            `✅ 已记录${verb}：${rec.trade.name}（${rec.trade.symbol}）${rec.trade.qty}${rec.trade.unit} @ ${rec.trade.price}\n\n`
            + portfolioTracker.formatSummaryText(rep),
            {
              chatId,
              replyMarkup: {
                inline_keyboard: [[
                  { text: '🔄 刷新实时收益', callback_data: 'pos:refresh' },
                  { text: '🗑 撤销这笔', callback_data: 'pos:del:' + rec.trade.id },
                ]],
              },
            }
          );
          return;
        }
        if (pfIntent.action === 'summary') {
          const qInfo = await portfolioTracker.ensureLiveQuotes({ forceFresh: true, symbolFilter: pfIntent.query });
          const rep = portfolioTracker.computeReport({ quotesMap: qInfo.map, jpyCnyRate: qInfo.jpyCnyRate, symbolFilter: pfIntent.query });
          await notifier.sendTelegramMessage('💰 持仓与实时收益：\n\n' + portfolioTracker.formatSummaryText(rep), {
            chatId,
            replyMarkup: {
              inline_keyboard: [[
                { text: '🔄 刷新实时收益', callback_data: 'pos:refresh' },
                { text: '📜 交易流水', callback_data: 'pos:history' },
              ]],
            },
          });
          return;
        }
      } catch (err) {
        await notifier.sendTelegramMessage('处理持仓收益失败：' + ((err && err.message) || '未知错误'), { chatId });
        return;
      }
    }
  }

  // 0.83 口语锁盈抛售哨兵（仅 /chat 模式）
  if (getTelegramChatTarget() === 'chat') {
    const grdIntent = parseGuardChatIntent(trimmed);
    if (grdIntent) {
      try {
        if (grdIntent.action === 'list') {
          await notifier.sendTelegramMessage(
            '🛡 当前锁盈抛售哨兵：\n\n' + profitGuard.formatListText(),
            {
              chatId,
              replyMarkup: { inline_keyboard: [[{ text: '🔄 刷新哨兵状态', callback_data: 'grd:refresh' }]] },
            }
          );
          return;
        }
        if (grdIntent.action === 'remove') {
          const r = profitGuard.removeRule(grdIntent.query);
          await notifier.sendTelegramMessage(r.ok ? `🗑 已移除 ${r.removed.name} 的锁盈哨兵` : `⚠️ ${r.error || '未找到对应哨兵'}`, { chatId });
          return;
        }
        if (grdIntent.action === 'pause') {
          const r = profitGuard.pauseRule(grdIntent.query);
          await notifier.sendTelegramMessage(r.ok ? `⏸ 已暂停 ${r.rule.name} 的锁盈哨兵` : `⚠️ ${r.error || '未找到对应哨兵'}`, { chatId });
          return;
        }
        if (grdIntent.action === 'rearm') {
          const r = profitGuard.rearmRule(grdIntent.query);
          await notifier.sendTelegramMessage(r.ok ? `🔄 已重新布防 ${r.rule.name} 的锁盈哨兵` : `⚠️ ${r.error || '未找到对应哨兵'}`, { chatId });
          return;
        }
        if (grdIntent.action === 'add') {
          const r = profitGuard.addRule(grdIntent);
          if (!r.ok) {
            await notifier.sendTelegramMessage('⚠️ 设置锁盈哨兵失败：' + (r.error || '参数无效'), { chatId });
            return;
          }
          const rule = r.rule;
          const floor = profitGuard.computeEffectiveFloor(rule);
          const modeLabel = rule.mode === 'trailing' ? '追踪止盈' : '固定锁盈';
          const bufTip = r.autoBuffered ? '\n💡 未指定保护线，已自动预留防抖缓冲防微震误卖。' : '';
          await notifier.sendTelegramMessage(
            `🛡 已开启「${modeLabel}」哨兵：\n`
            + `• 标的：${rule.name}（${rule.symbol}）\n`
            + `• 达标激活线：${formatGuardMetric(rule.armValue, rule.metricType, rule.currency)}\n`
            + `• 抛售保护线：${formatGuardMetric(floor, rule.metricType, rule.currency)}\n`
            + `• 当前状态：${rule.state === 'armed' ? '🎯 已上膛（30秒高频盯盘中）' : '👀 蹲守中'}\n`
            + `• 报警方式：Telegram 卡片 + Bark 强响 + 桌面大肥鱼口癖语音${bufTip}`,
            {
              chatId,
              replyMarkup: {
                inline_keyboard: [[
                  { text: '🔄 查看全部哨兵', callback_data: 'grd:refresh' },
                  { text: '🗑 移除此哨兵', callback_data: 'grd:del:' + rule.id },
                ]],
              },
            }
          );
          return;
        }
      } catch (err) {
        await notifier.sendTelegramMessage('处理锁盈哨兵失败：' + ((err && err.message) || '未知错误'), { chatId });
        return;
      }
    }
  }

  // 0.85 口语行情查询（仅 /chat 模式；排除日常消费/银行残高/账本问句，防把「花了多少日元」误判成查股票）
  if (
    getTelegramChatTarget() === 'chat'
    && !/(?:花了|消费|支出|账本|账单|残高|余额|余額|ufj|mufg|smbc|亚马逊|乐天|退款|转账)/i.test(trimmed)
    && (
      MARKET_QUERY_PATTERN.test(trimmed)
      || /^(?:看看|查一下)?(?:自选)?(?:行情|股市|大盘|日经|TOPIX|指数|汇率)[吗呢呀？?。]*$/i.test(trimmed)
    )
  ) {
    try {
      await marketWatch.refreshAll({ emitAlerts: false, forceFresh: true });
      const brief = marketWatch.formatBriefText();
      await notifier.sendTelegramMessage('📊 当前自选行情（已强制刷新）：\n' + brief, {
        chatId,
        replyMarkup: getTelegramBotExt().buildMarketReplyMarkup(),
      });
    } catch (error) {
      await notifier.sendTelegramMessage('拉取行情失败了：' + ((error && error.message) || '网络异常'), { chatId });
    }
    return;
  }

  // 2026-12-07：诊断——记录进入 /work /chat /voice /target 处理
  try { log('telegram cmd see: ' + trimmed.slice(0, 40)); } catch (e) {}
  // 0. /jarvis 快速打开 J.A.R.V.I.S. 控制台入口
  if (/^\/jarvis(?:@\w+)?(?:\s+.*)?$/i.test(trimmed)) {
    const on = notifier.config.telegram.sendVoice !== false;
    await notifier.sendTelegramMessage(
      `⚡ J.A.R.V.I.S. 全屋智能控制中枢入口\n`
      + `• 外网 / Tailscale：https://ajaymac-mini.tail0429d3.ts.net/\n`
      + `• 局域网直连：http://192.168.1.11:18790/\n`
      + `• /chat 语音朗读：${on ? '🔊 已开启' : '🔇 已关闭'}（/voice_on /voice_off）`,
      {
        chatId,
        noJarvisBtn: true,
        replyMarkup: {
          inline_keyboard: [
            [{ text: '⚡ 进入 J.A.R.V.I.S.（Tailscale）↗', url: 'https://ajaymac-mini.tail0429d3.ts.net/' }],
            [{
              text: on ? '🔇 关闭 /chat 语音朗读' : '🔊 开启 /chat 语音朗读',
              callback_data: 'tgvoice:' + (on ? 'off' : 'on'),
            }],
          ],
        },
      }
    );
    return;
  }
  // 0.1 /voice /voice_on /voice_off /chat_voice 开关 /chat 外部 API 语音朗读（带 Telegram + BreezeBlue 语音播报双回报）
  {
    const voiceCmd = trimmed.match(/^\/(?:voice|chat_voice)(?:_(on|off))?(?:@\w+)?(?:\s+(.*))?$/i);
    if (voiceCmd) {
      const sub = String(voiceCmd[1] || '').trim().toLowerCase();
      const arg = String(voiceCmd[2] || '').trim().toLowerCase();
      if (!sub && !arg) {
        const on = notifier.config.telegram.sendVoice !== false;
        await notifier.sendTelegramMessage(
          (on ? '🔊 当前 /chat 语音朗读：已开启（默认，调用 BreezeBlue 外部 API）' : '🔇 当前 /chat 语音朗读：已关闭（仅发送文字）')
          + '\n也可以直接发 /voice_on、/voice_off 或 /voice on|off 切换（带 Telegram + 语音播报双回报）～',
          { chatId, replyMarkup: buildVoiceToggleMarkup(on) }
        );
        return;
      }
      if (sub === 'on' || /^(on|1|true|open|enable|开|开启|打开)$/i.test(arg)) {
        await applyPcChatVoiceToggle(true, { chatId, notifier, source: 'cmd' });
        return;
      }
      if (sub === 'off' || /^(off|0|false|close|disable|关|关闭|静音)$/i.test(arg)) {
        await applyPcChatVoiceToggle(false, { chatId, notifier, source: 'cmd' });
        return;
      }
      await notifier.sendTelegramMessage('用法：/voice（查看与按钮切换）、/voice_on（开启）、/voice_off（关闭）', { chatId });
      return;
    }
    if (/^(?:帮我|请)?(?:开启|打开|恢复|启用)(?:一下)?(?:\s*\/chat\s*)?(?:陪聊)?语音朗读[吧啊呀哦~～]*$/i.test(trimmed)) {
      await applyPcChatVoiceToggle(true, { chatId, notifier, source: 'nl' });
      return;
    }
    if (/^(?:帮我|请)?(?:关闭|关掉|停用|静音)(?:一下)?(?:\s*\/chat\s*)?(?:陪聊)?语音朗读[吧啊呀哦~～]*$/i.test(trimmed)) {
      await applyPcChatVoiceToggle(false, { chatId, notifier, source: 'nl' });
      return;
    }
  }
  // 0.15 《鸣潮》周年庆 648 双倍提醒查询与一次性确认终止（联动 Mac mini 权威状态）
  if (/^(?:\/wuwa648(?:_done|_reset)?(?:@\w+)?|(?:我)?(?:已经|已)?买(?:了|完)?鸣潮\s*648\s*双倍(?:了)?|鸣潮\s*648\s*双倍(?:已经|已)?买(?:了|完)?|鸣潮双倍(?:已经|已)?买(?:了|完)?|648\s*双倍(?:已经|已)?买(?:了|完)?|查鸣潮\s*648\s*(?:双倍)?提醒)[！!~～。.]*$/i.test(trimmed)) {
    const hubBase = getMacHubBaseUrl();
    try {
      if (/^\/wuwa648_reset/i.test(trimmed)) {
        const r = await fetch(`${hubBase}/api/wuwa648`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'reset', source: 'pc-telegram' }),
          signal: AbortSignal.timeout(6000),
        }).then((x) => x.json());
        await notifier.sendTelegramMessage(`🔄 已重新开启《鸣潮》${(r && r.state && r.state.cycle) || '周年庆'} 648 双倍提醒（前瞻 + 实装前），确认买了即自动终止。`, { chatId });
        return;
      }
      if (/^\/wuwa648(?:@\w+)?$|^查鸣潮/i.test(trimmed)) {
        const r = await fetch(`${hubBase}/api/wuwa648`, { signal: AbortSignal.timeout(6000) }).then((x) => x.json());
        const st = (r && r.state) || {};
        const statusText = st.purchased
          ? `✅ 《鸣潮》648 双倍提醒已终止（已于 ${new Date(st.purchasedAt).toLocaleString('zh-CN', { timeZone: 'Asia/Tokyo' })} 确认购买）。`
          : [
              `💎 《鸣潮》周年庆 648 双倍提醒（守护中 · ${st.cycle || '2027-3rd-anniv'}）`,
              `• 状态：未购买，持续监听《鸣潮》周年庆前瞻与实装公告`,
              `• 兜底节点：前瞻期（${((st.fallbackDates && st.fallbackDates.livestream) || []).join(' / ')}）+ 实装前（${((st.fallbackDates && st.fallbackDates.preRelease) || []).join(' / ')}）`,
              `• 买完点下方按钮或直接说「鸣潮648双倍买了」即永久终止本轮提醒～`,
            ].join('\n');
        const markup = st.purchased ? undefined : {
          inline_keyboard: [[{ text: '✅ 我已买鸣潮648双倍（永久终止提醒）', callback_data: 'wuwa648:bought' }]],
        };
        await notifier.sendTelegramMessage(statusText, { chatId, replyMarkup: markup });
        return;
      }
      await fetch(`${hubBase}/api/wuwa648`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'bought', source: 'pc-telegram-text' }),
        signal: AbortSignal.timeout(6000),
      });
      await notifier.sendTelegramMessage('✅ 收到！已记录你买完《鸣潮》648 双倍（月相×6480），本周期周年庆前瞻与实装前提醒已全部永久终止～', { chatId });
    } catch (e) {
      await notifier.sendTelegramMessage(`⚠️ 同步 Mac mini 鸣潮648提醒状态失败：${(e && e.message) || e}`, { chatId });
    }
    return;
  }
  // 0.2 /theater 双声线互动剧场（大肥鱼+哈基米保底递增抢麦引擎）
  {
    const thCmd = trimmed.match(/^\/theater(?:_(test|on|off|set|status))?(?:@\w+)?(?:\s+([\s\S]+))?$/i);
    if (thCmd && voiceTheater) {
      const sub = String(thCmd[1] || '').toLowerCase();
      const rest = String(thCmd[2] || '').trim();
      const formatTheaterStatus = () => {
        const st = voiceTheater.getStatus();
        const cfg = st.config;
        const pct = Math.round(st.currentChance * 100);
        const listLines = (st.scripts || []).map((s, idx) => `  ${idx + 1}. ${s.title}（\`${s.id}\` · ${s.beats}段）`).join('\n');
        return [
          `🎭 双声线抢麦剧场（${st.enabled ? '已开启 ✅' : '已关闭 ⏸'}）`,
          `• 当前下次抢麦概率：${pct}%（连续正常播报 ${st.missCount} 次，满 ${cfg.hardPityCount} 次保底必触发）`,
          `• 概率曲线：起始 ${Math.round(cfg.baseChance * 100)}% → 每次 +${Math.round(cfg.stepIncrease * 100)}% → 上限 ${Math.round(cfg.maxChance * 100)}%（冷却 ${cfg.cooldownSec} 秒）`,
          `• 累计统计：正常播报 ${st.totalNormalCount} 次 · 触发剧场 ${st.totalTriggeredCount} 次`,
          `• 已装载剧本（${st.scriptsCount} 套）：\n${listLines}`,
          `\n💡 调参：/theater_set 10 8 90（起始10% / 步进+8% / 上限90%）\n💡 试演：/theater_test 或点下方按钮在电脑 MR3 现场演一遍`,
        ].join('\n');
      };
      const buildTheaterMarkup = () => {
        const st = voiceTheater.getStatus();
        return {
          inline_keyboard: [
            [
              { text: '🎭 电脑现场试演一次', callback_data: 'theater:test' },
              { text: st.enabled ? '⏸ 暂停剧场' : '▶️ 开启剧场', callback_data: 'theater:toggle' },
            ],
            [{ text: '🔄 刷新当前概率', callback_data: 'theater:status' }],
          ],
        };
      };
      if (sub === 'on' || /^(on|1|开|开启)$/i.test(rest)) {
        voiceTheater.updateConfig({ enabled: true });
        await notifier.sendTelegramMessage('🎭 已开启「哈基米 × 大肥鱼」双声线抢麦剧场！\n\n' + formatTheaterStatus(), { chatId, replyMarkup: buildTheaterMarkup() });
        return;
      }
      if (sub === 'off' || /^(off|0|关|关闭)$/i.test(rest)) {
        voiceTheater.updateConfig({ enabled: false });
        await notifier.sendTelegramMessage('⏸ 已暂停双声线抢麦剧场（恢复大肥鱼纯单声线播报）。', { chatId, replyMarkup: buildTheaterMarkup() });
        return;
      }
      if (sub === 'set' || /^set\s+/i.test(rest)) {
        const nums = rest.replace(/^set\s+/i, '').match(/\d+(?:\.\d+)?/g) || [];
        if (nums.length < 2) {
          await notifier.sendTelegramMessage('用法：/theater_set <起始%> <每次递增%> [上限%]\n示例：/theater_set 10 8 90', { chatId, replyMarkup: buildTheaterMarkup() });
          return;
        }
        const toProb = (x) => (Number(x) > 1 ? Number(x) / 100 : Number(x));
        const patch = { baseChance: toProb(nums[0]), stepIncrease: toProb(nums[1]) };
        if (nums[2] != null) patch.maxChance = toProb(nums[2]);
        voiceTheater.updateConfig(patch);
        await notifier.sendTelegramMessage('✅ 已更新抢麦剧场概率曲线！\n\n' + formatTheaterStatus(), { chatId, replyMarkup: buildTheaterMarkup() });
        return;
      }
      if (sub === 'test' || /^test(?:\s|$)/i.test(rest)) {
        const evArg = rest.replace(/^test\s*/i, '').trim();
        nextTheaterForceRequest = { eventId: evArg, at: Date.now() };
        emitChatTurn('主人，今天记得按时喝水歇一歇眼睛哦～');
        await notifier.sendTelegramMessage('🎭 已向台式机桌宠下发一次双声线抢麦试演，听一下书房 MR3 和 Live2D 表情吧～', { chatId, replyMarkup: buildTheaterMarkup() });
        return;
      }
      await notifier.sendTelegramMessage(formatTheaterStatus(), { chatId, replyMarkup: buildTheaterMarkup() });
      return;
    }
  }
  // 0. /work（含 /work_status 分支）、/chat 与 /target 双向模式切换（严格单侧接收；仅 /work 满 10 分钟空闲自动解除）
  {
    if (/^\/work_status(@\w+)?$/i.test(trimmed) || /^\/work(@\w+)?\s+status$/i.test(trimmed)) {
      await notifier.sendTelegramMessage(buildWorkStatusSummaryText(), {
        chatId,
        replyMarkup: buildWorkProgressMarkup(),
      });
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
          + `• ⏱ 已启用 20 分钟阶梯分段心跳守护（30s→+45s→+60s→+90s→+120s→每3分静默报进度，绝不黑盒干等）\n`
          + `• 每次【${wTitle}】运行结束（成功 / 出错），最终结果发到这里，Bark 发简短摘要引导点进 Telegram\n`
          + `• 现在直接发文字即可下达指令（/work_status 随时查进度，/chat 切回陪聊）`,
          { chatId, replyMarkup: buildWorkProgressMarkup() }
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
        const curLabel = cur === 'work'
          ? `📋 主工作区【${wTitle}】`
          : (cur === 'agy' ? '🧠 反重力首席参谋（Antigravity）' : '💬 大肥鱼陪聊通道');
        await notifier.sendTelegramMessage(
          '当前发送目标：' + curLabel
          + '\n当前接收范围：' + formatReceiveScopeStatus()
          + '\n/chat 语音朗读：' + (voiceOn ? '🔊 已开启' : '🔇 已关闭')
          + '\n\n切换：/agy（反重力参谋）· /work（主工作区）· /chat（陪聊）· /voice（开关朗读）',
          { chatId, replyMarkup: buildVoiceToggleMarkup(voiceOn) }
        );
        return;
      }
      if (arg === 'agy' || arg === 'antigravity') {
        setTelegramChatTarget('agy');
        clearStrictUnlockTimer();
        telegramReceiveScope = 'both';
        await notifier.sendTelegramMessage(
          '已切换：🧠 反重力首席参谋（Antigravity）\n现在直接发文字就会发给反重力参谋，发 /chat 随时切回大肥鱼陪聊～',
          { chatId }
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

  // 1. 系统电源命令：/sleep /shutdown /reboot /logoff /lock（明确斜杠命令，直接执行；/restart 留给下方重启桌宠）
  {
    const powerMatch = trimmed.match(/^\/(sleep|shutdown|poweroff|reboot|logoff|lock)(@\w+)?$/i);
    if (powerMatch) {
      const actionMap = { sleep: 'sleep', shutdown: 'shutdown', poweroff: 'shutdown', reboot: 'reboot', logoff: 'logoff', lock: 'lock' };
      const action = actionMap[powerMatch[1].toLowerCase()];
      const def = POWER_ACTIONS[action];
      await notifier.sendTelegramMessage('收到，' + def.tip + '～', { chatId });
      setTimeout(() => { try { executePowerAction(action); } catch (e) {} }, 800);
      return;
    }
  }

  if (typeof gameDailyTracker !== 'undefined' && gameDailyTracker) {
    if (await gameDailyTracker.handleTelegramCommand({ chatId, text: trimmed, notifier })) {
      return;
    }
  }
  if (/^\/sync_diff(@\w+)?$/i.test(trimmed)) {
    try {
      const lanTok = deriveLanPowerToken();
      const resp = await fetch('http://192.168.1.11:18790/api/sync/diff/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(lanTok ? { Authorization: 'Bearer ' + lanTok } : {}) },
        body: '{}',
        signal: AbortSignal.timeout(8000),
      });
      const r = await resp.json().catch(() => null);
      const textOut = (r && r.report) || '⚠️ 无法连接 Mac mini 双端比对服务。';
      await notifier.sendTelegramMessage(textOut, {
        chatId,
        replyMarkup: { inline_keyboard: [[{ text: '🔄 重新比对', callback_data: 'syncdiff:run' }]] },
      });
    } catch (e) {
      await notifier.sendTelegramMessage('⚠️ 双端比对请求失败：' + ((e && e.message) || 'Mac mini 暂不可达'), { chatId });
    }
    return;
  }

  // 1. /status 或 硬件/温度查询（/work 或 /agy 模式下仅显式 /status 触发）
  if (/^\/status(@\w+)?$/i.test(trimmed) || (getTelegramChatTarget() === 'chat' && /^(?:看看|查一下)?(?:家里)?(?:电脑|硬件)?(?:状态|温度|热不热|怎么样|硬件状态)[吗呢呀？?。]*$/i.test(trimmed))) {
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
      const skippedPumps = [];
      for (const f of fans) {
        if (!f || !f.name) continue;
        if (isProtectedPumpChannel(f.name)) {
          skippedPumps.push(f.name);
          continue;
        }
        const r = await runFanCtl(['set', f.name, String(target)]);
        if (r && r.ok) okNames.push(f.name);
      }
      const skipNote = skippedPumps.length ? `（已自动保护水泵 ${skippedPumps.join('、')} 不降速）` : '';
      await notifier.sendTelegramMessage(
        okNames.length ? `已把 ${okNames.join('、')} 调整到 ${target}% 啦～${skipNote}` : '风扇调整失败，请检查管理员权限。',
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

  // 2.9 /qq_* + 自然语言热重启，代理到 Mac mini 隔离 QQ 机器人控制面板与急停/白名单/记忆指令
  if (/^\/qq_(status|mute|allow|mem|fu_intro|restart)(?:@\w+)?(?:\s+([\s\S]+))?$/i.test(trimmed) || RESTART_QQ_BOT_PATTERN.test(trimmed)) {
    const qm = trimmed.match(/^\/qq_(status|mute|allow|mem|fu_intro|restart)(?:@\w+)?(?:\s+([\s\S]+))?$/i);
    const sub = qm ? String(qm[1] || '').toLowerCase() : 'restart';
    const arg = qm ? String(qm[2] || '').trim() : '';
    const callMacQq = async (p, method = 'GET', body = null) => {
      try {
        const headers = {};
        const lanTok = typeof deriveLanPowerToken === 'function' ? deriveLanPowerToken() : '';
        if (lanTok) headers.Authorization = 'Bearer ' + lanTok;
        if (body) headers['Content-Type'] = 'application/json';
        const res = await fetch(`http://192.168.1.11:18790/api/qq${p}`, {
          method,
          headers: Object.keys(headers).length ? headers : undefined,
          body: body ? JSON.stringify(body) : undefined,
          signal: AbortSignal.timeout(10000),
        });
        return await res.json();
      } catch (e) {
        return { ok: false, error: (e && e.message) || 'mac-qq-unreachable' };
      }
    };
    const qqMarkup = {
      inline_keyboard: [
        [
          { text: '♻️ 热重启 QQ 机器人', callback_data: 'qq:restart' },
          { text: '🔇/🔊 切换全局急停', callback_data: 'qq:mute' },
        ],
        [
          { text: '🔄 强刷脱敏记忆', callback_data: 'qq:sync_mem' },
          { text: '📊 刷新 QQ 状态', callback_data: 'qq:status' },
        ],
        [
          { text: '🤝 发 Fu 自我介绍', callback_data: 'qq:fu_intro' },
        ],
      ],
    };
    if (sub === 'restart') {
      const r = await callMacQq('/restart', 'POST', { reason: 'telegram' });
      await notifier.sendTelegramMessage(
        r.ok
          ? '♻️ 已向 Mac mini 发出 **QQ 沙盒机器人热重启** 指令（`com.fishpet.qqbot`），约 2~3 秒后自动重连上线并回报状态～'
          : `⚠️ 热重启 QQ 机器人失败：${r.error || '离线'}`,
        { chatId, replyMarkup: qqMarkup },
      );
      return;
    }
    if (sub === 'mute') {
      const r = await callMacQq('/mute', 'POST', arg ? { groupId: arg, muted: true } : {});
      await notifier.sendTelegramMessage(
        r.ok
          ? (arg ? `🔇 QQ 群 ${arg} 已静音急停` : (r.globalMuted ? '🔇 QQ 机器人已全局急停静音' : '🔊 QQ 机器人已解除全局静音'))
          : `⚠️ Mac mini QQ 机器人未响应：${r.error || '离线'}`,
        { chatId, replyMarkup: qqMarkup },
      );
      return;
    }
    if (sub === 'allow') {
      if (!arg) {
        await notifier.sendTelegramMessage('用法：`/qq_allow 群号`（加入白名单）或 `/qq_allow del 群号`（移出白名单）', { chatId });
        return;
      }
      const isDel = /^(?:del|rm|remove|-)\s+/i.test(arg);
      const gid = arg.replace(/^(?:del|rm|remove|-)\s+/i, '').trim();
      const r = await callMacQq('/whitelist', 'POST', isDel ? { removeGroup: gid } : { addGroup: gid });
      await notifier.sendTelegramMessage(
        r.ok ? `✅ QQ 群白名单已更新：${(r.allowedGroups || []).join(', ') || '（空）'}` : `⚠️ 操作失败：${r.error}`,
        { chatId, replyMarkup: qqMarkup },
      );
      return;
    }
    if (sub === 'mem') {
      const r = await callMacQq('/memory/group', 'GET');
      const list = (r && r.data && r.data.memories) || [];
      const body = list.length
        ? `🧠 QQ 群脱敏公共记忆池（共 ${list.length} 条，更新时间 ${(r.data.updatedAt || '').slice(0, 19)}）：\n` + list.slice(-10).map((x, i) => `${i + 1}. ${x}`).join('\n')
        : '🧠 当前群脱敏记忆池为空。';
      await notifier.sendTelegramMessage(body.slice(0, 3800), { chatId, replyMarkup: qqMarkup });
      return;
    }
    if (sub === 'fu_intro') {
      const r = await callMacQq('/fu/intro', 'POST', { force: true });
      await notifier.sendTelegramMessage(r.ok ? '🤝 已向 fu 发送大肥鱼 QQ 功能自我介绍！' : `⚠️ 发送失败（请确认小号已登录并加上 fu 好友）：${r.error || ''}`, { chatId });
      return;
    }
    const st = await callMacQq('/status', 'GET');
    if (!st.ok) {
      await notifier.sendTelegramMessage(`⚠️ Mac mini QQ 机器人暂未响应：${st.error || '离线'}`, { chatId });
      return;
    }
    const textOut = [
      `🐧 QQ 沙盒机器人「${st.botNickname}」状态面板`,
      `• 协议连接：${st.onebotConnected ? `在线 ✅（小号 ${st.botSelfId || '已连'}）` : '等待扫码登录 ⏳（http://192.168.1.11:3080/）'}`,
      `• 模型链路：Gemini(${st.llm && st.llm.geminiMode}) → DeepSeek(${st.llm && st.llm.deepseekReady ? '✅' : '—'}) → GLM(${st.llm && st.llm.glmReady ? '✅' : '—'})`,
      `• 静音状态：${st.globalMuted ? '全局急停中 🔇' : '正常响应 🔊'}${st.mutedGroups && st.mutedGroups.length ? `（单群静音：${st.mutedGroups.join(',')}）` : ''}`,
      `• 群白名单：${st.groupWhitelistEnabled ? `开启（${(st.allowedGroups || []).join(', ') || '暂未添加群'}）` : '开放'}`,
      `• 待审超限内容：${st.pendingReviews || 0} 条｜脱敏记忆：群 ${st.lastMemorySync ? st.lastMemorySync.groupCount : 0} 条 / 主人私聊 ${st.lastMemorySync ? st.lastMemorySync.ownerCount : 0} 条`,
      `• Fu 专属助手：提醒 ${st.fu ? st.fu.activeReminders : 0}｜快递 ${st.fu ? st.fu.activeParcels : 0}｜已自我介绍 ${st.fu && st.fu.introSentAt ? '✅' : '待加好友自动发'}`,
    ].join('\n');
    await notifier.sendTelegramMessage(textOut, { chatId, replyMarkup: qqMarkup });
    return;
  }

  // 3. /screen 远程多端截屏（支持 /screen /screen_mac /screen_vm /screen_pc /screen_all 与口语）
  const screenCmdMatch = trimmed.match(/^\/screen(?:_(mac|vm|pc|all))?(@\w+)?(?:\s+(mac|vm|pc|all|桌面|虚拟机|台式机|全部))?$/i);
  const screenNlMatch = (!screenCmdMatch && getTelegramChatTarget() === 'chat')
    ? trimmed.match(/^(?:请|麻烦|帮我)?(?:看看|发张|截一下|截个?|截取)(?:当前|家里)?(mac(?:\s*mini)?|苹果|虚拟机|win11|vm|台式机|家里电脑|电脑|全部|三端)?(?:的)?(?:桌面|屏幕|截屏|截图)(?:发给我|看看|给我)?[吧呀呢哦？?。]*$/i)
    : null;
  if (screenCmdMatch || screenNlMatch) {
    const rawT = String((screenCmdMatch && (screenCmdMatch[1] || screenCmdMatch[3])) || (screenNlMatch && screenNlMatch[1]) || '').trim().toLowerCase();
    const normTarget = !rawT
      ? 'pc'
      : (/mac|苹果/.test(rawT) ? 'mac' : (/vm|虚拟|win11/.test(rawT) ? 'vm' : (/all|全部|三端/.test(rawT) ? 'all' : 'pc')));
    const screenMarkup = {
      inline_keyboard: [
        [
          { text: '🖥️ 截 Mac mini', callback_data: 'screen:mac' },
          { text: '🪟 截 Win11 虚拟机', callback_data: 'screen:vm' },
        ],
        [
          { text: '💻 截台式机', callback_data: 'screen:pc' },
          { text: '📸 三端连拍', callback_data: 'screen:all' },
        ],
      ],
    };
    const sendOneScreen = async (t, withMarkup) => {
      const opts = withMarkup ? { chatId, replyMarkup: screenMarkup } : { chatId };
      if (t === 'pc') {
        const gate = await isDshScreenAllowed();
        if (!gate.ok) { await notifier.sendTelegramMessage(gate.message || '屏幕查看权限当前已关闭。', opts); return; }
        const frame = await captureDisplayForAgent({ maxWidth: 1600, maxHeight: 1000, quality: 82 });
        const clockStr = new Date().toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });
        await notifier.sendTelegramPhoto(frame.data, '💻 台式机当前桌面（' + clockStr + '）', opts);
        return;
      }
      const label = t === 'mac' ? '🖥️ Mac mini 当前桌面' : '🪟 Win11 虚拟机当前桌面';
      const resp = await fetch(`http://192.168.1.11:18790/api/screen/capture?target=${encodeURIComponent(t)}`, {
        signal: AbortSignal.timeout(12000),
      });
      const ct = String(resp.headers.get('content-type') || '');
      if (resp.ok && ct.includes('image/')) {
        const buf = Buffer.from(await resp.arrayBuffer());
        const clockStr = new Date().toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });
        await notifier.sendTelegramPhoto(buf, `${label}（${clockStr}）`, opts);
      } else {
        const errJson = await resp.json().catch(() => ({}));
        await notifier.sendTelegramMessage(`⚠️ ${label}截取失败：${(errJson && errJson.error) || ('HTTP ' + resp.status)}`, opts);
      }
    };
    try {
      const targets = normTarget === 'all' ? ['mac', 'vm', 'pc'] : [normTarget];
      for (let i = 0; i < targets.length; i++) {
        await sendOneScreen(targets[i], i === targets.length - 1).catch(async (err) => {
          const reason = String((err && err.message) || 'unknown');
          const tip = reason === 'screen-locked'
            ? '电脑目前锁屏了，不能截屏哦。'
            : (reason === 'private-app' ? '前台是隐私应用，已自动保护不截屏。' : `截屏失败(${targets[i]})：${reason}`);
          await notifier.sendTelegramMessage(tip, i === targets.length - 1 ? { chatId, replyMarkup: screenMarkup } : { chatId });
        });
      }
    } catch (error) {
      await notifier.sendTelegramMessage('截屏失败：' + String((error && error.message) || 'unknown'), { chatId, replyMarkup: screenMarkup });
    }
    return;
  }

  // 4. /say 让桌面大肥鱼当场说话（支持路由到 Mac mini 床头 S5 / 漫步者 MR3 / 全屋阵列 / 哈基米声线）
  if (/^\/say(@\w+)?\s+(.+)/i.test(trimmed)) {
    let sentence = trimmed.replace(/^\/say(@\w+)?\s+/i, '').trim();
    let macTarget = '';
    let macRole = 'pet';
    let broadcastAll = false;
    let bypassSleepQuiet = false;
    if (/^(?:床头|s5|bedside)\s+/i.test(sentence)) {
      macTarget = 'bedside';
      bypassSleepQuiet = true;
      sentence = sentence.replace(/^(?:床头|s5|bedside)\s+/i, '').trim();
    } else if (/^(?:阵列|全屋|array)\s+/i.test(sentence)) {
      macTarget = 'array';
      broadcastAll = true;
      bypassSleepQuiet = true;
      sentence = sentence.replace(/^(?:阵列|全屋|array)\s+/i, '').trim();
    } else if (/^(?:mr3|漫步者)\s+/i.test(sentence)) {
      macTarget = 'mr3';
      sentence = sentence.replace(/^(?:mr3|漫步者)\s+/i, '').trim();
    } else if (/^(?:老音箱|3\.5|wired)\s+/i.test(sentence)) {
      macTarget = 'wired';
      sentence = sentence.replace(/^(?:老音箱|3\.5|wired)\s+/i, '').trim();
    }
    if (/^(?:哈基米|参谋|hakimi)\s+/i.test(sentence)) {
      macRole = 'advisor';
      if (!macTarget) macTarget = 'mr3';
      sentence = sentence.replace(/^(?:哈基米|参谋|hakimi)\s+/i, '').trim();
    }
    if (macTarget) {
      try {
        const base = (typeof getMacHubBaseUrl === 'function' ? getMacHubBaseUrl() : 'http://192.168.1.11:18790').replace(/\/+$/, '');
        const r = await fetch(`${base}/api/audio/speak`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            text: sentence,
            target: macTarget,
            role: macRole,
            broadcastAll,
            bypassSleepQuiet,
            urgent: bypassSleepQuiet,
          }),
          signal: AbortSignal.timeout(12000),
        });
        const j = await r.json().catch(() => ({}));
        if (r.ok && j && j.ok) {
          const devLabel = Array.isArray(j.macDevices) && j.macDevices.length ? `（${j.macDevices.join(' + ')}）` : '';
          await notifier.sendTelegramMessage(`🔊 已路由至 Mac mini 播报${devLabel}：「${sentence}」`, { chatId });
          return;
        }
      } catch (e) {
        log('say mac-hub relay err: ' + ((e && e.message) || e));
      }
    }
    emitChatTurn(sentence);
    await notifier.sendTelegramMessage('已经让家里电脑上的我说出口啦：「' + sentence + '」', { chatId });
    return;
  }

  // 4.5 /restart 远程重启家里电脑上的大肥鱼（/work 或 /agy 模式下仅显式 /restart 触发）
  if (/^\/restart(@\w+)?$/i.test(trimmed) || (getTelegramChatTarget() === 'chat' && RESTART_PET_PATTERN.test(trimmed))) {
    await notifier.sendTelegramMessage('收到，家里电脑上的大肥鱼这就重启，几秒后回来～', { chatId });
    setTimeout(() => restartPetApp('telegram'), 700);
    return;
  }

  // 4.8 常驻反重力参谋模式（/agy 锁定后，普通文字直达 Google Antigravity，不依赖 DSH 连接）
  if (!_fromAgyBridge && getTelegramChatTarget() === 'agy') {
    await getAgyBridge().runAndDeliver({
      chatId,
      prompt: trimmed,
      notifier,
      isLocked: true,
    });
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
      if (targetChannel === 'chat') {
        try {
          recordPartnerJournal('fish', 'tg_chat', `主人在 Telegram 跟${getPetName()}聊「${trimmed.slice(0, 36)}」→ ${getPetName()}回「${String(replyText || '').slice(0, 52)}」`);
        } catch {}
      }
      if (targetChannel === 'chat' && notifier.config.telegram.sendVoice) {
        const voiceRes = await synthesizeBreezeOnlyAudio(replyText);
        if (voiceRes && voiceRes.audio) {
          await notifier.sendTelegramAudio(voiceRes.audio, '大肥鱼回复', { chatId, mime: voiceRes.mime });
        }
      }
    };
    const timeoutMs = targetChannel === 'work' ? WORK_MAX_WAIT_MS : 90000;
    const timer = setTimeout(() => {
      if (!pendingTelegramChat) return;
      const p = pendingTelegramChat;
      pendingTelegramChat = null;
      if (p.channel === 'work') stopWorkProgressMonitor();
      const partial = stripDsmlArtifacts(p.messages.length ? p.messages.join('\n\n') : p.delta.trim());
      if (partial) {
        p.deliver(partial).catch(() => {});
      } else if (p.channel === 'work') {
        notifier.sendTelegramMessage(
          `主工作区【${getWorkBindingTitle()}】已运行超过 ${Math.round(WORK_MAX_WAIT_MS / 60000)} 分钟，阶梯心跳先休息一下；最终结果完成后依然会自动推送给你哦～（随时发 /work_status 查看）`,
          { chatId, replyMarkup: buildWorkProgressMarkup() }
        ).catch(() => {});
      } else {
        // /chat 陪聊超时无正文时自动无缝切兜底模型接话，不再丢出冰冷超时中断对话！
        fallbackTelegramChatReply({
          userText: p.userText || trimmed,
          domainCtx: p.domainCtx || '',
          reason: 'timeout',
        }).then((fb) => p.deliver(fb)).catch(() => {});
      }
    }, timeoutMs);
    pendingTelegramChat = { chatId, channel: targetChannel, userText: trimmed, domainCtx: '', messages: [], delta: '', timer, deliver };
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
            tgDomainCtx = [tgDomainCtx, '[背景参考 · 桌宠实时扫描全部邮箱拿到的真实邮件与正文摘要（严格据此回答主人，切勿说没法扫邮件）：\n' + mr.text + '\n]'].filter(Boolean).join('\n');
          }
        }
      } catch {}
    }
    let tgHealthCtx = '';
    if (targetChannel === 'chat') {
      try {
        tgHealthCtx = await buildHealthContextTagForDsh({ forceFresh: DSH_HEALTH_QUERY_RE.test(trimmed) });
      } catch {}
    }
    const tgRemCtx = targetChannel === 'chat'
      ? [buildRecentReminderContext(reminderCenter, tgAcked), buildRecentScreenPeekContext(), buildRecentLocalActionContext(trimmed), buildAgyPartnerContextForFish(), tgHealthCtx, tgDomainCtx].filter(Boolean).join('\n')
      : '';
    if (pendingTelegramChat && pendingTelegramChat.channel === 'chat') {
      pendingTelegramChat.domainCtx = tgRemCtx;
    }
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
      if (targetChannel === 'work') {
        stopWorkProgressMonitor();
        workTurnBuffer = { turn: null, messages: [], delta: '', startedAt: 0, lastActivityAt: 0, stepCount: 0, lastEventLabel: '待命' };
      }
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

  if (String(data || '').startsWith('healthmeal:')) {
    const hmParts = String(data || '').split(':');
    const hmAct = hmParts[1] || '';
    const mealId = hmParts[2] || '';
    if (hmAct === 'revise' && mealId) {
      pendingMealRevision.set(String(chatId), { mealId, expiresAt: Date.now() + 10 * 60 * 1000 });
      await notifier.answerCallbackQuery(callbackQueryId, '请直接打字发修正热量或口味描述');
      await notifier.sendTelegramMessage(
        '✏️ **请直接打字回复修正信息**（10 分钟内有效，发 `/cancel` 取消）：\n'
        + '• 可直接填精确卡路里，例如：`620`\n'
        + '• 也可描述真实口味/油盐/剩余份量交 AI 思考重算，例如：`汤没喝、米饭只吃了一半、但加了一勺辣油`',
        { chatId }
      );
      return;
    }
    if (hmAct === 'del' && mealId) {
      const r = await callMacHealthFitness('/api/health/fitness/meal/delete', 'POST', { mealId }, 8000);
      await notifier.answerCallbackQuery(callbackQueryId, r && r.ok ? '已删除该条饮食记录' : '删除失败或已删除');
      if (messageId) {
        await notifier.editTelegramMessageText(chatId, messageId, (text || '饮食记录') + '\n\n🗑 已删除该条记录').catch(() => {});
      }
      return;
    }
  }

  // 0. /agy 模式下隔离的附件处理选择（发给参谋查看 / 交给大肥鱼备份存档 / 取消）
  if (String(data || '').startsWith('agyfile:')) {
    cleanupExpiredAgyAttachments();
    const afParts = String(data || '').split(':');
    const afAct = afParts[1] || '';
    const afToken = afParts[2] || '';
    const entry = pendingAgyAttachments.get(afToken);
    if (!entry || entry.chatId !== String(chatId)) {
      await notifier.answerCallbackQuery(callbackQueryId, '该附件选择已过期或已处理 ⌛');
      if (messageId) {
        await notifier.editTelegramMessageText(chatId, messageId, (text || '附件处理') + '\n\n⌛ 已过期或已处理');
      }
      return;
    }
    if (afAct === 'note') {
      const prevTarget = getTelegramChatTarget();
      if (prevTarget !== 'agy') {
        setTelegramChatTarget('agy');
        clearStrictUnlockTimer();
        telegramReceiveScope = 'both';
      }
      entry.expiresAt = Date.now() + AGY_ATTACHMENT_TTL_MS;
      savePendingAgyAttachmentsToDisk();
      pendingAgyAttachmentNote.set(String(chatId), {
        token: afToken,
        messageId: messageId || null,
        origText: text || '附件处理',
        expiresAt: entry.expiresAt,
      });
      await notifier.answerCallbackQuery(callbackQueryId, '✍️ 已切给哈基米，请直接发送备注');
      await notifier.sendTelegramMessage(
        '✍️ 已自动切至 🧠 哈基米（/agy）——请直接回复你要补充的备注或问题（下一条消息会自动附在这份附件上一起发给哈基米；发送 /cancel 可取消）：',
        {
          chatId,
          replyMarkup: {
            inline_keyboard: [[
              { text: '🧠 不加备注直接发', callback_data: 'agyfile:send:' + afToken },
              { text: '❌ 取消丢弃', callback_data: 'agyfile:cancel:' + afToken },
            ]],
          },
        }
      );
      return;
    }
    const existingWait = pendingAgyAttachmentNote.get(String(chatId));
    if (existingWait && existingWait.token === afToken) pendingAgyAttachmentNote.delete(String(chatId));
    pendingAgyAttachments.delete(afToken);
    savePendingAgyAttachmentsToDisk();
    if (afAct === 'cancel') {
      await notifier.answerCallbackQuery(callbackQueryId, '已取消，未存档也未发给 AI');
      if (messageId) {
        await notifier.editTelegramMessageText(chatId, messageId, (text || '附件处理') + '\n\n❌ 已取消丢弃（未存档也未传给 AI）');
      }
      return;
    }
    if (afAct === 'backup') {
      const entryItems = Array.isArray(entry.items) && entry.items.length ? entry.items : [entry];
      await notifier.answerCallbackQuery(callbackQueryId, `📦 正在批量交给大肥鱼备份存档（${entryItems.length} 份）…`);
      if (messageId) {
        await notifier.editTelegramMessageText(chatId, messageId, (text || '附件处理') + `\n\n📦 已交给大肥鱼执行本地/MEGA 存档（共 ${entryItems.length} 份）`);
      }
      if (entryItems.length === 1) {
        const it = entryItems[0];
        const dl = await notifier.downloadTelegramFile(it.fileId);
        if (!dl || !dl.ok) {
          await notifier.sendTelegramMessage('下载附件失败了，没备份成功：' + ((dl && dl.error) || '未知错误'), { chatId });
          return;
        }
        const originalName = it.isDoc ? it.originalName : path.basename(dl.filePath || it.originalName || 'photo.jpg');
        const ext = path.extname(originalName) || path.extname(dl.filePath || '') || it.ext;
        await archiveTelegramAttachmentToVault({
          chatId,
          buffer: dl.buffer,
          isDoc: it.isDoc,
          capText: entry.capText,
          originalName,
          ext,
          mime: it.mime,
          notifier,
        });
        return;
      }
      let okCount = 0;
      const savedNames = [];
      for (const it of entryItems) {
        const dl = await notifier.downloadTelegramFile(it.fileId);
        if (!dl || !dl.ok) continue;
        const originalName = it.isDoc ? it.originalName : path.basename(dl.filePath || it.originalName || 'photo.jpg');
        const ext = path.extname(originalName) || path.extname(dl.filePath || '') || it.ext;
        const rec = getBackupVault().saveBuffer({
          buffer: dl.buffer,
          kind: it.isDoc ? 'file' : 'photo',
          label: entry.capText,
          caption: entry.capText,
          originalName,
          ext,
          mime: it.mime,
        });
        if (rec) {
          okCount += 1;
          savedNames.push(rec.fileName);
          try {
            const mega = getMegaBackup();
            if (mega && mega.isConfigured()) {
              const up = await mega.uploadBuffer({ relPath: rec.relPath, fileName: rec.fileName, buffer: dl.buffer });
              if (up && up.ok) getBackupVault().setMegaInfo(rec.id, { nodeId: up.nodeId, remotePath: up.remotePath });
            }
          } catch {}
        }
      }
      await notifier.sendTelegramMessage(
        `✅ 已批量安全备份 ${okCount}/${entryItems.length} 份附件！\n• 文件：${savedNames.slice(0, 6).join('、')}${savedNames.length > 6 ? ' 等' : ''}`,
        { chatId }
      );
      return;
    }
    if (afAct === 'meal') {
      await notifier.answerCallbackQuery(callbackQueryId, '🍱 正在调用多模态视觉模型估算食物热量…');
      if (messageId) {
        await notifier.editTelegramMessageText(chatId, messageId, (text || '附件处理') + '\n\n🍱 正在识别食物并估算卡路里…').catch(() => {});
      }
      const dl = await notifier.downloadTelegramFile(entry.fileId);
      if (!dl || !dl.ok) {
        await notifier.sendTelegramMessage('下载食物照片失败：' + ((dl && dl.error) || '未知错误'), { chatId });
        return;
      }
      const res = await callMacHealthFitness('/api/health/fitness/meal/photo', 'POST', {
        imageBase64: dl.buffer.toString('base64'),
        mime: entry.mime || 'image/jpeg',
        caption: entry.capText || '',
      }, 35000);
      if (res && res.ok && res.meal) {
        await notifier.sendTelegramMessage(formatMealCardText(res.meal), {
          chatId,
          replyMarkup: buildMealCardMarkup(res.meal.id),
        });
      } else {
        await notifier.sendTelegramMessage('⚠️ 饮食热量识别失败：' + ((res && res.error) || '请附一句菜品描述重试'), { chatId });
      }
      return;
    }
    if (afAct === 'scan') {
      await notifier.answerCallbackQuery(callbackQueryId, '📄 正在调用视觉模型识别单据…');
      const dl = await notifier.downloadTelegramFile(entry.fileId);
      if (!dl || !dl.ok) {
        await notifier.sendTelegramMessage('下载图片失败，无法识别：' + ((dl && dl.error) || '未知错误'), { chatId });
        return;
      }
      const originalName = entry.isDoc ? entry.originalName : path.basename(dl.filePath || entry.originalName || 'photo.jpg');
      const ext = path.extname(originalName) || path.extname(dl.filePath || '') || entry.ext;
      if (messageId) {
        await notifier.editTelegramMessageText(chatId, messageId, (text || '附件处理') + '\n\n📄 正在识别生活单据内容…');
      }
      await getTelegramBotExt().handleScannedImage({
        chatId,
        buffer: dl.buffer,
        mime: entry.mime || 'image/jpeg',
        caption: entry.capText,
        notifier,
        onArchiveBackup: async () => {
          await archiveTelegramAttachmentToVault({ chatId, buffer: dl.buffer, isDoc: entry.isDoc, capText: entry.capText, originalName, ext, mime: entry.mime, notifier });
        },
      });
      return;
    }
    if (afAct === 'chat' || afAct === 'work') {
      const entryItems = Array.isArray(entry.items) && entry.items.length ? entry.items : [entry];
      const isWork = afAct === 'work';
      const targetLabel = isWork ? '🛠️ 大肥鱼主工作区（/work）' : '🐟 大肥鱼闲聊（/chat）';
      await notifier.answerCallbackQuery(callbackQueryId, `已切至 ${isWork ? '/work 主工作区' : '/chat 闲聊'}，正在转交 ${entryItems.length} 份附件…`);
      if (isWork) {
        setTelegramChatTarget('work');
        armWorkStrictLock(chatId);
        try { if (!agentStreams.work) startAgentStream('work'); } catch {}
      } else {
        setTelegramChatTarget('chat');
        enterChatStrictMode(chatId);
      }
      const savedList = [];
      for (const it of entryItems) {
        const dl = await notifier.downloadTelegramFile(it.fileId);
        if (!dl || !dl.ok) continue;
        const originalName = it.isDoc ? it.originalName : path.basename(dl.filePath || it.originalName || 'photo.jpg');
        const ext = path.extname(originalName) || path.extname(dl.filePath || '') || it.ext;
        try {
          const tmpPath = saveTempAgyAttachment(dl.buffer, originalName, ext);
          savedList.push({ tmpPath, originalName, isDoc: it.isDoc });
        } catch {}
      }
      if (messageId) {
        await notifier.editTelegramMessageText(
          chatId,
          messageId,
          (text || '附件处理') + `\n\n🔀 已自动切换至 ${targetLabel} 并转交 ${savedList.length}/${entryItems.length} 份附件`
        ).catch(() => {});
      }
      if (!savedList.length) {
        await notifier.sendTelegramMessage(`下载附件失败，已先为你切换到 ${targetLabel}。`, { chatId });
        return;
      }
      const capStr = String(entry.capText || '').trim();
      const forwardPrompt = savedList.length === 1
        ? `[主人通过 Telegram 发来一张${savedList[0].isDoc ? '文件' : '图片'}，已保存在本机：${savedList[0].tmpPath}]${capStr ? '\n主人说：' + capStr : '\n请查看这份图片并结合上下文回复主人。'}`
        : `[主人通过 Telegram 组团发来 ${savedList.length} 份图片/附件，已保存在本机：\n${savedList.map((s, idx) => `${idx + 1}. ${s.tmpPath}`).join('\n')}]${capStr ? '\n主人说：' + capStr : '\n请查看这组图片并回复主人。'}`;
      await handleTelegramCommand({ chatId, text: forwardPrompt, notifier });
      return;
    }
    if (afAct === 'send') {
      const entryItems = Array.isArray(entry.items) && entry.items.length ? entry.items : [entry];
      const switchedFrom = getTelegramChatTarget();
      if (switchedFrom !== 'agy') {
        setTelegramChatTarget('agy');
        clearStrictUnlockTimer();
        telegramReceiveScope = 'both';
      }
      await notifier.answerCallbackQuery(callbackQueryId, `🧠 已切至 /agy，正在把 ${entryItems.length} 份附件交给哈基米…`);
      await deliverPendingAgyAttachmentToBridge(entry, {
        chatId,
        notifier,
        messageId,
        origText: (text || '附件处理') + (switchedFrom !== 'agy' ? '\n🔀 已自动切换对话对象 → 🧠 哈基米（/agy）' : ''),
      });
      return;
    }
    await notifier.answerCallbackQuery(callbackQueryId);
    return;
  }

  if (data === 'watch:status') {
    await notifier.answerCallbackQuery(callbackQueryId, '已刷新手表对讲网关状态');
    await notifier.sendTelegramMessage(getWatchIntercom().formatStatusText(), {
      chatId,
      replyMarkup: {
        inline_keyboard: [[
          { text: '🔄 刷新对讲网关', callback_data: 'watch:status' },
          { text: '🧠 参谋状态', callback_data: 'agy:status' },
        ]],
      },
    });
    return;
  }

  if (data === 'qa:status') {
    await notifier.answerCallbackQuery(callbackQueryId, '已刷新质量门禁面板');
    await notifier.sendTelegramMessage(getQaGate().formatStatusText(), {
      chatId,
      replyMarkup: {
        inline_keyboard: [[
          { text: '🔄 刷新门禁面板', callback_data: 'qa:status' },
          { text: '🧠 参谋状态', callback_data: 'agy:status' },
        ]],
      },
    });
    return;
  }

  if (await getAgyBridge().handleTelegramCallback({
    chatId,
    messageId,
    text,
    callbackQueryId,
    data,
    notifier,
    getTarget: getTelegramChatTarget,
    setTarget: (nextMode) => {
      setTelegramChatTarget(nextMode);
      if (nextMode === 'agy') {
        clearStrictUnlockTimer();
        telegramReceiveScope = 'both';
      }
    },
    onSwitchChat: async () => {
      setTelegramChatTarget('chat');
      enterChatStrictMode(chatId);
      const voiceOn = notifier.config.telegram.sendVoice !== false;
      await notifier.sendTelegramMessage(
        `💬 已切回大肥鱼陪聊模式（${voiceOn ? '🔊 外部 API 语音朗读：已开启' : '🔇 仅文字'}）`,
        { chatId, replyMarkup: buildVoiceToggleMarkup(voiceOn) }
      );
      await flushHeldMessages('chat', chatId);
    },
  })) {
    return;
  }
  if (await getDeepSeekBalance().handleTelegramCallback({ chatId, callbackQueryId, data, notifier })) {
    return;
  }
  if (await getTelegramBotExt().handleCallback({ chatId, messageId, text, callbackQueryId, data, notifier })) {
    return;
  }
  if (typeof gameDailyTracker !== 'undefined' && gameDailyTracker) {
    if (await gameDailyTracker.handleTelegramCallback({ chatId, messageId, callbackQueryId, data, notifier })) {
      return;
    }
  }
  const parts = String(data || '').split(':');
  if (parts[0] === 'syncdiff' && parts[1] === 'run') {
    await notifier.answerCallbackQuery(callbackQueryId, '🔄 正在实时比对 Mac ↔ 台式机…');
    try {
      const lanTok = deriveLanPowerToken();
      const resp = await fetch('http://192.168.1.11:18790/api/sync/diff/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(lanTok ? { Authorization: 'Bearer ' + lanTok } : {}) },
        body: '{}',
        signal: AbortSignal.timeout(8000),
      });
      const r = await resp.json().catch(() => null);
      await notifier.sendTelegramMessage((r && r.report) || '⚠️ 比对失败', {
        chatId,
        replyMarkup: { inline_keyboard: [[{ text: '🔄 重新比对', callback_data: 'syncdiff:run' }]] },
      });
    } catch (e) {
      await notifier.sendTelegramMessage('⚠️ 比对失败：' + ((e && e.message) || 'Mac mini 暂不可达'), { chatId });
    }
    return;
  }
  if (parts[0] === 'work') {
    if (parts[1] === 'status') {
      await notifier.answerCallbackQuery(callbackQueryId, '正在刷新主工作区状态…');
      await notifier.sendTelegramMessage(buildWorkStatusSummaryText(), {
        chatId,
        replyMarkup: buildWorkProgressMarkup(),
      });
      return;
    }
    if (parts[1] === 'screen') {
      await notifier.answerCallbackQuery(callbackQueryId, '📸 正在截取电脑桌面…');
      try {
        const cap = await vision.captureScreen({ maxWidth: 1600, quality: 82 });
        if (cap && cap.ok && cap.buffer) {
          await notifier.sendTelegramPhoto(cap.buffer, `📸 主工作区【${getWorkBindingTitle()}】桌面快照`, { chatId });
        } else {
          await notifier.sendTelegramMessage('截屏失败了：' + ((cap && cap.error) || '未知错误'), { chatId });
        }
      } catch (e) {
        await notifier.sendTelegramMessage('截屏异常：' + ((e && e.message) || '未知错误'), { chatId });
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
        const clockStr = new Date().toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });
        await notifier.sendTelegramPhoto(
          frame.data,
          '当前电脑桌面（' + clockStr + '；注：Windows 安全桌面下的 UAC 弹窗本身可能不出现在截图中）',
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
  if (parts[0] === 'screen') {
    const sTarget = String(parts[1] || 'pc').toLowerCase();
    await notifier.answerCallbackQuery(callbackQueryId, `正在截取 ${sTarget === 'all' ? '三端桌面' : sTarget.toUpperCase()}…`);
    await handleTelegramCommand({ chatId, text: sTarget === 'all' ? '/screen_all' : `/screen_${sTarget}`, notifier });
    return;
  }
  if (parts[0] === 'uacr') {
    await notifier.answerCallbackQuery(callbackQueryId, '桌宠已完成重启并恢复运行 ✅');
    return;
  }
  if (parts[0] === 'wuwa648') {
    const hubBase = getMacHubBaseUrl();
    try {
      const r = await fetch(`${hubBase}/api/wuwa648`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'bought', source: 'pc-telegram-button' }),
        signal: AbortSignal.timeout(6000),
      }).then((x) => x.json());
      await notifier.answerCallbackQuery(callbackQueryId, '已确认购买，提醒已永久终止 ✅');
      const cycle = (r && r.state && r.state.cycle) || '2027-3rd-anniv';
      await notifier.sendTelegramMessage(`✅ 已确认购买《鸣潮》648 双倍（${cycle}）！后续周年庆前瞻与实装前的所有提醒已全部永久终止～`, { chatId });
    } catch (e) {
      await notifier.answerCallbackQuery(callbackQueryId, 'Mac mini 暂不可达，请稍后再试');
    }
    return;
  }
  if (parts[0] === 'tgvoice') {
    const nextOn = parts[1] === 'on';
    await notifier.answerCallbackQuery(callbackQueryId, nextOn ? '已开启 /chat 语音朗读 🔊' : '已关闭 /chat 语音朗读 🔇');
    await applyPcChatVoiceToggle(nextOn, { chatId, notifier, messageId, oldText: text, source: 'button' });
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
  if (parts[0] === 'mkt') {
    const mAction = parts[1];
    const mSym = parts.slice(2).join(':');
    if (mAction === 'mute' && mSym) {
      marketWatch.muteSymbolToday(mSym);
      await notifier.answerCallbackQuery(callbackQueryId, '今日已静音 ' + mSym + ' 🔕');
      if (messageId) {
        await notifier.editTelegramMessageText(chatId, messageId, (text || '行情提醒') + '\n\n🔕 今日已静音该标的异动推送');
      }
      return;
    }
    if (mAction === 'refresh') {
      await notifier.answerCallbackQuery(callbackQueryId, '正在拉取最新行情…');
      await marketWatch.refreshAll({ emitAlerts: false });
      const brief = marketWatch.formatBriefText();
      await notifier.sendTelegramMessage('📊 最新自选行情：\n' + brief, {
        chatId,
        replyMarkup: { inline_keyboard: [[{ text: '🔄 再次刷新', callback_data: 'mkt:refresh:ALL' }]] },
      });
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
  if (parts[0] === 'qqrev') {
    const act = String(parts[1] || '');
    const revId = String(parts[2] || '');
    try {
      const res = await fetch('http://192.168.1.11:18790/api/qq/review/action', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: revId, action: act }),
        signal: AbortSignal.timeout(9000),
      });
      const r = await res.json();
      await notifier.answerCallbackQuery(callbackQueryId, (r && r.message) ? r.message.slice(0, 120) : '已处理');
      await notifier.sendTelegramMessage((r && r.message) || '已处理审核条目', { chatId });
    } catch {
      await notifier.answerCallbackQuery(callbackQueryId, 'Mac mini QQ 机器人暂不可达');
    }
    return;
  }
  if (parts[0] === 'qq') {
    const sub = String(parts[1] || '');
    if (sub === 'restart') {
      await notifier.answerCallbackQuery(callbackQueryId, '正在热重启 QQ 机器人…');
      await handleTelegramCommand({ chatId, text: '/qq_restart', notifier });
      return;
    }
    if (sub === 'mute') {
      await notifier.answerCallbackQuery(callbackQueryId, '正在切换 QQ 急停状态…');
      await handleTelegramCommand({ chatId, text: '/qq_mute', notifier });
      return;
    }
    if (sub === 'sync_mem') {
      try {
        await fetch('http://192.168.1.11:18790/api/qq/memory/sync', { method: 'POST', signal: AbortSignal.timeout(8000) });
      } catch {}
      await notifier.answerCallbackQuery(callbackQueryId, '已刷新脱敏记忆池 ✅');
      await handleTelegramCommand({ chatId, text: '/qq_status', notifier });
      return;
    }
    if (sub === 'fu_intro') {
      await notifier.answerCallbackQuery(callbackQueryId, '正在向 fu 发送介绍…');
      await handleTelegramCommand({ chatId, text: '/qq_fu_intro', notifier });
      return;
    }
    await notifier.answerCallbackQuery(callbackQueryId, '已刷新 QQ 状态');
    await handleTelegramCommand({ chatId, text: '/qq_status', notifier });
    return;
  }
  if (parts[0] === 'theater' && voiceTheater) {
    const tAct = String(parts[1] || '').toLowerCase();
    const buildMarkup = () => {
      const st = voiceTheater.getStatus();
      return {
        inline_keyboard: [
          [
            { text: '🎭 电脑现场试演一次', callback_data: 'theater:test' },
            { text: st.enabled ? '⏸ 暂停剧场' : '▶️ 开启剧场', callback_data: 'theater:toggle' },
          ],
          [{ text: '🔄 刷新当前概率', callback_data: 'theater:status' }],
        ],
      };
    };
    if (tAct === 'test') {
      nextTheaterForceRequest = { eventId: '', at: Date.now() };
      emitChatTurn('主人，今天记得按时喝水歇一歇眼睛哦～');
      await notifier.answerCallbackQuery(callbackQueryId, '🎭 已触发电脑现场试演！');
      return;
    }
    if (tAct === 'toggle') {
      const cur = voiceTheater.getStatus();
      voiceTheater.updateConfig({ enabled: !cur.enabled });
      await notifier.answerCallbackQuery(callbackQueryId, !cur.enabled ? '已开启抢麦剧场 🎭' : '已暂停抢麦剧场 ⏸');
    } else {
      await notifier.answerCallbackQuery(callbackQueryId, '已刷新剧场概率 🔄');
    }
    const st = voiceTheater.getStatus();
    const pct = Math.round(st.currentChance * 100);
    await notifier.sendTelegramMessage(
      `🎭 双声线抢麦剧场（${st.enabled ? '已开启 ✅' : '已关闭 ⏸'}）\n• 当前下次抢麦概率：${pct}%（已连续正常播报 ${st.missCount} 次，满 ${st.config.hardPityCount} 次保底）\n• 已装载剧本：${st.scriptsCount} 套`,
      { chatId, replyMarkup: buildMarkup() }
    );
    return;
  }
  if (parts[0] === 'ha' && parts[1] === 'pc') {
    const pAct = String(parts[2] || '').toLowerCase();
    if (pAct === 'cancel' || pAct === 'stay_awake') {
      await notifier.answerCallbackQuery(callbackQueryId, '🖥️ 已保持台式机运行');
      if (messageId) {
        await notifier.editTelegramMessageText(chatId, messageId, (text || '台式机电源提醒') + '\n\n🖥️ 好的，台式机继续保持运行。').catch(() => {});
      }
      return;
    }
    if (pAct === 'display_off') {
      await notifier.answerCallbackQuery(callbackQueryId, '🌑 正在关闭全部显示器…');
      executePowerAction('display_off');
      await notifier.sendTelegramMessage('🌑 已为你关闭台式机全部显示器进入息屏省电状态。', { chatId });
      return;
    }
    if (pAct === 'sleep') {
      await notifier.answerCallbackQuery(callbackQueryId, '😴 正在让台式机进入休眠…');
      if (messageId) {
        await notifier.editTelegramMessageText(chatId, messageId, (text || '台式机电源提醒') + '\n\n😴 已下发休眠指令，台式机马上休眠。').catch(() => {});
      }
      setTimeout(() => { try { executePowerAction('sleep'); } catch {} }, 800);
      return;
    }
    if (pAct === 'shutdown') {
      await notifier.answerCallbackQuery(callbackQueryId, '请二次确认关机');
      await notifier.sendTelegramMessage('⚠️ 确认要立即关闭 ASUS 台式机吗？', {
        chatId,
        replyMarkup: {
          inline_keyboard: [[
            { text: '✅ 确认立即关机', callback_data: 'ha:pc:shutdown_confirm' },
            { text: '😴 改为休眠', callback_data: 'ha:pc:sleep' },
            { text: '❌ 取消', callback_data: 'ha:pc:cancel' },
          ]],
        },
      });
      return;
    }
    if (pAct === 'shutdown_confirm') {
      await notifier.answerCallbackQuery(callbackQueryId, '⏻ 正在关闭台式机（8秒后关机）…');
      if (messageId) {
        await notifier.editTelegramMessageText(chatId, messageId, (text || '台式机电源提醒') + '\n\n⏻ 已确认关机，台式机将在 8 秒后关闭。').catch(() => {});
      }
      setTimeout(() => { try { executePowerAction('shutdown'); } catch {} }, 800);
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
  const forwardReminderActionToMacHub = (action, id, mins) => {
    try {
      const base = (typeof getMacHubBaseUrl === 'function' ? getMacHubBaseUrl() : 'http://192.168.1.11:18790').replace(/\/+$/, '');
      fetch(`${base}/api/reminders/action`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, id, mins }),
        signal: AbortSignal.timeout(4000),
      }).catch(() => {});
    } catch {}
  };
  if (action === 'ack') {
    reminderCenter.acknowledge(remId);
    forwardReminderActionToMacHub('ack', remId);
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
    forwardReminderActionToMacHub('snooze', remId, mins);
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
    forwardReminderActionToMacHub('del', remId);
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
// 热重启回来 2.8 秒后自动续接重启前暂存的参谋插话队列，确保绝不漏单
setTimeout(() => {
  try {
    if (mobileNotifier && mobileNotifier.telegramConfigured && mobileNotifier.telegramConfigured()) {
      getAgyBridge().resumeDeferredInterjections({ notifier: mobileNotifier });
    }
  } catch (e) {
    log('resumeDeferredInterjections boot err: ' + ((e && e.message) || e));
  }
}, 2800);

function pushMobileNotification(payload) {
  try {
    const ev = String((payload && payload.event) || '');
    // 严格单侧接收拦截：不丢弃，改入暂存队列，待解除限制或切换频道后补推并标注「多久前」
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
let gameCalendarWin = null;
const gameCalendar = createGameCalendarService({
  userDataDir: USER_ACCOUNTS_DIR,
  log: (line) => log('game-cal ' + line),
  polishVoiceText: async (rawText) => {
    const res = await aiService.complete({
      systemPrompt: fishPersonaCard.buildSystemPrompt(
        '你是桌面宠物「大肥鱼」（活泼、有一点傲娇又贴心照顾主人的小蓝鱼女仆）。',
        {
          charName: typeof getPetName === 'function' ? getPetName() : '大肥鱼',
          taskInstruction: '请把用户给你的二游日程事实清单，改写成一段适合直接通过外部语音 API 朗读的大肥鱼口语播报：1) 保留全部准确天数、游戏名、区服和事件，绝不漏掉也不编造；2) 语气自然俏皮，像在跟主人面对面提醒；3) 纯中文口语标点，不要 Markdown、星号、括号注释或颜文字，不要让数字粘连（例如用「1999的4.2版本」）；4) 简洁顺口，控制在 220 字以内，只输出最终要念出来的台词。',
        }
      ),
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

const gameDailyTracker = createGameDailyTracker({
  stateFile: path.join(USER_ACCOUNTS_DIR, 'game-daily-tracker.json'),
  gameCalendarConfigFile: path.join(USER_ACCOUNTS_DIR, 'game-calendar-config.json'),
  gameCalendarService: gameCalendar,
  log: (line) => log('game-daily ' + line),
});

function getGameDailyPayload() {
  return {
    ok: true,
    daily: gameDailyTracker.getDailyStatus(),
    pass: gameDailyTracker.getPassSummary(),
  };
}

function emitGameDailyUpdateToWin() {
  if (win && !win.isDestroyed()) {
    try { win.webContents.send('pet:game-daily-update', getGameDailyPayload()); } catch {}
  }
}

function mirrorGameDailyActionToMac(payload) {
  try {
    const lanTok = deriveLanPowerToken();
    fetch('http://192.168.1.11:18790/api/games/daily/action', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(lanTok ? { Authorization: 'Bearer ' + lanTok } : {}) },
      body: JSON.stringify({ ...payload, fromPc: true }),
      signal: AbortSignal.timeout(3000),
    }).catch(() => {});
  } catch {}
}

ipcMain.handle('pet:game-daily-get', () => getGameDailyPayload());
ipcMain.handle('pet:game-daily-toggle', (_e, gameId) => {
  const r = gameDailyTracker.toggleDone(gameId);
  if (r && r.ok) mirrorGameDailyActionToMac({ action: 'mark', gameId: r.gameId, done: r.done });
  emitGameDailyUpdateToWin();
  return { ...r, ...getGameDailyPayload() };
});
ipcMain.handle('pet:game-daily-all-done', () => {
  const r = gameDailyTracker.markDone('all', { done: true, by: 'manual' });
  if (r && r.ok) mirrorGameDailyActionToMac({ action: 'all_done' });
  emitGameDailyUpdateToWin();
  return { ...r, ...getGameDailyPayload() };
});
ipcMain.handle('pet:game-daily-mp', (_e, payload = {}) => {
  const r = gameDailyTracker.setMonthlyPass(payload.gameId, Number(payload.days) || 30, {
    extend: Boolean(payload.extend),
    billingCurrency: payload.billingCurrency || '',
  });
  if (r && r.ok) mirrorGameDailyActionToMac({ action: 'mp', ...payload });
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
  if (r && r.ok) mirrorGameDailyActionToMac({ action: 'bp', ...payload });
  emitGameDailyUpdateToWin();
  return { ...r, ...getGameDailyPayload() };
});

function triggerGameDailyCheck(reason = 'pc_boot', opts = {}) {
  try {
    const res = gameDailyTracker.evaluateTrigger(reason, opts);
    if (!res || !res.shouldNotify) return res;
    log(`game-daily triggered reason=${reason} pending=${res.status.pendingCount} alerts=${res.pass.alerts.length}`);
    if (res.voiceLine) {
      try { emitChatTurn(res.voiceLine); } catch {}
    }
    pushMobileNotification({
      event: 'gameCalendar',
      title: '🎮 二游每日日课 & 月卡提醒',
      body: res.cardText,
      priority: 'normal',
      barkCall: false,
      replyMarkup: res.replyMarkup,
    });
    return res;
  } catch (e) {
    log('game-daily trigger err: ' + ((e && e.message) || e));
    return { shouldNotify: false, reason: 'error' };
  }
}

// 回家开机自动启动大肥鱼 35 秒后触发一次今日二游日课检查（每游戏日最多一次）
setTimeout(() => {
  triggerGameDailyCheck('pc_boot');
}, 35_000).unref?.();

// 每 30 秒检查一次前台进程：若识别到卡片开启的二游 PC 客户端累计运行 >= 2 分钟，自动勾掉今日日课
setInterval(() => {
  try {
    const act = activityMonitor && typeof activityMonitor.agentActivity === 'function' ? activityMonitor.agentActivity() : null;
    const procName = act && (act.processName || act.app || act.label || '');
    if (procName) {
      const autoDone = gameDailyTracker.recordProcessTick([procName], 30);
      if (autoDone && autoDone.length) {
        log('game-daily auto-checked via process: ' + autoDone.map((g) => g.name).join(','));
        for (const g of autoDone) mirrorGameDailyActionToMac({ action: 'mark', gameId: g.id, done: true, by: 'auto-proc' });
        emitGameDailyUpdateToWin();
      }
    }
  } catch {}
}, 30_000).unref?.();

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
    // 优先贴在大肥鱼同屏的另一侧，不压住桌宠本体
    const petCenterX = petBounds.x + petBounds.width / 2;
    const screenCenterX = area.x + area.width / 2;
    if (petCenterX >= screenCenterX) {
      x = Math.round(Math.max(area.x + 16, petBounds.x - clampedW - 14));
    } else {
      x = Math.round(Math.min(area.x + area.width - clampedW - 16, petBounds.x + petBounds.width + 14));
    }
    // 若紧贴时超出屏幕或挤得太窄，回退到同屏偏中位置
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

let kabuDeskWin = null;

function openKabuDeskWindow() {
  if (kabuDeskWin && !kabuDeskWin.isDestroyed()) {
    if (kabuDeskWin.isMinimized()) kabuDeskWin.restore();
    kabuDeskWin.show();
    try { kabuDeskWin.moveTop(); } catch {}
    kabuDeskWin.focus();
    return { ok: true, reused: true };
  }
  const disp = screen.getPrimaryDisplay();
  const wa = (disp && disp.workArea) || { x: 80, y: 60, width: 1280, height: 800 };
  const width = Math.min(1180, Math.max(920, wa.width - 120));
  const height = Math.min(780, Math.max(620, wa.height - 90));
  const x = Math.round(wa.x + (wa.width - width) / 2);
  const y = Math.round(wa.y + (wa.height - height) / 2);
  kabuDeskWin = new BrowserWindow({
    x, y, width, height,
    minWidth: 860, minHeight: 580,
    frame: false,
    transparent: false,
    backgroundColor: '#0b101b',
    resizable: true,
    hasShadow: true,
    alwaysOnTop: false,
    skipTaskbar: false,
    title: 'UFJ 证券台 · kabuステーション® 现代外壳',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  kabuDeskWin.on('closed', () => { kabuDeskWin = null; });
  kabuDeskWin.loadURL(`http://127.0.0.1:${PORT}/app/kabu-desk-window.html`);
  return { ok: true, reused: false };
}

function closeKabuDeskWindow() {
  if (kabuDeskWin && !kabuDeskWin.isDestroyed()) {
    try { kabuDeskWin.close(); } catch {}
  }
  kabuDeskWin = null;
}

function minimizeNativeKabuStation() {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') return resolve({ ok: false, error: 'win32-only' });
    const ps = [
      'Add-Type -TypeDefinition \'using System; using System.Collections.Generic; using System.Runtime.InteropServices; using System.Text; public class KabuWinCtl { public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam); [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow); [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam); [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId); [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd); [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowTextLength(IntPtr hWnd); public static int HidePid(uint pid) { int n = 0; EnumWindows((h, l) => { uint p; GetWindowThreadProcessId(h, out p); if (p == pid && IsWindowVisible(h) && GetWindowTextLength(h) > 0) { ShowWindow(h, 0); n++; } return true; }, IntPtr.Zero); return n; } }\';',
      '$procs = Get-Process -Name "KabuS" -ErrorAction SilentlyContinue;',
      '$cnt = 0;',
      'foreach ($p in $procs) { $cnt += [KabuWinCtl]::HidePid([uint32]$p.Id); }',
      'Write-Output $cnt;',
    ].join(' ');
    execFile('powershell.exe', ['-NoProfile', '-WindowStyle', 'Hidden', '-Command', ps], { windowsHide: true, timeout: 6000 }, (err, stdout) => {
      if (err) return resolve({ ok: false, error: err.message });
      const hidden = Number(String(stdout || '').trim()) || 0;
      resolve({ ok: true, hidden, note: hidden > 0 ? '已将原版 kabuステーション 完全隐藏离开任务栏，API 引擎继续后台运行' : '原版 kabuステーション 已处于隐藏状态（不在任务栏）' });
    });
  });
}

function showNativeKabuStation() {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') return resolve({ ok: false, error: 'win32-only' });
    const ps = [
      'Add-Type -TypeDefinition \'using System; using System.Runtime.InteropServices; using System.Text; public class KabuWinShow { public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam); [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow); [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd); [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam); [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId); [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount); public static int ShowPid(uint pid) { int n = 0; EnumWindows((h, l) => { uint p; GetWindowThreadProcessId(h, out p); if (p == pid) { var sb = new StringBuilder(256); GetWindowText(h, sb, 256); var t = sb.ToString(); if (t.Contains("kabu") || t.Contains("ステーション") || t.Contains("ログイン")) { ShowWindow(h, 5); ShowWindow(h, 9); SetForegroundWindow(h); n++; } } return true; }, IntPtr.Zero); return n; } }\';',
      '$procs = Get-Process -Name "KabuS" -ErrorAction SilentlyContinue;',
      '$cnt = 0;',
      'foreach ($p in $procs) { $cnt += [KabuWinShow]::ShowPid([uint32]$p.Id); }',
      'Write-Output $cnt;',
    ].join(' ');
    execFile('powershell.exe', ['-NoProfile', '-WindowStyle', 'Hidden', '-Command', ps], { windowsHide: true, timeout: 6000 }, (err, stdout) => {
      if (err) return resolve({ ok: false, error: err.message });
      const shown = Number(String(stdout || '').trim()) || 0;
      resolve({ ok: true, shown, note: shown > 0 ? '已唤出原版 kabuステーション 窗口' : '未找到运行中的 kabuステーション 窗口' });
    });
  });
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
    const payload = {
      event: 'priceWatch',
      title: alert.pushTitle,
      body: alert.pushBody,
      priority: alert.severe ? 'urgent' : (alert.quiet ? 'quiet' : 'normal'),
      barkCall: false,
      replyMarkup: { inline_keyboard: kbRows },
    };
    const shouldEscalate = ['restock', 'target_hit', 'price_drop', 'sold_out'].includes(String(alert.kind || ''));
    if (shouldEscalate) {
      dispatchWithAgyEscalation(payload, {
        category: 'price',
        dedupeKey: 'price:' + ((alert.item && alert.item.id) || alert.url || alert.kind),
        title: alert.pushTitle,
        summary: alert.pushBody,
        details: `事件类型：${alert.kind}；商品链接：${alert.url}`,
        severe: alert.kind === 'restock' || alert.kind === 'target_hit',
        timeoutSec: 30,
      });
    } else {
      pushMobileNotification(payload);
    }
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

async function openJarvisConsole(tab = '') {
  try {
    const base = String(MAC_HUB_BASE_URL || 'http://192.168.1.11:18790').replace(/\/+$/, '');
    const params = new URLSearchParams();
    params.set('lan', base);
    const lanTok = typeof deriveLanPowerToken === 'function' ? deriveLanPowerToken() : '';
    if (lanTok) params.set('token', lanTok);
    const safeTab = String(tab || '').trim().toLowerCase().replace(/[^a-z]/g, '');
    if (safeTab) params.set('tab', safeTab);
    const targetUrl = `${base}/#${params.toString()}`;
    await shell.openExternal(targetUrl);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: (err && err.message) || String(err) };
  }
}

ipcMain.handle('pet:open-jarvis', async (_e, tab) => openJarvisConsole(tab));
ipcMain.handle('pet:open-external', async (_e, rawUrl) => {
  const u = String(rawUrl || '').trim();
  if (!/^https?:\/\//i.test(u)) return { ok: false };
  const base = String(MAC_HUB_BASE_URL || 'http://192.168.1.11:18790').replace(/\/+$/, '');
  if (u === base || u.startsWith(base + '/') || u.startsWith(base + '#')) {
    const m = u.match(/[#&?]tab=([a-z]+)/i);
    return openJarvisConsole(m ? m[1] : '');
  }
  await shell.openExternal(u);
  return { ok: true };
});

const fishPersonaCard = createPersonaCardLoader({
  cardId: 'dafeiyu',
  dataDir: app.getPath('userData'),
  log,
});

function buildPersonaWindowSnapshot() {
  const full = fishPersonaCard.getFullCard({ charName: getPetName(), userLabel: '主人' });
  let providerLabel = 'DSH / DeepSeek';
  try {
    const st = aiService && typeof aiService.getStatus === 'function' ? aiService.getStatus() : null;
    if (st && st.primaryTextProvider === 'zhipu-glm') providerLabel = 'GLM 兜底';
    else if (st && st.primaryTextProvider === 'custom-api') providerLabel = '自定义 API';
  } catch {}
  return { ...full, providerLabel };
}

function notifyPersonaWindowUpdated() {
  try {
    if (emotionWin && !emotionWin.isDestroyed()) {
      emotionWin.webContents.send('pet:persona-updated', buildPersonaWindowSnapshot());
    }
  } catch {}
}

function extractPersonaRevisionJson(rawText) {
  const s = String(rawText || '').trim();
  if (!s) return null;
  const fenced = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const cand = fenced ? fenced[1].trim() : s;
  const first = cand.indexOf('{');
  const last = cand.lastIndexOf('}');
  if (first >= 0 && last > first) {
    try {
      const obj = JSON.parse(cand.slice(first, last + 1));
      if (obj && typeof obj.updatedMarkdown === 'string') return obj;
    } catch {}
  }
  return null;
}

ipcMain.handle('pet:persona-get', () => buildPersonaWindowSnapshot());
ipcMain.handle('pet:persona-save', (_e, payload = {}) => {
  const raw = String((payload && payload.raw) || '');
  const reason = String((payload && payload.reason) || '手动编辑保存').trim();
  const actor = String((payload && payload.actor) || 'user').trim();
  const res = fishPersonaCard.saveRawCard(raw, { reason, actor });
  if (res && res.ok) notifyPersonaWindowUpdated();
  return { ...res, snapshot: buildPersonaWindowSnapshot() };
});
ipcMain.handle('pet:persona-rule-add', (_e, payload = {}) => {
  const rule = String((payload && payload.rule) || '').trim();
  const res = fishPersonaCard.addRule(rule, { actor: 'studio' });
  if (res && res.ok) notifyPersonaWindowUpdated();
  return { ...res, snapshot: buildPersonaWindowSnapshot() };
});
ipcMain.handle('pet:persona-rule-remove', (_e, payload = {}) => {
  const index = Number.isInteger(payload && payload.index) ? payload.index : -1;
  const keyword = String((payload && payload.keyword) || '').trim();
  const res = fishPersonaCard.removeRule({ index, keyword }, { actor: 'studio' });
  if (res && res.ok) notifyPersonaWindowUpdated();
  return { ...res, snapshot: buildPersonaWindowSnapshot() };
});
ipcMain.handle('pet:persona-rollback', (_e, payload = {}) => {
  const snapshotId = String((payload && payload.snapshotId) || '').trim();
  const res = fishPersonaCard.rollbackTo(snapshotId);
  if (res && res.ok) notifyPersonaWindowUpdated();
  return { ...res, snapshot: buildPersonaWindowSnapshot() };
});
ipcMain.handle('pet:persona-ai-revise', async (_e, payload = {}) => {
  const instruction = String((payload && payload.instruction) || '').trim();
  const autoApply = Boolean(payload && payload.autoApply);
  if (!instruction) return { ok: false, error: '请先输入你想如何修正人格卡' };
  const current = fishPersonaCard.getFullCard({ charName: getPetName(), userLabel: '主人' });
  if (!current || !current.raw) return { ok: false, error: '当前人格卡未就绪' };
  const sysPrompt = [
    '你是专业的人格卡修订器，负责根据主人的自然语言微调要求，精准修订一份 Markdown 格式的 AI 角色卡（dafeiyu.md）。',
    '严格遵守以下硬性规则：',
    '1. 保留原有 YAML Frontmatter（--- ... ---）的全部字段结构（schemaVersion/id/kind/name/tagline/avatar/anchor/tags/createdAt/updatedAt），仅在主人要求改性格定位时微调 tagline/anchor/tags；',
    '2. 保留 {{char}} 和 {{user}} 占位符，不要随意删减主人未要求改动的人设段落与对话示例；',
    '3. 如果主人提出的是日常习惯、偏好、用词约定或行为规则（如「以后未取和未收统一模糊化处理」），必须精炼写入或更新在「### 主人长期约定与习惯」段落的无序列表（- 条目）中；',
    '4. 如果主人要求调整性格尺度（如更软萌、少傲娇、回复更简洁），精准改写「### 形象与气质」「### 说话风格」对应条目，使风格前后一致不自相矛盾；',
    '5. 严禁输出任何解释性废话，只返回严格合法的 JSON 对象：{"summary":"1-2句简明中文变更摘要","updatedMarkdown":"修订后的完整Markdown全文"}。',
  ].join('\n');
  const userPrompt = [
    `【主人的修正要求】\n${instruction}`,
    `【当前人格卡完整原文】\n${current.raw}`,
  ].join('\n\n');
  try {
    const res = await aiService.complete({
      systemPrompt: sysPrompt,
      userPrompt,
      temperature: 0.25,
      maxTokens: 2800,
      timeoutMs: 38000,
    });
    if (!res || !res.ok || !res.text) {
      return { ok: false, error: `DSH 自动修正调用失败：${(res && res.error) || '模型无返回'}` };
    }
    const parsed = extractPersonaRevisionJson(res.text);
    if (!parsed || !parsed.updatedMarkdown || parsed.updatedMarkdown.trim().length < 60) {
      return { ok: false, error: '模型返回格式不完整，未修改原人格卡，请换种说法重试' };
    }
    const updatedMarkdown = String(parsed.updatedMarkdown).replace(/\r\n/g, '\n').trim() + '\n';
    const summary = String(parsed.summary || `已按「${instruction.slice(0, 28)}」完成修订`).trim();
    const diff = fishPersonaCard.computeSimpleLineDiff(current.raw, updatedMarkdown);
    if (autoApply) {
      const saved = fishPersonaCard.saveRawCard(updatedMarkdown, {
        reason: `DSH自动修正：${summary.slice(0, 48)}`,
        actor: 'dsh-ai',
      });
      if (!saved || !saved.ok) return { ok: false, error: (saved && saved.error) || '保存失败' };
      notifyPersonaWindowUpdated();
      return {
        ok: true,
        applied: true,
        provider: res.provider || 'deepseek',
        model: res.model || '',
        summary,
        updatedMarkdown: saved.raw,
        diff,
        snapshot: buildPersonaWindowSnapshot(),
      };
    }
    return {
      ok: true,
      applied: false,
      provider: res.provider || 'deepseek',
      model: res.model || '',
      summary,
      updatedMarkdown,
      diff,
    };
  } catch (err) {
    return { ok: false, error: (err && err.message) || 'DSH 自动修正异常' };
  }
});
const expenseLedger = createExpenseLedger({
  dataFile: path.join(USER_ACCOUNTS_DIR, 'expense-ledger.json'),
  log,
});
let _parcelVoiceQueue = [];
let _parcelVoiceTimer = null;
function queueParcelVoiceLine(rawLine) {
  const s = String(rawLine || '').trim();
  if (!s) return;
  _parcelVoiceQueue.push(s);
  if (_parcelVoiceTimer) clearTimeout(_parcelVoiceTimer);
  _parcelVoiceTimer = setTimeout(async () => {
    const batch = _parcelVoiceQueue.splice(0, _parcelVoiceQueue.length);
    _parcelVoiceTimer = null;
    if (!batch.length) return;
    try {
      const mergedRaw = batch.length === 1
        ? batch[0]
        : `刚刚同时有 ${batch.length} 条快递动态，请用大肥鱼口癖合并成一句自然精炼的播报：\n` + batch.map((x, i) => `${i + 1}. ${x}`).join('\n');
      const spoken = await polishAgyVoiceLine(mergedRaw);
      if (spoken) emitChatTurn(spoken);
    } catch (e) {
      log('mail-parcel voice coalesce err: ' + ((e && e.message) || e));
    }
  }, 3500);
  if (_parcelVoiceTimer && typeof _parcelVoiceTimer.unref === 'function') _parcelVoiceTimer.unref();
}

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
        queueParcelVoiceLine(alert.voiceRaw);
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
ipcMain.handle('pet:mail-parcel-scan', async (_e, opts) => await mailParcel.scanGmailInbox(opts || { days: 10, maxMessages: 25, createArchivePlan: true, emitAlerts: true }));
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
    notes: `快递：${parcel.carrier}\n单号：${parcel.trackingNo}\n预计时段：${parcel.etaWindow || '全天'}\n由大肥鱼快递追踪卡片自动写入`,
  });
  if (res && res.ok) {
    parcel.calendarSynced = true;
    mailParcel.saveConfig({});
  }
  return res || { ok: false, error: '写入日历失败' };
});

ipcMain.handle('pet:game-cal-open', () => openGameCalendarWindow());
ipcMain.on('pet:game-cal-close', () => closeGameCalendarWindow());
ipcMain.handle('pet:kabu-open', () => openKabuDeskWindow());
ipcMain.on('pet:kabu-close', () => closeKabuDeskWindow());
ipcMain.handle('pet:kabu-win-act', (_e, act) => {
  if (!kabuDeskWin || kabuDeskWin.isDestroyed()) return { ok: false };
  if (act === 'min') kabuDeskWin.minimize();
  else if (act === 'max') {
    if (kabuDeskWin.isMaximized()) kabuDeskWin.unmaximize();
    else kabuDeskWin.maximize();
  } else if (act === 'close') kabuDeskWin.close();
  return { ok: true, maximized: kabuDeskWin && !kabuDeskWin.isDestroyed() ? kabuDeskWin.isMaximized() : false };
});
ipcMain.handle('pet:kabu-dashboard', async (_e, env) => {
  if (typeof kabuGateway === 'undefined' || !kabuGateway) return { ok: false, error: 'kabu-gateway-unavailable' };
  return await kabuGateway.fetchDashboard(env === 'sim' ? 'sim' : 'live');
});
ipcMain.handle('pet:kabu-board', async (_e, payload) => {
  if (typeof kabuGateway === 'undefined' || !kabuGateway) return { ok: false, error: 'kabu-gateway-unavailable' };
  const p = payload && typeof payload === 'object' ? payload : {};
  return await kabuGateway.fetchBoard(p.symbol || '1346', p.env === 'sim' ? 'sim' : 'live');
});
ipcMain.handle('pet:kabu-proposal', (_e, payload) => {
  if (typeof kabuGateway === 'undefined' || !kabuGateway) return { ok: false, error: 'kabu-gateway-unavailable' };
  const res = kabuGateway.createOrderProposal(payload || {});
  return { ...res, proposals: kabuGateway.getPendingProposals() };
});
ipcMain.handle('pet:kabu-confirm', async (_e, token) => {
  if (typeof kabuGateway === 'undefined' || !kabuGateway) return { ok: false, error: 'kabu-gateway-unavailable' };
  const res = await kabuGateway.confirmAndSendOrder(token);
  return { ...res, proposals: kabuGateway.getPendingProposals() };
});
ipcMain.handle('pet:kabu-cancel', (_e, token) => {
  if (typeof kabuGateway === 'undefined' || !kabuGateway) return { ok: false, error: 'kabu-gateway-unavailable' };
  const res = kabuGateway.cancelProposal(token);
  return { ...res, proposals: kabuGateway.getPendingProposals() };
});
ipcMain.handle('pet:kabu-control', async (_e, action) => {
  if (typeof kabuGateway === 'undefined' || !kabuGateway) return { ok: false, error: 'kabu-gateway-unavailable' };
  const act = String(action || '').toLowerCase();
  if (act === 'freeze') return await kabuGateway.emergencyStop();
  if (act === 'unfreeze') return kabuGateway.unfreeze();
  if (act === 'minimize_native') return await minimizeNativeKabuStation();
  if (act === 'show_native') return await showNativeKabuStation();
  return { ok: false, error: 'unsupported-action' };
});
ipcMain.handle('pet:kabu-advisor-get', () => (typeof kabuAdvisor !== 'undefined' && kabuAdvisor ? kabuAdvisor.getState() : { ok: false }));
ipcMain.handle('pet:kabu-advisor-scan', async (_e, payload) => {
  if (typeof kabuAdvisor === 'undefined' || !kabuAdvisor) return { ok: false, error: 'kabu-advisor-unavailable' };
  const p = payload && typeof payload === 'object' ? payload : {};
  return await kabuAdvisor.runScan({ env: p.env === 'sim' ? 'sim' : 'live', manual: true, includeDrill: true });
});
ipcMain.handle('pet:kabu-advisor-config', (_e, patch) => (typeof kabuAdvisor !== 'undefined' && kabuAdvisor ? kabuAdvisor.updateConfig(patch || {}) : { ok: false }));
ipcMain.handle('pet:kabu-advisor-dismiss', (_e, payload) => (typeof kabuAdvisor !== 'undefined' && kabuAdvisor ? kabuAdvisor.dismissAdvice(payload || {}) : { ok: false }));
ipcMain.handle('pet:kabu-advisor-draft', (_e, payload) => (typeof kabuAdvisor !== 'undefined' && kabuAdvisor ? kabuAdvisor.createDraftFromAdvice(payload || {}) : { ok: false }));
ipcMain.handle('pet:health-fitness-get', async () => await callMacHealthFitness('/api/health/fitness/dashboard', 'GET', null, 8000));
ipcMain.handle('pet:health-fitness-weight', async (_e, payload) => await callMacHealthFitness('/api/health/fitness/weight', 'POST', payload || {}, 8000));
ipcMain.handle('pet:health-fitness-meal-text', async (_e, payload) => await callMacHealthFitness('/api/health/fitness/meal/text', 'POST', payload || {}, 28000));
ipcMain.handle('pet:health-fitness-meal-revise', async (_e, payload) => await callMacHealthFitness('/api/health/fitness/meal/revise', 'POST', payload || {}, 28000));
ipcMain.handle('pet:health-fitness-workout', async (_e, payload) => await callMacHealthFitness('/api/health/fitness/workout', 'POST', payload || {}, 8000));
ipcMain.handle('pet:health-gyms-checkin', async (_e, payload) => await callMacHealthFitness('/api/health/gyms/checkin', 'POST', payload || {}, 8000));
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
    if (target.getTime() <= now) {
      target = new Date(now + 5 * 60 * 1000);
    }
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

// ── 全球指数/股票行情监控与异动推送（自用版专属，仅走桌宠+iOS，绝不走 Windows 系统级通知）──
const MARKET_WATCH_FILE = path.join(USER_ACCOUNTS_DIR, 'market-watch.json');
const MARKET_QUERY_PATTERN = /^(?!.*(?:花了|消费|支出|账本|账单|残高|余额|余額|ufj|mufg|smbc|亚马逊|乐天|退款|转账)).*(?:(?:MX225|GX225|1346|632A|1698|高配当|日经|TOPIX|东证|纳斯达克|纳指|标普|道指|道琼斯|DJI|恒生|上证|深证|日元|人民币|汇率|JPYCNY|USDJPY|股市|大盘|行情|指数|股票).*(?:怎么样|多少|涨|跌|现价|点位|报价|情况|走势|波动|变化)|看看(?:行情|大盘|股市|日经|指数|汇率)|今天(?:股市|日经|大盘))/i;

const marketWatch = createMarketWatchService({
  storageFile: MARKET_WATCH_FILE,
  log,
  onUpdate: (snap) => {
    if (win && !win.isDestroyed()) {
      try { win.webContents.send('pet:market-update', snap); } catch {}
    }
    try {
      if (profitGuard) profitGuard.evaluateFromMarketSnapshot(snap);
    } catch (e) {
      log('profit-guard eval err: ' + ((e && e.message) || e));
    }
  },
  onAlert: (alert) => {
    log('market alert kind=' + alert.kind + ' sym=' + alert.symbol + ' market=' + (alert.marketId || '') + ' pct=' + (alert.changePct != null ? alert.changePct.toFixed(2) : '-'));
    // 只走桌宠气泡/语音 + iOS (Bark/Telegram)，明确不调用 showWindowsSystemNotification
    emitChatTurn(alert.chatLine);
    const isSessionBell = alert.kind === 'session_open' || alert.kind === 'session_close';
    const tgButtons = isSessionBell
      ? [[{ text: '🔄 刷新全部行情', callback_data: 'mkt:refresh:ALL' }]]
      : [[
          { text: '🔄 刷新最新价', callback_data: 'mkt:refresh:' + alert.symbol },
          { text: '🔕 今日静音', callback_data: 'mkt:mute:' + alert.symbol },
        ]];
    const payload = {
      event: 'marketAlert',
      title: alert.pushTitle,
      body: alert.pushBody,
      priority: alert.severe ? 'urgent' : 'normal',
      barkCall: false,
      replyMarkup: {
        inline_keyboard: tgButtons,
      },
    };
    if (!isSessionBell && alert.kind !== 'test') {
      dispatchWithAgyEscalation(payload, {
        category: 'market',
        dedupeKey: 'market:' + (alert.symbol || alert.marketId || alert.kind),
        title: alert.pushTitle,
        summary: alert.pushBody,
        details: `标的：${alert.name || alert.symbol}（${alert.symbol || ''}），异动类型：${alert.kind}，涨跌幅：${alert.changePct != null ? alert.changePct.toFixed(2) + '%' : '-'}`,
        severe: Boolean(alert.severe),
        timeoutSec: 30,
      });
    } else {
      pushMobileNotification(payload);
    }
  },
});

const PORTFOLIO_FILE = path.join(USER_ACCOUNTS_DIR, 'portfolio.json');
const portfolioTracker = createPortfolioTracker({
  storageFile: PORTFOLIO_FILE,
  marketWatch,
  log,
});

// 锁盈抛售哨兵三联强警报：Telegram 强提醒卡片 + Bark 穿透静音连续响铃 + 桌面外部云端声源大肥鱼口癖语音
async function dispatchProfitGuardSellAlert(ev) {
  if (!ev || !ev.rule) return;
  const rule = ev.rule;
  log(`profit-guard SELL ALERT id=${rule.id} sym=${rule.symbol} metric=${ev.metric} floor=${ev.effectiveFloor} test=${Boolean(ev.isTest)}`);

  // 1) 桌面大肥鱼外部云端声源 API 语音播报（内置大模型先润色大肥鱼口癖，绝不走系统机械音）
  try {
    const rawFact = ev.voiceFact || `${rule.name} 触发锁盈抛售警报，请立刻确认是否抛售！`;
    const spoken = await polishAgyVoiceLine(rawFact);
    emitChatTurn(spoken || rawFact);
  } catch (e) {
    log('profit-guard voice err: ' + ((e && e.message) || e));
    try { emitChatTurn(ev.voiceFact || ev.title); } catch {}
  }

  // 2) Telegram 强提醒卡片 + 快捷按钮
  const tgRows = ev.isTest
    ? [[{ text: '🛡 查看全部哨兵', callback_data: 'grd:refresh' }]]
    : [
        [{ text: `✅ 我已按现价卖出（自动记账）`, callback_data: `grd:sold:${rule.id}` }],
        [{ text: '🔴 通过 UFJ 拟单抛售（二次确认）', callback_data: `kabu:propose_sell:${rule.id}` }],
        [
          { text: '🔄 重新布防', callback_data: `grd:rearm:${rule.id}` },
          { text: '🔕 今日静默', callback_data: `grd:mute:${rule.id}` },
          { text: '🗑 移除', callback_data: `grd:del:${rule.id}` },
        ],
      ];

  try {
    if (mobileNotifier && mobileNotifier.telegramReady()) {
      await mobileNotifier.sendTelegramMessage(`${ev.title}\n\n${ev.body}`, {
        replyMarkup: { inline_keyboard: tgRows },
      });
    }
  } catch (e) {
    log('profit-guard telegram alert err: ' + ((e && e.message) || e));
  }

  // 3) Bark 穿透静音强推（urgent + barkCall 响铃提醒）
  try {
    if (mobileNotifier && mobileNotifier.barkConfigured()) {
      await mobileNotifier.sendBark({
        title: ev.title,
        body: ev.body,
        priority: 'urgent',
        barkCall: !ev.isTest,
        url: mobileNotifier.barkTapUrl(),
      });
    }
  } catch (e) {
    log('profit-guard bark alert err: ' + ((e && e.message) || e));
  }

  try {
    recordPartnerJournal('fish', 'profit_guard', `${ev.title}｜${rule.name} 现价 ${ev.price}，触发保护线`);
  } catch {}
}

const PROFIT_GUARD_FILE = path.join(USER_ACCOUNTS_DIR, 'profit-guards.json');
const profitGuard = createProfitGuardService({
  storageFile: PROFIT_GUARD_FILE,
  marketWatch,
  portfolioTracker,
  log,
  onArmed: (ev) => {
    log(`profit-guard ARMED id=${ev.rule.id} sym=${ev.rule.symbol} metric=${ev.metric} floor=${ev.effectiveFloor}`);
    try { emitChatTurn(ev.chatLine); } catch {}
    pushMobileNotification({
      event: 'marketAlert',
      title: ev.title,
      body: ev.body,
      priority: 'normal',
      barkCall: false,
      replyMarkup: {
        inline_keyboard: [[
          { text: '🛡 查看全部哨兵', callback_data: 'grd:refresh' },
          { text: '🔕 今日静默', callback_data: 'grd:mute:' + ev.rule.id },
        ]],
      },
    });
    try {
      recordPartnerJournal('fish', 'profit_guard', `${ev.title}（已进入 30s 高戒备盯盘）`);
    } catch {}
  },
  onSellAlert: (ev) => {
    dispatchProfitGuardSellAlert(ev).catch((e) => {
      log('profit-guard dispatch err: ' + ((e && e.message) || e));
    });
  },
});

const kabuGateway = createKabuGateway({
  storageFile: path.join(USER_ACCOUNTS_DIR, 'kabu-gateway.json'),
  secretDir: app.getPath('userData'),
  log,
});

const kabuAdvisor = createKabuAdvisor({
  storageFile: path.join(USER_ACCOUNTS_DIR, 'kabu-advisor.json'),
  kabuGateway,
  log,
  onAdvice: async (card) => {
    try {
      if (mobileNotifier && mobileNotifier.telegramReady()) {
        await mobileNotifier.sendTelegramMessage(kabuAdvisor.formatAdviceTelegramText(card), {
          replyMarkup: kabuAdvisor.buildAdviceTelegramMarkup(card),
        });
      }
      if (card.severity === 'urgent') {
        pushMobileNotification({
          event: 'marketAlert',
          title: card.title,
          body: card.summary,
          priority: 'high',
          barkCall: false,
        });
      }
    } catch (e) {
      log('kabu-advisor notify err: ' + ((e && e.message) || e));
    }
  },
});
if (kabuGateway && kabuGateway.config && kabuGateway.config.enabled !== false) {
  kabuAdvisor.start();
} else {
  log('kabu-advisor standby (Windows kabuGateway.enabled=false; Mac mini UTM VM is primary)');
}

const marketRitual = createMarketRitualService({
  storageFile: path.join(USER_ACCOUNTS_DIR, 'market-ritual.json'),
  marketWatch,
  portfolioTracker,
  profitGuard,
  kabuGateway,
  aiService,
  log,
  onDeliver: async (item) => {
    pushMobileNotification({
      event: 'marketAlert',
      title: item.title,
      body: item.text,
      priority: 'normal',
      barkCall: false,
      replyMarkup: item.replyMarkup,
    });
  },
});

function buildDesktopPortfolioGuardSnapshot(forceFresh = false) {
  const getData = async () => {
    const qInfo = forceFresh
      ? await portfolioTracker.ensureLiveQuotes({ forceFresh: true })
      : portfolioTracker.getQuotesMap();
    const rep = portfolioTracker.computeReport({ quotesMap: qInfo.map, jpyCnyRate: qInfo.jpyCnyRate });
    const rawRules = profitGuard.listRules();
    const guards = rawRules.map((r) => {
      const pos = rep.positions.find((p) => p.symbol === r.symbol && p.qty > 0) || null;
      const quote = qInfo.map.get(r.symbol) || null;
      const livePrice = quote && Number(quote.price) > 0 ? Number(quote.price) : r.lastPrice;
      const curMetric = livePrice ? profitGuard._computeCurrentMetric(r, livePrice, pos) : r.lastMetric;
      const floor = profitGuard.computeEffectiveFloor(r);
      let progressPct = 0;
      if (r.state === 'armed' || r.state === 'confirm' || r.state === 'triggered') {
        progressPct = 100;
      } else if (Number.isFinite(curMetric) && Number.isFinite(r.armValue) && r.armValue > 0) {
        progressPct = Math.max(0, Math.min(100, (curMetric / r.armValue) * 100));
      }
      return {
        id: r.id,
        symbol: r.symbol,
        name: r.name,
        mode: r.mode,
        metricType: r.metricType || 'pct',
        armValue: r.armValue,
        floorValue: r.floorValue,
        trailDrop: r.trailDrop,
        effectiveFloor: floor,
        state: r.state,
        curText: formatGuardMetric(curMetric, r.metricType, r.currency),
        armText: formatGuardMetric(r.armValue, r.metricType, r.currency),
        floorText: formatGuardMetric(floor, r.metricType, r.currency),
        progressPct: Math.round(progressPct),
      };
    });
    return { positions: rep.positions, guards };
  };
  return getData();
}

ipcMain.handle('pet:portfolio-guards-get', async (_event, forceFresh) => {
  return await buildDesktopPortfolioGuardSnapshot(Boolean(forceFresh));
});
ipcMain.handle('pet:profit-guard-add', async (_event, spec) => {
  return profitGuard.addRule(spec || {});
});
ipcMain.handle('pet:profit-guard-action', async (_event, { action, id, patch } = {}) => {
  if (action === 'rearm') return profitGuard.rearmRule(id);
  if (action === 'pause') return profitGuard.pauseRule(id);
  if (action === 'del') return profitGuard.removeRule(id);
  if (action === 'update') return profitGuard.updateRule(id, patch || {});
  if (action === 'test') {
    const ev = profitGuard.buildTestAlert(id);
    await dispatchProfitGuardSellAlert(ev);
    return { ok: true };
  }
  return { ok: false };
});

ipcMain.handle('pet:market-get', () => marketWatch.getSnapshot());
ipcMain.handle('pet:market-save', async (_event, patch) => {
  marketWatch.saveConfig(patch || {});
  return await marketWatch.refreshAll({ emitAlerts: false });
});
ipcMain.handle('pet:market-refresh', async () => await marketWatch.refreshAll({ emitAlerts: false }));
ipcMain.handle('pet:market-verify', async (_event, symbol) => await marketWatch.verifySymbol(symbol));
ipcMain.handle('pet:market-mute', (_event, symbol) => {
  marketWatch.muteSymbolToday(symbol);
  return marketWatch.getSnapshot();
});
ipcMain.handle('pet:market-test-alert', async () => {
  const snap = await marketWatch.refreshAll({ emitAlerts: false });
  const first = (snap && Array.isArray(snap.items) && snap.items.find((i) => i.ok)) || {
    symbol: '^N225', name: '日经225', price: 60489.02, priceText: '60,489.02', changePct: -1.62, changePctText: '-1.62%',
  };
  const cfg = (snap && snap.config) || {};
  const alert = {
    kind: 'test',
    symbol: first.symbol,
    name: first.name,
    direction: Number(first.changePct) >= 0 ? 'up' : 'down',
    severe: false,
    price: first.price,
    changePct: Number(first.changePct) || 0,
    chatLine: `【行情测试】${first.name} 当前 ${first.priceText}（${first.changePctText}），敏感异动窗口 ${cfg.trendMinutes || 12} 分钟已就绪，推送不走 Win 系统通知哦～`,
    pushTitle: `📊 行情推送测试 · ${first.name} ${first.changePctText}`,
    pushBody: `最新 ${first.priceText}（日内 ${first.changePctText}）\n当前灵敏度：日内 ±${cfg.dailyPct || 1.5}% ｜ 急变 ${cfg.flashMinutes || 10}分 ±${cfg.flashPct || 0.8}% ｜ 持续 ${cfg.trendMinutes || 12}分 ±${cfg.trendPct || 0.5}%`,
  };
  emitChatTurn(alert.chatLine);
  const res = await mobileNotifier.notify({
    event: 'marketAlert',
    title: alert.pushTitle,
    body: alert.pushBody,
    priority: 'normal',
    barkCall: false,
    replyMarkup: {
      inline_keyboard: [[
        { text: '🔄 刷新最新价', callback_data: 'mkt:refresh:' + alert.symbol },
        { text: '🔕 今日静音', callback_data: 'mkt:mute:' + alert.symbol },
      ]],
    },
  });
  return { ok: true, alert, notifyResult: res };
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
  setTimeout(() => {
    try {
      const mgr = getAutoStartManager();
      if (mgr) mgr.migrateOnBoot();
    } catch (e) {
      log('autostart-task boot migrate err: ' + ((e && e.message) || e));
    }
  }, 4500);
  installSystemProxyFetch();
  startLanPowerBridge();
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
  dshTray.start();
  log('window created');
  await primeAgent();
  updater.scheduleAutomaticCheck();
  startDshAutoSetup();
  startProactivePresenceHeartbeat();
  startIdleScreenWatch();
  setTimeout(startupGreeting, 2500);
  // ---------------------------------------------------------------------------
  // Mac mini 主中枢优先 + 台式机静默热备守护（Mac-Primary + PC Warm Failover）
  // ---------------------------------------------------------------------------
  // 正常情况下 Mac mini (192.168.1.11:18790) 24x7 主控全部后台模块（行情/哨兵/提醒/快递/
  // 二游/盯梢/余额），台式机大肥鱼保持静默、仅接收 Mac 消息桥推送与本地桌面交互；
  // 仅当 Mac mini 连续 3 次探测异常/离线时，台式机自动唤醒本地热备模块并强制报警提醒主人！
  const macFailoverState = {
    mode: 'init', // 'mac-primary' | 'pc-failover'
    consecutiveFailures: 0,
    consecutiveRecoveries: 0,
    lastError: '',
    failoverStartedAt: 0,
    modulesRunning: false,
  };

  function startPcBackupModules() {
    if (macFailoverState.modulesRunning) return;
    macFailoverState.modulesRunning = true;
    try { marketWatch.start(); } catch (e) { log('failover start marketWatch err: ' + e.message); }
    try { profitGuard.start(); } catch (e) { log('failover start profitGuard err: ' + e.message); }
    try { marketRitual.start(); } catch (e) { log('failover start marketRitual err: ' + e.message); }
    try { reminderCenter.start(); } catch (e) { log('failover start reminderCenter err: ' + e.message); }
    try { priceWatch.start(); } catch (e) { log('failover start priceWatch err: ' + e.message); }
    try { mailParcel.start(); } catch (e) { log('failover start mailParcel err: ' + e.message); }
    try { gameCalendar.start(); } catch (e) { log('failover start gameCalendar err: ' + e.message); }
    try {
      getDeepSeekBalance().startWatcher({
        onLowAlert: async (ev) => {
          try {
            if (mobileNotifier && mobileNotifier.telegramReady()) {
              await mobileNotifier.sendTelegramMessage(ev.text, { replyMarkup: ev.replyMarkup });
            }
          } catch (e) { log('deepseek low-balance telegram push err: ' + ((e && e.message) || e)); }
          try {
            if (mobileNotifier && mobileNotifier.barkConfigured()) {
              await mobileNotifier.sendBark({
                title: ev.title,
                body: ev.summary,
                priority: 'high',
                url: ev.topUpUrl || mobileNotifier.barkTapUrl(),
              });
            }
          } catch (e) { log('deepseek low-balance bark push err: ' + ((e && e.message) || e)); }
        },
      });
    } catch (e) { log('failover start deepSeekBalance err: ' + e.message); }
    log('mac-failover: PC backup modules STARTED (market/guard/ritual/reminder/price/parcel/game/deepseek)');
  }

  function stopPcBackupModules() {
    if (!macFailoverState.modulesRunning) return;
    macFailoverState.modulesRunning = false;
    try { marketWatch.stop(); } catch {}
    try { profitGuard.stop(); } catch {}
    try { marketRitual.stop(); } catch {}
    try { reminderCenter.stop(); } catch {}
    try { priceWatch.stop(); } catch {}
    try { mailParcel.stop(); } catch {}
    try { gameCalendar.stop(); } catch {}
    try { getDeepSeekBalance().stopWatcher(); } catch {}
    log('mac-failover: PC backup modules SILENCED (Mac mini is primary)');
  }

  async function probeMacHubPrimaryHealth() {
    try {
      const resp = await fetch(`${MAC_HUB_BASE_URL}/api/health/metrics`, {
        signal: AbortSignal.timeout(4000),
      });
      if (resp.ok) return { ok: true };
      return { ok: false, error: `HTTP ${resp.status}` };
    } catch (e) {
      return { ok: false, error: (e && e.message) || 'unreachable' };
    }
  }

  async function alertMacHubFailover(isRecovery, reason = '') {
    const title = isRecovery
      ? '✅ Mac mini 主中枢已恢复 · 台式机切回静默'
      : '🚨 Mac mini 主中枢出错/离线 · 台式机已接管热备！';
    const body = isRecovery
      ? 'Mac mini 永续中枢已连续探测恢复正常！ASUS 台式机已自动静默全部后台热备模块，行情/哨兵/提醒/快递/日历已交还 Mac mini 24×7 主控。'
      : `连续 3 次探测 Mac mini（192.168.1.11:18790）失败（原因：${reason || '超时/无响应'}）！\nASUS 台式机已自动唤醒本地全部热备模块（行情盯盘、锁盈哨兵、定时提醒、快递追踪、二游日历、商品盯梢）接管值守，请尽快检查 Mac mini 状态！`;
    try { emitChatTurn(isRecovery ? 'Mac mini 主中枢恢复啦，我先切回静默模式省电待命～' : `主人注意！Mac mini 中枢连不上出错了（${reason || '无响应'}），我已经立刻在台式机拉起热备模块接管，快去看看 Mac mini 吧！`); } catch {}
    try {
      if (mobileNotifier && mobileNotifier.telegramReady()) {
        await mobileNotifier.sendTelegramMessage(`${title}\n${body}`);
      }
    } catch (e) { log('mac-failover tg notify err: ' + ((e && e.message) || e)); }
    try {
      if (mobileNotifier && mobileNotifier.barkConfigured()) {
        await mobileNotifier.sendBark({
          title,
          body,
          priority: isRecovery ? 'normal' : 'high',
          url: mobileNotifier.barkTapUrl(),
        });
      }
    } catch (e) { log('mac-failover bark notify err: ' + ((e && e.message) || e)); }
  }

  async function tickMacHubFailover(isBoot = false) {
    const res = await probeMacHubPrimaryHealth();
    if (res.ok) {
      macFailoverState.consecutiveFailures = 0;
      macFailoverState.lastError = '';
      if (isBoot || macFailoverState.mode === 'init') {
        macFailoverState.mode = 'mac-primary';
        stopPcBackupModules();
        log('mac-failover: boot probe OK -> Mac mini is PRIMARY; ASUS PC background modules SILENCED');
        return;
      }
      if (macFailoverState.mode === 'pc-failover') {
        macFailoverState.consecutiveRecoveries += 1;
        if (macFailoverState.consecutiveRecoveries >= 3) {
          macFailoverState.mode = 'mac-primary';
          macFailoverState.consecutiveRecoveries = 0;
          stopPcBackupModules();
          await alertMacHubFailover(true);
        }
      }
      return;
    }

    // Probe failed
    macFailoverState.consecutiveRecoveries = 0;
    macFailoverState.consecutiveFailures += 1;
    macFailoverState.lastError = res.error || 'unreachable';
    log(`mac-failover: Mac mini probe failed #${macFailoverState.consecutiveFailures} (${macFailoverState.lastError})`);

    if (isBoot && macFailoverState.mode === 'init') {
      // On boot, wait for 2 more retries before declaring full failover unless already down
      macFailoverState.mode = 'mac-primary';
    }
    if (macFailoverState.mode !== 'pc-failover' && macFailoverState.consecutiveFailures >= 3) {
      macFailoverState.mode = 'pc-failover';
      macFailoverState.failoverStartedAt = Date.now();
      startPcBackupModules();
      await alertMacHubFailover(false, macFailoverState.lastError);
    }
  }

  await tickMacHubFailover(true);
  setInterval(() => { tickMacHubFailover(false).catch(() => {}); }, 45 * 1000).unref();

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
  getWatchIntercom().start();
  getAgyBridge().startUsageWatcher({
    onResetAlert: async (ev) => {
      const pctStr = ev.newPct != null ? `${ev.newPct.toFixed(ev.newPct % 1 === 0 ? 0 : 1)}%` : '100%';
      const title = '🔋 反重力额度已满血重置！';
      const summary = `${ev.groupLabel} · ${ev.windowLabel}已重置（当前剩余 ${pctStr}），随时可以找参谋开干啦～`;
      try { emitChatTurn(summary); } catch {}
      try {
        if (mobileNotifier && mobileNotifier.telegramReady()) {
          await mobileNotifier.sendTelegramMessage(
            `${title}\n${summary}\n\n${ev.fullUsageText || ''}`.trim(),
            {
              replyMarkup: {
                inline_keyboard: [[
                  { text: '📊 查最新额度', callback_data: 'agy:usage' },
                  { text: '🧠 锁定参谋对话', callback_data: 'agy:lock' },
                ]],
              },
            }
          );
        }
      } catch (e) {
        log('agy reset telegram push err: ' + ((e && e.message) || e));
      }
      try {
        if (mobileNotifier && mobileNotifier.barkConfigured()) {
          await mobileNotifier.sendBark({
            title,
            body: summary,
            priority: 'normal',
            url: mobileNotifier.barkTapUrl(),
          });
        }
      } catch (e) {
        log('agy reset bark push err: ' + ((e && e.message) || e));
      }
    },
  });
  mobileNotifier.syncPolling();
  _petBootReady = true;
  // 开机按上次保存的模式激活对应单侧空闲计时器（/work 10 分钟提示解除，/chat 5 分钟静默解除）
  if (getTelegramChatTarget() === 'work') armWorkStrictLock();
  else armChatStrictLock();
  // 2026-12-07：注册 Telegram 命令菜单（手机端 / 可见）
  mobileNotifier.setCommands().catch(() => {});
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('before-quit', () => { if (uacWatcher) { try { uacWatcher.stop(); } catch {} } stopWorkProgressMonitor(); marketRitual.stop(); profitGuard.stop(); reminderCenter.stop(); priceWatch.stop(); megaBackup.dispose(); mobileNotifier.dispose(); destroyTray(); updater.dispose(); stopDshAutoSetup(); shutdownAgent(); });
app.on('will-quit', () => { stopWorkProgressMonitor(); marketRitual.stop(); profitGuard.stop(); reminderCenter.stop(); priceWatch.stop(); megaBackup.dispose(); mobileNotifier.dispose(); destroyTray(); globalShortcut.unregisterAll(); updater.dispose(); stopDshAutoSetup(); shutdownAgent(); });
app.on('window-all-closed', () => { mobileNotifier.dispose(); destroyTray(); updater.dispose(); stopDshAutoSetup(); shutdownAgent(); app.quit(); });
