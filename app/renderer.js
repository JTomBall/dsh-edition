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
// DSH 小肥鱼 —— 渲染、动作与本地 Agent 前端
// 这里不连接个人情绪或聊天记忆；声音使用主进程代理的云端 TTS。

const AGENT_POLL_MS = 2600;

const el = (id) => document.getElementById(id);
const stageEl = el('stage');
const speechBubbleEl = el('speechBubble');
const panelEl = el('panel');
const panelHeadEl = el('phead');
const stickerDriftEl = el('stickerDrift');
const logEl = el('log');
const sayEl = el('say');
const goEl = el('go');
const dockEl = el('dock');
const dragSwitchEl = el('dragSwitch');
const modelSizeRangeEl = el('modelSizeRange');
const modelSizeValueEl = el('modelSizeValue');
const modelSizeDefaultEl = el('modelSizeDefault');
const metaEl = el('pmeta');
const closeEl = el('pclose');
const jarvisButtonEl = el('pjarvis');
const headerMuteSwitchEl = el('pmuteToggle');
const settingsButtonEl = el('psettings');
const emotionButtonEl = el('pemotion');
const emotionDashboardRootEl = el('emotionDashboardRoot');
const settingsMenuEl = el('settingsMenu');
const bridgeStateEl = el('fBridge');
const presenceEl = el('presence');
const presenceTextEl = el('presenceText');
const phaseBadgeEl = el('phaseBadge');
const emptyTitleEl = el('emptyTitle');
const emptyHintEl = el('emptyHint');
const emptyEl = el('empty');
const autoStartSwitchEl = el('autoStartSwitch');
const settingsDoneEl = el('settingsDone');
const appVersionTextEl = el('appVersionText');
const dshAutoSummaryEl = el('dshAutoSummary');
const dshReconnectEl = el('dshReconnect');
const updateSummaryEl = el('updateSummary');
const updateActionEl = el('updateAction');
const updateStateEl = el('updateState');
const updateProgressEl = el('updateProgress');
const layerChoiceEls = [...document.querySelectorAll('.layer-choice')];
const formChoiceEls = [...document.querySelectorAll('.form-choice')];
const viewTabEls = [...document.querySelectorAll('.view-tab')];
const chatViewEl = el('chatView');
const boardViewEl = el('boardView');
const chatLogEl = el('chatLog');
const chatSayEl = el('chatSay');
const chatGoEl = el('chatGo');
const chatStopEl = el('chatStop');
const chatSessionPickEl = el('chatSessionPick');
const chatNewSessionEl = el('chatNewSession');
const chatSuggestionEls = [...document.querySelectorAll('.chat-suggestion')];
const viewIdentityTagEl = el('viewIdentityTag');
const chatPresenceEl = el('chatPresence');
const activityChipEl = el('activityChip');
const activityChipTextEl = el('activityChipText');
const activityAwarenessSwitchEl = el('activityAwarenessSwitch');
const activitySettingsSummaryEl = el('activitySettingsSummary');
const activityRecentSummaryEl = el('activityRecentSummary');
const activityClearEl = el('activityClear');
const voiceSwitchEl = el('voiceSwitch');
const voiceSettingsSummaryEl = el('voiceSettingsSummary');
const voiceProviderTextEl = el('voiceProviderText');
const screenSwitchEl = el('screenSwitch');
const screenSettingsSummaryEl = el('screenSettingsSummary');
const screenUsageTextEl = el('screenUsageText');
const proactiveSwitchEl = el('proactiveSwitch');
const proactiveSettingsSummaryEl = el('proactiveSettingsSummary');
const proactiveSilenceSelectEl = el('proactiveSilenceSelect');
const proactiveCooldownSelectEl = el('proactiveCooldownSelect');
const proactiveDailySelectEl = el('proactiveDailySelect');
const proactiveQuietStartEl = el('proactiveQuietStart');
const proactiveQuietEndEl = el('proactiveQuietEnd');
const proactiveUsageTextEl = el('proactiveUsageText');

let app = null;
let model = null;
let modelRect = { x: 0, y: 0, width: 0, height: 0 };
// PET_MODEL_STAGE：窗口固定后，模型在窗口内的位置由这里维护（默认居中贴底）
let petModelStage = null;
let speakingUntil = 0;
const VOICE = {
  context: null,
  analyser: null,
  source: null,
  samples: null,
  playing: false,
  duration: 0,
  level: 0,
  mouth: 0,
};
let voiceEnabled = true;
let voiceSettingsLoaded = false;
let voiceSettingsBusy = false;
let voiceRequestSerial = 0;
let voiceStatus = {
  enabled: true,
  available: false,
  cloud: true,
  provider: 'edge',
  providerLabel: '云端语音',
  voice: '',
};
let replyInFlight = false;
let lastState = {
  mood: {
    valence: 0,
    arousal: 45,
    energy: 65,
    cling_adj: 0,
    clinginess: 0,
    dominance: 0,
    trust: 0,
  },
};
let agentConnected = false;
let agentSessionId = '';
let ignoreNow = true;
let dragging = false;
let pressState = null;
let dragEnabled = true;
let lastPointer = null;
let __frames = 0;
const dbgOn = new URLSearchParams(location.search).get('dbg') === '1';
let lastDebugLogAt = -Infinity;
const DRAG_THRESHOLD = 6;
const HIT_MASK_STEP = 2;
const HIT_ALPHA = 12;
const HIT_MASK_MAX_AGE = 3000;
let hitMask = null;
let hitMaskTimer = null;
let hitMaskToken = 0;

// 命中区重建调度：历史版本里该模块的函数遗失了，这里补上安全实现，
// 有重建函数就调用，没有就静默跳过（避免运行时报错中断初始化）。
function scheduleHitMaskRebuild(delayMs) {
  if (hitMaskTimer) clearTimeout(hitMaskTimer);
  const delay = Math.max(0, Number(delayMs) || 0);
  hitMaskTimer = setTimeout(() => {
    hitMaskTimer = null;
    try {
      if (typeof rebuildHitMask === 'function') rebuildHitMask();
    } catch { /* 忽略 */ }
  }, delay);
}

function invalidateHitMask() {
  hitMask = null;
  hitMaskToken += 1;
}

// 命中区重建：extract 导出的是数千像素的大图、原点与包围盒对不上，
// 这里不采用（避免误判和性能开销），保留空实现让调度器安全跳过。
function rebuildHitMask() {
  hitMask = null;
}
let lastModelLayoutKey = '';

// ---------- 模型大小 ----------
const DEFAULT_MODEL_SIZE = 100;
const MIN_MODEL_SIZE = 60;
const MAX_MODEL_SIZE = 120;
let modelSize = DEFAULT_MODEL_SIZE;
let modelSizeFrame = 0;
let modelSizeNeedsOverlayRefresh = false;
let settingsOpen = false;
let windowFocused = document.hasFocus();

// 自主待机统一由一个独立调度器决定。旧的微动作/导演/大幅动作仍保留为
// 调度器缺失时的降级路径，但正常运行时不再各自抢着随机启动。
const IDLE_BEHAVIOR_API = window.FishPetIdleBehavior || null;
const MOTION_CURVE_API = window.FishPetMotionCurve || null;
const EMOTION_VISUALS_API = window.FishPetEmotionVisuals || null;
let IDLE_BEHAVIOR_ENABLED = Boolean(
  IDLE_BEHAVIOR_API &&
  typeof IDLE_BEHAVIOR_API.createIdleBehaviorScheduler === 'function'
);
let idleBehaviorScheduler = null;
let idleBehaviorFrame = null;
let idleBehaviorScreenPose = null;
let idleBehaviorStartedRenderId = '';
let lastScreenLookRequestAt = -Infinity;
let emotionDashboardInFlight = false;
let emotionDashboardTimer = null;
let emotionDashboardFingerprint = '';
let emotionDashboardLastError = '';
let currentEmotionVisual = EMOTION_VISUALS_API &&
  typeof EMOTION_VISUALS_API.resolve === 'function'
  ? EMOTION_VISUALS_API.resolve(lastState, { wasAsleep: false })
  : {
      look: 'neutral',
      source: 'default',
      sleeping: false,
      eyeOpenScale: 1,
      sleepWeight: 0,
      persistentHeartEyes: false,
      heartEyes: false,
      tears: false,
      microAllowed: true,
      allowTransientFace: true,
      allowIdle: true,
      quiet: false,
      emotionLocked: false,
    };

try {
  if (IDLE_BEHAVIOR_ENABLED) {
    idleBehaviorScheduler = IDLE_BEHAVIOR_API.createIdleBehaviorScheduler({
      startAt: performance.now(),
      random: Math.random,
    });
  }
} catch (error) {
  IDLE_BEHAVIOR_ENABLED = false;
  console.warn('[pet] idle scheduler unavailable', error);
}
window.addEventListener('focus', () => {
  windowFocused = true;
});
window.addEventListener('blur', () => {
  windowFocused = false;
});

function normalizeModelSize(value) {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return DEFAULT_MODEL_SIZE;
  return Math.max(MIN_MODEL_SIZE, Math.min(MAX_MODEL_SIZE, n));
}

function queueModelSizeLayout(repositionPanel = false) {
  if (repositionPanel) dockAnchorDirty = true;
  modelSizeNeedsOverlayRefresh = modelSizeNeedsOverlayRefresh || repositionPanel;
  if (!model || modelSizeFrame) return;
  modelSizeFrame = requestAnimationFrame(() => {
    modelSizeFrame = 0;
    layout();
    if (modelSizeNeedsOverlayRefresh) {
      modelSizeNeedsOverlayRefresh = false;
      refreshOverlayPlacement();
    }
  });
}

function applyModelSize(value, persist = true, repositionPanel = true) {
  const next = normalizeModelSize(value);
  modelSize = next;
  if (modelSizeRangeEl) {
    const progress = ((next - MIN_MODEL_SIZE) / (MAX_MODEL_SIZE - MIN_MODEL_SIZE)) * 100;
    modelSizeRangeEl.value = String(next);
    modelSizeRangeEl.style.setProperty('--range-progress', progress.toFixed(2) + '%');
    modelSizeRangeEl.setAttribute('aria-valuetext', next + '%');
  }
  if (modelSizeValueEl) modelSizeValueEl.textContent = next + '%';
  if (persist && window.pet && window.pet.setModelSize) window.pet.setModelSize(next);
  queueModelSizeLayout(repositionPanel);
  return next;
}

async function restoreModelSize() {
  let saved = DEFAULT_MODEL_SIZE;
  try {
    if (window.pet && window.pet.getModelSize) saved = await window.pet.getModelSize();
  } catch (e) {}
  applyModelSize(saved, false);
}

// ---------- 系统偏好 ----------
let autoStartEnabled = false;
let autoStartBusy = false;
let windowLayer = 'top';
let windowLayerBusy = false;

function normalizeWindowLayer(value) {
  return value === 'bottom' ? 'bottom' : 'top';
}

function renderAutoStartSwitch() {
  if (!autoStartSwitchEl) return;
  autoStartSwitchEl.setAttribute('aria-checked', autoStartEnabled ? 'true' : 'false');
  autoStartSwitchEl.disabled = autoStartBusy;
  autoStartSwitchEl.title = autoStartBusy
    ? '正在更新开机自启动设置'
    : autoStartEnabled
      ? '开机自启动已开启，点击关闭'
      : '开机自启动已关闭，点击开启';
}

async function setAutoStart(enabled, persist = true) {
  if (autoStartBusy) return autoStartEnabled;
  const previous = autoStartEnabled;
  autoStartEnabled = !!enabled;
  autoStartBusy = persist;
  renderAutoStartSwitch();
  try {
    if (persist && window.pet && window.pet.setAutoStart) {
      const actual = await window.pet.setAutoStart(autoStartEnabled);
      if (typeof actual === 'boolean') autoStartEnabled = actual;
    }
  } catch (e) {
    autoStartEnabled = previous;
  } finally {
    autoStartBusy = false;
    renderAutoStartSwitch();
  }
  return autoStartEnabled;
}

async function restoreAutoStart() {
  let saved = false;
  try {
    if (window.pet && window.pet.getAutoStart) saved = await window.pet.getAutoStart();
  } catch (e) {}
  autoStartEnabled = !!saved;
  autoStartBusy = false;
  renderAutoStartSwitch();
}

function renderWindowLayer() {
  for (const button of layerChoiceEls) {
    const active = normalizeWindowLayer(button.dataset.layer) === windowLayer;
    button.setAttribute('aria-pressed', active ? 'true' : 'false');
    button.disabled = windowLayerBusy;
  }
}

async function setWindowLayer(layer, persist = true) {
  if (windowLayerBusy) return windowLayer;
  const previous = windowLayer;
  const next = normalizeWindowLayer(layer);
  windowLayer = next;
  windowLayerBusy = persist;
  renderWindowLayer();
  try {
    if (persist && window.pet && window.pet.setWindowLayer) {
      const actual = await window.pet.setWindowLayer(next);
      windowLayer = normalizeWindowLayer(actual);
    }
  } catch (e) {
    windowLayer = previous;
  } finally {
    windowLayerBusy = false;
    renderWindowLayer();
  }
  return windowLayer;
}

async function restoreWindowLayer() {
  let saved = 'top';
  try {
    if (window.pet && window.pet.getWindowLayer) saved = await window.pet.getWindowLayer();
  } catch (e) {}
  windowLayer = normalizeWindowLayer(saved);
  windowLayerBusy = false;
  renderWindowLayer();
}

// ---------- 本机连接与应用更新 ----------
let appInfo = {
  version: '',
  installPath: '',
  installed: false,
  dshInstalled: false,
  dshProfileFound: false,
  dshPluginInstalled: false,
  dshNeedsSetup: false,
  bridgeDiscovered: false,
  dshSetupState: '',
};
let updateStatus = {
  phase: 'idle',
  currentVersion: '',
  latestVersion: '',
  updateAvailable: false,
  checking: false,
  downloading: false,
  percent: null,
  error: '',
};
let updateActionBusy = false;

function renderDshAutoStatus() {
  if (!dshAutoSummaryEl) return;
  let text = '未检测到 DSH · 本地桌宠模式';
  let title = '桌宠会自主待机；以后安装 DSH 后，她会自己发现并连接。';
  if (agentConnected) {
    text = '已连接 DSH · 会话自动发现';
    title = '本机桥已连通，不需要填写端口、地址或 Token。';
  } else if (appInfo.dshInstalled) {
    if (!appInfo.dshProfileFound) {
      text = '已安装 DSH · 打开一次后自动配置';
      title = '她不会替你启动 DSH；DSH 第一次打开后，她会自动准备连接插件。';
    } else if (!appInfo.dshPluginInstalled || appInfo.dshNeedsSetup) {
      text = appInfo.dshSetupState === 'waiting-for-dsh-exit'
        ? '离开 DSH 后自动准备连接'
        : '正在自动准备 DSH 连接';
      title = '完全退出 DSH 后会自动安装或更新连接插件；不会改你的模型和聊天设置。';
    } else if (appInfo.bridgeDiscovered) {
      text = '已发现 DSH · 正在等待插件响应';
      title = 'DSH 启动完成后会自动重连，不需要填写端口、地址或 Token。';
    } else {
      text = '已配置 DSH · 打开后自动连接';
      title = '打开 DSH 后桌宠会自动发现本机桥；没有连接时仍可继续当桌面吉祥物。';
    }
  }
  dshAutoSummaryEl.textContent = text;
  dshAutoSummaryEl.title = title;
  if (dshReconnectEl) {
    dshReconnectEl.textContent = appInfo.dshNeedsSetup ? '自动配置' : '重连';
    dshReconnectEl.title = title + ' 点击立即检查。';
  }
}

async function prepareDshConnection() {
  if (!window.pet) return null;
  if (typeof window.pet.dshSetup === 'function') {
    const result = await window.pet.dshSetup();
    if (result && result.action === 'installed') {
      appInfo = {
        ...appInfo,
        dshInstalled: true,
        dshProfileFound: true,
        dshPluginInstalled: true,
        dshNeedsSetup: false,
        dshSetupState: 'installed',
      };
      showSpeechBubble('连接插件装好啦。下次打开 DSH，我会自己接上。');
    } else if (result && result.action === 'waiting-for-dsh-exit') {
      appInfo = { ...appInfo, dshSetupState: 'waiting-for-dsh-exit' };
      showSpeechBubble('你先把 DSH 关掉一下嘛，我会自己把连接准备好。');
    } else if (result && result.action === 'standalone') {
      appInfo = { ...appInfo, dshInstalled: false };
    }
    renderDshAutoStatus();
  }
  await refreshAgentStatus();
  await restoreAppRuntimeInfo();
  return true;
}

function updateStateLabel(status) {
  const phase = String(status && status.phase || 'idle');
  if (phase === 'checking') return '正在检查新版本…';
  if (phase === 'available') return '发现新版本';
  if (phase === 'current') return '已经是最新版本';
  if (phase === 'downloading') return '正在下载更新';
  if (phase === 'preparing' || phase === 'extracting' || phase === 'verifying') {
    return '正在准备安装包';
  }
  if (phase === 'ready') return '更新即将开始';
  if (phase === 'restarting') return '正在重启并切换版本';
  if (phase === 'error') return '检查或更新未完成';
  return '尚未检查';
}

function updateStateTone(status) {
  const phase = String(status && status.phase || 'idle');
  if (phase === 'error') return 'offline';
  if (
    phase === 'checking' ||
    phase === 'downloading' ||
    phase === 'preparing' ||
    phase === 'extracting' ||
    phase === 'verifying' ||
    phase === 'ready' ||
    phase === 'restarting'
  ) {
    return 'busy';
  }
  if (phase === 'available') return 'update';
  return 'offline';
}

function renderUpdateStatus() {
  const status = updateStatus || {};
  const current = String(status.currentVersion || appInfo.version || '').trim();
  const latest = String(status.latestVersion || '').trim();
  const phase = String(status.phase || 'idle');
  // 自动检查时 updater 也会推 checking 帧；按钮的「忙」只认真正在下载/安装，
  // 否则有更新时按钮会一直灰着点不动。
  const busy = updateActionBusy || status.downloading === true ||
    status.installing === true || phase === 'preparing' || phase === 'extracting' ||
    phase === 'verifying' || phase === 'ready' || phase === 'restarting';
  if (appVersionTextEl) {
    appVersionTextEl.textContent = current ? '版本 ' + current : '版本读取中';
  }
  if (updateStateEl) {
    updateStateEl.textContent = updateStateLabel(status);
    updateStateEl.dataset.state = updateStateTone(status);
  }
  if (updateProgressEl) {
    if (phase === 'downloading' && Number.isFinite(status.percent)) {
      updateProgressEl.textContent = ' · ' + status.percent + '%';
    } else if (phase === 'preparing' || phase === 'extracting') {
      updateProgressEl.textContent = ' · 校验后安装';
    } else if (phase === 'verifying') {
      updateProgressEl.textContent = ' · SHA-256';
    } else {
      updateProgressEl.textContent = '';
    }
  }
  if (updateSummaryEl) {
    if (phase === 'available') {
      updateSummaryEl.textContent = '新版本 ' + latest + ' 可以一键安装';
    } else if (phase === 'current') {
      updateSummaryEl.textContent = '已是最新版本 · 启动后检查而后每小时复查';
    } else if (phase === 'checking') {
      updateSummaryEl.textContent = '正在检查本版专属补丁…';
    } else if (phase === 'downloading') {
      updateSummaryEl.textContent = '下载完成后会校验并自动重启';
    } else if (phase === 'preparing' || phase === 'extracting' || phase === 'verifying') {
      updateSummaryEl.textContent = '安装包完整后才会执行更新';
    } else if (phase === 'ready') {
      updateSummaryEl.textContent = '正在退出旧版本并完成更新';
    } else if (phase === 'restarting') {
      updateSummaryEl.textContent = '桌宠会短暂退出，新版本随后自动启动';
    } else if (phase === 'error') {
      updateSummaryEl.textContent = '可稍后重试；不影响桌宠当前使用';
      updateSummaryEl.title = String(status.error || '');
    } else {
      updateSummaryEl.textContent = '启动后检查而后每小时复查';
      updateSummaryEl.title = '';
    }
  }
  if (updateActionEl) {
    updateActionEl.disabled = busy;
    if (status.updateAvailable) {
      updateActionEl.textContent = phase === 'downloading' ? '下载中' : '一键更新';
      updateActionEl.title = '下载并安装 ' + (latest || '新版本');
    } else if (busy) {
      updateActionEl.textContent = phase === 'checking' ? '检查中' : '请稍候';
      updateActionEl.title = updateStateLabel(status);
    } else {
      updateActionEl.textContent = '检查更新';
      updateActionEl.title = '检查本版专属更新渠道';
    }
  }
  if (settingsButtonEl) {
    settingsButtonEl.dataset.update = status.updateAvailable ? 'available' : '';
    settingsButtonEl.title = status.updateAvailable
      ? '有可用更新；打开设置可一键安装'
      : '桌宠设置';
  }
}

function applyUpdateStatus(next) {
  if (!next || typeof next !== 'object') return updateStatus;
  const normalized = { ...next };
  const rawKind = String(normalized.phase || normalized.kind || '');
  if (rawKind === 'preparing' || rawKind === 'extracting') normalized.phase = rawKind;
  else if (rawKind === 'restarting') normalized.phase = 'restarting';
  else if (rawKind) normalized.phase = rawKind;
  if (normalized.updateAvailable == null) {
    normalized.updateAvailable = normalized.hasUpdate === true;
  }
  if (!normalized.latestVersion && normalized.latestTag) {
    normalized.latestVersion = normalized.latestTag;
  }
  if (normalized.error && !normalized.message) normalized.message = normalized.error;
  if (!normalized.phase) {
    if (normalized.checking) normalized.phase = 'checking';
    else if (normalized.installing) normalized.phase = 'downloading';
    else if (normalized.hasUpdate) normalized.phase = 'available';
    else if (normalized.lastCheckAt) normalized.phase = 'current';
  }
  updateStatus = { ...updateStatus, ...normalized };
  renderUpdateStatus();
  return updateStatus;
}

// 本地版：DSH 工作看板没有数据源（不连桥），直接拆除入口；原版保持原样。
function applyEditionLayout() {
  if (!appInfo || appInfo.localEdition !== true) return;
  const boardTab = document.getElementById('viewBoard');
  const boardPane = document.querySelector('.panel-view[data-view="board"]');
  if (boardTab) {
    const index = viewTabEls.indexOf(boardTab);
    if (index >= 0) viewTabEls.splice(index, 1);
    boardTab.remove();
  }
  if (boardPane) boardPane.remove();
  const viewIndex = APP_VIEWS.indexOf('board');
  if (viewIndex >= 0) APP_VIEWS.splice(viewIndex, 1);
  if (activeAppView === 'board') {
    setAppView('chat', { focus: false, loadSessions: false });
  }
}

async function restoreAppRuntimeInfo() {
  const tasks = [];
  if (window.pet && typeof window.pet.appInfo === 'function') {
    tasks.push(
      Promise.resolve(window.pet.appInfo())
        .then((info) => {
          if (info && typeof info === 'object') {
            appInfo = { ...appInfo, ...info };
            applyEditionLayout();
          }
        })
        .catch(() => {})
    );
  }
  if (window.pet && typeof window.pet.updateStatus === 'function') {
    tasks.push(
      Promise.resolve(window.pet.updateStatus())
        .then((status) => {
          if (status && typeof status === 'object') applyUpdateStatus(status);
        })
        .catch(() => {})
    );
  }
  await Promise.all(tasks);
  renderDshAutoStatus();
  renderUpdateStatus();
}

async function checkForUpdatesManually() {
  if (updateActionBusy) return updateStatus;
  if (!window.pet || typeof window.pet.checkForUpdates !== 'function') {
    applyUpdateStatus({ phase: 'error', error: 'updater-unavailable' });
    showPresetErrorModal('ERR_UNKNOWN', { service: '版本更新', message: '当前环境未启用更新模块。', detail: 'updater-unavailable' });
    return updateStatus;
  }
  updateActionBusy = true;
  applyUpdateStatus({ phase: 'checking', checking: true, error: '' });
  try {
    const status = await window.pet.checkForUpdates();
    applyUpdateStatus(status);
    if (status && (status.phase === 'error' || status.error)) {
      const rawErr = String(status.error || '检查更新失败');
      const code = classifyClientErrorCode(rawErr);
      showPresetErrorModal(code === 'ERR_UNKNOWN' ? 'ERR_NETWORK' : code, {
        service: '版本更新',
        message: '检查新版本失败，请确认网络可访问 GitHub 发布页后重试。',
        detail: rawErr,
      });
    }
  } catch (error) {
    const rawErr = (error && error.message) || 'update-check-failed';
    applyUpdateStatus({
      phase: 'error',
      checking: false,
      error: rawErr,
    });
    const code = classifyClientErrorCode(rawErr);
    showPresetErrorModal(code === 'ERR_UNKNOWN' ? 'ERR_NETWORK' : code, {
      service: '版本更新',
      message: '检查新版本时出现网络或接口异常，请稍后重试。',
      detail: rawErr,
    });
  } finally {
    updateActionBusy = false;
    renderUpdateStatus();
  }
  return updateStatus;
}

async function installAvailableUpdate() {
  if (updateActionBusy || !updateStatus.updateAvailable) return updateStatus;
  if (!window.pet || typeof window.pet.installUpdate !== 'function') {
    applyUpdateStatus({ phase: 'error', error: 'updater-unavailable' });
    showPresetErrorModal('ERR_UNKNOWN', { service: '一键更新', message: '当前环境不支持自动安装更新。', detail: 'updater-unavailable' });
    return updateStatus;
  }
  updateActionBusy = true;
  applyUpdateStatus({ phase: 'downloading', downloading: true, percent: 0, error: '' });
  try {
    const result = await window.pet.installUpdate();
    if (result && result.state) applyUpdateStatus(result.state);
    if (!result || result.ok === false) {
      throw new Error((result && result.error) || 'update-install-failed');
    }
  } catch (error) {
    const rawErr = (error && error.message) || 'update-install-failed';
    applyUpdateStatus({
      phase: 'error',
      downloading: false,
      error: rawErr,
    });
    const code = classifyClientErrorCode(rawErr);
    showPresetErrorModal(code, {
      service: '一键更新',
      message: code === 'ERR_NETWORK'
        ? '下载更新包失败或连接超时，请检查网络/代理后重试。'
        : '安装更新时遇到异常，请查看下方详情或手动下载安装包。',
      detail: rawErr,
    });
  } finally {
    updateActionBusy = false;
    renderUpdateStatus();
  }
  return updateStatus;
}

async function handleUpdateAction() {
  if (updateStatus.updateAvailable) return installAvailableUpdate();
  return checkForUpdatesManually();
}

if (window.pet && typeof window.pet.onUpdateEvent === 'function') {
  window.pet.onUpdateEvent((status) => applyUpdateStatus(status));
}
if (window.pet && typeof window.pet.onDshSetupEvent === 'function') {
  window.pet.onDshSetupEvent((result) => {
    if (!result || typeof result !== 'object') return;
    if (result.action === 'installed') {
      appInfo = {
        ...appInfo,
        dshInstalled: true,
        dshProfileFound: true,
        dshPluginInstalled: true,
        dshNeedsSetup: false,
        dshSetupState: 'installed',
      };
      showSpeechBubble('DSH 的连接插件准备好啦，下次启动会自动接上。');
    } else if (result.action === 'waiting-for-dsh-exit') {
      appInfo = { ...appInfo, dshSetupState: 'waiting-for-dsh-exit' };
    }
    renderDshAutoStatus();
    refreshAgentStatus().catch(() => {});
  });
}

// ---------- 主人前台软件陪伴感知 ----------
// 软件身份只在本机内部参与说话时机判断，不在界面显示。
// 标题、网址、文件、正文和键鼠内容不在协议里。
let activitySnapshot = {
  schemaVersion: 1,
  enabled: true,
  available: false,
  stale: true,
  state: 'starting',
  app: null,
  lastApp: null,
  companionActive: false,
  durationSec: 0,
  idleSec: 0,
  recent: [],
};
let activityBusy = false;

function renderActivitySnapshot(next) {
  if (next && typeof next === 'object') activitySnapshot = next;
  const snapshot = activitySnapshot || {};
  const enabled = snapshot.enabled !== false;
  const state = !enabled
    ? 'paused'
    : snapshot.stale
      ? 'unavailable'
      : String(snapshot.state || 'starting');
  const app = snapshot.app && typeof snapshot.app === 'object' ? snapshot.app : null;
  let text = '';
  let detail = '';

  if (!enabled) {
    text = '陪伴感知已暂停';
    detail = '暂停后会立即停止判断前台节奏；重新开启后从当前状态开始。';
  } else if (state === 'unavailable') {
    text = snapshot.available === false && snapshot.state === 'starting'
      ? '正在准备陪你'
      : '在本地安静陪着';
    detail = '界面不会显示软件名称，也不会猜测或展示具体内容。';
  } else if (state === 'locked') {
    text = '先不打扰你';
    detail = '锁屏期间不判断前台节奏，也不显示任何软件信息。';
  } else if (snapshot.companionActive === true) {
    text = '正在陪你';
    detail = '她只在本地把握何时开口；界面不显示刚才使用过什么软件。';
  } else if (state === 'idle') {
    text = '安静陪着你';
    detail = '没有任何软件名称或使用时长会出现在主界面。';
  } else if (state === 'active' && app) {
    text = '在陪你';
    detail = '软件身份只在内存里用于判断说话的时机，不在界面展示。';
  } else {
    text = '在本地陪着你';
    detail = '第一次判断完成前不会猜测，也不会展示软件名称。';
  }

  if (activityChipEl) {
    activityChipEl.dataset.state = app?.private ? 'private' : state;
    activityChipEl.classList.toggle('is-busy', activityBusy);
    activityChipEl.title = `${detail} 点击查看隐私设置`;
    activityChipEl.setAttribute('aria-label', `陪伴感知：${text}。点击查看隐私设置`);
  }
  if (activityChipTextEl) activityChipTextEl.textContent = text;
  if (activityAwarenessSwitchEl) {
    activityAwarenessSwitchEl.setAttribute('aria-checked', enabled ? 'true' : 'false');
    activityAwarenessSwitchEl.disabled = activityBusy;
    activityAwarenessSwitchEl.title = enabled
      ? '前台软件陪伴感知已开启，点击暂停'
      : '前台软件陪伴感知已暂停，点击开启';
  }
  if (activitySettingsSummaryEl) {
    activitySettingsSummaryEl.textContent = enabled
      ? '已开启 · 主界面不显示软件名称'
      : '已暂停 · 不判断前台节奏';
  }

  const recent = Array.isArray(snapshot.recent) ? snapshot.recent.slice(-3) : [];
  if (activityRecentSummaryEl) {
    activityRecentSummaryEl.textContent = enabled
      ? (recent.length ? '已有节奏记录 · 不在界面列出软件名称' : '不显示软件名称')
      : '感知暂停中';
  }
  if (activityClearEl) {
    activityClearEl.disabled = activityBusy || !Array.isArray(snapshot.recent)
      || snapshot.recent.length === 0;
  }
}

async function restoreActivityAwareness() {
  try {
    if (window.pet && window.pet.getActivity) {
      const snapshot = await window.pet.getActivity();
      if (snapshot && typeof snapshot === 'object') activitySnapshot = snapshot;
    }
  } catch (e) {}
  activityBusy = false;
  renderActivitySnapshot();
}

async function setActivityAwareness(enabled) {
  if (activityBusy) return activitySnapshot;
  const previous = activitySnapshot;
  activityBusy = true;
  activitySnapshot = { ...activitySnapshot, enabled: !!enabled };
  renderActivitySnapshot();
  try {
    if (window.pet && window.pet.setActivityAwareness) {
      const snapshot = await window.pet.setActivityAwareness(!!enabled);
      if (snapshot && typeof snapshot === 'object') activitySnapshot = snapshot;
    }
  } catch (e) {
    activitySnapshot = previous;
  } finally {
    activityBusy = false;
    renderActivitySnapshot();
  }
  return activitySnapshot;
}

async function clearActivityHistory() {
  if (activityBusy || !window.pet || typeof window.pet.clearActivity !== 'function') return;
  activityBusy = true;
  renderActivitySnapshot();
  try {
    const snapshot = await window.pet.clearActivity();
    if (snapshot && typeof snapshot === 'object') activitySnapshot = snapshot;
  } catch (e) {} finally {
    activityBusy = false;
    renderActivitySnapshot();
  }
}

function renderVoiceSettings() {
  const available = voiceStatus.available !== false;
  if (voiceSwitchEl) {
    voiceSwitchEl.setAttribute('aria-checked', voiceEnabled ? 'true' : 'false');
    voiceSwitchEl.disabled = voiceSettingsBusy;
    voiceSwitchEl.title = !available
      ? '云端语音当前不可用；文字回复不受影响'
      : voiceEnabled
        ? '云端语音已开启，点击静音'
        : '云端语音已静音，点击开启';
  }
  if (headerMuteSwitchEl) {
    headerMuteSwitchEl.setAttribute('aria-checked', voiceEnabled ? 'true' : 'false');
    headerMuteSwitchEl.disabled = voiceSettingsBusy;
    headerMuteSwitchEl.title = voiceEnabled
      ? '全局语音播报中 · 点击滑块无缝遮蔽（后台继续播放不中断）'
      : '全局语音遮蔽静音中（仍在播放）· 点击滑块立即出声';
  }
  if (voiceSettingsSummaryEl) {
    if (voiceSettingsBusy || !voiceSettingsLoaded) {
      voiceSettingsSummaryEl.textContent = '正在读取…';
    } else if (!available) {
      voiceSettingsSummaryEl.textContent = '云端语音暂不可用 · 文字正常';
    } else if (!voiceEnabled) {
      voiceSettingsSummaryEl.textContent = '遮蔽静音中 · 语音仍在后台播放，随时切回不中断';
    } else {
      voiceSettingsSummaryEl.textContent =
        voiceStatus.providerLabel + ' · ' + (voiceStatus.voice || '默认音色');
    }
  }
  if (voiceProviderTextEl) {
    voiceProviderTextEl.textContent = available
      ? (voiceStatus.providerLabel + (voiceStatus.voice ? ' / ' + voiceStatus.voice : ''))
      : '云端语音服务';
  }
}

async function restoreVoiceSettings() {
  try {
    if (window.pet && typeof window.pet.getVoice === 'function') {
      const status = await window.pet.getVoice();
      if (status && typeof status === 'object') voiceStatus = { ...voiceStatus, ...status };
      voiceEnabled = voiceStatus.enabled !== false;
    }
  } catch (e) {
    voiceStatus = { ...voiceStatus, available: false };
  } finally {
    voiceSettingsLoaded = true;
    voiceSettingsBusy = false;
    applyVoiceOutputMask();
    renderVoiceSettings();
  }
}

function ensureVoiceAudioGraph() {
  const AudioCtor = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtor) return null;
  if (!VOICE.context) VOICE.context = new AudioCtor();
  if (!VOICE.masterGain) {
    VOICE.masterGain = VOICE.context.createGain();
    VOICE.masterGain.gain.value = voiceEnabled ? 1 : 0;
    VOICE.masterGain.connect(VOICE.context.destination);
  }
  return VOICE.context;
}

function applyVoiceOutputMask() {
  const targetGain = voiceEnabled ? 1 : 0;
  try {
    if (VOICE.context && VOICE.masterGain) {
      const nowT = VOICE.context.currentTime;
      VOICE.masterGain.gain.cancelScheduledValues(nowT);
      VOICE.masterGain.gain.setTargetAtTime(targetGain, nowT, 0.015);
    }
  } catch (e) {}
  try {
    if (touchVoiceAudio) touchVoiceAudio.muted = !voiceEnabled;
  } catch (e) {}
}

async function setVoiceEnabled(enabled) {
  if (voiceSettingsBusy) return voiceStatus;
  const previous = voiceEnabled;
  voiceEnabled = !!enabled;
  voiceSettingsBusy = true;
  applyVoiceOutputMask();
  renderVoiceSettings();
  try {
    if (window.pet && typeof window.pet.setVoiceEnabled === 'function') {
      const status = await window.pet.setVoiceEnabled(!!enabled);
      if (status && typeof status === 'object') voiceStatus = { ...voiceStatus, ...status };
      voiceEnabled = voiceStatus.enabled !== false;
      applyVoiceOutputMask();
    }
  } catch (e) {
    voiceEnabled = previous;
    applyVoiceOutputMask();
  } finally {
    voiceSettingsBusy = false;
    renderVoiceSettings();
  }
  return voiceStatus;
}

function focusActivitySettings() {
  setSettingsOpen(true);
  setTimeout(() => {
    const group = document.getElementById('activitySettingsGroup');
    if (group && typeof group.scrollIntoView === 'function') {
      group.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }
    if (activityAwarenessSwitchEl) activityAwarenessSwitchEl.focus();
  }, 70);
}

// ---------- 按需查看屏幕 ----------
// 权限和限额都在 Host 持久化。这里只是主人的开关，不会主动发起截图。
const screenDefaults = {
  enabled: false,
  usedToday: 0,
  dailyLimit: 24,
  minIntervalSeconds: 30,
};
let screenStatus = { ...screenDefaults };
let screenLoaded = false;
let screenBusy = false;

function screenSummaryText() {
  if (!screenLoaded) return '正在读取…';
  if (screenStatus.unavailable) {
    return '暂时读不到设置，可能还没更新 DSH 插件';
  }
  if (!screenStatus.enabled) return '已关闭；她现在看不到屏幕';
  if (screenStatus.toolRegistered === false) {
    return '权限已开，但查看工具还没加载，重启 DSH 后生效';
  }
  if (screenStatus.reason === 'daily-limit') return '今天查看次数已经用完';
  if (screenStatus.reason === 'cooldown') return '刚刚看过一次，稍后才能再看';
  return '已开启；只在真的需要时看一张，不录屏';
}

function renderScreenStatus() {
  const unavailable = !screenLoaded || screenStatus.unavailable === true;
  if (screenSwitchEl) {
    screenSwitchEl.setAttribute('aria-checked', screenStatus.enabled ? 'true' : 'false');
    screenSwitchEl.disabled = screenBusy || unavailable;
    screenSwitchEl.title = unavailable
      ? '屏幕查看权限暂时不可用'
      : screenStatus.enabled
        ? '按需查看已开启，点击关闭'
        : '按需查看已关闭，点击开启';
  }
  if (screenSettingsSummaryEl) {
    screenSettingsSummaryEl.textContent = screenSummaryText();
  }
  if (screenUsageTextEl) {
    const used = Math.max(0, Math.round(Number(screenStatus.usedToday) || 0));
    const limit = Math.max(0, Math.round(Number(screenStatus.dailyLimit) || 0));
    screenUsageTextEl.textContent = `${used} / ${limit || screenDefaults.dailyLimit} 张`;
  }
}

function applyScreenStatus(value) {
  if (!value || typeof value !== 'object') return;
  screenStatus = {
    ...screenStatus,
    ...value,
    enabled: value.enabled === true,
    unavailable: value.available === false,
    error: '',
  };
  screenLoaded = true;
  renderScreenStatus();
}

async function restoreScreenStatus() {
  try {
    if (window.pet && typeof window.pet.getScreen === 'function') {
      const result = await window.pet.getScreen();
      if (result && result.ok !== false && result.value && typeof result.value === 'object') {
        applyScreenStatus(result.value);
        return screenStatus;
      }
      screenStatus = {
        ...screenStatus,
        unavailable: true,
        error: String((result && result.error) || 'screen-unavailable'),
      };
    } else {
      screenStatus = {
        ...screenStatus,
        unavailable: true,
        error: 'screen-ipc-unavailable',
      };
    }
  } catch (error) {
    screenStatus = {
      ...screenStatus,
      unavailable: true,
      error: (error && error.message) || 'screen-unavailable',
    };
  }
  screenLoaded = true;
  renderScreenStatus();
  return screenStatus;
}

async function refreshScreenStatus() {
  if (!window.pet || typeof window.pet.getScreen !== 'function') return screenStatus;
  try {
    const result = await window.pet.getScreen();
    if (result && result.ok !== false && result.value && typeof result.value === 'object') {
      applyScreenStatus(result.value);
    }
  } catch (e) {}
  return screenStatus;
}

async function updateScreenPermission(enabled) {
  if (screenBusy || typeof enabled !== 'boolean') return screenStatus;
  if (!window.pet || typeof window.pet.setScreen !== 'function') {
    screenStatus = {
      ...screenStatus,
      unavailable: true,
      error: 'screen-ipc-unavailable',
    };
    renderScreenStatus();
    return screenStatus;
  }
  const previous = { ...screenStatus };
  screenBusy = true;
  screenStatus = { ...screenStatus, enabled };
  renderScreenStatus();
  try {
    const result = await window.pet.setScreen(enabled);
    if (result && result.ok !== false && result.value && typeof result.value === 'object') {
      applyScreenStatus(result.value);
    } else {
      screenStatus = previous;
    }
  } catch (e) {
    screenStatus = previous;
  } finally {
    screenBusy = false;
    renderScreenStatus();
  }
  return screenStatus;
}

// ---------- 主动陪伴 ----------
// 设置只通过本机桥接读取；真正的门控和模型调用都在 Host 插件里。
// 桌宠端只允许修改 chat 的主动开口参数，不提供任何 work 通道入口。
const proactiveDefaults = {
  enabled: false,
  minSilenceMinutes: 30,
  cooldownMinutes: 180,
  dailyLimit: 2,
  quietStart: '23:00',
  quietEnd: '08:00',
};
let proactiveStatus = { ...proactiveDefaults };
let proactiveLoaded = false;
let proactiveBusy = false;
const PROACTIVE_REPLY_WAIT_MS = 5 * 60_000;
let proactiveReplyAwaiting = null;
let proactiveReplyExpiryTimer = null;

function proactiveTimeValue(value, fallback) {
  const text = String(value || '');
  return /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(text) ? text : fallback;
}

function proactiveNumber(value, fallback) {
  const parsed = Math.round(Number(value));
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function ensureProactiveSelectValue(select, value, unit) {
  if (!select) return;
  const text = String(value);
  let found = false;
  for (const option of select.options || []) {
    if (option.value === text) {
      found = true;
      break;
    }
  }
  if (!found && text) {
    const option = document.createElement('option');
    option.value = text;
    option.textContent = text + (unit || '');
    select.append(option);
  }
  select.value = text;
}

function syncProactiveControls() {
  ensureProactiveSelectValue(
    proactiveSilenceSelectEl,
    proactiveStatus.minSilenceMinutes,
    ' 分钟',
  );
  ensureProactiveSelectValue(
    proactiveCooldownSelectEl,
    proactiveStatus.cooldownMinutes,
    ' 分钟',
  );
  ensureProactiveSelectValue(proactiveDailySelectEl, proactiveStatus.dailyLimit, ' 次');
  if (proactiveQuietStartEl && document.activeElement !== proactiveQuietStartEl) {
    proactiveQuietStartEl.value = proactiveTimeValue(
      proactiveStatus.quietStart,
      proactiveDefaults.quietStart,
    );
  }
  if (proactiveQuietEndEl && document.activeElement !== proactiveQuietEndEl) {
    proactiveQuietEndEl.value = proactiveTimeValue(
      proactiveStatus.quietEnd,
      proactiveDefaults.quietEnd,
    );
  }
}

function proactiveClockText(ms) {
  const value = Number(ms);
  if (!Number.isFinite(value) || value <= 0) return '';
  return new Date(value).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
}

function proactiveDateTimeText(ms) {
  const value = Number(ms);
  if (!Number.isFinite(value) || value <= 0) return '';
  return new Date(value).toLocaleString('zh-CN', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function proactiveUntilText(value) {
  const stamp = Number(value);
  if (!Number.isFinite(stamp) || stamp <= 0) return '';
  const now = Date.now();
  if (stamp <= now) return '马上';
  const at = proactiveClockText(stamp);
  if (!at) return '';
  const sameDay = new Date(stamp).toDateString() === new Date(now).toDateString();
  return sameDay ? at : proactiveDateTimeText(stamp);
}

function proactiveSummaryText() {
  if (!proactiveLoaded) return '正在读取…';
  if (proactiveStatus.unavailable) {
    return proactiveStatus.error
      ? '暂时读不到设置，可能还没更新 DSH 插件'
      : '暂时读不到主动陪伴设置';
  }
  if (!proactiveStatus.enabled) return '已关闭；不会为了主动开口调用模型';

  const used = Math.max(0, Math.round(Number(proactiveStatus.usedToday) || 0));
  const limit = proactiveNumber(proactiveStatus.dailyLimit, proactiveDefaults.dailyLimit);
  const usage = `今天 ${used}/${limit} 次`;
  const reason = String(proactiveStatus.reason || '');
  const until = proactiveUntilText(proactiveStatus.nextEligibleAt);
  switch (reason) {
    case 'quiet-hours':
      return `安静时段 ${proactiveStatus.quietStart || proactiveDefaults.quietStart}–${proactiveStatus.quietEnd || proactiveDefaults.quietEnd}，她不会开口`;
    case 'no-chat':
    case 'no-companion':
      return '绑定陪伴聊天会话后才可用';
    case 'no-pet':
    case 'no-client':
    case 'pet-disconnected':
      return '打开桌宠聊天页、连上她以后才会开口';
    case 'client-inactive':
      return '还没确认主人正在电脑前，她不会盲猜着开口';
    case 'no-agent':
    case 'agent-unavailable':
      return '陪伴 Agent 暂时没有准备好';
    case 'no-context':
    case 'prompt-context-unavailable':
    case 'context-unavailable':
      return 'DSH 的陪伴上下文暂时不可用，她不会盲目开口';
    case 'busy':
      return '她正在回别的话，不会插嘴';
    case 'cooldown':
      return until ? `刚开口过，${until}后可再聊 · ${usage}` : `刚开口过，再等一会儿 · ${usage}`;
    case 'daily-limit':
      return `今天已经开口 ${used}/${limit} 次，明天再来`;
    case 'min-silence':
      return `主人还没安静够；至少 ${proactiveNumber(proactiveStatus.minSilenceMinutes, proactiveDefaults.minSilenceMinutes)} 分钟 · ${usage}`;
    case 'retry-after':
      return until
        ? `刚才没能把话送到，${until}后再试 · ${usage}`
        : `刚才没能把话送到，稍后再试 · ${usage}`;
    case 'ready':
      return `已准备好，等一个合适空档 · ${usage}`;
    default:
      return `等她有合适的空档 · ${usage}`;
  }
}

function renderProactiveStatus() {
  const unavailable = !proactiveLoaded || proactiveStatus.unavailable === true;
  if (proactiveSwitchEl) {
    proactiveSwitchEl.setAttribute('aria-checked', proactiveStatus.enabled ? 'true' : 'false');
    proactiveSwitchEl.disabled = proactiveBusy || unavailable;
    proactiveSwitchEl.title = unavailable
      ? '主动陪伴暂时不可用'
      : proactiveStatus.enabled
        ? '主动陪伴已开启，点击关闭'
        : '主动陪伴已关闭，点击开启';
  }
  for (const control of [
    proactiveSilenceSelectEl,
    proactiveCooldownSelectEl,
    proactiveDailySelectEl,
    proactiveQuietStartEl,
    proactiveQuietEndEl,
  ]) {
    if (control) control.disabled = proactiveBusy || unavailable;
  }
  if (proactiveSettingsSummaryEl) {
    proactiveSettingsSummaryEl.textContent = proactiveSummaryText();
  }
  if (proactiveUsageTextEl) {
    const used = Math.max(0, Math.round(Number(proactiveStatus.usedToday) || 0));
    const limit = proactiveNumber(proactiveStatus.dailyLimit, proactiveDefaults.dailyLimit);
    proactiveUsageTextEl.textContent = `${used} / ${limit} 次`;
  }
}

function applyProactiveStatus(value, options = {}) {
  if (value && typeof value === 'object') {
    proactiveStatus = {
      ...proactiveStatus,
      ...value,
      enabled: value.enabled === true,
      unavailable: false,
      error: '',
    };
    proactiveLoaded = true;
    if (options.syncInputs !== false) syncProactiveControls();
  }
  renderProactiveStatus();
}

async function restoreProactiveStatus() {
  try {
    if (window.pet && typeof window.pet.getProactive === 'function') {
      const result = await window.pet.getProactive();
      if (result && result.ok !== false && result.value && typeof result.value === 'object') {
        applyProactiveStatus(result.value);
        return proactiveStatus;
      }
      proactiveStatus = {
        ...proactiveStatus,
        unavailable: true,
        error: String((result && result.error) || 'proactive-unavailable'),
      };
    } else {
      proactiveStatus = {
        ...proactiveStatus,
        unavailable: true,
        error: 'proactive-ipc-unavailable',
      };
    }
  } catch (error) {
    proactiveStatus = {
      ...proactiveStatus,
      unavailable: true,
      error: (error && error.message) || 'proactive-unavailable',
    };
  }
  proactiveLoaded = true;
  renderProactiveStatus();
  return proactiveStatus;
}

async function refreshProactiveStatus() {
  if (!window.pet || typeof window.pet.getProactive !== 'function') return proactiveStatus;
  try {
    const result = await window.pet.getProactive();
    if (result && result.ok !== false && result.value && typeof result.value === 'object') {
      applyProactiveStatus(result.value, { syncInputs: false });
    }
  } catch (e) {}
  return proactiveStatus;
}

async function updateProactiveSettings(patch) {
  if (proactiveBusy || !patch || typeof patch !== 'object') return proactiveStatus;
  if (!window.pet || typeof window.pet.setProactive !== 'function') {
    proactiveStatus = {
      ...proactiveStatus,
      unavailable: true,
      error: 'proactive-ipc-unavailable',
    };
    renderProactiveStatus();
    return proactiveStatus;
  }
  const previous = { ...proactiveStatus };
  proactiveBusy = true;
  proactiveStatus = { ...proactiveStatus, ...patch };
  renderProactiveStatus();
  try {
    const result = await window.pet.setProactive(patch);
    if (result && result.ok !== false && result.value && typeof result.value === 'object') {
      applyProactiveStatus(result.value, { syncInputs: true });
    } else {
      proactiveStatus = previous;
    }
  } catch (e) {
    proactiveStatus = previous;
  } finally {
    proactiveBusy = false;
    renderProactiveStatus();
  }
  return proactiveStatus;
}

// 模型内置的三种体型由 Clothes2 控制，与 exp01 / exp02 / exp22 一致。
// 体型 1 是首次启动的基准体型；其余两档保留原始体型差异。
const DEFAULT_FORM_INDEX = 1;
const PET_FORMS = [
  { label: '体型 3', value: 0 },
  { label: '体型 1', value: 0.4 },
  { label: '体型 2', value: 1 },
];
const FORM_STATE = {
  index: DEFAULT_FORM_INDEX,
  current: PET_FORMS[DEFAULT_FORM_INDEX].value,
  target: PET_FORMS[DEFAULT_FORM_INDEX].value,
  lastNow: 0,
  moving: false,
};

// 聊天星星（dock）定位参数，按体型存档，全部是模型包围盒的相对比例：
//   scanY    —— 取左右边界的扫描行高度（放在头部上缘附近）
//   topInset —— 星星中心相对包围盒顶部的偏移
// 体型 3 是 2026-12-03 用户确认的存档点；体型 2（Q 版）头在包围盒 15% 处，
// 用体型 3 那套会让星星飘到头顶上方很远，所以单独一套。
const STAR_DOCK_PER_FORM = {
  0: { scanY: 0.045, topInset: 0.085 },  // 体型 3
  1: { scanY: 0.100, topInset: 0.100 },  // 体型 1
  2: { scanY: 0.150, topInset: 0.145 },  // 体型 2（Q 版）
};

function normalizeFormIndex(index) {
  const n = Number(index);
  return Number.isFinite(n)
    ? Math.max(0, Math.min(PET_FORMS.length - 1, Math.round(n)))
    : DEFAULT_FORM_INDEX;
}

function renderFormChoice() {
  for (const button of formChoiceEls) {
    const active = Number(button.dataset.form) === FORM_STATE.index;
    button.setAttribute('aria-pressed', active ? 'true' : 'false');
  }
}

function selectPetForm(index, animate = true, persist = true) {
  const next = normalizeFormIndex(index);
  FORM_STATE.index = next;
  FORM_STATE.target = PET_FORMS[next].value;
  if (!animate || !model) {
    FORM_STATE.current = FORM_STATE.target;
    FORM_STATE.moving = false;
  } else {
    FORM_STATE.moving = Math.abs(FORM_STATE.target - FORM_STATE.current) > 0.001;
  }
  legPartIndices = null;   // 体型变化后重新采样腿部顶点，避免旧姿态把腿拉回去
  renderFormChoice();
  if (persist && window.pet && window.pet.setForm) window.pet.setForm(next);
  scheduleHitMaskRebuild(320);
}

async function restorePetForm() {
  let index = 0;
  let canDrag = true;
  try {
    if (window.pet && window.pet.getForm) index = await window.pet.getForm();
    if (window.pet && window.pet.getDragEnabled) canDrag = await window.pet.getDragEnabled();
  } catch (e) {}
  selectPetForm(index, false, false);
  setDragEnabled(canDrag !== false, false);
}
if (window.pet && typeof window.pet.onFormChanged === 'function') {
  window.pet.onFormChanged((index) => {
    selectPetForm(index, true, false);
    dockAnchorDirty = true;
    setTimeout(() => { try { refreshOverlayPlacement(); } catch (e) {} }, 360);
  });
}

function applyPetForm(core, now) {
  if (!core) return;
  if (FORM_STATE.lastNow !== now) {
    const dt = FORM_STATE.lastNow
      ? Math.max(0, Math.min(0.05, (now - FORM_STATE.lastNow) / 1000))
      : 1 / 60;
    FORM_STATE.lastNow = now;
    const delta = FORM_STATE.target - FORM_STATE.current;
    if (Math.abs(delta) < 0.002) {
      FORM_STATE.current = FORM_STATE.target;
      FORM_STATE.moving = false;
    } else {
      FORM_STATE.current += delta * (1 - Math.exp(-dt / 0.13));
      FORM_STATE.moving = true;
    }
  }
  try { core.setParameterValueById('Clothes2', FORM_STATE.current); } catch (e) {}
}

// ---------- 表情预设 ----------
// 这个皮的表情是开关式的：key1..key13 里同一时刻只该开一个（眼型类），
// 其余是脸色/附加效果，可以叠。
const FACE_KEYS = ['key1','key2','key3','key4','key5','key6','key7','key8',
                   'key9','key10','key11','key12','key13'];
// 自主待机可以短暂借用皮套的细节表情。这里只列“点状覆盖”参数：
// 动作结束后它们自然回到情绪系统当前的面部状态，不会污染长期情绪。
const TRANSIENT_FACE_KEYS = [
  ...FACE_KEYS,
  'ParamBrowLY', 'ParamBrowRY', 'ParamBrowLAngle', 'ParamBrowRAngle',
  'LEyeSquint', 'REyeSquint', 'ShockL', 'ShockR',
  'MouthX', 'MouthSmile_L', 'MouthSmile_R', 'Mouthpucker',
  'MouthFunnel', 'TongueOut', 'NoseNeer',
  'CheeckPuff', 'CheeckPuff2', 'CheeckPuffL', 'CheeckPuffR',
  'AniEyerolling', 'Startwinkle',
];
const TRANSIENT_SWITCH_KEYS = new Set([...FACE_KEYS, 'AniEyerolling']);
const TRANSIENT_FACE_ZERO = Object.freeze(Object.fromEntries(
  TRANSIENT_FACE_KEYS.map((key) => [key, 0])
));

const LOOKS = {
  neutral: {},
  smile:   { EyeSmile: 0.55, 'ParamMouthForm': 0.45 },
  happy:   { EyeSmile: 0.75, 'ParamMouthForm': 0.6 },
  angry:   { 'key1': 1, Angry: 1, 'ParamMouthForm': -0.7,
             'ParamBrowLY': -0.5, 'ParamBrowRY': -0.5 },
  cry:     { 'key2': 1, 'RCryKey': 1, 'LCryKey': 1, 'Param31': 1,
             'ParamMouthForm': -0.9, 'ParamBrowLY': -0.8, 'ParamBrowRY': -0.8 },
  sad:     { 'key5': 1, 'ParamMouthForm': -0.6,
             'ParamBrowLY': -0.7, 'ParamBrowRY': -0.7 },
  dizzy:   { 'key3': 1, 'AniEyerolling': 1 },
  smug:    { 'key6': 1, 'ParamMouthForm': 0.5, 'EyeSmile': 0.3 },
  blush:   { 'key7': 1, 'ParamMouthForm': 0.25, EyeSmile: 0.25 },
  sweat:   { 'key13': 1, 'SweatBurst2': 1, 'SweatBurst4': 1, 'SweatBurst6': 1 },
  heart:   { 'key4': 1, 'ParamMouthForm': 0.42, EyeSmile: 0.38 },
  blank:   { 'key1': 0, 'key2': 0, 'key3': 0, 'key4': 0, 'key5': 0,
             'key6': 0, 'key7': 0, 'key13': 0 },
};

// 当前值 / 目标值（做一点平滑，免得表情跳）
const cur = {};
const tgt = {};

function setTarget(obj) {
  for (const k of Object.keys(tgt)) tgt[k] = 0;          // 默认全归零，再套预设
  for (const k of Object.keys(obj)) tgt[k] = obj[k];
}

function fallbackEmotionVisual(st, liveFace = '') {
  if (liveFace && LOOKS[liveFace]) {
    return {
      look: liveFace,
      source: '聊天瞬时表情',
      sleeping: false,
      eyeOpenScale: 1,
      sleepWeight: 0,
      persistentHeartEyes: false,
      microAllowed: false,
      allowTransientFace: false,
      emotionLocked: false,
    };
  }
  const m = st.mood || {};
  const v = Number(m.valence ?? 0);
  const a = Number(m.arousal ?? 0);
  const e = Number(m.energy ?? 65);
  const keys = (st.extreme && st.extreme.keys) || [];
  const label = (st.extreme && st.extreme.label) || '';
  const emo = String(st.emo || '') + ' ' + String(st.mood_line || '');

  if (e <= 4) {
    return {
      look: 'neutral',
      source: '精力耗尽',
      sleeping: true,
      eyeOpenScale: 0,
      sleepWeight: 1,
      persistentHeartEyes: false,
      microAllowed: false,
      allowTransientFace: false,
      emotionLocked: true,
    };
  }
  // 爆发态优先：这时候脸上就不该是平静
  if (keys.includes('valence') && /炸|崩/.test(label)) {
    return {
      look: 'angry', shake: 1, source: '情绪爆发', sleeping: false,
      eyeOpenScale: 1, sleepWeight: 0, persistentHeartEyes: false,
      microAllowed: false, allowTransientFace: false, emotionLocked: true,
    };
  }
  if (keys.includes('clingy')) {
    return {
      look: 'sad', shut: 1, source: '黏人', sleeping: false,
      eyeOpenScale: 1, sleepWeight: 0, persistentHeartEyes: false,
      microAllowed: false, allowTransientFace: false, emotionLocked: false,
    };
  }
  const tiredScale = e < 55
    ? clamp(0.42 + Math.max(0, e - 4) / 51 * 0.58, 0.42, 1)
    : 1;
  if (/哭|泪|难受|委屈|心凉|难过|堵|疼/.test(emo)) {
    return {
      look: 'cry', source: '伤心', sleeping: false,
      eyeOpenScale: tiredScale, sleepWeight: 0, persistentHeartEyes: false,
      microAllowed: false, allowTransientFace: false, emotionLocked: true,
    };
  }
  if (/羞|脸红|心动|软|想他|想靠|被撩|黏/.test(emo)) {
    return {
      look: 'blush', source: '害羞', sleeping: false,
      eyeOpenScale: tiredScale, sleepWeight: 0, persistentHeartEyes: false,
      microAllowed: false, allowTransientFace: true, emotionLocked: false,
    };
  }
  if (/屑|坏|阴阳|得意|顶/.test(emo)) {
    return {
      look: 'smug', source: '得意', sleeping: false,
      eyeOpenScale: tiredScale, sleepWeight: 0, persistentHeartEyes: false,
      microAllowed: false, allowTransientFace: true, emotionLocked: false,
    };
  }
  if (/慌|急|怕|惊|焦虑|紧张/.test(emo)) {
    return {
      look: 'sweat', source: '紧张', sleeping: false,
      eyeOpenScale: tiredScale, sleepWeight: 0, persistentHeartEyes: false,
      microAllowed: false, allowTransientFace: false, emotionLocked: true,
    };
  }
  if (/开心|高兴|笑|被哄|满足|甜/.test(emo)) {
    return {
      look: 'happy', source: '开心', sleeping: false,
      eyeOpenScale: tiredScale, sleepWeight: 0, persistentHeartEyes: false,
      microAllowed: true, allowTransientFace: true, emotionLocked: false,
    };
  }
  if (v <= -16) {
    return {
      look: 'sad', source: '低落', soft: 1, sleeping: false,
      eyeOpenScale: tiredScale, sleepWeight: 0, persistentHeartEyes: false,
      microAllowed: false, allowTransientFace: true, emotionLocked: false,
    };
  }
  const look = v >= 30 ? 'smile' : 'neutral';
  return {
    look, source: v >= 30 ? '心情不错' : '平静', sleeping: false,
    eyeOpenScale: tiredScale, sleepWeight: 0, persistentHeartEyes: false,
    microAllowed: true, allowTransientFace: true, emotionLocked: false,
  };
}

function resolveEmotionVisual(st, liveFace = '') {
  let visual;
  if (EMOTION_VISUALS_API && typeof EMOTION_VISUALS_API.resolve === 'function') {
    visual = EMOTION_VISUALS_API.resolve(st, {
      wasAsleep: Boolean(currentEmotionVisual && currentEmotionVisual.sleeping),
      externalFace: liveFace,
    });
  } else {
    visual = fallbackEmotionVisual(st, liveFace);
  }
  currentEmotionVisual = visual || fallbackEmotionVisual(st, liveFace);
  return currentEmotionVisual;
}

function pickLook(st, liveFace) {
  const q = new URLSearchParams(location.search);
  const debugLook = q.get('look');
  if (debugLook && LOOKS[debugLook]) {
    return {
      ...fallbackEmotionVisual(st, ''),
      look: debugLook,
      source: '调试表情',
      sleeping: false,
      persistentHeartEyes: debugLook === 'heart',
    };
  }
  return resolveEmotionVisual(st, liveFace);
}

// 爱心眼是一次性的心动反应，不属于“开心”的常驻表情。
// 触发后只覆盖约两秒，之后明确归零，避免情绪还在开心时被每帧重新点亮。
const HEART_EYES = { startedAt: 0, until: 0, duration: 2200 };

function heartEyeWanted(st) {
  if (currentEmotionVisual && currentEmotionVisual.persistentHeartEyes) return true;
  if (currentEmotionVisual && currentEmotionVisual.emotionExpired) return false;
  const text = [
    st && st.emo,
    st && st.mood_line,
    st && st.body,
  ].filter(Boolean).join(' ');
  return /心动|心跳|心口.{0,8}(软|热)|被撩/.test(text);
}

function startHeartEyes(now, duration = 2200) {
  const at = Number.isFinite(Number(now)) ? Number(now) : performance.now();
  HEART_EYES.startedAt = at;
  HEART_EYES.duration = clamp(Number(duration) || 2200, 1200, 3200);
  HEART_EYES.until = at + HEART_EYES.duration;
}

function heartEyePose(now, persistent = false) {
  if (persistent) {
    return {
      active: true,
      'key4': 1,
      'Param135': Math.sin(now / 430) * 0.075 +
        Math.sin(now / 970 + 1.3) * 0.025,
    };
  }
  if (!(now >= HEART_EYES.startedAt && now < HEART_EYES.until)) {
    return { active: false, 'key4': 0, 'Param135': 0 };
  }
  const p = clamp((now - HEART_EYES.startedAt) / HEART_EYES.duration, 0, 1);
  const bobFade = smoothStep(clamp((1 - p) / 0.18, 0, 1));
  return {
    active: true,
    'key4': 1,
    'Param135': Math.sin(p * Math.PI * 5.5) * 0.075 * bobFade,
  };
}

function applyHeartEyes(want, now, persistent = false) {
  const heart = heartEyePose(now, persistent);
  want['key4'] = heart['key4'];
  want['Param135'] = heart['Param135'];
  return heart;
}

function maybeStartHeartEyes(script, now) {
  // 聊天 cue 只负责触发动作；爱心眼是否出现由当前情绪状态决定，
  // 不能让一个临时“开心”表情绕过情绪系统。
  if (!script || !heartEyeWanted(lastState)) return false;
  startHeartEyes(now, 2200);
  return true;
}

// ---------- 表演层：六轴 + 光标 + 说话 → 每帧参数 ----------
// 原则：眼睛先到；头用轻微欠阻尼弹簧再落住；身体和裙摆更慢地跟着。
// 这样看起来是「先看，再转头，身体和饰物有惯性」，而不是整个人一起被推开。
const POSE = { cur: {}, vel: {} };
// 模型下半身没有完整吃 PositionX / LeanInput 的物理链，单独做一套慢半拍的
// 骨盆和腿部弹簧。裙摆另外用轻量布料链生成惯性、重力和层间滞后。
const LOWER = { cur: {}, vel: {} };
const SKIRT_CLOTH = new SkirtCloth.SkirtCloth();
const SKIRT_CLOTH_PARAM_KEYS = new Set(SkirtCloth.HORIZONTAL_PARAM_KEYS);
const CURSOR = {
  x: 0,
  y: 0,
  lastT: 0,
  speed: 0,
  burstAt: -10000,
  burstEnergy: 0,
  cooldownUntil: 0,
};
let mouseNX = 0, mouseNY = 0;                      // 窗口内鼠标（-1..1）
let cursorNX = 0, cursorNY = 0, cursorInside = false, cursorSeen = false;   // 全局光标
let liveFrame = null;
window.addEventListener('error', (e) => { console.log('[pet] ERROR', e.message, '@', e.lineno); });
const BLINK = { next: 1400, t: -1, start: 0, queue: 0 };
const SAC = { next: 900, x: 0, y: 0 };
// 微表情独立于情绪表情和点式表演：它只做很小的眉、眼、嘴角变化，
// 因此戴眼镜、歪头、转头等动作发生时仍能继续存在。
const MICRO_FACE = {
  next: 3200,
  active: null,
  start: 0,
  duration: 0,
  last: '',
  recent: [],
};
// “直接互动”和“用户仍在用电脑”分开计算。后者只说明有人活动，
// 不代表她必须一直盯着鼠标；这样长时间工作时她也能保留自己的节奏。
const LIFE_STARTED_AT = performance.now();
const ENGAGEMENT = {
  startedAt: LIFE_STARTED_AT,
  lastPointerAt: LIFE_STARTED_AT - 60000,
  lastFastAt: LIFE_STARTED_AT - 60000,
  lastTouchAt: LIFE_STARTED_AT - 60000,
  lastTalkAt: LIFE_STARTED_AT - 60000,
  lastDragAt: LIFE_STARTED_AT - 60000,
  lastDirectAt: LIFE_STARTED_AT,
};
const ATTENTION = {
  mode: 'screen',
  next: 1400,
  seekUntil: 0,
  lastX: 0,
  lastY: 0,
  eyeX: 0,
  eyeY: 0,
  headYaw: 0,
  headPitch: 0,
  headRoll: 0,
  bodyX: 0,
  tiltStart: 0,
  tiltUntil: 0,
  tiltSign: 1,
  tiltAmount: 0,
  nextTilt: 900,
  modeSide: 1,
  targetYaw: 0,
  arcStart: -10000,
  arcFrom: 0,
  arcTo: 0,
  arcDuration: 420,
  arcDip: 0,
  arcRoll: 0,
  arcActive: false,
  nextArc: 0,
  response: 0,
};
const INPUT_KEYS = new Set([
  'AngleX', 'AngleY', 'AngleZ',
  'PositionX', 'PositionY', 'PositionZ',
  'LeanInput', 'ParamBreath',
]);
// 电脑屏幕上的桌宠尺寸较小，俯仰需要比真人角度更夸张才读得出来。
// 所有抬头/低头来源在汇总后统一放大，避免鼠标跟随和自主动作的比例被改乱。
const HEAD_PITCH_GAIN = 2.35;
const HEAD_PITCH_LIMIT = 28;
// AngleZ 只是控制器输入，实际转动整颗头的是物理输出 ParamAngleZ。
// 桌宠尺寸较小，最终头骨侧倾要比控制器再放大，否则只会看到头发轻晃。
const HEAD_ROLL_OUTPUT_GAIN = 1.46;
const HEAD_ROLL_OUTPUT_LIMIT = 32;
// 身体层单独放大。头已经足够灵活，继续抬高全局倍率只会让头显得过冲；
// 真正缺的是胸腔、骨盆和腿根在视线变化时的可读幅度。
const BODY_MOTION_GAIN = 1.58;
// 同一个头部朝向同时带动胸腔、骨盆和腿根。胸腔紧跟、骨盆更慢，
// 幅度逐级收小；这样转头时不会只剩一颗头单独旋转。
const HEAD_BODY_MAP = {
  chest: { yaw: 16.5, pitch: 12, roll: 15.8, omega: 4.75, damping: 0.78 },
  // 视线转过去时，胸腔顺从方向，骨盆只做一点反向配重；
  // 这不是平衡木式的大幅反扭，只让身体重心看起来落在地上。
  hip: { yaw: -4.2, pitch: 5.2, roll: -8.2, omega: 3.45, damping: 0.8 },
};
const LOOK_COUPLING = {
  chestX: 6.2,
  chestZ: 12.4,
  hipX: -8,
  hipZ: -9.8,
};

function computeLookCoupling(headYaw, attentionX) {
  const turn = clamp(Number(headYaw) / 35, -1, 1);
  const cursor = clamp(Number(attentionX) / 3.7, -1, 1);
  // 鼠标和头部同向时叠成一条清楚的视线链；两者互相拉扯时允许抵消。
  const side = clamp(cursor * 0.68 + turn * 0.58, -1, 1);
  return {
    side,
    chestX: side * LOOK_COUPLING.chestX,
    chestZ: side * LOOK_COUPLING.chestZ,
    hipX: side * LOOK_COUPLING.hipX,
    hipZ: side * LOOK_COUPLING.hipZ,
  };
}

function pelvisSkirtDrive(hipX, hipZ) {
  return Number(hipZ) * 1.08 + Number(hipX) * 0.2;
}

const PERF = {
  next: 4200,
  active: null,
  start: 0,
  recentPoints: [],
  restore: null,
  exitSent: false,
};
// 大幅常驻动作独立于小动作和点式表演。它是一层短时的姿态脉冲：
// 可以和眼镜、表情等点式动作叠在一起，但不会取代原来正在发生的小动作。
const AMBIENT_BIG = {
  next: 5600,
  active: null,
  start: 0,
  duration: 0,
  dir: 1,
  last: '',
  recent: [],
};
// 模型自带 idle 必须一直在底层跑。Pixi 这版 Live2D 的 motion() 会先
// stopAllMotions()，所以待机和手势各自用一个 CubismMotionManager：
// idle(1) 永不断，表演/情绪(2/3)和触摸反应(4)写在上层，结束后自然露出待机。
const MODEL_MOTIONS = {
  idleManager: null,
  actionManager: null,
  idleMotion: null,
  motions: Object.create(null),
  idleGroup: 'idle',
  dt: 1 / 60,
  ready: false,
  activeGroup: '',
  armHold: null,
  armHoldFrozen: false,
};
const TOUCH = {
  active: null,
  start: 0,
  exitAt: 0,
  exitGroup: '',
  exitSent: false,
  lastRegion: '',
  face: '',
};
// Clothes4 是皮套自带的鞋子显隐参数：0=穿鞋，1=裸足。
// 这里保留独立状态，避免 idle / 表情写入参数后把用户刚切好的鞋子状态覆盖。
const FOOTWEAR = {
  shoesOn: true,
  current: 0,
  target: 0,
  lastNow: 0,
  action: null,
  queuedShoesOn: null,
};
const PET_DRAG = {
  active: false,
  region: 'body',
  lift: 0,
  liftVel: 0,
  vx: 0,
  vy: 0,
  lastScreenX: 0,
  lastScreenY: 0,
};
const GESTURE = {
  next: 2600,
  active: null,
  start: 0,
  duration: 0,
  dir: 1,
  last: '',
  lastFamily: '',
  recent: [],
  motionExitSent: false,
  motionHoldAtMs: 0,
  motionHoldCaptured: false,
  lastPose: null,
  release: null,
};
// 轻量动作导演：随机待机仍然各自运行，但当一个多步骤行为开始时，
// 导演会暂时压住其它随机入口，只让当前步骤和它的显式 cue 推进。
const MOTION_DIRECTOR = {
  episode: null,
  stepIndex: -1,
  stepStart: 0,
  stepEnd: 0,
  waitUntil: 0,
  kind: '',
  actionId: '',
  next: performance.now() + 9000,
  last: '',
  recent: [],
  dir: 1,
  randomHoldUntil: 0,
};
const ARM_KEYS = [
  'Movement1', 'Movement2', 'Movement3',
  'Param36', 'Param39', 'Param40', 'Param41', 'Param42', 'Param43',
  'Param56', 'Param57', 'Param59', 'Param60', 'Param61', 'Param62',
];

// 每段表演是一组连续关键帧。头部、眼睛、胸腔和表情会叠加在情绪姿态上，
// 而不是把当前情绪整个覆盖掉；头发、耳朵和尾巴继续由物理自然带起来。
const SHOW_ZERO = () => ({
  yaw: 0, pitch: 0, roll: 0,
  eyeX: 0, eyeY: 0, focus: 0,
  bodyX: 0, bodyY: 0, bodyZ: 0,
  bodyPX: 0, bodyPY: 0, bodyPZ: 0, lean: 0,
  eyeLScale: 1, eyeRScale: 1,
  mouthOpen: 0, mouthForm: 0, eyeSmile: 0,
  ...TRANSIENT_FACE_ZERO,
});

// 所有关键帧动作共用同一档幅度。眼睛开合是从 1 开始的倍率，必须围绕 1
// 放大偏离量，不能把“正常睁开”的 1 也一起放大。
const ACTION_AMPLITUDE = 1.38;
// 表演轨道里的身体位移和倾身再给一层专属倍率，避免只有头在表演。
const BODY_TRACK_GAIN = 1.42;
// 微表情本身很轻，单独提高一点强度，避免被整体动作幅度淹没。
const MICRO_FACE_ACTION_GAIN = 1.22;
// 大幅待机和聊天触发的 Live2D cue 原本就直接写角度，单独补统一幅度。
const AMBIENT_BIG_ACTION_GAIN = 1.08;
const LIVE2D_CUE_ACTION_GAIN = 1.12;
const BODY_TRACK_KEYS = new Set([
  'bodyX', 'bodyY', 'bodyZ',
  'bodyPX', 'bodyPY', 'bodyPZ',
  'lean',
]);
// Live2D 原生物理负责时序，这里只放大 physics3 已经算好的发丝输出。
// 前发最显眼，所以增益最高；侧发次之；后发只做轻量增强，避免整颗头
// 像被风箱吹着。每次 core.update 前读取的是本帧物理结果，下一帧会由
// save/loadParameters 恢复，因此不会逐帧累乘。
const HAIR_PHYSICS_GAIN_GROUPS = Object.freeze([
  {
    gain: 1.85,
    ids: Object.freeze([
      'FrontHairX1', 'FrontHairX2', 'FrontHairX3', 'FrontHairX4',
      'FrontHairY1', 'FrontHairY2', 'FrontHairY3', 'FrontHairY4',
    ]),
  },
  {
    gain: 1.62,
    ids: Object.freeze([
      'SideHairX1', 'SideHairX2', 'SideHairX3', 'SideHairX4',
      'SideHairY1', 'SideHairY2', 'SideHairY3', 'SideHairY4',
      'SideHairLX1', 'SideHairLX2', 'SideHairLX3', 'SideHairLBS',
      'SideHairRX1', 'SideHairRX2', 'SideHairRX3', 'SideHairRBS',
    ]),
  },
  {
    gain: 1.43,
    ids: Object.freeze([
      'LateHairZ',
      'LateHairX1', 'LateHairX2', 'LateHairX3', 'LateHairX4', 'LateHairX5',
      'LateHairY1', 'LateHairY2', 'LateHairY3', 'LateHairY4', 'LateHairY5',
      'LateSideHairX1', 'LateSideHairX2', 'LateSideHairX3',
      'LateSideHairX4', 'LateSideHairX5',
      'LateSideHairY1', 'LateSideHairY2', 'LateSideHairY3',
      'LateSideHairY4', 'LateSideHairY5',
      'ShortPonytailX1', 'ShortPonytailX2', 'ShortPonytailXBS',
      'ShortPonytailXBS2', 'ShortPonytailY', 'ShortPonytailY2',
      'ShortPonytailYBS', 'ShortPonytailYBS2',
    ]),
  },
]);

const SHOWS = [
  {
    id: 'glance', label: '左右看看', duration: 3100, focus: 0.62,
    tier: 'frequent',
    tracks: {
      yaw: [[0, 0], [0.18, -7], [0.48, 9], [0.72, -3], [1, 0]],
      pitch: [[0, 0], [0.22, 2.5], [0.56, -2], [1, 0]],
      roll: [[0, 0], [0.18, 3], [0.48, -7], [0.72, 2], [1, 0]],
      eyeX: [[0, 0], [0.15, -0.62], [0.45, 0.72], [0.72, -0.18], [1, 0]],
      eyeY: [[0, 0], [0.22, 0.16], [0.56, -0.1], [1, 0]],
    },
  },
  {
    id: 'nod', label: '认真点头', duration: 2850, tier: 'common',
    tracks: {
      pitch: [[0, 0], [0.12, 6], [0.25, -2], [0.4, 7],
              [0.53, -1.5], [0.68, 4], [0.82, -0.5], [1, 0]],
      bodyY: [[0, 0], [0.13, 1.6], [0.28, -0.5], [0.42, 1.8],
              [0.58, -0.3], [0.72, 1], [1, 0]],
      bodyPY: [[0, 0], [0.13, 0.8], [0.28, -0.3], [0.42, 0.9],
               [0.58, -0.2], [0.72, 0.5], [1, 0]],
      eyeY: [[0, 0], [0.16, -0.12], [0.41, -0.14], [0.7, -0.08], [1, 0]],
      mouthForm: [[0, 0], [0.28, 0.12], [0.74, 0.08], [1, 0]],
    },
  },
  {
    id: 'tilt', label: '好奇歪头', duration: 3400, focus: 0.38,
    tier: 'frequent',
    tracks: {
      yaw: [[0, 0], [0.2, -5], [0.52, 4], [0.78, 1], [1, 0]],
      pitch: [[0, 0], [0.2, -2], [0.5, 2], [1, 0]],
      roll: [[0, 0], [0.16, 3], [0.34, -17], [0.68, -13], [0.86, 3], [1, 0]],
      eyeX: [[0, 0], [0.18, -0.22], [0.42, 0.18], [1, 0]],
      eyeY: [[0, 0], [0.2, 0.25], [0.58, 0.18], [1, 0]],
      bodyX: [[0, 0], [0.24, -1.8], [0.58, 1.2], [1, 0]],
      bodyZ: [[0, 0], [0.3, -2.4], [0.72, -1.4], [1, 0]],
      mouthOpen: [[0, 0], [0.3, 0.06], [0.7, 0.03], [1, 0]],
    },
  },
  {
    id: 'lean', label: '轻轻凑近', duration: 3600, focus: 0.3, tier: 'common',
    tracks: {
      yaw: [[0, 0], [0.18, 5], [0.38, 13], [0.68, 11], [0.84, 2], [1, 0]],
      pitch: [[0, 0], [0.2, 1.5], [0.42, 5], [0.7, 4], [1, 0]],
      roll: [[0, 0], [0.24, -4], [0.62, -5.5], [0.84, 2], [1, 0]],
      bodyX: [[0, 0], [0.2, -2], [0.42, -5.2], [0.68, -4.2], [1, 0]],
      bodyY: [[0, 0], [0.25, 2.6], [0.68, 2], [1, 0]],
      bodyZ: [[0, 0], [0.28, -2.2], [0.7, -1.8], [1, 0]],
      bodyPX: [[0, 0], [0.2, -1.5], [0.42, -5], [0.68, -4], [1, 0]],
      bodyPZ: [[0, 0], [0.2, -1], [0.42, -4.8], [0.68, -4], [1, 0]],
      lean: [[0, 0], [0.22, 1.2], [0.44, 4.8], [0.7, 4], [1, 0]],
      eyeX: [[0, 0], [0.2, 0.28], [0.52, 0.2], [1, 0]],
      eyeY: [[0, 0], [0.28, 0.12], [0.7, 0.06], [1, 0]],
      mouthForm: [[0, 0], [0.32, 0.13], [0.72, 0.1], [1, 0]],
    },
  },
  {
    id: 'happy', label: '开心晃两下', duration: 3600, tier: 'common',
    tracks: {
      pitch: [[0, 0], [0.12, -2], [0.25, 4], [0.39, -3],
              [0.53, 5], [0.68, -1.5], [0.84, 2], [1, 0]],
      roll: [[0, 0], [0.15, 3], [0.3, -5], [0.47, 4],
             [0.64, -4], [0.82, 2], [1, 0]],
      bodyX: [[0, 0], [0.16, 2.8], [0.32, -3.2], [0.5, 2.7],
              [0.68, -2.3], [0.86, 1], [1, 0]],
      bodyY: [[0, 0], [0.13, -1.2], [0.27, 1.6], [0.42, -0.9],
              [0.57, 1.5], [0.74, -0.4], [1, 0]],
      bodyPX: [[0, 0], [0.16, 3.2], [0.32, -3.6], [0.5, 3],
               [0.68, -2.7], [0.86, 1.2], [1, 0]],
      bodyPY: [[0, 0], [0.13, -0.8], [0.27, 1.2], [0.42, -0.6],
               [0.57, 1], [0.74, -0.2], [1, 0]],
      eyeY: [[0, 0], [0.2, 0.08], [0.55, 0.08], [1, 0]],
      mouthForm: [[0, 0], [0.18, 0.28], [0.74, 0.22], [1, 0]],
      mouthOpen: [[0, 0], [0.2, 0.08], [0.5, 0.12], [0.78, 0.06], [1, 0]],
      eyeSmile: [[0, 0], [0.18, 0.18], [0.74, 0.2], [1, 0]],
    },
  },
  {
    id: 'shy', label: '害羞别开脸', duration: 3950, focus: 0.82,
    tier: 'expressive',
    tracks: {
      yaw: [[0, 0], [0.16, -5], [0.38, -16], [0.7, -14], [0.86, -4], [1, 0]],
      pitch: [[0, 0], [0.26, 4], [0.62, 5], [0.84, 1], [1, 0]],
      roll: [[0, 0], [0.2, 3], [0.42, 8], [0.7, 6], [1, 0]],
      eyeX: [[0, 0], [0.17, -0.16], [0.4, -0.74], [0.7, -0.66], [1, 0]],
      eyeY: [[0, 0], [0.3, 0.26], [0.7, 0.3], [1, 0]],
      bodyX: [[0, 0], [0.24, -2], [0.48, -4], [0.74, -3.2], [1, 0]],
      bodyZ: [[0, 0], [0.3, 2.8], [0.72, 2.4], [1, 0]],
      bodyPX: [[0, 0], [0.24, -1.5], [0.48, -3.2], [0.74, -2.6], [1, 0]],
      eyeLScale: [[0, 1], [0.26, 0.78], [0.72, 0.82], [1, 1]],
      eyeRScale: [[0, 1], [0.26, 0.78], [0.72, 0.82], [1, 1]],
      mouthForm: [[0, 0], [0.28, 0.16], [0.72, 0.12], [1, 0]],
    },
  },
  {
    id: 'recoil', label: '惊讶一缩', duration: 2500, tier: 'expressive',
    tracks: {
      yaw: [[0, 0], [0.08, -3], [0.18, -8], [0.44, -4], [0.75, 1], [1, 0]],
      pitch: [[0, 0], [0.08, -4], [0.2, -7], [0.52, -2], [1, 0]],
      roll: [[0, 0], [0.09, -3], [0.22, 4], [0.5, -1], [1, 0]],
      bodyX: [[0, 0], [0.1, 2.2], [0.24, 4], [0.5, 1], [1, 0]],
      eyeY: [[0, 0], [0.12, 0.28], [0.48, 0.18], [1, 0]],
      mouthOpen: [[0, 0], [0.11, 0.24], [0.35, 0.16], [0.7, 0.02], [1, 0]],
      eyeLScale: [[0, 1], [0.1, 1.08], [0.45, 1.04], [1, 1]],
      eyeRScale: [[0, 1], [0.1, 1.08], [0.45, 1.04], [1, 1]],
    },
  },
  {
    id: 'turn', label: '回头看一眼', duration: 4000, focus: 0.52,
    tier: 'frequent',
    tracks: {
      yaw: [[0, 0], [0.17, -7], [0.42, 24], [0.68, 20], [0.84, 5], [1, 0]],
      pitch: [[0, 0], [0.25, -1], [0.5, 2], [0.78, 1], [1, 0]],
      roll: [[0, 0], [0.2, 2], [0.44, -8], [0.7, -6], [1, 0]],
      eyeX: [[0, 0], [0.2, 0.12], [0.46, 0.82], [0.7, 0.68], [1, 0]],
      bodyX: [[0, 0], [0.24, 1.2], [0.5, -4], [0.72, -3], [1, 0]],
      bodyZ: [[0, 0], [0.3, -1.8], [0.64, -2.3], [1, 0]],
      bodyPX: [[0, 0], [0.24, 2], [0.5, 5.2], [0.72, 4.2], [1, 0]],
      bodyPZ: [[0, 0], [0.3, -1], [0.64, -2.8], [1, 0]],
    },
  },
  {
    id: 'sway', label: '裙摆轻轻摇', duration: 4300, focus: 0.18, tier: 'common',
    tracks: {
      yaw: [[0, 0], [0.18, -3], [0.34, 2], [0.54, -1.5], [0.76, 1], [1, 0]],
      roll: [[0, 0], [0.14, 4], [0.31, -5.5], [0.5, 4.5],
             [0.69, -3.5], [0.86, 1.5], [1, 0]],
      bodyPX: [[0, 0], [0.14, 5.5], [0.32, -6.2], [0.51, 5.4],
               [0.69, -4.2], [0.86, 1.6], [1, 0]],
      bodyPY: [[0, 0], [0.14, -0.5], [0.31, 1.2], [0.5, -0.3],
               [0.69, 0.9], [0.86, -0.2], [1, 0]],
      bodyPZ: [[0, 0], [0.18, 1.8], [0.4, -2], [0.62, 1.4], [0.84, -0.6], [1, 0]],
      bodyZ: [[0, 0], [0.14, -1.8], [0.34, 2.2], [0.54, -1.8], [0.76, 0.8], [1, 0]],
      eyeY: [[0, 0], [0.28, -0.1], [0.7, -0.06], [1, 0]],
    },
  },
  {
    id: 'wave', label: '抬手挥挥', duration: 3900, tier: 'common',
    motion: { entry: 'raise2', exit: 'raise' }, armWave: true,
    tracks: {
      yaw: [[0, 0], [0.2, 4], [0.5, 7], [0.78, 4], [1, 0]],
      pitch: [[0, 0], [0.2, -1], [0.52, -2], [1, 0]],
      roll: [[0, 0], [0.2, -2], [0.52, -5], [0.78, -3], [1, 0]],
      bodyX: [[0, 0], [0.24, -1.5], [0.58, -2.2], [1, 0]],
      eyeX: [[0, 0], [0.2, 0.28], [0.62, 0.24], [1, 0]],
      mouthForm: [[0, 0], [0.24, 0.22], [0.72, 0.18], [1, 0]],
      mouthOpen: [[0, 0], [0.26, 0.05], [0.66, 0.04], [1, 0]],
      eyeSmile: [[0, 0], [0.22, 0.14], [0.74, 0.12], [1, 0]],
    },
  },
  {
    id: 'chest', label: '手放胸前', duration: 3700, tier: 'expressive',
    motion: { entry: 'raise', exit: 'raise2' },
    tracks: {
      yaw: [[0, 0], [0.22, -4], [0.55, -7], [0.82, -2], [1, 0]],
      pitch: [[0, 0], [0.24, 2], [0.58, 3], [1, 0]],
      roll: [[0, 0], [0.22, 3], [0.58, 5], [0.82, 2], [1, 0]],
      eyeX: [[0, 0], [0.22, -0.2], [0.62, -0.28], [1, 0]],
      eyeY: [[0, 0], [0.26, 0.14], [0.7, 0.1], [1, 0]],
      mouthForm: [[0, 0], [0.25, 0.16], [0.72, 0.12], [1, 0]],
      eyeSmile: [[0, 0], [0.28, 0.1], [0.7, 0.1], [1, 0]],
    },
  },
  {
    id: 'finger', label: '竖一下食指', duration: 3450, tier: 'expressive',
    motion: { entry: 'finger', exit: 'fingerBack' },
    tracks: {
      yaw: [[0, 0], [0.2, 5], [0.48, 10], [0.75, 6], [1, 0]],
      pitch: [[0, 0], [0.2, -1], [0.5, -2], [1, 0]],
      roll: [[0, 0], [0.25, -3], [0.55, -5], [1, 0]],
      eyeX: [[0, 0], [0.24, 0.28], [0.65, 0.24], [1, 0]],
      eyeY: [[0, 0], [0.3, -0.08], [0.7, -0.06], [1, 0]],
      mouthForm: [[0, 0], [0.24, 0.18], [0.7, 0.15], [1, 0]],
    },
  },
  {
    id: 'grass', label: '叼一会儿草叶', duration: 4600, tier: 'expressive',
    motion: { entry: 'grass', exit: 'grassBack' },
    tracks: {
      yaw: [[0, 0], [0.2, -3], [0.48, -6], [0.72, -4], [1, 0]],
      pitch: [[0, 0], [0.25, 1], [0.56, 3], [0.8, 2], [1, 0]],
      roll: [[0, 0], [0.24, 2], [0.6, 5], [1, 0]],
      eyeX: [[0, 0], [0.22, 0.18], [0.6, 0.3], [1, 0]],
      mouthOpen: [[0, 0], [0.2, 0.05], [0.72, 0.04], [1, 0]],
    },
  },
  {
    id: 'explore_home', label: '看看这个新家', duration: 5600,
    focus: 0.56, family: 'curious', tier: 'frequent',
    tracks: {
      yaw: [[0, 0], [0.12, -4], [0.28, -17], [0.48, -13],
            [0.66, 14], [0.82, 10], [1, 0]],
      pitch: [[0, 0], [0.1, -3], [0.3, 1.5], [0.56, -2.5],
              [0.78, 2], [1, 0]],
      roll: [[0, 0], [0.14, 4], [0.29, 11], [0.47, 7],
             [0.66, -10], [0.84, -4], [1, 0]],
      eyeX: [[0, 0], [0.1, -0.68], [0.3, -0.56], [0.55, 0.7],
             [0.78, 0.36], [1, 0]],
      eyeY: [[0, 0], [0.18, 0.2], [0.42, -0.12], [0.7, 0.16], [1, 0]],
      bodyX: [[0, 0], [0.2, -2.6], [0.5, 1.2], [0.76, 3], [1, 0]],
      bodyPX: [[0, 0], [0.2, -2.2], [0.5, 0.8], [0.76, 2.5], [1, 0]],
      bodyZ: [[0, 0], [0.26, -1.5], [0.62, 1.8], [1, 0]],
      ParamBrowLY: [[0, 0], [0.2, 0.18], [0.78, 0.12], [1, 0]],
      ParamBrowRY: [[0, 0], [0.2, 0.18], [0.78, 0.12], [1, 0]],
      mouthOpen: [[0, 0], [0.24, 0.04], [0.66, 0.035], [1, 0]],
    },
  },
  {
    id: 'monocle_inspect', label: '单片眼镜认真观察', duration: 4700,
    focus: 0.74, family: 'curious', tier: 'rare', rare: true, neutralFaceOnly: true,
    tracks: {
      yaw: [[0, 0], [0.14, 5], [0.34, 13], [0.7, 9], [1, 0]],
      pitch: [[0, 0], [0.16, -4], [0.38, -7], [0.72, -3], [1, 0]],
      roll: [[0, 0], [0.16, -3], [0.34, -10], [0.68, -7], [1, 0]],
      eyeX: [[0, 0], [0.2, 0.42], [0.46, 0.68], [0.72, 0.24], [1, 0]],
      eyeY: [[0, 0], [0.18, -0.18], [0.5, -0.3], [0.74, -0.12], [1, 0]],
      bodyX: [[0, 0], [0.24, -2], [0.58, -3.2], [1, 0]],
      bodyPZ: [[0, 0], [0.2, -2.5], [0.56, -4.2], [0.82, -1], [1, 0]],
      lean: [[0, 0], [0.22, 1.5], [0.56, 3.1], [0.82, 0.8], [1, 0]],
      key12: [[0, 0], [0.12, 1], [0.8, 1], [0.96, 0], [1, 0]],
      ParamBrowLY: [[0, 0], [0.2, -0.22], [0.7, -0.16], [1, 0]],
      ParamBrowRY: [[0, 0], [0.2, 0.2], [0.7, 0.14], [1, 0]],
      REyeSquint: [[0, 0], [0.22, 0.18], [0.72, 0.12], [1, 0]],
    },
  },
  {
    id: 'glasses_proud', label: '推一下黑框眼镜', duration: 3900,
    focus: 0.48, family: 'silly', tier: 'rare', rare: true, neutralFaceOnly: true,
    motion: { entry: 'raise', exit: 'raise2' },
    tracks: {
      yaw: [[0, 0], [0.18, -3], [0.46, -7], [0.76, -4], [1, 0]],
      pitch: [[0, 0], [0.18, 2], [0.54, 4.5], [1, 0]],
      roll: [[0, 0], [0.2, 3], [0.52, 7], [0.8, 3], [1, 0]],
      bodyX: [[0, 0], [0.24, -1], [0.58, -1.8], [1, 0]],
      eyeX: [[0, 0], [0.24, -0.26], [0.66, -0.2], [1, 0]],
      key11: [[0, 0], [0.12, 1], [0.82, 1], [0.96, 0], [1, 0]],
      ParamBrowLY: [[0, 0], [0.24, -0.16], [0.76, -0.12], [1, 0]],
      ParamBrowRY: [[0, 0], [0.24, -0.16], [0.76, -0.12], [1, 0]],
      mouthForm: [[0, 0], [0.24, 0.28], [0.74, 0.2], [1, 0]],
    },
  },
  {
    id: 'pot_helmet', label: '把钢盆扣在头上', duration: 4100,
    focus: 0.32, family: 'silly', tier: 'rare', rare: true, neutralFaceOnly: true,
    tracks: {
      yaw: [[0, 0], [0.14, -5], [0.32, 7], [0.52, -6], [0.72, 4], [1, 0]],
      pitch: [[0, 0], [0.12, -5], [0.3, 3], [0.52, -2], [0.76, 1], [1, 0]],
      roll: [[0, 0], [0.16, -5], [0.34, 8], [0.56, -7], [0.78, 3], [1, 0]],
      bodyPX: [[0, 0], [0.2, 1.8], [0.42, -2.3], [0.64, 1.8], [0.84, -0.8], [1, 0]],
      key10: [[0, 0], [0.1, 1], [0.84, 1], [0.96, 0], [1, 0]],
      mouthOpen: [[0, 0], [0.28, 0.1], [0.72, 0.07], [1, 0]],
      eyeSmile: [[0, 0], [0.26, 0.16], [0.76, 0.14], [1, 0]],
    },
  },
  {
    id: 'rabbit_giggle', label: '兔牙偷笑', duration: 3300,
    focus: 0.34, family: 'playful', tier: 'expressive', neutralFaceOnly: true,
    tracks: {
      yaw: [[0, 0], [0.16, -3], [0.36, 4], [0.6, -2], [1, 0]],
      pitch: [[0, 0], [0.14, -2], [0.3, 2.5], [0.48, -1.8], [0.7, 1.5], [1, 0]],
      roll: [[0, 0], [0.16, 5], [0.36, -7], [0.58, 5], [0.8, -2], [1, 0]],
      eyeY: [[0, 0], [0.2, 0.18], [0.72, 0.15], [1, 0]],
      key9: [[0, 0], [0.12, 1], [0.82, 1], [0.96, 0], [1, 0]],
      eyeSmile: [[0, 0], [0.18, 0.22], [0.76, 0.2], [1, 0]],
      mouthForm: [[0, 0], [0.18, 0.3], [0.76, 0.24], [1, 0]],
    },
  },
  {
    id: 'wink', label: '眨一只眼放电', duration: 2700,
    focus: 0.46, family: 'playful', tier: 'expressive', neutralFaceOnly: true,
    tracks: {
      yaw: [[0, 0], [0.2, 5], [0.54, 8], [0.8, 3], [1, 0]],
      pitch: [[0, 0], [0.24, 2], [0.6, 1], [1, 0]],
      roll: [[0, 0], [0.16, -4], [0.4, -11], [0.72, -7], [1, 0]],
      eyeLScale: [[0, 1], [0.12, 0.08], [0.34, 0.08], [0.52, 1], [1, 1]],
      eyeRScale: [[0, 1], [0.16, 1.04], [0.58, 1.02], [1, 1]],
      eyeSmile: [[0, 0], [0.2, 0.18], [0.78, 0.15], [1, 0]],
    },
  },
  {
    id: 'circle_eyes', label: '忽然有点看晕了', duration: 2900,
    focus: 0.58, family: 'funny', tier: 'rare', rare: true, neutralFaceOnly: true,
    tracks: {
      yaw: [[0, 0], [0.18, -5], [0.46, 6], [0.72, -3], [1, 0]],
      pitch: [[0, 0], [0.16, 2], [0.5, -2], [0.8, 1], [1, 0]],
      roll: [[0, 0], [0.16, 4], [0.4, -8], [0.62, 7], [0.82, -3], [1, 0]],
      key3: [[0, 0], [0.1, 1], [0.82, 1], [0.96, 0], [1, 0]],
      AniEyerolling: [[0, 0], [0.12, 1], [0.84, 1], [0.96, 0], [1, 0]],
      mouthOpen: [[0, 0], [0.3, 0.08], [0.74, 0.04], [1, 0]],
    },
  },
  {
    id: 'doze_off', label: '困得打个小盹', duration: 13200,
    focus: 0.08, family: 'sleepy', tier: 'rare', rare: true,
    motion: { entry: 'off' },
    tracks: {
      pitch: [[0, 0], [0.2, -1.5], [0.65, -2.2], [0.88, -0.5], [1, 0]],
      roll: [[0, 0], [0.18, 1.5], [0.48, 4.5], [0.78, 3], [1, 0]],
      eyeSmile: [[0, 0], [0.36, 0.05], [0.76, 0.08], [1, 0]],
      mouthForm: [[0, 0], [0.3, 0.08], [0.78, 0.05], [1, 0]],
    },
  },
];

// ---------- 情绪小模型动作脚本 ----------
// 这条通道只做表现层动作。脚本是通用 Agent cue，不参与任务决策；
// 渲染端仍保留全部自主待机、物理和鼠标运动，这里只按时间叠加短动作。
const LIVE2D_FACE_LOOKS = {
  '平静': 'neutral',
  '微笑': 'smile',
  '开心': 'happy',
  '生气': 'angry',
  '哭': 'cry',
  '难过': 'sad',
  '发晕': 'dizzy',
  '得意': 'smug',
  '害羞': 'blush',
  '紧张': 'sweat',
  '发愣': 'blank',
};
const LIVE2D_SIZE_GAIN = { '小': 0.72, '中': 1, '大': 1.34 };
const LIVE2D_PACE_SCALE = { '慢': 1.22, '自然': 1, '快': 0.78 };
const LIVE2D_CUES = {
  '低头': {
    duration: 1450, focus: 0.58,
    tracks: {
      pitch: [[0, 0], [0.22, -5], [0.52, -9], [0.82, -4], [1, 0]],
      eyeY: [[0, 0], [0.24, -0.12], [0.68, -0.18], [1, 0]],
      bodyY: [[0, 0], [0.3, -0.5], [0.72, -0.35], [1, 0]],
    },
  },
  '抬头': {
    duration: 1500, focus: 0.58,
    tracks: {
      pitch: [[0, 0], [0.2, 5], [0.54, 9], [0.82, 4], [1, 0]],
      eyeY: [[0, 0], [0.26, 0.16], [0.68, 0.22], [1, 0]],
      bodyY: [[0, 0], [0.3, 0.45], [0.72, 0.3], [1, 0]],
    },
  },
  '点头': {
    duration: 1250, focus: 0.52,
    tracks: {
      pitch: [[0, 0], [0.18, -6], [0.36, 1.5], [0.58, -5.2], [0.78, 0.8], [1, 0]],
      eyeY: [[0, 0], [0.22, -0.1], [0.62, -0.08], [1, 0]],
      bodyY: [[0, 0], [0.2, -0.35], [0.58, -0.22], [1, 0]],
    },
  },
  '摇头': {
    duration: 1400, focus: 0.62,
    tracks: {
      yaw: [[0, 0], [0.18, -8], [0.42, 9], [0.66, -7], [0.84, 3], [1, 0]],
      roll: [[0, 0], [0.2, 2.5], [0.46, -3.2], [0.72, 2], [1, 0]],
      eyeX: [[0, 0], [0.2, -0.28], [0.46, 0.32], [0.72, -0.22], [1, 0]],
    },
  },
  '歪头左': {
    duration: 1650, focus: 0.56,
    tracks: {
      yaw: [[0, 0], [0.2, -3], [0.48, -6], [0.82, -2], [1, 0]],
      pitch: [[0, 0], [0.16, -2.2], [0.5, -0.8], [1, 0]],
      roll: [[0, 0], [0.18, 3], [0.42, 12], [0.76, 8], [1, 0]],
      eyeX: [[0, 0], [0.25, -0.22], [0.7, -0.16], [1, 0]],
    },
  },
  '歪头右': {
    duration: 1650, focus: 0.56,
    tracks: {
      yaw: [[0, 0], [0.2, 3], [0.48, 6], [0.82, 2], [1, 0]],
      pitch: [[0, 0], [0.16, -2.2], [0.5, -0.8], [1, 0]],
      roll: [[0, 0], [0.18, -3], [0.42, -12], [0.76, -8], [1, 0]],
      eyeX: [[0, 0], [0.25, 0.22], [0.7, 0.16], [1, 0]],
    },
  },
  '看左': {
    duration: 1150, focus: 0.72,
    tracks: {
      yaw: [[0, 0], [0.18, -4], [0.45, -9], [0.76, -5], [1, 0]],
      pitch: [[0, 0], [0.16, -1.5], [0.5, 0.4], [1, 0]],
      roll: [[0, 0], [0.2, 2], [0.52, 4.2], [1, 0]],
      eyeX: [[0, 0], [0.15, -0.38], [0.46, -0.72], [0.78, -0.42], [1, 0]],
      eyeY: [[0, 0], [0.24, -0.06], [0.62, 0.04], [1, 0]],
    },
  },
  '看右': {
    duration: 1150, focus: 0.72,
    tracks: {
      yaw: [[0, 0], [0.18, 4], [0.45, 9], [0.76, 5], [1, 0]],
      pitch: [[0, 0], [0.16, -1.5], [0.5, 0.4], [1, 0]],
      roll: [[0, 0], [0.2, -2], [0.52, -4.2], [1, 0]],
      eyeX: [[0, 0], [0.15, 0.38], [0.46, 0.72], [0.78, 0.42], [1, 0]],
      eyeY: [[0, 0], [0.24, -0.06], [0.62, 0.04], [1, 0]],
    },
  },
  '看屏幕': {
    duration: 1200, focus: 0.46,
    tracks: {
      yaw: [[0, 0], [0.24, 1.8], [0.68, 1.2], [1, 0]],
      pitch: [[0, 0], [0.22, -1.2], [0.72, -0.6], [1, 0]],
      roll: [[0, 0], [0.25, -1.6], [0.72, -1], [1, 0]],
      eyeX: [[0, 0], [0.2, 0.08], [0.72, 0.04], [1, 0]],
      eyeY: [[0, 0], [0.24, 0.05], [0.72, 0.02], [1, 0]],
    },
  },
  '看鼠标': {
    duration: 900, focus: 0.7,
    tracks: {
      pitch: [[0, 0], [0.22, -1.5], [0.7, -0.8], [1, 0]],
      roll: [[0, 0], [0.28, 1.5], [0.7, 0.8], [1, 0]],
    },
  },
  '闭眼': {
    duration: 820, focus: 0.3,
    tracks: {
      eyeLScale: [[0, 1], [0.2, 0.08], [0.68, 0.05], [1, 1]],
      eyeRScale: [[0, 1], [0.2, 0.08], [0.68, 0.05], [1, 1]],
      pitch: [[0, 0], [0.25, -1.2], [0.65, -0.8], [1, 0]],
    },
  },
  '眨眼': {
    duration: 420, focus: 0.18,
    tracks: {
      pitch: [[0, 0], [0.3, -0.5], [0.72, 0.2], [1, 0]],
    },
  },
  '笑': {
    duration: 1350, focus: 0.32,
    tracks: {
      yaw: [[0, 0], [0.25, 2], [0.68, 1], [1, 0]],
      roll: [[0, 0], [0.24, -2.5], [0.72, -1.5], [1, 0]],
      eyeSmile: [[0, 0], [0.2, 0.18], [0.72, 0.2], [1, 0]],
      mouthForm: [[0, 0], [0.2, 0.2], [0.72, 0.16], [1, 0]],
      mouthOpen: [[0, 0], [0.26, 0.05], [0.66, 0.03], [1, 0]],
    },
  },
  '害羞': {
    duration: 1900, focus: 0.68,
    tracks: {
      yaw: [[0, 0], [0.2, -4], [0.42, -10], [0.76, -7], [1, 0]],
      pitch: [[0, 0], [0.2, -3], [0.52, -6], [0.82, -2], [1, 0]],
      roll: [[0, 0], [0.2, 3], [0.48, 9], [0.8, 5], [1, 0]],
      eyeX: [[0, 0], [0.24, -0.36], [0.62, -0.5], [1, 0]],
      eyeY: [[0, 0], [0.24, -0.16], [0.68, -0.22], [1, 0]],
      bodyX: [[0, 0], [0.26, -1.2], [0.72, -1.8], [1, 0]],
      eyeSmile: [[0, 0], [0.32, 0.08], [0.72, 0.1], [1, 0]],
      mouthForm: [[0, 0], [0.3, 0.12], [0.72, 0.1], [1, 0]],
    },
  },
  '惊讶': {
    duration: 1050, focus: 0.55,
    tracks: {
      pitch: [[0, 0], [0.14, 6], [0.34, 8], [0.66, 3], [1, 0]],
      yaw: [[0, 0], [0.18, -2], [0.46, 1], [1, 0]],
      roll: [[0, 0], [0.18, 2.5], [0.48, -1], [1, 0]],
      bodyY: [[0, 0], [0.16, 1], [0.4, -0.4], [1, 0]],
      bodyZ: [[0, 0], [0.16, 2.4], [0.48, 1], [1, 0]],
      eyeLScale: [[0, 1], [0.14, 1.1], [0.52, 1.04], [1, 1]],
      eyeRScale: [[0, 1], [0.14, 1.1], [0.52, 1.04], [1, 1]],
      mouthOpen: [[0, 0], [0.14, 0.2], [0.44, 0.13], [0.8, 0.02], [1, 0]],
    },
  },
  '放松': {
    duration: 1750, focus: 0.3,
    tracks: {
      pitch: [[0, 0], [0.3, 1.8], [0.7, 1.2], [1, 0]],
      roll: [[0, 0], [0.3, -1.5], [0.72, -1], [1, 0]],
      bodyY: [[0, 0], [0.32, -0.7], [0.74, -0.4], [1, 0]],
      bodyZ: [[0, 0], [0.32, -0.6], [0.74, -0.3], [1, 0]],
      mouthForm: [[0, 0], [0.34, 0.1], [0.76, 0.08], [1, 0]],
    },
  },
  '凑近': {
    duration: 1900, focus: 0.46,
    tracks: {
      yaw: [[0, 0], [0.22, 3], [0.48, 6], [0.78, 3], [1, 0]],
      pitch: [[0, 0], [0.22, 1.2], [0.5, 3], [1, 0]],
      bodyY: [[0, 0], [0.25, 1], [0.7, 0.7], [1, 0]],
      bodyPZ: [[0, 0], [0.22, -1.2], [0.48, -3.6], [0.76, -2.6], [1, 0]],
      lean: [[0, 0], [0.25, 1], [0.52, 3], [0.78, 2], [1, 0]],
    },
  },
  '退开': {
    duration: 1700, focus: 0.5,
    tracks: {
      yaw: [[0, 0], [0.2, -2], [0.5, -5], [0.8, -2], [1, 0]],
      pitch: [[0, 0], [0.2, 2], [0.5, 4], [0.8, 2], [1, 0]],
      bodyPZ: [[0, 0], [0.2, 1], [0.5, 3.2], [0.8, 2.2], [1, 0]],
      lean: [[0, 0], [0.22, -1], [0.54, -2.8], [0.8, -1.8], [1, 0]],
      bodyX: [[0, 0], [0.24, 0.8], [0.62, 1.5], [1, 0]],
    },
  },
  '左重心': {
    duration: 1450,
    tracks: {
      bodyX: [[0, 0], [0.2, -1.5], [0.52, -3], [0.8, -1.8], [1, 0]],
      bodyPX: [[0, 0], [0.2, -1.4], [0.52, -3], [0.8, -1.5], [1, 0]],
      roll: [[0, 0], [0.22, 1.5], [0.58, 2.8], [1, 0]],
    },
  },
  '右重心': {
    duration: 1450,
    tracks: {
      bodyX: [[0, 0], [0.2, 1.5], [0.52, 3], [0.8, 1.8], [1, 0]],
      bodyPX: [[0, 0], [0.2, 1.4], [0.52, 3], [0.8, 1.5], [1, 0]],
      roll: [[0, 0], [0.22, -1.5], [0.58, -2.8], [1, 0]],
    },
  },
  '前倾': {
    duration: 1650, focus: 0.35,
    tracks: {
      pitch: [[0, 0], [0.22, -1.5], [0.52, -3.2], [0.82, -1.5], [1, 0]],
      bodyPZ: [[0, 0], [0.22, -1], [0.52, -2.7], [0.82, -1.8], [1, 0]],
      lean: [[0, 0], [0.22, 1.2], [0.54, 3.4], [0.82, 2], [1, 0]],
    },
  },
  '后仰': {
    duration: 1650, focus: 0.35,
    tracks: {
      pitch: [[0, 0], [0.22, 1.2], [0.54, 3], [0.82, 1.4], [1, 0]],
      bodyPZ: [[0, 0], [0.22, 0.8], [0.54, 2.2], [0.82, 1.4], [1, 0]],
      lean: [[0, 0], [0.22, -1], [0.54, -2.8], [0.82, -1.6], [1, 0]],
    },
  },
  '晃身': {
    duration: 1750,
    tracks: {
      bodyX: [[0, 0], [0.14, 2.4], [0.3, -2.6], [0.48, 2.1], [0.66, -1.7], [0.82, 0.8], [1, 0]],
      bodyPX: [[0, 0], [0.14, 2.2], [0.3, -2.8], [0.48, 2.4], [0.66, -1.8], [0.82, 0.7], [1, 0]],
      roll: [[0, 0], [0.15, -2], [0.32, 2.5], [0.5, -2], [0.68, 1.5], [1, 0]],
    },
  },
  '裙摆': {
    duration: 2100,
    tracks: {
      bodyPX: [[0, 0], [0.12, 4.2], [0.28, -4.8], [0.46, 3.8], [0.64, -3.1], [0.82, 1.2], [1, 0]],
      bodyZ: [[0, 0], [0.16, -1.4], [0.34, 1.9], [0.54, -1.6], [0.74, 0.9], [1, 0]],
      bodyPZ: [[0, 0], [0.2, 1], [0.45, -1.3], [0.7, 1], [1, 0]],
    },
  },
};
const LIVE2D = {
  active: null,
  next: null,
  instances: [],
  seen: [],
  maxSeen: 64,
};
try {
  const saved = JSON.parse(localStorage.getItem('pet.live2d.seen.v1') || '[]');
  if (Array.isArray(saved)) LIVE2D.seen = saved.slice(-LIVE2D.maxSeen).map(String);
} catch (e) {}

// 自主行为不用一直“等大表演”。这些短动作会自己插在呼吸、眨眼和视线游走之间，
// 让鼠标只成为偶尔获得注意的东西。mirror 动作每次随机左右，避免像循环播放。
const LONG_PERFORMANCE_IDLES = window.FishPetPerformances &&
  typeof window.FishPetPerformances.rendererIdles === 'function'
  ? window.FishPetPerformances.rendererIdles()
  : [];
const IDLES = [
  {
    id: 'arc_look', duration: 2300, mirror: true, tier: 'frequent', layer: 'continuous', weight: 1,
    tracks: {
      yaw: [[0, 0], [0.14, 0], [0.28, -8], [0.62, -6.5], [0.84, 1.2], [1, 0]],
      pitch: [[0, 0], [0.12, -2.8], [0.3, -1.2], [0.66, 0.5], [1, 0]],
      roll: [[0, 0], [0.2, 2.2], [0.38, 4.8], [0.72, 2.4], [1, 0]],
      eyeX: [[0, 0], [0.12, -0.18], [0.27, -0.62], [0.66, -0.48], [1, 0]],
      eyeY: [[0, 0], [0.12, -0.1], [0.4, 0.08], [1, 0]],
    },
  },
  {
    id: 'screen_scan', duration: 2800, mirror: true, tier: 'frequent', layer: 'continuous', weight: 1,
    tracks: {
      eyeX: [[0, 0], [0.1, -0.58], [0.28, -0.5], [0.42, 0.64],
             [0.58, 0.56], [0.7, 0.18], [0.82, -0.2], [1, 0]],
      eyeY: [[0, 0], [0.18, 0.1], [0.42, -0.07], [0.68, 0.06], [1, 0]],
      yaw: [[0, 0], [0.12, -0.6], [0.32, -5.6], [0.56, -4.4],
            [0.76, 4], [0.88, 2.2], [1, 0]],
      pitch: [[0, 0], [0.2, -1.3], [0.48, -0.7], [0.72, 0.8], [0.88, 0.3], [1, 0]],
      roll: [[0, 0], [0.14, 0.8], [0.34, 4.2], [0.56, 3.4],
             [0.76, -3], [0.88, -1.6], [1, 0]],
      bodyX: [[0, 0], [0.18, -0.2], [0.38, -1.2], [0.62, -0.9],
              [0.82, 0.8], [0.92, 0.4], [1, 0]],
    },
  },
  {
    id: 'think', duration: 2800, tier: 'common', layer: 'continuous', weight: 1,
    tracks: {
      eyeX: [[0, 0], [0.22, 0.3], [0.62, 0.38], [0.84, 0.12], [1, 0]],
      eyeY: [[0, 0], [0.24, 0.31], [0.68, 0.28], [1, 0]],
      yaw: [[0, 0], [0.26, 3.2], [0.7, 4.2], [1, 0]],
      pitch: [[0, 0], [0.3, 1.8], [0.7, 1.2], [1, 0]],
      roll: [[0, 0], [0.26, -3.8], [0.72, -4.8], [1, 0]],
      bodyX: [[0, 0], [0.3, -1.1], [0.72, -1.4], [1, 0]],
    },
  },
  {
    id: 'daydream', duration: 3300, mirror: true, tier: 'common', layer: 'continuous', weight: 1,
    tracks: {
      eyeX: [[0, 0], [0.22, -0.2], [0.7, -0.16], [1, 0]],
      eyeY: [[0, 0], [0.22, 0.4], [0.72, 0.34], [1, 0]],
      yaw: [[0, 0], [0.24, -2], [0.72, -3], [1, 0]],
      pitch: [[0, 0], [0.24, 2.7], [0.72, 2], [1, 0]],
      roll: [[0, 0], [0.25, 2.6], [0.7, 4], [1, 0]],
    },
  },
  {
    id: 'shy', duration: 2700, mirror: true, tier: 'expressive', layer: 'point', weight: 1,
    family: 'cute', neutralFaceOnly: true,
    tracks: {
      yaw: [[0, 0], [0.2, -3], [0.42, -8], [0.76, -5], [1, 0]],
      pitch: [[0, 0], [0.18, -1.5], [0.46, -4.8], [0.78, -2.5], [1, 0]],
      roll: [[0, 0], [0.2, 2.5], [0.52, 5.2], [0.8, 2], [1, 0]],
      eyeX: [[0, 0], [0.2, -0.28], [0.52, -0.46], [1, 0]],
      eyeY: [[0, 0], [0.2, -0.18], [0.52, -0.34], [1, 0]],
      bodyX: [[0, 0], [0.24, -1.2], [0.58, -2], [1, 0]],
      key7: [[0, 0], [0.18, 1], [0.76, 1], [0.94, 0], [1, 0]],
      ParamBrowLY: [[0, 0], [0.22, 0.16], [0.72, 0.12], [1, 0]],
      ParamBrowRY: [[0, 0], [0.22, 0.16], [0.72, 0.12], [1, 0]],
    },
  },
  {
    id: 'weight_shift', duration: 2400, mirror: true, tier: 'common', layer: 'continuous', weight: 1,
    tracks: {
      bodyX: [[0, 0], [0.18, 2.4], [0.52, 3.1], [0.8, 0.8], [1, 0]],
      roll: [[0, 0], [0.18, -2], [0.52, -3.5], [0.82, 1], [1, 0]],
      yaw: [[0, 0], [0.25, 1.2], [0.58, -1.2], [1, 0]],
      eyeX: [[0, 0], [0.2, 0.14], [0.56, -0.12], [1, 0]],
    },
  },
  {
    id: 'breath_bob', duration: 1800, tier: 'common', layer: 'continuous', weight: 1,
    tracks: {
      bodyY: [[0, 0], [0.16, 0.8], [0.34, -0.45], [0.52, 0.7], [0.72, -0.25], [1, 0]],
      bodyZ: [[0, 0], [0.24, 0.35], [0.54, -0.25], [0.8, 0.15], [1, 0]],
      pitch: [[0, 0], [0.18, 1.2], [0.38, -0.7], [0.62, 1], [1, 0]],
      roll: [[0, 0], [0.2, -1], [0.46, 1.3], [0.74, -0.7], [1, 0]],
    },
  },
  {
    id: 'slow_return', duration: 3000, mirror: true, tier: 'frequent', layer: 'continuous', weight: 1,
    tracks: {
      yaw: [[0, 0], [0.18, -2], [0.42, -7.5], [0.68, -6], [1, 0]],
      pitch: [[0, 0], [0.16, -1.2], [0.44, -2.4], [0.74, 1], [1, 0]],
      roll: [[0, 0], [0.22, 1.5], [0.52, 3.2], [1, 0]],
      eyeX: [[0, 0], [0.12, -0.62], [0.5, -0.36], [0.78, 0.12], [1, 0]],
      eyeY: [[0, 0], [0.18, -0.1], [0.62, 0.12], [1, 0]],
    },
  },
  {
    id: 'happy_sway', duration: 2600, mirror: true, tier: 'common', layer: 'continuous', weight: 1,
    tracks: {
      bodyX: [[0, 0], [0.16, 2.1], [0.34, -2.2], [0.54, 1.8], [0.74, -1], [1, 0]],
      roll: [[0, 0], [0.16, -2.5], [0.34, 3.2], [0.54, -2.4], [0.78, 1], [1, 0]],
      pitch: [[0, 0], [0.2, 1.2], [0.46, -1], [0.7, 0.8], [1, 0]],
      eyeY: [[0, 0], [0.2, 0.15], [0.7, 0.12], [1, 0]],
    },
  },
  {
    id: 'curious_tilt', duration: 3400, mirror: true, tier: 'frequent', layer: 'continuous', weight: 1,
    family: 'curious',
    tracks: {
      yaw: [[0, 0], [0.15, -2], [0.3, -6], [0.62, -5], [0.84, 1], [1, 0]],
      pitch: [[0, 0], [0.12, -3.8], [0.3, -1.2], [0.68, -1.8], [1, 0]],
      roll: [[0, 0], [0.14, 3], [0.3, 18.5], [0.64, 16], [0.84, 4], [1, 0]],
      eyeX: [[0, 0], [0.18, -0.18], [0.4, -0.32], [0.72, -0.2], [1, 0]],
      eyeY: [[0, 0], [0.16, 0.2], [0.62, 0.16], [1, 0]],
      bodyX: [[0, 0], [0.24, -1.4], [0.62, -2.2], [1, 0]],
      bodyZ: [[0, 0], [0.22, -1.1], [0.62, -1.7], [1, 0]],
      ParamBrowLY: [[0, 0], [0.18, 0.2], [0.7, 0.14], [1, 0]],
      ParamBrowRY: [[0, 0], [0.18, 0.12], [0.7, 0.1], [1, 0]],
      mouthOpen: [[0, 0], [0.24, 0.035], [0.66, 0.025], [1, 0]],
    },
  },
  {
    id: 'double_take', duration: 3700, mirror: true, tier: 'frequent', layer: 'continuous', weight: 1,
    family: 'curious',
    tracks: {
      yaw: [[0, 0], [0.09, -7], [0.2, -4], [0.34, -1],
            [0.55, -17], [0.74, -13], [0.9, -3], [1, 0]],
      pitch: [[0, 0], [0.15, -1], [0.38, 2.8], [0.62, -2.2], [1, 0]],
      roll: [[0, 0], [0.12, 2], [0.34, -2], [0.58, 8], [0.78, 5], [1, 0]],
      eyeX: [[0, 0], [0.08, -0.2], [0.28, -0.42], [0.48, 0.12],
             [0.62, -0.7], [0.82, -0.48], [1, 0]],
      eyeY: [[0, 0], [0.2, 0.06], [0.5, 0.22], [0.78, 0.1], [1, 0]],
      bodyX: [[0, 0], [0.28, -0.8], [0.62, -2.8], [0.84, -1], [1, 0]],
      bodyPX: [[0, 0], [0.3, -1.1], [0.65, -2.2], [1, 0]],
      ParamBrowLY: [[0, 0], [0.45, 0.24], [0.8, 0.12], [1, 0]],
      ParamBrowRY: [[0, 0], [0.45, 0.24], [0.8, 0.12], [1, 0]],
    },
  },
  {
    id: 'corner_inspect', duration: 3200, mirror: true, tier: 'frequent', layer: 'continuous', weight: 1,
    family: 'curious',
    tracks: {
      yaw: [[0, 0], [0.14, -4], [0.34, -12], [0.7, -10], [0.9, -2], [1, 0]],
      pitch: [[0, 0], [0.18, -2], [0.4, -5], [0.74, -3.5], [1, 0]],
      roll: [[0, 0], [0.2, 2], [0.42, 7], [0.74, 5], [1, 0]],
      eyeX: [[0, 0], [0.12, -0.52], [0.34, -0.76], [0.72, -0.62], [1, 0]],
      eyeY: [[0, 0], [0.18, -0.2], [0.54, -0.32], [0.8, -0.12], [1, 0]],
      bodyX: [[0, 0], [0.26, -1.2], [0.66, -2], [1, 0]],
      bodyPZ: [[0, 0], [0.28, -1.2], [0.68, -2.2], [1, 0]],
    },
  },
  {
    id: 'listening_tilt', duration: 3000, mirror: true, tier: 'frequent', layer: 'continuous', weight: 1,
    family: 'curious',
    tracks: {
      yaw: [[0, 0], [0.2, 2], [0.46, 5], [0.76, 3], [1, 0]],
      pitch: [[0, 0], [0.18, 1], [0.42, 3.2], [0.72, 2], [1, 0]],
      roll: [[0, 0], [0.16, 4], [0.38, 18.5], [0.68, 16], [0.88, 3], [1, 0]],
      eyeX: [[0, 0], [0.24, 0.16], [0.7, 0.1], [1, 0]],
      eyeY: [[0, 0], [0.24, 0.18], [0.72, 0.12], [1, 0]],
      bodyZ: [[0, 0], [0.26, -1.3], [0.68, -2], [1, 0]],
      eyeSmile: [[0, 0], [0.28, 0.08], [0.74, 0.06], [1, 0]],
    },
  },
  {
    id: 'cheek_puff', duration: 2800, mirror: true, tier: 'expressive', layer: 'point', weight: 1,
    family: 'playful', neutralFaceOnly: true,
    tracks: {
      yaw: [[0, 0], [0.18, -2], [0.46, -5], [0.76, -2], [1, 0]],
      pitch: [[0, 0], [0.18, -2], [0.5, -3.6], [0.78, -1], [1, 0]],
      roll: [[0, 0], [0.2, 4], [0.48, 9], [0.8, 4], [1, 0]],
      eyeLScale: [[0, 1], [0.2, 0.86], [0.72, 0.9], [1, 1]],
      eyeRScale: [[0, 1], [0.2, 0.86], [0.72, 0.9], [1, 1]],
      key5: [[0, 0], [0.12, 1], [0.8, 1], [0.96, 0], [1, 0]],
      CheeckPuff: [[0, 0], [0.16, 0.7], [0.74, 0.58], [1, 0]],
      CheeckPuff2: [[0, 0], [0.22, 0.45], [0.74, 0.34], [1, 0]],
      CheeckPuffL: [[0, 0], [0.2, 0.25], [0.72, 0.18], [1, 0]],
      CheeckPuffR: [[0, 0], [0.2, 0.25], [0.72, 0.18], [1, 0]],
      Mouthpucker: [[0, 0], [0.2, 0.22], [0.7, 0.18], [1, 0]],
    },
  },
  {
    id: 'rabbit_tooth', duration: 2500, mirror: true, tier: 'expressive', layer: 'point', weight: 1,
    family: 'playful', neutralFaceOnly: true,
    tracks: {
      yaw: [[0, 0], [0.2, 3], [0.56, 6], [0.82, 2], [1, 0]],
      pitch: [[0, 0], [0.16, 2], [0.5, -1.5], [0.78, 1], [1, 0]],
      roll: [[0, 0], [0.18, -3], [0.46, -7], [0.76, -3], [1, 0]],
      key9: [[0, 0], [0.12, 1], [0.8, 1], [0.96, 0], [1, 0]],
      eyeSmile: [[0, 0], [0.16, 0.2], [0.78, 0.17], [1, 0]],
      mouthForm: [[0, 0], [0.18, 0.28], [0.76, 0.22], [1, 0]],
    },
  },
  {
    id: 'idle_wink', duration: 2200, mirror: true, tier: 'expressive', layer: 'point', weight: 1,
    family: 'playful', neutralFaceOnly: true,
    tracks: {
      yaw: [[0, 0], [0.18, 3], [0.5, 6], [0.8, 2], [1, 0]],
      pitch: [[0, 0], [0.2, 1.5], [0.58, 0.8], [1, 0]],
      roll: [[0, 0], [0.16, -3], [0.42, -9], [0.76, -5], [1, 0]],
      eyeLScale: [[0, 1], [0.12, 0.08], [0.32, 0.08], [0.52, 1], [1, 1]],
      eyeRScale: [[0, 1], [0.18, 1.04], [0.62, 1.02], [1, 1]],
      eyeSmile: [[0, 0], [0.2, 0.18], [0.78, 0.14], [1, 0]],
      Startwinkle: [[0, 0], [0.12, 1], [0.48, 1], [0.7, 0], [1, 0]],
    },
  },
  {
    id: 'tiny_blep', duration: 2200, mirror: true, tier: 'expressive', layer: 'point', weight: 1,
    family: 'playful', neutralFaceOnly: true,
    tracks: {
      yaw: [[0, 0], [0.22, -2], [0.58, 3], [1, 0]],
      pitch: [[0, 0], [0.2, -1], [0.52, 1.8], [0.8, 0.5], [1, 0]],
      roll: [[0, 0], [0.18, 4], [0.52, 8], [0.82, 2], [1, 0]],
      TongueOut: [[0, 0], [0.14, 0.42], [0.56, 0.36], [0.8, 0], [1, 0]],
      mouthOpen: [[0, 0], [0.12, 0.08], [0.56, 0.06], [0.8, 0], [1, 0]],
      eyeSmile: [[0, 0], [0.2, 0.12], [0.7, 0.1], [1, 0]],
    },
  },
  {
    id: 'smug_sideeye', duration: 3100, mirror: true, tier: 'expressive', layer: 'point', weight: 1,
    family: 'playful', neutralFaceOnly: true,
    tracks: {
      yaw: [[0, 0], [0.18, 2], [0.4, 5], [0.72, 4], [1, 0]],
      pitch: [[0, 0], [0.2, 1], [0.5, 2.2], [0.78, 1], [1, 0]],
      roll: [[0, 0], [0.2, -3], [0.46, -8], [0.76, -5], [1, 0]],
      eyeX: [[0, 0], [0.2, 0.5], [0.64, 0.62], [0.86, 0.18], [1, 0]],
      eyeY: [[0, 0], [0.24, -0.12], [0.7, -0.16], [1, 0]],
      key6: [[0, 0], [0.12, 1], [0.82, 1], [0.96, 0], [1, 0]],
      ParamBrowLY: [[0, 0], [0.22, -0.18], [0.74, -0.12], [1, 0]],
      ParamBrowRY: [[0, 0], [0.22, -0.18], [0.74, -0.12], [1, 0]],
    },
  },
  {
    id: 'nose_scrunch', duration: 2100, tier: 'expressive', layer: 'point', weight: 1,
    family: 'cute', neutralFaceOnly: true,
    tracks: {
      pitch: [[0, 0], [0.16, -1.8], [0.42, -3.4], [0.72, -1.2], [1, 0]],
      roll: [[0, 0], [0.2, 2], [0.5, 4.5], [0.8, 1], [1, 0]],
      NoseNeer: [[0, 0], [0.14, 0.36], [0.5, 0.3], [0.78, 0], [1, 0]],
      CheeckPuff: [[0, 0], [0.18, 0.22], [0.62, 0.16], [1, 0]],
      eyeLScale: [[0, 1], [0.18, 0.9], [0.64, 0.93], [1, 1]],
      eyeRScale: [[0, 1], [0.18, 0.9], [0.64, 0.93], [1, 1]],
    },
  },
  {
    id: 'sleepy_nod', duration: 3800, tier: 'common', layer: 'continuous', weight: 1, energy: 'low',
    family: 'sleepy', neutralFaceOnly: true,
    tracks: {
      pitch: [[0, 0], [0.18, -4], [0.34, -8], [0.48, -5],
              [0.62, 2], [0.78, -3], [1, 0]],
      roll: [[0, 0], [0.24, 2], [0.58, 5], [0.82, 1], [1, 0]],
      eyeLScale: [[0, 1], [0.16, 0.58], [0.56, 0.46], [0.75, 1], [1, 1]],
      eyeRScale: [[0, 1], [0.16, 0.58], [0.56, 0.46], [0.75, 1], [1, 1]],
      mouthOpen: [[0, 0], [0.28, 0.06], [0.6, 0.08], [1, 0]],
    },
  },
  {
    id: 'sleepy_stretch', duration: 4300, tier: 'expressive', layer: 'point', weight: 1, energy: 'low',
    family: 'sleepy', neutralFaceOnly: true,
    motion: { entry: 'raise2', exit: 'raise' },
    tracks: {
      pitch: [[0, 0], [0.18, 5], [0.42, 9], [0.68, 4], [1, 0]],
      roll: [[0, 0], [0.2, -3], [0.44, -7], [0.72, -2], [1, 0]],
      bodyY: [[0, 0], [0.18, 1.8], [0.46, 2.5], [0.72, 0.6], [1, 0]],
      bodyPY: [[0, 0], [0.18, 0.9], [0.46, 1.3], [0.72, 0.3], [1, 0]],
      eyeLScale: [[0, 1], [0.12, 0.16], [0.5, 0.2], [0.72, 1], [1, 1]],
      eyeRScale: [[0, 1], [0.12, 0.16], [0.5, 0.2], [0.72, 1], [1, 1]],
      mouthOpen: [[0, 0], [0.16, 0.34], [0.52, 0.26], [0.76, 0], [1, 0]],
    },
  },
  {
    id: 'happy_double_nod', duration: 2300, mirror: true, tier: 'expressive', layer: 'point', weight: 1,
    energy: 'high', family: 'playful', neutralFaceOnly: true,
    tracks: {
      pitch: [[0, 0], [0.12, 3], [0.24, -2], [0.38, 4], [0.52, -1], [0.7, 2], [1, 0]],
      yaw: [[0, 0], [0.2, -2], [0.48, 3], [0.76, 1], [1, 0]],
      roll: [[0, 0], [0.18, 2], [0.4, -4], [0.64, 3], [1, 0]],
      eyeSmile: [[0, 0], [0.16, 0.18], [0.72, 0.16], [1, 0]],
      mouthForm: [[0, 0], [0.18, 0.24], [0.74, 0.2], [1, 0]],
    },
  },
  {
    id: 'monocle_peek', duration: 3600, mirror: true, tier: 'rare', layer: 'point', weight: 1,
    family: 'rare', rare: true, neutralFaceOnly: true,
    tracks: {
      yaw: [[0, 0], [0.18, -3], [0.38, -9], [0.72, -6], [1, 0]],
      pitch: [[0, 0], [0.2, -2], [0.46, -4], [0.74, -1], [1, 0]],
      roll: [[0, 0], [0.18, 3], [0.42, 9], [0.74, 6], [1, 0]],
      eyeX: [[0, 0], [0.2, -0.25], [0.48, -0.5], [0.76, -0.28], [1, 0]],
      key12: [[0, 0], [0.12, 1], [0.82, 1], [0.96, 0], [1, 0]],
      ParamBrowLY: [[0, 0], [0.24, -0.18], [0.72, -0.12], [1, 0]],
      ParamBrowRY: [[0, 0], [0.24, 0.2], [0.72, 0.12], [1, 0]],
    },
  },
  {
    id: 'silly_glasses', duration: 3000, mirror: true, tier: 'rare', layer: 'point', weight: 1,
    family: 'rare', rare: true, neutralFaceOnly: true,
    tracks: {
      yaw: [[0, 0], [0.2, 3], [0.5, 7], [0.8, 2], [1, 0]],
      pitch: [[0, 0], [0.2, 1], [0.5, 2.5], [1, 0]],
      roll: [[0, 0], [0.18, -2], [0.46, -6], [0.76, -2], [1, 0]],
      bodyX: [[0, 0], [0.24, -1], [0.62, -1.8], [1, 0]],
      key11: [[0, 0], [0.12, 1], [0.84, 1], [0.96, 0], [1, 0]],
      ParamBrowLY: [[0, 0], [0.24, -0.15], [0.76, -0.1], [1, 0]],
      ParamBrowRY: [[0, 0], [0.24, -0.15], [0.76, -0.1], [1, 0]],
    },
  },
  {
    id: 'pot_curiosity', duration: 3300, mirror: true, tier: 'rare', layer: 'point', weight: 1,
    family: 'rare', rare: true, neutralFaceOnly: true,
    tracks: {
      yaw: [[0, 0], [0.18, -4], [0.46, 6], [0.72, -2], [1, 0]],
      pitch: [[0, 0], [0.16, -2], [0.42, 3], [0.7, -1], [1, 0]],
      roll: [[0, 0], [0.18, 4], [0.44, -7], [0.72, 3], [1, 0]],
      key10: [[0, 0], [0.12, 1], [0.84, 1], [0.96, 0], [1, 0]],
      mouthOpen: [[0, 0], [0.24, 0.08], [0.72, 0.05], [1, 0]],
    },
  },
  {
    id: 'confused_circles', duration: 2500, mirror: true, tier: 'rare', layer: 'point', weight: 1,
    family: 'funny', rare: true, neutralFaceOnly: true,
    tracks: {
      yaw: [[0, 0], [0.18, -4], [0.42, 5], [0.66, -3], [1, 0]],
      pitch: [[0, 0], [0.2, 1.5], [0.48, -2], [0.76, 1], [1, 0]],
      roll: [[0, 0], [0.18, 3], [0.42, -8], [0.68, 6], [0.86, -2], [1, 0]],
      key3: [[0, 0], [0.1, 1], [0.82, 1], [0.96, 0], [1, 0]],
      AniEyerolling: [[0, 0], [0.12, 1], [0.84, 1], [0.96, 0], [1, 0]],
    },
  },
  {
    id: 'loading_gag', duration: 2600, mirror: true, tier: 'rare', layer: 'point', weight: 1,
    family: 'rare', rare: true, neutralFaceOnly: true,
    tracks: {
      yaw: [[0, 0], [0.2, -3], [0.46, 2], [0.72, -1], [1, 0]],
      pitch: [[0, 0], [0.18, 2], [0.5, -1.2], [0.78, 0.6], [1, 0]],
      roll: [[0, 0], [0.16, 3], [0.34, -4], [0.52, 3], [0.7, -2], [1, 0]],
      key8: [[0, 0], [0.12, 1], [0.84, 1], [0.96, 0], [1, 0]],
      mouthOpen: [[0, 0], [0.28, 0.035], [0.72, 0.02], [1, 0]],
    },
  },
  {
    id: 'surprise_perk', duration: 1750, mirror: true, tier: 'expressive', layer: 'point', weight: 1,
    family: 'curious', neutralFaceOnly: true,
    tracks: {
      yaw: [[0, 0], [0.08, -2], [0.2, 3], [0.48, 2], [0.78, -1], [1, 0]],
      pitch: [[0, 0], [0.08, 5], [0.22, 2], [0.54, 1], [1, 0]],
      roll: [[0, 0], [0.08, -1], [0.24, 4], [0.56, 3], [1, 0]],
      bodyY: [[0, 0], [0.08, 0.7], [0.24, 0.3], [0.62, 0.1], [1, 0]],
      bodyPY: [[0, 0], [0.08, 0.35], [0.28, 0.12], [1, 0]],
      ShockL: [[0, 0], [0.08, 0.6], [0.32, 0.35], [0.68, 0], [1, 0]],
      ShockR: [[0, 0], [0.08, 0.6], [0.32, 0.35], [0.68, 0], [1, 0]],
      ParamBrowLY: [[0, 0], [0.08, 0.38], [0.5, 0.2], [1, 0]],
      ParamBrowRY: [[0, 0], [0.08, 0.38], [0.5, 0.2], [1, 0]],
      mouthOpen: [[0, 0], [0.1, 0.07], [0.42, 0.03], [1, 0]],
    },
  },
  {
    id: 'blush_glance', duration: 2900, mirror: true, tier: 'expressive', layer: 'point', weight: 1,
    family: 'cute', neutralFaceOnly: true,
    tracks: {
      yaw: [[0, 0], [0.16, -2], [0.38, -6], [0.7, -4], [0.88, 1], [1, 0]],
      pitch: [[0, 0], [0.18, -1.5], [0.48, -3], [0.78, -1], [1, 0]],
      roll: [[0, 0], [0.18, 2], [0.44, 8], [0.76, 5], [1, 0]],
      eyeX: [[0, 0], [0.18, 0.18], [0.48, 0.5], [0.76, 0.24], [1, 0]],
      eyeY: [[0, 0], [0.24, -0.12], [0.66, -0.08], [1, 0]],
      key7: [[0, 0], [0.16, 0.9], [0.72, 0.78], [0.92, 0], [1, 0]],
      eyeSmile: [[0, 0], [0.2, 0.08], [0.72, 0.06], [1, 0]],
      mouthForm: [[0, 0], [0.22, 0.13], [0.72, 0.1], [1, 0]],
    },
  },
  {
    id: 'ponder_brow', duration: 3300, mirror: true, tier: 'expressive', layer: 'point', weight: 1,
    family: 'curious',
    tracks: {
      yaw: [[0, 0], [0.16, 2], [0.42, 5], [0.74, 3], [1, 0]],
      pitch: [[0, 0], [0.18, 1.5], [0.5, 3], [0.78, 1.2], [1, 0]],
      roll: [[0, 0], [0.18, -2], [0.44, -6], [0.76, -3], [1, 0]],
      eyeX: [[0, 0], [0.18, 0.22], [0.5, 0.38], [0.8, 0.18], [1, 0]],
      eyeY: [[0, 0], [0.2, 0.23], [0.72, 0.2], [1, 0]],
      ParamBrowLY: [[0, 0], [0.18, 0.18], [0.7, 0.13], [1, 0]],
      ParamBrowRY: [[0, 0], [0.18, -0.08], [0.7, -0.05], [1, 0]],
      ParamBrowLAngle: [[0, 0], [0.2, 0.18], [0.72, 0.12], [1, 0]],
      ParamBrowRAngle: [[0, 0], [0.2, -0.12], [0.72, -0.08], [1, 0]],
      Mouthpucker: [[0, 0], [0.22, 0.16], [0.72, 0.12], [1, 0]],
    },
  },
  {
    id: 'blink_twice', duration: 850, tier: 'common', layer: 'point', weight: 1, blinkTwice: true,
    tracks: {
      pitch: [[0, 0], [0.3, -0.6], [0.7, 0.25], [1, 0]],
      eyeY: [[0, 0], [0.32, -0.08], [1, 0]],
    },
  },
  ...LONG_PERFORMANCE_IDLES,
];

// 自主动作统一按四个等级抽取。同档动作权重完全相同，避免“歪头很常见、
// 四处看却像隐藏动作”这种旧权重造成的失衡。
const ACTION_TIERS = Object.freeze({
  frequent: Object.freeze({ weight: 4, gapMin: 2000, gapMax: 3800 }),
  common: Object.freeze({ weight: 3, gapMin: 2800, gapMax: 5200 }),
  expressive: Object.freeze({ weight: 2, gapMin: 3400, gapMax: 6500 }),
  rare: Object.freeze({ weight: 1, gapMin: 8000, gapMax: 15500 }),
});

// 这三段不是模型自带 Motion，而是把皮套已有的骨盆、胸腔、头部和物理输入
// 程序化组合起来。这样没有动捕也能做出有预备、惯性、停留和回弹的完整姿态。
const BIG_IDLES = Object.freeze([
  Object.freeze({
    id: 'big_arc_turn',
    label: '收下巴转身',
    duration: 2150,
    tier: 'frequent',
    layer: 'continuous',
  }),
  Object.freeze({
    id: 'big_lean_peek',
    label: '凑近看看',
    duration: 3050,
    tier: 'common',
    layer: 'continuous',
    family: 'curious',
  }),
  Object.freeze({
    id: 'big_hip_wiggle',
    label: '得意扭一扭',
    duration: 2920,
    tier: 'expressive',
    layer: 'continuous',
    energy: 'high',
    family: 'playful',
  }),
]);

// 多步骤行为不是新动作，而是把已有动作按“发现 -> 反应 -> 停留 -> 收尾”
// 的顺序串起来。导演负责步骤间隔和防插队，动作本身仍复用现有轨道。
const BEHAVIOR_EPISODES = Object.freeze([
  Object.freeze({
    id: 'inspect_home',
    label: '巡视新家',
    steps: Object.freeze([
      'corner_inspect', 'screen_scan', 'big_lean_peek',
      'ponder_brow', 'slow_return',
    ]),
  }),
  Object.freeze({
    id: 'curious_visitor',
    label: '好奇地看看',
    steps: Object.freeze([
      'double_take', 'arc_look', 'big_arc_turn',
      'listening_tilt', 'slow_return',
    ]),
  }),
  Object.freeze({
    id: 'playful_break',
    label: '自己玩一下',
    steps: Object.freeze([
      'happy_sway', 'rabbit_tooth', 'big_hip_wiggle',
      'idle_wink', 'weight_shift',
    ]),
  }),
  Object.freeze({
    id: 'shy_moment',
    label: '偷偷害羞',
    steps: Object.freeze([
      'arc_look', 'shy', 'blush_glance', 'weight_shift',
    ]),
  }),
  Object.freeze({
    id: 'sleepy_ritual',
    label: '犯困小仪式',
    steps: Object.freeze([
      'daydream', 'sleepy_nod', 'sleepy_stretch', 'breath_bob',
    ]),
  }),
]);

function actionTier(action) {
  return ACTION_TIERS[action && action.tier] || ACTION_TIERS.common;
}

function actionTierWeight(action) {
  const fineTune = Math.max(0, Number((action && action.weight) ?? 1));
  return actionTier(action).weight * fineTune;
}

const CONTINUOUS_IDLES = IDLES.filter((action) => action.layer === 'continuous');
const POINT_IDLES = IDLES.filter((action) => action.layer === 'point');
const POINT_ACTIONS = Object.freeze([...SHOWS, ...POINT_IDLES]);

function findDirectorAction(id) {
  const wanted = String(id || '');
  if (!wanted) return null;
  const groups = [
    { kind: 'continuous', actions: CONTINUOUS_IDLES },
    { kind: 'point', actions: POINT_ACTIONS },
    { kind: 'big', actions: BIG_IDLES },
  ];
  for (const group of groups) {
    const action = group.actions.find((item) => item.id === wanted);
    if (action) return { kind: group.kind, action };
  }
  return null;
}

function idleBehaviorFallbackAction(command) {
  const family = String(command && command.label || '');
  const tracks = family.includes('重心')
    ? {
        bodyX: [[0, 0], [0.18, 1.8], [0.58, 2.4], [0.84, 0.7], [1, 0]],
        roll: [[0, 0], [0.2, -1.4], [0.58, -2.6], [0.84, 0.6], [1, 0]],
        eyeX: [[0, 0], [0.22, 0.12], [0.68, -0.1], [1, 0]],
      }
    : family.includes('想')
      ? {
          eyeX: [[0, 0], [0.2, 0.24], [0.7, 0.3], [1, 0]],
          eyeY: [[0, 0], [0.22, 0.22], [0.7, 0.18], [1, 0]],
          yaw: [[0, 0], [0.24, 2.2], [0.72, 3], [1, 0]],
          pitch: [[0, 0], [0.24, 1.4], [0.72, 1], [1, 0]],
          roll: [[0, 0], [0.24, -2.8], [0.72, -3.6], [1, 0]],
        }
      : family.includes('困')
        ? {
            pitch: [[0, 0], [0.24, -3.8], [0.52, -6.5], [0.76, -1.5], [1, 0]],
            roll: [[0, 0], [0.26, 1.2], [0.66, 3.4], [1, 0]],
            eyeLScale: [[0, 1], [0.22, 0.7], [0.64, 0.58], [0.82, 1], [1, 1]],
            eyeRScale: [[0, 1], [0.22, 0.7], [0.64, 0.58], [0.82, 1], [1, 1]],
          }
        : {
            yaw: [[0, 0], [0.18, 1.5], [0.48, 3.8], [0.76, 2.2], [1, 0]],
            pitch: [[0, 0], [0.18, -1], [0.5, 1.6], [0.78, 0.4], [1, 0]],
            roll: [[0, 0], [0.18, -1.8], [0.5, -4.2], [0.78, -2.4], [1, 0]],
            eyeX: [[0, 0], [0.2, 0.24], [0.62, 0.32], [0.84, 0.1], [1, 0]],
            eyeSmile: [[0, 0], [0.22, 0.06], [0.72, 0.05], [1, 0]],
          };
  return {
    id: command.renderId || command.actionId,
    label: command.label || command.actionId,
    duration: command.durationMs,
    focus: 0.1,
    tier: 'common',
    layer: 'continuous',
    family: 'fallback',
    tracks,
  };
}

function idleBehaviorRenderAction(command) {
  const ref = findDirectorAction(command.renderId);
  if (ref && ref.action) {
    return {
      kind: ref.kind,
      action: { ...ref.action, duration: command.durationMs, fixedDuration: true },
    };
  }
  return {
    kind: 'continuous',
    action: { ...idleBehaviorFallbackAction(command), fixedDuration: true },
  };
}

function stopScheduledIdleRender(now, renderId, reason) {
  const wanted = String(renderId || '');
  if (GESTURE.active && (!wanted || GESTURE.active.id === wanted)) {
    releaseIdleGesture(2);
    GESTURE.next = Math.max(GESTURE.next, now + 9000);
  }
  if (PERF.active && (!wanted || PERF.active.id === wanted)) {
    const action = PERF.active;
    if (action.motion && action.motion.exit && !PERF.exitSent) {
      playModelMotion(action.motion.exit, 3);
    }
    PERF.active = null;
    PERF.exitSent = true;
    PERF.next = Math.max(PERF.next, now + 9000);
  }
  if (AMBIENT_BIG.active &&
      (!wanted || AMBIENT_BIG.active.id === wanted)) {
    AMBIENT_BIG.active = null;
    AMBIENT_BIG.start = 0;
    AMBIENT_BIG.duration = 0;
    AMBIENT_BIG.next = Math.max(AMBIENT_BIG.next, now + 9000);
  }
  if (!wanted || idleBehaviorStartedRenderId === wanted) idleBehaviorStartedRenderId = '';
  console.log('[pet] behavior stop ' + (wanted || '-') + ' ' + (reason || ''));
}

function startScheduledIdleRender(command, now) {
  const resolved = idleBehaviorRenderAction(command);
  if (command.screen) {
    idleBehaviorStartedRenderId = '';
    return;
  }
  if (command.microExpression) {
    startMicroFaceEvent(now, command.microExpression);
  }
  idleBehaviorStartedRenderId = resolved.action.id;
  if (resolved.kind === 'continuous') {
    startIdleGesture(now, resolved.action, command.direction, 'behavior');
  } else if (resolved.kind === 'point') {
    startPerformance(resolved.action, now);
  } else if (resolved.kind === 'big') {
    startBigIdle(now, resolved.action, command.direction);
  }
  console.log('[pet] behavior start ' + command.actionId +
    ' -> ' + resolved.action.id + ' ' + Math.round(command.durationMs) + 'ms');
}

function idleBehaviorContext(now, talking) {
  const directIdle = Math.max(0, (now - ENGAGEMENT.lastDirectAt) / 1000);
  const emotionVisual = resolveEmotionVisual(lastState, '');
  const expressionAllowed = emotionVisual.allowIdle !== false &&
    ['neutral', 'smile', 'happy'].includes(emotionVisual.look);
  const mood = (lastState && lastState.mood) || {};
  const activityState = activitySnapshot
    ? String(activitySnapshot.state || '').toLowerCase()
    : '';
  const activityFresh = Boolean(
    activitySnapshot &&
    activitySnapshot.enabled !== false &&
    activitySnapshot.stale !== true
  );
  const activityIdle = activitySnapshot &&
    (activityState === 'idle' || activityState === 'active' || activityState === 'locked')
    ? Number(activitySnapshot.idleSec) || 0
    : 0;
  return {
    paused: document.hidden || document.visibilityState !== 'visible',
    hidden: document.hidden,
    sleeping: emotionVisual.sleeping === true,
    asleep: emotionVisual.sleeping === true,
    emotionLocked: emotionVisual.emotionLocked === true,
    emotionQuiet: emotionVisual.quiet === true,
    emotionLook: emotionVisual.look || 'neutral',
    energy: Number(mood.energy ?? 65),
    valence: Number(mood.valence ?? 0),
    clinginess: Number(mood.clinginess ?? mood.cling_adj ?? 0),
    talking: Boolean(talking),
    chatActive: AGENT_ACTIVE_PHASES.has(normalizePhase(chatPhase)),
    // 看板已移除，工作状态沿用聊天通道的 phase
    workActive: AGENT_ACTIVE_PHASES.has(normalizePhase(chatPhase)),
    externalBusy: Boolean(LIVE2D.active || LIVE2D.next || TOUCH.active),
    panelOpen: Boolean(panelEl && panelEl.classList.contains('on')),
    directInteractionIdleSec: directIdle,
    systemIdleSec: activityIdle,
    systemAway: activityFresh && activityState === 'locked',
    expressionAllowed,
    windowFocused,
  };
}

function idleBehaviorScreenLook(now) {
  const action = idleBehaviorFrame && idleBehaviorFrame.action;
  if (!action || !action.screen) return null;
  const elapsed = Math.max(0, now - action.startAt);
  const amount = IDLE_BEHAVIOR_API.screenObservationEnvelope(
    elapsed,
    action.endAt - action.startAt
  );
  return {
    amount,
    focus: amount * 0.98,
    eyeX: amount * 0.09,
    eyeY: amount * -0.055,
    yaw: amount * 1.35,
    pitch: amount * -1.05,
    roll: amount * -0.25,
    brow: amount * 0.08,
  };
}

function syncIdleBehavior(now, talking) {
  if (!idleBehaviorScheduler) {
    idleBehaviorFrame = null;
    idleBehaviorScreenPose = null;
    return null;
  }
  const next = idleBehaviorScheduler.update(now, idleBehaviorContext(now, talking));
  idleBehaviorFrame = next;
  for (const command of next.commands || []) {
    if (command.type === 'start') {
      startScheduledIdleRender(command, now);
    } else if (command.type === 'stop' || command.type === 'end') {
      stopScheduledIdleRender(now, command.renderId, command.reason || command.type);
    }
  }
  idleBehaviorScreenPose = idleBehaviorScreenLook(now);
  return next;
}

function motionDirectorOwnsIdle(now) {
  return !!MOTION_DIRECTOR.episode || Number(now) < MOTION_DIRECTOR.randomHoldUntil;
}

let lastFrameT = 0;

function tauFor(k) {
  let tau = 0.2;
  if (k.indexOf('ParamEyeBall') === 0 || k === 'ParamEyeLOpen' ||
      k === 'ParamEyeROpen' || k === 'EyeSmile') tau = 0.05;
  else if (k === 'AngleZ') tau = 0.255;
  else if (k === 'AngleY') tau = 0.19;
  else if (k === 'AngleX') tau = 0.215;
  else if (k.indexOf('Angle') === 0) tau = 0.2;
  else if (k.indexOf('Position') === 0 || k === 'LeanInput') tau = 0.34;
  else if (k === 'ParamMouthOpenY' || k === 'ParamMouthForm') tau = 0.08;
  else if (k === 'ParamBreath') tau = 0.65;

  // 鼠标越快，头部和重心越快追上目标；停下后 response 自然衰减，
  // 又回到慢半拍、有惯性的表演节奏。
  const response = clamp(Number(ATTENTION.response) || 0, 0, 1);
  if (k.indexOf('Angle') === 0 || k.indexOf('Position') === 0 || k === 'LeanInput') {
    tau *= 1 - response * 0.42;
  } else if (k.indexOf('ParamEyeBall') === 0) {
    tau *= 1 - response * 0.3;
  }
  return Math.max(0.025, tau);
}

function smoothPose(want, dt) {
  const out = {};
  const keys = new Set([...Object.keys(POSE.cur), ...Object.keys(want)]);
  for (const key of keys) {
    const to = (key in want) ? want[key] : 0;
    const from = (key in POSE.cur) ? POSE.cur[key] : to;
    // 头、身体输入用轻微欠阻尼的弹簧：转向时先带一下，再落住，尾巴和裙摆也会跟着惯性摆。
    if (key.indexOf('Angle') === 0 || key.indexOf('Position') === 0 || key === 'LeanInput') {
      const tau = tauFor(key);
      const omega = 1 / tau;
      const zeta = key.indexOf('Angle') === 0 ? 0.78 : 0.9;
      let x = from;
      let v = POSE.vel[key] || 0;
      const steps = Math.max(1, Math.ceil(dt / 0.016));
      const h = dt / steps;
      for (let i = 0; i < steps; i++) {
        const acc = (to - x) * omega * omega - v * 2 * zeta * omega;
        v += acc * h;
        x += v * h;
      }
      POSE.vel[key] = v;
      out[key] = x;
    } else {
      POSE.vel[key] = 0;
      const a = 1 - Math.exp(-dt / tauFor(key));
      out[key] = from + (to - from) * a;
    }
  }
  POSE.cur = out;
  return out;
}

function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }

function softSaturate(value, limit, knee = 0.84) {
  const n = Number(value) || 0;
  const cap = Math.max(0.0001, Math.abs(Number(limit) || 0));
  const kneeAt = cap * clamp(Number(knee) || 0.84, 0.2, 0.96);
  const magnitude = Math.abs(n);
  if (magnitude <= kneeAt) return n;
  const span = Math.max(0.0001, cap - kneeAt);
  return Math.sign(n) *
    (kneeAt + span * Math.tanh((magnitude - kneeAt) / span));
}

function smoothStep(p) {
  p = clamp(p, 0, 1);
  return p * p * (3 - 2 * p);
}

function noteEngagement(now, kind) {
  const at = Number.isFinite(Number(now)) ? Number(now) : performance.now();
  const event = String(kind || '');
  if (event === 'pointer') {
    ENGAGEMENT.lastPointerAt = at;
  } else if (event === 'fast-cursor') {
    ENGAGEMENT.lastPointerAt = at;
    ENGAGEMENT.lastFastAt = at;
    ENGAGEMENT.lastDirectAt = at;
  } else if (event === 'touch') {
    ENGAGEMENT.lastTouchAt = at;
    ENGAGEMENT.lastDirectAt = at;
  } else if (event === 'talk') {
    ENGAGEMENT.lastTalkAt = at;
    ENGAGEMENT.lastDirectAt = at;
  } else if (event === 'drag') {
    ENGAGEMENT.lastDragAt = at;
    ENGAGEMENT.lastDirectAt = at;
  }
  return engagementSnapshot(at);
}

function engagementSnapshot(now) {
  const at = Number.isFinite(Number(now)) ? Number(now) : performance.now();
  const directIdle = Math.max(0, (at - ENGAGEMENT.lastDirectAt) / 1000);
  const pointerIdle = Math.max(0, (at - ENGAGEMENT.lastPointerAt) / 1000);
  return {
    directIdle,
    pointerIdle,
    autonomy: smoothStep(clamp((directIdle - 12) / 34, 0, 1)),
    recentFast: Math.exp(-Math.max(0, at - ENGAGEMENT.lastFastAt) / 4200),
    recentTouch: Math.exp(-Math.max(0, at - ENGAGEMENT.lastTouchAt) / 5200),
  };
}

function attentionModeCandidates(now, st, mouseNear = false) {
  const state = st || {};
  const mood = state.mood || {};
  const energy = clamp(Number(mood.energy ?? 65), 0, 100) / 100;
  const lowEnergy = clamp((0.5 - energy) / 0.5, 0, 1);
  const context = engagementSnapshot(now);
  const alone = context.autonomy;
  const engaged = 1 - clamp(context.directIdle / 12, 0, 1);
  const candidates = [
    ['screen', 2.85 + engaged * 1.3 - alone * 1.15],
    ['think', 0.9 + alone * 1.9 + lowEnergy * 0.85],
    ['side', 1.15 + (1 - lowEnergy) * 0.55 + alone * 0.35],
    ['away', 0.75 + alone * 1.8],
    ['up', 0.65 + alone * 1.35 + lowEnergy * 0.45],
    ['soft', 0.9 + lowEnergy * 1.65 + context.recentTouch * 0.6],
    ['corner', 0.65 + alone * 1.95 + energy * 0.7],
    ['inspect', 0.7 + alone * 1.25 + (mouseNear ? 0.25 : 0)],
    ['listen', 0.62 + context.recentTouch * 2.5 + engaged * 0.45],
  ].map(([mode, weight]) => ({
    mode,
    weight: Math.max(0.08, weight),
  }));
  return candidates;
}

function chooseAttentionMode(now, st, mouseNear = false, roll = Math.random()) {
  const candidates = attentionModeCandidates(now, st, mouseNear);
  const total = candidates.reduce((sum, item) => sum + item.weight, 0);
  let pick = clamp(Number(roll) || 0, 0, 0.999999) * total;
  for (const item of candidates) {
    pick -= item.weight;
    if (pick <= 0) return item.mode;
  }
  return candidates[candidates.length - 1].mode;
}

const MICRO_FACE_EVENTS = Object.freeze([
  Object.freeze({
    id: 'brow_perk', duration: 1700, weight: 1.15,
    fields: {
      ParamBrowLY: 0.105, ParamBrowRY: 0.055,
      ParamBrowLAngle: 0.035, ParamBrowRAngle: -0.018,
      eyeSmile: 0.018,
    },
  }),
  Object.freeze({
    id: 'soft_smile', duration: 2600, weight: 1.2,
    fields: {
      eyeSmile: 0.085, mouthForm: 0.055,
      MouthSmile_L: 0.075, MouthSmile_R: 0.04,
    },
  }),
  Object.freeze({
    id: 'nose_twitch', duration: 1450, weight: 0.72,
    fields: {
      NoseNeer: 0.095, LEyeSquint: 0.035, REyeSquint: 0.027,
      mouthForm: -0.025,
    },
  }),
  Object.freeze({
    id: 'lip_corner', duration: 2200, weight: 0.95,
    fields: {
      MouthSmile_L: 0.105, MouthSmile_R: 0.032,
      mouthForm: 0.028, eyeSmile: 0.025,
    },
  }),
  Object.freeze({
    id: 'curious_brow', duration: 2700, weight: 0.88,
    fields: {
      ParamBrowLY: 0.032, ParamBrowRY: 0.11,
      ParamBrowLAngle: 0.052, ParamBrowRAngle: -0.012,
      LEyeSquint: 0.018,
    },
  }),
  Object.freeze({
    id: 'tiny_pout', duration: 2000, weight: 0.54,
    fields: {
      Mouthpucker: 0.072, mouthForm: -0.048,
      ParamBrowLY: 0.038, ParamBrowRY: 0.022,
    },
  }),
  Object.freeze({
    id: 'bored_flat', duration: 2800, weight: 0.72,
    fields: {
      ParamBrowLY: -0.042, ParamBrowRY: -0.038,
      ParamBrowLAngle: -0.026, ParamBrowRAngle: 0.018,
      LEyeSquint: 0.11, REyeSquint: 0.105,
      Mouthpucker: 0.018, mouthForm: -0.052,
    },
  }),
]);
const MICRO_FACE_KEYS = Object.freeze([
  'ParamBrowLY', 'ParamBrowRY', 'ParamBrowLAngle', 'ParamBrowRAngle',
  'LEyeSquint', 'REyeSquint', 'NoseNeer',
  'MouthSmile_L', 'MouthSmile_R', 'Mouthpucker', 'mouthForm',
]);

function scheduleMicroFace(now) {
  MICRO_FACE.next = now + 1700 + Math.random() * 2600;
}

function startMicroFaceEvent(now, forcedId = '') {
  const choices = MICRO_FACE_EVENTS
    .filter((event) => event.id !== MICRO_FACE.last)
    .map((event) => ({
      event,
      weight: event.weight * (MICRO_FACE.recent.includes(event.id) ? 0.18 : 1),
    }));
  let event = choices[choices.length - 1] && choices[choices.length - 1].event;
  if (forcedId) {
    event = MICRO_FACE_EVENTS.find((item) => item.id === forcedId) || event;
  } else {
    const total = choices.reduce((sum, item) => sum + item.weight, 0);
    let pick = Math.random() * Math.max(0.0001, total);
    for (const item of choices) {
      pick -= item.weight;
      if (pick <= 0) {
        event = item.event;
        break;
      }
    }
  }
  if (!event) return null;
  console.log('[pet] micro-face ' + event.id + ' ' + event.duration + 'ms');
  MICRO_FACE.active = event;
  MICRO_FACE.start = now;
  MICRO_FACE.duration = event.duration;
  MICRO_FACE.last = event.id;
  MICRO_FACE.recent.push(event.id);
  if (MICRO_FACE.recent.length > 4) MICRO_FACE.recent.shift();
  scheduleMicroFace(now + event.duration);
  return event;
}

function microFacePose(now, att = {}, allowed = true, suppressed = false) {
  const t = now / 1000;
  const contextWeight = suppressed ? 0 : allowed ? 1 : 0.14;
  const gazeSide = clamp(Number(att.headYaw || 0) / 35, -1, 1);
  const out = {
    id: '',
    strength: 0,
    eyeSmile: 0,
    mouthForm: 0,
    ParamBrowLY: (Math.sin(t * 0.43 + 0.8) * 0.012 +
      Math.sin(t * 1.07 + 2.1) * 0.004 + gazeSide * 0.012) * contextWeight,
    ParamBrowRY: (Math.sin(t * 0.41 + 2.4) * 0.011 +
      Math.sin(t * 1.13 + 0.3) * 0.004 - gazeSide * 0.009) * contextWeight,
    ParamBrowLAngle: (Math.sin(t * 0.29 + 1.2) * 0.006 +
      gazeSide * 0.005) * contextWeight,
    ParamBrowRAngle: (Math.sin(t * 0.31 + 2.8) * 0.005 -
      gazeSide * 0.004) * contextWeight,
    LEyeSquint: Math.max(0, 0.009 + Math.sin(t * 0.63 + 0.2) * 0.005) *
      contextWeight,
    REyeSquint: Math.max(0, 0.007 + Math.sin(t * 0.59 + 1.8) * 0.004) *
      contextWeight,
    NoseNeer: 0,
    MouthSmile_L: 0,
    MouthSmile_R: 0,
    Mouthpucker: 0,
  };

  if (allowed && !suppressed && !MICRO_FACE.active && now >= MICRO_FACE.next) {
    startMicroFaceEvent(now);
  }
  if (MICRO_FACE.active) {
    const p = (now - MICRO_FACE.start) / Math.max(1, MICRO_FACE.duration);
    if (p >= 1) {
      MICRO_FACE.active = null;
    } else {
      const attack = smoothStep(clamp(p / 0.16, 0, 1));
      const release = 1 - smoothStep(clamp((p - 0.68) / 0.32, 0, 1));
      const envelope = Math.min(attack, release);
      out.id = MICRO_FACE.active.id;
      out.strength = envelope * contextWeight;
      for (const key of Object.keys(MICRO_FACE.active.fields)) {
        out[key] = Number(out[key] || 0) +
          MICRO_FACE.active.fields[key] * envelope * contextWeight *
          MICRO_FACE_ACTION_GAIN;
      }
    }
  }
  return out;
}

function bigIdleZero() {
  return {
    yaw: 0, yawBlend: 0, pitch: 0, roll: 0,
    eyeX: 0, eyeY: 0,
    bodyX: 0, bodyPX: 0, bodyPZ: 0, lean: 0,
    hipX: 0, hipY: 0, hipZ: 0, legZ: 0,
    chestX: 0, chestY: 0, chestZ: 0,
    phase: 0, id: '',
  };
}

function startBigIdle(now, action, dir = 1) {
  if (!action) return false;
  AMBIENT_BIG.active = action;
  AMBIENT_BIG.start = now;
  AMBIENT_BIG.duration = Number(action.duration) || 2600;
  AMBIENT_BIG.dir = dir < 0 ? -1 : 1;
  AMBIENT_BIG.last = action.id;
  AMBIENT_BIG.recent.push(action.id);
  if (AMBIENT_BIG.recent.length > 4) AMBIENT_BIG.recent.shift();
  console.log('[pet] ambient-big ' + action.id + ' ' + action.label +
    ' ' + Math.round(AMBIENT_BIG.duration) + 'ms');
  return true;
}

function scheduleNextBigIdle(now) {
  // 大幅动作之间留出足够长的“只是待着”的时间，避免桌宠一直像在演出。
  AMBIENT_BIG.next = now + 7600 + Math.random() * 7600;
}

function updateBigIdle(now, st, talking) {
  if (AMBIENT_BIG.active &&
      now - AMBIENT_BIG.start >= AMBIENT_BIG.duration) {
    AMBIENT_BIG.active = null;
    scheduleNextBigIdle(now);
  }
  if (!AMBIENT_BIG.active && !talking &&
      !LIVE2D.active && !LIVE2D.next && !TOUCH.active &&
      !(PERF.active && PERF.active.id === 'doze_off') &&
      now - CURSOR.burstAt > 900 &&
      !motionDirectorOwnsIdle(now) &&
      now >= AMBIENT_BIG.next) {
    const mood = (st && st.mood) || {};
    const energy = clamp(Number(mood.energy ?? 65), 0, 100);
    const candidates = BIG_IDLES.map((action) => {
      let weight = actionTierWeight(action);
      if (action.energy === 'high') {
        weight *= 0.22 + energy / 100 * 1.5;
      }
      if (AMBIENT_BIG.recent.includes(action.id)) weight *= 0.12;
      if (action.id === AMBIENT_BIG.last) weight *= 0.08;
      return { action, weight };
    });
    const total = candidates.reduce((sum, item) => sum + item.weight, 0);
    let pick = Math.random() * Math.max(0.0001, total);
    let chosen = candidates[candidates.length - 1].action;
    for (const item of candidates) {
      pick -= item.weight;
      if (pick <= 0) {
        chosen = item.action;
        break;
      }
    }
    startBigIdle(now, chosen, Math.random() < 0.5 ? -1 : 1);
  }
}

function bumpCurve(p, center, width) {
  const x = clamp((p - center) / Math.max(0.0001, width), -1, 1);
  return Math.cos(x * Math.PI * 0.5) ** 2;
}

function amplifyBigIdleAction(pose) {
  for (const key of [
    'yaw', 'pitch', 'roll', 'eyeX', 'eyeY',
    'bodyX', 'bodyPX', 'bodyPZ', 'lean',
    'hipX', 'hipY', 'hipZ', 'legZ',
    'chestX', 'chestY', 'chestZ',
  ]) {
    pose[key] = (Number(pose[key]) || 0) * AMBIENT_BIG_ACTION_GAIN;
  }
  return pose;
}

function bigIdlePose(now) {
  const action = AMBIENT_BIG.active;
  const out = bigIdleZero();
  if (!action) return out;

  const p = clamp(
    (now - AMBIENT_BIG.start) / Math.max(1, AMBIENT_BIG.duration),
    0, 1
  );
  const dir = AMBIENT_BIG.dir;
  out.phase = p;
  out.id = action.id;

  if (action.id === 'big_arc_turn') {
    // 先收下巴，再延迟起转；转到位后停一下，回正时给一点小小过冲。
    const chinIn = smoothStep(clamp(p / 0.18, 0, 1));
    const chinOut = smoothStep(clamp((p - 0.58) / 0.24, 0, 1));
    const chin = chinIn * (1 - chinOut);
    const turnIn = smoothStep(clamp((p - 0.18) / 0.25, 0, 1));
    const turnOut = smoothStep(clamp((p - 0.73) / 0.23, 0, 1));
    const stay = turnIn * (1 - turnOut);
    const lateReturn = Math.sin(Math.PI * clamp((p - 0.73) / 0.27, 0, 1));
    out.pitch = -2.9 * chin + 0.35 * stay;
    out.yaw = dir * (18.5 * stay - 1.35 * lateReturn);
    out.yawBlend = 0.84 * stay;
    out.roll = dir * (8.2 * stay - 1.8 * lateReturn);
    out.eyeX = dir * 0.72 * stay;
    out.eyeY = -0.08 * chin;
    out.bodyPX = dir * 2.5 * stay;
    out.bodyPZ = -0.75 * stay;
    out.hipZ = -dir * 2.8 * stay;
    out.chestZ = dir * 2.0 * stay;
    return amplifyBigIdleAction(out);
  }

  if (action.id === 'big_lean_peek') {
    // 先微微后收当预备，再前倾凑近；停留时头会轻轻偏一下，不是一整块平移。
    const anticipation = bumpCurve(p, 0.12, 0.13);
    const closeIn = smoothStep(clamp((p - 0.15) / 0.22, 0, 1));
    const closeOut = smoothStep(clamp((p - 0.64) / 0.27, 0, 1));
    const close = closeIn * (1 - closeOut);
    const settle = Math.sin(Math.PI * clamp((p - 0.42) / 0.3, 0, 1));
    out.bodyPZ = 0.75 * anticipation - 5.7 * close;
    out.lean = -0.55 * anticipation + 6.1 * close;
    out.bodyPX = dir * 1.8 * close;
    out.yaw = dir * (4.8 * close + 1.3 * settle);
    out.pitch = 0.8 * anticipation - 2.25 * close + 0.75 * settle;
    out.roll = dir * (7.2 * close - 1.1 * settle);
    out.eyeX = dir * 0.28 * close;
    out.eyeY = -0.24 * close;
    out.hipX = -dir * 3.1 * close;
    out.hipZ = -dir * 2.4 * close;
    out.chestX = dir * 2.7 * close;
    out.chestY = 1.7 * close;
    out.chestZ = dir * 4.2 * close;
    return amplifyBigIdleAction(out);
  }

  if (action.id === 'big_hip_wiggle') {
    // 三次左右的摆胯：骨盆先走、胸腔反向配重、腿根跟随，裙摆继续吃真实布料物理。
    const swingP = clamp((p - 0.12) / 0.68, 0, 1);
    const attack = smoothStep(clamp((p - 0.08) / 0.1, 0, 1));
    const release = 1 - smoothStep(clamp((p - 0.73) / 0.22, 0, 1));
    const envelope = attack * release;
    const wave = Math.sin(swingP * Math.PI * 5.2) * envelope;
    const accent = Math.sin(swingP * Math.PI * 2.6) * envelope;
    out.hipX = dir * wave * 13.8;
    out.hipY = dir * accent * 1.9;
    out.hipZ = -dir * wave * 10.2;
    out.legZ = -dir * wave * 6.6;
    out.chestX = -dir * wave * 3.7;
    out.chestY = Math.abs(wave) * 0.85;
    out.chestZ = dir * wave * 4.9;
    out.bodyPX = -dir * wave * 0.85;
    out.yaw = -dir * wave * 1.15;
    out.roll = -dir * wave * 0.9;
    out.bodyPZ = -0.35 * Math.abs(wave);
    return amplifyBigIdleAction(out);
  }

  return out;
}

function stepLowerSpring(key, target, dt, omega, damping) {
  let value = Number(LOWER.cur[key] || 0);
  let velocity = Number(LOWER.vel[key] || 0);
  const steps = Math.max(1, Math.ceil(dt / 0.016));
  const h = dt / steps;
  for (let i = 0; i < steps; i++) {
    const acceleration = (target - value) * omega * omega -
      velocity * 2 * damping * omega;
    velocity += acceleration * h;
    value += velocity * h;
  }
  LOWER.cur[key] = value;
  LOWER.vel[key] = velocity;
  return value;
}

function updateHeadBodyFollow(dt, state, springSpeed, bodyGain) {
  const yaw = clamp(Number(state.headYaw) || 0, -35, 35) / 35;
  const pitch = clamp(
    Number(state.headPitch) || 0,
    -HEAD_PITCH_LIMIT,
    HEAD_PITCH_LIMIT
  ) / HEAD_PITCH_LIMIT;
  const roll = clamp(Number(state.headRoll) || 0, -21, 21) / 21;
  const chest = HEAD_BODY_MAP.chest;
  const hip = HEAD_BODY_MAP.hip;

  return {
    chestX: stepLowerSpring(
      'followChestX', yaw * chest.yaw * bodyGain, dt,
      chest.omega * springSpeed, chest.damping
    ),
    chestY: stepLowerSpring(
      'followChestY', pitch * chest.pitch * bodyGain, dt,
      chest.omega * springSpeed, chest.damping
    ),
    chestZ: stepLowerSpring(
      'followChestZ', roll * chest.roll * bodyGain, dt,
      chest.omega * springSpeed, chest.damping
    ),
    hipX: stepLowerSpring(
      'followHipX', yaw * hip.yaw * bodyGain, dt,
      hip.omega * springSpeed, hip.damping
    ),
    hipY: stepLowerSpring(
      'followHipY', pitch * hip.pitch * bodyGain, dt,
      hip.omega * springSpeed, hip.damping
    ),
    hipZ: stepLowerSpring(
      'followHipZ', roll * hip.roll * bodyGain, dt,
      hip.omega * springSpeed, hip.damping
    ),
  };
}

function updateLowerBody(now, dt, state, performance, big = null, footwear = null) {
  const t = now / 1000;
  const asleep = state.sleeping === true;
  const actionId = (PERF.active && PERF.active.id) || '';
  const bigPose = big || bigIdleZero();
  const wear = footwear || {
    side: 0, lift: 0, hipX: 0, hipZ: 0, torsoZ: 0,
  };
  const response = clamp(Number(state.response) || 0, 0, 1);
  const springSpeed = 1 + response * 0.58;
  const bodyGain = clamp(
    BODY_MOTION_GAIN + (Number(state.lively || 1.3) - 1.3) * 0.08,
    1.42,
    1.64
  );
  // 控制器 PositionX 很保守，只给到 ±7；这里把它扩成重心的慢速转移。
  // 再叠一条更慢的呼吸式摆幅，避免每次都在同一条正弦轨迹上机械往返。
  const idleWeight = (
    Math.sin(t * 0.27 + 0.8) * 0.16 +
    Math.sin(t * 0.61 + 2.1) * 0.07
  ) * (asleep ? 0.25 : 1);
  const attentionX = Number(state.attentionX) || 0;
  // 鼠标带来的横向位移单独走“视线链”，不能又把胯部推成同一个方向。
  // 这里优先使用上一帧已经平滑后的头/重心，而不是本帧各轨道直接相加的
  // 原始目标；于是胸腔跟着头、骨盆跟着胸腔，因果顺序不会反过来。
  const visualPositionX = Number.isFinite(Number(POSE.cur.PositionX))
    ? Number(POSE.cur.PositionX) : Number(state.positionX) || 0;
  const visualHeadYaw = Number.isFinite(Number(POSE.cur.AngleX))
    ? Number(POSE.cur.AngleX) : Number(state.headYaw) || 0;
  const visualHeadPitch = Number.isFinite(Number(POSE.cur.AngleY))
    ? Number(POSE.cur.AngleY) : Number(state.headPitch) || 0;
  const visualHeadRoll = Number.isFinite(Number(POSE.cur.AngleZ))
    ? Number(POSE.cur.AngleZ) : Number(state.headRoll) || 0;
  const side = clamp(
    (visualPositionX - attentionX) / 5.5 + idleWeight,
    -1.25,
    1.25
  );
  const front = clamp(state.forward / 7, -1, 1);
  const lean = clamp(
    ((Number(performance && performance.lean) || 0) +
      (Number(bigPose.lean) || 0) * 0.7) / 5,
    -1,
    1
  ) * (asleep ? 0.2 : 1);
  const energy = clamp((state.e - 20) / 75, 0, 1);
  const happyBeat = actionId === 'happy'
    ? Math.sin((now - PERF.start) / 128) *
      (0.45 + state.hype * 0.35) * ACTION_AMPLITUDE
    : 0;
  const follow = updateHeadBodyFollow(dt, {
    headYaw: visualHeadYaw,
    headPitch: visualHeadPitch,
    headRoll: visualHeadRoll,
  }, springSpeed, bodyGain);
  const look = computeLookCoupling(visualHeadYaw, attentionX);
  const breathLift = (clamp(Number(state.breath) || 0.5, 0, 1) - 0.5) *
    bodyGain;

  const hipXTarget = clamp(
    (side * 22 + lean * 7.5 + happyBeat * 2.2) * bodyGain +
      follow.hipX + look.hipX * bodyGain + bigPose.hipX + wear.hipX,
    -38, 38
  );
  const hipYTarget = clamp(
    (-lean * 3.8 + happyBeat * 0.9) * bodyGain +
      Math.sin(t * 1.35 + 0.9) * (0.35 + energy * 0.35) + follow.hipY +
      bigPose.hipY + breathLift * 0.5,
    -16, 16
  );
  const hipZTarget = clamp(
    (-side * 15 - lean * 4.4) * bodyGain +
      (actionId === 'turn' ? -5.5 : 0) + follow.hipZ * 0.82 +
      look.hipZ * bodyGain + bigPose.hipZ + wear.hipZ,
    -38, 38
  );
  const legZTarget = clamp(
    (-side * 16 - lean * 6.8) * bodyGain + happyBeat * 3 +
      follow.hipZ * 0.42 + look.hipZ * 0.3 * bodyGain + bigPose.legZ,
    -38, 38
  );
  const torsoXTarget = clamp(
    (side * 9.8 - lean * 3.8) * bodyGain +
      follow.chestX + look.chestX * bodyGain + bigPose.chestX,
    -30, 30
  );
  const torsoYTarget = clamp(
    -lean * 8 + front * 1.5 - state.tired * 2.2 + state.cling * 1.2 +
      follow.chestY + bigPose.chestY + breathLift * 0.9,
    -27, 27
  );
  const torsoZTarget = clamp(
    (side * 12.5 + happyBeat * 2.1) * bodyGain +
      follow.chestZ * 0.78 + look.chestZ * bodyGain + bigPose.chestZ + wear.torsoZ,
    -30, 30
  );
  const legOpen = clamp(Math.abs(side) * 3.2 + Math.abs(lean) * 1.8,
    0, 4.6);
  const legLean = clamp(-side * 3.4 - lean * 1.2, -4, 4);
  const wearLeg = wear.lift * 4.2;

  const hipX = stepLowerSpring('hipX', hipXTarget, dt, 8.2 * springSpeed, 0.78);
  const hipY = stepLowerSpring('hipY', hipYTarget, dt, 6.8 * springSpeed, 0.8);
  const hipZ = stepLowerSpring('hipZ', hipZTarget, dt, 6.2 * springSpeed, 0.8);
  const legZ = stepLowerSpring('legZ', legZTarget, dt, 5.4 * springSpeed, 0.72);
  const torsoX = stepLowerSpring('torsoX', torsoXTarget, dt, 5.8 * springSpeed, 0.82);
  const torsoY = stepLowerSpring('torsoY', torsoYTarget, dt, 5.0 * springSpeed, 0.84);
  const torsoZ = stepLowerSpring('torsoZ', torsoZTarget, dt, 5.6 * springSpeed, 0.8);
  const legLeft = stepLowerSpring(
    'legLeft',
    legLean + legOpen + happyBeat * 1.4 - (wear.side > 0 ? wearLeg : 0),
    dt, 5.0 * springSpeed, 0.74
  );
  const legRight = stepLowerSpring(
    'legRight',
    legLean - legOpen - happyBeat * 1.4 - (wear.side < 0 ? wearLeg : 0),
    dt, 5.0 * springSpeed, 0.74
  );
  // 裙摆只由骨盆带动：盆骨侧移/侧倾先动，布料再按加速度滞后跟上。
  // 不再混入胸腔目标，否则上身和裙子会像两套互不相干的动画。
  const skirtDrive = pelvisSkirtDrive(hipX, hipZ);
  const skirtAngles = SKIRT_CLOTH.step(dt, skirtDrive, t);
  const skirtOffsets = SkirtCloth.toParameterOffsets(skirtAngles);
  // 裙根横向甩动时，腰线所在的胸腔部件必须同步带一点同向倾斜。
  // 这个参数只给腰线补联动，不扩大头、手臂和腿的主动作幅度。
  const waistFollowZ = clamp(
    -Number(skirtAngles[0] || 0) * 20,
    -9,
    9
  );
  // 两条腿再共享一点很慢的重心漂移。它不改窗口位置，只让膝盖以下能读出来，
  // 并且和骨盆/裙摆错开相位，避免整块下半身一起机械平推。
  const legDrift = (
    Math.sin(t * 0.53 + 0.4) * (0.8 + energy * 0.65) +
    Math.sin(t * 0.91 + 2.0) * 0.45
  ) * (asleep ? 0.12 : 1);

  return {
    params: {
      ParamBodyAngleX: torsoX,
      ParamBodyAngleY: torsoY,
      ParamBodyAngleZ: torsoZ + waistFollowZ,
      HipAngleX: hipX,
      HipAngleY: hipY,
      HipAngleZ: hipZ,
      ParamHipAngleZ: hipZ * 0.82,
      ParamHipAngleZ2: hipZ * 0.6,
      LEGAngleZ2: legZ,
      Param33: clamp(legZ * -0.012, -0.1, 0.1),
      ...skirtOffsets,
    },
    rig: {
      left: clamp(legLeft + legDrift, -3.2, 3.2),
      right: clamp(legRight + legDrift, -3.2, 3.2),
      leftLift: wear.side > 0 ? wear.lift : 0,
      rightLift: wear.side < 0 ? wear.lift : 0,
    },
  };
}

function amplifyActionValue(key, value) {
  const n = Number(value) || 0;
  if (key === 'eyeLScale' || key === 'eyeRScale') {
    return 1 + (n - 1) * ACTION_AMPLITUDE;
  }
  return n * ACTION_AMPLITUDE * (BODY_TRACK_KEYS.has(key) ? BODY_TRACK_GAIN : 1);
}

function sampleTrack(track, p, key = '') {
  if (!track || !track.length) return 0;
  p = clamp(p, 0, 1);
  if (MOTION_CURVE_API &&
      typeof MOTION_CURVE_API.sample === 'function') {
    return amplifyActionValue(
      key,
      MOTION_CURVE_API.sample(key, track, p)
    );
  }
  if (p <= track[0][0]) return amplifyActionValue(key, track[0][1]);
  for (let i = 1; i < track.length; i++) {
    const b = track[i];
    if (p <= b[0]) {
      const a = track[i - 1];
      const span = Math.max(0.0001, b[0] - a[0]);
      return amplifyActionValue(
        key,
        a[1] + (b[1] - a[1]) * smoothStep((p - a[0]) / span)
      );
    }
  }
  return amplifyActionValue(key, track[track.length - 1][1]);
}

function applyTransientFace(want, poses, allowed) {
  if (!allowed || !want) return;
  const switches = Object.create(null);
  for (const pose of poses) {
    if (!pose) continue;
    for (const key of TRANSIENT_FACE_KEYS) {
      const value = Number(pose[key]) || 0;
      if (Math.abs(value) < 0.0001) continue;
      if (TRANSIENT_SWITCH_KEYS.has(key)) {
        switches[key] = Math.max(switches[key] || 0, value);
      } else {
        want[key] = clamp(Number(want[key] || 0) + value, -1, 1);
      }
    }
  }
  for (const key of Object.keys(switches)) {
    want[key] = clamp(switches[key], 0, 1);
  }
}

async function initModelMotionLayers() {
  if (!model || MODEL_MOTIONS.ready) return MODEL_MOTIONS.ready;
  const manager = model.internalModel && model.internalModel.motionManager;
  const MotionManager = PIXI.live2d && PIXI.live2d.CubismMotionManager;
  if (!manager || typeof MotionManager !== 'function') {
    console.warn('[pet] motion layers unavailable');
    return false;
  }

  // 原生 manager 不再接动作；两个新 manager 在同一帧依次写参数，
  // 后写的手势覆盖同名的待机曲线，不同参数则自然保留。
  try { manager.stopAllMotions(); } catch (e) {}
  const definitions = manager.definitions || {};
  MODEL_MOTIONS.idleGroup =
    Object.keys(definitions).find((key) => key.toLowerCase() === 'idle') || 'idle';
  MODEL_MOTIONS.idleManager = new MotionManager();
  MODEL_MOTIONS.actionManager = new MotionManager();

  const groups = [
    MODEL_MOTIONS.idleGroup,
    'raise', 'raise2', 'grass', 'grassBack', 'finger', 'fingerBack', 'off',
  ];
  for (const group of groups) {
    const defs = manager.definitions && manager.definitions[group];
    if (!Array.isArray(defs) || !defs.length) continue;
    try {
      let motion = await manager.loadMotion(group, 0);
      if (!motion && manager.motionGroups && manager.motionGroups[group]) {
        motion = manager.motionGroups[group][0];
      }
      if (!motion) continue;
      motion.setIsLoop(group === MODEL_MOTIONS.idleGroup);
      MODEL_MOTIONS.motions[group] = motion;
    } catch (e) {
      console.warn('[pet] motion load failed ' + group + ': ' + (e && e.message));
    }
  }
  MODEL_MOTIONS.idleMotion = MODEL_MOTIONS.motions[MODEL_MOTIONS.idleGroup] || null;
  MODEL_MOTIONS.ready = !!(MODEL_MOTIONS.idleManager && MODEL_MOTIONS.actionManager);
  console.log('[pet] motion layers ready idle=' + !!MODEL_MOTIONS.idleMotion);
  return MODEL_MOTIONS.ready;
}

function updateModelMotionLayers(core) {
  if (!MODEL_MOTIONS.ready || !core) return;
  const dt = Math.max(1 / 240, Math.min(0.05, MODEL_MOTIONS.dt || 1 / 60));
  const idle = MODEL_MOTIONS.idleManager;
  if (MODEL_MOTIONS.idleMotion && idle.isFinished()) {
    idle.startMotionPriority(MODEL_MOTIONS.idleMotion, false, 1);
  }
  if (!idle.isFinished()) idle.updateMotion(core, dt);
  const action = MODEL_MOTIONS.actionManager;
  if (action && !action.isFinished()) action.updateMotion(core, dt);
  if (MODEL_MOTIONS.armHold && !MODEL_MOTIONS.armHoldFrozen) {
    captureArmHold(core);
  }
}

function captureArmHold(core) {
  if (!core || !MODEL_MOTIONS.armHold) return;
  for (const key of ARM_KEYS) {
    try {
      MODEL_MOTIONS.armHold[key] = Number(core.getParameterValueById(key)) || 0;
    } catch (e) {}
  }
}

function applyArmHold(core) {
  if (!core || !MODEL_MOTIONS.armHold) return;
  for (const key of ARM_KEYS) {
    if (!(key in MODEL_MOTIONS.armHold)) continue;
    try {
      core.setParameterValueById(key, MODEL_MOTIONS.armHold[key]);
    } catch (e) {}
  }
}

function playModelMotion(group, priority = 3, holdArm = false) {
  const motion = MODEL_MOTIONS.motions[group];
  MODEL_MOTIONS.armHold = holdArm ? (MODEL_MOTIONS.armHold || Object.create(null)) : null;
  MODEL_MOTIONS.armHoldFrozen = false;
  if (!motion || !MODEL_MOTIONS.actionManager) {
    // 仅兼容加载失败；正常路径不会走这里，因为 model.motion 会清掉 idle。
    try { model && model.motion(group); } catch (e) {}
    return false;
  }
  motion.setIsLoop(false);
  try {
    MODEL_MOTIONS.actionManager.startMotionPriority(
      motion, false, Math.max(2, Math.min(4, Number(priority) || 3))
    );
    MODEL_MOTIONS.activeGroup = group;
    console.log('[pet] model motion ' + group + ' p' + priority);
    return true;
  } catch (e) {
    console.warn('[pet] motion start failed ' + group + ': ' + (e && e.message));
    return false;
  }
}

function normalizeLive2dScript(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const seq = String(raw.seq || '').trim();
  if (!seq) return null;
  const face = Object.prototype.hasOwnProperty.call(LIVE2D_FACE_LOOKS, raw.face)
    ? String(raw.face)
    : '';
  const cues = [];
  if (Array.isArray(raw.cues)) {
    for (const item of raw.cues.slice(0, 4)) {
      if (!item || typeof item !== 'object') continue;
      const action = String(item.do || '');
      if (!Object.prototype.hasOwnProperty.call(LIVE2D_CUES, action)) continue;
      const at = Number(item.at);
      if (!Number.isFinite(at)) continue;
      const size = Object.prototype.hasOwnProperty.call(LIVE2D_SIZE_GAIN, item.size)
        ? String(item.size) : '中';
      const pace = Object.prototype.hasOwnProperty.call(LIVE2D_PACE_SCALE, item.pace)
        ? String(item.pace) : '自然';
      cues.push({ at: clamp(at, 0, 1), do: action, size, pace });
    }
  }
  cues.sort((a, b) => a.at - b.at);
  if (!face && !cues.length) return null;
  const at = Number(raw.at);
  return {
    seq,
    at: Number.isFinite(at) ? at : 0,
    face,
    cues,
    duration: 0,
    startedAt: 0,
    keepUntil: 0,
    force: false,
  };
}

function rememberLive2dSeq(seq) {
  if (!seq || LIVE2D.seen.includes(seq)) return;
  LIVE2D.seen.push(seq);
  LIVE2D.seen = LIVE2D.seen.slice(-LIVE2D.maxSeen);
  try {
    localStorage.setItem('pet.live2d.seen.v1', JSON.stringify(LIVE2D.seen));
  } catch (e) {}
}

function live2dTrack(track, gain, eyeScale) {
  if (!Array.isArray(track)) return [];
  return track.map((point) => {
    const p = Number(point[0]) || 0;
    const raw = Number(point[1]) || 0;
    return [p, eyeScale ? 1 + (raw - 1) * gain : raw * gain];
  });
}

function startLive2dScript(script, now) {
  if (!script) return;
  releaseIdleGesture(2);
  script.startedAt = now;
  script.keepUntil = now + script.duration;
  for (const cue of script.cues) cue.fired = false;
  LIVE2D.active = script;
  const heart = maybeStartHeartEyes(script, now);
  GESTURE.next = Math.max(GESTURE.next, now + script.duration + 700);
  PERF.next = Math.max(PERF.next, now + script.duration + 900);
  console.log('[pet] live2d start ' + script.seq + ' face=' + (script.face || '-') +
    ' cues=' + script.cues.length + ' duration=' + Math.round(script.duration) +
    (heart ? ' heart=1' : ''));
}

function fireLive2dCue(cue, now, script) {
  const base = LIVE2D_CUES[cue.do];
  if (!base) return;
  // A scripted "看屏幕" hint is not proof that the user asked for a screen
  // glance. Reject it before creating any tracks so an unsolicited cue cannot
  // still move the eyes or head through the generic Live2D instance path.
  if (cue.do === '看屏幕') {
    const screenAuthorized =
      (idleBehaviorFrame && idleBehaviorFrame.action && idleBehaviorFrame.action.screen) ||
      now - lastScreenLookRequestAt < 6000;
    if (!screenAuthorized) {
      console.log('[pet] skip unsolicited screen cue ' + script.seq);
      return;
    }
  }
  const gain = (LIVE2D_SIZE_GAIN[cue.size] || 1) * LIVE2D_CUE_ACTION_GAIN;
  const duration = clamp(
    base.duration * (LIVE2D_PACE_SCALE[cue.pace] || 1),
    360,
    2600
  );
  const tracks = {};
  for (const key of Object.keys(base.tracks || {})) {
    tracks[key] = live2dTrack(
      base.tracks[key],
      gain,
      key === 'eyeLScale' || key === 'eyeRScale'
    );
  }
  LIVE2D.instances.push({
    script,
    start: now,
    duration,
    action: {
      id: 'live2d_' + cue.do,
      label: cue.do,
      focus: Number(base.focus || 0),
      tracks,
    },
  });
  script.keepUntil = Math.max(script.keepUntil, now + duration);

  if (cue.do === '眨眼') {
    BLINK.queue = Math.max(BLINK.queue, 1);
    BLINK.next = Math.min(BLINK.next, now + 30);
  } else if (cue.do === '看鼠标') {
    ATTENTION.mode = 'cursor';
    ATTENTION.seekUntil = Math.max(ATTENTION.seekUntil, now + duration + 280);
    ATTENTION.next = Math.max(ATTENTION.next, now + duration + 420);
    CURSOR.burstAt = now;
    CURSOR.burstEnergy = Math.max(CURSOR.burstEnergy, 0.34);
  } else if (cue.do === '看屏幕') {
    ATTENTION.mode = 'screen';
    ATTENTION.seekUntil = 0;
    ATTENTION.next = Math.max(ATTENTION.next, now + duration + 500);
  }
}

function tickLive2d(now) {
  LIVE2D.instances = LIVE2D.instances.filter(
    (instance) => now < instance.start + instance.duration
  );

  if (LIVE2D.active) {
    const script = LIVE2D.active;
    for (const cue of script.cues) {
      if (cue.fired) continue;
      const fireAt = script.startedAt + cue.at * script.duration;
      if (now >= fireAt) {
        cue.fired = true;
        fireLive2dCue(cue, fireAt, script);
      }
    }
    const ownBusy = LIVE2D.instances.some(
      (instance) => instance.script === script
    );
    if (now >= script.keepUntil && !ownBusy) LIVE2D.active = null;
  }

  if (!LIVE2D.active && LIVE2D.next) {
    const queued = LIVE2D.next;
    LIVE2D.next = null;
    const age = Date.now() / 1000 - queued.at;
    if (queued.force || (queued.at && age >= -3 && age <= 24)) {
      startLive2dScript(queued, now);
    }
  }
}

function live2dPose(now) {
  tickLive2d(now);
  const out = SHOW_ZERO();
  out.focus = 0;
  for (const instance of LIVE2D.instances) {
    const p = clamp((now - instance.start) / instance.duration, 0, 1);
    const envelope = Math.sin(Math.PI * p);
    const action = instance.action;
    out.focus = Math.max(out.focus, Number(action.focus || 0) * envelope);
    for (const key of Object.keys(action.tracks || {})) {
      const value = sampleTrack(action.tracks[key], p, key);
      if (!(key in out)) continue;
      if (key === 'eyeLScale' || key === 'eyeRScale') out[key] *= value;
      else out[key] += value;
    }
  }
  return out;
}

function reactionForRegion(region, direction) {
  const side = direction < 0.5 ? -1 : 1;
  const common = {
    eyeY: [[0, 0], [0.16, 0.08], [0.55, -0.03], [1, 0]],
    eyeSmile: [[0, 0], [0.18, 0.1], [1, 0]],
  };
  if (region === 'head') {
    return {
      duration: 2600, face: 'happy', tracks: {
        ...common,
        yaw: [[0, 0], [0.18, -side * 4], [0.6, -side * 2], [1, 0]],
        roll: [[0, 0], [0.2, side * 3], [0.65, side * 1.5], [1, 0]],
        pitch: [[0, 0], [0.2, 3], [0.6, 1.5], [1, 0]],
        eyeSmile: [[0, 0], [0.2, 0.15], [0.7, 0.12], [1, 0]],
        mouthForm: [[0, 0], [0.22, 0.12], [0.7, 0.08], [1, 0]],
      },
    };
  }
  if (region === 'face') {
    return {
      duration: 1800, face: 'blush', tracks: {
        ...common,
        yaw: [[0, 0], [0.18, -side * 9], [0.62, -side * 6], [1, 0]],
        roll: [[0, 0], [0.2, side * 7], [0.68, side * 4], [1, 0]],
        pitch: [[0, 0], [0.24, 3.8], [0.68, 2.1], [1, 0]],
        bodyX: [[0, 0], [0.24, -side * 2.2], [0.7, -side * 1.2], [1, 0]],
        mouthForm: [[0, 0], [0.22, 0.2], [0.7, 0.12], [1, 0]],
        eyeLScale: [[0, 1], [0.2, 0.8], [0.7, 0.84], [1, 1]],
        eyeRScale: [[0, 1], [0.2, 0.8], [0.7, 0.84], [1, 1]],
      },
    };
  }
  if (region === 'hand') {
    return {
      duration: 3200, face: 'happy', tracks: {
        ...common,
        yaw: [[0, 0], [0.18, side * 5], [0.52, side * 9], [0.8, side * 3], [1, 0]],
        roll: [[0, 0], [0.2, -side * 3], [0.62, -side * 5], [1, 0]],
        pitch: [[0, 0], [0.2, -2.2], [0.64, -1], [1, 0]],
        bodyPX: [[0, 0], [0.22, side * 2.5], [0.62, side * 1.6], [1, 0]],
        mouthForm: [[0, 0], [0.2, 0.26], [0.72, 0.2], [1, 0]],
        mouthOpen: [[0, 0], [0.24, 0.08], [0.7, 0.05], [1, 0]],
        eyeSmile: [[0, 0], [0.18, 0.22], [0.74, 0.18], [1, 0]],
      },
    };
  }
  if (region === 'tail') {
    return {
      duration: 2100, face: 'sweat', tracks: {
        ...common,
        yaw: [[0, 0], [0.1, -side * 8], [0.4, side * 5], [0.72, -side * 2], [1, 0]],
        roll: [[0, 0], [0.12, side * 8], [0.42, -side * 5], [0.74, side * 2], [1, 0]],
        pitch: [[0, 0], [0.12, -5], [0.45, 2], [1, 0]],
        bodyX: [[0, 0], [0.12, side * 5], [0.4, -side * 4], [0.72, side * 2], [1, 0]],
        bodyPZ: [[0, 0], [0.18, -2.8], [0.62, 1.2], [1, 0]],
        lean: [[0, 0], [0.18, -1.2], [0.58, 0.6], [1, 0]],
        eyeLScale: [[0, 1], [0.14, 1.06], [0.6, 1.02], [1, 1]],
        eyeRScale: [[0, 1], [0.14, 1.06], [0.6, 1.02], [1, 1]],
      },
    };
  }
  if (region === 'skirt') {
    return {
      duration: 1900, face: 'blush', tracks: {
        ...common,
        yaw: [[0, 0], [0.16, side * 4], [0.54, -side * 5], [1, 0]],
        roll: [[0, 0], [0.14, -side * 5], [0.42, side * 6], [0.76, -side * 2], [1, 0]],
        pitch: [[0, 0], [0.18, 2.5], [0.64, 1], [1, 0]],
        bodyPX: [[0, 0], [0.12, side * 7], [0.4, -side * 5], [0.72, side * 2], [1, 0]],
        bodyPZ: [[0, 0], [0.16, 2.5], [0.58, -1], [1, 0]],
        mouthForm: [[0, 0], [0.2, 0.16], [0.72, 0.1], [1, 0]],
      },
    };
  }
  return {
    duration: 1500, face: 'sweat', tracks: {
      ...common,
      yaw: [[0, 0], [0.12, side * 6], [0.48, -side * 3], [1, 0]],
      roll: [[0, 0], [0.12, -side * 5], [0.54, side * 2], [1, 0]],
      pitch: [[0, 0], [0.1, -5], [0.46, 2], [1, 0]],
      bodyX: [[0, 0], [0.12, side * 3], [0.52, -side * 1], [1, 0]],
      eyeLScale: [[0, 1], [0.11, 1.08], [0.52, 1.03], [1, 1]],
      eyeRScale: [[0, 1], [0.11, 1.08], [0.52, 1.03], [1, 1]],
    },
  };
}

// Play a pre-synthesized reaction line when the owner taps a body region.
// Language alternates randomly between Chinese and Japanese so she can
// speak both without calling the model.
let touchVoiceAudio = null;
function playTouchVoice(region) {
  const lang = 'zh';
  const url = './touch-voices/' + region + '_' + lang + '.mp3';
  try {
    if (touchVoiceAudio) {
      touchVoiceAudio.pause();
      touchVoiceAudio = null;
    }
    const audio = new Audio(url);
    audio.volume = 0.75;
    audio.muted = !voiceEnabled;
    touchVoiceAudio = audio;
    audio.play().catch(() => {});
  } catch (error) {
    // ignore: reaction animation still plays
  }
}

function triggerTouchReaction(region, now, direction = 0.5) {
  noteEngagement(now, 'touch');
  const reaction = reactionForRegion(region, direction);
  TOUCH.active = reaction;
  TOUCH.start = now;
  TOUCH.face = reaction.face;
  TOUCH.lastRegion = region;
  TOUCH.exitGroup = '';
  TOUCH.exitAt = 0;
  TOUCH.exitSent = false;
  if (region === 'hand') {
    playModelMotion('raise2', 4, true);
    TOUCH.exitGroup = 'raise';
    TOUCH.exitAt = now + 1450;
  } else if (region === 'skirt' || region === 'tail') {
    SKIRT_CLOTH.kick((direction < 0.5 ? -1 : 1) * (region === 'tail' ? 1.25 : 0.9));
  }
  console.log('[pet] touch ' + region + ' ' + Math.round(direction * 100) + '%');
  playTouchVoice(region);
}

// Debug helper: log the normalized hit coordinates so head/face boundaries
// can be tuned against the real model proportions.
function logHitDebug(region, x, y) {
  const b = modelRect;
  if (!b || !b.width || !b.height) return;
  const nx = clamp((x - b.x) / b.width, 0, 1);
  const ny = clamp((y - b.y) / b.height, 0, 1);
  console.log('[pet] hittest region=' + region + ' nx=' + nx.toFixed(3) + ' ny=' + ny.toFixed(3));
}

function touchFaceLook() {
  return TOUCH.active ? TOUCH.face : '';
}

// 三个体型的命中范围（相对包围盒，已含约 20~40px 富裕值）和部位划分（相对可见范围）。
// 数据来自透明截图 alpha 实测：form0 可见约 41% 宽 / 60% 高，form1 约 56% / 54%，
// form2（Q 版）约 46% 宽 / 24% 高，三者的头身比差异很大，所以分开配置。
const FORM_HIT = {
  0: { left: 0.035, right: 0.947, top: 0.065, bottom: 0.96,
       head: 0.30, faceTop: 0.186, faceBottom: 0.26, bodyTop: 0.30, bodyBottom: 0.52,
       handTop: 0.40, handBottom: 0.65, skirtTop: 0.52, skirtBottom: 0.95,
       legsTop: 0.95, tailTop: 0.55 },
  1: { left: 0.156, right: 0.834, top: 0.065, bottom: 0.654,
       head: 0.30, faceTop: 0.186, faceBottom: 0.26, bodyTop: 0.30, bodyBottom: 0.52,
       handTop: 0.40, handBottom: 0.65, skirtTop: 0.52, skirtBottom: 0.95,
       legsTop: 0.95, tailTop: 0.55 },
  2: { left: 0.16, right: 0.67, top: 0.065, bottom: 0.35, noSkirt: true, noBody: true,
       head: 0.30, faceTop: 0.30, faceBottom: 0.45, bodyTop: 0.30, bodyBottom: 0.52,
       handTop: 0.40, handBottom: 0.65, skirtTop: 0.52, skirtBottom: 0.95,
       legsTop: 0.95, tailTop: 0.55 },
};
function currentHitForm() {
  return FORM_HIT[FORM_STATE.index] || FORM_HIT[1];
}

function classifyModelHit(x, y) {
  const b = modelRect;
  if (!b || !b.width || !b.height) return 'body';
  const r = currentHitForm();
  const vx = clamp((x - (b.x + b.width * r.left)) / Math.max(1, (r.right - r.left) * b.width), 0, 1);
  const vy = clamp((y - (b.y + b.height * r.top)) / Math.max(1, (r.bottom - r.top) * b.height), 0, 1);

  // 体型2：先清空所有 touch 区；头=横向 70~72%/纵向 51~54%，其余脸区=脸（横向 35~75%/纵向 30~55%）
  if (r.noBody === true) {
    if (vx >= 0.70 && vx <= 0.72 && vy >= 0.51 && vy <= 0.54) return 'head';
    if (vx >= 0.35 && vx <= 0.75 && vy >= 0.30 && vy <= 0.55) return 'face';
    return '';
  }

  // 手：裙子两侧中部垂下的两只手（按用户圈选位置）
  // 脸以上：头（体型1/3 全宽；体型2 在上面提前处理）
  if (vy < r.head) return 'head';
  // 脸：中央窄区
  if (vx >= 0.32 && vx <= 0.68 && vy >= r.faceTop && vy <= r.faceBottom) return 'face';
  // 手：体型1/3 保留（体型2 已在上面提前 return，不会走到这）
  if (vy >= r.handTop && vy <= r.handBottom &&
      ((vx >= 0.10 && vx <= 0.28) || (vx >= 0.72 && vx <= 0.90))) return 'hand';
  // 体型2：内侧是手、外侧是尾巴，手优先于尾巴
  if (r.noSkirt === true) {
    if (vy >= r.tailTop && (vx <= 0.26 || vx >= 0.74)) return 'tail';
  }

  // 脚：可见范围最底段、中心区域（腿和鞋合并）
  if (vy >= r.legsTop && vx >= 0.30 && vx <= 0.70) {
    return vx < 0.5 ? 'feetLeft' : 'feetRight';
  }
  // 头/脸：最上段；脸在中央窄区
  if (vy < r.head) return 'head';
  // 尾巴：两侧（优先于裙子整片，避免被 skirt 吃掉）
  if (vy >= r.tailTop && (vx <= 0.30 || vx >= 0.70)) return 'tail';
  // 裙：中下段整片（含两侧，原来手区让出来的部分）
  if (!r.noSkirt && vy >= r.skirtTop && vy <= r.skirtBottom && vx >= 0.16 && vx <= 0.84) return 'skirt';
  // 腿：裙以下
  if (vy >= r.legsTop) return vx < 0.5 ? 'feetLeft' : 'feetRight';
  // 身体：胸口中央
  if (!r.noBody && vy >= r.bodyTop && vy <= r.bodyBottom && vx >= 0.36 && vx <= 0.64) return 'body';
  return r.noBody ? '' : 'body';
}

function startFootwearAction(now, side = 1) {
  FOOTWEAR.action = {
    start: now,
    duration: 980,
    swapAt: now + 330,
    side: side < 0 ? -1 : 1,
    toShoesOn: !FOOTWEAR.shoesOn,
    swapped: false,
  };
  FOOTWEAR.queuedShoesOn = null;
  console.log('[pet] shoes action ' +
    (FOOTWEAR.action.toShoesOn ? 'put on' : 'take off') +
    ' side=' + FOOTWEAR.action.side);
}

function toggleFootwear(now = performance.now(), side = 1) {
  noteEngagement(now, 'touch');
  if (FOOTWEAR.action) {
    const queued = FOOTWEAR.queuedShoesOn ?? FOOTWEAR.action.toShoesOn;
    FOOTWEAR.queuedShoesOn = !queued;
    console.log('[pet] shoes action queued ' +
      (FOOTWEAR.queuedShoesOn ? 'put on' : 'take off'));
    return;
  }
  startFootwearAction(now, side);
}

function footwearPose(now) {
  const action = FOOTWEAR.action;
  if (!action) {
    return {
      side: 0, progress: 0, lift: 0, look: 0,
      yaw: 0, pitch: 0, roll: 0, bodyX: 0, bodyZ: 0, lean: 0,
      eyeX: 0, eyeY: 0, hipX: 0, hipZ: 0, torsoZ: 0,
    };
  }
  const p = clamp((now - action.start) / Math.max(1, action.duration), 0, 1);
  const liftIn = smoothStep(clamp((p - 0.06) / 0.24, 0, 1));
  const liftOut = smoothStep(clamp((p - 0.64) / 0.27, 0, 1));
  const lift = liftIn * (1 - liftOut);
  const lookIn = smoothStep(clamp(p / 0.2, 0, 1));
  const lookOut = 1 - smoothStep(clamp((p - 0.7) / 0.28, 0, 1));
  const look = lookIn * lookOut;
  const side = action.side;
  return {
    side,
    progress: p,
    lift,
    look,
    yaw: side * 10.5 * look,
    pitch: 7.8 * look,
    roll: -side * 5.8 * look,
    bodyX: -side * 2.2 * look,
    bodyZ: 1.45 * lift,
    lean: 2.35 * lift,
    eyeX: side * 0.3 * look,
    eyeY: -0.52 * look,
    hipX: -side * 4.2 * lift,
    hipZ: side * 3.6 * lift,
    torsoZ: -side * 2.8 * lift,
  };
}

function applyFootwear(core, now) {
  if (!core) return;
  const action = FOOTWEAR.action;
  if (action) {
    if (!action.swapped && now >= action.swapAt) {
      FOOTWEAR.shoesOn = action.toShoesOn;
      FOOTWEAR.target = FOOTWEAR.shoesOn ? 0 : 1;
      FOOTWEAR.lastNow = now;
      action.swapped = true;
      scheduleHitMaskRebuild(230);
      console.log('[pet] shoes ' + (FOOTWEAR.shoesOn ? 'on' : 'off'));
    }
    if (now - action.start >= action.duration) {
      FOOTWEAR.action = null;
      const queued = FOOTWEAR.queuedShoesOn;
      FOOTWEAR.queuedShoesOn = null;
      if (queued !== null && queued !== FOOTWEAR.shoesOn) {
        startFootwearAction(now, action.side);
      }
    }
  }
  if (FOOTWEAR.lastNow !== now) {
    const dt = FOOTWEAR.lastNow
      ? Math.max(0, Math.min(0.05, (now - FOOTWEAR.lastNow) / 1000))
      : 1 / 60;
    FOOTWEAR.lastNow = now;
    FOOTWEAR.current += (FOOTWEAR.target - FOOTWEAR.current) *
      (1 - Math.exp(-dt / 0.045));
    if (Math.abs(FOOTWEAR.target - FOOTWEAR.current) < 0.002) {
      FOOTWEAR.current = FOOTWEAR.target;
    }
  }
  try { core.setParameterValueById('Clothes4', FOOTWEAR.current); } catch (e) {}
}

function touchPose(now, dt) {
  const out = SHOW_ZERO();
  if (TOUCH.active) {
    const p = (now - TOUCH.start) / Math.max(1, TOUCH.active.duration);
    if (p >= 1) {
      TOUCH.active = null;
      TOUCH.face = '';
    } else {
      for (const key of Object.keys(TOUCH.active.tracks || {})) {
        if (!(key in out)) continue;
        const value = sampleTrack(TOUCH.active.tracks[key], p, key);
        if (key === 'eyeLScale' || key === 'eyeRScale') out[key] *= value;
        else out[key] += value;
      }
    }
  }
  if (TOUCH.exitGroup && !TOUCH.exitSent && now >= TOUCH.exitAt) {
    playModelMotion(TOUCH.exitGroup, 4);
    TOUCH.exitSent = true;
  }

  const target = PET_DRAG.active ? 1 : 0;
  const steps = Math.max(1, Math.ceil(dt / 0.016));
  const h = Math.max(0.001, Math.min(0.033, dt)) / steps;
  for (let i = 0; i < steps; i++) {
    const accel = (target - PET_DRAG.lift) * 118 - PET_DRAG.liftVel * 12.5;
    PET_DRAG.liftVel += accel * h;
    PET_DRAG.lift += PET_DRAG.liftVel * h;
  }
  const lift = clamp(PET_DRAG.lift, -0.35, 1.35);
  if (Math.abs(lift) > 0.0001) {
    out.bodyPY += lift * 4.35 * ACTION_AMPLITUDE;
    out.bodyY += lift * 1.3 * ACTION_AMPLITUDE;
    out.bodyPZ -= lift * 1.7 * ACTION_AMPLITUDE;
    out.pitch -= lift * 4.2 * ACTION_AMPLITUDE;
    out.yaw += clamp(-PET_DRAG.vx * 0.55, -9, 9) * Math.abs(lift) * ACTION_AMPLITUDE;
    out.roll += clamp(-PET_DRAG.vx * 0.9, -11, 11) * Math.abs(lift) * ACTION_AMPLITUDE;
    out.bodyPX += clamp(PET_DRAG.vx * 1.1, -7, 7) * Math.abs(lift) * ACTION_AMPLITUDE;
    out.lean += lift * 0.8 * ACTION_AMPLITUDE;
  }
  PET_DRAG.vx *= Math.exp(-dt / 0.13);
  PET_DRAG.vy *= Math.exp(-dt / 0.13);
  return out;
}

function live2dFaceLook() {
  if (!LIVE2D.active) return '';
  return LIVE2D_FACE_LOOKS[LIVE2D.active.face] || '';
}

function acceptLive2dScript(raw, durationMs, options = {}) {
  const script = normalizeLive2dScript(raw);
  if (!script) return false;
  if (LIVE2D.seen.includes(script.seq)) return false;
  rememberLive2dSeq(script.seq);
  const age = Date.now() / 1000 - script.at;
  const maxAge = Number.isFinite(Number(options.maxAgeSec))
    ? Number(options.maxAgeSec) : 18;
  if (!options.force && (!script.at || age < -3 || age > maxAge)) {
    console.log('[pet] live2d skip stale ' + script.seq + ' age=' + age.toFixed(1));
    return false;
  }
  script.force = !!options.force;
  script.duration = clamp(Number(durationMs) || 5200, 1600, 9000);
  if (LIVE2D.active) {
    LIVE2D.next = script;
  } else {
    startLive2dScript(script, performance.now());
  }
  return true;
}

function performancePose(now) {
  const out = SHOW_ZERO();
  const action = PERF.active;
  if (!action) return out;
  const p = (now - PERF.start) / action.duration;
  if (p < 0 || p > 1) return out;
  out.focus = action.focus || 0;
  for (const key of Object.keys(action.tracks || {})) {
    if (key in out) out[key] = sampleTrack(action.tracks[key], p, key);
  }
  return out;
}

function applyGestureRelease(now, output) {
  const release = GESTURE.release;
  if (!release) return output;
  const progress = clamp(
    (now - release.start) / Math.max(1, release.duration),
    0,
    1
  );
  if (progress >= 1) {
    GESTURE.release = null;
    return output;
  }
  const fade = 1 - smoothStep(progress);
  for (const key of Object.keys(release.pose || {})) {
    if (!(key in output)) continue;
    const value = Number(release.pose[key]) || 0;
    if (key === 'eyeLScale' || key === 'eyeRScale') {
      output[key] *= 1 + (value - 1) * fade;
    } else {
      output[key] += value * fade;
    }
  }
  return output;
}

function releaseIdleGesture(priority = 2, now = performance.now()) {
  const action = GESTURE.active;
  if (!action) return;
  if (action.motion && action.motion.exit && !GESTURE.motionExitSent) {
    playModelMotion(action.motion.exit, priority);
  }
  if (GESTURE.lastPose) {
    GESTURE.release = {
      start: Number(now) || performance.now(),
      duration: 420,
      pose: { ...GESTURE.lastPose },
    };
  }
  GESTURE.active = null;
  GESTURE.motionExitSent = true;
  GESTURE.motionHoldAtMs = 0;
  GESTURE.motionHoldCaptured = false;
}

function startPerformance(action, now) {
  // 常驻层和点式层彼此独立。常驻动作不使用原生手部 MotionManager，
  // 因而眼镜、表情和带手势的小表演可以直接叠在转头、歪头上。
  // 只有未来误把带手部动作的行为放进常驻层时才做冲突保护。
  if (action.motion && GESTURE.active && GESTURE.active.motion) {
    releaseIdleGesture(2);
  }
  PERF.active = action;
  PERF.start = now;
  PERF.exitSent = false;
  if (action.motion && action.motion.entry) {
    playModelMotion(action.motion.entry, 3, action.motion.entry !== 'off');
  }
  if (action.blinkTwice) {
    BLINK.queue = Math.max(BLINK.queue, 2);
    BLINK.next = Math.min(BLINK.next, now + 80);
  }
  console.log('[pet] point ' + action.id + ' ' + (action.label || action.id));
}

function finishPerformance(now) {
  const action = PERF.active;
  if (!action) return;
  if (action.motion) {
    // 退出动作已经由 maybePerform 提前排队；这里不再 stopAllMotions，
    // 否则会连模型自己的待机动作一起清掉。
    if (action.motion.exit && !PERF.exitSent) {
      playModelMotion(action.motion.exit, 3);
    }
  }
  PERF.active = null;
  PERF.exitSent = false;
  const cooldown = action.tier === 'frequent' ? 10500
    : action.tier === 'rare' ? 22000 : 15000;
  PERF.next = now + cooldown + Math.random() * 15000;
}

function directorStepRunning(ref) {
  if (!ref || !ref.action) return false;
  const id = ref.action.id;
  if (ref.kind === 'continuous') {
    return !!GESTURE.active && GESTURE.active.id === id;
  }
  if (ref.kind === 'point') {
    return !!PERF.active && PERF.active.id === id;
  }
  if (ref.kind === 'big') {
    return !!AMBIENT_BIG.active && AMBIENT_BIG.active.id === id;
  }
  return false;
}

function stopMotionDirectorStep(now, ref) {
  if (!ref || !directorStepRunning(ref)) return;
  if (ref.kind === 'continuous') {
    releaseIdleGesture(2);
    GESTURE.next = Math.max(GESTURE.next, now + 850);
  } else if (ref.kind === 'point') {
    finishPerformance(now);
  } else if (ref.kind === 'big') {
    AMBIENT_BIG.active = null;
    scheduleNextBigIdle(now);
  }
}

function endMotionDirectorEpisode(now) {
  const finished = MOTION_DIRECTOR.episode;
  MOTION_DIRECTOR.episode = null;
  MOTION_DIRECTOR.stepIndex = -1;
  MOTION_DIRECTOR.stepStart = 0;
  MOTION_DIRECTOR.stepEnd = 0;
  MOTION_DIRECTOR.waitUntil = 0;
  MOTION_DIRECTOR.kind = '';
  MOTION_DIRECTOR.actionId = '';
  MOTION_DIRECTOR.last = finished ? finished.id : MOTION_DIRECTOR.last;
  if (finished) {
    MOTION_DIRECTOR.recent.push(finished.id);
    if (MOTION_DIRECTOR.recent.length > 3) MOTION_DIRECTOR.recent.shift();
  }
  // 一套完整行为结束后要真的安静一阵，不能刚收尾又从头演。
  MOTION_DIRECTOR.next = now + 14000 + Math.random() * 14000;
  MOTION_DIRECTOR.randomHoldUntil = now + 650;
  if (finished) console.log('[pet] director complete ' + finished.id);
}

function cancelMotionDirector(now, reason = 'interrupt') {
  if (!MOTION_DIRECTOR.episode) return false;
  if (MOTION_DIRECTOR.stepIndex >= 0 &&
      MOTION_DIRECTOR.stepIndex < MOTION_DIRECTOR.episode.steps.length) {
    const ref = findDirectorAction(
      MOTION_DIRECTOR.episode.steps[MOTION_DIRECTOR.stepIndex]
    );
    stopMotionDirectorStep(now, ref);
  }
  const cancelled = MOTION_DIRECTOR.episode.id;
  MOTION_DIRECTOR.episode = null;
  MOTION_DIRECTOR.stepIndex = -1;
  MOTION_DIRECTOR.stepStart = 0;
  MOTION_DIRECTOR.stepEnd = 0;
  MOTION_DIRECTOR.waitUntil = 0;
  MOTION_DIRECTOR.kind = '';
  MOTION_DIRECTOR.actionId = '';
  MOTION_DIRECTOR.next = now + 10000 + Math.random() * 10000;
  MOTION_DIRECTOR.randomHoldUntil = now + 850;
  console.log('[pet] director cancel ' + cancelled + ' ' + reason);
  return true;
}

function beginMotionDirectorEpisode(now, episode) {
  if (!episode || MOTION_DIRECTOR.episode) return false;
  MOTION_DIRECTOR.episode = episode;
  MOTION_DIRECTOR.stepIndex = 0;
  MOTION_DIRECTOR.stepStart = 0;
  MOTION_DIRECTOR.stepEnd = 0;
  MOTION_DIRECTOR.waitUntil = now;
  MOTION_DIRECTOR.kind = '';
  MOTION_DIRECTOR.actionId = '';
  MOTION_DIRECTOR.dir = Math.random() < 0.5 ? -1 : 1;
  console.log('[pet] director start ' + episode.id + ' ' + episode.label);
  return true;
}

function chooseMotionDirectorEpisode() {
  const choices = BEHAVIOR_EPISODES.map((episode) => {
    let weight = 1;
    if (MOTION_DIRECTOR.recent.includes(episode.id)) weight *= 0.16;
    if (episode.id === MOTION_DIRECTOR.last) weight *= 0.08;
    return { episode, weight };
  });
  const total = choices.reduce((sum, item) => sum + item.weight, 0);
  let pick = Math.random() * Math.max(0.0001, total);
  let chosen = choices[choices.length - 1].episode;
  for (const item of choices) {
    pick -= item.weight;
    if (pick <= 0) {
      chosen = item.episode;
      break;
    }
  }
  return chosen;
}

function canStartMotionDirector(now, talking) {
  return !MOTION_DIRECTOR.episode &&
    now >= MOTION_DIRECTOR.next &&
    !talking &&
    !LIVE2D.active && !LIVE2D.next &&
    !TOUCH.active &&
    !GESTURE.active && !PERF.active && !AMBIENT_BIG.active &&
    now - CURSOR.burstAt > 1600;
}

function startMotionDirectorStep(now) {
  const episode = MOTION_DIRECTOR.episode;
  if (!episode) return false;
  if (MOTION_DIRECTOR.stepIndex < 0 ||
      MOTION_DIRECTOR.stepIndex >= episode.steps.length) {
    return false;
  }
  const id = episode.steps[MOTION_DIRECTOR.stepIndex];
  const ref = findDirectorAction(id);
  if (!ref) {
    console.warn('[pet] director missing step ' + episode.id + ':' + id);
    MOTION_DIRECTOR.stepIndex += 1;
    MOTION_DIRECTOR.waitUntil = now + 380;
    return false;
  }

  let duration = Number(ref.action.duration) || 2000;
  if (ref.kind === 'continuous') {
    duration = startIdleGesture(now, ref.action, MOTION_DIRECTOR.dir, 'director');
  } else if (ref.kind === 'point') {
    startPerformance(ref.action, now);
  } else if (ref.kind === 'big') {
    startBigIdle(now, ref.action, MOTION_DIRECTOR.dir);
  }

  MOTION_DIRECTOR.stepStart = now;
  MOTION_DIRECTOR.stepEnd = now + Math.max(300, duration);
  MOTION_DIRECTOR.waitUntil = 0;
  MOTION_DIRECTOR.kind = ref.kind;
  MOTION_DIRECTOR.actionId = ref.action.id;
  console.log('[pet] director cue ' + episode.id + '#' +
    (MOTION_DIRECTOR.stepIndex + 1) + ' ' + ref.action.id +
    ' ' + Math.round(duration) + 'ms');
  return true;
}

function updateMotionDirector(now, st, talking) {
  const episode = MOTION_DIRECTOR.episode;
  if (episode) {
    if (talking || LIVE2D.active || LIVE2D.next || TOUCH.active) {
      cancelMotionDirector(now, talking ? 'talk' : 'higher-priority-action');
      return;
    }

    if (MOTION_DIRECTOR.stepIndex >= 0 &&
        MOTION_DIRECTOR.stepIndex < episode.steps.length &&
        MOTION_DIRECTOR.stepEnd > 0) {
      const ref = findDirectorAction(episode.steps[MOTION_DIRECTOR.stepIndex]);
      if (now >= MOTION_DIRECTOR.stepEnd || !directorStepRunning(ref)) {
        stopMotionDirectorStep(now, ref);
        MOTION_DIRECTOR.stepIndex += 1;
        MOTION_DIRECTOR.stepStart = 0;
        MOTION_DIRECTOR.stepEnd = 0;
        MOTION_DIRECTOR.kind = '';
        MOTION_DIRECTOR.actionId = '';
        MOTION_DIRECTOR.waitUntil = now + 320 + Math.random() * 430;
      }
      return;
    }

    if (now < MOTION_DIRECTOR.waitUntil) return;
    if (MOTION_DIRECTOR.stepIndex >= episode.steps.length) {
      endMotionDirectorEpisode(now);
      return;
    }
    startMotionDirectorStep(now);
    return;
  }

  if (canStartMotionDirector(now, talking)) {
    beginMotionDirectorEpisode(now, chooseMotionDirectorEpisode());
  }
}

function idleChoiceWeight(action, st, baseLook) {
  const mood = (st && st.mood) || {};
  const energy = clamp(Number(mood.energy ?? 65), 0, 100);
  let weight = actionTierWeight(action);
  if (action.energy === 'low') {
    weight *= 0.18 + (1 - energy / 100) * 1.9;
  } else if (action.energy === 'high') {
    weight *= 0.25 + energy / 100 * 1.55;
  }
  if (action.neutralFaceOnly &&
      !['neutral', 'smile', 'happy'].includes(baseLook)) {
    weight *= 0.05;
  }
  if (GESTURE.recent.includes(action.id)) weight *= 0.08;
  if ((action.family || action.id) === GESTURE.lastFamily) weight *= 0.24;
  return Math.max(0, weight);
}

function startIdleGesture(now, action, dir = null, source = 'ambient') {
  if (!action) return 0;
  const duration = action.fixedDuration
    ? action.duration
    : action.duration * (0.92 + Math.random() * 0.16);
  const chosenDir = dir === -1 || dir === 1
    ? dir
    : (Math.random() < 0.5 ? -1 : 1);
  GESTURE.active = action;
  GESTURE.last = action.id;
  GESTURE.lastFamily = action.family || action.id;
  GESTURE.recent.push(action.id);
  if (GESTURE.recent.length > 7) GESTURE.recent.shift();
  GESTURE.start = now;
  GESTURE.duration = duration;
  GESTURE.dir = chosenDir;
  GESTURE.motionExitSent = false;
  GESTURE.motionHoldAtMs = Number(action.motion && action.motion.holdAtMs) || 0;
  GESTURE.motionHoldCaptured = false;
  GESTURE.lastPose = null;
  GESTURE.release = null;
  const tier = actionTier(action);
  let gap = tier.gapMin + Math.random() * (tier.gapMax - tier.gapMin);
  if (action.energy === 'high') gap = 3900 + Math.random() * 5200;
  if (action.energy === 'low') gap = 4300 + Math.random() * 5600;
  GESTURE.next = now + duration + gap;
  if (action.motion && action.motion.entry) {
    playModelMotion(action.motion.entry, 3, action.motion.entry !== 'off');
  }
  const prefix = source === 'director' ? '[pet] director step ' : '[pet] ambient ';
  console.log(prefix + action.id + ' ' +
    (action.family || 'subtle') + ' ' + action.tier + ' ' +
    Math.round(duration) + 'ms');
  if (action.blinkTwice) {
    BLINK.queue = Math.max(BLINK.queue, 2);
    BLINK.next = Math.min(BLINK.next, now + 80);
  }
  return duration;
}

function microGesture(now, talking, st = null, baseLook = 'neutral') {
  const zero = SHOW_ZERO();
  if (GESTURE.active &&
      (talking || LIVE2D.active || LIVE2D.next || TOUCH.active)) {
    releaseIdleGesture(2, now);
  }
  if (!IDLE_BEHAVIOR_ENABLED && !GESTURE.active && !talking &&
      !LIVE2D.active && !LIVE2D.next &&
      !motionDirectorOwnsIdle(now) &&
      now >= GESTURE.next) {
    const choices = CONTINUOUS_IDLES
      .filter((action) => action.id !== GESTURE.last)
      .map((action) => ({
        action,
        weight: idleChoiceWeight(action, st, baseLook),
      }))
      .filter((item) => item.weight > 0.01);
    const total = choices.reduce((sum, item) => sum + item.weight, 0);
    let pick = Math.random() * Math.max(0.0001, total);
    let action = choices[choices.length - 1];
    for (const item of choices) {
      pick -= item.weight;
      if (pick <= 0) { action = item.action; break; }
    }
    if (!action) {
      action = CONTINUOUS_IDLES.find((item) => item.id === 'breath_bob') || CONTINUOUS_IDLES[0];
    }
    startIdleGesture(now, action);
  }
  if (!GESTURE.active) return applyGestureRelease(now, zero);

  const p = (now - GESTURE.start) / GESTURE.duration;
  if (p >= 1) {
    if (GESTURE.active.motion && GESTURE.active.motion.exit &&
        !GESTURE.motionExitSent) {
      playModelMotion(GESTURE.active.motion.exit, 3);
      GESTURE.motionExitSent = true;
    }
    GESTURE.active = null;
    return applyGestureRelease(now, zero);
  }

  const action = GESTURE.active;
  if (action.motion && GESTURE.motionHoldAtMs > 0 &&
      !GESTURE.motionHoldCaptured &&
      now - GESTURE.start >= GESTURE.motionHoldAtMs) {
    const holdCore = model && model.internalModel && model.internalModel.coreModel;
    if (holdCore) {
      MODEL_MOTIONS.armHold = MODEL_MOTIONS.armHold || Object.create(null);
      captureArmHold(holdCore);
      MODEL_MOTIONS.armHoldFrozen = true;
      GESTURE.motionHoldCaptured = true;
      console.log('[pet] motion hold ' + action.id + ' at ' + GESTURE.motionHoldAtMs + 'ms');
    }
  }
  if (action.motion && action.motion.exit && !GESTURE.motionExitSent &&
      p >= Math.max(0.58, 1 - 1100 / GESTURE.duration)) {
    playModelMotion(action.motion.exit, 3);
    GESTURE.motionExitSent = true;
  }
  const out = { ...zero };
  const mirror = action.mirror ? GESTURE.dir : 1;
  for (const key of Object.keys(action.tracks || {})) {
    if (!(key in out)) continue;
    const lateral = key === 'yaw' || key === 'roll' ||
      key === 'eyeX' || key === 'bodyX' || key === 'bodyPX' || key === 'lean';
    out[key] = sampleTrack(action.tracks[key], p, key) * (lateral ? mirror : 1);
  }
  GESTURE.lastPose = { ...out };
  return applyGestureRelease(now, out);
}

function applyMotionRestore(core, now) {
  const r = PERF.restore;
  if (!r) return;
  const p = smoothStep((now - r.start) / r.duration);
  for (const key of ARM_KEYS) {
    if (key in r.from) core.setParameterValueById(key, r.from[key] * (1 - p));
  }
  if (p >= 1) PERF.restore = null;
}

function applyArmOverlay(core, now) {
  const action = PERF.active;
  if (!action || !action.armWave) return;
  const p = (now - PERF.start) / action.duration;
  if (p < 0.2 || p > 0.82) return;
  const wave = Math.sin((p - 0.2) * Math.PI * 12) * ACTION_AMPLITUDE;
  try {
    const wrist = core.getParameterValueById('Param61');
    const upper = core.getParameterValueById('Param62');
    core.setParameterValueById('Param61', wrist + wave * 0.14);
    core.setParameterValueById('Param62', upper + wave * 0.018);
  } catch (e) {}
}

function amplifyHairPhysics(core) {
  if (!core) return;
  for (const group of HAIR_PHYSICS_GAIN_GROUPS) {
    for (const id of group.ids) {
      try {
        const value = Number(core.getParameterValueById(id));
        if (Number.isFinite(value)) {
          core.setParameterValueById(id, value * group.gain);
        }
      } catch (e) {}
    }
  }
}

// 这两个钩子挂在模型自己的更新流程里：
// afterMotionUpdate → 写物理输入 → 库算物理；beforeModelUpdate → 写眼睛/表情/手。
function applyLiveInputs() {
  const frame = liveFrame;
  if (!frame || !model) return;
  const core = model.internalModel.coreModel;
  updateModelMotionLayers(core);
  if (frame.pure) {
    try {
      const P = core._model.parameters;
      for (let i = 0; i < P.ids.length; i++) P.values[i] = P.defaultValues[i];
    } catch (e) {}
  }
  for (const key of Object.keys(frame.inputs)) {
    try { core.setParameterValueById(key, frame.inputs[key]); } catch (e) {}
  }
  applyPetForm(core, frame.now);
}

function applyLiveFinals() {
  const frame = liveFrame;
  if (!frame || !model) return;
  const core = model.internalModel.coreModel;
  for (const key of Object.keys(frame.finals)) {
    if (key === 'ParamShake') continue;
    try { core.setParameterValueById(key, frame.finals[key]); } catch (e) {}
  }
  // 鞋子是用户手动状态，必须在 Motion / 表情写完之后再落盘。
  applyFootwear(core, frame.now);
  // 体型参数必须在动作和物理更新之后落一次，避免被内置 Motion 覆盖。
  applyPetForm(core, frame.now);
  applyMotionRestore(core, frame.now);
  applyArmHold(core);
  applyArmOverlay(core, frame.now);
  amplifyHairPhysics(core);
  // 物理算完以后再落下半身次级动作。横向裙骨必须由布料直接接管；
  // 如果继续叠加，原生物理的即时输出会盖过滞后，快速甩鼠标时裙摆仍跟刚性一样。
  for (const key of Object.keys(frame.lower || {})) {
    const offset = frame.lower[key];
    if (!Number.isFinite(offset)) continue;
    try {
      if (SKIRT_CLOTH_PARAM_KEYS.has(key)) {
        // 即使布料正好过零也必须写 0；跳过小值会让原生物理的一帧即时输出漏出来。
        core.setParameterValueById(key, offset);
      } else if (Math.abs(offset) >= 0.0001) {
        const current = Number(core.getParameterValueById(key)) || 0;
        core.setParameterValueById(key, current + offset);
      }
    } catch (e) {}
  }
  try {
    core.setParameterValueById('Param138',
      frame.shake ? 0.6 + 0.4 * Math.sin(frame.now / 60) : 0);
  } catch (e) {}
}

// 眨眼：平时 2~5 秒一次，偶尔连眨两下
function blinkOpen(now) {
  if (BLINK.t < 0 && now > BLINK.next) {
    BLINK.t = 0;
    BLINK.start = now;
    BLINK.next = now + 2200 + Math.random() * 3200 + (Math.random() < 0.18 ? 260 : 0);
  }
  if (BLINK.t >= 0) {
    const p = clamp((now - BLINK.start) / 165, 0, 1);
    const o = p < 0.43
      ? 1 - smoothStep(p / 0.43)
      : smoothStep((p - 0.43) / 0.57);
    if (p >= 1) {
      BLINK.t = -1;
      if (BLINK.queue > 0) {
        BLINK.queue -= 1;
        BLINK.next = now + 145;
      }
    }
    return clamp(o, 0, 1);
  }
  return 1;
}

// 注意力不是“永远吸在鼠标上”：鼠标移动时先瞟过去，停留一会儿再回到屏幕、
// 想事情或安静看人。头只跟随一小部分，并顺着鼠标方向轻轻歪，避免机械转头。
function updateAttention(now, talking) {
  if (talking) noteEngagement(now, 'talk');
  const engagement = engagementSnapshot(now);
  const mouseNear = cursorInside || (cursorSeen &&
    Math.abs(cursorNX) < 2.1 && Math.abs(cursorNY) < 1.8);
  const burstAge = (now - CURSOR.burstAt) / 1000;
  ATTENTION.response = burstAge >= 0
    ? clamp(CURSOR.burstEnergy * Math.exp(-burstAge / 0.3), 0, 1)
    : 0;
  if (now > SAC.next) {
    SAC.next = now + 850 + Math.random() * 2100;
    SAC.x = (Math.random() - 0.5) * 0.17;
    SAC.y = (Math.random() - 0.5) * 0.09;
  }

  if (!IDLE_BEHAVIOR_ENABLED && now > ATTENTION.next && now >= ATTENTION.seekUntil) {
    // 鼠标就在附近时只是提高“瞟一眼”的概率；她越久没有被直接互动，
    // 越倾向于看屏幕、想事情、打量角落或安静靠一会儿。
    const peekChance = mouseNear
      ? clamp(
        0.07 + engagement.recentFast * 0.2 +
        (1 - engagement.autonomy) * 0.045,
        0.035,
        0.32
      )
      : 0;
    if (mouseNear && Math.random() < peekChance) {
      ATTENTION.mode = 'peek';
      ATTENTION.seekUntil = now + 480 + Math.random() * 420;
      ATTENTION.next = now + 2300 + Math.random() * 2800;
    } else {
      ATTENTION.mode = chooseAttentionMode(now, lastState, mouseNear);
      ATTENTION.modeSide = Math.random() < 0.5 ? -1 : 1;
      ATTENTION.next = now + 2200 + Math.random() * 3200 +
        engagement.autonomy * 1700;
    }
  }
  if (IDLE_BEHAVIOR_ENABLED && now >= ATTENTION.seekUntil) {
    const gaze = idleBehaviorFrame && idleBehaviorFrame.gaze;
    if (gaze === 'away_soft') {
      ATTENTION.mode = 'soft';
    } else if (gaze === 'curious_up') {
      ATTENTION.mode = 'up';
    } else if (gaze === 'curious_down') {
      ATTENTION.mode = 'inspect';
    } else if (
      gaze === 'curious_left' ||
      gaze === 'corner_left'
    ) {
      ATTENTION.mode = 'corner';
      ATTENTION.modeSide = -1;
    } else if (
      gaze === 'curious_right' ||
      gaze === 'corner_right'
    ) {
      ATTENTION.mode = 'corner';
      ATTENTION.modeSide = 1;
    } else {
      ATTENTION.mode = 'screen';
    }
    ATTENTION.next = now + 30_000;
  }

  const followEnabled = !(typeof renderSettings === 'object' && renderSettings && renderSettings.mouseFollow === false);
  const cursorLead = followEnabled && mouseNear && now < ATTENTION.seekUntil &&
    (ATTENTION.mode === 'cursor' || ATTENTION.mode === 'peek');
  let eyeX = 0;
  let eyeY = 0;
  let headYaw = 0;
  let headPitch = 0;
  let headRoll = 0;
  let bodyX = 0;

  if (cursorLead) {
    eyeX = clamp(cursorNX * 0.78, -0.82, 0.82);
    eyeY = clamp(-cursorNY * 0.62, -0.55, 0.55);
    headYaw = clamp(cursorNX * 16, -18, 18);
    headPitch = clamp(-cursorNY * 7.2, -8.5, 8.5);
    headRoll = clamp(-cursorNX * 9.5, -11, 11);
    bodyX = clamp(cursorNX * 3.2, -5, 5);
  } else if (talking) {
    eyeX = 0.08 + Math.sin(now / 1800) * 0.05;
    eyeY = 0.03 + Math.sin(now / 1300) * 0.04;
    headYaw = Math.sin(now / 2100) * 2;
    headPitch = Math.sin(now / 900) * 1.6;
    headRoll = Math.sin(now / 2400) * 1.8;
  } else if (ATTENTION.mode === 'think') {
    eyeX = 0.34;
    eyeY = 0.3 + Math.sin(now / 2100) * 0.04;
    headYaw = 4.5;
    headPitch = -2.2;
    headRoll = -5.5;
    bodyX = -1.1;
  } else if (ATTENTION.mode === 'away') {
    const away = cursorNX >= 0 ? -1 : 1;
    eyeX = 0.38 * away;
    eyeY = 0.08 + Math.sin(now / 1800) * 0.04;
    headYaw = 6.2 * away;
    headPitch = -1.1;
    headRoll = -3.6 * away;
    bodyX = -0.8 * away;
  } else if (ATTENTION.mode === 'up') {
    eyeX = -0.12 + Math.sin(now / 1700) * 0.04;
    eyeY = 0.38;
    headYaw = -1.8;
    headPitch = 3.2;
    headRoll = 2.2;
  } else if (ATTENTION.mode === 'soft') {
    eyeX = 0.18;
    eyeY = -0.2;
    headYaw = 2.4;
    headPitch = -1.8;
    headRoll = 3.8;
    bodyX = -0.45;
  } else if (ATTENTION.mode === 'side') {
    const side = ATTENTION.modeSide;
    eyeX = -0.3 * side;
    eyeY = -0.05;
    headYaw = -4 * side;
    headPitch = 0.8;
    headRoll = 4.8 * side;
    bodyX = 0.9 * side;
  } else if (ATTENTION.mode === 'corner') {
    const side = ATTENTION.modeSide;
    eyeX = 0.66 * side;
    eyeY = 0.1 + Math.sin(now / 1900) * 0.04;
    headYaw = 13.5 * side;
    headPitch = 1.4;
    headRoll = -7.5 * side;
    bodyX = 2.3 * side;
  } else if (ATTENTION.mode === 'inspect') {
    eyeX = 0.12 + Math.sin(now / 1300) * 0.08;
    eyeY = -0.38;
    headYaw = 2.5 * ATTENTION.modeSide;
    headPitch = -4.2;
    headRoll = 6.5 * ATTENTION.modeSide;
    bodyX = -0.9;
  } else if (ATTENTION.mode === 'listen') {
    eyeX = 0.08;
    eyeY = 0.18;
    headYaw = 1.6 * ATTENTION.modeSide;
    headPitch = 2.5;
    headRoll = 8.5 * ATTENTION.modeSide;
    bodyX = 0.7 * ATTENTION.modeSide;
  } else {
    // 桌面宠大多数时候没有窗口焦点。调度器启用后，这一层仍要保持眼珠和
    // 头部缓慢游移，不能在两次较大的待机动作之间重新变回盯屏幕的木偶。
    eyeX = Math.sin(now / 3300 + 0.5) * 0.16 +
      Math.sin(now / 6900 + 1.4) * 0.07;
    eyeY = -0.03 + Math.sin(now / 4300 + 0.4) * 0.08;
    headYaw = Math.sin(now / 2800) * 3.2 +
      Math.sin(now / 5900 + 1.1) * 1.2;
    headPitch = Math.sin(now / 2600 + 0.7) * 1.8;
    headRoll = Math.sin(now / 3100 + 1.4) * 3.1;
    bodyX = Math.sin(now / 4700 + 0.9) * 0.55;
  }

  // 眼跳不再只属于 screen 模式。其它自主视线也会在目标附近做很小的
  // 随机校正，避免想事情、看角落或聆听时眼球像被钉死。
  if (!cursorLead && !talking) {
    const saccadeGain = ATTENTION.mode === 'screen' ? 1 : 0.24;
    eyeX += SAC.x * saccadeGain;
    eyeY += SAC.y * saccadeGain * 0.8;
  }

  // 可爱的转头不是横着平移：先微微收下巴，延迟几十毫秒再横向转过去，
  // 同时带一点侧倾。鼠标越快，这个弧线越短，但不会丢掉动作的形状。
  const desiredYaw = headYaw;
  if (!ATTENTION.arcActive && now >= ATTENTION.nextArc &&
      Math.abs(desiredYaw - ATTENTION.targetYaw) > 2.4) {
    const delta = desiredYaw - ATTENTION.targetYaw;
    ATTENTION.arcActive = true;
    ATTENTION.arcStart = now;
    ATTENTION.arcFrom = ATTENTION.targetYaw;
    ATTENTION.arcTo = desiredYaw;
    ATTENTION.arcDuration = clamp(560 - ATTENTION.response * 240, 280, 560);
    ATTENTION.arcDip = 3.15 + Math.min(1.55, Math.abs(delta) * 0.075) -
      ATTENTION.response * 1.15;
    ATTENTION.arcRoll = Math.min(7.1, 3.25 + Math.abs(delta) * 0.11) *
      Math.sign(delta || 1);
    ATTENTION.nextArc = now + 180;
  }
  ATTENTION.targetYaw = desiredYaw;
  if (ATTENTION.arcActive) {
    const arcP = clamp(
      (now - ATTENTION.arcStart) / Math.max(1, ATTENTION.arcDuration),
      0, 1
    );
    const delayed = smoothStep(clamp((arcP - 0.22) / 0.78, 0, 1));
    headYaw = ATTENTION.arcFrom +
      (ATTENTION.arcTo - ATTENTION.arcFrom) * delayed;
    const envelope = Math.sin(Math.PI * arcP);
    headPitch -= ATTENTION.arcDip * envelope;
    headRoll += ATTENTION.arcRoll * envelope;
    if (arcP >= 1) ATTENTION.arcActive = false;
  }

  if (!IDLE_BEHAVIOR_ENABLED && now >= ATTENTION.nextTilt) {
    ATTENTION.tiltStart = now;
    ATTENTION.tiltUntil = now + 1600 + Math.random() * 1200;
    ATTENTION.tiltSign = Math.random() < 0.5 ? -1 : 1;
    ATTENTION.tiltAmount = 15 + Math.random() * 5;
    ATTENTION.nextTilt = ATTENTION.tiltUntil + 700 + Math.random() * 1500;
    console.log('[pet] ambient tilt ' +
      (ATTENTION.tiltAmount * ATTENTION.tiltSign).toFixed(1) + 'deg ' +
      'direct=' +
      clamp(
        ATTENTION.tiltAmount * ATTENTION.tiltSign * HEAD_ROLL_OUTPUT_GAIN,
        -HEAD_ROLL_OUTPUT_LIMIT,
        HEAD_ROLL_OUTPUT_LIMIT
      ).toFixed(1) + 'deg ' +
      Math.round(ATTENTION.tiltUntil - ATTENTION.tiltStart) + 'ms');
  }
  let cuteTilt = 0;
  let tiltDip = 0;
  if (now < ATTENTION.tiltUntil) {
    const p = (now - ATTENTION.tiltStart) /
      Math.max(1, ATTENTION.tiltUntil - ATTENTION.tiltStart);
    const envelope = Math.sin(Math.PI * clamp(p, 0, 1));
    cuteTilt = envelope * ATTENTION.tiltAmount * ATTENTION.tiltSign;
    tiltDip = envelope * 1.9;
  }

  headYaw += Math.sin(now / 4100) * 0.55;
  headPitch -= tiltDip;
  headRoll += cuteTilt + Math.sin(now / 3700 + 1.7) * 0.55;

  ATTENTION.eyeX = eyeX;
  ATTENTION.eyeY = eyeY;
  ATTENTION.headYaw = headYaw;
  ATTENTION.headPitch = headPitch;
  ATTENTION.headRoll = headRoll;
  ATTENTION.bodyX = bodyX;
  return {
    eyeX, eyeY, headYaw, headPitch, headRoll, bodyX, cursorLead,
    arc: ATTENTION.arcActive,
  };
}

function choosePerformance(st) {
  const m = (st && st.mood) || {};
  const v = Number(m.valence ?? 0);
  const a = Number(m.arousal ?? 0);
  const e = Number(m.energy ?? 65);
  const c = Number(m.clinginess ?? m.cling_adj ?? 0);
  const d = Number(m.dominance ?? 0);
  const baseLook = pickLook(st, '').look;
  const emo = String((st && st.emo) || '') + ' ' +
    String((st && st.mood_line) || '') + ' ' + String((st && st.body) || '');
  const scores = POINT_ACTIONS.filter((show) =>
    !PERF.recentPoints.includes(show.id) &&
    (!show.neutralFaceOnly || ['neutral', 'smile', 'happy'].includes(baseLook))
  ).map((show) => {
    let w = actionTierWeight(show);
    if (v > 18 && ['happy', 'wave', 'sway', 'glance', 'rabbit_giggle', 'wink'].includes(show.id)) w += 2;
    if (v < -18 && ['shy', 'chest', 'nod', 'grass'].includes(show.id)) w += 1.8;
    if (a > 60 && ['happy', 'recoil', 'finger', 'sway'].includes(show.id)) w += 1.6;
    if (e < 38 && ['nod', 'chest', 'grass', 'sway'].includes(show.id)) w += 1.5;
    if (e < 38 && show.id === 'doze_off') w += 4.5;
    if (e >= 55 && show.id === 'doze_off') w *= 0.08;
    if (c > 32 && ['shy', 'chest', 'lean', 'wave'].includes(show.id)) w += 1.7;
    if (d > 12 && ['turn', 'finger', 'smile'].includes(show.id)) w += 1.3;
    if (show.id === 'explore_home' || show.id === 'monocle_inspect') w += 1.2;
    if (show.id === 'pot_helmet' || show.id === 'circle_eyes') w += 0.3;
    if (/开心|高兴|笑|得意/.test(emo) &&
        ['happy', 'wave', 'sway', 'rabbit_giggle', 'wink'].includes(show.id)) w += 2;
    if (/难过|哭|委屈|低落/.test(emo) && ['shy', 'chest', 'grass'].includes(show.id)) w += 2;
    return { show, w };
  });
  let pick = Math.random() * scores.reduce((sum, item) => sum + item.w, 0);
  let chosen = scores[scores.length - 1].show;
  for (const item of scores) {
    pick -= item.w;
    if (pick <= 0) { chosen = item.show; break; }
  }
  PERF.recentPoints.push(chosen.id);
  if (PERF.recentPoints.length > 5) PERF.recentPoints.shift();
  return chosen;
}

// 小表演：按频率等级和当前情绪抽取；手的进退交给模型自带过渡，
// 头和身体的关键帧另行叠演。
function maybePerform(now, talking) {
  if (!model) return;

  if (PERF.active) {
    const elapsed = now - PERF.start;
    const action = PERF.active;
    if (action.motion && action.motion.exit && !PERF.exitSent &&
        elapsed >= Math.max(1500, action.duration - 1150)) {
      playModelMotion(action.motion.exit, 3);
      PERF.exitSent = true;
    }
    if (elapsed >= action.duration) {
      finishPerformance(now);
    }
    return;
  }

  // 正常运行时，点式待机动作只能由 behavior scheduler 启动；这里只负责
  // 推进已经开始的表演，避免旧随机入口在 2-4 秒后再次抽动作。
  if (IDLE_BEHAVIOR_ENABLED) return;

  // 情绪脚本已经接管这一小段表演；正在收尾的自主手势仍让它自然结束。
  if (LIVE2D.active || LIVE2D.next) return;
  if (motionDirectorOwnsIdle(now)) return;
  if (talking || (lastState && lastState.__perf) || now < PERF.next) return;
  const action = choosePerformance(lastState);
  startPerformance(action, now);
}

function buildWant(now, st, talking, dt) {
  const m = (st && st.mood) || {};
  const v = Number(m.valence ?? 0);
  const a = Number(m.arousal ?? 0);
  const e = Number(m.energy ?? 65);
  const rawClinginess = Number(m.clinginess);
  const c = Number.isFinite(rawClinginess)
    ? rawClinginess
    : clamp((Number(m.cling_adj ?? 0) + 20) / 100, 0, 1) * 100;
  const d = Number(m.dominance ?? 0);
  const t = now / 1000;
  const idleLifeGain = IDLE_BEHAVIOR_ENABLED &&
    idleBehaviorFrame && idleBehaviorFrame.still ? 1.12 : 1;
  const screenLook = idleBehaviorScreenPose || {
    amount: 0, focus: 0, eyeX: 0, eyeY: 0, yaw: 0, pitch: 0, roll: 0, brow: 0,
  };

  const low = v < -20 ? clamp((-20 - v) / 70, 0, 1) : 0;      // 心情越低越耷拉
  const tired = e < 45 ? clamp((45 - e) / 45, 0, 1) : 0;
  const hype = a > 60 ? clamp((a - 60) / 40, 0, 1) : 0;
  const cling = clamp(c / 100, 0, 1);
  const lively = clamp(1.24 + clamp(e, 0, 100) * 0.002 +
    hype * 0.13 + (talking ? 0.05 : 0), 1.22, 1.52);
  const attentionGain = 1.08 + (lively - 1) * 0.38;
  const gestureGain = 1.22 + (lively - 1) * 0.58;
  const performanceGain = 1.1 + (lively - 1) * 0.48;
  const live = live2dPose(now);
  const touch = touchPose(now, dt);
  const externalFace = live2dFaceLook() || touchFaceLook();
  const emotionVisual = pickLook(st, externalFace);
  const { look, shake } = emotionVisual;
  const sleeping = emotionVisual.sleeping === true;
  const sleepWeight = sleeping
    ? clamp(Number(emotionVisual.sleepWeight ?? 1), 0, 1)
    : 0;
  const motionMask = 1 - sleepWeight * 0.9;
  const footwear = footwearPose(now);
  const suppressMicro = sleeping || emotionVisual.emotionLocked === true ||
    emotionVisual.persistentHeartEyes === true;
  const persistentHeartEyes = emotionVisual.persistentHeartEyes === true;
  const preset = LOOKS[look] || {};
  if (!IDLE_BEHAVIOR_ENABLED) updateMotionDirector(now, st, talking);

  // ---- 注意力 ----
  // 屏幕坐标向下为正，这个模型的视线向上为正；光标只是注意力的提示，不是缰绳。
  const att = updateAttention(now, talking);
  const microAllowed = !externalFace && !talking &&
    emotionVisual.microAllowed !== false &&
    ['neutral', 'smile', 'happy'].includes(look);
  const microFace = microFacePose(now, att, microAllowed, suppressMicro);
  const gest = microGesture(now, talking, st, look);
  const perf = performancePose(now);
  if (!IDLE_BEHAVIOR_ENABLED) updateBigIdle(now, st, talking);
  const big = !IDLE_BEHAVIOR_ENABLED || AMBIENT_BIG.active
    ? bigIdlePose(now)
    : bigIdleZero();
  const eyeEnergyScale = clamp(Number(emotionVisual.eyeOpenScale ?? 1), 0, 1);
  const _eyeOpen = sleeping ? 0 : blinkOpen(now) *
    eyeEnergyScale * (1 - low * 0.12);
  const eyeL = sleeping ? 0 : clamp(
    _eyeOpen * perf.eyeLScale * gest.eyeLScale * live.eyeLScale * touch.eyeLScale, 0, 1
  );
  const eyeR = sleeping ? 0 : clamp(
    _eyeOpen * perf.eyeRScale * gest.eyeRScale * live.eyeRScale * touch.eyeRScale, 0, 1
  );
  const focus = clamp(Math.max(
    perf.focus,
    live.focus,
    touch.focus,
    Number(gest.focus) || 0,
    Number(screenLook.focus) || 0
  ), 0, 1);
  const focusEyeX = live.focus >= perf.focus ? live.eyeX : perf.eyeX;
  const focusEyeY = live.focus >= perf.focus ? live.eyeY : perf.eyeY;
  const bigYawBlend = clamp(Number(big.yawBlend) || 0, 0, 1);
  const eyeX = clamp(
    att.eyeX * (1 - focus) + focusEyeX * focus + gest.eyeX + touch.eyeX +
      big.eyeX + screenLook.eyeX + footwear.eyeX * motionMask, -1, 1
  ) * (sleeping ? 0.06 : 1);
  const eyeY = clamp(
    att.eyeY * (1 - focus) + focusEyeY * focus + gest.eyeY + touch.eyeY +
      big.eyeY + screenLook.eyeY + footwear.eyeY * motionMask, -1, 1
  ) * (sleeping ? 0.04 : 1) - (sleeping ? 0.08 : 0);

  // 瞳孔先跑，头带着一点延迟追过去；身体再比头晚半拍，整体会更有生命感。
  const headYaw = softSaturate(
    (
      att.headYaw * (1 - focus * 0.7) * attentionGain * (1 - bigYawBlend) +
      gest.yaw * gestureGain + perf.yaw * performanceGain + live.yaw * performanceGain +
      touch.yaw + big.yaw +
      Math.sin(t * 0.93) * 0.9 * idleLifeGain +
      screenLook.yaw + footwear.yaw
    ) * motionMask +
    sleepWeight * Math.sin(t * 0.23 + 0.6) * 0.65,
    35,
    0.82
  );
  const headPitch = softSaturate(HEAD_PITCH_GAIN * (
    (
      att.headPitch * (1 - focus * 0.7) * attentionGain +
      gest.pitch * gestureGain + perf.pitch * performanceGain +
      live.pitch * performanceGain + touch.pitch + big.pitch -
      low * 8 - tired * 4.5 +
      (Math.sin(t * 0.7) * 1.8 + Math.sin(t * 1.83 + 0.4) * 0.65) * idleLifeGain +
      screenLook.pitch + footwear.pitch
    ) * motionMask -
    sleepWeight * (7.2 + Math.sin(t * 0.32) * 0.45)
  ), HEAD_PITCH_LIMIT, 0.82);
  const sway = (Math.sin(t * 0.39) * 4.5 +
    Math.sin(t * 0.71 + 1.1) * 1.9 +
    Math.sin(t * 1.17 + 2.2) * 0.55) * idleLifeGain * motionMask;
  const headRoll = softSaturate(
    (
      att.headRoll * (1 - focus * 0.65) * attentionGain +
      gest.roll * gestureGain + perf.roll * performanceGain +
      live.roll * performanceGain + touch.roll + big.roll +
      (Math.sin(t * 0.31) * 2.3 + Math.sin(t * 1.06 + 1.4) * 0.75) * idleLifeGain +
      screenLook.roll +
      low * 3.5 - d * 0.04 + footwear.roll
    ) * motionMask +
    sleepWeight * (3.8 + Math.sin(t * 0.25 + 0.3) * 0.7),
    21,
    0.8
  );
  const headRollOutput = softSaturate(
    headRoll * HEAD_ROLL_OUTPUT_GAIN,
    HEAD_ROLL_OUTPUT_LIMIT,
    0.82
  );

  // Live2D 物理输入先把头、胸腔和饰物带起来；下半身在这条链之后
  // 再叠一层骨盆、腿和裙层动作，避免控制器对这个皮套的后半身不起作用。
  const weight = (Math.sin(t * 0.43) * 2.45 +
    Math.sin(t * 0.79 + 1.2) * 0.92 +
    Math.sin(t * 1.21 + 0.7) * 0.28) * idleLifeGain * motionMask;
  // 呼吸只有一个相位：胸口、身体轻抬和 ParamBreath 共用同一条曲线，
  // 再叠一条很小的二次起伏，避免看起来像两组独立正弦。
  const breathRate = sleeping
    ? 0.34
    : 0.82 + hype * 0.72 + (1 - low) * 0.12;
  const breath = 0.5 + 0.5 * Math.sin(
    t * breathRate
  );
  const breathGain = sleeping ? 1.28 : 1;
  const aliveY = ((breath - 0.5) * (0.9 + hype * 0.28) * breathGain +
    Math.sin(t * (1.16 + hype * 0.65) + 0.8) *
    (0.18 + hype * 0.1) * (sleeping ? 0.2 : 1)) * motionMask -
    sleepWeight * 0.42;
  const forward = (
    perf.bodyPZ + gest.bodyPZ + live.bodyPZ + touch.bodyPZ +
    big.bodyPZ + (tired * -1.2) + (cling * 1.1) + footwear.bodyZ
  ) * motionMask - sleepWeight * 1.35;
  const attentionX = att.bodyX * 1.16 * motionMask;
  const positionX = weight + attentionX +
    (
      gest.bodyX * 0.72 + gest.bodyPX * gestureGain + perf.bodyX * performanceGain +
      perf.bodyPX * performanceGain + live.bodyX * performanceGain +
      live.bodyPX * performanceGain + touch.bodyX + touch.bodyPX +
      big.bodyX + big.bodyPX * gestureGain + footwear.bodyX
    ) * motionMask +
    sleepWeight * Math.sin(t * 0.23 + 0.6) * 0.18;
  const positionY = aliveY + (
    gest.bodyY * gestureGain + gest.bodyPY * gestureGain +
    perf.bodyY * performanceGain + perf.bodyPY * performanceGain +
    live.bodyY * performanceGain + live.bodyPY * performanceGain +
    touch.bodyY + touch.bodyPY + touch.pitch * 0.22
  ) * motionMask +
    Math.sin(t * 0.61 + 0.4) * 0.45 * idleLifeGain * motionMask;
  const positionZ = forward * performanceGain +
    (gest.bodyZ * gestureGain +
    perf.bodyZ * 0.45 * performanceGain +
    live.bodyZ * performanceGain + touch.bodyZ +
    Math.sin(t * 0.47) * 0.75 * idleLifeGain) * motionMask;
  const leanInput = softSaturate((
    gest.lean * gestureGain +
    perf.lean * 0.72 * performanceGain +
    live.lean * 0.72 * performanceGain +
    touch.lean + big.lean * gestureGain +
    (cling - 0.5) * 0.9 + footwear.lean
  ) * motionMask + forward * 0.5, 7, 0.82);
  const lower = updateLowerBody(now, dt, {
    positionX, forward, e, tired, hype, cling, sleeping,
    breath,
    response: ATTENTION.response, lively,
    headYaw, headPitch, headRoll, attentionX,
  }, perf, big, footwear);

  const want = {
    // 眼睛
    'ParamEyeBallX': eyeX,
    'ParamEyeBallY': eyeY,
    'ParamEyeLOpen': eyeL,
    'ParamEyeROpen': eyeR,

    // 物理输入：头和身体主动作
    'AngleX': softSaturate(headYaw + sway * 0.24, 37, 0.86),
    'AngleY': headPitch,
    'AngleZ': headRoll,
    // 直接驱动头骨侧倾。AngleZ 继续供物理计算头发，ParamAngleZ 保证整颗头真的歪过去。
    'ParamAngleZ': headRollOutput,

    // 物理输入：重心、起伏、前倾。裙摆和腿由这些输入带动。
    'PositionX': softSaturate(positionX, 10, 0.84),
    'PositionY': softSaturate(positionY, 6.5, 0.84),
    'PositionZ': softSaturate(positionZ, 10, 0.84),
    'LeanInput': softSaturate(leanInput, 7, 0.82),

    // 呼吸：兴奋时快而浅，蔫时慢而沉
    'ParamBreath': breath,

    // 嘴
    'ParamMouthOpenY': sleeping
      ? 0.025 + breath * 0.018
      : VOICE.playing
      ? clamp(0.025 + VOICE.mouth * 0.92 + perf.mouthOpen + live.mouthOpen, 0, 1)
      : talking
      ? 0.18 + 0.34 * Math.abs(Math.sin(t * 12.5))
      : clamp(0.03 + hype * 0.05 + gest.mouthOpen + perf.mouthOpen +
          live.mouthOpen + touch.mouthOpen, 0, 1),
    'ParamMouthForm': clamp(v / 120 * 0.8 +
      (look === 'smile' || look === 'happy' ? 0.35 : 0) -
      low * 0.35 + gest.mouthForm + perf.mouthForm +
      live.mouthForm + touch.mouthForm, -1, 1),

    // 发抖（极端态由外面决定）
    'ParamShake': 0,
  };

  // 表情预设：先把所有表情开关清零，再叠上当前那一套
  for (const key of FACE_KEYS) want[key] = 0;
  for (const key of Object.keys(preset)) want[key] = preset[key];
  applyTransientFace(
    want,
    [gest, perf],
    !externalFace &&
      emotionVisual.allowTransientFace !== false &&
      !sleeping &&
      ['neutral', 'smile', 'happy'].includes(look)
  );
  want['EyeSmile'] = clamp(
    Number(want['EyeSmile'] || 0) + gest.eyeSmile +
      perf.eyeSmile + live.eyeSmile + touch.eyeSmile,
    0,
    1
  );
  // 微表情最后叠加：不碰 key1..key13 等强表情开关，只给眉、嘴角和眼周
  // 增加几十分之一幅度的变化。情绪很强或正在说话时自动降到 14%。
  for (const key of MICRO_FACE_KEYS) {
    want[key] = clamp(
      Number(want[key] || 0) + Number(microFace[key] || 0),
      -1,
      1
    );
  }
  if (screenLook.brow > 0 && !suppressMicro) {
    want.ParamBrowLY = clamp(
      Number(want.ParamBrowLY || 0) + screenLook.brow,
      -1,
      1
    );
    want.ParamBrowRY = clamp(
      Number(want.ParamBrowRY || 0) + screenLook.brow * 0.55,
      -1,
      1
    );
  }
  want['EyeSmile'] = clamp(
    Number(want['EyeSmile'] || 0) + Number(microFace.eyeSmile || 0),
    0,
    1
  );
  // 病娇爱心眼是持续硬状态，最后落盘，避免被动作或瞬时开心脸覆盖。
  // 普通心动仍由 HEART_EYES 控制为短脉冲。
  applyHeartEyes(want, now, persistentHeartEyes);
  if (sleeping) {
    want['key4'] = 0;
    want['Param135'] = 0;
  }

  return {
    want,
    look,
    shake,
    emotionVisual,
    attention: att,
    microFace,
    engagement: engagementSnapshot(now),
    lower: lower.params,
    lowerRig: lower.rig,
  };
}

let legPartIndices = null;
function applyLegRig(core, rig) {
  if (!rig || !core) return;
  const m = core._model;
  const d = m.drawables;
  if (!legPartIndices) {
    const wanted = { Part18: -0.075, Part30: 0.075 };
    legPartIndices = [];
    for (let i = 0; i < m.parts.ids.length; i++) {
      if (m.parts.ids[i] in wanted) {
        legPartIndices.push({
          index: i,
          pivotX: wanted[m.parts.ids[i]],
          side: m.parts.ids[i] === 'Part30' ? 'left' : 'right',
          drawables: [],
          rest: [],
          lowY: Infinity,
          highY: -Infinity,
        });
      }
    }
    for (let i = 0; i < d.count; i++) {
      for (const leg of legPartIndices) {
        if (d.parentPartIndices[i] === leg.index) leg.drawables.push(i);
      }
    }
    for (const leg of legPartIndices) {
      for (const i of leg.drawables) {
        const vertices = d.vertexPositions[i];
        leg.rest.push(Float32Array.from(vertices));
        for (let k = 1; k < vertices.length; k += 2) {
          leg.lowY = Math.min(leg.lowY, vertices[k]);
          leg.highY = Math.max(leg.highY, vertices[k]);
        }
      }
      leg.rangeY = Math.max(0.001, leg.highY - leg.lowY);
      console.log('[pet] foot lock ' + leg.side +
        ' y=' + leg.lowY.toFixed(3) + '..' + leg.highY.toFixed(3));
    }
  }

  // 腿部顶点按原始高度做一条连续蒙皮曲线：只有最底部的鞋底权重为 0，
  // 越往腿根权重越接近 1。没有固定高度分界，所以不会在小腿中间折成两段。
  // 这个钩子必须晚于 coreModel.update()，否则核心会把顶点重新算回去。
  for (const leg of legPartIndices) {
    const angle = Number(rig[leg.side] || 0) * Math.PI / 180;
    const lift = clamp(Number(rig[leg.side + 'Lift']) || 0, 0, 1);
    const liftSide = leg.side === 'left' ? 1 : -1;
    for (let n = 0; n < leg.drawables.length; n++) {
      const i = leg.drawables[n];
      const vertices = d.vertexPositions[i];
      const rest = leg.rest[n];
      for (let k = 0; k < vertices.length; k += 2) {
        const h = clamp((rest[k + 1] - leg.lowY) / leg.rangeY, 0, 1);
        const weight = smoothStep(h);
        const a = angle * weight;
        const cos = Math.cos(a);
        const sin = Math.sin(a);
        const x = vertices[k] - leg.pivotX;
        const y = vertices[k + 1] + 0.035;
        const posedX = leg.pivotX + x * cos - y * sin;
        const posedY = -0.035 + x * sin + y * cos;

        // 低处顶点以 rest 为锚，越往上越完整地跟随当前姿态。
        vertices[k] = rest[k] + (posedX - rest[k]) * weight;
        vertices[k + 1] = rest[k + 1] + (posedY - rest[k + 1]) * weight;
        if (lift > 0.0001) {
          const footWeight = 1 - smoothStep(h);
          vertices[k] += liftSide * 0.0035 * lift * footWeight;
          vertices[k + 1] += 0.016 * lift * footWeight;
        }
      }
    }
  }
}

function tickerFn(ticker) {
  const now = performance.now();
  const dt = lastFrameT ? Math.min(0.1, (now - lastFrameT) / 1000) : 0.016;
  lastFrameT = now;
  const st = lastState || {};
  tickVoiceAudio(dt);
  const talking = VOICE.playing || now < speakingUntil;

  // 皮套自带的一小块杂 mesh：UV 采样到纯黑处，渲染成一个黑方块（约 5x5 px）。
  // 直接把它的 UV 全指到贴图上的透明点；顶点/贴图都不动，最省事也最稳。
  const STRAY = [513, 514, 515, 516];
  const DEAD_UV = [0.002, 0.002];
  const hideStrayMark = (core) => {
    try {
      const d = core && core._model && core._model.drawables;
      if (!d || !d.vertexUvs) return;
      for (const i of STRAY) {
        const us = d.vertexUvs[i];
        if (!us) continue;
        for (let k = 0; k < us.length; k += 2) { us[k] = DEAD_UV[0]; us[k + 1] = DEAD_UV[1]; }
      }
    } catch (e) {}
  };

  if (!model) return;
  syncIdleBehavior(now, talking);
  maybePerform(now, talking);
  const built = buildWant(now, st, talking, dt);
  const pose = smoothPose(built.want, dt);
  const core = model.internalModel.coreModel;
  const inputs = {};
  const finals = {};
  for (const key of Object.keys(pose)) {
    if (INPUT_KEYS.has(key)) inputs[key] = pose[key];
    else finals[key] = pose[key];
  }

  const _fy = Number(new URLSearchParams(location.search).get('yaw') || 'NaN');
  if (!isNaN(_fy)) inputs['AngleX'] = _fy;
  liveFrame = {
    inputs,
    finals,
    lower: built.lower,
    lowerRig: built.lowerRig,
    now,
    shake: built.shake,
    pure: new URLSearchParams(location.search).get('pure') === '1',
  };
  // 这里只累计时间；真正动作、物理和顶点更新由渲染器在绘制前统一执行。
  const updateMs = Math.max(1, Math.min(33, (ticker && ticker.deltaMS) || 16.7));
  MODEL_MOTIONS.dt = updateMs / 1000;
  try { model.update(updateMs); } catch (e) {}
  hideStrayMark(core);   // 这一版皮套鼻梁上有一小块杂mesh（黑方块），把它的 UV 指到透明处

  if (dbgOn && now - lastDebugLogAt > 1200) {
    lastDebugLogAt = now;
    console.log('[pet] look=' + built.look +
      ' source=' + (built.emotionVisual && built.emotionVisual.source || '-') +
      ' energy=' + Math.round(
        built.emotionVisual && built.emotionVisual.energy &&
        built.emotionVisual.energy.energy || 0
      ) +
      ' sleeping=' + (built.emotionVisual && built.emotionVisual.sleeping ? 1 : 0) +
      ' attention=' + built.attention.mode +
      ' yaw=' + Math.round(pose['AngleX'] || 0) + '°');
  }
}

function handleCursorSample(sample, now = performance.now(), localX = null, localY = null) {
  let x = Number(sample.x) || 0;
  let y = Number(sample.y) || 0;
  if (Number.isFinite(localX) && Number.isFinite(localY)) {
    const headX = (modelRect && modelRect.width > 0)
      ? (modelRect.x + modelRect.width * 0.5)
      : (petModelStage && Number.isFinite(petModelStage.x) ? petModelStage.x : window.innerWidth * 0.5);
    const headY = (modelRect && modelRect.height > 0)
      ? (modelRect.y + modelRect.height * 0.24)
      : (window.innerHeight * 0.5);
    const spanX = Math.max(260, window.innerWidth * 0.45);
    const spanY = Math.max(220, window.innerHeight * 0.45);
    x = clamp((localX - headX) / spanX, -2.5, 2.5);
    y = clamp((localY - headY) / spanY, -2.2, 2.2);
  }
  const inside = !!sample.inside;
  if (!cursorSeen) {
    CURSOR.x = x;
    CURSOR.y = y;
    CURSOR.lastT = now;
    cursorNX = x;
    cursorNY = y;
    cursorInside = inside;
    cursorSeen = true;
    return;
  }

  const elapsed = clamp((now - CURSOR.lastT) / 1000, 0.016, 0.25);
  const dx = x - CURSOR.x;
  const dy = y - CURSOR.y;
  const instant = Math.hypot(dx, dy) / elapsed;
  CURSOR.x = x;
  CURSOR.y = y;
  CURSOR.lastT = now;
  CURSOR.speed += (instant - CURSOR.speed) *
    (1 - Math.exp(-elapsed / 0.11));
  if (Math.hypot(dx, dy) > 0.002) noteEngagement(now, 'pointer');

  cursorNX = x;
  cursorNY = y;
  cursorInside = inside;

  const mouseNear = inside ||
    (Math.abs(x) < 2.1 && Math.abs(y) < 1.8);
  const motionSpeed = Math.max(instant * 0.72, CURSOR.speed);
  const fast = clamp((motionSpeed - 0.4) / 1.45, 0, 1);
  if (mouseNear && fast > 0.01 && now >= CURSOR.cooldownUntil) {
    // 只有真正快速的鼠标甩动才拿走注意力；慢速拖动不再把她变成鼠标指针。
    noteEngagement(now, 'fast-cursor');
    CURSOR.cooldownUntil = now + 165;
    CURSOR.burstAt = now;
    CURSOR.burstEnergy = 0.36 + fast * 0.64;
    GESTURE.active = null;
    GESTURE.next = Math.max(GESTURE.next, now + 900);
    ATTENTION.mode = 'cursor';
    ATTENTION.seekUntil = Math.max(
      ATTENTION.seekUntil,
      now + 430 + fast * 500
    );
  } else if (!inside) {
    CURSOR.burstEnergy *= 0.985;
  }
}

function capturePoseDataUrl() {
  if (!app || !model || !app.renderer || !app.renderer.plugins.extract) return '';
  const source = app.renderer.plugins.extract.canvas(model);
  if (!source || !source.width || !source.height || !source.toDataURL) return '';

  // extract.canvas 会按高分屏渲染分辨率导出一张数千像素的大图，而且角色周围
  // 有大片透明留白。先在缩略图上找 alpha 包围盒，再裁掉留白以长边 720 导出。
  let cropX = 0;
  let cropY = 0;
  let cropWidth = source.width;
  let cropHeight = source.height;
  try {
    const probeScale = Math.min(1, 320 / Math.max(source.width, source.height));
    const probe = document.createElement('canvas');
    probe.width = Math.max(1, Math.round(source.width * probeScale));
    probe.height = Math.max(1, Math.round(source.height * probeScale));
    const probeContext = probe.getContext('2d', { willReadFrequently: true });
    probeContext.drawImage(source, 0, 0, probe.width, probe.height);
    const pixels = probeContext.getImageData(0, 0, probe.width, probe.height).data;
    let minX = probe.width;
    let minY = probe.height;
    let maxX = -1;
    let maxY = -1;
    for (let y = 0; y < probe.height; y++) {
      for (let x = 0; x < probe.width; x++) {
        if (pixels[(y * probe.width + x) * 4 + 3] <= 16) continue;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
    if (maxX >= minX && maxY >= minY) {
      const padX = Math.max(3, (maxX - minX) * 0.045);
      const padY = Math.max(3, (maxY - minY) * 0.035);
      const left = Math.max(0, Math.floor((minX - padX) / probeScale));
      const top = Math.max(0, Math.floor((minY - padY) / probeScale));
      const right = Math.min(source.width, Math.ceil((maxX + padX) / probeScale));
      const bottom = Math.min(source.height, Math.ceil((maxY + padY) / probeScale));
      if (right > left && bottom > top) {
        cropX = left;
        cropY = top;
        cropWidth = right - left;
        cropHeight = bottom - top;
      }
    }
  } catch (e) {}

  const maxSide = 720;
  const scale = Math.min(1, maxSide / Math.max(cropWidth, cropHeight));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(cropWidth * scale));
  canvas.height = Math.max(1, Math.round(cropHeight * scale));
  const context = canvas.getContext('2d');
  if (!context) return '';
  context.fillStyle = '#f3f6fb';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = 'high';
  context.drawImage(
    source,
    cropX, cropY, cropWidth, cropHeight,
    0, 0, canvas.width, canvas.height
  );
  return canvas.toDataURL('image/png');
}

async function selfCheckPose(note = '') {
  const image = capturePoseDataUrl();
  if (!image) return { ok: false, err: 'capture unavailable' };
  let saved = '';
  try {
    if (window.pet && window.pet.saveShot) saved = await window.pet.saveShot(image);
  } catch (e) {}
  const result = {
    ok: true,
    note: String(note || ''),
    local_shot: saved,
  };
  window.__petLastSelfcheck = result;
  console.log('[pet] selfcheck ' + (saved || 'captured'));
  return result;
}

// 2026-12-06：renderSettings 必须在 boot() 里被访问之前完成初始化（let 的 TDZ 会中断模型加载）
let renderSettings = { fps: 24, quality: 'medium', mouseFollow: true };

// ---------- 加载模型 ----------
async function boot() {
  // 尾巴外侧的柔光属于原画；台阶来自 Live2D 默认过粗的 256 轮廓裁切遮罩。
  try {
    if (PIXI.settings) {
      if (PIXI.MIPMAP_MODES) PIXI.settings.MIPMAP_TEXTURES = PIXI.MIPMAP_MODES.OFF;   // t875：关掉 mipmap，边缘不再被平均成毛
      if (PIXI.SCALE_MODES) PIXI.settings.SCALE_MODE = PIXI.SCALE_MODES.LINEAR;
    }
  } catch (e) {}
  app = new PIXI.Application({
    backgroundAlpha: 0,
    preserveDrawingBuffer: true, // 像素级命中检测需要读回 WebGL 缓冲
    antialias: false, // 全屏透明画布关闭 4×MSAA 避免 gpu-process 吃掉 400+ MB 显存镜像；Live2D 贴图已走 LINEAR 过滤
    powerPreference: 'low-power',
    resolution: Math.min(1.5, window.devicePixelRatio || 1),
    autoDensity: true,
    resizeTo: window,
    view: undefined,
  });
  stageEl.appendChild(app.view);
  // 桌宠只做待机、微表情和口型，60fps 的透明窗口会白烧接近一个 CPU 核心。
  // 默认 24fps，具体数值由设置页的「桌宠表现」决定（renderSettings.fps）。
  const initialFps = (typeof renderSettings !== 'undefined' && renderSettings.fps) || 24;
  try {
    if (app.ticker) {
      app.ticker.maxFPS = initialFps;
      console.log('[pet] fps cap=' + app.ticker.maxFPS);
    }
  } catch (e) {}
  // app 建好之后再读一次设置，渲染质量（resolution）这时才能生效
  try { setTimeout(() => { try { loadRenderSettings(); } catch (e) {} }, 0); } catch (e) {}
  try {
    const cv = app.view;
    console.log('[pet] v=t872 dpr=' + window.devicePixelRatio +
      ' res=' + app.renderer.resolution +
      ' css=' + window.innerWidth + 'x' + window.innerHeight +
      ' canvas=' + cv.width + 'x' + cv.height);
  } catch (e) {}


  try {
    model = await PIXI.live2d.Live2DModel.from('../model2/fish.model3.json', {
      autoUpdate: false,
      autoInteract: false,
    });
  } catch (e) {
    console.error('模型加载失败', e);
    document.title = 'MODELERR ' + (e && e.message);
    return;
  }

  try {
    model.internalModel.renderer.setClippingMaskBufferSize(1024);
    console.log('[pet] mask=' +
      model.internalModel.renderer.getClippingMaskBufferSize());
  } catch (e) {
    console.warn('[pet] mask size failed', e);
  }
  await initModelMotionLayers();
  model.internalModel.on('afterMotionUpdate', applyLiveInputs);
  model.internalModel.on('beforeModelUpdate', applyLiveFinals);
  // Pixi 版 Live2D 内部只暴露 beforeModelUpdate；核心顶点算完以后没有专用事件。
  // 包住 coreModel.update，在它完成之后再摆腿，避免下一帧把腿的顶点覆盖回去。
  const petCore = model.internalModel.coreModel;
  if (!petCore.__petLegRigWrapped) {
    const originalCoreUpdate = petCore.update.bind(petCore);
    petCore.update = () => {
      originalCoreUpdate();
      if (liveFrame) {
        if (FORM_STATE.moving) legPartIndices = null;
        else applyLegRig(petCore, liveFrame.lowerRig);
      }
    };
    petCore.__petLegRigWrapped = true;
  }

  model.anchor.set(0.5, 1);
  app.stage.addChild(model);
  try {
    if (window.pet && window.pet.displayLayout) {
      overlayDisplayInfo = await window.pet.displayLayout();
    }
    // 恢复最后一条鱼的屏幕坐标（窗口内位置 = 屏幕坐标 - 窗口位置）
    if (!petModelStage && window.pet && typeof window.pet.getModelPos === 'function') {
      try {
        const mp = await window.pet.getModelPos();
        if (mp && Number.isFinite(mp.x) && Number.isFinite(mp.y)) {
          petModelStage = clampModelStage({ x: mp.x - window.screenX, y: mp.y - window.screenY });
        }
      } catch (e3) {}
    }
    layout();
  } catch (e) { document.title = 'LAYOUTERR ' + e.message; }

  model.autoUpdate = false;
  if (new URLSearchParams(location.search).get('nophys') === '1') {
    try { model.internalModel.physics = null; } catch (e) {}
    try { model.internalModel.motionManager.stopAllMotions(); } catch (e) {}
    console.log('[pet] physics off');
  }
  if (typeof model.update === 'function') {
    app.ticker.add((ticker) => {
      __frames++;
      try { tickerFn(ticker); }
      catch (e) {
        if (!window.__petTickerErrorLogged) {
          window.__petTickerErrorLogged = true;
          console.error('[pet] TICKERR ' + e.message);
        }
      }
    });
  } else {
    app.ticker.add(tickerFn);
  }

  try { tickerFn({ deltaMS: 16 }); } catch (e) { console.error('[pet] TICKERR ' + e.message); }
  window.addEventListener('resize', () => {
    if (chatTransitioning) return;
    if (petModelStage) petModelStage = clampModelStage(petModelStage);
    dockAnchorDirty = true;
    layout();
    scheduleStarRelocate([0, 110]);
  });
  initStageBoundsSync();
  let latestMainBounds = null;
  window.__setLatestMainBounds = (b) => { if (b && Number.isFinite(b.x)) latestMainBounds = b; };
  window.__getLatestMainBounds = () => latestMainBounds;
  if (window.pet && window.pet.onCursor) {
    window.pet.onCursor((d) => {
      if (!d) return;
      if (Number.isFinite(d.bx) && Number.isFinite(d.by) && Number.isFinite(d.bw) && d.bw > 0) {
        latestMainBounds = { x: d.bx, y: d.by, width: d.bw, height: d.bh };
      }
      const localX = (Number.isFinite(d.lx) && Number.isFinite(d.bw) && d.bw > 0)
        ? (d.lx / d.bw) * window.innerWidth
        : (Number(d.x) + 1) * window.innerWidth / 2;
      const localY = (Number.isFinite(d.ly) && Number.isFinite(d.bh) && d.bh > 0)
        ? (d.ly / d.bh) * window.innerHeight
        : (Number(d.y) + 1) * window.innerHeight / 2;
      lastPointer = { x: localX, y: localY };
      handleCursorSample(d, performance.now(), localX, localY);
      if (typeof renderSettings === 'object' && renderSettings && renderSettings.mouseFollow !== false && model && typeof model.focus === 'function') {
        try { model.focus(localX, localY); } catch {}
      }
      if (!dragging && !chatPanelDrag) {
        if (d.inside) {
          try { applyPointerInteraction(localX, localY); } catch {}
        } else {
          setIgnore(true);
        }
      }
      if (!window.__cursorLogged) { window.__cursorLogged = 1; console.log('[pet] cursor feed ok', d.x.toFixed(2), d.y.toFixed(2)); }
    });
  }
  
// QQ 等截图工具会捕获鼠标，桌宠收不到 mouseup，拖拽状态会卡住。
// 这里在每次新点击前、以及鼠标重新进入窗口时强制复位，保证之后还能点。
function resetStuckDragState() {
  if (!dragging && !pressState) return;
  if (dragging) {
    dragging = false;
    PET_DRAG.active = false;
    // 窗口不移动，无需通知主进程；这里只保留本地状态收尾
    if (stageEl) stageEl.style.cursor = dragEnabled ? 'grab' : 'pointer';
  }
  pressState = null;
}
window.addEventListener('pointerdown', resetStuckDragState, true);
window.addEventListener('mouseenter', resetStuckDragState, true);

// QQ 等程序会打断 mousemove 事件流，导致整窗穿透状态卡在"忽略鼠标"。
// 这里定期用最后一次已知鼠标位置重算一次，保证鼠标回到她身上时能立刻恢复点击。
setInterval(() => {
  // 面板打开期间必须保持可点击，否则鼠标一离开面板就会误开穿透
  if (panelEl && panelEl.classList.contains('on')) { setIgnore(false); return; }
  if (!lastPointer) return;
  try { applyPointerInteraction(lastPointer.x, lastPointer.y); } catch {}
}, 400);
document.addEventListener('mouseenter', resetStuckDragState, true);
window.addEventListener('mousemove', (e) => {
    mouseNX = (e.clientX / Math.max(1, window.innerWidth)) * 2 - 1;
    mouseNY = (e.clientY / Math.max(1, window.innerHeight)) * 2 - 1;
    lastPointer = { x: e.clientX, y: e.clientY };
  });
  window.__fishpet = {
    capturePose: capturePoseDataUrl,
    selfCheck: selfCheckPose,
    emotion: () => ({
      state: lastState,
      visual: currentEmotionVisual,
    }),
    idleBehavior: () => idleBehaviorScheduler
      ? idleBehaviorScheduler.snapshot(performance.now())
      : null,
    triggerScreenLook: (requestId) => {
      if (!idleBehaviorScheduler) return false;
      lastScreenLookRequestAt = performance.now();
      idleBehaviorScheduler.requestScreen(performance.now(), {
        requestId: String(requestId || 'debug-screen'),
        reason: 'debug',
        durationMs: 3200,
      });
      return true;
    },
  };
  if (window.pet && typeof window.pet.onScreenLook === 'function') {
    window.pet.onScreenLook((details) => {
      if (!idleBehaviorScheduler) return;
      lastScreenLookRequestAt = performance.now();
      idleBehaviorScheduler.requestScreen(performance.now(), {
        requestId: details && details.requestId,
        reason: 'screen-request',
        durationMs: 3200,
      });
      console.log('[pet] screen look requested ' +
        String((details && details.requestId) || '-'));
    });
  }
  if (new URLSearchParams(location.search).get('selfcheck') === '1') {
    setTimeout(() => {
      selfCheckPose('启动后的自动动作截图自检。')
        .catch((e) => console.log('[pet] selfcheck failed ' + e.message));
    }, 3500);
  }
  subscribeAgentEvents();
  startEmotionDashboardPolling();
  refreshAgentStatus();
  setInterval(refreshAgentStatus, AGENT_POLL_MS);
  refreshOverlayPlacement();
}

let chatLayoutInfo = null;
let chatTransitioning = false;
let overlayDisplayInfo = null;
let dockAnchorInitialized = false;
let dockAnchorDirty = true;
const CHAT_PANEL_POSITION_KEY = 'fishpet.chat.panelPosition.v1';
let manualChatPanelPosition = (() => {
  try {
    // 面板位置只在本次打开期间有效，重开时回到模型旁的默认位置。
    localStorage.removeItem(CHAT_PANEL_POSITION_KEY);
  } catch (e) {}
  return null;
})();
const PANEL_DESKTOP_WIDTH = 430;
const PANEL_DESKTOP_HEIGHT = 566;
const EMOTION_DASHBOARD_WIDTH = 440;

function getMainWindowOrigin(layout) {
  const lb = layout && layout.bounds && Number.isFinite(layout.bounds.x) ? layout.bounds : null;
  const mb = typeof window.__getLatestMainBounds === 'function' ? window.__getLatestMainBounds() : null;
  const b = lb || (mb && Number.isFinite(mb.x) ? mb : null);
  return {
    x: b ? b.x : window.screenX,
    y: b ? b.y : window.screenY,
    width: (b && Number.isFinite(b.width) && b.width > 0) ? b.width : window.innerWidth,
    height: (b && Number.isFinite(b.height) && b.height > 0) ? b.height : window.innerHeight,
  };
}

function clampChatPanelPosition(left, top, width, height) {
  const margin = 8;
  const layout = chatLayoutInfo || overlayDisplayInfo;
  const origin = getMainWindowOrigin(layout);
  const hasWorkArea = layout && layout.workArea;
  const viewW = origin.width || window.innerWidth;
  const viewH = origin.height || window.innerHeight;
  const minLeft = hasWorkArea
    ? Math.max(margin, layout.workArea.x - origin.x + margin)
    : margin;
  const minTop = hasWorkArea
    ? Math.max(margin, layout.workArea.y - origin.y + margin)
    : margin;
  const maxLeft = hasWorkArea
    ? Math.min(
        viewW - width - margin,
        layout.workArea.x + layout.workArea.width - origin.x - width - margin
      )
    : viewW - width - margin;
  const maxTop = hasWorkArea
    ? Math.min(
        viewH - height - margin,
        layout.workArea.y + layout.workArea.height - origin.y - height - margin
      )
    : viewH - height - margin;
  return {
    left: Math.round(Math.max(minLeft, Math.min(Math.max(minLeft, maxLeft), left))),
    top: Math.round(Math.max(minTop, Math.min(Math.max(minTop, maxTop), top))),
  };
}

// PET_MODEL_STAGE：模型被拖到窗口边缘时，把窗口中心移到相邻显示器（跨屏跳）
function handleModelStageEdge(x, y, ev) {
  if (!window.pet || typeof window.pet.moveStageTo !== 'function') return;
  if (PET_DRAG.edgeJumped) return;  // 一次拖拽只跳一次，避免无限跳屏
  const w = window.innerWidth;
  const h = window.innerHeight;
  const margin = 40;
  let dir = null;
  if (x >= w - margin - 2) dir = { outRight: true };
  else if (x <= margin + 2) dir = { outLeft: true };
  else if (y >= h - margin - 2) dir = { outBottom: true };
  else if (y <= margin + 2) dir = { outTop: true };
  if (!dir) return;
  const nowEdge = performance.now();
  if (PET_DRAG.lastJumpAttemptAt && nowEdge - PET_DRAG.lastJumpAttemptAt < 350) return;
  PET_DRAG.lastJumpAttemptAt = nowEdge;
  PET_DRAG.pendingJumpEv = ev ? { screenX: ev.screenX, screenY: ev.screenY, clientX: ev.clientX, clientY: ev.clientY } : null;
  window.pet.moveStageTo(dir);
}
// PET_MODEL_STAGE：把模型锚点夹进当前窗口。
// 显示器数量/分辨率变化，或旧存档里的坐标来自另一块屏时，锚点会落在窗口外，
// 模型就被窗口裁掉，屏幕上只剩一个透明窗——看起来就是「鱼不见了」。
function clampModelStage(stage) {
  const margin = 40;
  const maxX = Math.max(margin, window.innerWidth - margin);
  const maxY = window.innerHeight + Math.round(845 * 0.3728);
  const rawX = stage && Number.isFinite(stage.x) ? stage.x : window.innerWidth / 2;
  const rawY = stage && Number.isFinite(stage.y) ? stage.y : maxY;
  return {
    x: clamp(rawX, margin, maxX),
    y: clamp(rawY, 0, maxY),
  };
}
function layout(forceOpen) {
  if (!model) return;
  const w = window.innerWidth;
  const h = window.innerHeight;
  // 开合聊天面板只改变 DOM 布局，画布尺寸通常完全没变。Pixi 每次 resize
  // 都会重配 framebuffer，即使宽高相同也可能让透明窗口闪掉一帧。
  if (app.renderer.screen.width !== w || app.renderer.screen.height !== h) {
    app.renderer.resize(w, h);
  }
  const open = typeof forceOpen === 'boolean'
    ? forceOpen
    : panelEl.classList.contains('on');
  // 系统窗口固定覆盖工作区；桌宠按独立的 stageBounds 定位。
  // 聊天框开合和拖动只改 DOM，不再触发布局换锚。
  const stage = chatLayoutInfo && chatLayoutInfo.baseBounds
    ? chatLayoutInfo.baseBounds
    : overlayDisplayInfo && overlayDisplayInfo.stageBounds;
  // 尺寸按显示器工作区校准。stageBounds 只负责锚点和位置，存档高度
  // 不能再决定角色大小，否则全新 profile 会比长期使用的 profile 小很多。
  // PET_MODEL_FIT：模型按当前窗口高度缩放，窗口本身就是模型的可视范围
  const referenceHeight = h;
  // 0.985 与旧版当前桌面 profile 的实际高度对齐；换显示器时仍按屏幕比例稳定缩放。
  const scaleHeight = referenceHeight * 0.985;
  const s = ((scaleHeight * 0.99) / model.internalModel.originalHeight) * (modelSize / DEFAULT_MODEL_SIZE);
  model.scale.set(s);
  // PET_MODEL_STAGE：窗口固定，模型位置由拖拽维护；首次进入时默认居中贴底。
  // 初始锚点 = 窗口高 + 透明偏移，让脚正好贴窗口底（与任务栏无关）
  // 从 localStorage 恢复模型位置（拖到哪，重启后还在哪）
  if (!petModelStage) {
    const savedStage = (() => { try { return JSON.parse(localStorage.getItem('petModelStage') || 'null'); } catch { return null; } })();
    petModelStage = clampModelStage(
      savedStage && Number.isFinite(savedStage.x) && Number.isFinite(savedStage.y) ? savedStage : null
    );
  }
  const modelX = petModelStage.x;
  const modelY = petModelStage.y;
  model.position.set(modelX, modelY);

  // 记下她在屏幕上的范围，用来判断鼠标是不是在她身上
  const b = model.getBounds();
  modelRect = { x: b.x, y: b.y, width: b.width, height: b.height };
  const layoutKey = s.toFixed(5) + '|' + modelX.toFixed(2) + '|' + modelY.toFixed(2);
  if (layoutKey !== lastModelLayoutKey) {
    lastModelLayoutKey = layoutKey;
    invalidateHitMask();
    scheduleHitMaskRebuild(70);
    try {
      if (!window.__modelRectLogged || Date.now() - window.__modelRectLogged > 1500) {
        window.__modelRectLogged = Date.now();
        console.log('MODELRECT x=' + Math.round(modelRect.x) + ' y=' + Math.round(modelRect.y) +
          ' w=' + Math.round(modelRect.width) + ' h=' + Math.round(modelRect.height) +
          ' win=' + window.innerWidth + 'x' + window.innerHeight);
      }
    } catch (e2) {}
  }
}

function positionChatPanel(info) {
  if (!info || !info.bounds || !info.workArea || !info.modelScreen) return;
  const { bounds, workArea, modelScreen } = info;
  const margin = info.margin || 8;
  const gap = info.gap || 12;
  const viewportLeft = Math.max(workArea.x, bounds.x);
  const viewportTop = Math.max(workArea.y, bounds.y);
    const winW = (bounds && Number.isFinite(bounds.width) && bounds.width > 0) ? bounds.width : window.innerWidth;
  const winH = (bounds && Number.isFinite(bounds.height) && bounds.height > 0) ? bounds.height : window.innerHeight;
  const viewportRight = Math.min(workArea.x + workArea.width, bounds.x + winW);
  const viewportBottom = Math.min(workArea.y + workArea.height, bounds.y + winH);
  const width = Math.min(
    info.panelWidth || PANEL_DESKTOP_WIDTH,
    Math.max(1, viewportRight - viewportLeft - margin * 2)
  );
  const height = Math.min(
    PANEL_DESKTOP_HEIGHT,
    Math.max(1, viewportBottom - viewportTop - margin * 2)
  );
  // 聊天框贴着模型上半身，不再固定到屏幕顶边。
  const topTarget = modelScreen.top - 2;
  let nextLeft;
  let nextTop;
  let side = info.side;
  if (manualChatPanelPosition) {
    const manual = clampChatPanelPosition(
      manualChatPanelPosition.left,
      manualChatPanelPosition.top,
      width,
      height
    );
    manualChatPanelPosition = manual;
    nextLeft = manual.left;
    nextTop = manual.top;
    side = manual.left + width / 2 < (modelScreen.left + modelScreen.right) / 2
      ? 'left'
      : 'right';
  } else {
    const leftRoom = Math.max(0, modelScreen.left - viewportLeft - margin);
    const rightRoom = Math.max(0, viewportRight - modelScreen.right - margin);
    const needed = width + gap;
    if (side === 'left' && leftRoom < needed && rightRoom >= needed) {
      side = 'right';
    } else if (side === 'right' && rightRoom < needed && leftRoom >= needed) {
      side = 'left';
    } else if (leftRoom < needed && rightRoom < needed) {
      side = rightRoom >= leftRoom ? 'right' : 'left';
    }
    let leftScreen = side === 'left'
      ? modelScreen.left - gap - width
      : modelScreen.right + gap;
    leftScreen = Math.max(
      viewportLeft + margin,
      Math.min(viewportRight - margin - width, leftScreen)
    );
    const topScreen = Math.max(
      viewportTop + margin,
      Math.min(viewportBottom - margin - height, topTarget)
    );
    nextLeft = Math.round(leftScreen - bounds.x);
    nextTop = Math.round(topScreen - bounds.y);
  }
  panelEl.dataset.side = side;
  panelEl.style.left = Math.round(nextLeft) + 'px';
  panelEl.style.top = Math.round(nextTop) + 'px';
  panelEl.style.right = 'auto';
  panelEl.style.bottom = 'auto';
  panelEl.style.width = Math.round(width) + 'px';
  panelEl.style.height = Math.round(height) + 'px';
}

let chatPanelDrag = null;
let chatPanelCanvasReady = false;
let chatPanelCanvasExpansion = null;

function applyChatPanelDragPosition(screenX, screenY) {
  if (!chatPanelDrag) return;
  const origin = getMainWindowOrigin(chatLayoutInfo || overlayDisplayInfo);
  const screenLeft =
    chatPanelDrag.panelScreenLeft + screenX - chatPanelDrag.startScreenX;
  const screenTop =
    chatPanelDrag.panelScreenTop + screenY - chatPanelDrag.startScreenY;
  const rawLeft = screenLeft - origin.x;
  const rawTop = screenTop - origin.y;
  const next = clampChatPanelPosition(
    rawLeft,
    rawTop,
    chatPanelDrag.width,
    chatPanelDrag.height
  );
  manualChatPanelPosition = next;
  panelEl.style.left = next.left + 'px';
  panelEl.style.top = next.top + 'px';
  positionEmotionDashboard();
  // 拖着聊天/设置面板顶到屏幕边缘继续拉时，带动窗口一起跳到相邻显示器
  if (window.pet && typeof window.pet.moveStageTo === 'function' && !chatPanelDrag.edgeJumped) {
    let jumpDir = null;
    const pushPad = 24;
    if (screenX <= origin.x + 6 || rawLeft <= next.left - pushPad) jumpDir = { outLeft: true };
    else if (screenX >= origin.x + origin.width - 6 || rawLeft >= next.left + pushPad) jumpDir = { outRight: true };
    else if (screenY <= origin.y + 6 || rawTop <= next.top - pushPad) jumpDir = { outTop: true };
    else if (screenY >= origin.y + origin.height - 6 || rawTop >= next.top + pushPad) jumpDir = { outBottom: true };
    if (jumpDir) {
      const nowEdge = performance.now();
      if (!chatPanelDrag.lastJumpAttemptAt || nowEdge - chatPanelDrag.lastJumpAttemptAt >= 350) {
        chatPanelDrag.lastJumpAttemptAt = nowEdge;
        chatPanelDrag.pendingJump = { screenX, screenY };
        window.pet.moveStageTo(jumpDir);
      }
    }
  }
}

async function expandChatCanvasForPanelDrag() {
  // 主窗口从一开始就覆盖工作区，拖动聊天框不需要再扩窗口。
  chatPanelCanvasReady = true;
}

function finishChatPanelDrag() {
  if (!chatPanelDrag) return;
  chatPanelDrag = null;
  panelHeadEl.classList.remove('is-dragging');
  if (lastPointer) applyPointerInteraction(lastPointer.x, lastPointer.y);
}

function initChatPanelDrag() {
  if (!panelHeadEl || !panelEl) return;
  const startPanelDrag = (handleEl) => (event) => {
    if (event.button !== 0 || !panelEl.classList.contains('on')) return;
    if (event.target.closest('button, input, textarea, select, .view-tabs, .header-actions, [role="tab"]')) {
      return;
    }
    const rect = panelEl.getBoundingClientRect();
    const origin = getMainWindowOrigin(chatLayoutInfo || overlayDisplayInfo);
    chatPanelDrag = {
      pointerId: event.pointerId,
      startScreenX: event.screenX,
      startScreenY: event.screenY,
      panelScreenLeft: origin.x + rect.left,
      panelScreenTop: origin.y + rect.top,
      lastScreenX: event.screenX,
      lastScreenY: event.screenY,
      width: rect.width,
      height: rect.height,
      moved: false,
      edgeJumped: false,
      lastJumpAttemptAt: 0,
      pendingJump: null,
    };
    try { handleEl.setPointerCapture(event.pointerId); } catch (e) {}
    event.stopPropagation();
  };
  panelHeadEl.addEventListener('pointerdown', startPanelDrag(panelHeadEl));
  const settingsHeadingEl = document.querySelector('#settingsMenu .settings-heading');
  if (settingsHeadingEl) {
    settingsHeadingEl.style.cursor = 'grab';
    settingsHeadingEl.addEventListener('pointerdown', startPanelDrag(settingsHeadingEl));
  }
  window.addEventListener('pointermove', (event) => {
    if (!chatPanelDrag || event.pointerId !== chatPanelDrag.pointerId) return;
    if (!chatPanelDrag.moved) {
      const dx = event.screenX - chatPanelDrag.startScreenX;
      const dy = event.screenY - chatPanelDrag.startScreenY;
      if (dx * dx + dy * dy < 16) return;
      chatPanelDrag.moved = true;
      panelHeadEl.classList.add('is-dragging');
      if (!chatPanelCanvasReady) expandChatCanvasForPanelDrag();
    }
    chatPanelDrag.lastScreenX = event.screenX;
    chatPanelDrag.lastScreenY = event.screenY;
    applyChatPanelDragPosition(event.screenX, event.screenY);
    event.preventDefault();
  });
  window.addEventListener('pointerup', finishChatPanelDrag);
  window.addEventListener('pointercancel', finishChatPanelDrag);
  window.addEventListener('blur', finishChatPanelDrag);
}

function chatLayoutAtCurrentWindow(info) {
  if (!info || !info.bounds || !info.workArea || !model) return null;
  const b = model.getBounds();
  const panelWidth = PANEL_DESKTOP_WIDTH;
  const gap = 12;
  const margin = 8;
  const modelScreen = stableModelScreen(info, b);
  const leftRoom = Math.max(0, modelScreen.left - info.workArea.x - margin);
  const rightRoom = Math.max(0, info.workArea.x + info.workArea.width - modelScreen.right - margin);
  const needed = panelWidth + gap;
  // 自动避开屏幕边缘：靠左时面板开在右侧（P2），靠右时面板开在左侧（P3），避免遮住模型
  const side = leftRoom >= needed && leftRoom >= rightRoom
    ? 'left'
    : rightRoom >= needed
      ? 'right'
      : leftRoom >= needed
        ? 'left'
        : (rightRoom >= leftRoom ? 'right' : 'left');
  return {
    baseBounds: info.stageBounds || info.bounds,
    bounds: info.bounds,
    workArea: info.workArea,
    side,
    panelWidth,
    gap,
    margin,
    modelScreen,
  };
}

function stableModelScreen(info, bounds = model && model.getBounds()) {
  const centerX = info.bounds.x + model.position.x;
  // 透明外接框包含头饰、尾鳍等大面积空白，不能直接当身体边缘。
  // 使用稳定的上身宽度估算，保证每次重开聊天框都回到同一默认位置。
  const halfWidth = Math.min(124, Math.max(70, bounds.width * 0.26));
  return {
    left: centerX - halfWidth,
    right: centerX + halfWidth,
    top: info.bounds.y + bounds.y + bounds.height * 0.105,
    bottom: info.bounds.y + bounds.y + bounds.height * 0.646,
    centerX,
  };
}

function positionEmotionDashboard() {
  if (
    !emotionDashboardOpen ||
    !panelEl.classList.contains('on') ||
    !window.pet ||
    !window.pet.moveEmotionWindow
  ) return;
  const panelRect = panelEl.getBoundingClientRect();
    const emOrigin = getMainWindowOrigin(chatLayoutInfo || overlayDisplayInfo);
  window.pet.moveEmotionWindow({
    left: Math.round(emOrigin.x + panelRect.left),
    top: Math.round(emOrigin.y + panelRect.top),
    width: EMOTION_DASHBOARD_WIDTH,
    height: Math.round(panelRect.height),
  });
}

function applyStageBoundsChange(payload) {
  if (!payload || !payload.stageBounds) return;
  const currentBounds = payload.bounds
    ? payload.bounds
    : (overlayDisplayInfo && overlayDisplayInfo.bounds
      ? overlayDisplayInfo.bounds
      : {
          x: window.screenX,
          y: window.screenY,
          width: window.innerWidth,
          height: window.innerHeight,
        });
  if (payload.bounds && typeof window.__setLatestMainBounds === 'function') {
    window.__setLatestMainBounds(payload.bounds);
  }
  const newW = (currentBounds && Number.isFinite(currentBounds.width) && currentBounds.width > 0) ? currentBounds.width : window.innerWidth;
  const newH = (currentBounds && Number.isFinite(currentBounds.height) && currentBounds.height > 0) ? currentBounds.height : window.innerHeight;
  if (payload.jumpedDir) {
    PET_DRAG.edgeJumped = true;
    // 跳屏后重置光标速度基线，避免跨屏坐标突变触发假甩动
    cursorSeen = false;
    CURSOR.speed = 0;
    CURSOR.burstEnergy = 0;
    const maxY = newH + Math.round((model ? model.getBounds().height : 845) * 0.3728);
    const curX = petModelStage && Number.isFinite(petModelStage.x) ? petModelStage.x : newW / 2;
    const curY = petModelStage && Number.isFinite(petModelStage.y) ? petModelStage.y : maxY;
    let targetX = curX;
    let targetY = curY;
    if (payload.jumpedDir.outRight) targetX = Math.min(140, newW * 0.25);
    else if (payload.jumpedDir.outLeft) targetX = Math.max(newW - 140, newW * 0.75);
    else if (payload.jumpedDir.outBottom) targetY = Math.min(280, maxY);
    else if (payload.jumpedDir.outTop) targetY = Math.max(0, maxY - 140);
    petModelStage = {
      x: clamp(targetX, 40, Math.max(40, newW - 40)),
      y: clamp(targetY, 0, maxY),
    };
    try { localStorage.setItem('petModelStage', JSON.stringify(petModelStage)); } catch {}
    // 作废跳屏前仍在途的旧屏异步 refreshOverlayPlacement，防止旧坐标反写并清掉 dockAnchorDirty。
    overlayLayoutToken += 1;
    const jev = PET_DRAG.pendingJumpEv;
    if (jev) {
      if (pressState) {
        pressState.screenX = jev.screenX;
        pressState.screenY = jev.screenY;
        pressState.clientX = jev.clientX;
        pressState.clientY = jev.clientY;
      }
      PET_DRAG.origin = { x: petModelStage.x, y: petModelStage.y };
      PET_DRAG.lastScreenX = jev.screenX;
      PET_DRAG.lastScreenY = jev.screenY;
      PET_DRAG.pendingJumpEv = null;
    }
    if (chatPanelDrag) {
      chatPanelDrag.edgeJumped = true;
      const margin = 12;
      const pw = chatPanelDrag.width || PANEL_DESKTOP_WIDTH;
      const ph = chatPanelDrag.height || PANEL_DESKTOP_HEIGHT;
      let entryLeft = Math.round((newW - pw) / 2);
      let entryTop = Math.round(Math.max(margin, (newH - ph) / 2));
      if (payload.jumpedDir.outRight) entryLeft = margin;
      else if (payload.jumpedDir.outLeft) entryLeft = Math.max(margin, newW - pw - margin);
      else if (payload.jumpedDir.outBottom) entryTop = margin;
      else if (payload.jumpedDir.outTop) entryTop = Math.max(margin, newH - ph - margin);
      manualChatPanelPosition = { left: entryLeft, top: entryTop };
      const pj = chatPanelDrag.pendingJump || { screenX: chatPanelDrag.lastScreenX, screenY: chatPanelDrag.lastScreenY };
      chatPanelDrag.startScreenX = pj.screenX;
      chatPanelDrag.startScreenY = pj.screenY;
      chatPanelDrag.panelScreenLeft = currentBounds.x + entryLeft;
      chatPanelDrag.panelScreenTop = currentBounds.y + entryTop;
      chatPanelDrag.pendingJump = null;
    } else {
      // 拖着桌宠跳屏时清除旧屏的手动面板坐标，让打开的聊天/设置面板跟着一起跳到新屏
      manualChatPanelPosition = null;
    }
  }
  overlayDisplayInfo = {
    ...(overlayDisplayInfo || {}),
    bounds: currentBounds,
    stageBounds: payload.stageBounds,
    workArea: payload.workArea || (overlayDisplayInfo && overlayDisplayInfo.workArea),
  };
  if (payload.settledAfterJump && petModelStage) {
    petModelStage = clampModelStage(petModelStage);
    try { localStorage.setItem('petModelStage', JSON.stringify(petModelStage)); } catch {}
  }
  dockAnchorDirty = true;
  layout();
  if (chatLayoutInfo) {
    const b = model ? model.getBounds() : null;
    chatLayoutInfo = {
      ...chatLayoutInfo,
      bounds: currentBounds,
      baseBounds: payload.stageBounds,
      workArea: payload.workArea || chatLayoutInfo.workArea,
      modelScreen: b
        ? stableModelScreen({ bounds: currentBounds }, b)
        : chatLayoutInfo.modelScreen,
    };
  }
  if (panelEl.classList.contains('on') && chatLayoutInfo) {
    positionChatPanel(chatLayoutInfo);
    positionEmotionDashboard();
    if (payload.jumpedDir || payload.settledAfterJump) {
      requestAnimationFrame(() => {
        layout();
        if (panelEl.classList.contains('on') && chatLayoutInfo) {
          const b2 = model ? model.getBounds() : null;
          if (b2) chatLayoutInfo = { ...chatLayoutInfo, bounds: currentBounds, modelScreen: stableModelScreen({ bounds: currentBounds }, b2) };
          positionChatPanel(chatLayoutInfo);
          positionEmotionDashboard();
        }
      });
    }
  } else if (payload.jumpedDir || payload.settledAfterJump) {
    // 跳屏后（含 65ms 跨 DPI 校正后）强制按新屏重定位小星星，彻底避免同分辨率不触发 resize 或异分辨率飞出窗外。
    scheduleStarRelocate(payload.jumpedDir ? [0, 95, 220] : [0, 120]);
  }
  positionSpeechBubble();
  positionPhaseCapsule();
}

function initStageBoundsSync() {
  if (!window.pet || !window.pet.onStageBounds) return;
  window.pet.onStageBounds(applyStageBoundsChange);
}

// 收起状态的气泡仍按窗口与显示器工作区的交集夹紧，避免贴边时一起出屏。
let overlayLayoutToken = 0;
let starRelocateTimers = [];
function scheduleStarRelocate(delays = [0, 95, 220]) {
  for (const tid of starRelocateTimers) clearTimeout(tid);
  starRelocateTimers = [];
  overlayLayoutToken += 1;
  dockAnchorDirty = true;
  const runOnce = () => {
    dockAnchorDirty = true;
    try { refreshOverlayPlacement({ forceDock: true }); } catch {}
  };
  for (const ms of delays) {
    if (ms <= 0) {
      requestAnimationFrame(runOnce);
    } else {
      const tid = setTimeout(runOnce, ms);
      starRelocateTimers.push(tid);
    }
  }
}
function isDockOutOfViewport(dockSize) {
  if (!dockEl) return false;
  const vw = window.innerWidth || 0;
  const vh = window.innerHeight || 0;
  if (vw < 80 || vh < 80) return false;
  const curLeft = parseFloat(dockEl.style.left);
  const curTop = parseFloat(dockEl.style.top);
  if (!Number.isFinite(curLeft) || !Number.isFinite(curTop)) return true;
  return curLeft < 0 || curTop < 0 || curLeft > vw - Math.min(dockSize, 32) || curTop > vh - Math.min(dockSize, 32);
}
async function refreshOverlayPlacement(opts = {}) {
  if (!window.pet || !window.pet.displayLayout) return;
  if (opts && opts.forceDock) dockAnchorDirty = true;
  const token = ++overlayLayoutToken;
  try {
    if (panelEl.classList.contains('on') && chatLayoutInfo) {
      const current = await window.pet.displayLayout();
      if (!current || token !== overlayLayoutToken || !panelEl.classList.contains('on')) return;
      overlayDisplayInfo = current;
      const b = model ? model.getBounds() : null;
      chatLayoutInfo = b ? {
        ...chatLayoutInfo,
        baseBounds: current.stageBounds || chatLayoutInfo.baseBounds,
        bounds: current.bounds,
        workArea: current.workArea,
        modelScreen: stableModelScreen(current, b),
      } : chatLayoutInfo;
      layout();
      positionChatPanel(chatLayoutInfo);
      positionSpeechBubble();
      positionPhaseCapsule();
      return;
    }
    const info = await window.pet.displayLayout();
    if (
      !info ||
      token !== overlayLayoutToken ||
      panelEl.classList.contains('on')
    ) return;
    overlayDisplayInfo = info;
    if (petModelStage) {
      const clampedStage = clampModelStage(petModelStage);
      if (clampedStage.x !== petModelStage.x || clampedStage.y !== petModelStage.y) {
        petModelStage = clampedStage;
      }
    }
    if (info.stageBounds) layout();
    const { bounds, workArea: rawWorkArea } = info;
    const vw = Math.max(80, window.innerWidth || (bounds && bounds.width) || 800);
    const vh = Math.max(80, window.innerHeight || (bounds && bounds.height) || 600);
    let workArea = rawWorkArea;
    let visible = {
      left: Math.max(0, workArea.x - bounds.x),
      top: Math.max(0, workArea.y - bounds.y),
      right: Math.min(vw, workArea.x + workArea.width - bounds.x),
      bottom: Math.min(vh, workArea.y + workArea.height - bounds.y),
    };
    const visibleW = visible.right - visible.left;
    const visibleH = visible.bottom - visible.top;
    // 跨屏/DPI 切换瞬间 bounds 与 workArea 偶发短暂错位时，回退到当前视口，绝不直接 return 抛弃星星。
    if (visibleW < 80 || visibleH < 80) {
      visible = { left: 0, top: 0, right: vw, bottom: vh };
      workArea = { x: bounds.x, y: bounds.y, width: vw, height: vh };
    }

    const dockSize = Math.max(36, Math.round(dockEl.offsetWidth || 44));
    const dockMargin = 12;
    const modelBounds = model ? model.getBounds() : null;
    const modelScreen = modelBounds ? {
      left: bounds.x + modelBounds.x,
      right: bounds.x + modelBounds.x + modelBounds.width,
      top: bounds.y + modelBounds.y,
      bottom: bounds.y + modelBounds.y + modelBounds.height,
      centerX: bounds.x + model.position.x,
    } : null;
    const visibleModelLocal = modelRect ? {
  left: modelRect.x,
  top: modelRect.y,
  right: modelRect.x + modelRect.width,
  bottom: modelRect.y + modelRect.height,
} : null; // 星形跟随模型包围盒
    const visibleModelScreen = visibleModelLocal ? {
      left: bounds.x + visibleModelLocal.left,
      right: bounds.x + visibleModelLocal.right,
      top: bounds.y + visibleModelLocal.top,
      bottom: bounds.y + visibleModelLocal.bottom,
    } : modelScreen ? {
      // 首帧掩码还没生成时的保守回退。真实位置会在掩码完成后的下一次
      // refreshOverlayPlacement 中替换，避免把整个 GetBounds 当成可见身体。
      left: modelScreen.centerX - Math.min(124, Math.max(70, (modelScreen.right - modelScreen.left) * 0.26)),
      right: modelScreen.centerX + Math.min(124, Math.max(70, (modelScreen.right - modelScreen.left) * 0.26)),
      top: modelScreen.top + (modelScreen.bottom - modelScreen.top) * 0.105,
      bottom: modelScreen.top + (modelScreen.bottom - modelScreen.top) * 0.646,
    } : null;
    const upperHalfWidth = visibleModelScreen
      ? Math.min(124, Math.max(70, (visibleModelScreen.right - visibleModelScreen.left) * 0.26))
      : 0;
    const visibleCenterX = visibleModelScreen
      ? (visibleModelScreen.left + visibleModelScreen.right) / 2
      : 0;
    // 用头部上缘附近的一行真实像素取左右边界。聊天按钮放在头顶上方，
    // 水平方向贴着头发边缘，而不是仍按整张透明窗口或模型外接框定位。
    // 三个体型的头部在包围盒里的高度差别很大（Q 版头在 15% 处，体型 3 在 9%），
    // 所以扫描行高度按体型单独配置。
    const starCfg = STAR_DOCK_PER_FORM[FORM_STATE && FORM_STATE.index]
      || STAR_DOCK_PER_FORM[0];
    const scanLocalY = visibleModelScreen
      ? visibleModelScreen.top - bounds.y +
        (visibleModelScreen.bottom - visibleModelScreen.top) * starCfg.scanY
      : 0;
    const scanEdges = visibleModelScreen ? hitMaskEdgesAtLocalY(scanLocalY) : null;
    const bodyLeftScreen = visibleModelScreen
      ? scanEdges ? bounds.x + scanEdges.left : visibleCenterX - upperHalfWidth
      : 0;
    const bodyRightScreen = visibleModelScreen
      ? scanEdges ? bounds.x + scanEdges.right : visibleCenterX + upperHalfWidth
      : 0;
    const rightRoom = visibleModelScreen
      ? workArea.x + workArea.width - bodyRightScreen
      : 0;
    const leftRoom = visibleModelScreen
      ? bodyLeftScreen - workArea.x
      : 0;
    const visibleWidth = visibleModelScreen
      ? visibleModelScreen.right - visibleModelScreen.left
      : 0;
    const visibleHeight = visibleModelScreen
      ? visibleModelScreen.bottom - visibleModelScreen.top
      : 0;
    // 星星按「发际扫描行 + 相对间距」定位（2026-12-03 第 3 版，体型 3 的存档点）
    const headGap = visibleModelScreen
      ? Math.round(clamp(visibleWidth * 0.02, 6, 16))
      : 24;
    const dockTopInset = visibleModelScreen
      ? Math.round(visibleHeight * starCfg.topInset)
      : 60;
    const halfDock = dockSize / 2;
    const requiredRoom = dockSize + headGap + dockMargin;
    const canRight = rightRoom >= requiredRoom;
    const canLeft = leftRoom >= requiredRoom;
    const side = canRight ? 'right' : canLeft ? 'left' : (rightRoom >= leftRoom ? 'right' : 'left');
    const desiredScreenLeft = visibleModelScreen
      ? side === 'right'
        ? bodyRightScreen + headGap - halfDock
        : bodyLeftScreen - headGap - halfDock
      : workArea.x + workArea.width - dockMargin - dockSize;
    const desiredScreenTop = visibleModelScreen
      ? visibleModelScreen.top + dockTopInset - halfDock
      : workArea.y + dockMargin;
    const minLeft = Math.max(visible.left, workArea.x - bounds.x + dockMargin);
    const maxLeft = Math.max(minLeft, Math.min(visible.right - dockSize, workArea.x + workArea.width - bounds.x - dockMargin - dockSize));
    const minTop = Math.max(visible.top, workArea.y - bounds.y + dockMargin);
    const maxTop = Math.max(minTop, Math.min(visible.bottom - dockSize, workArea.y + workArea.height - bounds.y - dockMargin - dockSize));
    const clampedLeft = Math.max(minLeft, Math.min(maxLeft, desiredScreenLeft - bounds.x));
    const clampedTop = Math.max(minTop, Math.min(maxTop, desiredScreenTop - bounds.y));
    // 最终按当前真实视口硬钳制，保证星星绝对不会飞到窗口外被裁掉。
    const vpMaxLeft = Math.max(8, vw - dockSize - 8);
    const vpMaxTop = Math.max(8, vh - dockSize - 8);
    const dockLeft = Math.max(8, Math.min(vpMaxLeft, clampedLeft));
    const dockTop = Math.max(8, Math.min(vpMaxTop, clampedTop));
    const dockEscaped = isDockOutOfViewport(dockSize);
    const boundsViewportAligned = Math.abs((bounds.width || vw) - vw) <= 24 && Math.abs((bounds.height || vh) - vh) <= 64;
    // 只在首次拿到真实轮廓、布局变化、或检测到星星掉出当前视口时校准。角色待机摆头时
    // 命中掩码会周期性重建，但按钮固定在使用者看到的位置，不再跟着晃动。
    if ((dockAnchorDirty || dockEscaped) && (visibleModelLocal || !dockAnchorInitialized || dockEscaped)) {
      dockEl.classList.toggle('side-left', side === 'left');
      dockEl.style.left = Math.round(dockLeft) + 'px';
      dockEl.style.top = Math.round(dockTop) + 'px';
      dockEl.style.right = 'auto';
      dockEl.style.bottom = 'auto';
    }
    if (visibleModelLocal && boundsViewportAligned) {
      dockAnchorInitialized = true;
      dockAnchorDirty = false;
    }
    positionSpeechBubble();
    positionPhaseCapsule();
  } catch (e) {}
}

// ---------- 聊天 / 看板两层 ----------
// 聊天只展示 DSH 陪伴会话的快照与实时帧。本地缓存只用于断线时保留最后
// 一次真实画面，不再生成任何关键词回复，也不把工作会话混进来。
// v5 丢弃旧缓存里的思考正文。陪伴聊天只保留双方说出口的话，重连快照会补回正文。
const CHAT_STORE_KEY = 'fishpet.chat.real.v5';
const CHAT_STORE_MAX = 64;
let activeAppView = 'chat';
let chatHistory = [];
let chatHistorySessionId = '';
let storedChatCache = { sessionId: '', items: [] };
let chatSessions = [];
let chatBinding = null;
let chatConnected = false;
// Agent 处于「正在干活」的 phase 集合（历史版本遗失了这个常量）
const AGENT_ACTIVE_PHASES = new Set(['thinking', 'streaming', 'tool', 'waiting_approval']);

let chatPhase = 'offline';
let chatStreamSeen = false;
let chatIdlePolls = 0;
let chatTurn = null;
let chatSendPending = false;
let chatPendingSend = null;
let chatPendingTimer = null;
let chatTurnBubble = null;
let chatSessionFetchToken = 0;
let chatSessionsLoading = false;
let chatBindingEpoch = 0;
let chatSessionRetryTimer = null;
let chatSessionErrorShown = false;
let chatNewSessionBusy = false;
const chatSeenSeqs = new Set();

function clearChatPendingTimer() {
  if (!chatPendingTimer) return;
  clearTimeout(chatPendingTimer);
  chatPendingTimer = null;
}

function markChatPendingAccepted() {
  const pending = chatPendingSend;
  if (!pending) return;
  pending.accepted = true;
  chatSendPending = false;
  if (pending.node) pending.node.dataset.sentToDsh = 'true';
  clearChatPendingTimer();
}

function clearChatPendingSend() {
  clearChatPendingTimer();
  chatPendingSend = null;
  chatSendPending = false;
}

function readStoredChatState() {
  try {
    const raw = JSON.parse(localStorage.getItem(CHAT_STORE_KEY) || '{}');
    const value = raw && typeof raw === 'object' && Array.isArray(raw.items)
      ? raw.items
      : [];
    return {
      sessionId: raw && typeof raw === 'object' && raw.sessionId
        ? String(raw.sessionId)
        : '',
      items: value
        .filter((item) => item && (item.role === 'user' || item.role === 'assistant'))
        .map((item) => ({
          role: item.role,
          text: (item.role === 'assistant'
            ? humanizeAssistantVoice(item.text)
            : String(item.text || '')).slice(0, 6000),
          seq: Number.isFinite(Number(item.seq)) ? Number(item.seq) : null,
          turn: Number.isFinite(Number(item.turn)) ? Number(item.turn) : null,
          time: Number(item.time) || 0,
        }))
        .filter((item) => item.text.trim())
        .slice(-CHAT_STORE_MAX),
    };
  } catch {
    return { sessionId: '', items: [] };
  }
}

function saveStoredChat() {
  try {
    const items = chatHistory.slice(-CHAT_STORE_MAX).map((item) => ({
      role: item.role,
      text: String(item.text || ''),
      seq: item.seq,
      turn: item.turn,
      time: item.time,
    }));
    storedChatCache = { sessionId: chatHistorySessionId, items };
    localStorage.setItem(CHAT_STORE_KEY, JSON.stringify({
      version: 1,
      sessionId: chatHistorySessionId,
      items,
    }));
  } catch {}
}

storedChatCache = readStoredChatState();

function chatSessionTitle() {
  if (!chatBinding || !chatBinding.sessionId) return '';
  return String(chatBinding.title || chatBinding.shortLabel || '陪伴会话');
}

function setChatPresence(text) {
  if (!chatPresenceEl) return;
  chatPresenceEl.textContent = String(text || '');
  chatPresenceEl.hidden = !String(text || '').trim();
}

function chatCanSend() {
  return Boolean(
    chatConnected
    && !chatSendPending
    && !chatTurnBubble
    && !AGENT_ACTIVE_PHASES.has(chatPhase)
    && window.pet
    && typeof window.pet.agentSend === 'function'
  );
}

function chatCanStartNewSession() {
  return Boolean(
    chatConnected
    && !chatSessionsLoading
    && !chatNewSessionBusy
    && !chatSendPending
    && !chatTurnBubble
    && !AGENT_ACTIVE_PHASES.has(chatPhase)
    && window.pet
    && typeof window.pet.agentUnbind === 'function'
  );
}

function offlineModeText() {
  if (!appInfo.dshInstalled) return '桌面吉祥物模式 · 不需要 DSH';
  if (!appInfo.dshProfileFound) return '打开 DSH 后自动连接';
  if (!appInfo.dshPluginInstalled || appInfo.dshNeedsSetup) return '正在准备 DSH 连接';
  return '等待 DSH 启动 · 会自动连接';
}

function offlineModePlaceholder() {
  if (!appInfo.dshInstalled) return 'DSH 是可选的；现在她会乖乖陪在桌面';
  if (!appInfo.dshProfileFound) return '打开一次 DSH 后会自动连接';
  if (!appInfo.dshPluginInstalled || appInfo.dshNeedsSetup) return '正在自动准备聊天连接';
  return '打开 DSH 后就可以聊天';
}

function renderChatUi() {
  const title = chatSessionTitle();
  let presence = '';
  if (!chatConnected) presence = offlineModeText();
  else if (!title) presence = '可发送 · 首次将自动建立陪伴会话';
  else if (chatPhase === 'thinking') presence = `「${title}」正在想`;
  else if (chatPhase === 'streaming') presence = `「${title}」正在回复`;
  else if (chatPhase === 'tool') presence = `「${title}」正在用工具`;
  else if (chatPhase === 'waiting_approval') presence = `「${title}」等待审批`;
  else if (chatPhase === 'error') presence = `「${title}」上一轮出错`;
  else presence = title;
  setChatPresence(presence);
  if (chatGoEl) {
    chatGoEl.disabled = !chatCanSend();
    chatGoEl.title = chatCanSend()
      ? (title ? '发送到陪伴会话' : '发送后自动建立陪伴会话')
      : (chatConnected ? '等待当前轮次' : offlineModeText());
  }
  if (chatSayEl) {
    chatSayEl.disabled = !chatConnected;
    chatSayEl.placeholder = !chatConnected
      ? offlineModePlaceholder()
      : !title
        ? '发送后自动建立陪伴会话'
        : chatSendPending
          ? '消息已交给 DSH，正在等待…'
          : '说点什么…';
  }
  if (chatSessionPickEl) {
    chatSessionPickEl.disabled = !chatConnected || chatSessionsLoading;
    chatSessionPickEl.title = title ? `陪伴会话：${title}` : '陪伴会话与工作看板严格分开';
  }
  if (chatNewSessionEl) {
    chatNewSessionEl.disabled = !chatCanStartNewSession();
    chatNewSessionEl.setAttribute('aria-busy', chatNewSessionBusy ? 'true' : 'false');
    chatNewSessionEl.title = chatNewSessionBusy
      ? '正在准备新聊天'
      : !chatConnected
        ? 'DSH 连接后才能开始新聊天'
        : AGENT_ACTIVE_PHASES.has(chatPhase) || chatSendPending || chatTurnBubble
          ? '等这一轮结束后再开始新聊天'
          : '新聊天：保留旧会话，下一条消息时新建陪伴会话';
  }
  for (const button of chatSuggestionEls) {
    button.disabled = !chatConnected;
    button.title = chatConnected ? '' : offlineModePlaceholder();
  }
  if (chatStopEl) {
    const canStop = Boolean(
      chatConnected
      && chatBinding
      && AGENT_ACTIVE_PHASES.has(chatPhase)
      && window.pet
      && typeof window.pet.agentCancel === 'function'
    );
    chatStopEl.hidden = !canStop;
    chatStopEl.disabled = !canStop;
    chatStopEl.title = canStop ? '停止陪伴会话当前这一轮' : '当前没有进行中的陪伴回合';
  }
  if (metaEl && activeAppView === 'chat') {
    metaEl.textContent = !chatConnected
      ? '本地待机'
      : title
        ? (AGENT_ACTIVE_PHASES.has(chatPhase) ? '陪伴中' : 'DSH 在线')
        : '可自动建立陪伴会话';
    metaEl.title = title ? `陪伴会话：${title}` : '聊天和工作使用两条独立绑定';
  }
}

function createChatEntry(role, text, options = {}) {
  if (!chatLogEl) return null;
  const who = role === 'user' || role === 'me' ? 'me' : role === 'sys' ? 'sys' : 'her';
  const entry = document.createElement('article');
  entry.className = 'chat-entry ' + who;
  const meta = document.createElement('div');
  meta.className = 'chat-entry-meta';
  meta.textContent = who === 'me' ? '我' : who === 'her' ? currentPetName : '提示';
  const bubble = document.createElement('div');
  bubble.className = 'chat-entry-bubble message-body';
  bubble.textContent = String(text || '');
  entry.append(meta, bubble);
  if (options.sentToDsh) entry.dataset.sentToDsh = 'true';
  chatLogEl.appendChild(entry);
  if (who === 'me') {
    const quietHint = document.getElementById('chatQuietHint');
    if (quietHint) quietHint.remove();
  }
  chatLogEl.scrollTop = chatLogEl.scrollHeight;
  return entry;
}

function sanitizeUserBubbleText(value) {
  let text = String(value == null ? '' : value);
  text = text.replace(/^\u200B?\[\[FISH_CTX_START\]\][\s\S]*?\[\[FISH_CTX_END\]\]\u200B?\s*\r?\n?/g, '');
  // 兜底：若历史截断导致 [[FISH_CTX_END]] 丢失，彻底隐藏未闭合的系统上下文注入块
  text = text.replace(/^\u200B?\[\[FISH_CTX_START\]\][\s\S]*$/g, '');
  text = text.replace(/^(?:\[(?:背景参考|当前本机时间|日程参考|硬件参考|天气参考|屏幕参考)[^\]]*\]\s*\r?\n?)+/g, '');
  // 清理旧会话里因嵌套方括号或长度截断残留的人格卡协议/伙伴提示尾巴
  text = text.replace(/^[\s\S]{0,600}?(?:切勿生硬复述本提示。|不要向主人展示此提示。|不要提及此提示。)[）)]?\]\s*\r?\n?/g, '');
  text = text.replace(/【(?:自主逻辑漏洞自检协议|自动写入人格卡协议)】[\s\S]*$/g, '');
  text = text.replace(/\[\[(?:CAL_UPDATE|CAL_DELETE|CAL_CREATE|ROUTE_PLAN|LEDGER_ADD|REMIND_ADD|MAIL_ARCHIVE_EXEC|RULE_ADD|RULE_DEL|GAME_CAL_SET|ASK_AGY)\b[\s\S]*$/gi, '');
  return text.trim();
}

function appendChatEntry(role, text, options = {}) {
  const assistant = role === 'assistant' || role === 'her';
  const isUser = role === 'user' || role === 'me';
  const value = String(
    assistant ? humanizeAssistantVoice(text) : (isUser ? sanitizeUserBubbleText(text) : (text == null ? '' : text))
  ).trim();
  if (!value && !options.allowEmpty) return null;
  const entry = createChatEntry(role, value, options);
  if (entry && (role === 'user' || role === 'me' || role === 'assistant' || role === 'her')) {
    const body = messageBodyNode(entry);
    if (body && value) renderMessageMarkdown(body, value);
  }
  return entry;
}

function appendChatSystem(text) {
  return appendChatEntry('sys', text);
}

function chatTranscriptKey(item) {
  const seq = Number(item && item.seq);
  if (Number.isFinite(seq)) return String(item.role || '') + ':' + seq;
  return String(item.role || '') + ':local:' + String(item.text || '').slice(0, 80);
}

// 模型偶尔会把亲昵动作写成小说旁白。DSH 里的原消息不改，只在桌宠显示和
// 本地缓存这一层统一收口；帮助旧缓存、流式半截和最终消息都得到同样结果。
function humanizeAssistantVoice(value, options = {}) {
  let text = typeof value === 'string' ? value : '';
  if (!text) return '';
  text = text
    .replace(/\[\[(?:CAL_(?:UPDATE|DELETE|CREATE)|ROUTE_PLAN|LEDGER_ADD|REMIND_ADD|MAIL_ARCHIVE_EXEC|RULE_ADD|RULE_DEL)\b[^\]]*\]\]/gi, '')
    .replace(/\[\[(?:CAL_(?:UPDATE|DELETE|CREATE)|ROUTE_PLAN|LEDGER_ADD|REMIND_ADD|MAIL_ARCHIVE_EXEC|RULE_ADD|RULE_DEL)\b[^\]]*$/gi, '')
    .replace(/<[｜|\s]+DSML[｜|\s]+(?:function_)?calls\b[^>]*>[\s\S]*?<\/[｜|\s]+DSML[｜|\s]+(?:function_)?calls>/gi, '')
    .replace(/<[｜|\s]+DSML[｜|\s]+(?:function_)?calls\b[\s\S]*$/gi, '')
    .replace(/<[｜|\s]+DSML[｜|\s]+invoke\b[^>]*>[\s\S]*?<\/[｜|\s]+DSML[｜|\s]+invoke>/gi, '')
    .replace(/<[｜|\s]+DSML[｜|\s]+invoke\b[\s\S]*$/gi, '')
    .replace(/<\/?[｜|\s]+DSML[｜|\s]+[^>]*>/gi, '');
  if (/^\s*(?:cd\s+["']?[A-Za-z]:[/\\]|python(?:3)?\s+-c\s+|powershell(?:\.exe)?\s+-|curl\s+-[a-zA-Z]|node\s+-e\s+)/i.test(text)) {
    return '';
  }
  if (!text.trim()) return '';
  const partial = options && options.partial === true;

  const isActionNarration = (raw) => {
    const compact = String(raw || '')
      .trim()
      .replace(/^[，,、；;：:\s]+|[，,、；;：:\s]+$/g, '')
      .replace(/\s+/g, '');
    if (!compact) return true;
    const lead = /^(?:(?:又|先|再|轻轻|悄悄|飞快地|忍不住|突然|慢慢|乖乖|有点|小声|低声|得意地|心虚地|不好意思地|脸红地|迟疑地)[，,、\s]*)*/;
    const actionBody = /^(?:凑(?:近|过去|过来|上来|到)|亲(?:亲|了|着|一下|一口|住)|吻(?:了|着|一下|住)|mua|啵(?:啵|了|一下)|抱(?:抱|住|紧|了|着|一下)|搂(?:住|着|了|一下)|蹭(?:蹭|了|着|一下)|摸(?:摸|了|着|一下)|低(?:下|着)?头|抬(?:起|着)?头|歪(?:着|了)?头|点(?:了|着)?头|摇(?:了|着)?头|眨(?:了|着)?眼|坏笑|偷笑|轻笑|笑(?:笑|了|着|一下|一声|出声)|哭(?:了|着|出声)|看(?:着|了(?:一眼|一下)?|向|过来|过去)|盯(?:着|了)|瞥(?:了|着|一眼)|望(?:着|了|向)|退开|后退|靠近|转身|牵(?:住|着|手|了)|拉(?:住|着|过|了)|捏(?:了|着|一下)|戳(?:了|着|一下)|拍(?:拍|了|着|一下)|叹气|皱眉|脸红|咬唇|愣(?:了)?|呆(?:住|了)?|喘(?:了|着|口气)|哼(?:了|一声|着)|嘟囔(?:着|了)?|沉默|停顿|伸手|说(?:着|道|了一句|了一声)|抓(?:住|着|了)?|拿(?:起|着|了)?|放(?:下|在|着|了)|坐(?:下|着|回)|站(?:起|着)|走(?:进|出|向|过去|过来|了|着)|挥(?:手|了|着)?|招(?:手|了|着)?|敲(?:了|着|门|一下)|弹(?:了|着|一下))/i;
    const exactStage = /^(?:笑|哭|闹|哼|愣|呆|沉默|停顿|叹气|皱眉|脸红|咬唇|眨眼|点头|摇头|低头|抬头|歪头|吻|亲|抱|搂|蹭|摸|盯|瞥|望|牵|拉|捏|戳|拍|挥|招|敲|弹|说|看)$/;
    if (exactStage.test(compact)) return true;
    const rest = compact.replace(lead, '');
    if (actionBody.test(rest)) return true;
    const hasSubject = /^(?:她|他|我|主人|对方)/.test(compact);
    if (!hasSubject) return false;
    const afterSubject = compact
      .replace(/^(?:她|他|我|主人|对方)/, '')
      .replace(lead, '');
    return actionBody.test(afterSubject);
  };

  const spokenReplacement = (raw) => {
    const compact = String(raw || '').replace(/\s+/g, '');
    if (/(?:亲|吻|mua|啵)/i.test(compact)) return 'mua~ ';
    if (/蹭/.test(compact) && !/(?:抱|搂)/.test(compact)) return '蹭蹭~ ';
    if (/(?:抱|搂)/.test(compact)) return '抱~ ';
    return '';
  };

  const replaceStage = (whole, inner) => {
    if (!isActionNarration(inner)) return whole;
    return spokenReplacement(inner);
  };

  text = text.replace(/[（(]([^（）()\n]{1,180})[）)]/g, replaceStage);
  text = text.replace(/(?<!\*)\*([^*\n]{1,180})\*(?!\*)/g, replaceStage);

  const open = Math.max(text.lastIndexOf('（'), text.lastIndexOf('('));
  const close = Math.max(text.lastIndexOf('）'), text.lastIndexOf(')'));
  if (open > close) {
    const unfinished = text.slice(open + 1);
    if ((partial && !unfinished.trim()) || isActionNarration(unfinished)) text = text.slice(0, open);
  }
  const stars = [...text.matchAll(/\*/g)];
  if (stars.length % 2 === 1) {
    const starOpen = stars[stars.length - 1].index;
    const unfinished = text.slice(starOpen + 1);
    if ((partial && !unfinished.trim()) || isActionNarration(unfinished)) text = text.slice(0, starOpen);
  }

  return text
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/[ \t]+([，。！？；：、,.!?;:])/g, '$1')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/^[，,、；;：:\s]+/, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function splitAssistantLines(value) {
  const text = humanizeAssistantVoice(String(value == null ? '' : value)).trim();
  if (!text) return [];
  return text
    .replace(/\r\n?/g, '\n')
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean);
}

function appendChatAssistantLines(text, meta = {}) {
  const nodes = [];
  for (const line of splitAssistantLines(text)) {
    const node = appendChatEntry('her', line);
    if (!node) continue;
    node.dataset.chatTurn = meta.turn == null ? '' : String(meta.turn);
    node.dataset.chatSeq = meta.seq == null ? '' : String(meta.seq);
    nodes.push(node);
  }
  return nodes;
}

function appendChatHistory(item, options = {}) {
  if (!item || (item.role !== 'user' && item.role !== 'assistant')) return null;
  const rawText = String(item.text || '').slice(0, 6000);
  const value = {
    role: item.role,
    text: item.role === 'assistant' ? humanizeAssistantVoice(rawText) : rawText,
    seq: Number.isFinite(Number(item.seq)) ? Number(item.seq) : null,
    turn: Number.isFinite(Number(item.turn)) ? Number(item.turn) : null,
    time: Number(item.time) || Date.now(),
  };
  if (!value.text.trim()) return null;
  const key = chatTranscriptKey(value);
  const exists = chatHistory.some((current) => chatTranscriptKey(current) === key);
  if (!exists) {
    chatHistory.push(value);
    if (chatHistory.length > CHAT_STORE_MAX) chatHistory = chatHistory.slice(-CHAT_STORE_MAX);
    saveStoredChat();
    if (window.pet && typeof window.pet.recordChatArchiveTurn === 'function') {
      const sid = (typeof chatBinding !== 'undefined' && chatBinding && chatBinding.sessionId) ? String(chatBinding.sessionId) : 'default-chat';
      window.pet.recordChatArchiveTurn({ sessionId: sid, role: value.role, text: value.text, ts: value.time });
    }
  }
  if (options.render !== false && (!exists || options.renderAgain === true)) {
    if (value.role === 'user') appendChatEntry('me', value.text, { sentToDsh: true });
    else appendChatAssistantLines(value.text, value);
  }
  return value;
}

// 把聊天记录压成紧凑列表：跳过空文本，连续的非用户行合并成一段
function compactChatTranscriptItems(history) {
  const list = Array.isArray(history) ? history : [];
  const out = [];
  for (const entry of list) {
    if (!entry) continue;
    const text = String(entry.text || '');
    if (!text.trim()) continue;
    const prev = out.length ? out[out.length - 1] : null;
    if (prev && prev.role !== 'user' && entry.role !== 'user') {
      prev.text = prev.text + '\n' + text;
    } else {
      out.push({ role: entry.role, text, turn: entry.turn, seq: entry.seq });
    }
  }
  return out;
}

function renderChatHistory(options = {}) {
  if (!chatLogEl) return;
  if (chatTurnBubble && !options.force) return;
  chatLogEl.textContent = '';
  const items = compactChatTranscriptItems(chatHistory);
  for (const item of items) {
    if (item.role === 'user') {
      const node = appendChatEntry('me', item.text, { sentToDsh: true });
      if (node) {
        node.dataset.chatTurn = item.turn == null ? '' : String(item.turn);
        node.dataset.chatSeq = item.seq == null ? '' : String(item.seq);
      }
    } else {
      appendChatAssistantLines(item.text, item);
    }
  }
  if (!items.length) {
    const emptyHint = chatConnected
      ? (chatBinding ? '' : '发一条消息后，会自动建立陪伴会话。')
      : offlineModeText() + '。她会继续自己动、看鼠标和换表情。';
    if (emptyHint) appendChatSystem(emptyHint);
  }
  chatLogEl.scrollTop = chatLogEl.scrollHeight;
}

function clearChatSeenSeqs() {
  chatSeenSeqs.clear();
  for (const item of chatHistory) {
    if (Number.isFinite(Number(item.seq))) chatSeenSeqs.add(Number(item.seq));
  }
}

function seedChatTranscript(items) {
  if (chatTurnBubble) return;
  const pending = chatPendingSend;
  const next = compactChatTranscriptItems(Array.isArray(items) ? items : [])
    .map((item) => ({
      role: item.role,
      text: String(item.text || ''),
      seq: item.seq,
      turn: item.turn,
      time: Number(item.time) || 0,
    }))
    .filter((item) => item.text.trim())
    .slice(-CHAT_STORE_MAX);
  const lastUser = next.slice().reverse().find((item) => item.role === 'user');
  const snapshotContainsPending = Boolean(
    pending
    && lastUser
    && sanitizeUserBubbleText(lastUser.text) === sanitizeUserBubbleText(pending.text)
  );
  if (pending && pending.node && pending.node.isConnected) pending.node.remove();
  if (!pending || snapshotContainsPending) {
    chatPendingSend = null;
    chatSendPending = false;
    if (chatPendingTimer) {
      clearTimeout(chatPendingTimer);
      chatPendingTimer = null;
    }
  }
  chatHistory = next;
  chatHistorySessionId = chatBinding && chatBinding.sessionId ? String(chatBinding.sessionId) : '';
  saveStoredChat();
  clearChatSeenSeqs();
  renderChatHistory({ force: true });
  if (pending && !snapshotContainsPending) {
    pending.node = appendChatEntry('me', pending.text);
    chatPendingSend = pending;
    chatSendPending = true;
  }
}

function resetChatTurnBubble() {
  chatTurnBubble = null;
}

function discardChatTurnBubble() {
  const bubble = chatTurnBubble;
  if (bubble && bubble.node && bubble.node.isConnected) bubble.node.remove();
  resetChatTurnBubble();
}

function ensureChatTurnBubble() {
  if (chatTurnBubble && chatTurnBubble.node && chatTurnBubble.node.isConnected) {
    return chatTurnBubble;
  }
  if (!chatLogEl) return null;
  const node = createChatEntry('her', '', { allowEmpty: true });
  if (!node) return null;
  node.dataset.streaming = 'text';
  node.classList.add('typing');
  chatTurnBubble = { node, text: '' };
  return chatTurnBubble;
}

function appendChatDelta(text) {
  const chunk = String(text || '');
  if (!chunk) return;
  const bubble = ensureChatTurnBubble();
  if (!bubble) return;
  bubble.text = (bubble.text + chunk).slice(0, TURN_TEXT_LIMIT);
  const body = messageBodyNode(bubble.node);
  if (body) {
    body.textContent = humanizeAssistantVoice(bubble.text, { partial: true });
    body.hidden = false;
    body.classList.remove('is-markdown');
  }
  chatPhase = 'streaming';
  chatLogEl.scrollTop = chatLogEl.scrollHeight;
  renderChatUi();
}

function chatAssistantEntryIndex(turn) {
  const normalized = Number(turn);
  if (!Number.isFinite(normalized)) return -1;
  for (let index = chatHistory.length - 1; index >= 0; index -= 1) {
    const item = chatHistory[index];
    if (item && item.role === 'user') break;
    if (
      item
      && item.role === 'assistant'
      && Number.isFinite(Number(item.turn))
      && Number(item.turn) === normalized
    ) {
      return index;
    }
  }
  return -1;
}

function chatAssistantNodes(turn) {
  if (!chatLogEl || !Number.isFinite(Number(turn))) return [];
  return Array.from(chatLogEl.querySelectorAll('.chat-entry.her'))
    .filter((node) => node.dataset.chatTurn === String(Number(turn)));
}

function paintChatAssistantNode(node, value) {
  if (!node) return;
  node.classList.remove('typing');
  node.dataset.streaming = '';
  node.dataset.chatTurn = value.turn == null ? '' : String(value.turn);
  node.dataset.chatSeq = value.seq == null ? '' : String(value.seq);
  const body = messageBodyNode(node);
  const text = humanizeAssistantVoice(value.text);
  if (body) {
    if (text) {
      renderMessageMarkdown(body, text);
      body.hidden = false;
    } else {
      body.textContent = '';
      body.hidden = true;
    }
  }
  const thought = node.querySelector(':scope > .message-thought');
  if (thought) thought.remove();
}

function renderChatAssistantLines(value, options = {}) {
  const parts = splitAssistantLines(value.text);
  if (!parts.length) return [];

  const preferred = options.preferredNode && options.preferredNode.isConnected
    ? options.preferredNode
    : null;
  const existing = chatAssistantNodes(value.turn).filter((node) => node !== preferred);
  const unused = new Set(existing);
  let firstNode = preferred;
  if (!firstNode && unused.size) {
    firstNode = unused.values().next().value;
    unused.delete(firstNode);
  }

  const nodes = [];
  for (let index = 0; index < parts.length; index += 1) {
    let node = null;
    if (index === 0 && firstNode) {
      node = firstNode;
      firstNode = null;
    } else if (unused.size) {
      node = unused.values().next().value;
      unused.delete(node);
    } else {
      node = appendChatEntry('her', parts[index]);
    }
    if (!node) continue;
    paintChatAssistantNode(node, {
      ...value,
      text: parts[index],
    });
    nodes.push(node);
  }
  for (const node of unused) node.remove();
  if (chatLogEl) chatLogEl.scrollTop = chatLogEl.scrollHeight;
  return nodes;
}

function finalizeChatTurnBubble(fallbackText = '', options = {}) {
  const bubble = chatTurnBubble;
  const text = humanizeAssistantVoice(
    String(fallbackText || (bubble && bubble.text) || ''),
  ).trim();
  if (!text) {
    if (bubble && bubble.node) bubble.node.remove();
    resetChatTurnBubble();
    return null;
  }

  const turn = turnNumber(options.turn == null ? chatTurn : options.turn);
  const previousIndex = chatAssistantEntryIndex(turn);
  if (previousIndex >= 0) {
    const previous = chatHistory[previousIndex];
    const value = {
      role: 'assistant',
      text: text || previous.text,
      seq: options.seq == null ? previous.seq : Number(options.seq),
      turn,
      time: options.time || previous.time || Date.now(),
    };
    chatHistory[previousIndex] = value;
    saveStoredChat();
    if (options.render !== false) {
      renderChatAssistantLines(value, {
        preferredNode: bubble && bubble.node,
      });
    } else if (bubble && bubble.node && bubble.node.isConnected) {
      bubble.node.remove();
    }
    resetChatTurnBubble();
    return value;
  }

  const value = {
    role: 'assistant',
    text,
    seq: Number.isFinite(Number(options.seq)) ? Number(options.seq) : null,
    turn,
    time: options.time || Date.now(),
  };
  if (options.render !== false) {
    renderChatAssistantLines(value, {
      preferredNode: bubble && bubble.node,
    });
  } else if (bubble && bubble.node && bubble.node.isConnected) {
    bubble.node.remove();
  }
  const item = appendChatHistory({
    ...value,
  }, { render: false });
  resetChatTurnBubble();
  return item;
}

function applyChatEmotion(message) {
  if (!message || typeof message !== 'object') return;
  const cues = Array.isArray(message.live2d) ? message.live2d : [];
  const face = String(message.face || '');
  if (!face && cues.length === 0) return;
  const atMs = Number(message.at);
  const script = {
    seq: String(message.seq || ('fishpet-' + String(message.eventId || Date.now()))),
    at: Number.isFinite(atMs) && atMs > 0 ? atMs / 1000 : Date.now() / 1000,
    face,
    cues,
  };
  acceptLive2dScript(script, 5600, { maxAgeSec: 24 });
  if (message.summary) {
    console.log('[pet] emotion cue ' + message.summary + ' turn=' + (Number(message.turn) || 0));
  }
}

function emotionStateFingerprint(st) {
  if (!st || typeof st !== 'object') return '';
  const mood = st.mood || {};
  return [
    String(st.emo || ''),
    String(st.mood_line || ''),
    Number(mood.valence || 0).toFixed(1),
    Number(mood.arousal || 0).toFixed(1),
    Number(mood.energy || 0).toFixed(1),
    Number(mood.dominance || 0).toFixed(1),
    Number(mood.clinginess ?? mood.cling_adj ?? 0).toFixed(1),
    String(st.emotionUpdatedAt || 0),
  ].join('|');
}

async function refreshEmotionDashboard() {
  if (
    emotionDashboardInFlight ||
    !window.pet ||
    typeof window.pet.emotionDashboard !== 'function'
  ) return false;
  emotionDashboardInFlight = true;
  try {
    const result = await window.pet.emotionDashboard();
    if (!result || result.ok !== true || !result.value) {
      const error = String((result && result.error) || 'emotion-dashboard-unavailable');
      if (error !== emotionDashboardLastError) {
        console.warn('[pet] emotion system unavailable: ' + error);
        emotionDashboardLastError = error;
      }
      return false;
    }
    if (
      !EMOTION_VISUALS_API ||
      typeof EMOTION_VISUALS_API.normalizeDashboard !== 'function'
    ) return false;
    const next = EMOTION_VISUALS_API.normalizeDashboard(result.value);
    if (!next) return false;
    lastState = next;
    emotionDashboardLastError = '';
    const visual = resolveEmotionVisual(next, '');
    const fingerprint = emotionStateFingerprint(next) + '|' +
      (visual.emotionExpired
        ? 'expired:' + String(visual.expiredLook || '')
        : 'fresh:' + String(visual.look || ''));
    if (fingerprint !== emotionDashboardFingerprint) {
      emotionDashboardFingerprint = fingerprint;
      console.log('[pet] emotion state ' +
        (next.emo || '平') + ' energy=' +
        Number(next.mood.energy || 0).toFixed(1) +
        ' look=' + String(visual.look || 'neutral') +
        ' age=' + Math.round(Number(next.emotionAgeMs || 0) / 1000) + 's' +
        (visual.emotionExpired
          ? ' expired=' + String(visual.expiredLook || '-')
          : ''));
    }
    return true;
  } catch (error) {
    const message = error && error.message ? error.message : String(error);
    if (message !== emotionDashboardLastError) {
      console.warn('[pet] emotion system poll failed: ' + message);
      emotionDashboardLastError = message;
    }
    return false;
  } finally {
    emotionDashboardInFlight = false;
  }
}

function startEmotionDashboardPolling() {
  if (emotionDashboardTimer) return;
  refreshEmotionDashboard();
  emotionDashboardTimer = setInterval(() => {
    if (!document.hidden) refreshEmotionDashboard();
  }, 3000);
}

const CHAT_SESSION_RETENTION_DAYS = 15;
const CHAT_SESSION_RETENTION_MS = CHAT_SESSION_RETENTION_DAYS * 24 * 60 * 60 * 1000;
const CHAT_SESSION_PRUNE_KEY = 'fishpet_chat_session_last_prune_at';

function formatSessionDateBucket(ts, nowMs = Date.now()) {
  const n = Number(ts);
  if (!Number.isFinite(n) || n <= 0) return { key: '0000-00-00', label: '更早 / 未标注日期' };
  const d = new Date(n);
  const now = new Date(nowMs);
  const key = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  const todayKey = now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0') + '-' + String(now.getDate()).padStart(2, '0');
  const yest = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  const yestKey = yest.getFullYear() + '-' + String(yest.getMonth() + 1).padStart(2, '0') + '-' + String(yest.getDate()).padStart(2, '0');
  if (key === todayKey) return { key, label: key + '（今天）' };
  if (key === yestKey) return { key, label: key + '（昨天）' };
  return { key, label: key };
}

const archivedExpiredSessionIds = new Set();

function pruneAndGroupChatSessions(list, nowMs = Date.now()) {
  const cutoff = nowMs - CHAT_SESSION_RETENTION_MS;
  const kept = [];
  const newlyExpired = [];
  let prunedCount = 0;
  const seen = new Set();
  for (const session of (Array.isArray(list) ? list : [])) {
    if (!session || !session.sessionId || seen.has(session.sessionId)) continue;
    seen.add(session.sessionId);
    const ts = Number(session.updatedAt || session.createdAt || 0);
    if (Number.isFinite(ts) && ts > 0 && ts < cutoff) {
      prunedCount += 1;
      const sid = String(session.sessionId);
      if (!archivedExpiredSessionIds.has(sid)) {
        archivedExpiredSessionIds.add(sid);
        newlyExpired.push(session);
      }
      continue;
    }
    kept.push(session);
  }
  if (newlyExpired.length && window.pet && typeof window.pet.archiveChatSessions === 'function') {
    window.pet.archiveChatSessions(newlyExpired)
      .then((res) => { if (res && typeof renderChatArchiveSummary === 'function') renderChatArchiveSummary(res); })
      .catch(() => {
        for (const s of newlyExpired) archivedExpiredSessionIds.delete(String(s.sessionId));
      });
  }
  // 仅在新发现待归档会话时记录一次日志，避免每次状态轮询每 2~3 秒重复刷屏
  try {
    const lastPrune = Number(localStorage.getItem(CHAT_SESSION_PRUNE_KEY) || 0);
    if (newlyExpired.length > 0 || !lastPrune || (nowMs - lastPrune >= CHAT_SESSION_RETENTION_MS)) {
      localStorage.setItem(CHAT_SESSION_PRUNE_KEY, String(nowMs));
      if (newlyExpired.length > 0) console.log('[pet] companion sessions 15-day cleanup pruned=' + newlyExpired.length);
    }
  } catch {}
  kept.sort((a, b) => (Number(b.updatedAt || b.createdAt || 0) - Number(a.updatedAt || a.createdAt || 0)));
  const groups = new Map();
  for (const session of kept) {
    const bucket = formatSessionDateBucket(session.updatedAt || session.createdAt || 0, nowMs);
    if (!groups.has(bucket.key)) groups.set(bucket.key, { key: bucket.key, label: bucket.label, items: [] });
    groups.get(bucket.key).items.push(session);
  }
  return { kept, prunedCount, groups: [...groups.values()] };
}

function syncChatSessionPick() {
  if (!chatSessionPickEl) return;
  const id = chatBinding && chatBinding.sessionId ? String(chatBinding.sessionId) : '';
  const { kept, groups } = pruneAndGroupChatSessions(chatSessions);
  chatSessionPickEl.textContent = '';

  const empty = document.createElement('option');
  empty.value = '';
  empty.textContent = '选择陪伴会话';
  chatSessionPickEl.appendChild(empty);

  const seen = new Set();
  for (const grp of groups) {
    const og = document.createElement('optgroup');
    og.label = grp.label;
    for (const session of grp.items) {
      seen.add(String(session.sessionId));
      const option = document.createElement('option');
      option.value = String(session.sessionId);
      option.textContent = sessionLabel(session);
      og.appendChild(option);
    }
    chatSessionPickEl.appendChild(og);
  }

  if (id && !seen.has(id)) {
    const fallbackGrp = document.createElement('optgroup');
    fallbackGrp.label = '当前会话';
    const option = document.createElement('option');
    option.value = id;
    option.textContent = chatSessionTitle() || '当前陪伴会话';
    fallbackGrp.appendChild(option);
    chatSessionPickEl.appendChild(fallbackGrp);
  }

  if (kept.length > 0) {
    const note = document.createElement('option');
    note.value = '__retention_note__';
    note.disabled = true;
    note.textContent = '── UI 保留近 15 天，超期自动归档为 .txt ──';
    chatSessionPickEl.appendChild(note);
  }

  chatSessionPickEl.value = id;
  const currentTitle = chatSessionTitle();
  if (currentTitle) chatSessionPickEl.title = '当前陪伴会话：' + currentTitle + '（按日期归类，15 天自动清理）';
}

function applyChatBinding(raw, options = {}) {
  const previousSessionId = chatBinding && chatBinding.sessionId
    ? String(chatBinding.sessionId)
    : '';
  const preservePending = options.preservePending === true;
  const nextBinding = raw && typeof raw === 'object' && raw.sessionId
    ? {
      sessionId: String(raw.sessionId),
      title: raw.title == null ? '' : String(raw.title),
      shortLabel: raw.shortLabel == null ? '' : String(raw.shortLabel),
      phase: raw.phase,
    }
    : null;
  const nextSessionId = nextBinding ? nextBinding.sessionId : '';
  chatBinding = nextBinding;
  if (nextSessionId !== previousSessionId || chatHistorySessionId !== nextSessionId) {
    discardChatTurnBubble();
    if (!preservePending) {
      if (chatPendingSend && chatPendingSend.node && chatPendingSend.node.isConnected) {
        chatPendingSend.node.remove();
      }
      chatPendingSend = null;
      chatSendPending = false;
      if (chatPendingTimer) {
        clearTimeout(chatPendingTimer);
        chatPendingTimer = null;
      }
    }
    chatTurn = null;
    chatIdlePolls = 0;
    const cached = nextSessionId && storedChatCache.sessionId === nextSessionId
      ? storedChatCache.items.slice(-CHAT_STORE_MAX)
      : [];
    chatHistory = cached;
    chatHistorySessionId = nextSessionId;
    clearChatSeenSeqs();
    renderChatHistory({ force: true });
    if (preservePending && chatPendingSend) {
      chatPendingSend.node = appendChatEntry('me', chatPendingSend.text);
    }
  }
  syncChatSessionPick();
  renderChatUi();
  return chatBinding;
}

function applyChatStatus(status, options = {}) {
  const wasConnected = chatConnected;
  chatConnected = !!(
    status
    && status.ok !== false
    && status.connected
    && (status.dsh !== false || status.glm === true)
  );
  const trusted = options.trusted !== false;
  if (!chatConnected) {
    chatStreamSeen = false;
    chatIdlePolls = 0;
    chatPhase = 'offline';
    renderChatUi();
    return;
  }
  if (trusted) {
    const raw = status && status.bindings && status.bindings.chat
      ? status.bindings.chat
      : null;
    applyChatBinding(raw);
    const polled = raw ? normalizePhase(raw.phase || 'idle') : 'unbound';
    if (!chatStreamSeen) {
      chatPhase = polled;
      chatIdlePolls = 0;
    } else if (AGENT_ACTIVE_PHASES.has(chatPhase) && !AGENT_ACTIVE_PHASES.has(polled)) {
      chatIdlePolls += 1;
      if (chatIdlePolls >= 2) {
        chatIdlePolls = 0;
        chatPhase = polled;
      }
    } else {
      chatIdlePolls = 0;
      if (!chatTurnBubble) chatPhase = polled;
    }
  }
  if (!wasConnected && chatConnected && chatSessions.length === 0) {
    loadChatSessions();
  }
  // The first paint can happen before the bridge reports online. Replace the
  // transient empty-state hint when connectivity settles so chat does not keep
  // showing a stale "DSH 未连接" message.
  if (wasConnected !== chatConnected && chatHistory.length === 0 && !chatTurnBubble) {
    renderChatHistory({ force: true });
  }
  // 「自动连接 DSH」那块文案读的是 agentConnected，之前没有任何地方给它赋值，
  // 于是一直观显示「已发现 DSH · 正在等待插件响应」，即使桥早就连上了。
  if (agentConnected !== chatConnected) {
    agentConnected = chatConnected;
    renderDshAutoStatus();
  }
  renderChatUi();
}

async function loadChatSessions() {
  if (!chatSessionPickEl || !window.pet || typeof window.pet.agentSessions !== 'function') return;
  if (!chatConnected) {
    chatSessionsLoading = false;
    renderChatUi();
    return;
  }
  const token = ++chatSessionFetchToken;
  chatSessionsLoading = true;
  renderChatUi();
  const epoch = chatBindingEpoch;
  try {
    const result = await window.pet.agentSessions({ channel: 'chat' });
    if (token !== chatSessionFetchToken) return;
    if (!result || result.ok === false) {
      const detail = (result && (result.error || result.message)) || '读取陪伴会话列表失败';
      if ((chatBinding || chatHistory.length > 0) && !chatSessionErrorShown) {
        console.warn('[pet] companion session list unavailable; keeping current chat');
      } else if (!chatSessionErrorShown) {
        appendChatSystem(detail + '，稍后会自动重试');
      }
      chatSessionErrorShown = true;
      if (!chatSessionRetryTimer && chatConnected) {
        chatSessionRetryTimer = setTimeout(() => {
          chatSessionRetryTimer = null;
          if (chatConnected && !chatSessionsLoading) loadChatSessions();
        }, 15_000);
      }
      return;
    }
    chatSessionErrorShown = false;
    chatSessions = Array.isArray(result.sessions) ? result.sessions : [];
    const raw = result.bindings && result.bindings.chat
      ? result.bindings.chat
      : null;
    if (
      epoch === chatBindingEpoch
      && raw
      && (!chatBinding || chatBinding.sessionId !== String(raw.sessionId || ''))
    ) {
      applyChatBinding(raw);
    }
    syncChatSessionPick();
    renderChatUi();
  } catch {
    if (token === chatSessionFetchToken) {
      if ((chatBinding || chatHistory.length > 0) && !chatSessionErrorShown) {
        console.warn('[pet] companion session list unavailable; keeping current chat');
      } else if (!chatSessionErrorShown) {
        appendChatSystem('读取陪伴会话列表失败，稍后会自动重试');
      }
      chatSessionErrorShown = true;
      if (!chatSessionRetryTimer && chatConnected) {
        chatSessionRetryTimer = setTimeout(() => {
          chatSessionRetryTimer = null;
          if (chatConnected && !chatSessionsLoading) loadChatSessions();
        }, 15_000);
      }
    }
  } finally {
    if (token === chatSessionFetchToken) {
      chatSessionsLoading = false;
      renderChatUi();
    }
  }
}

async function commitChatSessionPick() {
  if (!chatSessionPickEl) return;
  const sessionId = String(chatSessionPickEl.value || '');
  chatBindingEpoch += 1;
  try {
    if (!sessionId) {
      const result = await window.pet.agentUnbind({ channel: 'chat' });
      if (!result || result.ok === false) {
        appendChatSystem((result && result.error) || '解除陪伴会话失败');
        return;
      }
      applyChatBinding(null);
      chatPhase = chatConnected ? 'unbound' : 'offline';
      return;
    }
    const result = await window.pet.agentBind({ sessionId, channel: 'chat' });
    if (!result || result.ok === false) {
      appendChatSystem((result && (result.error || result.message)) || '绑定陪伴会话失败');
      syncChatSessionPick();
      return;
    }
    applyChatBinding(result.binding || { sessionId, title: chatSessionTitle() });
    chatPhase = chatConnected ? 'idle' : 'offline';
    appendChatSystem(`已连接陪伴会话：${chatSessionTitle()}`);
  } catch {
    appendChatSystem('陪伴会话连接失败');
  } finally {
    chatBindingEpoch += 1;
    renderChatUi();
  }
}

const DEFAULT_CHAT_SUGGESTIONS = ['你在干嘛', '看看今天日程', '陪我聊会儿'];
function applyChatSuggestions(list) {
  const buttons = [...document.querySelectorAll('.chat-suggestion')];
  if (!buttons.length) return;
  const items = Array.isArray(list) && list.length ? list : DEFAULT_CHAT_SUGGESTIONS;
  buttons.forEach((btn, idx) => {
    const nextText = String(items[idx] || DEFAULT_CHAT_SUGGESTIONS[idx] || '').trim();
    if (!nextText) return;
    if (btn.textContent !== nextText || btn.dataset.chatPrompt !== nextText) {
      btn.textContent = nextText;
      btn.dataset.chatPrompt = nextText;
      btn.title = nextText;
      btn.classList.remove('is-fresh');
      void btn.offsetWidth;
      btn.classList.add('is-fresh');
    }
  });
}

async function startNewChat() {
  if (!chatCanStartNewSession()) return;
  applyChatSuggestions(DEFAULT_CHAT_SUGGESTIONS);
  const previousTitle = chatSessionTitle();
  chatNewSessionBusy = true;
  chatBindingEpoch += 1;
  renderChatUi();
  try {
    if (chatBinding && chatBinding.sessionId) {
      const result = await window.pet.agentUnbind({ channel: 'chat' });
      if (!result || result.ok === false) {
        appendChatSystem((result && (result.error || result.message)) || '准备新聊天失败');
        return;
      }
    }
    applyChatBinding(null);
    chatPhase = chatConnected ? 'unbound' : 'offline';
    appendChatSystem(
      previousTitle
        ? `已准备新聊天。旧会话「${previousTitle}」仍在，没有删除；发送下一条消息时会新建陪伴会话。`
        : '已准备新聊天；发送下一条消息时会新建陪伴会话。',
    );
  } catch {
    appendChatSystem('准备新聊天失败');
  } finally {
    chatNewSessionBusy = false;
    chatBindingEpoch += 1;
    renderChatUi();
  }
}

function clearProactiveReplyAwaiting(requestId) {
  if (
    requestId
    && proactiveReplyAwaiting
    && proactiveReplyAwaiting.requestId
    && proactiveReplyAwaiting.requestId !== String(requestId)
  ) {
    return false;
  }
  if (proactiveReplyExpiryTimer) clearTimeout(proactiveReplyExpiryTimer);
  proactiveReplyExpiryTimer = null;
  proactiveReplyAwaiting = null;
  return true;
}

function beginProactiveReply(message) {
  clearProactiveReplyAwaiting();
  // 主人已经在本机发出普通消息时，不再把这一轮标成“主动开口”。
  // 主动内部 user/message 会被桥过滤，因此后续真正到达这里的用户消息
  // 只可能是主人亲自发的；此时宁可不出气泡，也不能认错回复。
  if (chatPendingSend) return;
  proactiveReplyAwaiting = {
    requestId: String(message.requestId || ''),
    at: Number(message.at) || Date.now(),
  };
  proactiveReplyExpiryTimer = setTimeout(() => {
    clearProactiveReplyAwaiting();
  }, PROACTIVE_REPLY_WAIT_MS);
}

function handleChatAgentEvent(message) {
  if (!message || typeof message !== 'object') return;
  const kind = String(message.kind || '');
  if (kind === 'chat_suggestions') {
    applyChatSuggestions(message.suggestions);
    return;
  }
  if (kind === 'connection') {
    chatStreamSeen = true;
    chatIdlePolls = 0;
    chatConnected = message.connected === true;
    if (!chatConnected) {
      chatPhase = 'offline';
      clearProactiveReplyAwaiting();
    }
    else if (!chatBinding) chatPhase = 'unbound';
    renderChatUi();
    return;
  }
  if (kind === 'snapshot') {
    chatStreamSeen = true;
    chatIdlePolls = 0;
    chatConnected = true;
    if (message.binding && message.binding.sessionId) applyChatBinding(message.binding);
    const phase = normalizePhase(message.phase);
    chatPhase = phase === 'offline' && chatBinding ? 'idle' : phase;
    const turn = turnNumber(message.turn);
    if (turn != null) chatTurn = turn;
    seedChatTranscript(message.recent);
    if (message.emotion) applyChatEmotion(message.emotion);
    renderChatUi();
    return;
  }
  if (kind === 'state') {
    chatStreamSeen = true;
    chatIdlePolls = 0;
    const phase = normalizePhase(message.phase);
    chatPhase = phase === 'offline' && chatBinding ? 'idle' : phase;
    const turn = turnNumber(message.turn);
    if (turn != null) chatTurn = turn;
    renderChatUi();
    return;
  }
  if (kind === 'delta') {
    chatStreamSeen = true;
    const stream = String(message.stream || '');
    if (stream !== 'reasoning') appendChatDelta(message.text);
    return;
  }
  if (kind === 'delta-end') {
    return;
  }
  if (kind === 'emotion') {
    applyChatEmotion(message);
    return;
  }
  if (kind === 'proactive') {
    const state = String(message.state || '');
    if (state === 'started') beginProactiveReply(message);
    else if (state === 'cancelled') clearProactiveReplyAwaiting(message.requestId);
    return;
  }
  if (kind === 'notify') {
    if (message.notifyKind === 'error') {
      const alreadyReported = chatPhase === 'error';
      clearProactiveReplyAwaiting();
      clearChatPendingSend();
      discardChatTurnBubble();
      chatPhase = 'error';
      if (!alreadyReported) {
        appendChatSystem(
          '陪伴会话这一轮出错：' + (String(message.detail || '').trim() || 'DSH 没有返回具体原因。')
        );
      }
      renderChatUi();
    }
    return;
  }
  if (kind !== 'event') return;

  chatStreamSeen = true;
  const type = String(message.type || '');
  const data = message.data && typeof message.data === 'object' ? message.data : {};
  const seq = Number(message.seq);
  if (Number.isFinite(seq)) {
    if (chatSeenSeqs.has(seq)) return;
    chatSeenSeqs.add(seq);
    if (chatSeenSeqs.size > 1000) clearChatSeenSeqs();
  }
  if (type === 'turn/start') {
    const eventTime = Number(message.time);
    const sentAt = Number(chatPendingSend && chatPendingSend.sentAt);
    if (
      !Number.isFinite(eventTime)
      || !Number.isFinite(sentAt)
      || eventTime + 1000 >= sentAt
    ) {
      markChatPendingAccepted();
    }
    chatTurn = Number(data.turn) || chatTurn;
    chatPhase = 'thinking';
    discardChatTurnBubble();
    renderChatUi();
    return;
  }
  if (type === 'user/message') {
    const text = String(data.text || '').trim();
    if (!text) return;
    // 主动轮不会把内部陪伴时钟广播成 user/message；能到这里的就是主人
    // 新发的消息。即使主动 started 先到，也要立刻撤销等待，避免把主人
    // 这轮回复误弹成主动气泡。
    clearProactiveReplyAwaiting();
    let matchedPending = false;
    if (chatPendingSend && sanitizeUserBubbleText(chatPendingSend.text) === sanitizeUserBubbleText(text)) {
      matchedPending = true;
      if (chatPendingSend.node) {
        chatPendingSend.node.dataset.sentToDsh = 'true';
        if (Number.isFinite(seq)) chatPendingSend.node.dataset.seq = String(seq);
      }
      clearChatPendingSend();
    }
    appendChatHistory(
      { role: 'user', text, seq, time: message.time, turn: data.turn },
      { render: !matchedPending },
    );
    renderChatUi();
    return;
  }
  if (type === 'assistant/message') {
    const text = String(data.text || '');
    const item = finalizeChatTurnBubble(text, {
      seq,
      turn: data.turn,
      time: message.time,
    });
    speakChatReply((item && item.text) || text);
    clearProactiveReplyAwaiting();
    chatPhase = 'completed';
    renderChatUi();
    return;
  }
  if (type === 'turn/end') {
    const reason = String(data.reason && data.reason.kind || data.reason || '');
    let finished = null;
    markChatPendingAccepted();
    clearChatPendingSend();
    if (AGENT_TURN_END_ERROR.has(reason)) {
      const alreadyReported = chatPhase === 'error';
      discardChatTurnBubble();
      chatPhase = 'error';
      if (!alreadyReported) {
        const detail = String(
          data.reason && (data.reason.message || data.reason.detail)
          || ''
        ).trim();
        appendChatSystem('陪伴会话这一轮出错：' + (detail || 'DSH 没有返回具体原因。'));
      }
    } else if (AGENT_TURN_END_IDLE.has(reason)) {
      discardChatTurnBubble();
      chatPhase = 'idle';
      if (['aborted', 'cancelled', 'canceled', 'interrupted'].includes(reason)) {
        appendChatSystem('这一轮已停止。');
      }
    } else {
      finished = finalizeChatTurnBubble();
      chatPhase = 'completed';
    }
    if (finished && finished.text) speakChatReply(finished.text);
    clearProactiveReplyAwaiting();
    renderChatUi();
  }
}

async function sendChatMessage(forcedText) {
  const text = String(forcedText == null ? (chatSayEl ? chatSayEl.value : '') : forcedText).trim();
  if (!text) return;
  if (!chatCanSend()) {
    appendChatSystem(chatConnected ? '上一条还在 DSH 里处理。' : offlineModePlaceholder());
    return;
  }
  const requestId = window.crypto && typeof window.crypto.randomUUID === 'function'
    ? window.crypto.randomUUID()
    : ('chat-' + Date.now() + '-' + Math.random().toString(36).slice(2));
  const node = appendChatEntry('me', text);
  if (chatSayEl && forcedText == null) {
    chatSayEl.value = '';
    chatSayEl.style.height = '36px';
  }
  chatSendPending = true;
  chatPendingSend = { requestId, text, node, sentAt: Date.now() };
  renderChatUi();
  try {
    const result = await window.pet.agentSend({
      text,
      mode: 'queue',
      channel: 'chat',
      requestId,
    });
    if (!result || result.ok === false || result.accepted === false) {
      if (node) node.remove();
      chatPendingSend = null;
      chatSendPending = false;
      if (chatSayEl && forcedText == null && !chatSayEl.value) chatSayEl.value = text;
      appendChatSystem((result && (result.error || result.message)) || '陪伴会话没有接受这条消息');
      renderChatUi();
      return;
    }
    const acceptedBinding = result.binding
      || (result.bindings && result.bindings.chat)
      || (result.sessionId ? { sessionId: result.sessionId } : null);
    if (acceptedBinding && acceptedBinding.sessionId) {
      applyChatBinding(acceptedBinding, {
        preservePending: !chatBinding || !chatBinding.sessionId,
      });
    }
    if (!chatPendingSend || chatPendingSend.accepted !== true) {
      if (chatPendingTimer) clearTimeout(chatPendingTimer);
      chatPendingTimer = setTimeout(() => {
        chatPendingTimer = null;
        if (!chatPendingSend || chatPendingSend.accepted === true) return;
        chatSendPending = false;
        appendChatSystem('消息已交给 DSH，但还没有收到入队帧；可在 DSH 里确认这一轮。');
        renderChatUi();
      }, 12000);
    }
  } catch (error) {
    if (node) node.remove();
    chatPendingSend = null;
    chatSendPending = false;
    if (chatSayEl && forcedText == null && !chatSayEl.value) chatSayEl.value = text;
    appendChatSystem('消息没有送到 DSH：' + ((error && error.message) || '未知错误'));
    renderChatUi();
  }
}

async function cancelChatTurn() {
  if (!AGENT_ACTIVE_PHASES.has(chatPhase)) return;
  if (!window.pet || typeof window.pet.agentCancel !== 'function') {
    appendChatSystem('这个版本的桌宠还不支持停止陪伴回合。');
    return;
  }
  if (chatStopEl) chatStopEl.disabled = true;
  try {
    const result = await window.pet.agentCancel({ channel: 'chat' });
    if (!result || result.ok === false) {
      appendChatSystem((result && (result.error || result.message)) || '停止请求没有送达 DSH');
    } else if (result.accepted === false) {
      appendChatSystem(
        result.reason === 'no-active-turn'
          ? '这一轮已经结束。'
          : 'DSH 没有接受停止请求。'
      );
    } else {
      appendChatSystem('已请求停止这一轮，等待 DSH 确认。');
    }
  } catch {
    appendChatSystem('停止请求没有送达 DSH');
  } finally {
    renderChatUi();
  }
}

// 分页：chat（聊天）/ board（DSH 工作看板）/ status（本机状态，纯本地数据）
const APP_VIEWS = ['chat', 'board', 'status', 'today'];
const APP_VIEW_LABELS = { chat: '聊天', board: '工作看板', status: '本机状态', today: '今天' };

function setAppView(nextView, options = {}) {
  const view = APP_VIEWS.includes(nextView) ? nextView : 'chat';
  activeAppView = view;
  if (panelEl) panelEl.dataset.view = view;
  if (viewIdentityTagEl) viewIdentityTagEl.textContent = APP_VIEW_LABELS[view] || view;
  for (const tab of viewTabEls) {
    const active = tab.dataset.appView === view;
    tab.classList.toggle('is-active', active);
    tab.setAttribute('aria-selected', active ? 'true' : 'false');
    tab.tabIndex = active ? 0 : -1;
  }
  // 任意数量的分页统一按 data-view 显隐，不再逐个硬编码
  for (const section of document.querySelectorAll('.panel-view[data-view]')) {
    const active = section.dataset.view === view;
    section.hidden = !active;
    section.classList.toggle('is-active', active);
  }
  if (settingsOpen) setSettingsOpen(false);
  if (typeof renderAgentUi === 'function') renderAgentUi();
  if (view === 'status') {
    startStatusRefresh();
    // 风扇状态在状态分页里，切过去时顺手读一次
    if (typeof loadFans === 'function') loadFans();
  } else stopStatusRefresh();
  if (view === 'today') startTodayRefresh(); else stopTodayRefresh();
  if (options.focus !== false) {
    setTimeout(() => {
      if (view === 'chat' && chatSayEl) chatSayEl.focus();
      else if (view === 'board' && sayEl) sayEl.focus();
    }, 30);
  }
  if (view === 'board' && options.loadSessions !== false && typeof loadSessions === 'function') loadSessions();
  if (view === 'board') {
    if (typeof scheduleAllMessageDisclosures === 'function') scheduleAllMessageDisclosures();
  } else if (view === 'chat') {
    renderChatHistory();
    renderChatUi();
    if (options.loadSessions !== false) loadChatSessions();
    if (typeof refreshAgentStatus === 'function') refreshAgentStatus();
  }
}

// ---------- 状态分页：本机硬件（不依赖 DSH，数据出自 hwmon） ----------
const STATUS_REFRESH_MS = 30000;
let statusTimer = null;
let statusInFlight = false;

function setStatusCard(cardId, valueId, value, cls) {
  const el = document.getElementById(valueId);
  if (el) el.textContent = value;
  const card = document.getElementById(cardId);
  if (card) {
    card.classList.remove('is-warn', 'is-hot');
    if (cls) card.classList.add(cls);
  }
}

async function refreshStatusPanel() {
  if (statusInFlight) return;
  if (!document.getElementById('stCpu')) return;
  statusInFlight = true;
  const updEl = document.getElementById('statusUpdated');
  try {
    if (!window.pet || typeof window.pet.hwmon !== 'function') throw new Error('接口未就绪');
    const result = await window.pet.hwmon();
    const v = result && result.ok ? result.value : null;
    if (!v) throw new Error((result && result.error) || '读不到硬件');
    const cpu = Number(v.cpuLoad);
    const memUsed = Number(v.memUsedGB);
    const memTotal = Number(v.memTotalGB);
    const temp = Number(v.maxTemp);
    const fan = Number(v.fanRpm);
    const power = Number(v.cpuPower);
    setStatusCard('stCpuCard', 'stCpu', Number.isFinite(cpu) ? Math.round(cpu) + '%' : '—',
      Number.isFinite(cpu) ? (cpu >= 95 ? 'is-hot' : cpu >= 80 ? 'is-warn' : '') : '');
    setStatusCard('stMemCard', 'stMem',
      (Number.isFinite(memUsed) && Number.isFinite(memTotal) && memTotal > 0)
        ? memUsed.toFixed(1) + ' / ' + memTotal.toFixed(0) + ' GB' : '—',
      (Number.isFinite(memUsed) && Number.isFinite(memTotal) && memTotal > 0 && memUsed / memTotal >= 0.92)
        ? 'is-hot' : '');
    setStatusCard('stTempCard', 'stTemp', Number.isFinite(temp) ? Math.round(temp) + '°C' : '—',
      Number.isFinite(temp) ? (temp >= 90 ? 'is-hot' : temp >= 80 ? 'is-warn' : '') : '');
    // 数据源不同，温度含义也不同：LHM 是 CPU 核心温度，原生是主板热区
    const tempLabelEl = document.querySelector('#stTempCard span');
    if (tempLabelEl) tempLabelEl.textContent = (v.source === 'lhm' || v.source === 'fishpet-sensor' || v.source === 'lhm-http') ? 'CPU 温度' : '主板热区';

    // CPU 功耗：无值就整卡隐藏（不显示 "—/"占位"）
    const powerCard = document.getElementById('stPowerCard');
    if (powerCard) {
      const hasPower = Number.isFinite(power) && power > 0;
      powerCard.hidden = !hasPower;
      const el = document.getElementById('stPower');
      if (el) el.textContent = hasPower ? Math.round(power) + 'W' : '—';
    }

    // 显卡功耗
    const gpuPower = Number(v.gpuPower);
    const gpuCard = document.getElementById('stGpuPowerCard');
    if (gpuCard) {
      const hasGpu = Number.isFinite(gpuPower) && gpuPower > 0;
      gpuCard.hidden = !hasGpu;
      const el = document.getElementById('stGpuPower');
      if (el) el.textContent = hasGpu ? Math.round(gpuPower) + 'W' : '—';
    }

    // 显卡温度 / 使用率 / 显存：有值才显示
    const gpuTemp = Number(v.gpuTemp);
    const gpuTempCard = document.getElementById('stGpuTempCard');
    if (gpuTempCard) {
      const ok = Number.isFinite(gpuTemp) && gpuTemp > 0;
      gpuTempCard.hidden = !ok;
      const el = document.getElementById('stGpuTemp');
      if (el && ok) el.textContent = Math.round(gpuTemp) + '°C';
    }

    const gpuLoad = Number(v.gpuLoad);
    const gpuLoadCard = document.getElementById('stGpuLoadCard');
    if (gpuLoadCard) {
      const ok = Number.isFinite(gpuLoad) && gpuLoad > 0;
      gpuLoadCard.hidden = !ok;
      const el = document.getElementById('stGpuLoad');
      if (el && ok) el.textContent = Math.round(gpuLoad) + '%';
    }

    const gpuMemUsed = Number(v.gpuMemUsedMB);
    const gpuMemTotal = Number(v.gpuMemTotalMB);
    const gpuMemCard = document.getElementById('stGpuMemCard');
    if (gpuMemCard) {
      const ok = Number.isFinite(gpuMemUsed) && gpuMemUsed > 0 && Number.isFinite(gpuMemTotal) && gpuMemTotal > 0;
      gpuMemCard.hidden = !ok;
      const el = document.getElementById('stGpuMem');
      if (el && ok) el.textContent = (gpuMemUsed / 1024).toFixed(1) + ' / ' + (gpuMemTotal / 1024).toFixed(0) + ' GB';
    }

    // 水冷泵 + 风扇：水泵优先置顶标注 💧 水泵（即便 0 RPM 停转也保留显示并标红预警），其余只显示转速 > 0 的通道
    const pumpInfo = v.pump && v.pump.name ? v.pump : null;
    const pumpKey = pumpInfo ? String(pumpInfo.name).toLowerCase() : '';
    const liveFans = [];
    if (pumpInfo && Number.isFinite(Number(pumpInfo.rpm))) {
      liveFans.push({
        name: '💧 水泵 (' + pumpInfo.name + ')',
        value: Number(pumpInfo.rpm),
        isPump: true,
      });
    }
    for (const item of (Array.isArray(v.fans) ? v.fans : [])) {
      if (!item || Number(item.value) <= 0) continue;
      if (pumpKey && String(item.name || '').toLowerCase() === pumpKey) continue;
      liveFans.push(item);
    }
    const shownFans = liveFans.slice(0, 6);
    for (let index = 0; index < 6; index += 1) {
      const card = document.getElementById('stFan' + (index + 1) + 'Card');
      const valueEl = document.getElementById('stFan' + (index + 1));
      if (!card) continue;
      const fanItem = shownFans[index];
      card.hidden = !fanItem;
      card.classList.remove('is-hot', 'is-warn');
      if (fanItem) {
        const labelEl = card.querySelector('span');
        if (labelEl) labelEl.textContent = fanItem.name || ('Fan #' + (index + 1));
        if (valueEl) valueEl.textContent = Math.round(Number(fanItem.value)) + ' RPM';
        if (fanItem.isPump) {
          const rpm = Number(fanItem.value);
          if (rpm <= 0 || rpm < 1200) card.classList.add('is-hot');
        }
      }
    }
    if (updEl) updEl.textContent = '更新于 ' + new Date().toLocaleTimeString('zh-CN', { hour12: false });
  } catch (error) {
    if (updEl) updEl.textContent = '读取失败';
  } finally {
    statusInFlight = false;
  }
}

function startStatusRefresh() {
  refreshStatusPanel();
  if (typeof loadFans === 'function') loadFans();
  if (typeof loadHwAlertConfig === 'function') loadHwAlertConfig();
  if (!statusTimer) statusTimer = setInterval(refreshStatusPanel, STATUS_REFRESH_MS);
}

function stopStatusRefresh() {
  if (statusTimer) { clearInterval(statusTimer); statusTimer = null; }
}

// ---------- 今日分页：天气 / 日程 / 倒计时 / 提醒 / 秒表 ----------
const TODAY_REFRESH_MS = 15000;
let todayTimer = null;
let todayTickTimer = null;

function startTodayRefresh() {
  bindTodayControls();
  refreshTodayPanel();
  if (!todayTimer) todayTimer = setInterval(refreshTodayPanel, TODAY_REFRESH_MS);
  // 每秒重绘：时钟 / 秒表 / 倒计时读数才会走动
  if (!todayTickTimer) {
    todayTickTimer = setInterval(() => {
      if (todaySnapshot) renderTodayCards();
    }, 1000);
  }
}

function stopTodayRefresh() {
  if (todayTimer) {
    clearInterval(todayTimer);
    todayTimer = null;
  }
  if (todayTickTimer) {
    clearInterval(todayTickTimer);
    todayTickTimer = null;
  }
}
let todayTick = null;
let todayInFlight = false;
let todaySnapshot = null;

// 统一 HH:MM:SS（各段补零），倒计时 / 秒表 / 提醒都用这个格式
// 正计时上限 24:00:00
const MAX_OVERTIME_MS = 24 * 3600 * 1000;

function formatDuration(ms) {
  const total = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return String(h).padStart(2, '0') + ':' +
    String(m).padStart(2, '0') + ':' +
    String(s).padStart(2, '0');
}

// 倒计时选择器的当前值（时/分/秒）
const timerSel = { h: 0, m: 0, s: 0 };
function renderTimerPicker() {
  const apply = (id, value) => {
    const el = document.getElementById(id);
    // 用户正在该格输入时不覆盖，避免打字被冲掉
    if (!el || document.activeElement === el) return;
    const text = String(value).padStart(2, '0');
    if (el.value !== text) el.value = text;
  };
  apply('tpH', timerSel.h);
  apply('tpM', timerSel.m);
  apply('tpS', timerSel.s);
}

// 键盘输入提交：三个区块独立；小时 > 24 立即变为 24:00:00
function commitTimerInput(unit) {
  const id = unit === 'h' ? 'tpH' : unit === 'm' ? 'tpM' : 'tpS';
  const el = document.getElementById(id);
  if (!el) return;
  const raw = String(el.value || '').replace(/\D/g, '');
  const value = raw ? parseInt(raw, 10) : 0;
  if (unit === 'h') {
    if (value > 24) {
      timerSel.h = 24; timerSel.m = 0; timerSel.s = 0;
    } else {
      timerSel.h = Math.max(0, value);
      if (timerSel.h >= 24) { timerSel.m = 0; timerSel.s = 0; }
    }
  } else if (unit === 'm') {
    if (timerSel.h < 24) timerSel.m = Math.max(0, Math.min(59, value));
  } else if (timerSel.h < 24) {
    timerSel.s = Math.max(0, Math.min(59, value));
  }
  const current = unit === 'h' ? timerSel.h : unit === 'm' ? timerSel.m : timerSel.s;
  el.value = String(current).padStart(2, '0');
}

function renderTodayCards() {
  const snap = todaySnapshot;
  if (!snap) return;
  const now = Date.now();

  const wEl = document.getElementById('tdWeather');
  const wSub = document.getElementById('tdWeatherSub');
  if (wEl) {
    const w = snap.weather && snap.weather.ok ? snap.weather.value : null;
    if (w) {
      wEl.textContent = (Number.isFinite(w.temperature) ? Math.round(w.temperature) + '°C' : '—') + ' ' + (w.description || '');
      const days = Array.isArray(w.days) ? w.days.slice(1, 3) : [];
      if (wSub) {
        const where = w.label ? w.label + ' · ' : '';
        wSub.textContent = where + days
          .map((d) => (String(d.date || '').slice(5)) + ' ' + (d.description || '') +
            ' ' + Math.round(d.min) + '~' + Math.round(d.max) + '°')
          .join(' · ');
      }
    } else {
      wEl.textContent = '读取中…';
      if (wSub) wSub.textContent = '';
    }
  }

  // 日程合并进「日程 / 提醒」卡片；这一格改成日历订阅 / Apple iCloud 日历的入口
  const setupEl = document.getElementById('tdCalendarSetup');
  const setupSub = document.getElementById('tdCalendarSetupSub');
  const calendarList = snap.calendar && snap.calendar.ok && Array.isArray(snap.calendar.value)
    ? snap.calendar.value
    : null;
  const upcomingList = Array.isArray(snap.calendarUpcoming) ? snap.calendarUpcoming : [];
  const calSrc = snap.calendarSources && typeof snap.calendarSources === 'object' ? snap.calendarSources : null;
  if (setupEl) {
    const hasIcs = Array.isArray(calendarFeedState) && calendarFeedState.some((f) => f && f.url);
    const hasIcloud = Boolean(
      (calSrc && calSrc.icloud)
      || (appleCaldavLatestState && (appleCaldavLatestState.canWrite || (appleCaldavLatestState.enabled && appleCaldavLatestState.appleId && appleCaldavLatestState.hasPassword)))
    );
    const hasOutlook = Boolean(calSrc && calSrc.outlook);
    const configured = hasIcs || hasIcloud || hasOutlook || Boolean(calSrc && calSrc.feedsCount > 0);
    if (configured) {
      if (calendarList && calendarList.length > 0) {
        setupEl.textContent = calendarList.length + ' 项今日日程';
        if (setupSub) {
          setupSub.textContent = calendarList
            .slice(0, 2)
            .map((e) => (e.allDay ? '全天' : String(e.start || '').slice(11, 16)) + ' ' + (e.subject || ''))
            .join(' · ');
        }
      } else if (upcomingList.length > 0) {
        setupEl.textContent = '近期 ' + upcomingList.length + ' 项';
        if (setupSub) {
          setupSub.textContent = upcomingList
            .slice(0, 2)
            .map((e) => String(e.start || '').slice(5, 10) + ' ' + (e.allDay ? '全天' : String(e.start || '').slice(11, 16)) + ' ' + (e.subject || ''))
            .join(' · ');
        }
      } else {
        const icCount = (calSrc && calSrc.icloudCount) || (appleCaldavLatestState && Array.isArray(appleCaldavLatestState.calendars) ? appleCaldavLatestState.calendars.length : 0);
        setupEl.textContent = hasIcloud ? 'iCloud 已连' : '已连接';
        if (setupSub) {
          setupSub.textContent = hasIcloud
            ? ((icCount ? icCount + ' 本日历 · ' : '') + '近期暂无日程')
            : '近期暂无日程';
        }
      }
    } else {
      setupEl.textContent = '未连接';
      if (setupSub) setupSub.textContent = '点击添加';
    }
  }

  const tEl = document.getElementById('tdTimer');
  const tSub = document.getElementById('tdTimerSub');
  const pickerEl = document.getElementById('tdTimerPicker');
  const playBtn = document.getElementById('clockPlay');
  const pauseBtn = document.getElementById('clockPause');
  const resetBtn = document.getElementById('clockReset');
  if (tEl) {
    const timers = Array.isArray(snap.timers) ? snap.timers : [];
    const hasTimer = timers.length > 0;
    const sw = snap.stopwatch || {};
    const swRunning = Boolean(sw.running);
    const swElapsed = (Number(sw.elapsedMs) || 0) + (swRunning ? Math.max(0, now - snap.clock) : 0);
    const swActive = swRunning || swElapsed > 0;

    // 计时进行中时收起选择器，避免误改
    if (pickerEl) pickerEl.hidden = hasTimer || swActive;
    if (playBtn) playBtn.disabled = hasTimer || swRunning;
    if (pauseBtn) pauseBtn.disabled = !(swActive && swRunning);
    if (resetBtn) resetBtn.disabled = !(hasTimer || swElapsed > 0);

    if (hasTimer) {
      // 有目标时间：倒计时；归零后转正计时（上限 24:00:00）
      const first = timers[0];
      const left = first.remainMs - (now - snap.clock);
      if (left > 0) {
        tEl.textContent = formatDuration(left);
        if (tSub) tSub.textContent = timers.length > 1 ? first.label + ' 等 ' + timers.length + ' 个' : first.label;
      } else {
        const overtime = Math.min(Math.abs(left), MAX_OVERTIME_MS);
        tEl.textContent = '+' + formatDuration(overtime);
        if (tSub) tSub.textContent = '已超时';
      }
    } else if (swActive) {
      // 没有目标时间：正计时
      tEl.textContent = formatDuration(swElapsed);
      if (tSub) tSub.textContent = swRunning ? '正计时中' : '已暂停';
    } else {
      tEl.textContent = '00:00:00';
      if (tSub) tSub.textContent = '设定目标时间 = 倒计时；不设 = 正计时';
    }
  }

  const mergedCalEvents = (() => {
    const seen = new Set();
    const out = [];
    const rawAll = [
      ...(Array.isArray(calendarList) ? calendarList : []),
      ...(Array.isArray(upcomingList) ? upcomingList : []),
    ];
    for (const ev of rawAll) {
      if (!ev || typeof ev !== 'object') continue;
      const key = ev.uid ? ('u:' + ev.uid + '|' + String(ev.start || '')) : (String(ev.start || '') + '|' + String(ev.subject || ''));
      if (seen.has(key)) continue;
      seen.add(key);
      let startMs = Number(ev.startMs);
      if (!Number.isFinite(startMs) && ev.start) {
        const m = String(ev.start).match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2}))?/);
        if (m) startMs = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4] || 0), Number(m[5] || 0), 0, 0).getTime();
      }
      let endMs = Number(ev.endMs);
      if (!Number.isFinite(endMs) && Number.isFinite(startMs)) endMs = startMs + 30 * 60000;
      // 保留尚未结束（或过去 15 分钟内刚开始）的日程
      if (Number.isFinite(endMs) && endMs < now - 15 * 60000) continue;
      out.push({ ...ev, _startMs: Number.isFinite(startMs) ? startMs : Number.MAX_SAFE_INTEGER });
    }
    out.sort((a, b) => a._startMs - b._startMs);
    return out;
  })();

  const rEl = document.getElementById('tdReminder');
  const rSub = document.getElementById('tdReminderSub');
  if (rEl) {
    const rs = Array.isArray(snap.reminders) ? snap.reminders : [];
    const firstCal = mergedCalEvents[0] || null;
    const firstRem = rs[0] || null;
    const calMs = firstCal ? firstCal._startMs : Number.MAX_SAFE_INTEGER;
    const remMs = firstRem && Number.isFinite(Number(firstRem.at)) ? Number(firstRem.at) : Number.MAX_SAFE_INTEGER;
    const totalCount = mergedCalEvents.length + rs.length;
    if (firstCal && calMs <= remMs) {
      const todayIso = (() => {
        const d = new Date(now);
        return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
      })();
      const isToday = String(firstCal.start || '').startsWith(todayIso);
      const whenLabel = isToday
        ? (firstCal.allDay ? '今天 全天' : String(firstCal.start || '').slice(11, 16))
        : (String(firstCal.start || '').slice(5, 10) + ' ' + (firstCal.allDay ? '全天' : String(firstCal.start || '').slice(11, 16)));
      rEl.textContent = whenLabel + ' ' + (firstCal.subject || '');
      const extra = [];
      if (Number.isFinite(calMs) && calMs > now) extra.push(formatDuration(calMs - now) + '后');
      else if (Number.isFinite(calMs)) extra.push('进行中');
      if (firstCal.feedName) extra.push('来自 ' + firstCal.feedName);
      if (totalCount > 1) extra.push('共 ' + totalCount + ' 项');
      if (rSub) rSub.textContent = extra.join(' · ');
    } else if (firstRem) {
      rEl.textContent = firstRem.timeText;
      const left = Math.max(0, firstRem.inMs - (now - snap.clock));
      const extra = [formatDuration(left) + '后'];
      if (mergedCalEvents.length > 0) extra.push('另有 ' + mergedCalEvents.length + ' 项日历日程');
      else if (rs.length > 1) extra.push('还有 ' + (rs.length - 1) + ' 个提醒');
      if (rSub) rSub.textContent = extra.join(' · ');
    } else {
      rEl.textContent = '—';
      if (rSub) rSub.textContent = '';
    }
  }
  renderReminderList(snap, now, mergedCalEvents);

}

// ---------- 提醒卡片列表 + 确认/取消/改（2026-12-06） ----------
function escapeReminderText(v) {
  return String(v == null ? '' : v).replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}

// 最多渲染 4 条（合并 iCloud/ICS 日历日程 + 本地提醒，按时间排序）；第 5 条起合并成「还有 N 条…」。
function renderReminderList(snap, now, mergedCalEvents) {
  const box = document.getElementById('tdReminderList');
  if (!box) return;
  // 卡片每 2 秒会随「今日」刷新重渲染：如果用户正展开某个输入框在打字，
  // 这次跳过重建，否则输入框会被替换、已输入的内容会丢。
  if (box.querySelector('.rem-edit:not([hidden])')) return;
  const rems = Array.isArray(snap && snap.reminders) ? snap.reminders : [];
  const cals = Array.isArray(mergedCalEvents) ? mergedCalEvents : [];
  const combined = [
    ...cals.map((ev) => ({ kind: 'cal', sortAt: Number.isFinite(ev._startMs) ? ev._startMs : Number.MAX_SAFE_INTEGER, ev })),
    ...rems.map((r) => ({ kind: 'rem', sortAt: Number.isFinite(Number(r.at)) ? Number(r.at) : Number.MAX_SAFE_INTEGER, r })),
  ];
  combined.sort((a, b) => a.sortAt - b.sortAt);
  const shown = combined.slice(0, 4);
  if (!shown.length) {
    box.hidden = true;
    box.textContent = '';
    return;
  }
  box.hidden = false;
  const parts = [];
  for (const entry of shown) {
    if (entry.kind === 'cal') {
      const ev = entry.ev;
      const when = String(ev.start || '').slice(5, 10) + ' ' + (ev.allDay ? '全天' : String(ev.start || '').slice(11, 16));
      const safeUrl = /^https?:\/\/\S+$/i.test(String(ev.url || '').trim()) ? String(ev.url).trim() : '';
      const linkHtml = safeUrl
        ? '<a href="' + escapeReminderText(safeUrl) + '" target="_blank" rel="noopener noreferrer" style="font-size:11px;padding:2px 6px;border-radius:6px;border:1px solid rgba(90,120,210,.28);color:#4a6fe3;text-decoration:none;white-space:nowrap;" title="打开路线/直链">路线</a>'
        : ('<span style="font-size:11px;opacity:.58;white-space:nowrap;">' + escapeReminderText(ev.feedName || '日历') + '</span>');
      parts.push(
        '<div class="rem-item rem-cal-item">' +
          '<span class="rem-when">' + escapeReminderText(when) + '</span>' +
          '<span class="rem-label" title="' + escapeReminderText((ev.subject || '') + (ev.notes ? ('\n' + ev.notes) : '')) + '">📅 ' + escapeReminderText(ev.subject || '') + '</span>' +
          '<span class="rem-actions">' + linkHtml + '</span>' +
        '</div>'
      );
      continue;
    }
    const r = entry.r;
    const due = r.due === true || (Number.isFinite(Number(r.inMs)) && Number(r.inMs) <= 0);
    const done = r.confirmed === true;
    const confirmTitle = done ? '已确认' : (due ? '确认这条提醒' : '还没到时间，到点才能确认');
    parts.push(
      '<div class="rem-item' + (done ? ' done' : '') + '" data-id="' + escapeReminderText(r.id) + '">' +
        '<span class="rem-when">' + escapeReminderText(r.timeText || '') + '</span>' +
        '<span class="rem-label" title="' + escapeReminderText(r.label || '') + '">' + escapeReminderText(r.label || '') + '</span>' +
        '<span class="rem-actions">' +
          '<button type="button" data-act="confirm"' + ((!due || done) ? ' disabled' : '') + ' title="' + confirmTitle + '">确认</button>' +
          '<button type="button" data-act="cancel" title="取消这条提醒">取消</button>' +
          '<button type="button" data-act="edit" title="修改时间或内容">改</button>' +
        '</span>' +
      '</div>' +
      '<div class="rem-edit" hidden>' +
        '<input type="text" placeholder="晚半小时 / 明天早上 / 改成买牛奶…" aria-label="修改提醒">' +
        '<button type="button" data-act="send">发送</button>' +
      '</div>'
    );
  }
  if (combined.length > 4) parts.push('<div class="rem-more">还有 ' + (combined.length - 4) + ' 条…</div>');
  box.innerHTML = parts.join('');
}

// 卡片内交互：全部走事件委托，列表重渲染后不用重新绑。
let reminderCardBound = false;
function bindReminderCardActions() {  if (reminderCardBound) return;
  const box = document.getElementById('tdReminderList');
  if (!box) return;
  reminderCardBound = true;
  box.addEventListener('click', async (event) => {
    const btn = event.target.closest('button[data-act]');
    if (!btn || btn.disabled) return;
    // 「发送」按钮在 .rem-edit 里（和 .rem-item 是兄弟），closest('.rem-item') 拿不到，
    // 所以先从 .rem-edit 反查它前面的 .rem-item。
    const ownEditRow = btn.closest('.rem-edit');
    const item = btn.closest('.rem-item') || (ownEditRow ? ownEditRow.previousElementSibling : null);
    if (!item || !item.classList || !item.classList.contains('rem-item')) return;
    const id = item.getAttribute('data-id') || '';
    if (!id) return;
    const act = btn.getAttribute('data-act');
    const editRow = ownEditRow || (item.nextElementSibling && item.nextElementSibling.classList
      && item.nextElementSibling.classList.contains('rem-edit')
      ? item.nextElementSibling
      : null);

    if (act === 'edit') {
      if (!editRow) return;
      for (const other of box.querySelectorAll('.rem-edit')) {
        if (other !== editRow) other.hidden = true;
      }
      editRow.hidden = !editRow.hidden;
      if (!editRow.hidden) {
        const old = editRow.querySelector('.rem-note');
        if (old) old.remove();
        const input = editRow.querySelector('input');
        if (input) { input.value = ''; input.focus(); }
      }
      return;
    }

    if (act === 'send') {
      const input = editRow ? editRow.querySelector('input') : null;
      const raw = input ? String(input.value || '').trim() : '';
      if (!raw) { if (input) input.focus(); return; }
      if (!window.pet || typeof window.pet.reminderUpdate !== 'function') return;
      btn.disabled = true;
      try {
        const res = await window.pet.reminderUpdate(id, raw);
        if (res && res.ok && res.updated) {
          if (input) input.value = '';
          if (editRow) editRow.hidden = true;
          showSpeechBubble('改好啦～「' + (res.updated.label || '提醒') + '」现在会在 ' + (res.updated.dateTimeText || res.updated.timeText || '新时间') + ' 提醒你。');
          refreshTodayPanel(true);
          return;
        }
        // 失败/歧义：保留原文，引导去聊天窗口详谈（卡片不承担多轮对话）
        if (input) input.value = raw;
        if (editRow) {
          const old = editRow.querySelector('.rem-note');
          if (old) old.remove();
          const note = document.createElement('div');
          note.className = 'rem-note';
          note.appendChild(document.createTextNode('这句话我没太明白，去聊天窗口跟我说吧～ '));
          const go = document.createElement('span');
          go.className = 'rem-goto';
          go.textContent = '去聊天';
          go.addEventListener('click', () => {
            setAppView('chat', { focus: true, loadSessions: false });
          });
          note.appendChild(go);
          editRow.appendChild(note);
        }
      } finally {
        btn.disabled = false;
      }
      return;
    }

    if (act === 'confirm') {
      const res = await window.pet.reminderConfirm(id);
      if (res && res.ok) {
        showSpeechBubble('好，这条我记下啦～');
        refreshTodayPanel(true);
      } else if (res && res.reason === 'not-due') {
        showSpeechBubble('这条还没到时间，到点才能确认哦～');
      }
      return;
    }

    if (act === 'cancel') {
      const res = await window.pet.reminderCancel(id);
      if (res && res.ok) {
        showSpeechBubble('取消掉啦～' + (res.label ? '「' + res.label + '」' : '') + '不会再提醒你了。');
        refreshTodayPanel(true);
      }
      return;
    }
  });
}

// DOM 就绪后再绑（renderer 在 <body> 末尾执行，正常情况 readyState 已是 interactive）。
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bindReminderCardActions, { once: true });
} else {
  bindReminderCardActions();
}

async function refreshTodayPanel(force) {
  if (todayInFlight) return;
  if (!document.getElementById('tdWeather')) return;
  todayInFlight = true;
  try {
    if (!window.pet || typeof window.pet.today !== 'function') throw new Error('接口未就绪');
    todaySnapshot = await window.pet.today(force ? { force: true } : undefined);
    renderTodayCards();
    const upd = document.getElementById('todayUpdated');
    if (upd) upd.textContent = '更新于 ' + new Date().toLocaleTimeString('zh-CN', { hour12: false });
  } catch (error) {
    const wEl = document.getElementById('tdWeather');
    if (wEl) wEl.textContent = '读取失败';
  } finally {
    todayInFlight = false;
  }
}

let todayControlsBound = false;
function bindTodayControls() {
  if (todayControlsBound) return;
  const btn = document.getElementById('todayRefreshBtn');
  const auto = document.getElementById('todayAuto');
  if (!btn && !auto) return;
  todayControlsBound = true;
  if (btn) {
    btn.addEventListener('click', async () => {
      btn.classList.add('is-busy');
      try { await refreshTodayPanel(true); if (typeof refreshMarketWatchUi === 'function') refreshMarketWatchUi(true).catch(() => {}); } finally { btn.classList.remove('is-busy'); }
    });
  }
  // 倒计时选择器：滚轮调整 时/分/秒
  const timerPicker = document.getElementById('tdTimerPicker');
  if (timerPicker) {
    // 悬停或聚焦即接管滚轮；移开立刻交还给页面滚动（防止误触）
    const setEditing = (on) => {
      if (on) timerPicker.classList.add('is-editing');
      else timerPicker.classList.remove('is-editing');
    };
    timerPicker.addEventListener('mouseenter', () => setEditing(true));
    timerPicker.addEventListener('mouseleave', () => setEditing(false));
    timerPicker.addEventListener('focusin', () => setEditing(true));
    timerPicker.addEventListener('focusout', () => setEditing(false));

    timerPicker.addEventListener('wheel', (event) => {
      if (!timerPicker.classList.contains('is-editing')) return; // 未激活：不拦页面滚动
      const col = event.target.closest('.tp-col');
      if (!col) return;
      event.preventDefault();
      const dir = event.deltaY < 0 ? 1 : -1;
      const unit = col.dataset.unit;

      // 上限 24:00:00 —— 时到 24 后，分秒锁定在 00
      if (unit === 'h') {
        const next = Math.min(24, Math.max(0, timerSel.h + dir));
        timerSel.h = next;
        if (next >= 24) { timerSel.m = 0; timerSel.s = 0; }
      } else {
        if (timerSel.h >= 24) return; // 24 时时分秒不可再调
        if (unit === 'm') timerSel.m = (timerSel.m + dir + 60) % 60;
        else timerSel.s = (timerSel.s + dir + 60) % 60;
      }
      // 双保险：总时长不超过 24 小时
      if (timerSel.h * 3600 + timerSel.m * 60 + timerSel.s > 24 * 3600) {
        timerSel.h = 24; timerSel.m = 0; timerSel.s = 0;
      }
      renderTimerPicker();
    }, { passive: false });
    renderTimerPicker();
  }

  // 键盘输入：三个区块独立，小时 > 24 立即 24:00:00
  ['tpH', 'tpM', 'tpS'].forEach((id) => {
    const el = document.getElementById(id);
    if (!el) return;
    const unit = id === 'tpH' ? 'h' : id === 'tpM' ? 'm' : 's';
    el.addEventListener('input', () => {
      el.value = String(el.value || '').replace(/\D/g, '').slice(0, 2);
    });
    el.addEventListener('blur', () => commitTimerInput(unit));
    el.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        el.blur();
      }
    });
  });

  const clockPlay = document.getElementById('clockPlay');
  const clockPause = document.getElementById('clockPause');
  const clockReset = document.getElementById('clockReset');

  const applyClockState = (st) => {
    if (todaySnapshot && st) {
      todaySnapshot.stopwatch = st;
      todaySnapshot.clock = Date.now();
      renderTodayCards();
    }
  };

  if (clockPlay) {
    clockPlay.addEventListener('click', async () => {
      const total = timerSel.h * 3600 + timerSel.m * 60 + timerSel.s;
      try {
        if (total > 0) {
          // 设了目标时间 → 倒计时
          await window.pet.timerStart(total);
          todaySnapshot = await window.pet.today();
          renderTodayCards();
        } else {
          // 没设 → 正计时
          applyClockState(await window.pet.stopwatch('start'));
        }
      } catch { /* 忽略 */ }
    });
  }

  if (clockPause) {
    clockPause.addEventListener('click', async () => {
      try { applyClockState(await window.pet.stopwatch('pause')); } catch { /* 忽略 */ }
    });
  }

  if (clockReset) {
    clockReset.addEventListener('click', async () => {
      try {
        await window.pet.timerCancel();
        applyClockState(await window.pet.stopwatch('reset'));
        todaySnapshot = await window.pet.today();
        renderTodayCards();
      } catch { /* 忽略 */ }
    });
  }
}

window.addEventListener('mousedown', (e) => {
  if (e.button !== 0) return;
  const hit = interactiveAt(e.clientX, e.clientY);
  if (hit !== 'model') return;
  e.preventDefault();
  pressState = {
    screenX: e.screenX,
    screenY: e.screenY,
    clientX: e.clientX,
    clientY: e.clientY,
    region: classifyModelHit(e.clientX, e.clientY),
  };
  stageEl.style.cursor = dragEnabled ? 'grab' : 'pointer';
});

// 拖拽：按下后移动超过阈值才开始，避免点击时误拖
window.addEventListener('mousemove', (e) => {
  // 截图工具（如 QQ）会捕获鼠标，导致收不到 mouseup；
  // 一旦发现鼠标已经松开，就把拖拽状态复位，否则之后点击全部失灵。
  if ((dragging || pressState) && e.buttons === 0) {
    if (dragging) {
      dragging = false;
      PET_DRAG.active = false;
      // 鼠标在窗口外松开时只有这条兜底路径会走到这里。跳屏锁必须一起清掉，
      // 否则 edgeJumped 永远停在 true，之后怎么拖都不会再跨屏。
      PET_DRAG.edgeJumped = false;
      if (window.pet && window.pet.dragEnd) window.pet.dragEnd();
      if (stageEl) stageEl.style.cursor = dragEnabled ? 'grab' : 'pointer';
      // 窗外松手（常见于刚跳屏时鼠标还在原屏）同样强制校准小星星位置
      scheduleStarRelocate([0, 120]);
    }
    pressState = null;
  }
  if (!pressState || !dragEnabled) return;
  const dx = e.screenX - pressState.screenX;
  const dy = e.screenY - pressState.screenY;
  // 截图等工具会让 pressState 停留在很久以前的位置，位移会突然变得极大。
  // 这种情况下把当前鼠标位置当作新起点，避免模型跳位。
  if (!dragging && Math.hypot(dx, dy) > 200) {
    pressState = { screenX: e.screenX, screenY: e.screenY, clientX: e.clientX, clientY: e.clientY, region: pressState.region };
    return;
  }
  if (!dragging) {
    if (Math.hypot(dx, dy) < 4) return;
    dragging = true;
    PET_DRAG.active = true;
    PET_DRAG.region = pressState.region;
    PET_DRAG.lastScreenX = pressState.screenX;
    PET_DRAG.lastScreenY = pressState.screenY;
    PET_DRAG.lastAt = performance.now();
    if (stageEl) stageEl.style.cursor = 'grabbing';
    // PET_MODEL_STAGE：窗口固定，拖拽只移动模型（记下起始舞台坐标）
    PET_DRAG.origin = petModelStage
      ? { x: petModelStage.x, y: petModelStage.y }
      : { x: window.innerWidth / 2, y: window.innerHeight - 6 };
  }
  const nowMove = performance.now();
  const dtMove = Math.max(0.001, (nowMove - (PET_DRAG.lastAt || nowMove)) / 1000);
  PET_DRAG.vx = (e.screenX - PET_DRAG.lastScreenX) / dtMove;
  PET_DRAG.vy = (e.screenY - PET_DRAG.lastScreenY) / dtMove;
  PET_DRAG.lastScreenX = e.screenX;
  PET_DRAG.lastScreenY = e.screenY;
  PET_DRAG.lastAt = nowMove;
  if (PET_DRAG.origin) {
    // 模型位置钳制在窗口内，避免拖出窗口被裁掉"消失"
    const margin = 40;
    const maxX = Math.max(margin, window.innerWidth - margin);
    // 纵向允许模型底部贴到窗口底边，才能覆盖屏幕下半部分
    // 允许模型底部超出窗口，补偿贴图的透明边缘，让可见的脚能真正贴到屏幕底
    // 模型贴图底部有约 212px 透明边（裙摆），补偿它让可见的脚正好贴到屏幕底
    // 脚 = maxY - 212，这里设成 730
    // 窗口 Y 延伸到屏幕最大（窗口高），模型锚点不超过窗口底，避免被裁剪
    // PET_RATIO：锚点上限 = 窗口高 + 315（透明偏移），脚正好贴窗口底
    const nextX = clamp(PET_DRAG.origin.x + dx, margin, maxX);
    const maxY = window.innerHeight + Math.round((model ? model.getBounds().height : 845) * 0.3728);
    const nextY = clamp(PET_DRAG.origin.y + dy, 0, maxY);
    petModelStage = { x: nextX, y: nextY };
    // 保存模型位置
    try { localStorage.setItem('petModelStage', JSON.stringify({ x: nextX, y: nextY })); } catch {}
    layout();
    // 小星星跟随模型：拖拽时强制它重新定位
    dockAnchorDirty = true;
    if (typeof refreshOverlayPlacement === 'function') refreshOverlayPlacement();
    // 到达边缘附近才尝试跨屏
    if (nextX <= margin + 2 || nextX >= maxX - 2 ||
        nextY <= margin + 2 || nextY >= maxY - 2) {
      handleModelStageEdge(nextX, nextY, e);
    }
  }
});

window.addEventListener('mouseup', (e) => {
  // 任何一次松手都要解锁跨屏跳，避免上一次拖拽的锁残留导致之后跳不回去。
  PET_DRAG.edgeJumped = false;
  if (!pressState) return;
  const press = pressState;
  pressState = null;
  if (dragging) {
    dragging = false;
    PET_DRAG.active = false;
    PET_DRAG.edgeJumped = false;
    PET_DRAG.vx = clamp(PET_DRAG.vx, -10, 10);
    PET_DRAG.vy = clamp(PET_DRAG.vy, -8, 8);
    stageEl.style.cursor = dragEnabled ? 'grab' : 'pointer';
    if (window.pet && window.pet.dragEnd) window.pet.dragEnd();
    SKIRT_CLOTH.kick(clamp(-PET_DRAG.vx * 0.1, -1, 1));
    console.log('[pet] put down ' + PET_DRAG.region);
    // 记录最后位置（模型锚点的屏幕坐标），重启后恢复
    try {
      if (petModelStage && window.pet && typeof window.pet.setModelPos === 'function') {
        const mb = typeof window.__getLatestMainBounds === 'function' ? window.__getLatestMainBounds() : null;
        const winOriginX = mb && Number.isFinite(mb.x) ? mb.x : window.screenX;
        const winOriginY = mb && Number.isFinite(mb.y) ? mb.y : window.screenY;
        window.pet.setModelPos(
          Math.round(winOriginX + petModelStage.x),
          Math.round(winOriginY + petModelStage.y)
        );
      }
    } catch (e2) {}
    scheduleStarRelocate([0, 90, 220]);
    return;
  }
  const b = modelRect;
  if (!press.region) return; // 体型2 等未定义区域不触发任何触摸反应
  const direction = b && b.width
    ? clamp((press.clientX - b.x) / b.width, 0, 1)
    : 0.5;
  if (press.region === 'feetLeft' || press.region === 'feetRight') {
    playTouchVoice(press.region);
    toggleFootwear(performance.now(), press.region === 'feetRight' ? 1 : -1);
    return;
  }
  logHitDebug(press.region, press.clientX, press.clientY);
  triggerTouchReaction(press.region, performance.now(), direction);
});

// 双击她 → 打开/收起气泡
window.addEventListener('dblclick', (e) => {
  if (interactiveAt(e.clientX, e.clientY) === 'model') togglePanel();
});

// ---------- 面板 ----------
let panelToggleToken = 0;

// 旧桌宠 WPF 版的 BumpyRect：四周由端点相接的半圆弧组成，
// 不是独立圆点。转换成 SVG 的 A 命令后，尺寸变化时仍保持一圈连续花边。
const laceSvgEl = document.querySelector('.lace-frame .lace-edge');
const laceFillEl = laceSvgEl && laceSvgEl.querySelector('.lace-edge__fill');
const lacePathEl = laceSvgEl && laceSvgEl.querySelector('.lace-edge__path');
const PANEL_EDGE_STYLE = 'straight';
const LACE_SCALLOP_RADIUS = 17;
// 描边只向内让出半个线宽，避免 SVG 把最外侧裁掉；花边形状和起伏中心不变。
const LACE_VISIBLE_INSET = 0.8;
let laceResizeObserver = null;
let laceFrameRequest = 0;

function legacyBumpyRectSegments(width, height, radius) {
  const w = Math.max(1, Number(width) || 1);
  const h = Math.max(1, Number(height) || 1);
  const r = Math.max(1, Number(radius) || LACE_SCALLOP_RADIUS);
  const innerWidth = Math.max(1, w - 2 * r);
  const innerHeight = Math.max(1, h - 2 * r);
  return {
    countX: Math.max(1, Math.round(innerWidth / (2 * r))),
    countY: Math.max(1, Math.round(innerHeight / (2 * r))),
  };
}

function legacyBumpyRectPath(
  width,
  height,
  radius = LACE_SCALLOP_RADIUS,
  originX = 0,
  originY = 0,
  segments = null
) {
  const w = Math.max(1, Number(width) || 1);
  const h = Math.max(1, Number(height) || 1);
  const r = Math.max(1, Number(radius) || 7);
  const ox = Number(originX) || 0;
  const oy = Number(originY) || 0;
  const number = (value) => Number(value.toFixed(3));

  if (w < 5 * r || h < 5 * r) {
    return `M ${number(ox)} ${number(oy)} H ${number(ox + w)} V ${number(oy + h)} H ${number(ox)} Z`;
  }

  const innerWidth = w - 2 * r;
  const innerHeight = h - 2 * r;
  const autoSegments = legacyBumpyRectSegments(w, h, r);
  const countX = Math.max(1, Number(segments && segments.countX) || autoSegments.countX);
  const countY = Math.max(1, Number(segments && segments.countY) || autoSegments.countY);
  const stepX = innerWidth / countX;
  const stepY = innerHeight / countY;
  const left = ox + r;
  const top = oy + r;
  const right = ox + w - r;
  const bottom = oy + h - r;
  const commands = [`M ${number(left)} ${number(top)}`];
  let x = left;
  let y = top;

  for (let index = 0; index < countX; index += 1) {
    x += stepX;
    commands.push(`A ${number(stepX / 2)} ${number(stepX / 2)} 0 0 1 ${number(x)} ${number(top)}`);
  }
  for (let index = 0; index < countY; index += 1) {
    y += stepY;
    commands.push(`A ${number(stepY / 2)} ${number(stepY / 2)} 0 0 1 ${number(right)} ${number(y)}`);
  }
  for (let index = 0; index < countX; index += 1) {
    x -= stepX;
    commands.push(`A ${number(stepX / 2)} ${number(stepX / 2)} 0 0 1 ${number(x)} ${number(bottom)}`);
  }
  for (let index = 0; index < countY; index += 1) {
    y -= stepY;
    commands.push(`A ${number(stepY / 2)} ${number(stepY / 2)} 0 0 1 ${number(left)} ${number(y)}`);
  }
  commands.push('Z');
  return commands.join(' ');
}

function paintLegacyLace() {
  laceFrameRequest = 0;
  if (PANEL_EDGE_STYLE === 'straight') {
    if (laceSvgEl) laceSvgEl.style.display = 'none';
    if (panelEl) {
      panelEl.style.clipPath = 'none';
      panelEl.style.webkitClipPath = 'none';
    }
    return;
  }
  if (!laceSvgEl || !laceFillEl || !lacePathEl || !laceSvgEl.isConnected) return;
  // clientWidth/clientHeight 不受面板收起时 scale(.9) 的影响，弧线半径不会随动画变形。
  const width = Math.max(1, laceSvgEl.clientWidth || (panelEl && panelEl.clientWidth) || 1);
  const height = Math.max(1, laceSvgEl.clientHeight || (panelEl && panelEl.clientHeight) || 1);
  const outerSegments = legacyBumpyRectSegments(width, height, LACE_SCALLOP_RADIUS);
  const pathData = legacyBumpyRectPath(
    width,
    height,
    LACE_SCALLOP_RADIUS,
    0,
    0,
    outerSegments
  );
  const visiblePathData = legacyBumpyRectPath(
    Math.max(1, width - LACE_VISIBLE_INSET * 2),
    Math.max(1, height - LACE_VISIBLE_INSET * 2),
    LACE_SCALLOP_RADIUS,
    LACE_VISIBLE_INSET,
    LACE_VISIBLE_INSET,
    outerSegments
  );
  laceSvgEl.setAttribute('viewBox', `0 0 ${width} ${height}`);
  laceFillEl.setAttribute('d', pathData);
  lacePathEl.setAttribute('d', visiblePathData);
  if (panelEl) {
    // 旧版菜单的外围是空的：面板本体、底纹和内容都裁到花边轮廓内。
    panelEl.style.clipPath = `path("${pathData}")`;
    panelEl.style.webkitClipPath = `path("${pathData}")`;
  }
}

function scheduleLegacyLacePaint() {
  if (laceFrameRequest) return;
  laceFrameRequest = requestAnimationFrame(paintLegacyLace);
}

function initLegacyLace() {
  paintLegacyLace();
  if (PANEL_EDGE_STYLE === 'straight') return;
  if (typeof ResizeObserver === 'function' && panelEl) {
    laceResizeObserver = new ResizeObserver(scheduleLegacyLacePaint);
    laceResizeObserver.observe(panelEl);
  }
  window.addEventListener('resize', scheduleLegacyLacePaint, { passive: true });
}

const STICKER_ATLAS = Object.freeze({
  columns: 12,
  rows: 11,
  cell: 80,
  width: 960,
  height: 880,
  count: 124,
  maxLive: 14,
});
const stickerMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
let stickerDriftRunning = false;
let stickerSpawnTimer = 0;
let stickerBag = [];
let stickerSerial = 0;

function stickerRandom(min, max) {
  return min + Math.random() * (max - min);
}

function nextStickerIndex() {
  if (stickerBag.length === 0) {
    stickerBag = Array.from({ length: STICKER_ATLAS.count }, (_, index) => index);
    for (let index = stickerBag.length - 1; index > 0; index -= 1) {
      const swap = Math.floor(Math.random() * (index + 1));
      [stickerBag[index], stickerBag[swap]] = [stickerBag[swap], stickerBag[index]];
    }
  }
  return stickerBag.pop();
}

function removeStickerNode(node) {
  if (node && node.isConnected) node.remove();
}

function sampleStickerPlacement(scale) {
  const layerRect = stickerDriftEl.getBoundingClientRect();
  const layerWidth = Math.max(1, layerRect.width || 360);
  const layerHeight = Math.max(1, layerRect.height || 566);
  const size = STICKER_ATLAS.cell * scale;
  const maxLeft = Math.max(2, layerWidth - size - 2);
  const maxTop = Math.max(8, layerHeight - size - 2);
  // 给旋转和后续漂移留出空间。贴在当前瞬间不碰还不够，
  // 它们缓慢移动几分钟后也应该尽量不挤在一起。
  const driftRoom = 12;
  const clearance = 4;
  const existing = [...stickerDriftEl.querySelectorAll('.sticker-drift__item')]
    .map((node) => {
      const rect = node.getBoundingClientRect();
      return {
        left: rect.left - layerRect.left - driftRoom,
        top: rect.top - layerRect.top - driftRoom,
        right: rect.right - layerRect.left + driftRoom,
        bottom: rect.bottom - layerRect.top + driftRoom,
      };
    });

  for (let attempt = 0; attempt < 80; attempt += 1) {
    const left = stickerRandom(2, maxLeft);
    const top = stickerRandom(8, maxTop);
    const candidate = {
      left: left - driftRoom,
      top: top - driftRoom,
      right: left + size + driftRoom,
      bottom: top + size + driftRoom,
    };
    let clear = true;

    for (const rect of existing) {
      const separated =
        candidate.right + clearance <= rect.left ||
        candidate.left >= rect.right + clearance ||
        candidate.bottom + clearance <= rect.top ||
        candidate.top >= rect.bottom + clearance;
      if (!separated) {
        clear = false;
        break;
      }
    }
    if (clear) {
      return {
        leftPercent: (left / layerWidth) * 100,
        topPercent: (top / layerHeight) * 100,
      };
    }
  }
  // 找不到真正空位时宁可不补，也不要硬塞一张压在旧贴纸上。
  return null;
}

function spawnDriftingSticker(initialProgress = 0) {
  if (!stickerDriftEl || !stickerDriftRunning || document.hidden ||
    stickerMotionQuery.matches || !panelEl.classList.contains('on')) return false;

  const live = [...stickerDriftEl.querySelectorAll('.sticker-drift__item')];
  if (live.length >= STICKER_ATLAS.maxLive) return false;

  const index = nextStickerIndex();
  const column = index % STICKER_ATLAS.columns;
  const row = Math.floor(index / STICKER_ATLAS.columns);
  const scaleA = stickerRandom(0.64, 0.90);
  const scaleB = scaleA * stickerRandom(0.96, 1.04);
  const rotA = stickerRandom(-13, 13);
  const rotB = rotA + stickerRandom(-8, 8);
  const moveAngle = stickerRandom(0, Math.PI * 2);
  const moveDistance = stickerRandom(10, 28);
  const moveX = Math.cos(moveAngle) * moveDistance;
  const moveY = Math.sin(moveAngle) * moveDistance;
  const swayX = moveX * 0.45 + stickerRandom(-7, 7);
  const swayY = moveY * 0.45 + stickerRandom(-7, 7);
  const placement = sampleStickerPlacement(scaleA);
  if (!placement) return false;
  const node = document.createElement('span');

  node.className = 'sticker-drift__item';
  node.dataset.stickerIndex = String(index);
  node.dataset.stickerSerial = String(++stickerSerial);
  node.setAttribute('aria-hidden', 'true');
  node.style.left = placement.leftPercent.toFixed(2) + '%';
  node.style.top = placement.topPercent.toFixed(2) + '%';
  node.style.backgroundPosition =
    `${-column * STICKER_ATLAS.cell}px ${-row * STICKER_ATLAS.cell}px`;
  node.style.setProperty('--sticker-scale-a', scaleA.toFixed(3));
  node.style.setProperty('--sticker-scale-b', scaleB.toFixed(3));
  node.style.setProperty('--sticker-rot-a', rotA.toFixed(2) + 'deg');
  node.style.setProperty('--sticker-rot-b', rotB.toFixed(2) + 'deg');
  node.style.setProperty('--sticker-opacity', stickerRandom(0.09, 0.13).toFixed(3));
  node.style.setProperty('--sticker-mid-x', swayX.toFixed(1) + 'px');
  node.style.setProperty('--sticker-mid-y', swayY.toFixed(1) + 'px');
  node.style.setProperty('--sticker-mid-scale', ((scaleA + scaleB) / 2).toFixed(3));
  node.style.setProperty('--sticker-mid-rot', ((rotA + rotB) / 2).toFixed(2) + 'deg');
  node.style.setProperty('--sticker-dx', moveX.toFixed(1) + 'px');
  node.style.setProperty('--sticker-dy', moveY.toFixed(1) + 'px');
  const life = Math.round(stickerRandom(34000, 52000));
  node.style.setProperty('--sticker-life', life + 'ms');
  if (initialProgress > 0) {
    node.style.animationDelay = -Math.round(life * initialProgress) + 'ms';
  }
  node.addEventListener('animationend', () => removeStickerNode(node), { once: true });
  stickerDriftEl.appendChild(node);
  return true;
}

function queueStickerSpawn() {
  clearTimeout(stickerSpawnTimer);
  stickerSpawnTimer = 0;
  if (!stickerDriftRunning || stickerMotionQuery.matches || document.hidden) return;
  stickerSpawnTimer = setTimeout(() => {
    spawnDriftingSticker();
    queueStickerSpawn();
  }, Math.round(stickerRandom(900, 1900)));
}

function startStickerDrift() {
  if (!stickerDriftEl || stickerMotionQuery.matches || document.hidden) return;
  stickerDriftRunning = true;
  if (stickerDriftEl.childElementCount === 0) {
    for (let index = 0; index < 10; index += 1) {
      spawnDriftingSticker(stickerRandom(0.08, 0.74));
    }
  }
  queueStickerSpawn();
}

function stopStickerDrift() {
  stickerDriftRunning = false;
  clearTimeout(stickerSpawnTimer);
  stickerSpawnTimer = 0;
  if (stickerDriftEl) stickerDriftEl.textContent = '';
}

function setSettingsOpen(force) {
  if (!settingsButtonEl || !settingsMenuEl) return;
  settingsOpen = typeof force === 'boolean' ? force : !settingsOpen;
  settingsButtonEl.setAttribute('aria-expanded', settingsOpen ? 'true' : 'false');
  settingsButtonEl.setAttribute('aria-label', settingsOpen ? '关闭桌宠设置' : '打开桌宠设置');
  settingsMenuEl.setAttribute('aria-hidden', settingsOpen ? 'false' : 'true');
  settingsMenuEl.classList.toggle('on', settingsOpen);
  if (panelEl) panelEl.classList.toggle('settings-open', settingsOpen);
  if (settingsOpen) {
    settingsMenuEl.scrollTop = 0;
    refreshProactiveStatus();
    refreshScreenStatus();
    restoreVoiceSettings();
    loadCalendarConfig();
    if (typeof loadAppleCaldavSettings === 'function') loadAppleCaldavSettings();
    if (typeof loadMobileNotifySettings === 'function') loadMobileNotifySettings();
    if (typeof loadMegaBackupSettings === 'function') loadMegaBackupSettings();
    if (settingsDoneEl) setTimeout(() => settingsDoneEl.focus(), 30);
  } else if (settingsMenuEl.contains(document.activeElement)) {
    settingsButtonEl.focus();
  }
}

// ---------- 情绪看板 ----------
let emotionDashboardOpen = false;

function syncEmotionDashboardState(openOverride) {
  emotionDashboardOpen = typeof openOverride === 'boolean'
    ? openOverride
    : emotionDashboardOpen;
  if (emotionButtonEl) {
    emotionButtonEl.setAttribute('aria-expanded', emotionDashboardOpen ? 'true' : 'false');
    emotionButtonEl.title = emotionDashboardOpen ? '关闭人格卡调节窗口' : '打开人格卡与 DSH 自动修正窗口';
    emotionButtonEl.setAttribute('aria-label', emotionDashboardOpen ? '关闭人格卡调节窗口' : '打开人格卡与 DSH 自动修正窗口');
  }
  if (emotionDashboardOpen) {
    setIgnore(false);
    requestAnimationFrame(positionEmotionDashboard);
  } else if (lastPointer) {
    applyPointerInteraction(lastPointer.x, lastPointer.y);
  } else {
    setIgnore(true);
  }
}

function toggleEmotionDashboard(force) {
  const api = window.pet;
  if (!api || !api.openEmotionWindow || !api.closeEmotionWindow) return false;
  const open = typeof force === 'boolean' ? force : !emotionDashboardOpen;
  if (open) {
    if (!panelEl.classList.contains('on')) return false;
    setSettingsOpen(false);
    const rect = panelEl.getBoundingClientRect();
        const emOrigin = getMainWindowOrigin(chatLayoutInfo || overlayDisplayInfo);
    api.openEmotionWindow({
      left: Math.round(emOrigin.x + rect.left),
      top: Math.round(emOrigin.y + rect.top),
      width: EMOTION_DASHBOARD_WIDTH,
      panelWidth: Math.round(rect.width),
      height: Math.round(rect.height),
    });
    syncEmotionDashboardState(true);
  } else {
    api.closeEmotionWindow();
    syncEmotionDashboardState(false);
  }
  return true;
}

function initEmotionDashboard() {
  if (window.pet && window.pet.onEmotionWindowState) {
    window.pet.onEmotionWindowState((open) => {
      syncEmotionDashboardState(!!open);
    });
  }
}

async function togglePanel(force) {
  const token = ++panelToggleToken;
  const on = typeof force === 'boolean' ? force : !panelEl.classList.contains('on');
  setSettingsOpen(false);
  if (!on && emotionDashboardOpen) toggleEmotionDashboard(false);
  chatTransitioning = true;
  try {
    if (on) {
      let info = null;
      if (window.pet && window.pet.displayLayout && model) {
        const before = await window.pet.displayLayout();
        info = chatLayoutAtCurrentWindow(before);
      }
      if (token !== panelToggleToken) return;
      chatLayoutInfo = info;
      chatPanelCanvasReady = false;
      layout(true);
      if (info) positionChatPanel(info);
      panelEl.classList.add('on');
      if (window.pet && typeof window.pet.setFocusable === 'function') window.pet.setFocusable(true);
      if (typeof scheduleAllMessageDisclosures === 'function') scheduleAllMessageDisclosures();
      startStickerDrift();
    } else {
      panelEl.classList.remove('on');
      stopStickerDrift();
      chatPanelCanvasReady = false;
      chatLayoutInfo = null;
      manualChatPanelPosition = null;
      if (window.pet && window.pet.endChatLayout) await window.pet.endChatLayout();
      layout();
    }
  } finally {
    chatTransitioning = false;
  }
  if (token !== panelToggleToken) return;
  dockEl.setAttribute('aria-expanded', on ? 'true' : 'false');
  if (!on) {
    dockAnchorDirty = true;
    refreshOverlayPlacement({ forceDock: true });
  }
  // 关面板后旧的鼠标坐标会误触穿透，清掉等真实移动再判断
  if (!on) lastPointer = null;
  if (!on && window.pet && typeof window.pet.setFocusable === 'function') window.pet.setFocusable(true);
  setIgnore(false);
  // 面板开合会改变胶囊是否该出现：展开时让位，收起时补位。轨迹不重置。
  renderPhaseCapsule();
  if (on) {
    if (activeAppView === 'chat') {
      if (chatLogEl) chatLogEl.scrollTop = chatLogEl.scrollHeight;
      setTimeout(() => chatSayEl && chatSayEl.focus(), 90);
    } else {
      logEl.scrollTop = logEl.scrollHeight;
      setTimeout(() => sayEl.focus(), 90);
    }
    if (activeAppView === 'chat') loadChatSessions();
    else loadSessions();
  } else {
    sayEl.blur();
    if (chatSayEl) chatSayEl.blur();
  }
  requestAnimationFrame(() => {
    if (token !== panelToggleToken) return;
    layout();
    if (on && chatLayoutInfo) positionChatPanel(chatLayoutInfo);
    else {
      dockAnchorDirty = true;
      refreshOverlayPlacement({ forceDock: true });
    }
  });
}

dockEl.addEventListener('click', (e) => {
  e.stopPropagation();
  togglePanel();
});
dockEl.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    togglePanel();
  }
});
closeEl.addEventListener('click', (e) => {
  e.stopPropagation();
  togglePanel(false);
});
if (settingsButtonEl) {
  settingsButtonEl.addEventListener('click', (e) => {
    e.stopPropagation();
    setSettingsOpen();
  });
}
if (settingsDoneEl) {
  settingsDoneEl.addEventListener('click', (e) => {
    e.stopPropagation();
    setSettingsOpen(false);
  });
}
document.addEventListener('pointerdown', (e) => {
  if (!settingsMenuEl || !settingsButtonEl) return;
  if (
    settingsOpen &&
    !settingsMenuEl.contains(e.target) &&
    !settingsButtonEl.contains(e.target)
  ) setSettingsOpen(false);
}, true);
for (const button of formChoiceEls) {
  button.addEventListener('click', (e) => {
    e.stopPropagation();
    selectPetForm(Number(button.dataset.form), true, true);
  });
}
if (dragSwitchEl) {
  dragSwitchEl.addEventListener('click', (e) => {
    e.stopPropagation();
    setDragEnabled(!dragEnabled, true);
  });
}
if (autoStartSwitchEl) {
  autoStartSwitchEl.addEventListener('click', (e) => {
    e.stopPropagation();
    setAutoStart(!autoStartEnabled, true);
  });
}
if (dshReconnectEl) {
  dshReconnectEl.addEventListener('click', async (e) => {
    e.stopPropagation();
    dshReconnectEl.disabled = true;
    try {
      await prepareDshConnection();
      loadSessions();
      loadChatSessions();
      const pendingSetup = appInfo && (appInfo.dshSetupState === 'installed' || appInfo.dshSetupState === 'waiting-for-dsh-exit');
      if (!pendingSetup && !(agentStatus && agentStatus.connected)) {
        const rawErr = (agentStatus && agentStatus.error) || '';
        const code = rawErr ? classifyClientErrorCode(rawErr) : 'ERR_NETWORK';
        showPresetErrorModal(code === 'ERR_UNKNOWN' ? 'ERR_NETWORK' : code, {
          service: 'DSH 桥接连接',
          title: '未检测到 DSH 本机桥',
          message: '重连未能接上正在运行的 DSH 客户端，请确认 DSH 已启动后再点击重连。',
          detail: rawErr,
        });
      }
    } catch (err) {
      const rawErr = (err && err.message) ? String(err.message) : String(err || '');
      showPresetErrorModal(classifyClientErrorCode(rawErr), {
        service: 'DSH 桥接连接',
        detail: rawErr,
      });
    } finally {
      dshReconnectEl.disabled = false;
    }
  });
}
if (updateActionEl) {
  updateActionEl.addEventListener('click', (e) => {
    e.stopPropagation();
    handleUpdateAction();
  });
}
if (voiceSwitchEl) {
  voiceSwitchEl.addEventListener('click', (e) => {
    e.stopPropagation();
    setVoiceEnabled(!voiceEnabled);
  });
}
if (headerMuteSwitchEl) {
  headerMuteSwitchEl.addEventListener('click', (e) => {
    e.stopPropagation();
    setVoiceEnabled(!voiceEnabled);
  });
}
for (const button of layerChoiceEls) {
  button.addEventListener('click', (e) => {
    e.stopPropagation();
    setWindowLayer(button.dataset.layer, true);
  });
}
if (window.pet && window.pet.onWindowLayer) {
  window.pet.onWindowLayer((layer) => {
    windowLayer = normalizeWindowLayer(layer);
    windowLayerBusy = false;
    renderWindowLayer();
  });
}
if (window.pet && typeof window.pet.onActivity === 'function') {
  window.pet.onActivity((snapshot) => renderActivitySnapshot(snapshot));
}
if (activityChipEl) {
  activityChipEl.addEventListener('click', (e) => {
    e.stopPropagation();
    focusActivitySettings();
  });
}
if (activityAwarenessSwitchEl) {
  activityAwarenessSwitchEl.addEventListener('click', (e) => {
    e.stopPropagation();
    setActivityAwareness(activitySnapshot.enabled === false);
  });
}
if (activityClearEl) {
  activityClearEl.addEventListener('click', (e) => {
    e.stopPropagation();
    clearActivityHistory();
  });
}
if (screenSwitchEl) {
  screenSwitchEl.addEventListener('click', (e) => {
    e.stopPropagation();
    updateScreenPermission(screenStatus.enabled !== true);
  });
}
if (proactiveSwitchEl) {
  proactiveSwitchEl.addEventListener('click', (e) => {
    e.stopPropagation();
    updateProactiveSettings({ enabled: proactiveStatus.enabled !== true });
  });
}
if (proactiveSilenceSelectEl) {
  proactiveSilenceSelectEl.addEventListener('change', (e) => {
    e.stopPropagation();
    const value = Number(proactiveSilenceSelectEl.value);
    if (Number.isFinite(value) && value > 0) {
      updateProactiveSettings({ minSilenceMinutes: value });
    }
  });
}
if (proactiveCooldownSelectEl) {
  proactiveCooldownSelectEl.addEventListener('change', (e) => {
    e.stopPropagation();
    const value = Number(proactiveCooldownSelectEl.value);
    if (Number.isFinite(value) && value > 0) {
      updateProactiveSettings({ cooldownMinutes: value });
    }
  });
}
if (proactiveDailySelectEl) {
  proactiveDailySelectEl.addEventListener('change', (e) => {
    e.stopPropagation();
    const value = Number(proactiveDailySelectEl.value);
    if (Number.isFinite(value) && value > 0) {
      updateProactiveSettings({ dailyLimit: value });
    }
  });
}
if (proactiveQuietStartEl) {
  proactiveQuietStartEl.addEventListener('change', (e) => {
    e.stopPropagation();
    const value = proactiveTimeValue(proactiveQuietStartEl.value, '');
    if (value) updateProactiveSettings({ quietStart: value });
  });
}
if (proactiveQuietEndEl) {
  proactiveQuietEndEl.addEventListener('change', (e) => {
    e.stopPropagation();
    const value = proactiveTimeValue(proactiveQuietEndEl.value, '');
    if (value) updateProactiveSettings({ quietEnd: value });
  });
}
if (modelSizeRangeEl) {
  modelSizeRangeEl.addEventListener('input', () => {
    applyModelSize(modelSizeRangeEl.value, false, false);
  });
  modelSizeRangeEl.addEventListener('change', () => {
    applyModelSize(modelSizeRangeEl.value, true, true);
  });
}
if (modelSizeDefaultEl) {
  modelSizeDefaultEl.addEventListener('click', (e) => {
    e.stopPropagation();
    applyModelSize(DEFAULT_MODEL_SIZE, true);
  });
}

for (const tab of viewTabEls) {
  tab.addEventListener('click', (e) => {
    e.stopPropagation();
    setAppView(tab.dataset.appView);
  });
  tab.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    const index = viewTabEls.indexOf(tab);
    const step = e.key === 'ArrowRight' ? 1 : -1;
    const next = viewTabEls[(index + step + viewTabEls.length) % viewTabEls.length];
    setAppView(next.dataset.appView);
    next.focus();
  });
}
for (const button of document.querySelectorAll('.chat-suggestion')) {
  button.addEventListener('click', (e) => {
    e.stopPropagation();
    sendChatMessage(button.dataset.chatPrompt || button.textContent || '');
  });
}
if (chatGoEl) chatGoEl.addEventListener('click', () => sendChatMessage());
if (chatStopEl) chatStopEl.addEventListener('click', cancelChatTurn);
if (chatNewSessionEl) chatNewSessionEl.addEventListener('click', startNewChat);
if (chatSessionPickEl) chatSessionPickEl.addEventListener('change', commitChatSessionPick);
if (chatSayEl) {
  chatSayEl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendChatMessage();
    }
    if (e.key === 'Escape') {
      if (emotionDashboardOpen) toggleEmotionDashboard(false);
      else if (settingsOpen) setSettingsOpen(false);
      else togglePanel(false);
    }
  });
  chatSayEl.addEventListener('input', () => {
    chatSayEl.style.height = '36px';
    chatSayEl.style.height = Math.min(88, chatSayEl.scrollHeight) + 'px';
  });
}

goEl.addEventListener('click', send);
sayEl.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    send();
  }
  if (e.key === 'Escape') {
    if (emotionDashboardOpen) toggleEmotionDashboard(false);
    else if (settingsOpen) setSettingsOpen(false);
    else togglePanel(false);
  }
});
sayEl.addEventListener('input', () => {
  sayEl.style.height = '38px';
  sayEl.style.height = Math.min(96, sayEl.scrollHeight) + 'px';
});
if (logEl) {
  logEl.addEventListener('click', (event) => {
    const button = event.target.closest('.message-disclosure');
    if (!button || !logEl.contains(button)) return;
    event.preventDefault();
    event.stopPropagation();
    toggleMessageDisclosure(button);
  });
}

// 看板会话选择：选中即绑定到对应 DSH 会话
const boardSessionPickEl = document.getElementById('sessionPick');
if (boardSessionPickEl) {
  boardSessionPickEl.addEventListener('change', () => { commitBoardSessionPick(); });
}

if (bridgeStateEl) {
  const retryAgentStatus = () => {
    if (typeof refreshAgentStatus === 'function') refreshAgentStatus();
    loadSessions();
    loadChatSessions();
  };
  bridgeStateEl.addEventListener('click', retryAgentStatus);
  bridgeStateEl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      retryAgentStatus();
    }
  });
}

// 选中即绑定；「锁定」按钮是同一个动作的显式入口，选回「未选会话」等于解除绑定。
if (emotionButtonEl) {
  emotionButtonEl.addEventListener('click', () => toggleEmotionDashboard());
}
el('fQuit').addEventListener('click', () => { if (window.pet) window.pet.quit(); });

window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (emotionDashboardOpen) toggleEmotionDashboard(false);
    else if (settingsOpen) setSettingsOpen(false);
    else togglePanel(false);
    return;
  }

  // 今日页按回车：切换秒表「开始 / 暂停」；重置仍需手动点 🔁
  if (e.key === 'Enter' && activeAppView === 'today') {
    const tag = document.activeElement ? document.activeElement.tagName : '';
    // 输入框里的回车用于确认数值；焦点在按钮上时交给按钮本身
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'BUTTON' || tag === 'SELECT') return;
    if (!panelEl || !panelEl.classList.contains('on')) return;
    if (!window.pet || typeof window.pet.stopwatch !== 'function') return;
    e.preventDefault();
    const running = Boolean(todaySnapshot && todaySnapshot.stopwatch && todaySnapshot.stopwatch.running);
    const action = running ? 'pause' : 'start';
    Promise.resolve(window.pet.stopwatch(action)).then((st) => {
      if (todaySnapshot && st) {
        todaySnapshot.stopwatch = st;
        todaySnapshot.clock = Date.now();
        renderTodayCards();
      }
    }).catch(() => {});
  }
});

document.addEventListener('visibilitychange', () => {
  if (document.hidden) stopStickerDrift();
  else if (panelEl.classList.contains('on')) startStickerDrift();
});
stickerMotionQuery.addEventListener('change', (event) => {
  if (event.matches) stopStickerDrift();
  else if (panelEl.classList.contains('on')) startStickerDrift();
});

(async () => {
  initChatPanelDrag();
  initEmotionDashboard();
  initLegacyLace();
  renderChatHistory();
  setAppView('chat', { focus: false, loadSessions: false });
  await Promise.all([
    restorePetForm(),
    restoreModelSize(),
    restoreAutoStart(),
    restoreWindowLayer(),
    restoreActivityAwareness(),
    restoreVoiceSettings(),
    restoreAppRuntimeInfo(),
    restoreScreenStatus(),
    restoreProactiveStatus(),
  ]);
  boot();
})();

// 调试/自检用：?panel=1 打开面板，?say=xxx 自动说一句（走真链路）
(function () {
  const q = new URLSearchParams(location.search);
  if (q.get('panel') === '1') setTimeout(() => togglePanel(true), 400);
  const settingsTestView = q.get('settings');
  if (settingsTestView) {
    setTimeout(() => {
      setSettingsOpen(true);
      if (settingsTestView === 'update') {
        setTimeout(() => {
          const menu = el('settingsMenu');
          const group = el('appSettingsGroup');
          if (menu && group) menu.scrollTop = Math.max(0, group.offsetTop - 56);
        }, 220);
      }
    }, 1100);
  }
  if (q.get('emotion') === '1') setTimeout(() => toggleEmotionDashboard(true), 900);
  const voiceTest = q.get('voiceTest');
  if (voiceTest) setTimeout(() => speakChatReply(voiceTest), 1200);
  const t = q.get('say');
  if (t) setTimeout(() => { sayEl.value = t; send(); }, 900);
})();

// ---------- 历史遗留函数的兜底实现 ----------
// 早期版本里这些模块被移除了，但调用点仍在。这里补上安全实现，
// 避免运行时 ReferenceError 中断初始化；有真实实现时不会走到这里。
// ---------- 语音朗读 + 头顶气泡 ----------
// 先打字机式显示文字，再等云端语音播完才收起气泡；口型由 tickVoiceAudio 驱动。
const SPEECH_BUBBLE_LINGER_MS = 1600;
let speechBubbleSerial = 0;
let speechBubbleRun = null;
let speechBubblePlacementToken = 0;
let lastChatSpeechText = '';
let lastChatSpeechAt = 0;

function voiceBytesToArrayBuffer(value) {
  if (value instanceof ArrayBuffer) return value.slice(0);
  const bytes = value instanceof Uint8Array
    ? value
    : ArrayBuffer.isView(value)
      ? new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
      : new Uint8Array(value || []);
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}

function stopVoicePlayback() {
  const source = VOICE.source;
  VOICE.source = null;
  VOICE.analyser = null;
  VOICE.samples = null;
  VOICE.playing = false;
  VOICE.lipSync = true;
  VOICE.duration = 0;
  VOICE.level = 0;
  VOICE.mouth = 0;
  try {
    if (source) source.stop();
  } catch (e) {}
}

async function playSingleAudioBuffer(audioBytes, requestSerial, lipSync = true) {
  if (requestSerial !== voiceRequestSerial || !audioBytes) return 0;
  const ctx = ensureVoiceAudioGraph();
  if (!ctx) return 0;
  if (ctx.state === 'suspended') await ctx.resume();
  const bytes = voiceBytesToArrayBuffer(audioBytes);
  if (!bytes.byteLength) return 0;
  const buffer = await ctx.decodeAudioData(bytes);
  if (requestSerial !== voiceRequestSerial) return 0;

  stopVoicePlayback();
  applyVoiceOutputMask();
  const source = ctx.createBufferSource();
  const analyser = ctx.createAnalyser();
  const gain = ctx.createGain();
  analyser.fftSize = 512;
  analyser.smoothingTimeConstant = 0.58;
  gain.gain.value = 1.18;
  source.buffer = buffer;
  source.connect(analyser);
  analyser.connect(gain);
  gain.connect(VOICE.masterGain);
  VOICE.source = source;
  VOICE.analyser = analyser;
  VOICE.samples = new Uint8Array(analyser.fftSize);
  VOICE.duration = Number(buffer.duration) || 0;
  VOICE.playing = true;
  VOICE.lipSync = lipSync !== false;
  speakingUntil = performance.now() + VOICE.duration * 1000;
  return new Promise((resolve) => {
    source.onended = () => {
      if (VOICE.source === source) {
        VOICE.source = null;
        VOICE.analyser = null;
        VOICE.samples = null;
        VOICE.playing = false;
        VOICE.lipSync = true;
        VOICE.level = 0;
        VOICE.mouth = 0;
      }
      resolve(Number(buffer.duration) || 0);
    };
    source.start();
  });
}

async function playVoicePayload(payload, requestSerial) {
  if (
    requestSerial !== voiceRequestSerial
    || !payload
    || payload.ok !== true
  ) return 0;

  // Dual-voice interactive theater skit (multi-beat sequential playback with emotion & lipSync control)
  if (payload.theater && Array.isArray(payload.beats) && payload.beats.length) {
    console.log('[pet] voice theater start: ' + (payload.eventTitle || payload.eventId || 'skit') + ' (' + payload.beats.length + ' beats)');
    let totalDur = 0;
    for (let i = 0; i < payload.beats.length; i++) {
      if (requestSerial !== voiceRequestSerial) break;
      const beat = payload.beats[i];
      if (!beat || !beat.audio) continue;
      try {
        if (beat.emotion && typeof applyChatEmotion === 'function') {
          applyChatEmotion({ face: beat.emotion, at: Date.now() });
        }
        const rawText = String(beat.text || '');
        const rawPrefix = String(beat.bubblePrefix || '');
        const spk = beat.speaker === 'hakimi' || /哈基米/.test(rawPrefix)
          ? 'hakimi'
          : (beat.speaker === 'mystery' || /神秘/.test(rawPrefix) ? 'mystery' : 'fishpet');
        const badgeLabel = spk === 'hakimi'
          ? (rawPrefix.replace(/[：:]\s*$/, '').replace(/（御姐音）/g, '').trim() || '🐱 哈基米')
          : (spk === 'mystery'
            ? (rawPrefix.replace(/[：:]\s*$/, '').trim() || '✨ 神秘声线')
            : (rawPrefix.replace(/[：:]\s*$/, '').trim() || '🐟 大肥鱼'));
        if (rawText && speechBubbleEl) {
          showSpeechBubble(rawText, { speaker: spk, speakerBadge: badgeLabel, instant: true });
        }
        if (speechBubbleRun) {
          const estTailMs = Math.max(2800, (Number(beat.durationEstimate) || 2.5) * 1000 + 2600);
          speechBubbleRun.voiceEndsAt = Math.max(speechBubbleRun.voiceEndsAt || 0, performance.now() + estTailMs);
        }
      } catch (e) {}
      const dur = await playSingleAudioBuffer(beat.audio, requestSerial, beat.lipSync !== false);
      totalDur += dur;
      if (requestSerial !== voiceRequestSerial) break;
      const pauseMs = Math.max(0, Number(beat.pauseAfterMs) || 0);
      if (pauseMs > 0 && i < payload.beats.length - 1) {
        await new Promise((r) => setTimeout(r, pauseMs));
        totalDur += pauseMs / 1000;
      }
    }
    if (speechBubbleRun) {
      speechBubbleRun.voiceEndsAt = performance.now() + 600;
      scheduleSpeechBubbleClose(speechBubbleRun);
    }
    return totalDur;
  }

  if (!payload.audio) return 0;
  const ctx = ensureVoiceAudioGraph();
  if (!ctx) return 0;
  if (ctx.state === 'suspended') await ctx.resume();
  const bytes = voiceBytesToArrayBuffer(payload.audio);
  if (!bytes.byteLength) return 0;
  const buffer = await ctx.decodeAudioData(bytes);
  if (requestSerial !== voiceRequestSerial) return 0;

  stopVoicePlayback();
  applyVoiceOutputMask();
  const source = ctx.createBufferSource();
  const analyser = ctx.createAnalyser();
  const gain = ctx.createGain();
  analyser.fftSize = 512;
  analyser.smoothingTimeConstant = 0.58;
  gain.gain.value = 1.18;
  source.buffer = buffer;
  source.connect(analyser);
  analyser.connect(gain);
  gain.connect(VOICE.masterGain);
  VOICE.source = source;
  VOICE.analyser = analyser;
  VOICE.samples = new Uint8Array(analyser.fftSize);
  VOICE.duration = Number(buffer.duration) || 0;
  VOICE.playing = true;
  VOICE.lipSync = true;
  speakingUntil = performance.now() + VOICE.duration * 1000;
  source.onended = () => {
    if (VOICE.source !== source) return;
    VOICE.source = null;
    VOICE.analyser = null;
    VOICE.samples = null;
    VOICE.playing = false;
    VOICE.lipSync = true;
    VOICE.level = 0;
    VOICE.mouth = 0;
  };
  source.start();
  console.log('[pet] cloud voice playing ' + VOICE.duration.toFixed(2) + 's (masked=' + (!voiceEnabled) + ')');
  return VOICE.duration;
}

async function synthesizeAndPlayVoice(value, requestSerial) {
  if (
    !window.pet
    || typeof window.pet.synthesizeSpeech !== 'function'
  ) return 0;
  if (voiceStatus.available === false) {
    await restoreVoiceSettings();
    if (voiceStatus.available === false) return 0;
  }
  try {
    const payload = await window.pet.synthesizeSpeech({
      text: value,
      emotion: String((currentEmotionVisual && currentEmotionVisual.look) || ''),
    });
    return playVoicePayload(payload, requestSerial);
  } catch (e) {
    console.warn('[pet] cloud voice playback failed ' + ((e && e.message) || e));
    return 0;
  }
}

function tickVoiceAudio(dt) {
  let target = 0;
  if (VOICE.playing && VOICE.lipSync !== false && VOICE.analyser && VOICE.samples) {
    VOICE.analyser.getByteTimeDomainData(VOICE.samples);
    let energy = 0;
    for (let i = 0; i < VOICE.samples.length; i++) {
      const centered = (VOICE.samples[i] - 128) / 128;
      energy += centered * centered;
    }
    const rms = Math.sqrt(energy / Math.max(1, VOICE.samples.length));
    target = clamp((rms - 0.008) * 8.2, 0, 1);
  }
  const tau = target > VOICE.level ? 0.035 : 0.11;
  VOICE.level += (target - VOICE.level) * (1 - Math.exp(-dt / tau));
  VOICE.mouth = clamp(
    VOICE.level * 0.92 + Math.sin(performance.now() / 42) * 0.018,
    0,
    1
  );
}

function clearSpeechBubbleTimers(run) {
  if (!run) return;
  if (run.typeTimer) clearTimeout(run.typeTimer);
  if (run.closeTimer) clearTimeout(run.closeTimer);
  run.typeTimer = null;
  run.closeTimer = null;
}

function scheduleSpeechBubbleClose(run) {
  if (
    !run
    || speechBubbleRun !== run
    || !run.typingDone
    || run.voicePending
  ) return;
  if (run.closeTimer) clearTimeout(run.closeTimer);
  const voiceTail = run.voiceEndsAt > 0
    ? Math.max(0, run.voiceEndsAt - performance.now())
    : 0;
  run.closeTimer = setTimeout(() => {
    if (speechBubbleRun === run) hideSpeechBubble(run.token);
  }, voiceTail + SPEECH_BUBBLE_LINGER_MS);
}

function getSpeechBubbleSpeaker() {
  if (!speechBubbleEl) return null;
  let badge = speechBubbleEl.querySelector('.speech-bubble-speaker');
  if (!badge) {
    badge = document.createElement('div');
    badge.className = 'speech-bubble-speaker';
    speechBubbleEl.insertBefore(badge, speechBubbleEl.firstChild);
  }
  return badge;
}

function parseBubbleSpeakerAndText(rawValue, opts = {}) {
  let text = String(rawValue || '').trim();
  let speaker = String(opts.speaker || '').trim();
  let badge = String(opts.speakerBadge || '').trim();
  if (!badge) {
    const m = text.match(/^((?:🐱|😈)\s*哈基米[^：:]{0,10}|🐟\s*大肥鱼[^：:]{0,10}|(?:🎭|✨|📻)\s*神秘[^：:]{0,10})[：:]\s*([\s\S]+)$/);
    if (m) {
      badge = m[1].replace(/（御姐音）/g, '').trim();
      text = m[2].trim();
      if (!speaker) {
        if (/哈基米/.test(badge)) speaker = 'hakimi';
        else if (/神秘/.test(badge)) speaker = 'mystery';
        else speaker = 'fishpet';
      }
    }
  }
  return { speaker: speaker || 'fishpet', badge, text };
}

function getSpeechBubbleJarvisBtn() {
  if (!speechBubbleEl) return null;
  let btn = speechBubbleEl.querySelector('#speechBubbleJarvisBtn');
  if (btn && !btn.__jarvisBound) {
    btn.__jarvisBound = true;
    btn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      const url = 'http://192.168.1.11:18790/';
      if (window.pet && typeof window.pet.openPriceWatchUrl === 'function') {
        window.pet.openPriceWatchUrl(url).catch(() => {});
      } else {
        try { window.open(url, '_blank'); } catch {}
      }
    });
  }
  return btn;
}

function getSpeechBubbleBody() {
  if (!speechBubbleEl) return null;
  let body = speechBubbleEl.querySelector('.speech-bubble-body');
  if (!body) {
    body = document.createElement('div');
    body.className = 'speech-bubble-body';
    speechBubbleEl.textContent = '';
    speechBubbleEl.appendChild(body);
  }
  return body;
}

function hideSpeechBubble(token) {
  const run = speechBubbleRun;
  if (!run || (token != null && token !== run.token)) return;
  clearSpeechBubbleTimers(run);
  if (speechBubbleEl) {
    speechBubbleEl.classList.remove('on', 'typing', 'measuring');
    const body = getSpeechBubbleBody();
    if (body) body.textContent = '';
    speechBubbleEl.setAttribute('aria-hidden', 'true');
  }
  speechBubbleRun = null;
}

function typeNextSpeechBubbleChar(run) {
  if (!speechBubbleEl || speechBubbleRun !== run) return;
  run.index++;
  const body = getSpeechBubbleBody();
  if (body) {
    body.textContent = run.text.slice(0, run.index);
    if (body.scrollHeight > body.clientHeight + 2) {
      body.scrollTop = body.scrollHeight;
    }
  }
  if (run.index >= run.text.length) {
    run.typingDone = true;
    speechBubbleEl.classList.remove('typing');
    scheduleSpeechBubbleClose(run);
    return;
  }
  const current = run.text.charAt(run.index - 1);
  const delay = /[，。！？；：,.!?;:…～~]/.test(current) ? 108 : 42;
  run.typeTimer = setTimeout(() => typeNextSpeechBubbleChar(run), delay);
}

function speechBubbleAnchor() {
  const visible = hitMaskVisibleRect();
  const localHeadX = model && model.position
    ? Number(model.position.x)
    : modelRect.x + modelRect.width * 0.5;
  const localHeadTop = visible
    ? visible.top
    : modelRect.y + modelRect.height * 0.07;
  return {
    x: localHeadX,
    top: localHeadTop,
    halfWidth: visible
      ? Math.min(96, Math.max(46, visible.width * 0.24))
      : Math.min(96, Math.max(46, modelRect.width * 0.24)),
  };
}

function positionSpeechBubble(run = speechBubbleRun) {
  if (!speechBubbleEl || !run || speechBubbleRun !== run) return;
  const fallbackBounds = { x: 0, y: 0 };
  const fallbackArea = { x: 0, y: 0, width: window.innerWidth, height: window.innerHeight };
  const info = overlayDisplayInfo;
  const bounds = (info && info.bounds) || fallbackBounds;
  const workArea = (info && info.workArea) || fallbackArea;
  const margin = 12;
  const gap = 18;
  const leftLimit = Math.max(bounds.x, workArea.x) + margin;
  const rightLimit = Math.min(bounds.x + window.innerWidth, workArea.x + workArea.width) - margin;
  const topLimit = Math.max(bounds.y, workArea.y) + margin;
  const bottomLimit = Math.min(bounds.y + window.innerHeight, workArea.y + workArea.height) - margin;
  if (rightLimit - leftLimit < 80 || bottomLimit - topLimit < 38) return;

  const width = Math.min(run.width, rightLimit - leftLimit);
  const height = Math.min(run.height, bottomLimit - topLimit);
  const anchor = speechBubbleAnchor();
  const headX = bounds.x + anchor.x;
  const headTop = bounds.y + anchor.top;
  let screenLeft = headX - width * 0.5;
  let screenTop = headTop - height - gap;
  let tail = 'bottom';

  if (screenTop < topLimit) {
    const sideTop = Math.max(topLimit, Math.min(bottomLimit - height, headTop - height * 0.28));
    const rightRoom = headX + anchor.halfWidth + gap + width <= rightLimit;
    const leftRoom = headX - anchor.halfWidth - gap - width >= leftLimit;
    if (rightRoom) {
      tail = 'right';
      screenLeft = headX + anchor.halfWidth + gap;
      screenTop = sideTop;
    } else if (leftRoom) {
      tail = 'left';
      screenLeft = headX - anchor.halfWidth - gap - width;
      screenTop = sideTop;
    }
  }

  screenLeft = Math.max(leftLimit, Math.min(rightLimit - width, screenLeft));
  screenTop = Math.max(topLimit, Math.min(bottomLimit - height, screenTop));
  speechBubbleEl.style.left = Math.round(screenLeft - bounds.x) + 'px';
  speechBubbleEl.style.top = Math.round(screenTop - bounds.y) + 'px';
  speechBubbleEl.style.right = 'auto';
  speechBubbleEl.style.bottom = 'auto';
  speechBubbleEl.dataset.tail = tail;
  if (tail === 'bottom') {
    const tailX = Math.max(16, Math.min(width - 16, headX - screenLeft));
    speechBubbleEl.style.setProperty('--tail-x', Math.round(tailX) + 'px');
  } else {
    const tailY = Math.max(16, Math.min(height - 16, headTop - screenTop));
    speechBubbleEl.style.setProperty('--tail-y', Math.round(tailY) + 'px');
  }
}

function refreshSpeechBubblePlacement() {
  positionSpeechBubble();
  if (!window.pet || !window.pet.displayLayout || !speechBubbleRun) return;
  const token = ++speechBubblePlacementToken;
  window.pet.displayLayout().then((info) => {
    if (!info || token !== speechBubblePlacementToken || !speechBubbleRun) return;
    overlayDisplayInfo = info;
    positionSpeechBubble();
  }).catch(() => {});
}

function showSpeechBubble(text, opts = {}) {
  const rawCleaned = stripMarkdownForBubble(text);
  if (!speechBubbleEl || !rawCleaned.trim()) return 0;
  const parsed = parseBubbleSpeakerAndText(rawCleaned, opts);
  const value = parsed.text;
  if (!value) return 0;
  if (speechBubbleRun) clearSpeechBubbleTimers(speechBubbleRun);

  const instant = Boolean(opts && opts.instant);
  const run = {
    token: ++speechBubbleSerial,
    text: value,
    index: instant ? value.length : 0,
    typingDone: instant,
    voicePending: false,
    voiceEndsAt: 0,
    typeTimer: null,
    closeTimer: null,
    width: 0,
    height: 0,
  };
  speechBubbleRun = run;
  const body = getSpeechBubbleBody();
  const speakerEl = getSpeechBubbleSpeaker();
  getSpeechBubbleJarvisBtn();
  speechBubbleEl.dataset.speaker = parsed.speaker;
  if (speakerEl) {
    if (parsed.badge) {
      speakerEl.textContent = parsed.badge;
      speakerEl.classList.add('show');
    } else {
      speakerEl.textContent = '';
      speakerEl.classList.remove('show');
    }
  }

  speechBubbleEl.classList.remove('on', 'typing', 'measuring');
  // 测量前先重置位置到左上角，防止 left:50% 贴边把气泡挤成窄长条
  speechBubbleEl.style.left = '12px';
  speechBubbleEl.style.top = '12px';
  speechBubbleEl.style.right = 'auto';
  speechBubbleEl.style.bottom = 'auto';
  speechBubbleEl.style.width = 'max-content';
  speechBubbleEl.style.minHeight = '';
  speechBubbleEl.style.maxHeight = '';
  speechBubbleEl.style.overflow = 'visible';
  speechBubbleEl.style.overflowY = 'visible';
  if (body) {
    body.style.maxHeight = '';
    body.textContent = value;
  }
  speechBubbleEl.classList.add('measuring');
  speechBubbleEl.setAttribute('aria-hidden', 'false');

  const measured = speechBubbleEl.getBoundingClientRect();
  const maxWidth = Math.max(180, Math.min(336, window.innerWidth - 24));
  const minWidth = value.length >= 14 ? Math.min(248, maxWidth) : 92;
  const maxHeight = Math.max(120, Math.min(320, Math.round(window.innerHeight * 0.44)));
  run.width = Math.max(minWidth, Math.min(maxWidth, Math.ceil((measured && measured.width) || 260) + 4));
  speechBubbleEl.style.width = run.width + 'px';
  const measuredAfterWidth = speechBubbleEl.getBoundingClientRect();
  run.height = Math.max(44, Math.min(maxHeight, Math.ceil((measuredAfterWidth && measuredAfterWidth.height) || 52)));
  speechBubbleEl.style.minHeight = run.height + 'px';
  speechBubbleEl.style.maxHeight = maxHeight + 'px';
  speechBubbleEl.style.overflow = 'visible';
  speechBubbleEl.style.overflowY = 'visible';
  if (body) {
    body.style.maxHeight = Math.max(60, maxHeight - (parsed.badge ? 46 : 24)) + 'px';
    body.textContent = instant ? value : '';
    body.scrollTop = 0;
  }
  positionSpeechBubble(run);
  speechBubbleEl.classList.remove('measuring');
  speechBubbleEl.classList.add('on');
  if (!instant) speechBubbleEl.classList.add('typing');

  refreshSpeechBubblePlacement();
  if (!instant) {
    run.typeTimer = setTimeout(() => typeNextSpeechBubbleChar(run), 48);
  }
  return run.token;
}

function holdSpeechBubbleForVoice(token, voicePromise) {
  const run = speechBubbleRun;
  if (!run || run.token !== token || !voicePromise) return;
  run.voicePending = true;
  Promise.resolve(voicePromise).then((duration) => {
    const current = speechBubbleRun;
    if (!current || current.token !== token) return;
    current.voicePending = false;
    current.voiceEndsAt = performance.now() + Math.max(0, Number(duration) || 0) * 1000;
    scheduleSpeechBubbleClose(current);
  }).catch(() => {
    const current = speechBubbleRun;
    if (!current || current.token !== token) return;
    current.voicePending = false;
    current.voiceEndsAt = 0;
    scheduleSpeechBubbleClose(current);
  });
}

function speakChatReply(text) {
  const cleaned = String(text || '')
    .replace(/\[\[(?:CAL_(?:UPDATE|DELETE|CREATE)|ROUTE_PLAN|LEDGER_ADD|REMIND_ADD|MAIL_ARCHIVE_EXEC|RULE_ADD|RULE_DEL)\b[^\]]*\]\]/gi, '')
    .replace(/<[｜|\s]+DSML[｜|\s]+(?:function_)?calls\b[^>]*>[\s\S]*?<\/[｜|\s]+DSML[｜|\s]+(?:function_)?calls>/gi, '')
    .replace(/<[｜|\s]+DSML[｜|\s]+(?:function_)?calls\b[\s\S]*$/gi, '')
    .replace(/<[｜|\s]+DSML[｜|\s]+invoke\b[^>]*>[\s\S]*?<\/[｜|\s]+DSML[｜|\s]+invoke>/gi, '')
    .replace(/<[｜|\s]+DSML[｜|\s]+invoke\b[\s\S]*$/gi, '')
    .replace(/<\/?[｜|\s]+DSML[｜|\s]+[^>]*>/gi, '');
  const value = humanizeAssistantVoice(cleaned).trim();
  if (!value) return 0;
  const now = performance.now();
  if (value === lastChatSpeechText && now - lastChatSpeechAt < 5000) {
    return speechBubbleRun ? speechBubbleRun.token : 0;
  }
  lastChatSpeechText = value;
  lastChatSpeechAt = now;
  const speakingMs = Math.min(9000, Math.max(1400, 260 + value.length * 55));
  stopVoicePlayback();
  speakingUntil = Math.max(now + speakingMs, now);
  const token = showSpeechBubble(value);
  const requestSerial = ++voiceRequestSerial;
  if (
    token
    && window.pet
    && typeof window.pet.synthesizeSpeech === 'function'
  ) {
    const voicePromise = synthesizeAndPlayVoice(value, requestSerial);
    holdSpeechBubbleForVoice(token, voicePromise);
  }
  return token;
}
function setDragEnabled(enabled, persist = true) {
  dragEnabled = enabled !== false;
  if (stageEl) stageEl.style.cursor = dragEnabled ? 'grab' : 'pointer';
  if (persist && window.pet && typeof window.pet.setDragEnabled === 'function') {
    window.pet.setDragEnabled(dragEnabled);
  }
}
function stopAllMotions() {}
function normalizePhase(phase) { return phase; }
function footHitZone() { return null; }
function applyPointerInteraction(clientX, clientY) {
  // 鼠标落在模型 / dock / 面板上时取消穿透，让点击能进来；
  // 落在空白处则恢复穿透，且把 #stage 光标清回 default，彻底避免透明画布把 grab 抓手漏到底下窗口。
  const hit = interactiveAt(clientX, clientY);
  if (stageEl && !dragging) {
    stageEl.style.cursor = (hit === 'model' && dragEnabled) ? 'grab' : 'default';
  }
  setIgnore(hit === '');
}
function setIgnore(ignore) {
  // 切换窗口的鼠标穿透：false = 可以点，true = 穿透到桌面
  if (window.pet && typeof window.pet.setIgnore === 'function') {
    window.pet.setIgnore(Boolean(ignore));
  }
}
// 连接层：把主进程转发的事件帧接到新版聊天面板上。
// DSH 版必须在这里真实订阅；本地版没有桥，注册了也收不到帧，不影响。
let agentUnsubscribe = null;
function subscribeAgentEvents() {
  if (agentUnsubscribe) return;
  const onEvent = window.pet && typeof window.pet.onAgentEvent === 'function'
    ? window.pet.onAgentEvent
    : null;
  if (!onEvent) return;
  try {
    const off = onEvent((message) => {
      try {
        // work 通道的帧进看板，chat 通道的帧进聊天页；两条绑定互不串台。
        if (message && String(message.channel || '') === 'work') {
          handleWorkAgentEvent(message);
        } else {
          handleChatAgentEvent(message);
        }
      } catch (e) {
        // 单帧异常不影响后续帧
      }
    });
    if (typeof off === 'function') agentUnsubscribe = off;
    if (window.pet && typeof window.pet.agentSubscribe === 'function') {
      Promise.resolve(window.pet.agentSubscribe()).catch(() => {});
    }
  } catch (e) {}
}
function positionPhaseCapsule() {}
function hitMaskVisibleRect() {
  return hitMask && hitMask.visible ? hitMask.visible : null;
}
function hitMaskEdgesAtLocalY() { return null; }
function messageBodyNode(node) {
  if (!node || typeof node.querySelector !== 'function') return null;
  return node.querySelector('.message-body') || node.querySelector('.chat-entry-bubble') || node;
}
function stripMarkdownForBubble(text) {
  return String(text == null ? '' : text)
    .replace(/\[([^\]]+)\]\(\s*<?(https?:\/\/[^>\s)]+)>?\s*\)/gi, '$1')
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/\*\*\s*([^*\n]+?)\s*\*\*/g, '$1')
    .replace(/__\s*([^_\n]+?)\s*__/g, '$1')
    .replace(/(^|\s)\*([^*\n]+?)\*(?=\s|[，。！？、,.!?;；：:」』）】]|$)/g, '$1$2')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/(?:^|\s)\*\*(?=\s|$|[「『（(])/g, ' ')
    .replace(/(?:[」』）)]|\s)\*\*(?=\s|$|[，。！？、,.!?;；：:])/g, (m) => m.replace(/\*\*/g, ''))
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

function appendInlineMarkdown(parent, line) {
  const tokenRe = /\[([^\]]+)\]\(\s*<?(https?:\/\/[^>\s)]+)>?\s*\)|`([^`\n]+)`|\*\*\s*([^*\n]+?)\s*\*\*|__\s*([^_\n]+?)\s*__/g;
  let last = 0;
  let m;
  while ((m = tokenRe.exec(line)) !== null) {
    if (m.index > last) {
      parent.appendChild(document.createTextNode(line.slice(last, m.index)));
    }
    if (m[1] !== undefined && m[2] !== undefined) {
      const a = document.createElement('a');
      a.href = m[2];
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.textContent = m[1];
      a.style.color = '#4a6fe3';
      a.style.textDecoration = 'underline';
      a.style.wordBreak = 'break-all';
      parent.appendChild(a);
    } else if (m[3] !== undefined) {
      const code = document.createElement('code');
      code.textContent = m[3];
      code.style.fontFamily = 'Consolas, monospace';
      code.style.fontSize = '0.92em';
      code.style.padding = '0 4px';
      code.style.borderRadius = '4px';
      code.style.background = 'rgba(110, 125, 165, 0.12)';
      parent.appendChild(code);
    } else if (m[4] !== undefined || m[5] !== undefined) {
      const strong = document.createElement('strong');
      strong.textContent = (m[4] !== undefined ? m[4] : m[5]).trim();
      parent.appendChild(strong);
    }
    last = tokenRe.lastIndex;
  }
  if (last < line.length) {
    parent.appendChild(document.createTextNode(line.slice(last)));
  }
}

function renderMessageMarkdown(body, text) {
  const value = String(text == null ? '' : text);
  if (body && typeof body === 'object' && 'textContent' in body) {
    if (typeof document !== 'undefined' && typeof body.appendChild === 'function') {
      body.textContent = '';
      const lines = value.replace(/\r\n?/g, '\n').split('\n');
      const frag = document.createDocumentFragment();
      lines.forEach((rawLine, idx) => {
        if (idx > 0) frag.appendChild(document.createElement('br'));
        const heading = rawLine.match(/^\s{0,3}#{1,6}\s+(.+)$/);
        if (heading) {
          const strong = document.createElement('strong');
          appendInlineMarkdown(strong, heading[1]);
          frag.appendChild(strong);
        } else {
          appendInlineMarkdown(frag, rawLine);
        }
      });
      body.appendChild(frag);
    } else {
      body.textContent = value;
    }
  }
  return value;
}
function turnNumber(value) {
  if (value == null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : null;
}
function sessionLabel(session) {
  if (!session || typeof session !== 'object') return '';
  const rawTitle = String(session.shortLabel || session.title || '').trim();
  const base = rawTitle || (session.sessionId ? ('会话 ' + String(session.sessionId).slice(-6)) : '陪伴会话');
  const ts = Number(session.updatedAt || session.createdAt || 0);
  if (Number.isFinite(ts) && ts > 0) {
    const d = new Date(ts);
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    return hh + ':' + mm + ' · ' + base;
  }
  return base;
}

// PET_ALPHA_HIT：直接用 WebGL 读一个像素的 alpha，判断鼠标是否真的落在模型不透明部分
// （模型包围盒包含透明裙摆/尾巴，只用矩形判断会让透明区域也响应点击）
function isModelOpaqueAt(clientX, clientY) {
  try {
    const renderer = app && app.renderer;
    const gl = renderer && renderer.gl;
    if (!gl) return true;
    const res = renderer.resolution || 1;
    const px = Math.round(clientX * res);
    const py = Math.round((renderer.height - clientY * res));
    if (px < 0 || py < 0 || px >= gl.drawingBufferWidth || py >= gl.drawingBufferHeight) return false;
    const buf = new Uint8Array(4);
    gl.readPixels(px, py, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, buf);
    return buf[3] > 24;
  } catch {
    return true;
  }
}
function interactiveAt(clientX, clientY) {
  // 头顶气泡底部的「⚡ 进入 J.A.R.V.I.S.」按钮支持直接点击
  if (speechBubbleEl && speechBubbleEl.classList.contains('on')) {
    const jBtn = document.getElementById('speechBubbleJarvisBtn');
    if (jBtn) {
      const jr = jBtn.getBoundingClientRect();
      if (jr.width > 0 && jr.height > 0 &&
          clientX >= jr.left - 4 && clientX <= jr.right + 4 && clientY >= jr.top - 4 && clientY <= jr.bottom + 4) {
        return 'bubble_btn';
      }
    }
  }
  // dock 按钮优先：它在模型包围盒内部，若判成 'model' 会启动拖动并吞掉点击
  const dockNode = document.getElementById('dock');
  if (dockNode) {
    const dr = dockNode.getBoundingClientRect();
    if (dr.width > 0 && dr.height > 0 &&
        clientX >= dr.left && clientX <= dr.right && clientY >= dr.top && clientY <= dr.bottom) {
      return 'dock';
    }
  }
  // 面板区域
  if (panelEl && panelEl.classList.contains('on')) {
    const rect = panelEl.getBoundingClientRect();
    if (clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom) {
      return 'panel';
    }
  }
  // 模型：按当前体型的命中范围（实测可见 alpha 范围 + 约 20~40px 富裕值）。
  if (!model) return '';
  try {
    const b = model.getBounds();
    const r = currentHitForm();
    const left = b.x + b.width * r.left;
    const right = b.x + b.width * r.right;
    const top = b.y + b.height * r.top;
    const bottom = b.y + b.height * r.bottom;
    if (clientX >= left && clientX <= right && clientY >= top && clientY <= bottom) {
      return 'model';
    }
  } catch { /* 忽略 */ }
  return '';
}
function renderPhaseCapsule() {}
function toggleMessageDisclosure() {}
async function refreshAgentStatus() {
  if (!window.pet || typeof window.pet.agentStatus !== 'function') return;
  let status = null;
  try {
    status = await window.pet.agentStatus();
  } catch (e) {
    status = {
      ok: false,
      connected: false,
      dsh: false,
      error: (e && e.message) || String(e),
    };
  }
  try {
    applyChatStatus(status);
  } catch (e) {
    // 状态帧异常时保留上一次的界面
  }
  try {
    applyWorkStatus(status);
  } catch (e) {
    // 看板状态同上：异常不打断轮询
  }
}
// ---------- 看板：DSH 会话列表 ----------
let boardSessions = [];
let boardBinding = null;

function boardPickEl() { return document.getElementById('sessionPick'); }

function syncBoardSessionPick() {
  const pick = boardPickEl();
  if (!pick) return;
  const id = boardBinding && boardBinding.sessionId ? String(boardBinding.sessionId) : '';
  pick.textContent = '';
  const empty = document.createElement('option');
  empty.value = '';
  empty.textContent = '未选会话';
  pick.appendChild(empty);
  const seen = new Set();
  for (const session of boardSessions) {
    if (!session || !session.sessionId || seen.has(session.sessionId)) continue;
    seen.add(session.sessionId);
    const option = document.createElement('option');
    option.value = String(session.sessionId);
    option.textContent = session.title || sessionLabel(session) || String(session.sessionId).slice(0, 12);
    pick.appendChild(option);
  }
  if (id && !seen.has(id) && boardBinding && boardBinding.title) {
    const option = document.createElement('option');
    option.value = id;
    option.textContent = boardBinding.title;
    pick.appendChild(option);
  }
  pick.value = id;
}

function updateBoardEmptyState() {
  const title = document.getElementById('emptyTitle');
  const hint = document.getElementById('emptyHint');
  if (!title) return;
  if (boardBinding && boardBinding.sessionId) {
    title.textContent = boardBinding.running ? '正在处理' : 'DSH 在线';
    if (hint) hint.textContent = boardBinding.title || '已连接';
  } else {
    title.textContent = '本地待机';
    if (hint) hint.textContent = '所有桌面互动可用；DSH 是可选的。';
  }
}

async function loadSessions() {
  const pick = boardPickEl();
  if (!pick || !window.pet || typeof window.pet.agentSessions !== 'function') return;
  try {
    const result = await window.pet.agentSessions({ channel: 'work' });
    if (!result || result.ok === false) return;
    boardSessions = Array.isArray(result.sessions) ? result.sessions : [];
    boardBinding = result.bindings && result.bindings.work ? result.bindings.work : null;
    syncBoardSessionPick();
    updateBoardEmptyState();
  } catch { /* 忽略 */ }
}

async function commitBoardSessionPick() {
  const pick = boardPickEl();
  if (!pick || !window.pet) return;
  const sessionId = String(pick.value || '');
  try {
    if (!sessionId) {
      await window.pet.agentUnbind({ channel: 'work' });
      boardBinding = null;
    } else {
      const result = await window.pet.agentBind({ sessionId, channel: 'work' });
      if (result && result.ok !== false) boardBinding = result.binding || { sessionId };
    }
    syncBoardSessionPick();
    updateBoardEmptyState();
  } catch { /* 忽略 */ }
}
function scheduleAllMessageDisclosures() {}

// ---------- 看板：work 通道的收发 ----------
// 看板（#boardView）跟随的是 work 会话：这里补齐「发送 + 流式显示 + 相位」，
// 与聊天页的 chat 通道完全独立。
let workConnected = false;
let workPhase = 'offline';
let workTool = '';
let workSendPending = false;
let workTurnNode = null;
// 2026-12-06：严格「指令完成」才播报——用户发出指令、且真正空闲下来时播一次；成功播「工作完成了」，出错播「工作出错了」
let workInstructionPending = false;
let workCompleteTimer = null;

function workPresenceText() {
  if (!workConnected) return '本地待机';
  if (!boardBinding || !boardBinding.sessionId) return '未绑定';
  if (workPhase === 'thinking') return '正在想';
  if (workPhase === 'streaming') return '正在说';
  if (workPhase === 'tool') return workTool ? ('正在用 ' + workTool) : '正在用工具';
  if (workPhase === 'waiting_approval') return '等你处理审批';
  if (workPhase === 'error') return '上一轮出错';
  if (workPhase === 'completed') return '完成';
  return '待机';
}

function workPhaseBadgeText() {
  if (!workConnected) return '本地待机';
  if (!boardBinding || !boardBinding.sessionId) return '未绑定';
  return WORK_PHASE_LABEL[workPhase] || '待机';
}

function removeWorkEmpty() {
  const empty = document.getElementById('empty');
  if (empty) empty.remove();
}

function addWorkMsg(text, who) {
  if (!logEl) return null;
  removeWorkEmpty();
  const node = document.createElement('div');
  node.className = 'msg ' + (who || 'her');
  node.dataset.speaker = String(who || '');
  const body = document.createElement('div');
  body.className = 'message-body';
  body.textContent = String(text == null ? '' : text);
  node.appendChild(body);
  logEl.appendChild(node);
  logEl.scrollTop = logEl.scrollHeight;
  return node;
}

function workMessageBody(node) {
  if (!node) return null;
  return node.querySelector('.message-body') || node;
}

function appendWorkDelta(text) {
  const chunk = String(text || '');
  if (!chunk) return;
  if (!workTurnNode || !workTurnNode.isConnected) {
    workTurnNode = addWorkMsg('', 'her');
    if (workTurnNode) workTurnNode.dataset.streaming = 'text';
  }
  const body = workMessageBody(workTurnNode);
  if (!body) return;
  body.textContent = (body.textContent || '') + chunk;
  if (logEl) logEl.scrollTop = logEl.scrollHeight;
}

function settleWorkTurn(text) {
  const value = String(text == null ? '' : text);
  if (workTurnNode && workTurnNode.isConnected) {
    const body = workMessageBody(workTurnNode);
    if (body && value) body.textContent = value;
    delete workTurnNode.dataset.streaming;
  } else if (value) {
    workTurnNode = addWorkMsg(value, 'her');
    if (workTurnNode) delete workTurnNode.dataset.streaming;
  }
  workTurnNode = null;
}

function renderBoardState() {
  if (presenceTextEl) presenceTextEl.textContent = workPresenceText();
  if (presenceEl) {
    presenceEl.className = workConnected ? 'presence' : 'presence offline';
    presenceEl.title = workConnected ? 'DSH 已连接' : '桌面吉祥物模式';
  }
  if (phaseBadgeEl) phaseBadgeEl.textContent = workPhaseBadgeText();
  const bound = Boolean(boardBinding && boardBinding.sessionId);
  if (goEl) {
    goEl.disabled = !(workConnected && bound && !workSendPending);
    goEl.title = !workConnected
      ? 'DSH 未连接'
      : !bound
        ? '先在选择框里选一个会话'
        : workSendPending
          ? '正在发送…'
          : '发送任务';
  }
  if (sayEl) {
    sayEl.disabled = !workConnected;
    sayEl.placeholder = !workConnected
      ? 'DSH 未连接；现在她是桌面吉祥物'
      : !bound
        ? '先在选择框里选一个会话'
        : '告诉 DSH 下一步…';
  }
  const stop = document.getElementById('stopBtn');
  if (stop) {
    const canStop = Boolean(
      workConnected
      && bound
      && AGENT_ACTIVE_PHASES.has(workPhase)
      && window.pet
      && typeof window.pet.agentCancel === 'function'
    );
    stop.disabled = !canStop;
    stop.title = canStop ? '停止当前这一轮' : '当前没有进行中的回合';
  }
  updateBoardEmptyState();
}

function applyWorkStatus(status) {
  const ok = Boolean(
    status
    && status.ok !== false
    && status.connected
    && (status.dsh !== false || status.glm === true)
  );
  workConnected = ok;
  if (ok) {
    const workBinding = status.bindings && status.bindings.work
      ? status.bindings.work
      : null;
    if (workBinding && workBinding.sessionId
      && (!boardBinding || boardBinding.sessionId !== workBinding.sessionId)) {
      boardBinding = workBinding;
      syncBoardSessionPick();
    }
    const phase = String(status.phase || '');
    if (phase === 'offline' && boardBinding) workPhase = 'idle';
    else if (phase) workPhase = phase;
  } else {
    workPhase = 'offline';
    workTurnNode = null;
  }
  renderBoardState();
}

function handleWorkAgentEvent(message) {
  if (!message || typeof message !== 'object') return;
  const kind = String(message.kind || '');
  if (kind === 'connection') {
    workConnected = message.connected === true;
    if (!workConnected) workPhase = 'offline';
    renderBoardState();
    return;
  }
  if (kind === 'snapshot') {
    workConnected = true;
    if (message.binding && message.binding.sessionId) {
      boardBinding = message.binding;
      syncBoardSessionPick();
    }
    if (typeof message.phase === 'string') workPhase = message.phase;
    renderBoardState();
    return;
  }
  if (kind === 'state') {
    if (typeof message.phase === 'string') workPhase = message.phase;
    workTool = message.tool == null ? '' : String(message.tool);
    renderBoardState();
    return;
  }
  if (kind === 'delta') {
    if (String(message.stream || '') === 'reasoning') return;
    appendWorkDelta(message.text);
    return;
  }
  if (kind === 'notify') {
    if (message.notifyKind === 'error') {
      const detail = String(message.detail || '').trim();
      addWorkMsg(
        detail
          ? ('这一轮出错：' + detail)
          : '这一轮没有跑起来：DSH 直接拒绝了（会话可能已经结束或归档）。',
        'sys'
      );
      renderBoardState();
    }
    return;
  }
  if (kind !== 'event') return;
  const type = String(message.type || '');
  const data = message.data && typeof message.data === 'object' ? message.data : {};
  if (type === 'turn/start') {
    workTurnNode = null;
    workPhase = 'thinking';
    renderBoardState();
    return;
  }
  if (type === 'assistant/message') {
    const spoken = String(data.text || '');
    settleWorkTurn(spoken);
    workPhase = 'completed';
    // 2026-12-06：这里只刷新看板不播报，播报统一放在 turn/end，每轮只一次（且只对关联工作区）
    renderBoardState();
    return;
  }
  if (type === 'turn/end') {
    const reasonData = data.reason && typeof data.reason === 'object' ? data.reason : {};
    const reason = String(reasonData.kind || reasonData.status || reasonData.message || data.reason || '');
    // 只有 delta 帧、没有完整 assistant/message 时，才在这一刻把攒下的正文念出来。
    const streamedText = workTurnNode ? String((workMessageBody(workTurnNode) || {}).textContent || '') : '';
    if (workTurnNode) settleWorkTurn();
    // 2026-12-06：每轮结束只播报一句「工作完成了」，且只对当前关联工作区生效
    const evSessionId = String((message.binding && message.binding.sessionId) || '');
    const boundSessionId = String((boardBinding && boardBinding.sessionId) || '');
    const isBoundWorkspace = !evSessionId || !boundSessionId || evSessionId === boundSessionId;
    // 2026-12-06：严格「指令完成」才播报——用户发出指令、且真正空闲下来时播一次；成功播「工作完成了」，出错播「工作出错了」
    const failedTurn = /error|fail|abort|blocked/i.test(reason);
    if (workInstructionPending && isBoundWorkspace) {
      if (workCompleteTimer) clearTimeout(workCompleteTimer);
      workCompleteTimer = setTimeout(() => {
        workCompleteTimer = null;
        if (AGENT_ACTIVE_PHASES.has(workPhase)) return;
        speakChatReply(failedTurn ? '工作出错了' : '工作完成了');
        workInstructionPending = false;
      }, 1500);
    }
    if (reason === 'blocked') {
      // DSH 直接拒收：会话已结束/归档，或者被会话守卫挡住。
      // 这种情况不是「出错」，换一个会话就能继续。
      workPhase = 'idle';
      addWorkMsg('这个会话已经被 DSH 结束了（blocked），在上面换一个会话再发。', 'sys');
    } else if (/error|fail|abort/.test(reason)) {
      workPhase = 'error';
    } else if (!workPhase || workPhase === 'thinking' || workPhase === 'streaming') {
      workPhase = 'idle';
    }
    renderBoardState();
  }
}

async function send() {
  if (!sayEl) return;
  if (workSendPending) return;
  if (!workConnected) {
    addWorkMsg('DSH 没有连接，这条没有发出去。', 'sys');
    return;
  }
  if (!boardBinding || !boardBinding.sessionId) {
    addWorkMsg('先在上面选一个会话，再发送。', 'sys');
    return;
  }
  if (AGENT_ACTIVE_PHASES.has(workPhase)) {
    addWorkMsg('她还在处理上一轮，等这一轮结束后可以继续发。', 'sys');
    return;
  }
  const text = String(sayEl.value || '').trim();
  if (!text) return;
  sayEl.value = '';
  sayEl.style.height = '38px';
  addWorkMsg(text, 'me');
  workSendPending = true;
  renderBoardState();
  try {
    if (!window.pet || typeof window.pet.agentSend !== 'function') {
      throw new Error('本机 Agent 通道不可用');
    }
    const result = await window.pet.agentSend({ channel: 'work', text, mode: 'queue' });
    if (!result || result.ok === false || result.accepted === false) {
      throw new Error(
        (result && (result.error || result.message || result.code)) || '任务没有被接受'
      );
    }
    if (!AGENT_ACTIVE_PHASES.has(workPhase)) workPhase = 'thinking';
    workInstructionPending = true;
  } catch (error) {
    addWorkMsg('（发给 DSH 失败：' + ((error && error.message) || String(error)) + '）', 'sys');
  } finally {
    workSendPending = false;
    renderBoardState();
    try { sayEl.focus(); } catch (e) {}
  }
}

const workStopEl = document.getElementById('stopBtn');
if (workStopEl) {
  workStopEl.addEventListener('click', async () => {
    if (!workConnected || !boardBinding || !boardBinding.sessionId) return;
    try {
      await window.pet.agentCancel({ channel: 'work', sessionId: boardBinding.sessionId });
    } catch (e) {}
    renderBoardState();
  });
}
renderBoardState();

// ---------- 主板风扇调速 + 高温自动提速 + 硬件警报阈值（全三版通用） ----------
const fanControlBlockEl = el('fanControlBlock');
const fanSlidersWrapEl = el('fanSlidersWrap');
const fanSettingsHintEl = el('fanSettingsHint');
let detectedFanNames = [];
let fanBusy = false;

function ensureFanSliderRows(fans) {
  if (!fanSlidersWrapEl) return;
  const names = fans.map((f) => String(f && f.name || '').trim()).filter(Boolean).slice(0, 8);
  const sig = names.join('|');
  if (sig === detectedFanNames.join('|') && fanSlidersWrapEl.children.length === names.length) {
    return;
  }
  detectedFanNames = names;
  fanSlidersWrapEl.innerHTML = '';
  names.forEach((fanName, idx) => {
    const row = document.createElement('div');
    row.className = 'fan-row';
    const label = document.createElement('div');
    label.className = 'fan-label';
    const nameSpan = document.createElement('span');
    nameSpan.textContent = fanName;
    const valB = document.createElement('b');
    valB.dataset.fanMeta = fanName;
    valB.textContent = '--% · -- RPM';
    label.appendChild(nameSpan);
    label.appendChild(valB);

    const slider = document.createElement('input');
    slider.type = 'range';
    slider.className = 'fan-slider';
    slider.min = '0';
    slider.max = '100';
    slider.step = '1';
    slider.value = '50';
    slider.dataset.fanName = fanName;
    slider.id = 'fanSlider' + (idx + 1);

    slider.addEventListener('input', () => {
      const rpmPart = valB.dataset.lastRpm ? (' · ' + valB.dataset.lastRpm + ' RPM') : '';
      valB.textContent = slider.value + '%' + rpmPart;
    });
    slider.addEventListener('change', async () => {
      if (fanBusy) return;
      fanBusy = true;
      try { await setFanByName(fanName, Number(slider.value)); } finally { fanBusy = false; }
    });
    slider.addEventListener('wheel', (event) => {
      event.preventDefault();
      const step = event.deltaY < 0 ? 5 : -5;
      const cur = Number(slider.value) || 0;
      const next = Math.max(0, Math.min(100, cur + step));
      if (next === cur) return;
      slider.value = String(next);
      slider.dispatchEvent(new Event('input'));
      slider.dispatchEvent(new Event('change'));
    }, { passive: false });

    row.appendChild(label);
    row.appendChild(slider);
    fanSlidersWrapEl.appendChild(row);
  });
}

function updateFanRowDisplay(fanName, pctVal, rpmVal) {
  if (!fanSlidersWrapEl) return;
  const slider = fanSlidersWrapEl.querySelector('input[data-fan-name="' + CSS.escape(fanName) + '"]');
  const meta = fanSlidersWrapEl.querySelector('b[data-fan-meta="' + CSS.escape(fanName) + '"]');
  const pNum = Number(pctVal);
  const rNum = Number(rpmVal);
  if (slider && document.activeElement !== slider && Number.isFinite(pNum)) {
    slider.value = String(Math.max(0, Math.min(100, Math.round(pNum))));
  }
  if (meta) {
    const pText = Number.isFinite(pNum) ? (Math.round(pNum) + '%') : (slider ? slider.value + '%' : '--%');
    const rText = Number.isFinite(rNum) && rNum > 0 ? String(Math.round(rNum)) : '';
    if (rText) meta.dataset.lastRpm = rText;
    meta.textContent = pText + (rText ? (' · ' + rText + ' RPM') : '');
  }
}

async function loadFans() {
  if (!window.pet || typeof window.pet.fanList !== 'function') return;
  try {
    const result = await window.pet.fanList();
    const fans = result && result.ok && Array.isArray(result.fans) ? result.fans : [];
    if (!fans.length) {
      if (fanControlBlockEl) fanControlBlockEl.hidden = true;
      return;
    }
    if (fanControlBlockEl) fanControlBlockEl.hidden = false;
    ensureFanSliderRows(fans);
    for (const fan of fans) {
      if (!fan || !fan.name) continue;
      updateFanRowDisplay(fan.name, fan.value, fan.rpm);
    }
    if (fanSettingsHintEl) fanSettingsHintEl.textContent = '检测到 ' + fans.length + ' 路主板通道';
  } catch {
    if (fanControlBlockEl) fanControlBlockEl.hidden = true;
  }
}

async function setFanByName(fanName, value) {
  if (!window.pet || typeof window.pet.fanSet !== 'function') return null;
  const numeric = Math.max(0, Math.min(100, Math.round(Number(value) || 0)));
  try {
    const result = await window.pet.fanSet({ name: fanName, value: numeric });
    if (result && result.ok) {
      updateFanRowDisplay(fanName, result.value != null ? result.value : numeric, result.rpm);
    }
    return result;
  } catch {
    return null;
  }
}

document.querySelectorAll('#fanControlBlock .fan-preset').forEach((button) => {
  button.addEventListener('click', async () => {
    const value = Number(button.dataset.fanValue);
    if (!Number.isFinite(value) || fanBusy || !detectedFanNames.length) return;
    fanBusy = true;
    try {
      for (const fanName of detectedFanNames) {
        updateFanRowDisplay(fanName, value, null);
        await setFanByName(fanName, value);
      }
    } finally { fanBusy = false; }
  });
});

// ---------- 高温自动提速风扇 + 硬件警报阈值配置 ----------
function renderHwAlertConfig(cfg) {
  if (!cfg || typeof cfg !== 'object') return;
  const setVal = (id, v) => { const n = el(id); if (n && document.activeElement !== n) n.value = String(v); };
  const setChk = (id, v) => { const n = el(id); if (n) n.checked = Boolean(v); };
  const setTxt = (id, t) => { const n = el(id); if (n) n.textContent = t; };

  setChk('hwAutoFanToggle', cfg.autoFanBoostEnabled);
  setVal('hwAutoFanTarget', cfg.autoFanTargetPct);
  setTxt('hwAutoFanTargetVal', cfg.autoFanTargetPct + '%');
  setVal('hwAutoFanCpuTrig', cfg.autoFanCpuTriggerC);
  setTxt('hwAutoFanCpuTrigVal', cfg.autoFanCpuTriggerC + '°C');
  setVal('hwAutoFanCpuRest', cfg.autoFanCpuRestoreC);
  setTxt('hwAutoFanCpuRestVal', cfg.autoFanCpuRestoreC + '°C');
  setVal('hwAutoFanGpuTrig', cfg.autoFanGpuTriggerC);
  setTxt('hwAutoFanGpuTrigVal', cfg.autoFanGpuTriggerC + '°C');
  setVal('hwAutoFanGpuRest', cfg.autoFanGpuRestoreC);
  setTxt('hwAutoFanGpuRestVal', cfg.autoFanGpuRestoreC + '°C');
  setTxt('hwAutoFanBadge', cfg.autoFanBoostEnabled
    ? ('已开启 · CPU≥' + cfg.autoFanCpuTriggerC + '°C→' + cfg.autoFanTargetPct + '%')
    : '已关闭');

  setChk('hwAlertToggle', cfg.alertsEnabled);
  setVal('hwAlertCpuTemp', cfg.cpuTempAlertC);
  setTxt('hwAlertCpuTempVal', cfg.cpuTempAlertC + '°C');
  setVal('hwAlertGpuTemp', cfg.gpuTempAlertC);
  setTxt('hwAlertGpuTempVal', cfg.gpuTempAlertC + '°C');
  setVal('hwAlertCpuLoad', cfg.cpuLoadAlertPct);
  setTxt('hwAlertCpuLoadVal', cfg.cpuLoadAlertPct + '%');
  setVal('hwAlertMem', cfg.memAlertPct);
  setTxt('hwAlertMemVal', cfg.memAlertPct + '%');
  setTxt('hwAlertBadge', cfg.alertsEnabled
    ? ('已开启 · CPU≥' + cfg.cpuTempAlertC + '°C / 内存≥' + cfg.memAlertPct + '%')
    : '已关闭');
}

async function loadHwAlertConfig() {
  if (!window.pet || typeof window.pet.hwConfigGet !== 'function') return;
  try {
    const res = await window.pet.hwConfigGet();
    if (res && res.ok && res.config) renderHwAlertConfig(res.config);
  } catch {}
}

async function saveHwAlertPatch(patch) {
  if (!window.pet || typeof window.pet.hwConfigSet !== 'function') return;
  try {
    const res = await window.pet.hwConfigSet(patch);
    if (res && res.ok && res.config) renderHwAlertConfig(res.config);
  } catch {}
}

(function bindHwAlertControls() {
  const autoToggle = el('hwAutoFanToggle');
  if (autoToggle) autoToggle.addEventListener('change', () => saveHwAlertPatch({ autoFanBoostEnabled: autoToggle.checked }));
  const alertToggle = el('hwAlertToggle');
  if (alertToggle) alertToggle.addEventListener('change', () => saveHwAlertPatch({ alertsEnabled: alertToggle.checked }));

  const sliderMap = [
    ['hwAutoFanTarget', 'hwAutoFanTargetVal', 'autoFanTargetPct', '%'],
    ['hwAutoFanCpuTrig', 'hwAutoFanCpuTrigVal', 'autoFanCpuTriggerC', '°C'],
    ['hwAutoFanCpuRest', 'hwAutoFanCpuRestVal', 'autoFanCpuRestoreC', '°C'],
    ['hwAutoFanGpuTrig', 'hwAutoFanGpuTrigVal', 'autoFanGpuTriggerC', '°C'],
    ['hwAutoFanGpuRest', 'hwAutoFanGpuRestVal', 'autoFanGpuRestoreC', '°C'],
    ['hwAlertCpuTemp', 'hwAlertCpuTempVal', 'cpuTempAlertC', '°C'],
    ['hwAlertGpuTemp', 'hwAlertGpuTempVal', 'gpuTempAlertC', '°C'],
    ['hwAlertCpuLoad', 'hwAlertCpuLoadVal', 'cpuLoadAlertPct', '%'],
    ['hwAlertMem', 'hwAlertMemVal', 'memAlertPct', '%'],
  ];
  for (const [id, valId, key, unit] of sliderMap) {
    const input = el(id);
    if (!input) continue;
    input.addEventListener('input', () => {
      const lbl = el(valId);
      if (lbl) lbl.textContent = input.value + unit;
    });
    input.addEventListener('change', () => {
      saveHwAlertPatch({ [key]: Number(input.value) });
    });
  }

  const resetBtn = el('hwCfgResetBtn');
  if (resetBtn) {
    resetBtn.addEventListener('click', async () => {
      if (!window.pet || typeof window.pet.hwConfigReset !== 'function') return;
      const res = await window.pet.hwConfigReset();
      if (res && res.ok && res.config) renderHwAlertConfig(res.config);
    });
  }
})();

// ---------- 桌宠表现：帧率 / 渲染质量 / 鼠标跟随 ----------
const RENDER_QUALITY_LABELS = { low: '低', medium: '中', high: '高' };

function applyRenderFps(fps) {
  const target = [15, 24, 30, 60].includes(Number(fps)) ? Number(fps) : 24;
  if (app && app.ticker) {
    try { app.ticker.maxFPS = target; } catch (e) {}
  }
  const hint = el('renderFpsHint');
  if (hint) hint.textContent = target + ' fps';
  document.querySelectorAll('[data-render-fps]').forEach((btn) => {
    btn.classList.toggle('is-on', Number(btn.dataset.renderFps) === target);
  });
}

function applyRenderQuality(quality) {
  const value = ['low', 'medium', 'high'].includes(quality) ? quality : 'medium';
  const hint = el('renderQualityHint');
  if (hint) hint.textContent = RENDER_QUALITY_LABELS[value] || '中';
  document.querySelectorAll('[data-render-quality]').forEach((btn) => {
    btn.classList.toggle('is-on', btn.dataset.renderQuality === value);
  });
  try {
    if (app && app.renderer) {
      // 质量档位是「相对于屏幕像素密度的倍率」，不能直接和 DPR 取 min：
      // 1080p 的 DPR 就是 1，取 min 之后低/中/高三档会全部塌成 1，等于没调。
      const multiplier = value === 'low' ? 0.75 : value === 'high' ? 1.35 : 1;
      const dpr = window.devicePixelRatio || 1;
      const maxRes = value === 'high' ? 1.75 : 1.35;
      const res = Math.min(maxRes, Math.max(0.75, dpr * multiplier));
      if (app.renderer.resolution !== res) {
        app.renderer.resolution = res;
        // 必须用 Pixi 自己的逻辑尺寸重排缓冲。
        // 之前这里传的是 window.innerWidth/innerHeight：在带鱼屏（3440 宽）或
        // 窗口带内边距时，它和 app.screen 的逻辑尺寸对不上，canvas 的 CSS 尺寸
        // 会被 autoDensity 一起改掉，画面就按比例被拉长——用户看到的就是"面板无限拉伸"。
        const logicalW = (app.screen && app.screen.width) || window.innerWidth;
        const logicalH = (app.screen && app.screen.height) || window.innerHeight;
        app.renderer.resize(logicalW, logicalH);
      }
    }
  } catch (e) {}
}

function applyMouseFollow(enabled) {
  renderSettings.mouseFollow = enabled !== false;
  const hint = el('renderMouseFollowHint');
  if (hint) hint.textContent = renderSettings.mouseFollow ? '她的视线会跟着鼠标' : '不看鼠标了';
  const sw = el('renderMouseFollowSwitch');
  if (sw) sw.setAttribute('aria-checked', renderSettings.mouseFollow ? 'true' : 'false');
}

async function loadRenderSettings() {
  if (!window.pet || typeof window.pet.getRender !== 'function') return;
  try {
    const snapshot = await window.pet.getRender();
    if (!snapshot) return;
    renderSettings.fps = snapshot.fps;
    renderSettings.quality = snapshot.quality;
    applyRenderFps(snapshot.fps);
    applyRenderQuality(snapshot.quality);
    applyMouseFollow(snapshot.mouseFollow);
  } catch (e) {}
}

async function patchRender(patch) {
  if (!window.pet || typeof window.pet.setRender !== 'function') return;
  try {
    const snapshot = await window.pet.setRender(patch);
    if (!snapshot) return;
    if ('fps' in patch) applyRenderFps(snapshot.fps);
    if ('quality' in patch) applyRenderQuality(snapshot.quality);
    if ('mouseFollow' in patch) applyMouseFollow(snapshot.mouseFollow);
    renderSettings.fps = snapshot.fps;
    renderSettings.quality = snapshot.quality;
  } catch (e) {}
}

document.querySelectorAll('[data-render-fps]').forEach((btn) => {
  btn.addEventListener('click', () => patchRender({ fps: Number(btn.dataset.renderFps) }));
});
document.querySelectorAll('[data-render-quality]').forEach((btn) => {
  btn.addEventListener('click', () => patchRender({ quality: btn.dataset.renderQuality }));
});
const renderMouseFollowEl = el('renderMouseFollowSwitch');
if (renderMouseFollowEl) {
  renderMouseFollowEl.addEventListener('click', () => {
    patchRender({ mouseFollow: !renderSettings.mouseFollow });
  });
}
if (window.pet && typeof window.pet.onRenderChanged === 'function') {
  window.pet.onRenderChanged((snapshot) => {
    if (!snapshot) return;
    renderSettings.fps = snapshot.fps;
    renderSettings.quality = snapshot.quality;
    applyRenderFps(snapshot.fps);
    applyRenderQuality(snapshot.quality);
    applyMouseFollow(snapshot.mouseFollow);
  });
}
loadRenderSettings();

// 鼠标跟随：让她的视线跟着光标走
window.addEventListener('mousemove', (event) => {
  if (!renderSettings.mouseFollow || !model) return;
  try {
    if (typeof model.focus === 'function') model.focus(event.clientX, event.clientY);
  } catch (e) {}
});

// ---------- 日历订阅（ICS 多源） ----------
let calendarFeedState = [];

function renderCalendarFeedList() {
  const host = el('calendarFeedList');
  if (!host) return;
  host.innerHTML = '';
  if (calendarFeedState.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'proactive-footnote';
    empty.textContent = '还没有订阅源，点下面的「添加订阅源」。';
    host.appendChild(empty);
    return;
  }
  calendarFeedState.forEach((feed, index) => {
    const row = document.createElement('div');
    row.className = 'calendar-feed-row';

    const nameInput = document.createElement('input');
    nameInput.type = 'text';
    nameInput.className = 'calendar-feed-name';
    nameInput.placeholder = '名称（如：我的）';
    nameInput.value = feed.name || '';
    nameInput.addEventListener('change', () => {
      calendarFeedState[index].name = nameInput.value.trim() || '日历';
      saveCalendarConfig();
    });

    const urlInput = document.createElement('input');
    urlInput.type = 'text';
    urlInput.className = 'calendar-feed-url';
    urlInput.placeholder = 'https://…ics 或本地 .ics 路径';
    urlInput.value = feed.url || '';
    urlInput.addEventListener('change', () => {
      const nextUrl = urlInput.value.trim();
      if (nextUrl && !/^(https?|webcals?):\/\//i.test(nextUrl) && !/^[a-zA-Z]:[\\/]/.test(nextUrl) && !/\.ics(\?.*)?$/i.test(nextUrl)) {
        showPresetErrorModal('ERR_UNKNOWN', {
          service: '日历订阅源',
          title: '订阅链接格式不正确',
          message: '请输入以 https://、webcal:// 开头的日历订阅地址，或本地 .ics 文件路径。',
          detail: nextUrl,
        });
      }
      calendarFeedState[index].url = nextUrl;
      saveCalendarConfig();
    });

    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'calendar-feed-remove';
    remove.textContent = '×';
    remove.title = '删除这个订阅源';
    remove.addEventListener('click', () => {
      calendarFeedState.splice(index, 1);
      renderCalendarFeedList();
      saveCalendarConfig();
    });

    row.appendChild(nameInput);
    row.appendChild(urlInput);
    row.appendChild(remove);
    host.appendChild(row);
  });
}

async function loadCalendarConfig() {
  if (!window.pet || typeof window.pet.getCalendarConfig !== 'function') return;
  try {
    const config = await window.pet.getCalendarConfig();
    if (!config) return;
    calendarFeedState = Array.isArray(config.feeds) ? config.feeds.map((f) => ({ ...f })) : [];
    renderCalendarFeedList();
    const sw = el('calendarOutlookSwitch');
    if (sw) sw.setAttribute('aria-checked', config.outlookEnabled ? 'true' : 'false');
    const hint = el('calendarOutlookHint');
    if (hint) hint.textContent = config.outlookEnabled ? '会和订阅源合并显示' : '关闭时只用订阅源';
  } catch (e) {}
}

async function saveCalendarConfig() {
  if (!window.pet || typeof window.pet.setCalendarConfig !== 'function') return;
  try {
    const sw = el('calendarOutlookSwitch');
    const outlookEnabled = sw ? sw.getAttribute('aria-checked') === 'true' : false;
    const config = await window.pet.setCalendarConfig({
      feeds: calendarFeedState,
      outlookEnabled,
    });
    if (config && Array.isArray(config.feeds)) {
      calendarFeedState = config.feeds.map((f) => ({ ...f }));
    }
  } catch (e) {
    showPresetErrorModal(classifyClientErrorCode(e), {
      service: '日历订阅源',
      message: '保存日历订阅配置时发生异常，请重试。',
      detail: (e && e.message) ? String(e.message) : String(e || ''),
    });
  }
}

const calendarAddEl = el('calendarFeedAdd');
if (calendarAddEl) {
  calendarAddEl.addEventListener('click', () => {
    calendarFeedState.push({ name: '日历', url: '', enabled: true });
    renderCalendarFeedList();
  });
}
const calendarOutlookEl = el('calendarOutlookSwitch');
if (calendarOutlookEl) {
  calendarOutlookEl.addEventListener('click', () => {
    const next = calendarOutlookEl.getAttribute('aria-checked') !== 'true';
    calendarOutlookEl.setAttribute('aria-checked', next ? 'true' : 'false');
    const hint = el('calendarOutlookHint');
    if (hint) hint.textContent = next ? '会和订阅源合并显示' : '关闭时只用订阅源';
    saveCalendarConfig();
  });
}
loadCalendarConfig();

// 「今日」页的日历订阅入口：点一下直接打开设置并滚到订阅区
const calendarSetupCardEl = el('tdCalendarSetupCard');
if (calendarSetupCardEl) {
  calendarSetupCardEl.style.cursor = 'pointer';
  calendarSetupCardEl.addEventListener('click', () => {
    try {
      if (typeof setSettingsOpen === 'function') setSettingsOpen(true);
      const group = el('calendarSettingsGroup');
      if (group && typeof group.scrollIntoView === 'function') {
        setTimeout(() => group.scrollIntoView({ block: 'start', behavior: 'smooth' }), 60);
      }
    } catch (e) {}
  });
}

// ---------- 自用版专属：iOS 手机推送设置（Bark + Telegram Bot） ----------
let mobileNotifyState = null;

function renderMobileNotifyState(st) {
  if (!st || typeof st !== 'object') return;
  mobileNotifyState = st;
  const enabledSw = el('notifyEnabledSwitch');
  const awaySw = el('notifyAwaySwitch');
  const remAlwaysSw = el('notifyReminderAlwaysSwitch');
  const voiceSw = el('notifyVoiceSwitch');
  const summaryEl = el('mobileNotifySummary');
  const barkStateEl = el('notifyBarkState');
  const tgStateEl = el('notifyTgState');
  const barkInputEl = el('notifyBarkInput');
  const tgInputEl = el('notifyTgTokenInput');

  if (enabledSw) enabledSw.setAttribute('aria-checked', st.enabled ? 'true' : 'false');
  if (awaySw) awaySw.setAttribute('aria-checked', st.onlyWhenAway !== false ? 'true' : 'false');
  if (remAlwaysSw) remAlwaysSw.setAttribute('aria-checked', st.reminderAlwaysPush !== false ? 'true' : 'false');
  if (voiceSw) voiceSw.setAttribute('aria-checked', st.telegram && st.telegram.sendVoice !== false ? 'true' : 'false');

  const barkOk = Boolean(st.bark && st.bark.configured);
  const tgCfg = Boolean(st.telegram && st.telegram.configured);
  const tgBound = Boolean(st.telegram && st.telegram.bound);
  if (barkStateEl) {
    barkStateEl.textContent = barkOk ? ('已配置 ' + (st.bark.deviceKeyMasked || '')) : '未填';
  }
  if (tgStateEl) {
    if (tgBound) {
      tgStateEl.textContent = '已绑定' + (st.telegram.botUsername ? (' @' + st.telegram.botUsername) : '');
    } else if (tgCfg) {
      tgStateEl.textContent = '待绑定（请发 /start）';
    } else {
      tgStateEl.textContent = '未填';
    }
  }
  if (summaryEl) {
    if (!st.enabled) {
      summaryEl.textContent = (barkOk || tgCfg) ? '已暂停推送' : '尚未配置';
    } else {
      const ch = [];
      if (barkOk) ch.push('Bark');
      if (tgBound) ch.push('Telegram 已绑定');
      else if (tgCfg) ch.push('Telegram 待 /start');
      summaryEl.textContent = ch.length ? ('运行中 · ' + ch.join(' + ')) : '已开启，请填写 Key / Token';
    }
  }
  if (barkInputEl && !barkInputEl.value && barkOk && st.bark.deviceKeyMasked) {
    barkInputEl.placeholder = '已保存：' + st.bark.server + '/' + st.bark.deviceKeyMasked + '（留空保持不变）';
  }
  if (tgInputEl && !tgInputEl.value && tgCfg && st.telegram.botTokenMasked) {
    tgInputEl.placeholder = '已保存：' + st.telegram.botTokenMasked + '（留空保持不变）';
  }
}

async function loadMobileNotifySettings() {
  if (!window.pet || typeof window.pet.getMobileNotify !== 'function') return;
  try {
    const st = await window.pet.getMobileNotify();
    renderMobileNotifyState(st);
  } catch {}
}

async function saveMobileNotifyFromUi(extraPatch) {
  if (!window.pet || typeof window.pet.saveMobileNotify !== 'function') return null;
  const enabledSw = el('notifyEnabledSwitch');
  const awaySw = el('notifyAwaySwitch');
  const remAlwaysSw = el('notifyReminderAlwaysSwitch');
  const voiceSw = el('notifyVoiceSwitch');
  const barkInputEl = el('notifyBarkInput');
  const tgInputEl = el('notifyTgTokenInput');
  const fbEl = el('notifyFeedback');

  const barkVal = barkInputEl ? barkInputEl.value.trim() : '';
  const tgVal = tgInputEl ? tgInputEl.value.trim() : '';
  const patch = {
    enabled: enabledSw ? enabledSw.getAttribute('aria-checked') === 'true' : false,
    onlyWhenAway: awaySw ? awaySw.getAttribute('aria-checked') === 'true' : true,
    reminderAlwaysPush: remAlwaysSw ? remAlwaysSw.getAttribute('aria-checked') === 'true' : true,
    bark: barkVal ? { url: barkVal } : {},
    telegram: {
      sendVoice: voiceSw ? voiceSw.getAttribute('aria-checked') === 'true' : true,
      ...(tgVal ? { botToken: tgVal } : {}),
    },
    ...(extraPatch || {}),
  };
  // 如果用户新填了 Key/Token 且还没点总开关，保存时自动帮忙开启
  if ((barkVal || tgVal) && !patch.enabled && !(extraPatch && typeof extraPatch.enabled === 'boolean')) {
    patch.enabled = true;
  }
  try {
    const st = await window.pet.saveMobileNotify(patch);
    if (barkInputEl && barkVal) barkInputEl.value = '';
    if (tgInputEl && tgVal) tgInputEl.value = '';
    renderMobileNotifyState(st);
    if (fbEl) {
      if (st.telegram && st.telegram.configured && !st.telegram.bound) {
        fbEl.textContent = '配置已保存！请在 iPhone Telegram 里打开你的 Bot 发一句 /start 完成自动绑定。';
      } else {
        fbEl.textContent = '配置已保存到本机 pet-notify.json。';
      }
    }
    return st;
  } catch (e) {
    if (fbEl) fbEl.textContent = '保存失败：' + ((e && e.message) || e);
    return null;
  }
}

(function initMobileNotifyUi() {
  if (!el('mobileNotifyGroup')) return;
  for (const id of ['notifyEnabledSwitch', 'notifyAwaySwitch', 'notifyReminderAlwaysSwitch', 'notifyVoiceSwitch']) {
    const sw = el(id);
    if (!sw) continue;
    sw.addEventListener('click', () => {
      const next = sw.getAttribute('aria-checked') !== 'true';
      sw.setAttribute('aria-checked', next ? 'true' : 'false');
      saveMobileNotifyFromUi(id === 'notifyEnabledSwitch' ? { enabled: next } : undefined);
    });
  }
  const saveBtn = el('notifySaveBtn');
  if (saveBtn) {
    saveBtn.addEventListener('click', async () => {
      try {
        await saveMobileNotifyFromUi();
      } catch (e) {
        showPresetErrorModal(classifyClientErrorCode(e), {
          service: 'iOS 手机推送',
          message: '保存推送配置时发生异常，请稍后重试。',
          detail: (e && e.message) ? String(e.message) : String(e || ''),
        });
      }
    });
  }
  const testBtn = el('notifyTestBtn');
  if (testBtn) {
    testBtn.addEventListener('click', async () => {
      const fbEl = el('notifyFeedback');
      const barkInputEl = el('notifyBarkInput');
      const tgInputEl = el('notifyTgTokenInput');
      const hasBarkInput = Boolean(barkInputEl && barkInputEl.value.trim());
      const hasTgInput = Boolean(tgInputEl && tgInputEl.value.trim());
      const hasSavedBark = Boolean(mobileNotifyState && mobileNotifyState.bark && mobileNotifyState.bark.configured);
      const hasSavedTg = Boolean(mobileNotifyState && mobileNotifyState.telegram && mobileNotifyState.telegram.hasToken);
      if (!hasBarkInput && !hasTgInput && !hasSavedBark && !hasSavedTg) {
        const emptyMsg = '请先填写 Bark 推送地址或 Telegram Bot Token 中的至少一项，再发送测试通知。';
        if (fbEl) fbEl.textContent = '[E-1002] ' + emptyMsg;
        showPresetErrorModal('ERR_FIELD_EMPTY', { service: 'iOS 手机推送', message: emptyMsg });
        return;
      }
      testBtn.disabled = true;
      try {
        await saveMobileNotifyFromUi();
        if (fbEl) fbEl.textContent = '正在发送测试通知到 iPhone…';
        const res = await window.pet.testMobileNotify();
        if (res && res.state) renderMobileNotifyState(res.state);
        const parts = [];
        const failedDetails = [];
        let okCount = 0;
        if (res && res.results) {
          if (res.results.bark) {
            if (res.results.bark.ok) {
              okCount++;
              parts.push('Bark：已送达 ✅');
            } else {
              const bErr = String(res.results.bark.error || res.results.bark.skipped || '发送失败');
              parts.push('Bark：失败（' + bErr + '）');
              failedDetails.push('Bark: ' + bErr);
            }
          }
          if (res.results.telegram) {
            if (res.results.telegram.ok) {
              okCount++;
              parts.push('Telegram：已送达 ✅');
            } else {
              const tErr = String(res.results.telegram.error || res.results.telegram.skipped || '发送失败');
              parts.push('Telegram：' + tErr);
              failedDetails.push('Telegram: ' + tErr);
            }
          }
        }
        if (fbEl) {
          fbEl.textContent = parts.length ? parts.join(' ｜ ') : '请先填写 Bark 地址或 Telegram Bot Token 再测试。';
        }
        if (!parts.length) {
          showPresetErrorModal('ERR_FIELD_EMPTY', {
            service: 'iOS 手机推送',
            message: '请先填写 Bark 地址或 Telegram Bot Token 再测试。',
          });
        } else if (failedDetails.length > 0) {
          const joined = failedDetails.join(' ; ');
          const code = /401|403|unauthorized|invalid|token|key|not found/i.test(joined)
            ? 'ERR_AUTH_MISMATCH'
            : classifyClientErrorCode(joined);
          showPresetErrorModal(code, {
            service: okCount > 0 ? 'iOS 手机推送（部分通道异常）' : 'iOS 手机推送',
            message: parts.join(' ｜ '),
            detail: joined,
          });
        }
      } catch (e) {
        const raw = (e && e.message) ? String(e.message) : String(e || '');
        if (fbEl) fbEl.textContent = '测试失败：' + raw;
        showPresetErrorModal(classifyClientErrorCode(raw), { service: 'iOS 手机推送', detail: raw });
      } finally {
        testBtn.disabled = false;
      }
    });
  }
  loadMobileNotifySettings();
})();


// ---------- Apple iCloud CalDAV 双向日历配置（独立加密隔离区） ----------
let appleCaldavHasSavedPassword = false;
let appleCaldavLatestState = null;
function renderAppleCaldavState(st) {
  if (!st || typeof st !== 'object') return;
  appleCaldavLatestState = st;
  appleCaldavHasSavedPassword = Boolean(st.hasPassword);
  const sw = el('appleCaldavSwitch');
  const sumEl = el('appleCaldavSummary');
  const emailEl = el('appleCaldavEmail');
  const passEl = el('appleCaldavPass');
  const passHintEl = el('appleCaldavPassHint');
  const selEl = el('appleCaldavSelect');
  if (sw) sw.setAttribute('aria-checked', st.enabled ? 'true' : 'false');
  if (emailEl && st.appleId && !emailEl.value) emailEl.value = st.appleId;
  if (passHintEl) passHintEl.textContent = st.hasPassword ? (st.encrypted ? '已加密保存' : '已保存') : '未填写';
  if (passEl && !passEl.value && st.hasPassword) passEl.placeholder = '已本机加密保存（留空保持不变）';
  if (selEl) {
    selEl.textContent = '';
    const list = Array.isArray(st.calendars) ? st.calendars : [];
    if (!list.length) {
      const opt = document.createElement('option');
      opt.value = '';
      opt.textContent = '连接后自动列出你的 iCloud 日历';
      selEl.appendChild(opt);
    } else {
      for (const c of list) {
        const opt = document.createElement('option');
        opt.value = c.url;
        opt.textContent = c.name;
        if (c.url === st.writeCalendarUrl) opt.selected = true;
        selEl.appendChild(opt);
      }
    }
  }
  if (sumEl) {
    if (st.canWrite) {
      sumEl.textContent = '双向已连通 · 写入：' + (st.writeCalendarName || '默认日历');
    } else if (st.enabled && st.appleId && st.hasPassword) {
      sumEl.textContent = '已保存，请点「连接并拉取日历」';
    } else if (st.appleId) {
      sumEl.textContent = '已暂停同步';
    } else {
      sumEl.textContent = '未连接（独立加密隔离区）';
    }
  }
}

async function loadAppleCaldavSettings() {
  if (!window.pet || typeof window.pet.getAppleCaldav !== 'function') return;
  try {
    const st = await window.pet.getAppleCaldav();
    renderAppleCaldavState(st);
  } catch {}
}

(function initAppleCaldavUi() {
  if (!el('appleCaldavBlock')) return;
  const sw = el('appleCaldavSwitch');
  const emailEl = el('appleCaldavEmail');
  const passEl = el('appleCaldavPass');
  const selEl = el('appleCaldavSelect');
  const connectBtn = el('appleCaldavConnect');
  const clearBtn = el('appleCaldavClear');
  const fbEl = el('appleCaldavFeedback');

  if (sw) {
    sw.addEventListener('click', async () => {
      const next = sw.getAttribute('aria-checked') !== 'true';
      sw.setAttribute('aria-checked', next ? 'true' : 'false');
      try {
        const st = await window.pet.saveAppleCaldav({
          enabled: next,
          appleId: emailEl ? emailEl.value.trim() : undefined,
          appPassword: passEl && passEl.value.trim() ? passEl.value.trim() : undefined,
        });
        if (passEl && passEl.value.trim()) passEl.value = '';
        renderAppleCaldavState(st);
        if (typeof refreshTodayPanel === 'function') refreshTodayPanel(true).catch(() => {});
      } catch {}
    });
  }
  if (selEl) {
    selEl.addEventListener('change', async () => {
      if (!selEl.value) return;
      try {
        const st = await window.pet.saveAppleCaldav({ writeCalendarUrl: selEl.value });
        renderAppleCaldavState(st);
        if (fbEl) fbEl.textContent = '已切换写入目标日历为：' + (st.writeCalendarName || '选定日历');
      } catch {}
    });
  }
  if (connectBtn) {
    connectBtn.addEventListener('click', async () => {
      const appleIdVal = emailEl ? emailEl.value.trim() : '';
      const passVal = passEl ? passEl.value.trim() : '';
      if (!appleIdVal || (!passVal && !appleCaldavHasSavedPassword)) {
        const emptyMsg = !appleIdVal && !passVal
          ? 'Apple ID 邮箱与 16 位 App 专用密码均不能为空，请填写后再连接。'
          : (!appleIdVal ? 'Apple ID 邮箱不能为空，请填写后再连接。' : '16 位 App 专用密码不能为空，请填写后再连接。');
        if (fbEl) fbEl.textContent = '[E-1002] ' + emptyMsg;
        showPresetErrorModal('ERR_FIELD_EMPTY', { service: 'Apple iCloud 日历', message: emptyMsg });
        return;
      }
      connectBtn.disabled = true;
      if (fbEl) fbEl.textContent = '正在连接 iCloud CalDAV 并拉取日历列表…';
      try {
        const res = await window.pet.discoverAppleCaldav({
          appleId: appleIdVal,
          appPassword: passVal,
        });
        if (res && res.state) renderAppleCaldavState(res.state);
        if (res && res.ok) {
          if (passEl) passEl.value = '';
          if (fbEl) fbEl.textContent = '连接成功！已发现 ' + (res.calendars ? res.calendars.length : 0) + ' 本 iCloud 日历，后续提醒将自动无感同步到 iPhone 原生日历。';
          if (typeof refreshTodayPanel === 'function') refreshTodayPanel(true).catch(() => {});
        } else {
          const code = (res && res.errorCode) || classifyClientErrorCode(res && res.error);
          const preset = PRESET_ERROR_EVENTS[code] || PRESET_ERROR_EVENTS.ERR_UNKNOWN;
          const errMsg = (res && res.error) || preset.message;
          if (fbEl) fbEl.textContent = '[' + preset.numCode + '] ' + errMsg;
          showPresetErrorModal(code, {
            service: 'Apple iCloud 日历',
            message: errMsg,
            detail: (res && res.detail) || '',
          });
        }
      } catch (e) {
        const code = classifyClientErrorCode(e);
        const preset = PRESET_ERROR_EVENTS[code] || PRESET_ERROR_EVENTS.ERR_UNKNOWN;
        const raw = (e && e.message) ? String(e.message) : String(e || '');
        if (fbEl) fbEl.textContent = '[' + preset.numCode + '] ' + preset.title + (raw ? ('：' + raw) : '');
        showPresetErrorModal(code, { service: 'Apple iCloud 日历', detail: raw });
      } finally {
        connectBtn.disabled = false;
      }
    });
  }
  if (clearBtn) {
    clearBtn.addEventListener('click', async () => {
      try {
        const st = await window.pet.saveAppleCaldav({ enabled: false, appleId: '', appPassword: '__CLEAR__', writeCalendarUrl: '', writeCalendarName: '' });
        if (emailEl) emailEl.value = '';
        if (passEl) { passEl.value = ''; passEl.placeholder = '在 account.apple.com 生成的 16 位专用密码'; }
        renderAppleCaldavState(st);
        if (fbEl) fbEl.textContent = '已清除本机保存的 Apple iCloud 账号与加密密码。';
        if (typeof refreshTodayPanel === 'function') refreshTodayPanel(true).catch(() => {});
      } catch {}
    });
  }
  loadAppleCaldavSettings();
})();


// ---------- 自用版专属：MEGA 云端双重备份配置 ----------
let megaHasSavedPassword = false;
function renderMegaBackupState(st) {
  if (!st || typeof st !== 'object') return;
  megaHasSavedPassword = Boolean(st.hasPassword);
  const sw = el('megaBackupSwitch');
  const sumEl = el('megaBackupSummary');
  const emailEl = el('megaEmailInput');
  const passEl = el('megaPassInput');
  const passHintEl = el('megaPassHint');
  if (sw) sw.setAttribute('aria-checked', st.enabled ? 'true' : 'false');
  if (emailEl && st.email && !emailEl.value) emailEl.value = st.email;
  if (passHintEl) passHintEl.textContent = st.hasPassword ? (st.encrypted ? '已加密保存' : '已保存') : '未填写';
  if (passEl && !passEl.value && st.hasPassword) passEl.placeholder = '已本机加密保存（留空保持不变）';
  if (sumEl) {
    if (st.configured) {
      sumEl.textContent = '双重备份已开启' + (st.lastQuota ? (' · ' + st.lastQuota) : (' · /' + (st.remoteRoot || 'FishPet-Vault')));
    } else if (st.email) {
      sumEl.textContent = '已暂停云端双写（本地：' + (st.localRoot || 'F:\\DSH\\FishPet-Vault') + '）';
    } else {
      sumEl.textContent = '未连接（本地：' + (st.localRoot || 'F:\\DSH\\FishPet-Vault') + '）';
    }
  }
}

async function loadMegaBackupSettings() {
  if (!window.pet || typeof window.pet.getMegaBackup !== 'function') return;
  try {
    const st = await window.pet.getMegaBackup();
    renderMegaBackupState(st);
  } catch {}
}

(function initMegaBackupUi() {
  if (!el('megaBackupBlock')) return;
  const sw = el('megaBackupSwitch');
  const emailEl = el('megaEmailInput');
  const passEl = el('megaPassInput');
  const testBtn = el('megaTestBtn');
  const clearBtn = el('megaClearBtn');
  const fbEl = el('megaFeedback');

  if (sw) {
    sw.addEventListener('click', async () => {
      const next = sw.getAttribute('aria-checked') !== 'true';
      sw.setAttribute('aria-checked', next ? 'true' : 'false');
      try {
        const st = await window.pet.saveMegaBackup({
          enabled: next,
          email: emailEl ? emailEl.value.trim() : undefined,
          password: passEl && passEl.value.trim() ? passEl.value.trim() : undefined,
        });
        if (passEl && passEl.value.trim()) passEl.value = '';
        renderMegaBackupState(st);
      } catch {}
    });
  }
  if (testBtn) {
    testBtn.addEventListener('click', async () => {
      const emailVal = emailEl ? emailEl.value.trim() : '';
      const passVal = passEl ? passEl.value.trim() : '';
      if (!emailVal || (!passVal && !megaHasSavedPassword)) {
        const emptyMsg = !emailVal && !passVal
          ? 'MEGA 邮箱和密码均不能为空，请完整填写后再点击测试连接。'
          : (!emailVal ? 'MEGA 登录邮箱不能为空，请填写后再点击测试连接。' : 'MEGA 登录密码不能为空，请填写后再点击测试连接。');
        if (fbEl) fbEl.textContent = '[E-1002] ' + emptyMsg;
        showPresetErrorModal('ERR_FIELD_EMPTY', { service: 'MEGA 云盘双重备份', message: emptyMsg });
        return;
      }
      testBtn.disabled = true;
      if (fbEl) fbEl.textContent = '正在端到端登录 MEGA 并检查 /FishPet-Vault 目录…';
      try {
        const res = await window.pet.testMegaBackup({
          email: emailVal,
          password: passVal,
        });
        if (res && res.state) renderMegaBackupState(res.state);
        if (res && res.ok) {
          if (passEl) passEl.value = '';
          if (fbEl) fbEl.textContent = 'MEGA 连接成功！' + (res.quota ? (res.quota + '，') : '') + '云端目录 ' + (res.remoteRoot || '/FishPet-Vault') + ' 已就绪，以后发备份会自动双写。';
        } else {
          const code = (res && res.errorCode) || classifyClientErrorCode(res && res.error);
          const preset = PRESET_ERROR_EVENTS[code] || PRESET_ERROR_EVENTS.ERR_UNKNOWN;
          const errMsg = (res && res.error) || preset.message;
          if (fbEl) fbEl.textContent = '[' + preset.numCode + '] ' + errMsg;
          showPresetErrorModal(code, {
            service: 'MEGA 云盘双重备份',
            message: errMsg,
            detail: (res && res.detail) || '',
          });
        }
      } catch (e) {
        const code = classifyClientErrorCode(e);
        const preset = PRESET_ERROR_EVENTS[code] || PRESET_ERROR_EVENTS.ERR_UNKNOWN;
        const raw = (e && e.message) ? String(e.message) : String(e || '');
        if (fbEl) fbEl.textContent = '[' + preset.numCode + '] ' + preset.title + (raw ? ('：' + raw) : '');
        showPresetErrorModal(code, { service: 'MEGA 云盘双重备份', detail: raw });
      } finally {
        testBtn.disabled = false;
      }
    });
  }
  if (clearBtn) {
    clearBtn.addEventListener('click', async () => {
      try {
        const st = await window.pet.saveMegaBackup({ enabled: false, email: '', password: '__CLEAR__' });
        if (emailEl) emailEl.value = '';
        if (passEl) { passEl.value = ''; passEl.placeholder = '输入 MEGA 登录密码（本机加密存储）'; }
        renderMegaBackupState(st);
        if (fbEl) fbEl.textContent = '已清除本机保存的 MEGA 账号与加密密码。';
      } catch {}
    });
  }
  loadMegaBackupSettings();
})();


/* ── 通用预设事件错误弹窗接口 (window.PetErrorModal) ── */
const PRESET_ERROR_EVENTS = {
  ERR_AUTH_MISMATCH: {
    numCode: 'E-1001',
    code: 'ERR_AUTH_MISMATCH',
    tone: 'auth',
    icon: '🔒',
    title: '用户名与密码不匹配',
    message: '请核对输入的账号、密码或访问密钥是否正确，确认无误后再试。',
  },
  ERR_FIELD_EMPTY: {
    numCode: 'E-1002',
    code: 'ERR_FIELD_EMPTY',
    tone: 'empty',
    icon: '✎',
    title: '用户名或密码为空',
    message: '账号（邮箱）和密码均不能为空，请补全缺失项后再点击连接测试。',
  },
  ERR_NETWORK: {
    numCode: 'E-1003',
    code: 'ERR_NETWORK',
    tone: 'network',
    icon: '📡',
    title: '网络连接异常',
    message: '无法连接到目标服务器或请求超时，请检查当前网络、代理/VPN 设置，稍后再试。',
  },
  ERR_UNKNOWN: {
    numCode: 'E-1099',
    code: 'ERR_UNKNOWN',
    tone: 'unknown',
    icon: '⚠',
    title: '未知错误（其他）',
    message: '连接过程中遇到未预期的异常，请查看下方详情或桌宠日志进行排查。',
  },
};

function classifyClientErrorCode(err) {
  const msg = String((err && err.message) || err || '');
  if (/超时|timeout|ETIMEDOUT|ENOTFOUND|ECONN|EAI_AGAIN|fetch failed|network|socket|TLS|CERT|EHOSTUNREACH|AbortError/i.test(msg)) {
    return 'ERR_NETWORK';
  }
  if (/401|403|ENOENT|EACCESS|wrong|invalid|EMFAO|2FA|two-factor|auth|不匹配|密码错误/i.test(msg)) {
    return 'ERR_AUTH_MISMATCH';
  }
  return 'ERR_UNKNOWN';
}

let petAlertModalReady = false;
let petAlertOnClose = null;
function hidePresetErrorModal() {
  const modal = document.getElementById('petAlertModal');
  if (!modal) return;
  modal.classList.remove('open');
  modal.setAttribute('aria-hidden', 'true');
  const cb = petAlertOnClose;
  petAlertOnClose = null;
  if (typeof cb === 'function') {
    try { cb(); } catch {}
  }
}

function initPresetErrorModal() {
  if (petAlertModalReady) return;
  const modal = document.getElementById('petAlertModal');
  if (!modal) return;
  petAlertModalReady = true;
  const okBtn = document.getElementById('petAlertOk');
  const closeBtn = document.getElementById('petAlertClose');
  if (okBtn) okBtn.addEventListener('click', hidePresetErrorModal);
  if (closeBtn) closeBtn.addEventListener('click', hidePresetErrorModal);
  modal.addEventListener('click', (ev) => {
    if (ev.target === modal) hidePresetErrorModal();
  });
  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape' && modal.classList.contains('open')) hidePresetErrorModal();
  });
}

function showPresetErrorModal(errorCode, opts = {}) {
  initPresetErrorModal();
  const modal = document.getElementById('petAlertModal');
  const card = document.getElementById('petAlertCard');
  if (!modal || !card) return;
  const key = PRESET_ERROR_EVENTS[errorCode] ? errorCode : 'ERR_UNKNOWN';
  const preset = PRESET_ERROR_EVENTS[key];
  card.setAttribute('data-tone', preset.tone);
  const iconEl = document.getElementById('petAlertIcon');
  const codeEl = document.getElementById('petAlertCode');
  const svcEl = document.getElementById('petAlertService');
  const titleEl = document.getElementById('petAlertTitle');
  const msgEl = document.getElementById('petAlertMsg');
  const detailEl = document.getElementById('petAlertDetail');
  if (iconEl) iconEl.textContent = preset.icon;
  if (codeEl) codeEl.textContent = preset.numCode + ' · ' + preset.code;
  if (svcEl) svcEl.textContent = (opts && opts.service) ? String(opts.service) : '连接检查';
  if (titleEl) titleEl.textContent = (opts && opts.title) ? String(opts.title) : preset.title;
  if (msgEl) msgEl.textContent = (opts && opts.message) ? String(opts.message) : preset.message;
  const rawDetail = opts && opts.detail ? String(opts.detail).trim() : '';
  if (detailEl) {
    if (rawDetail && rawDetail !== (msgEl ? msgEl.textContent : '')) {
      detailEl.textContent = rawDetail;
      detailEl.hidden = false;
    } else {
      detailEl.textContent = '';
      detailEl.hidden = true;
    }
  }
  modal.classList.add('open');
  modal.setAttribute('aria-hidden', 'false');
  const okBtn = document.getElementById('petAlertOk');
  if (okBtn) {
    okBtn.textContent = (opts && opts.okText) ? String(opts.okText) : '我知道了';
    try { okBtn.focus(); } catch {}
  }
  petAlertOnClose = (opts && typeof opts.onClose === 'function') ? opts.onClose : null;
}

const PetErrorModal = {
  CODES: Object.freeze({
    AUTH_MISMATCH: 'ERR_AUTH_MISMATCH',
    FIELD_EMPTY: 'ERR_FIELD_EMPTY',
    NETWORK: 'ERR_NETWORK',
    UNKNOWN: 'ERR_UNKNOWN',
  }),
  presets: PRESET_ERROR_EVENTS,
  show: showPresetErrorModal,
  hide: hidePresetErrorModal,
  classify: classifyClientErrorCode,
  register(code, preset) {
    if (!code || !preset || typeof preset !== 'object') return false;
    PRESET_ERROR_EVENTS[String(code)] = {
      numCode: String(preset.numCode || 'E-1099'),
      code: String(code),
      tone: String(preset.tone || 'unknown'),
      icon: String(preset.icon || '⚠'),
      title: String(preset.title || '操作异常'),
      message: String(preset.message || ''),
    };
    return true;
  },
};
window.PetErrorModal = PetErrorModal;
window.showPresetErrorModal = showPresetErrorModal;


// ---------- 自用版专属：全球指数/股票行情卡片与设置面板 ----------
let marketWatchSnap = null;

function renderTodayMarketCard(snap) {
  if (!snap || typeof snap !== 'object') return;
  marketWatchSnap = snap;
  const card = el('tdMarketCard');
  const host = el('tdMarketList');
  if (!card || !host) return;
  const cfg = snap.config || {};
  card.setAttribute('data-mkt-scheme', cfg.colorScheme === 'intl' ? 'intl' : 'cn-jp');
  const items = Array.isArray(snap.items) ? snap.items.filter((i) => i.enabled !== false) : [];
  host.textContent = '';
  if (!cfg.enabled) {
    const em = document.createElement('em');
    em.style.cssText = 'font-size:11px;color:#64748b';
    em.textContent = '行情监控已暂停（点右上角「设置」可开启）';
    host.appendChild(em);
    return;
  }
  if (!items.length) {
    const em = document.createElement('em');
    em.style.cssText = 'font-size:11px;color:#64748b';
    em.textContent = '尚未添加标的，点右上角「设置」添加指数或股票。';
    host.appendChild(em);
    return;
  }
  for (const item of items) {
    const row = document.createElement('div');
    row.className = 'mkt-row';

    const left = document.createElement('div');
    left.className = 'mkt-left';
    const nameEl = document.createElement('div');
    nameEl.className = 'mkt-name';
    nameEl.textContent = item.name || item.symbol;
    const subEl = document.createElement('div');
    subEl.className = 'mkt-sub';
    const phaseTxt = item.marketPhaseLabel || (item.isTrading ? '盘中' : '休市');
    const nextTxt = (!item.isTrading && item.nextEventText) ? (' · ' + item.nextEventText) : '';
    subEl.textContent = item.symbol + ' · ' + (item.ok ? (phaseTxt + nextTxt) : ('等待拉取 · ' + phaseTxt)) + (item.mutedToday ? ' · 今日静音' : '');
    if (item.trendTag) {
      const chip = document.createElement('span');
      chip.className = 'mkt-trend-chip';
      chip.textContent = item.trendTag;
      subEl.appendChild(chip);
    }
    left.appendChild(nameEl);
    left.appendChild(subEl);

    const right = document.createElement('div');
    right.className = 'mkt-right';
    const priceEl = document.createElement('div');
    priceEl.className = 'mkt-price';
    priceEl.textContent = item.priceText || '—';
    const pctEl = document.createElement('div');
    const pctNum = Number(item.changePct);
    const dirCls = Number.isFinite(pctNum) ? (pctNum > 0.005 ? ' up' : (pctNum < -0.005 ? ' down' : '')) : '';
    pctEl.className = 'mkt-pct' + dirCls;
    pctEl.textContent = item.changePctText || '—';
    right.appendChild(priceEl);
    right.appendChild(pctEl);

    row.appendChild(left);
    row.appendChild(right);
    host.appendChild(row);
  }
}

function renderMarketWatchSettings(snap) {
  if (!snap || typeof snap !== 'object') return;
  const cfg = snap.config || {};
  const sw = el('mktEnabledSwitch');
  const sessSw = el('mktSessionAlertsSwitch');
  const sumEl = el('mktSummary');
  if (sw) sw.setAttribute('aria-checked', cfg.enabled !== false ? 'true' : 'false');
  if (sessSw) sessSw.setAttribute('aria-checked', cfg.sessionAlerts !== false ? 'true' : 'false');
  const syms = Array.isArray(cfg.symbols) ? cfg.symbols : [];
  if (sumEl) {
    sumEl.textContent = cfg.enabled !== false
      ? `已监控 ${syms.length} 个标的 · 持续窗口 ${cfg.trendMinutes || 12} 分钟 · 仅推桌宠与手机`
      : '已暂停行情监控与异动推送';
  }
  const btnCn = el('mktSchemeCnJp');
  const btnIn = el('mktSchemeIntl');
  if (btnCn) btnCn.classList.toggle('active', cfg.colorScheme !== 'intl');
  if (btnIn) btnIn.classList.toggle('active', cfg.colorScheme === 'intl');

  const setVal = (id, v) => { const n = el(id); if (n && v != null) n.value = String(v); };
  setVal('mktPollMin', cfg.pollMinutes);
  setVal('mktDailyPct', cfg.dailyPct);
  setVal('mktFlashMin', cfg.flashMinutes);
  setVal('mktFlashPct', cfg.flashPct);
  setVal('mktTrendMin', cfg.trendMinutes);
  setVal('mktTrendPct', cfg.trendPct);
  setVal('mktFxDailyPct', cfg.fxDailyPct);
  setVal('mktFxFlashPct', cfg.fxFlashPct);
  setVal('mktFxTrendPct', cfg.fxTrendPct);
  setVal('mktCooldownMin', cfg.cooldownMinutes);

  const symHost = el('mktSymList');
  if (symHost) {
    symHost.textContent = '';
    if (!syms.length) {
      const empty = document.createElement('div');
      empty.style.cssText = 'font-size:11px;color:#64748b;padding:4px 2px';
      empty.textContent = '暂无自选标的，可点下方快捷预设或手动输入代码添加。';
      symHost.appendChild(empty);
    } else {
      for (const s of syms) {
        const row = document.createElement('div');
        row.className = 'mkt-sym-item';
        const txt = document.createElement('span');
        txt.textContent = `${s.name}（${s.symbol}）`;
        const del = document.createElement('button');
        del.className = 'mkt-sym-del';
        del.type = 'button';
        del.title = '移除该标的';
        del.textContent = '×';
        del.addEventListener('click', async () => {
          const nextSyms = syms.filter((x) => x.symbol !== s.symbol);
          const nextSnap = await window.pet.saveMarketWatch({ symbols: nextSyms });
          renderTodayMarketCard(nextSnap);
          renderMarketWatchSettings(nextSnap);
        });
        row.appendChild(txt);
        row.appendChild(del);
        symHost.appendChild(row);
      }
    }
  }
}

function renderTodayPortfolioAndGuards(data) {
  const posHost = el('tdPortfolioList');
  const grdHost = el('tdGuardList');
  const card = el('tdPortfolioGuardCard');
  if (!posHost || !grdHost || !data) return;
  if (card && marketWatchSnap && marketWatchSnap.config) {
    card.setAttribute('data-mkt-scheme', marketWatchSnap.config.colorScheme === 'intl' ? 'intl' : 'cn-jp');
  }
  const positions = Array.isArray(data.positions) ? data.positions.filter((p) => p.qty > 0) : [];
  posHost.textContent = '';
  if (!positions.length) {
    const em = document.createElement('em');
    em.style.cssText = 'font-size:11px;color:#64748b';
    em.textContent = '暂无持仓记录（发「记录 mx225 1口59480购入10口」或 /pos_buy 即可追踪）';
    posHost.appendChild(em);
  } else {
    for (const p of positions) {
      const row = document.createElement('div');
      row.className = 'mkt-row';
      const left = document.createElement('div');
      left.className = 'mkt-left';
      const nEl = document.createElement('div');
      nEl.className = 'mkt-name';
      nEl.textContent = `${p.name || p.symbol} · ${p.qty}${p.unit || ''}`;
      const sEl = document.createElement('div');
      sEl.className = 'mkt-sub';
      const cnyPart = p.cnyPnl != null ? ` ≈ ${p.cnyPnl >= 0 ? '+' : ''}${Math.round(p.cnyPnl)} RMB` : '';
      sEl.textContent = `均价 ${Math.round(p.avgCost)} → 现价 ${p.livePrice != null ? Math.round(p.livePrice) : '--'}${cnyPart}`;
      left.appendChild(nEl);
      left.appendChild(sEl);

      const right = document.createElement('div');
      right.className = 'mkt-right';
      const pnlEl = document.createElement('div');
      pnlEl.className = 'mkt-price';
      pnlEl.textContent = p.unrealizedPnl != null
        ? `${p.unrealizedPnl >= 0 ? '+' : ''}${Math.round(p.unrealizedPnl).toLocaleString()}`
        : '--';
      const pctEl = document.createElement('div');
      const pctNum = Number(p.unrealizedPct);
      const dirCls = Number.isFinite(pctNum) ? (pctNum > 0.005 ? ' up' : (pctNum < -0.005 ? ' down' : '')) : '';
      pctEl.className = 'mkt-pct' + dirCls;
      pctEl.textContent = Number.isFinite(pctNum) ? `${pctNum >= 0 ? '+' : ''}${pctNum.toFixed(2)}%` : '--';
      right.appendChild(pnlEl);
      right.appendChild(pctEl);

      row.appendChild(left);
      row.appendChild(right);
      posHost.appendChild(row);
    }
  }

  const guards = Array.isArray(data.guards) ? data.guards : [];
  grdHost.textContent = '';
  if (!guards.length) {
    const em = document.createElement('em');
    em.style.cssText = 'font-size:11px;color:#64748b';
    em.textContent = '🛡 暂无锁盈哨兵（点右上角「＋ 设哨兵」或 Telegram 发 /guard_add）';
    grdHost.appendChild(em);
    return;
  }
  const stateLabel = {
    watching: '蹲守中',
    armed: '已上膛',
    confirm: '确认跌破',
    triggered: '已报警',
    paused: '已暂停',
  };
  for (const g of guards) {
    const box = document.createElement('div');
    box.style.cssText = 'padding:5px 0;border-bottom:1px solid rgba(148,163,184,.14)';
    const top = document.createElement('div');
    top.style.cssText = 'display:flex;justify-content:space-between;align-items:center;font-size:11.5px;font-weight:600;color:#0f172a';
    const titleSpan = document.createElement('span');
    titleSpan.textContent = `🛡 ${g.name} (${g.mode === 'trailing' ? '追踪' : '固定'})`;
    const badge = document.createElement('span');
    badge.className = 'pg-badge' + (g.state === 'armed' ? ' armed' : (g.state === 'triggered' || g.state === 'confirm' ? ' triggered' : ''));
    badge.textContent = stateLabel[g.state] || g.state;
    titleSpan.appendChild(badge);
    const valSpan = document.createElement('span');
    valSpan.style.cssText = 'font-size:11px;color:#475569';
    valSpan.textContent = `${g.curText} / 激活 ${g.armText} · 保护 ${g.floorText}`;
    top.appendChild(titleSpan);
    top.appendChild(valSpan);
    box.appendChild(top);

    const barWrap = document.createElement('div');
    barWrap.className = 'pg-bar-wrap';
    const barFill = document.createElement('div');
    barFill.className = 'pg-bar-fill' + (g.state === 'armed' ? ' armed' : (g.state === 'triggered' ? ' triggered' : ''));
    barFill.style.width = `${Math.max(4, Math.min(100, Number(g.progressPct) || 0))}%`;
    barWrap.appendChild(barFill);
    box.appendChild(barWrap);

    const acts = document.createElement('div');
    acts.className = 'pg-acts';
    const mkBtn = (label, act) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'mkt-mini-btn';
      b.textContent = label;
      b.addEventListener('click', async () => {
        if (!window.pet || typeof window.pet.actionProfitGuardDesktop !== 'function') return;
        await window.pet.actionProfitGuardDesktop(act, g.id);
        refreshPortfolioAndGuardsUi(false);
      });
      return b;
    };
    const editForm = document.createElement('div');
    editForm.style.cssText = 'display:none;flex-wrap:wrap;align-items:center;gap:5px;margin-top:6px;padding:6px 8px;border-radius:8px;background:rgba(15,23,42,.05);border:1px dashed rgba(99,102,241,.35);font-size:11px;';
    const modeSel = document.createElement('select');
    modeSel.style.cssText = 'padding:2px 5px;border-radius:6px;border:1px solid #cbd5e1;font-size:11px;background:#fff;color:#0f172a;';
    modeSel.innerHTML = '<option value="trailing">追踪止盈</option><option value="fixed">固定锁盈</option>';
    modeSel.value = g.mode === 'fixed' ? 'fixed' : 'trailing';
    const lblArm = document.createElement('span');
    lblArm.textContent = '激活%';
    const armIn = document.createElement('input');
    armIn.type = 'number';
    armIn.step = '0.1';
    armIn.value = Number.isFinite(Number(g.armValue)) ? String(g.armValue) : '7';
    armIn.style.cssText = 'width:54px;padding:2px 5px;border-radius:6px;border:1px solid #cbd5e1;font-size:11px;';
    const lblSec = document.createElement('span');
    lblSec.textContent = modeSel.value === 'trailing' ? '回撤%' : '保护%';
    const secIn = document.createElement('input');
    secIn.type = 'number';
    secIn.step = '0.1';
    secIn.value = modeSel.value === 'trailing'
      ? (Number.isFinite(Number(g.trailDrop)) ? String(g.trailDrop) : '1.5')
      : (Number.isFinite(Number(g.floorValue)) ? String(g.floorValue) : String(Math.max(0.5, (Number(g.armValue) || 7) - 1)));
    secIn.style.cssText = 'width:54px;padding:2px 5px;border-radius:6px;border:1px solid #cbd5e1;font-size:11px;';
    modeSel.addEventListener('change', () => {
      lblSec.textContent = modeSel.value === 'trailing' ? '回撤%' : '保护%';
      if (modeSel.value === 'trailing' && Number(secIn.value) >= Number(armIn.value)) secIn.value = '1.5';
    });
    const saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.className = 'mkt-mini-btn';
    saveBtn.textContent = '💾 保存';
    saveBtn.addEventListener('click', async () => {
      if (!window.pet || typeof window.pet.actionProfitGuardDesktop !== 'function') return;
      const m = modeSel.value === 'fixed' ? 'fixed' : 'trailing';
      const av = Number(armIn.value);
      const sv = Number(secIn.value);
      if (!Number.isFinite(av) || !Number.isFinite(sv)) return;
      const patch = m === 'trailing' ? { mode: m, armValue: av, trailDrop: sv } : { mode: m, armValue: av, floorValue: sv };
      await window.pet.actionProfitGuardDesktop('update', g.id, patch);
      refreshPortfolioAndGuardsUi(false);
    });
    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'mkt-mini-btn';
    cancelBtn.textContent = '取消';
    cancelBtn.addEventListener('click', () => { editForm.style.display = 'none'; });
    editForm.append(modeSel, lblArm, armIn, lblSec, secIn, saveBtn, cancelBtn);

    const editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.className = 'mkt-mini-btn';
    editBtn.textContent = '✏️ 改数值';
    editBtn.addEventListener('click', () => {
      editForm.style.display = editForm.style.display === 'flex' ? 'none' : 'flex';
    });

    acts.appendChild(editBtn);
    acts.appendChild(mkBtn(g.state === 'paused' ? '▶ 恢复' : '🔄 重防', 'rearm'));
    if (g.state !== 'paused') acts.appendChild(mkBtn('⏸ 暂停', 'pause'));
    acts.appendChild(mkBtn('🚨 演练', 'test'));
    acts.appendChild(mkBtn('🗑 删', 'del'));
    box.appendChild(acts);
    box.appendChild(editForm);
    grdHost.appendChild(box);
  }
}

async function refreshPortfolioAndGuardsUi(forceFresh = false) {
  if (!window.pet || typeof window.pet.getPortfolioAndGuards !== 'function') return;
  try {
    const data = await window.pet.getPortfolioAndGuards(forceFresh);
    if (data) renderTodayPortfolioAndGuards(data);
  } catch {}
}

async function refreshMarketWatchUi(forceRefresh = false) {
  if (!window.pet || typeof window.pet.getMarketWatch !== 'function') return;
  try {
    const snap = forceRefresh && typeof window.pet.refreshMarketWatch === 'function'
      ? await window.pet.refreshMarketWatch()
      : await window.pet.getMarketWatch();
    if (snap) {
      renderTodayMarketCard(snap);
      renderMarketWatchSettings(snap);
    }
  } catch {}
}

function initMarketWatchUi() {
  if (!el('marketWatchGroup') && !el('tdMarketCard')) return;
  const sw = el('mktEnabledSwitch');
  const fb = el('mktFeedback');
  const btnCn = el('mktSchemeCnJp');
  const btnIn = el('mktSchemeIntl');
  const saveBtn = el('mktSaveBtn');
  const mktTestBtn = el('mktTestBtn');
  const addBtn = el('mktAddBtn');
  const codeInput = el('mktAddCode');
  const nameInput = el('mktAddName');
  const tdRefresh = el('tdMarketRefreshBtn');
  const tdGear = el('tdMarketSettingsBtn');

  if (tdRefresh) {
    tdRefresh.addEventListener('click', async () => {
      tdRefresh.disabled = true;
      tdRefresh.textContent = '刷新中…';
      try {
        await refreshMarketWatchUi(true);
      } finally {
        tdRefresh.disabled = false;
        tdRefresh.textContent = '⟳ 刷新';
      }
    });
  }
  if (tdGear) {
    tdGear.addEventListener('click', () => {
      try {
        if (typeof setSettingsOpen === 'function') setSettingsOpen(true);
        const grp = el('marketWatchGroup');
        if (grp && typeof grp.scrollIntoView === 'function') {
          setTimeout(() => grp.scrollIntoView({ behavior: 'smooth', block: 'start' }), 120);
        }
      } catch {}
    });
  }
  if (sw) {
    sw.addEventListener('click', async () => {
      const next = sw.getAttribute('aria-checked') !== 'true';
      sw.setAttribute('aria-checked', next ? 'true' : 'false');
      const snap = await window.pet.saveMarketWatch({ enabled: next });
      renderTodayMarketCard(snap);
      renderMarketWatchSettings(snap);
    });
  }
  const sessSw = el('mktSessionAlertsSwitch');
  if (sessSw) {
    sessSw.addEventListener('click', async () => {
      const next = sessSw.getAttribute('aria-checked') !== 'true';
      sessSw.setAttribute('aria-checked', next ? 'true' : 'false');
      const snap = await window.pet.saveMarketWatch({ sessionAlerts: next });
      renderTodayMarketCard(snap);
      renderMarketWatchSettings(snap);
    });
  }
  const setScheme = async (scheme) => {
    const snap = await window.pet.saveMarketWatch({ colorScheme: scheme });
    renderTodayMarketCard(snap);
    renderMarketWatchSettings(snap);
  };
  if (btnCn) btnCn.addEventListener('click', () => setScheme('cn-jp'));
  if (btnIn) btnIn.addEventListener('click', () => setScheme('intl'));

  const addSymbolFlow = async (rawCode, rawName) => {
    const code = String(rawCode || '').trim().toUpperCase();
    const customName = String(rawName || '').trim();
    if (!code) {
      const msg = '请先输入股票或指数代码（如 ^N225、1306.T、USDJPY=X）。';
      if (fb) fb.textContent = '[E-1002] ' + msg;
      showPresetErrorModal('ERR_FIELD_EMPTY', { service: '行情监控', message: msg });
      return;
    }
    const existing = (marketWatchSnap && marketWatchSnap.config && marketWatchSnap.config.symbols) || [];
    if (existing.some((x) => x.symbol === code)) {
      if (fb) fb.textContent = '该标的已在监控列表中：' + code;
      return;
    }
    if (addBtn) addBtn.disabled = true;
    if (fb) fb.textContent = '正在验证行情代码 ' + code + ' …';
    try {
      const check = await window.pet.verifyMarketSymbol(code);
      if (!check || !check.ok) {
        const errCode = (check && check.errorCode) || 'ERR_UNKNOWN';
        const errMsg = (check && check.error) || '代码验证失败';
        if (fb) fb.textContent = errMsg;
        showPresetErrorModal(errCode, {
          service: '行情监控',
          message: errMsg,
          detail: (check && check.detail) || '',
        });
        return;
      }
      const nextSyms = existing.concat([{ symbol: code, name: customName || code, enabled: true }]);
      const snap = await window.pet.saveMarketWatch({ symbols: nextSyms });
      renderTodayMarketCard(snap);
      renderMarketWatchSettings(snap);
      if (codeInput) codeInput.value = '';
      if (nameInput) nameInput.value = '';
      if (fb) fb.textContent = `已添加 ${customName || code}（最新 ${check.quote ? check.quote.price : '—'}），开始实时跟踪。`;
    } catch (e) {
      const raw = (e && e.message) ? String(e.message) : String(e || '');
      showPresetErrorModal(classifyClientErrorCode(raw), { service: '行情监控', detail: raw });
    } finally {
      if (addBtn) addBtn.disabled = false;
    }
  };

  if (addBtn) {
    addBtn.addEventListener('click', () => addSymbolFlow(codeInput ? codeInput.value : '', nameInput ? nameInput.value : ''));
  }
  document.querySelectorAll('.mkt-preset-btn').forEach((btn) => {
    btn.addEventListener('click', () => addSymbolFlow(btn.dataset.sym, btn.dataset.name));
  });

  if (mktTestBtn) {
    mktTestBtn.addEventListener('click', async () => {
      mktTestBtn.disabled = true;
      if (fb) fb.textContent = '正在拉取实时价格并发送行情测试推送（桌宠 + 手机，不走 Win 通知）…';
      try {
        const res = await window.pet.testMarketAlert();
        const bOk = res && res.notifyResult && res.notifyResult.results && res.notifyResult.results.bark && res.notifyResult.results.bark.ok;
        const tOk = res && res.notifyResult && res.notifyResult.results && res.notifyResult.results.telegram && res.notifyResult.results.telegram.ok;
        if (fb) fb.textContent = `测试已发送！（桌宠已播报 ｜ Bark：${bOk ? '✅' : '未启用/失败'} ｜ Telegram：${tOk ? '✅' : '未启用/失败'}）`;
      } catch (e) {
        const raw = (e && e.message) ? String(e.message) : String(e || '');
        showPresetErrorModal(classifyClientErrorCode(raw), { service: '行情测试推送', detail: raw });
      } finally {
        mktTestBtn.disabled = false;
      }
    });
  }
  if (saveBtn) {
    saveBtn.addEventListener('click', async () => {
      saveBtn.disabled = true;
      if (fb) fb.textContent = '正在保存灵敏度参数并刷新行情…';
      try {
        const num = (id) => { const n = el(id); return n ? Number(n.value) : undefined; };
        const snap = await window.pet.saveMarketWatch({
          pollMinutes: num('mktPollMin'),
          dailyPct: num('mktDailyPct'),
          flashMinutes: num('mktFlashMin'),
          flashPct: num('mktFlashPct'),
          trendMinutes: num('mktTrendMin'),
          trendPct: num('mktTrendPct'),
          fxDailyPct: num('mktFxDailyPct'),
          fxFlashPct: num('mktFxFlashPct'),
          fxTrendPct: num('mktFxTrendPct'),
          cooldownMinutes: num('mktCooldownMin'),
        });
        renderTodayMarketCard(snap);
        renderMarketWatchSettings(snap);
        if (fb) fb.textContent = '参数已保存并完成刷新！（持续涨跌窗口 ' + (snap.config.trendMinutes) + ' 分钟，短时急变 ' + (snap.config.flashMinutes) + ' 分钟 ±' + snap.config.flashPct + '%）';
      } catch (e) {
        const raw = (e && e.message) ? String(e.message) : String(e || '');
        showPresetErrorModal(classifyClientErrorCode(raw), { service: '行情监控', detail: raw });
      } finally {
        saveBtn.disabled = false;
      }
    });
  }

  if (window.pet && typeof window.pet.onMarketUpdate === 'function') {
    window.pet.onMarketUpdate((snap) => {
      renderTodayMarketCard(snap);
      renderMarketWatchSettings(snap);
      refreshPortfolioAndGuardsUi(false);
    });
  }

  // ── 今日分页：二游每日日课 & 月卡/战令卡片（与二游日历卡片唯一数据源同步）──
  function renderTodayGameDailyCard(payload) {
    const chipsEl = el('tdGdChips');
    const progEl = el('tdGdProg');
    const passStrip = el('tdGdPassStrip');
    const gameSel = el('tdGdGameSel');
    if (!chipsEl || !payload || !payload.daily) return;
    const d = payload.daily;
    const pass = payload.pass || { mpList: [], bpList: [], alerts: [] };
    if (progEl) {
      progEl.textContent = `已清 ${d.doneCount}/${d.totalCount} 款${d.allDone ? ' 🎉' : ''}`;
      progEl.style.color = d.allDone ? '#059669' : '#2563eb';
    }
    if (!d.games || !d.games.length) {
      chipsEl.innerHTML = '<em style="grid-column:1/-1;font-size:10.5px;color:#64748b">二游日历卡片尚未勾选游戏</em>';
    } else {
      chipsEl.innerHTML = '';
      for (const g of d.games) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'gd-chip' + (g.done ? ' is-done' : '');
        const shortName = String(g.name || g.id).replace(/^崩坏：|^重返未来：|^少女前线2：|^明日方舟：/, '');
        const tag = g.done && g.by === 'auto-proc' ? '🤖' : (g.billingRegion !== 'cn' ? g.billingCurrency : '');
        btn.title = `${g.name}（${g.done ? '已完成 · 点击取消' : '未完成 · 点击打卡'}）`;
        btn.innerHTML = `<span>${g.done ? '✅' : '⬜'}</span><span class="gd-name"></span>${tag ? `<span class="gd-tag">${tag}</span>` : ''}`;
        btn.querySelector('.gd-name').textContent = shortName;
        btn.addEventListener('click', async () => {
          if (!window.pet || typeof window.pet.toggleGameDaily !== 'function') return;
          btn.disabled = true;
          try {
            const next = await window.pet.toggleGameDaily(g.id);
            renderTodayGameDailyCard(next);
          } finally { btn.disabled = false; }
        });
        chipsEl.appendChild(btn);
      }
    }
    if (gameSel) {
      const prevVal = gameSel.value;
      const opts = [...(d.games || []), { id: 'silverpalace', name: '白银之城(国际服)' }];
      const seen = new Set();
      gameSel.innerHTML = '';
      for (const g of opts) {
        if (!g || !g.id || seen.has(g.id)) continue;
        seen.add(g.id);
        const o = document.createElement('option');
        o.value = g.id;
        o.textContent = String(g.name || g.id).replace(/^崩坏：|^重返未来：|^少女前线2：|^明日方舟：/, '');
        gameSel.appendChild(o);
      }
      if (prevVal && seen.has(prevVal)) gameSel.value = prevVal;
    }
    if (passStrip) {
      const rows = [];
      for (const m of (pass.mpList || []).slice(0, 4)) {
        const icon = m.remainingDays <= 3 ? '🟠' : '🌙';
        rows.push(`<div class="gd-pass-row"><span>${icon} ${m.gameName} 月卡 · 剩 ${m.remainingDays} 天 (${m.billingCurrency})</span><button type="button" class="mkt-mini-btn" data-mp-ext="${m.gameId}">+30天</button></div>`);
      }
      for (const b of (pass.bpList || []).slice(0, 3)) {
        const icon = b.remainingDays <= 5 ? '🟠' : '🎫';
        rows.push(`<div class="gd-pass-row"><span>${icon} ${b.gameName} 战令 · 剩 ${b.remainingDays} 天 (${b.endsOn})</span></div>`);
      }
      if (rows.length) {
        passStrip.hidden = false;
        passStrip.innerHTML = rows.join('');
        passStrip.querySelectorAll('[data-mp-ext]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            const gid = btn.getAttribute('data-mp-ext');
            if (!gid || !window.pet || typeof window.pet.setGameMonthlyPass !== 'function') return;
            const next = await window.pet.setGameMonthlyPass({ gameId: gid, days: 30, extend: true });
            renderTodayGameDailyCard(next);
          });
        });
      } else {
        passStrip.hidden = true;
        passStrip.innerHTML = '';
      }
    }
  }

  async function refreshTodayGameDailyCard() {
    if (!window.pet || typeof window.pet.getGameDaily !== 'function') return;
    try {
      const data = await window.pet.getGameDaily();
      renderTodayGameDailyCard(data);
    } catch {}
  }

  const gdAllBtn = el('tdGdAllDoneBtn');
  if (gdAllBtn) {
    gdAllBtn.addEventListener('click', async () => {
      if (!window.pet || typeof window.pet.markAllGameDaily !== 'function') return;
      const next = await window.pet.markAllGameDaily();
      renderTodayGameDailyCard(next);
    });
  }
  const gdPassToggleBtn = el('tdGdPassToggleBtn');
  const gdPassForm = el('tdGdPassForm');
  if (gdPassToggleBtn && gdPassForm) {
    gdPassToggleBtn.addEventListener('click', () => gdPassForm.classList.toggle('open'));
  }
  const gdPassSaveBtn = el('tdGdPassSaveBtn');
  if (gdPassSaveBtn) {
    gdPassSaveBtn.addEventListener('click', async () => {
      const gid = el('tdGdGameSel') ? el('tdGdGameSel').value : '';
      const kind = el('tdGdKindSel') ? el('tdGdKindSel').value : 'mp';
      const days = Number(el('tdGdDaysIn') ? el('tdGdDaysIn').value : 30) || 30;
      if (!gid || !window.pet) return;
      const next = kind === 'bp'
        ? await window.pet.setGameBattlePass({ gameId: gid, days })
        : await window.pet.setGameMonthlyPass({ gameId: gid, days });
      renderTodayGameDailyCard(next);
      if (gdPassForm) gdPassForm.classList.remove('open');
    });
  }
  if (window.pet && typeof window.pet.onGameDailyUpdate === 'function') {
    window.pet.onGameDailyUpdate((data) => renderTodayGameDailyCard(data));
  }
  if (window.pet && typeof window.pet.onGameCalendarUpdate === 'function') {
    window.pet.onGameCalendarUpdate(() => refreshTodayGameDailyCard());
  }
  const tdRefForGd = el('todayRefreshBtn');
  if (tdRefForGd) tdRefForGd.addEventListener('click', () => refreshTodayGameDailyCard());
  refreshTodayGameDailyCard();
  const pgRefBtn = el('tdPgRefreshBtn');
  if (pgRefBtn) pgRefBtn.addEventListener('click', () => refreshPortfolioAndGuardsUi(true));
  const pgToggleBtn = el('tdPgAddToggleBtn');
  const pgForm = el('tdPgQuickForm');
  const pgModeSel = el('pgModeSelect');
  const pgFloorIn = el('pgFloorInput');
  if (pgToggleBtn && pgForm) {
    pgToggleBtn.addEventListener('click', () => pgForm.classList.toggle('open'));
  }
  if (pgModeSel && pgFloorIn) {
    pgModeSel.addEventListener('change', () => {
      if (pgModeSel.value === 'trailing') {
        pgFloorIn.placeholder = '回撤% 如 1.5';
        if (pgFloorIn.value === '9.5') pgFloorIn.value = '1.5';
      } else {
        pgFloorIn.placeholder = '保护% 如 9.5';
        if (pgFloorIn.value === '1.5') pgFloorIn.value = '9.5';
      }
    });
  }
  const pgSubBtn = el('pgSubmitBtn');
  if (pgSubBtn) {
    pgSubBtn.addEventListener('click', async () => {
      if (!window.pet || typeof window.pet.addProfitGuardDesktop !== 'function') return;
      const sym = String((el('pgSymInput') && el('pgSymInput').value) || '').trim();
      const mode = String((pgModeSel && pgModeSel.value) || 'fixed');
      const armVal = Number(String((el('pgArmInput') && el('pgArmInput').value) || '').replace(/%/g, '').trim());
      const v2 = Number(String((pgFloorIn && pgFloorIn.value) || '').replace(/%/g, '').trim());
      if (!sym || !Number.isFinite(armVal)) return;
      const res = await window.pet.addProfitGuardDesktop({
        symbol: sym,
        mode,
        metricType: 'pct',
        armValue: armVal,
        floorValue: mode === 'fixed' && Number.isFinite(v2) ? v2 : null,
        trailDrop: mode === 'trailing' && Number.isFinite(v2) ? Math.abs(v2) : null,
      });
      if (res && res.ok && pgForm) pgForm.classList.remove('open');
      refreshPortfolioAndGuardsUi(false);
    });
  }
  refreshMarketWatchUi(false);
  refreshPortfolioAndGuardsUi(false);
}
initMarketWatchUi();


// ---------- 15 天对话归档（.txt 存用户隔离区）设置入口 ----------
function renderChatArchiveSummary(info) {
  const sumEl = el('chatArchiveSummary');
  if (!sumEl) return;
  const count = Number(info && info.count) || 0;
  sumEl.textContent = count > 0
    ? `UI 仅留存近 15 天；隔离区已归档 ${count} 份 .txt`
    : 'UI 仅留存近 15 天；超期自动以 .txt 存至用户隔离区';
}

async function refreshChatArchiveInfo() {
  if (!window.pet || typeof window.pet.getChatArchiveInfo !== 'function') return;
  try {
    const info = await window.pet.getChatArchiveInfo();
    if (info) renderChatArchiveSummary(info);
  } catch {}
}

function initChatArchiveUi() {
  const btn = el('openChatArchiveBtn');
  if (btn) {
    btn.addEventListener('click', async () => {
      if (!window.pet || typeof window.pet.openChatArchiveDir !== 'function') return;
      btn.disabled = true;
      try {
        const res = await window.pet.openChatArchiveDir();
        if (res && res.ok === false && res.error) {
          showPresetErrorModal('ERR_UNKNOWN', {
            service: '历史对话归档',
            message: '打开归档目录失败，请确认本机文件管理器可用。',
            detail: res.error,
          });
        }
        await refreshChatArchiveInfo();
      } catch (e) {
        const raw = (e && e.message) ? String(e.message) : String(e || '');
        showPresetErrorModal(classifyClientErrorCode(raw), { service: '历史对话归档', detail: raw });
      } finally {
        btn.disabled = false;
      }
    });
  }
  refreshChatArchiveInfo();
}
initChatArchiveUi();


// ---------- DSH 零侵入托盘收纳设置 ----------
function renderDshTrayState(st) {
  if (!st || typeof st !== 'object') return;
  const sw = el('dshTrayAutoSwitch');
  const btn = el('dshTrayToggleBtn');
  const sum = el('dshTraySummary');
  if (sw) sw.setAttribute('aria-checked', st.autoHide !== false ? 'true' : 'false');
  if (btn) {
    if (st.hidden) btn.textContent = '显示 DSH';
    else if (!st.running) btn.textContent = '静默启动';
    else btn.textContent = '收纳 DSH';
  }
  if (sum) {
    if (st.hidden) sum.textContent = 'DSH 已收纳在托盘后台在线（不占任务栏）';
    else if (!st.running) sum.textContent = '未检测到 DSH 进程，点左侧可静默启动到托盘';
    else sum.textContent = st.autoHide !== false ? '点 DSH「最小化（—）」自动收进托盘 · 退出桌宠自动还原' : '已关闭自动收纳（可手动点左侧收纳）';
  }
}

function initDshTrayUi() {
  if (!window.pet || typeof window.pet.getDshTrayState !== 'function') return;
  const sw = el('dshTrayAutoSwitch');
  const btn = el('dshTrayToggleBtn');
  if (sw) {
    sw.addEventListener('click', async () => {
      const next = sw.getAttribute('aria-checked') !== 'true';
      sw.setAttribute('aria-checked', next ? 'true' : 'false');
      try {
        const st = await window.pet.setDshTrayAutoHide(next);
        renderDshTrayState(st);
      } catch {}
    });
  }
  if (btn) {
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      try {
        const res = await window.pet.toggleDshTray();
        if (res && res.ok === false && res.error) {
          showPresetErrorModal('ERR_UNKNOWN', { service: 'DSH 托盘收纳', message: res.error });
        } else if (res && res.state) {
          renderDshTrayState(res.state);
        }
      } catch (e) {
        const raw = (e && e.message) ? String(e.message) : String(e || '');
        showPresetErrorModal(classifyClientErrorCode(raw), { service: 'DSH 托盘收纳', detail: raw });
      } finally {
        btn.disabled = false;
      }
    });
  }
  if (typeof window.pet.onDshTrayState === 'function') {
    window.pet.onDshTrayState((st) => renderDshTrayState(st));
  }
  window.pet.getDshTrayState().then((st) => renderDshTrayState(st)).catch(() => {});
}
initDshTrayUi();

// ---------- 自定义桌宠昵称 ----------
let currentPetName = '大肥鱼';
function applyPetNameUi(rawName) {
  const clean = String(rawName || '').replace(/[\r\n\t]/g, '').trim().slice(0, 16) || '大肥鱼';
  currentPetName = clean;
  const titleEl = document.querySelector('#panel .name');
  if (titleEl) titleEl.textContent = clean;
  if (panelEl) panelEl.setAttribute('aria-label', clean);
  document.querySelectorAll('.msg.her .msg-meta').forEach((n) => { n.textContent = clean; });
  const inp = document.getElementById('petNameInput');
  if (inp && document.activeElement !== inp) inp.value = clean === '大肥鱼' ? '' : clean;
  const hint = document.getElementById('petNameHint');
  if (hint) hint.textContent = clean === '大肥鱼' ? '默认：大肥鱼 · 支持聊天直接改名' : ('当前：' + clean);
}
(function initPetNameControl() {
  const inp = document.getElementById('petNameInput');
  const saveBtn = document.getElementById('petNameSaveBtn');
  const resetBtn = document.getElementById('petNameResetBtn');
  const hint = document.getElementById('petNameHint');
  if (window.pet && typeof window.pet.getPetName === 'function') {
    window.pet.getPetName().then((res) => {
      if (res && res.name) applyPetNameUi(res.name);
    }).catch(() => {});
  }
  if (window.pet && typeof window.pet.onPetNameChanged === 'function') {
    window.pet.onPetNameChanged((payload) => {
      if (payload && payload.name) applyPetNameUi(payload.name);
    });
  }
  async function submitName(val) {
    if (!window.pet || typeof window.pet.setPetName !== 'function') return;
    try {
      const res = await window.pet.setPetName(val);
      if (res && res.name) {
        applyPetNameUi(res.name);
        if (hint) hint.textContent = '已保存：' + res.name;
      }
    } catch {}
  }
  if (saveBtn && inp) saveBtn.addEventListener('click', () => submitName(inp.value));
  if (resetBtn) resetBtn.addEventListener('click', () => submitName(''));
  if (inp) inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); submitName(inp.value); } });
})();

// ---------- 海外商品盯梢 UI ----------
(function initPriceWatchUi() {
  const enabledSw = document.getElementById('pwEnabledSwitch');
  const layer2Sw = document.getElementById('pwLayer2Switch');
  const intervalSel = document.getElementById('pwIntervalSelect');
  const urlInp = document.getElementById('pwUrlInput');
  const targetInp = document.getElementById('pwTargetInput');
  const addBtn = document.getElementById('pwAddBtn');
  const refreshAllBtn = document.getElementById('pwRefreshAllBtn');
  const hintEl = document.getElementById('pwStatusHint');
  const listEl = document.getElementById('pwItemList');
  if (!listEl || !window.pet || typeof window.pet.getPriceWatch !== 'function') return;

  function fmtAgo(ts) {
    if (!ts) return '未检查';
    const sec = Math.max(0, Math.round((Date.now() - ts) / 1000));
    if (sec < 60) return sec + '秒前';
    const min = Math.round(sec / 60);
    if (min < 60) return min + '分钟前';
    return Math.round(min / 60) + '小时前';
  }

  function renderSnap(snap) {
    if (!snap || typeof snap !== 'object') return;
    const cfg = snap.config || {};
    if (enabledSw) enabledSw.setAttribute('aria-checked', cfg.enabled !== false ? 'true' : 'false');
    if (layer2Sw) layer2Sw.setAttribute('aria-checked', cfg.useLayer2 !== false ? 'true' : 'false');
    if (intervalSel && cfg.intervalMinutes) intervalSel.value = String(cfg.intervalMinutes);
    const items = Array.isArray(snap.items) ? snap.items : [];
    listEl.innerHTML = '';
    if (!items.length) {
      const empty = document.createElement('div');
      empty.style.cssText = 'font-size:11px;color:#8a7b96;padding:4px 0';
      empty.textContent = '暂无盯梢商品。可以直接在聊天框发 eBay / Amazon 等海外商品链接给我～';
      listEl.appendChild(empty);
      return;
    }
    for (const it of items) {
      const row = document.createElement('div');
      row.style.cssText = 'padding:7px 9px;border-radius:9px;background:rgba(255,255,255,.78);border:1px solid rgba(158,137,169,.26);display:flex;flex-direction:column;gap:4px';
      const top = document.createElement('div');
      top.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:6px';
      const title = document.createElement('div');
      title.style.cssText = 'font-size:11.5px;font-weight:600;color:#3a2f46;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1';
      title.title = it.title || it.url;
      title.textContent = '[' + (it.siteLabel || '海外') + '] ' + (it.title || it.url);
      const badge = document.createElement('span');
      const av = it.availability || 'unknown';
      const bg = av === 'in_stock' ? '#dcfce7' : (av === 'out_of_stock' || av === 'ended') ? '#fee2e2' : av === 'blocked' ? '#fef3c7' : '#f1f5f9';
      const fg = av === 'in_stock' ? '#166534' : (av === 'out_of_stock' || av === 'ended') ? '#991b1b' : av === 'blocked' ? '#92400e' : '#475569';
      badge.style.cssText = 'font-size:10.5px;font-weight:600;padding:1px 6px;border-radius:999px;white-space:nowrap;background:' + bg + ';color:' + fg;
      badge.textContent = it.availabilityText || '状态未知';
      top.appendChild(title);
      top.appendChild(badge);
      const mid = document.createElement('div');
      mid.style.cssText = 'font-size:11px;color:#5b4a67;display:flex;flex-wrap:wrap;gap:6px;align-items:center';
      const parts = [it.priceText || '未知价格'];
      if (it.initialPriceText && it.initialPriceText !== it.priceText) parts.push('初始 ' + it.initialPriceText);
      if (it.targetPrice) parts.push('目标 ≤ ' + it.targetPrice);
      if (it.qtyNote) parts.push(it.qtyNote);
      parts.push('L' + (it.lastLayer || 1) + ' · ' + fmtAgo(it.lastCheckedAt));
      mid.textContent = parts.join(' ｜ ');
      row.appendChild(top);
      row.appendChild(mid);
      if (it.lastError) {
        const err = document.createElement('div');
        err.style.cssText = 'font-size:10.5px;color:#b45309';
        err.textContent = it.lastError;
        row.appendChild(err);
      }
      const acts = document.createElement('div');
      acts.style.cssText = 'display:flex;gap:5px;margin-top:2px';
      const mkBtn = (label, fn) => {
        const b = document.createElement('button');
        b.type = 'button'; b.className = 'fan-preset'; b.style.cssText = 'padding:2px 8px;font-size:10.5px';
        b.textContent = label; b.addEventListener('click', fn); return b;
      };
      acts.appendChild(mkBtn('打开', () => window.pet.openPriceWatchUrl(it.url)));
      acts.appendChild(mkBtn('刷新', async () => { if (hintEl) hintEl.textContent = '正在刷新 ' + (it.siteLabel || '') + '…'; const r = await window.pet.refreshPriceWatch(it.id); if (r && r.snapshot) renderSnap(r.snapshot); if (hintEl) hintEl.textContent = '刷新完成'; }));
      acts.appendChild(mkBtn('删除', async () => { const r = await window.pet.removePriceWatch(it.id); if (r && r.snapshot) renderSnap(r.snapshot); }));
      row.appendChild(acts);
      listEl.appendChild(row);
    }
  }

  window.pet.getPriceWatch().then(renderSnap).catch(() => {});
  if (typeof window.pet.onPriceWatchUpdate === 'function') window.pet.onPriceWatchUpdate(renderSnap);
  if (enabledSw) enabledSw.addEventListener('click', async () => {
    const next = enabledSw.getAttribute('aria-checked') !== 'true';
    const snap = await window.pet.savePriceWatch({ enabled: next });
    renderSnap(snap);
  });
  if (layer2Sw) layer2Sw.addEventListener('click', async () => {
    const next = layer2Sw.getAttribute('aria-checked') !== 'true';
    const snap = await window.pet.savePriceWatch({ useLayer2: next });
    renderSnap(snap);
  });
  if (intervalSel) intervalSel.addEventListener('change', async () => {
    const snap = await window.pet.savePriceWatch({ intervalMinutes: Number(intervalSel.value) || 15 });
    renderSnap(snap);
  });
  if (addBtn && urlInp) addBtn.addEventListener('click', async () => {
    const url = urlInp.value.trim();
    if (!url) { if (hintEl) hintEl.textContent = '请先粘贴商品链接'; return; }
    const tp = targetInp && targetInp.value ? Number(targetInp.value) : null;
    addBtn.disabled = true;
    if (hintEl) hintEl.textContent = '正在首次抓取价格与库存，请稍等…';
    try {
      const res = await window.pet.addPriceWatch({ url, targetPrice: tp });
      if (!res || !res.ok) {
        if (hintEl) hintEl.textContent = (res && res.message) || '添加失败';
      } else {
        urlInp.value = '';
        if (targetInp) targetInp.value = '';
        if (res.snapshot) renderSnap(res.snapshot);
        if (hintEl) hintEl.textContent = res.existed ? '已更新现有盯梢项' : '已加入盯梢！';
      }
    } finally { addBtn.disabled = false; }
  });
  if (refreshAllBtn) refreshAllBtn.addEventListener('click', async () => {
    refreshAllBtn.disabled = true;
    if (hintEl) hintEl.textContent = '正在巡检全部盯梢商品…';
    try {
      const snap = await window.pet.refreshPriceWatch();
      if (snap) renderSnap(snap);
      if (hintEl) hintEl.textContent = '全部刷新完成';
    } finally { refreshAllBtn.disabled = false; }
  });
})();

/* ── 二游更新 / 卡池 / 深渊提醒（自用版实验框架） ── */
(() => {
  if (!window.pet || typeof window.pet.getGameCalendar !== 'function') return;
  const card = document.getElementById('tdGameCalCard');
  const openBtn = document.getElementById('tdGameCalOpenBtn');
  const nextEl = document.getElementById('tdGameCalNext');
  const subEl = document.getElementById('tdGameCalSub');

  function renderGameCalPreview(snap) {
    if (!snap || !nextEl) return;
    const today = (snap.window && snap.window.today) || '';
    const gMap = new Map(((snap.catalog) || []).map((g) => [g.id, g]));
    const upcoming = (snap.events || []).filter((e) => e.date >= today);
    if (!upcoming.length) {
      nextEl.textContent = snap.updatedAt ? '近期暂无已选游戏日程' : '同步二游日程中…';
      if (subEl) subEl.textContent = '点击打开独立列表与小日历抽屉';
      return;
    }
    const first = upcoming[0];
    const g1 = gMap.get(first.gameId);
    const diff = Math.round((new Date(first.date + 'T00:00:00') - new Date(today + 'T00:00:00')) / 86400000);
    const ddTxt = diff === 0 ? '今天' : (diff === 1 ? '明天' : `${diff}天后`);
    nextEl.textContent = `${ddTxt} · ${(g1 && g1.shortName) || first.gameId} ${first.title}`;
    if (subEl) {
      const vTxt = snap.config && snap.config.voiceEnabled ? '🔊语音开' : '🔇静音';
      subEl.textContent = `未来3个月共 ${upcoming.length} 项 · ${vTxt} · 点击打开`;
    }
  }

  const openWin = (e) => {
    if (e) e.stopPropagation();
    window.pet.openGameCalendarWindow().catch(() => {});
  };
  if (card) card.addEventListener('click', openWin);
  if (openBtn) openBtn.addEventListener('click', openWin);
  if (jarvisButtonEl) {
    jarvisButtonEl.addEventListener('click', (e) => {
      e.stopPropagation();
      if (typeof window.pet.openJarvis === 'function') {
        window.pet.openJarvis('').catch(() => {});
      } else if (typeof window.pet.openExternal === 'function') {
        window.pet.openExternal('http://192.168.1.11:18790/').catch(() => {});
      }
    });
  }
  const kabuOpenBtn = document.getElementById('tdKabuDeskOpenBtn');
  if (kabuOpenBtn && typeof window.pet.openKabuDeskWindow === 'function') {
    kabuOpenBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      window.pet.openKabuDeskWindow().catch(() => {});
    });
  }

  // 今日健康与饮食卡片（同步 Mac mini 健康中枢 + Apple Health）
  if (typeof window.pet.getHealthFitness === 'function') {
    const hfBadge = document.getElementById('tdHfBadge');
    const hfIntake = document.getElementById('tdHfIntake');
    const hfBurn = document.getElementById('tdHfBurn');
    const hfSteps = document.getElementById('tdHfSteps');
    const hfWeight = document.getElementById('tdHfWeight');
    const hfMealsPrev = document.getElementById('tdHfMealsPreview');
    const hfMpTitle = document.getElementById('tdHfMpTitle');
    const hfMpTag = document.getElementById('tdHfMpTag');
    const hfMpBody = document.getElementById('tdHfMpBody');
    const hfMpToggleBtn = document.getElementById('tdHfMpToggleDayBtn');
    let hfMpDayKey = new Date().getHours() >= 20 ? 'tomorrow' : 'today';
    let lastHfData = null;
    const hfForm = document.getElementById('tdHfQuickForm');
    const hfToggle = document.getElementById('tdHfLogToggleBtn');
    const hfOpenJ = document.getElementById('tdHfOpenJarvisBtn');
    const hfRef = document.getElementById('tdHfRefreshBtn');
    const hfMealIn = document.getElementById('tdHfMealIn');
    const hfMealSave = document.getElementById('tdHfMealSaveBtn');
    const hfWtIn = document.getElementById('tdHfWtIn');
    const hfWtSave = document.getElementById('tdHfWtSaveBtn');

    const escHf = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[c]));

    const fmtShortDate = (dayKey) => {
      const m = String(dayKey || '').match(/^\d{4}-(\d{2})-(\d{2})$/);
      return m ? `${Number(m[1])}/${Number(m[2])}` : String(dayKey || '');
    };

    function renderDesktopMealPlan(bundle) {
      if (!hfMpTitle || !hfMpBody) return;
      const p = bundle && (bundle[hfMpDayKey] || bundle.tomorrow || bundle.today);
      if (!p) {
        if (hfMpTag) hfMpTag.hidden = true;
        hfMpBody.className = 'hf-mp-empty';
        hfMpBody.textContent = '暂未同步到饮食规划';
        return;
      }
      const dayTag = hfMpDayKey === 'tomorrow' ? '明日' : '今日';
      hfMpTitle.textContent = `🍱 ${dayTag}规划`;
      if (hfMpTag) {
        const shortDay = fmtShortDate(p.dayKey);
        const reason = String(p.reason || '减脂三餐').trim();
        hfMpTag.textContent = shortDay ? `${shortDay} · ${reason}` : reason;
        hfMpTag.title = `${p.dayKey || ''} · ${reason}`;
        hfMpTag.hidden = false;
      }
      if (hfMpToggleBtn) hfMpToggleBtn.textContent = hfMpDayKey === 'tomorrow' ? '看今日' : '看明日';
      const rows = [
        { cls: 'is-b', lab: '早', item: p.breakfast || {} },
        { cls: 'is-l', lab: '中', item: p.lunch || {} },
        { cls: 'is-d', lab: '晚', item: p.dinner || {} },
      ];
      const tot = p.totals || {};
      hfMpBody.className = 'hf-mp-list';
      hfMpBody.innerHTML = rows.map(({ cls, lab, item }) => {
        const rawTitle = String(item.title || '待安排').trim();
        const kcal = Math.round(Number(item.kcal || 0));
        return `<div class="hf-mp-row">`
          + `<span class="hf-mp-badge ${cls}">${lab}</span>`
          + `<span class="hf-mp-dish" title="${escHf(rawTitle)}">${escHf(rawTitle)}</span>`
          + `<span class="hf-mp-kcal">${kcal.toLocaleString()} kcal</span>`
          + `</div>`;
      }).join('')
        + `<div class="hf-mp-foot">`
        + `<span class="hf-mp-chip is-kcal">🔥 合计 ${Math.round(Number(tot.kcal || 0)).toLocaleString()} kcal</span>`
        + `<span class="hf-mp-chip is-pro">💪 蛋白 ${Math.round(Number(tot.proteinG || 0))}g</span>`
        + `<span class="hf-mp-chip is-fat">🥑 脂肪 ${Math.round(Number(tot.fatG || 0))}g</span>`
        + `</div>`;
    }
    if (hfMpToggleBtn) {
      hfMpToggleBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        hfMpDayKey = hfMpDayKey === 'tomorrow' ? 'today' : 'tomorrow';
        if (lastHfData && lastHfData.mealPlan) renderDesktopMealPlan(lastHfData.mealPlan);
      });
    }

    function renderDesktopHealthFitness(d) {
      lastHfData = d;
      if (!d || !d.ok) {
        if (hfBadge) hfBadge.textContent = '中枢离线';
        return;
      }
      const ts = d.todaySummary || {};
      const ws = d.weightSummary || {};
      if (hfBadge) hfBadge.textContent = `今日 ${ts.mealCount || 0} 餐 · ${ts.exerciseMin || 0} 分钟`;
      if (hfIntake) hfIntake.innerHTML = `${Math.round(Number(ts.intakeKcal || 0)).toLocaleString()}<span class="hf-kpi-unit">kcal</span>`;
      if (hfBurn) hfBurn.innerHTML = `${Math.round(Number(ts.activeKcal || 0)).toLocaleString()}<span class="hf-kpi-unit">kcal</span>`;
      if (hfSteps) hfSteps.innerHTML = `${Math.round(Number(ts.steps || 0)).toLocaleString()}<span class="hf-kpi-unit">步</span>`;
      if (hfWeight) {
        hfWeight.innerHTML = ws.latestKg != null
          ? `${escHf(ws.latestKg)}<span class="hf-kpi-unit">kg</span>`
          : `<span class="hf-kpi-unit" style="margin-left:0">未录入</span>`;
      }
      if (hfMealsPrev) {
        const meals = Array.isArray(d.todayMeals) ? d.todayMeals : [];
        if (!meals.length) {
          hfMealsPrev.textContent = '暂无今日饮食（拍照发 Telegram 或点「＋记餐/体重」录入）';
        } else {
          const foodMeals = [];
          let zeroDrinks = 0;
          for (const m of meals) {
            const kcal = Math.round(Number(m && m.caloriesKcal || 0));
            const name = String(m && m.dishName || '').trim();
            if (kcal <= 0) {
              const mult = name.match(/[×xX]\s*(\d+)/);
              zeroDrinks += mult ? Number(mult[1]) : 1;
            } else {
              foodMeals.push({ name, kcal });
            }
          }
          const pills = [];
          const showFoods = foodMeals.slice(0, 3);
          for (const fm of showFoods) {
            const cleanName = fm.name.replace(/（[^）]*）/g, '').replace(/\([^)]*\)/g, '').trim() || fm.name;
            pills.push(
              `<span class="hf-meal-pill" title="${escHf(fm.name)} (${fm.kcal}kcal)">`
              + `<span class="hf-meal-pill-name">${escHf(cleanName)}</span>`
              + `<span class="hf-meal-pill-kcal">${fm.kcal}kcal</span>`
              + `</span>`
            );
          }
          if (foodMeals.length > 3) {
            pills.push(`<span class="hf-meal-pill">+${foodMeals.length - 3}项</span>`);
          }
          if (zeroDrinks > 0) {
            pills.push(`<span class="hf-meal-pill is-water">💧 饮水/茶 ×${zeroDrinks}</span>`);
          }
          hfMealsPrev.innerHTML = `<span class="hf-meals-lbl">今日已记</span>` + pills.join('');
        }
      }
      if (d.mealPlan) renderDesktopMealPlan(d.mealPlan);
    }
    const refreshHf = () => window.pet.getHealthFitness().then(renderDesktopHealthFitness).catch(() => {});
    if (hfToggle && hfForm) {
      hfToggle.addEventListener('click', (e) => {
        e.stopPropagation();
        hfForm.style.display = hfForm.style.display === 'flex' ? 'none' : 'flex';
      });
    }
    if (hfOpenJ) {
      hfOpenJ.addEventListener('click', (e) => {
        e.stopPropagation();
        if (typeof window.pet.openJarvis === 'function') {
          window.pet.openJarvis('health').catch(() => {});
        } else if (typeof window.pet.openExternal === 'function') {
          window.pet.openExternal('http://192.168.1.11:18790/#tab=health').catch(() => {});
        }
      });
    }
    if (hfRef) hfRef.addEventListener('click', (e) => { e.stopPropagation(); refreshHf(); });
    if (hfMealSave && hfMealIn) {
      hfMealSave.addEventListener('click', async (e) => {
        e.stopPropagation();
        const txt = String(hfMealIn.value || '').trim();
        if (!txt) return;
        hfMealSave.disabled = true;
        try {
          const r = await window.pet.logHealthMealText({ text: txt });
          if (r && r.ok) { hfMealIn.value = ''; refreshHf(); }
        } finally { hfMealSave.disabled = false; }
      });
    }
    if (hfWtSave && hfWtIn) {
      hfWtSave.addEventListener('click', async (e) => {
        e.stopPropagation();
        const kg = Number(hfWtIn.value);
        if (!Number.isFinite(kg) || kg < 25) return;
        hfWtSave.disabled = true;
        try {
          const r = await window.pet.logHealthWeight({ kg });
          if (r && r.ok) { hfWtIn.value = ''; refreshHf(); }
        } finally { hfWtSave.disabled = false; }
      });
    }
    refreshHf();
    setInterval(refreshHf, 180000);
  }

  window.pet.getGameCalendar().then(renderGameCalPreview).catch(() => {});
  if (typeof window.pet.onGameCalendarUpdate === 'function') {
    window.pet.onGameCalendarUpdate(renderGameCalPreview);
  }
  if (typeof window.pet.onGameCalendarAlert === 'function') {
    window.pet.onGameCalendarAlert((payload) => {
      if (!payload || !payload.text) return;
      if (payload.speak) {
        speakChatReply(payload.text);
      } else {
        showSpeechBubble(payload.text);
      }
    });
  }
})();

(function initMailParcelUi() {
  const trackInp = document.getElementById('pkgTrackInput');
  const carrierSel = document.getElementById('pkgCarrierSelect');
  const nameInp = document.getElementById('pkgNameInput');
  const addBtn = document.getElementById('pkgAddBtn');
  const refreshBtn = document.getElementById('pkgRefreshBtn');
  const photoInp = document.getElementById('pkgPhotoInput');
  const photoBtn = document.getElementById('pkgPhotoBtn');
  const pkgHint = document.getElementById('pkgStatusHint');
  const pkgList = document.getElementById('pkgItemList');

  const aliasInp = document.getElementById('mpAliasInput');
  const emailInp = document.getElementById('mpEmailInput');
  const appPwInp = document.getElementById('mpAppPwInput');
  const acctListEl = document.getElementById('mpAccountList');
  const saveBtn = document.getElementById('mpSaveBtn');
  const testBtn = document.getElementById('mpTestBtn');
  const scanBtn = document.getElementById('mpScanBtn');
  const voiceSw = document.getElementById('mpVoiceSwitch');
  const gmailStateEl = document.getElementById('mpGmailState');
  const mailHint = document.getElementById('mpMailHint');
  const planBox = document.getElementById('mpPlanBox');
  const planText = document.getElementById('mpPlanText');
  const planSnapBtn = document.getElementById('mpPlanSnapBtn');
  const planSnapBox = document.getElementById('mpPlanSnapBox');
  const confirmArchiveBtn = document.getElementById('mpConfirmArchiveBtn');
  const cancelArchiveBtn = document.getElementById('mpCancelArchiveBtn');

  if (!pkgList || !window.pet || typeof window.pet.getMailParcel !== 'function') return;

  let activePlanId = '';

  function renderSnap(snap) {
    if (!snap || typeof snap !== 'object') return;
    const cfg = snap.config || {};
    const accts = Array.isArray(cfg.gmailAccounts) ? cfg.gmailAccounts : [];
    if (gmailStateEl) {
      gmailStateEl.textContent = accts.length
        ? `✅ 已绑定 ${accts.length} 个邮箱`
        : '未配置';
    }
    if (acctListEl) {
      acctListEl.innerHTML = '';
      for (const a of accts) {
        const row = document.createElement('div');
        row.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:6px;padding:4px 7px;border-radius:7px;background:rgba(255,255,255,.8);border:1px solid rgba(158,137,169,.25);font-size:11px;color:#3a2f46';
        const info = document.createElement('div');
        info.style.cssText = 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1';
        info.textContent = `📧 ${a.alias || '邮箱'} · ${a.email}（${a.maskedPassword || '****'}）`;
        const btns = document.createElement('div');
        btns.style.cssText = 'display:flex;gap:4px';
        const mkB = (lbl, fn) => {
          const b = document.createElement('button');
          b.type = 'button'; b.className = 'fan-preset'; b.style.cssText = 'padding:1px 6px;font-size:10px';
          b.textContent = lbl; b.addEventListener('click', fn); return b;
        };
        btns.appendChild(mkB('测试', async () => {
          if (mailHint) mailHint.textContent = `正在测试 ${a.email}…`;
          const r = await window.pet.testGmailConnection(a.email);
          if (mailHint) mailHint.textContent = (r && r.ok) ? `✅ ${a.email} 连接成功（近7天 ${r.recentCount} 封）` : `⚠️ ${a.email} 失败：${(r && r.error) || ''}`;
        }));
        btns.appendChild(mkB('移除', async () => {
          await window.pet.removeGmailAccount(a.email);
          renderSnap(await window.pet.getMailParcel());
        }));
        row.appendChild(info);
        row.appendChild(btns);
        acctListEl.appendChild(row);
      }
    }
    if (voiceSw) {
      const on = cfg.voiceOnNewAuto !== false || cfg.voiceOnDuplicate !== false || cfg.voiceOnDelivery !== false;
      voiceSw.setAttribute('aria-checked', on ? 'true' : 'false');
    }

    const parcels = Array.isArray(snap.parcels) ? snap.parcels : [];
    pkgList.innerHTML = '';
    if (!parcels.length) {
      const empty = document.createElement('div');
      empty.style.cssText = 'font-size:11px;color:#8a7b96;padding:4px 0';
      empty.textContent = '暂无在途快递。可手动输入单号，或配置 Gmail 自动抓发货邮件～';
      pkgList.appendChild(empty);
      return;
    }

    for (const p of parcels) {
      const card = document.createElement('div');
      card.style.cssText = 'padding:7px 9px;border-radius:9px;background:' + (p.done ? 'rgba(241,245,249,.7)' : 'rgba(255,255,255,.84)') + ';border:1px solid rgba(158,137,169,.28);display:flex;flex-direction:column;gap:3px';

      const top = document.createElement('div');
      top.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:6px';
      const title = document.createElement('div');
      title.style.cssText = 'font-size:11.5px;font-weight:600;color:#3a2f46;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1';
      title.textContent = (p.source === 'gmail_auto' ? '✉️ ' : '✍️ ') + (p.itemName || p.trackingNo);
      const badge = document.createElement('span');
      const stBg = p.done || p.status === 'delivered' ? '#dcfce7' : p.status === 'out_for_delivery' ? '#fef3c7' : p.status === 'exception' ? '#fee2e2' : '#e0e7ff';
      const stFg = p.done || p.status === 'delivered' ? '#166534' : p.status === 'out_for_delivery' ? '#92400e' : p.status === 'exception' ? '#991b1b' : '#3730a3';
      badge.style.cssText = 'font-size:10px;font-weight:600;padding:1px 6px;border-radius:999px;white-space:nowrap;background:' + stBg + ';color:' + stFg;
      badge.textContent = p.done ? '已签收' : (p.statusLabel || '待更新');
      top.appendChild(title);
      top.appendChild(badge);
      card.appendChild(top);

      const meta = document.createElement('div');
      meta.style.cssText = 'font-size:10.8px;color:#5b4a67';
      meta.textContent = '发出方：' + (p.senderName || '未标注') + ' ｜ ' + (p.carrierLabel || p.carrier) + ' · ' + p.trackingNo + (p.etaDate ? ' ｜ 预计 ' + p.etaDate + (p.etaWindow ? ' ' + p.etaWindow : '') : '');
      card.appendChild(meta);

      if (p.cargoSummary) {
        const cargoEl = document.createElement('div');
        cargoEl.style.cssText = 'font-size:10.8px;color:#1e293b;background:rgba(241,245,249,.85);padding:3px 6px;border-radius:6px';
        cargoEl.textContent = '📦 货物摘要：' + p.cargoSummary;
        card.appendChild(cargoEl);
      }

      if (p.statusText) {
        const stLine = document.createElement('div');
        stLine.style.cssText = 'font-size:10.8px;color:#475569';
        stLine.textContent = '物流：' + p.statusText;
        card.appendChild(stLine);
      }
      if (p.dropLocation) {
        const locLine = document.createElement('div');
        locLine.style.cssText = 'font-size:10.8px;color:#1d4ed8;font-weight:600';
        locLine.textContent = p.dropLocation;
        card.appendChild(locLine);
      }

      const acts = document.createElement('div');
      acts.style.cssText = 'display:flex;gap:5px;flex-wrap:wrap;margin-top:2px';
      const mkBtn = (label, fn) => {
        const b = document.createElement('button');
        b.type = 'button'; b.className = 'fan-preset'; b.style.cssText = 'padding:2px 7px;font-size:10.5px';
        b.textContent = label; b.addEventListener('click', fn); return b;
      };
      acts.appendChild(mkBtn('查官网', () => window.pet.openPriceWatchUrl(p.trackUrl)));
      if (p.gmailUid || p.gmailSnippet || p.gmailSubject) {
        const snapDiv = document.createElement('div');
        snapDiv.hidden = true;
        snapDiv.style.cssText = 'margin-top:4px;padding:5px 7px;border-radius:7px;background:#f8fafc;border:1px solid #cbd5e1;font-size:10.5px;color:#334155;white-space:pre-line;max-height:150px;overflow-y:auto';
        acts.appendChild(mkBtn('📄邮件快照', async () => {
          if (!snapDiv.hidden) { snapDiv.hidden = true; return; }
          snapDiv.hidden = false;
          snapDiv.textContent = '正在读取原邮件快照…';
          const sr = await window.pet.getParcelEmailSnapshot(p.id);
          snapDiv.textContent = (sr && sr.ok) ? sr.text : ('⚠️ ' + ((sr && sr.error) || '暂无邮件快照'));
        }));
        card.appendChild(acts);
        card.appendChild(snapDiv);
      } else {
        card.appendChild(acts);
      }
      if (!p.done) {
        acts.appendChild(mkBtn('刷新', async () => {
          if (pkgHint) pkgHint.textContent = '正在查 ' + p.trackingNo + '…';
          const r = await window.pet.refreshParcel(p.id);
          if (pkgHint) pkgHint.textContent = (r && r.ok) ? ('最新：' + r.parcel.statusText) : ('提示：' + ((r && r.reason) || '暂无法自动抓取，可点查官网'));
          renderSnap(await window.pet.getMailParcel());
        }));
        if (p.etaDate && !p.calendarSynced) {
          acts.appendChild(mkBtn('📅写日历', async () => {
            const r = await window.pet.syncParcelToCalendar(p.id);
            if (pkgHint) pkgHint.textContent = (r && r.ok) ? '✅ 已写入 iCloud 日历！' : ('写日历失败：' + ((r && r.error) || '未知'));
            renderSnap(await window.pet.getMailParcel());
          }));
        }
        acts.appendChild(mkBtn('✅签收', async () => {
          await window.pet.markParcelDone({ id: p.id, done: true });
          renderSnap(await window.pet.getMailParcel());
        }));
      }
      acts.appendChild(mkBtn('删除', async () => {
        await window.pet.removeParcel(p.id);
        renderSnap(await window.pet.getMailParcel());
      }));
      pkgList.appendChild(card);
    }
  }

  window.pet.getMailParcel().then(renderSnap).catch(() => {});
  if (typeof window.pet.onMailParcelUpdate === 'function') window.pet.onMailParcelUpdate(renderSnap);

  if (addBtn && trackInp) addBtn.addEventListener('click', async () => {
    const no = (trackInp.value || '').trim();
    if (!no) { if (pkgHint) pkgHint.textContent = '请先输入快递单号'; return; }
    if (pkgHint) pkgHint.textContent = '正在核验单号并查询物流…';
    const r = await window.pet.addParcel({
      trackingNo: no,
      carrier: carrierSel ? carrierSel.value : 'auto',
      itemName: nameInp ? nameInp.value.trim() : '',
    });
    if (!r || !r.ok) {
      if (pkgHint) pkgHint.textContent = '⚠️ ' + ((r && r.error) || '录入失败');
      return;
    }
    trackInp.value = '';
    if (nameInp) nameInp.value = '';
    if (pkgHint) {
      pkgHint.textContent = r.duplicate
        ? ('💡 该单号已存在（已自动去重合并并触发语音提醒）')
        : ('✅ 已加入追踪：' + r.parcel.carrierLabel + ' ' + r.parcel.trackingNo);
    }
    renderSnap(await window.pet.getMailParcel());
  });

  if (refreshBtn) refreshBtn.addEventListener('click', async () => {
    if (pkgHint) pkgHint.textContent = '正在刷新全部在途快递…';
    const r = await window.pet.refreshParcel('');
    if (pkgHint) pkgHint.textContent = '刷新完成（共 ' + ((r && r.count) || 0) + ' 件在途）';
    renderSnap(await window.pet.getMailParcel());
  });

  if (photoBtn && photoInp) {
    photoBtn.addEventListener('click', () => photoInp.click());
    photoInp.addEventListener('change', async () => {
      const f = photoInp.files && photoInp.files[0];
      if (!f) return;
      if (pkgHint) pkgHint.textContent = '📸 正在调用视觉模型分析快递放置位置…';
      const reader = new FileReader();
      reader.onload = async () => {
        const res = await window.pet.locateDeliveryPhoto({
          base64: String(reader.result || ''),
          mime: f.type || 'image/jpeg',
        });
        if (res && res.ok) {
          if (pkgHint) pkgHint.textContent = res.locLine;
          renderSnap(await window.pet.getMailParcel());
        } else {
          if (pkgHint) pkgHint.textContent = '⚠️ 识图失败：' + ((res && res.error) || '请重试');
        }
        photoInp.value = '';
      };
      reader.readAsDataURL(f);
    });
  }

  if (saveBtn) saveBtn.addEventListener('click', async () => {
    const em = emailInp ? emailInp.value.trim() : '';
    const pw = appPwInp ? appPwInp.value.trim() : '';
    const al = aliasInp ? aliasInp.value.trim() : '';
    if (!em) { if (mailHint) mailHint.textContent = '请填写 Gmail 邮箱地址'; return; }
    const res = await window.pet.addGmailAccount({ email: em, appPassword: pw, alias: al });
    if (!res || !res.ok) {
      if (mailHint) mailHint.textContent = '⚠️ ' + ((res && res.error) || '保存失败');
      return;
    }
    if (aliasInp) aliasInp.value = '';
    if (emailInp) emailInp.value = '';
    if (appPwInp) appPwInp.value = '';
    if (mailHint) mailHint.textContent = `✅ 已${res.updated ? '更新' : '添加'} ${res.account.email}（当前共绑定 ${res.total} 个邮箱，密码已掩码保护）`;
    renderSnap(await window.pet.getMailParcel());
  });

  if (testBtn) testBtn.addEventListener('click', async () => {
    if (mailHint) mailHint.textContent = '正在测试全部已绑定 Gmail 连接…';
    const r = await window.pet.testGmailConnection('');
    if (r && Array.isArray(r.results)) {
      if (mailHint) mailHint.textContent = r.results.map((x) => x.ok ? `✅ ${x.alias || x.email}（近7天 ${x.recentCount} 封）` : `⚠️ ${x.email}：${x.error}`).join('\n');
    } else if (mailHint) {
      mailHint.textContent = (r && r.ok) ? `✅ 连接成功（近7天 ${r.recentCount} 封）` : `⚠️ 连接失败：${(r && r.error) || ''}`;
    }
  });

  if (scanBtn) scanBtn.addEventListener('click', async () => {
    if (mailHint) mailHint.textContent = '✉️ 正在巡检 Gmail、提取快递单号与生成归档预览…';
    const r = await window.pet.scanGmailInbox({ days: 10, maxMessages: 25, createArchivePlan: true, emitAlerts: true });
    if (!r || !r.ok) {
      if (mailHint) mailHint.textContent = '⚠️ ' + ((r && r.error) || '巡检失败');
      return;
    }
    if (mailHint) mailHint.textContent = `已扫描 ${r.scanned} 封邮件，新抓快递 ${(r.newParcels || []).length} 件`;
    if (r.planId && planBox && planText) {
      activePlanId = r.planId;
      const byLbl = {};
      for (const it of (r.planItems || [])) {
        const k = it.label || '⭐ 留收件箱加星';
        byLbl[k] = (byLbl[k] || 0) + 1;
      }
      planText.textContent = '🗂 建议归档预览（安全移动，绝不删除）：\n' + Object.entries(byLbl).map(([k, v]) => `• ${k}：${v} 封`).join('\n');
      planBox.hidden = false;
    } else if (planBox) {
      planBox.hidden = true;
    }
    renderSnap(await window.pet.getMailParcel());
  });

  if (planSnapBtn && planSnapBox) planSnapBtn.addEventListener('click', async () => {
    if (!activePlanId) return;
    if (!planSnapBox.hidden) { planSnapBox.hidden = true; return; }
    const sr = await window.pet.getMailPlanSnapshot(activePlanId);
    planSnapBox.textContent = (sr && sr.ok) ? sr.text : ('⚠️ ' + ((sr && sr.error) || '暂无快照'));
    planSnapBox.hidden = false;
  });

  if (confirmArchiveBtn) confirmArchiveBtn.addEventListener('click', async () => {
    if (!activePlanId) return;
    if (mailHint) mailHint.textContent = '正在执行分类归档移动…';
    const r = await window.pet.executeMailArchive(activePlanId);
    activePlanId = '';
    if (planBox) planBox.hidden = true;
    if (planSnapBox) planSnapBox.hidden = true;
    if (mailHint) mailHint.textContent = (r && r.ok) ? ('✅ 归档完成！\n' + (r.details || []).join('\n')) : ('⚠️ 归档失败：' + ((r && r.error) || ''));
  });

  if (cancelArchiveBtn) cancelArchiveBtn.addEventListener('click', async () => {
    if (activePlanId) await window.pet.cancelMailArchive(activePlanId);
    activePlanId = '';
    if (planBox) planBox.hidden = true;
    if (planSnapBox) planSnapBox.hidden = true;
    if (mailHint) mailHint.textContent = '已取消本次归档预览，邮件保持原样。';
  });

  if (voiceSw) voiceSw.addEventListener('click', async () => {
    const next = voiceSw.getAttribute('aria-checked') !== 'true';
    const snap = await window.pet.saveMailParcelConfig({
      voiceOnNewAuto: next,
      voiceOnDuplicate: next,
      voiceOnDelivery: next,
    });
    renderSnap(snap);
  });
})();
