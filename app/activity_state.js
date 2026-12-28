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
// 前台软件活动的纯状态逻辑。这里不读取窗口内容，也不依赖 Electron；
// 采集器只提供进程名、空闲秒数和是否全屏，模块负责隐私掩码与短期轨迹。
'use strict';

const MAX_RECENT = 6;
const RECENT_TTL_MS = 30 * 60 * 1000;
const STALE_AFTER_MS = 15_000;
const DEFAULT_IDLE_SEC = 5 * 60;

const PRIVATE_RE = /(1password|bitwarden|keepass|lastpass|dashlane|keeper|nordpass|password|credential|authenticator|bank|banking|证券|网银|支付宝|alipay|metamask|coinbase|binance|okx|kucoin)/i;

const RULES = [
  { id: 'dsh', category: 'development', label: 'DeepSeek Harness', re: /^deepseek harness$/i },
  { id: 'antigravity', category: 'development', label: 'Antigravity', re: /^(antigravity|agy)$/i },
  { id: 'chatgpt', category: 'chat', label: 'ChatGPT', re: /^(chatgpt|codex)$/i },
  { id: 'vscode', category: 'development', label: 'VS Code', re: /^(code|code - insiders|visual studio code)$/i },
  { id: 'cursor', category: 'development', label: 'Cursor', re: /^cursor$/i },
  { id: 'terminal', category: 'development', label: '终端', re: /^(windowsterminal|wt|powershell|pwsh|cmd|conhost)$/i },
  { id: 'browser', category: 'browser', label: '浏览器', re: /^(chrome|msedge|firefox|brave|opera|vivaldi|arc)$/i },
  { id: 'wechat', category: 'chat', label: '微信', re: /^(wechat|weixin|wechatappex)$/i },
  { id: 'qq', category: 'chat', label: 'QQ', re: /^(qq|tim)$/i },
  { id: 'discord', category: 'chat', label: 'Discord', re: /^discord$/i },
  { id: 'telegram', category: 'chat', label: 'Telegram', re: /^telegram$/i },
  { id: 'slack', category: 'chat', label: 'Slack', re: /^slack$/i },
  { id: 'teams', category: 'chat', label: 'Microsoft Teams', re: /^(ms-teams|teams)$/i },
  { id: 'feishu', category: 'chat', label: '飞书', re: /^(feishu|lark)$/i },
  { id: 'office', category: 'work', label: '办公软件', re: /^(winword|excel|powerpnt|wps|et|wpp|acrobat|acrord32|notion)$/i },
  { id: 'files', category: 'work', label: '文件管理器', re: /^explorer$/i },
  { id: 'steam', category: 'game', label: 'Steam', re: /^steam$/i },
  { id: 'game', category: 'game', label: '游戏平台', re: /^(epicgameslauncher|battle\.net|wegame|riotclient)$/i },
  { id: 'media', category: 'media', label: '影音播放器', re: /^(vlc|mpv|potplayermini64|potplayermini|musicbee|foobar2000)$/i },
];

function finite(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function safeProcessName(value) {
  let text = String(value || '').replace(/\0/g, '').trim();
  if (!text) return '';
  text = text.split(/[\\/]/).pop() || text;
  text = text.replace(/\.exe$/i, '');
  text = text.replace(/[\u0000-\u001f\u007f]/g, ' ');
  text = text.replace(/\s+/g, ' ').trim();
  return text.slice(0, 64);
}

function publicApp(value) {
  if (!value) return null;
  return {
    id: value.id,
    label: value.label,
    category: value.category,
    private: value.private === true,
    fullscreen: value.fullscreen === true,
  };
}

/**
 * 将 OS 进程名变成可展示的软件身份。未知软件保留清洗后的进程名给用户看，
 * 但传给陪伴会话时会收敛成 unknown/immersive，避免任意可执行名进入模型提示词。
 *
 * @param {string} processName
 * @param {{isSelf?: boolean, fullscreen?: boolean}} [options]
 * @returns {{id:string,label:string,category:string,private:boolean,fullscreen:boolean}}
 */
function appForProcess(processName, options = {}) {
  const name = safeProcessName(processName);
  const fullscreen = options.fullscreen === true;
  if (!name) {
    return {
      id: 'unknown',
      label: '未知软件',
      category: fullscreen ? 'immersive' : 'other',
      private: false,
      fullscreen,
    };
  }
  if (options.isSelf === true) {
    return {
      id: 'fishpet',
      label: '大肥鱼',
      category: 'companion',
      private: false,
      fullscreen,
    };
  }
  if (PRIVATE_RE.test(name)) {
    return {
      id: 'private',
      label: '私密软件',
      category: 'private',
      private: true,
      fullscreen,
    };
  }
  for (const rule of RULES) {
    if (!rule.re.test(name)) continue;
    return {
      id: rule.id,
      label: rule.label,
      category: rule.category,
      private: false,
      fullscreen,
    };
  }
  if (fullscreen) {
    return {
      id: 'immersive',
      label: '全屏软件',
      category: 'immersive',
      private: false,
      fullscreen: true,
    };
  }
  return {
    id: 'unknown',
    label: name.slice(0, 40),
    category: 'other',
    private: false,
    fullscreen: false,
  };
}

function durationSec(startedAt, now) {
  if (!startedAt || now < startedAt) return 0;
  return Math.max(0, Math.floor((now - startedAt) / 1000));
}

/**
 * 维护当前软件、停留时长和最近切换。所有轨迹只在内存里。
 *
 * @param {{clock?: () => number, idleThresholdSec?: number}} [options]
 */
function createActivityTracker(options = {}) {
  const clock = typeof options.clock === 'function' ? options.clock : Date.now;
  const idleThresholdSec = Math.max(
    30,
    finite(options.idleThresholdSec) ?? DEFAULT_IDLE_SEC,
  );
  let enabled = options.enabled !== false;
  let available = false;
  let state = enabled ? 'starting' : 'paused';
  let current = null;
  let lastApp = null;
  let companionActive = false;
  let startedAt = 0;
  let sampledAt = 0;
  let idleSec = 0;
  let errorCode = '';
  let recent = [];

  function pruneRecent(now) {
    recent = recent
      .filter((item) => now - item.endedAt <= RECENT_TTL_MS)
      .slice(-MAX_RECENT);
  }

  function finishCurrent(now) {
    if (!current) return;
    recent.push({
      ...publicApp(current),
      durationSec: durationSec(startedAt, now),
      endedAt: now,
    });
    recent = recent.slice(-MAX_RECENT);
    lastApp = current;
    current = null;
    startedAt = 0;
  }

  function ingest(probe = {}, at = Number(clock())) {
    if (!enabled) return snapshot(at);
    const now = finite(at) ?? Number(clock());
    const rawName = String(probe.processName || '').trim();
    const locked = probe.locked === true
      || /^(lockapp|logonui)$/i.test(rawName);
    available = true;
    sampledAt = now;
    idleSec = Math.max(0, Math.floor(finite(probe.idleSec) ?? 0));
    errorCode = '';

    if (locked) {
      if (current) finishCurrent(now);
      companionActive = false;
      state = 'locked';
      pruneRecent(now);
      return snapshot(now);
    }

    if (!rawName) {
      if (current) finishCurrent(now);
      companionActive = false;
      state = 'unknown';
      pruneRecent(now);
      return snapshot(now);
    }

    const next = appForProcess(rawName, {
      isSelf: probe.isSelf === true,
      fullscreen: probe.fullscreen === true,
    });
    // 主人打开 FishPet 时，真正有用的是他刚从哪个软件过来。把陪聊天窗口
    // 当成切换终点会覆盖掉这条事实，所以单独记录“正在和她说话”，并把
    // 上一个外部软件保留给聊天上下文。
    if (next.id === 'fishpet') {
      if (current) finishCurrent(now);
      companionActive = true;
      state = idleSec >= idleThresholdSec ? 'idle' : 'active';
      pruneRecent(now);
      return snapshot(now);
    }
    companionActive = false;
    if (!current || current.id !== next.id || current.label !== next.label) {
      if (current) finishCurrent(now);
      current = next;
      startedAt = now;
    } else {
      current = { ...current, fullscreen: next.fullscreen };
    }
    lastApp = current;
    state = idleSec >= idleThresholdSec ? 'idle' : 'active';
    pruneRecent(now);
    return snapshot(now);
  }

  function snapshot(at = Number(clock())) {
    const now = finite(at) ?? Number(clock());
    pruneRecent(now);
    return {
      schemaVersion: 1,
      enabled,
      available,
      stale: !available || !sampledAt || now - sampledAt > STALE_AFTER_MS,
      state: enabled ? state : 'paused',
      app: current ? publicApp(current) : null,
      lastApp: lastApp ? publicApp(lastApp) : null,
      companionActive,
      durationSec: current ? durationSec(startedAt, now) : 0,
      idleSec,
      sampledAt,
      errorCode,
      recent: recent.map((item) => ({ ...item })),
    };
  }

  function setEnabled(value, at = Number(clock())) {
    enabled = value !== false;
    if (!enabled) {
      if (current) finishCurrent(finite(at) ?? Number(clock()));
      companionActive = false;
      state = 'paused';
      available = false;
      errorCode = '';
      return snapshot(at);
    }
    state = 'starting';
    companionActive = false;
    available = false;
    sampledAt = 0;
    errorCode = '';
    return snapshot(at);
  }

  function fail(code, at = Number(clock())) {
    available = false;
    state = enabled ? 'unavailable' : 'paused';
    errorCode = String(code || 'probe-unavailable').slice(0, 80);
    return snapshot(at);
  }

  function clear(at = Number(clock())) {
    const now = finite(at) ?? Number(clock());
    recent = [];
    if (current) startedAt = now;
    return snapshot(now);
  }

  return {
    ingest,
    snapshot,
    setEnabled,
    fail,
    clear,
    get enabled() {
      return enabled;
    },
  };
}

function toAgentActivity(input) {
  if (!input || typeof input !== 'object') return null;
  if (input.enabled === false || input.available === false || input.stale === true) return null;
  const state = input.state === 'locked'
    ? 'locked'
    : input.state === 'idle'
      ? 'idle'
      : input.state === 'active'
        ? 'active'
        : '';
  if (!state) return null;
  let app = null;
  let sourceApp = input.app;
  let sourceDuration = input.durationSec;
  if (state !== 'locked' && !sourceApp && input.companionActive === true && input.lastApp) {
    sourceApp = input.lastApp;
    const matching = Array.isArray(input.recent)
      ? [...input.recent].reverse().find((item) => item && item.id === input.lastApp.id)
      : null;
    sourceDuration = matching ? matching.durationSec : 0;
  }
  if (state !== 'locked' && sourceApp && typeof sourceApp === 'object') {
    let id = String(sourceApp.id || '').toLowerCase();
    if (sourceApp.private === true || id === 'private') id = 'private';
    else if (!RULES.some((rule) => rule.id === id) && id !== 'fishpet') id = 'unknown';
    app = { id };
  }
  if (state === 'active' && !app) return null;
  return {
    schemaVersion: 1,
    sampledAt: Math.floor(finite(input.sampledAt) ?? 0),
    enabled: true,
    available: true,
    stale: false,
    state,
    app,
    durationSec: Math.max(0, Math.floor(finite(sourceDuration) ?? 0)),
    idleSec: Math.max(0, Math.floor(finite(input.idleSec) ?? 0)),
  };
}

module.exports = {
  MAX_RECENT,
  RECENT_TTL_MS,
  STALE_AFTER_MS,
  DEFAULT_IDLE_SEC,
  appForProcess,
  createActivityTracker,
  safeProcessName,
  toAgentActivity,
};
