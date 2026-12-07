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

// DSH 小肥鱼 ↔ 本机 DSH 桥接插件（fishpet-bridge）的唯一通道。
// 只用 node 内置模块，零 npm 依赖。所有对外的 async 方法都 resolve 成结构化结果，
// 绝不把异常抛到 Electron IPC 边界之外。
'use strict';

const http = require('node:http');
const https = require('node:https');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { URL } = require('node:url');

const DEFAULT_ENDPOINT = 'http://127.0.0.1:48720';
const DISCOVERY_DIR_NAME = 'fishpet-bridge';
const DISCOVERY_FILE_NAME = 'bridge.json';
const DEFAULT_TOKEN_FILE = 'token';

const BACKOFF_BASE_MS = 500;
const BACKOFF_MAX_MS = 10000;
const BACKOFF_FLOOR_MS = 100;

const REQUEST_TIMEOUT_MS = 8000;   // send/chat：立即返回的接口，8s 足够
const STATUS_TIMEOUT_MS = 2500;
const QUERY_TIMEOUT_MS = 20000;   // /api/sessions 首次要读全部标题，真机实测 ~6s
const MAX_BODY_BYTES = 8 * 1024 * 1024;
const MAX_TEXT_CHARS = 8000;
const CHANNELS = Object.freeze(['chat', 'work']);

// ---------------------------------------------------------------------------
// 基础工具
// ---------------------------------------------------------------------------

function normalizeEndpoint(value) {
  const raw = String(value || DEFAULT_ENDPOINT).trim();
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Error('invalid agent bridge endpoint');
  }
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw new Error('agent bridge must use http or https');
  }
  const host = url.hostname.toLowerCase();
  if (!['127.0.0.1', 'localhost', '::1', '[::1]'].includes(host)) {
    throw new Error('agent bridge must bind to the local machine');
  }
  url.pathname = url.pathname.replace(/\/+$/, '');
  url.search = '';
  url.hash = '';
  return url;
}

function endpointText(url) {
  if (!url) return '';
  return (url.origin + url.pathname).replace(/\/+$/, '');
}

function joinPath(basePath, suffix) {
  const left = String(basePath || '').replace(/\/+$/, '');
  const right = '/' + String(suffix || '').replace(/^\/+/, '');
  return (left + right).replace(/\/{2,}/g, '/') || '/';
}

function dshHomeDir(env) {
  const source = env || process.env || {};
  const configured = String(source.DSH_HOME || '').trim();
  if (configured) return configured;
  return path.join(os.homedir(), '.dsh');
}

// 进程探活：进程存在但属于别人时 kill(pid, 0) 会抛 EPERM，那也算活着。
function isPidAlive(pid) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0) return false;
  try {
    process.kill(n, 0);
    return true;
  } catch (error) {
    if (error && error.code === 'EPERM') return true;
    return false;
  }
}

function createRequestId() {
  try {
    if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  } catch (e) {}
  return 'req-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
}

function normalizeChannel(value) {
  const channel = String(value || '').trim().toLowerCase();
  return CHANNELS.includes(channel) ? channel : 'work';
}

function errorCode(error) {
  if (!error) return 'unknown-error';
  const code = String(error.code || '');
  if (code === 'ECONNREFUSED' || code === 'ENOTFOUND' || code === 'EHOSTUNREACH') return 'unreachable';
  if (code === 'ETIMEDOUT' || code === 'ESOCKETTIMEDOUT') return 'timeout';
  if (code === 'ECONNRESET' || code === 'EPIPE') return 'connection-reset';
  if (code === 'EACCES') return 'denied';
  if (code === 'ABORT_ERR') return 'aborted';
  return code ? code.toLowerCase() : 'request-failed';
}

// ---------------------------------------------------------------------------
// 发现文件（$DSH_HOME/fishpet-bridge/bridge.json + token）
// ---------------------------------------------------------------------------

function readBridgeDiscovery(options = {}) {
  const home = options.dshHome || dshHomeDir(options.env);
  const dir = path.join(home, DISCOVERY_DIR_NAME);
  const bridgePath = path.join(dir, DISCOVERY_FILE_NAME);

  let raw;
  try {
    raw = fs.readFileSync(bridgePath, 'utf8');
  } catch (error) {
    return { ok: false, error: 'no-bridge', dir };
  }

  let meta;
  try {
    meta = JSON.parse(raw);
  } catch (error) {
    return { ok: false, error: 'bad-bridge-json', dir };
  }
  if (!meta || typeof meta !== 'object') {
    return { ok: false, error: 'bad-bridge-json', dir };
  }

  const port = Number(meta.port);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    return { ok: false, error: 'bad-bridge-port', dir };
  }

  const pid = Number(meta.pid);
  const pidCheck = typeof options.isPidAlive === 'function' ? options.isPidAlive : isPidAlive;
  if (Number.isInteger(pid) && pid > 0 && !pidCheck(pid)) {
    return { ok: false, error: 'stale-bridge', dir, pid };
  }

  const host = String(meta.host || '127.0.0.1').trim() || '127.0.0.1';
  const hostLower = host.toLowerCase();
  let endpointTextValue;
  if (hostLower === 'localhost') endpointTextValue = `http://localhost:${port}`;
  else if (hostLower === '::1' || hostLower === '[::1]') endpointTextValue = `http://[::1]:${port}`;
  else endpointTextValue = `http://127.0.0.1:${port}`;
  let endpoint;
  try {
    endpoint = normalizeEndpoint(endpointTextValue);
  } catch (error) {
    return { ok: false, error: 'bad-bridge-host', dir };
  }

  const tokenFile = path.basename(String(meta.tokenFile || DEFAULT_TOKEN_FILE));
  let token = '';
  try {
    token = fs.readFileSync(path.join(dir, tokenFile), 'utf8').trim();
  } catch (error) {
    return { ok: false, error: 'no-token', dir };
  }
  if (!token) {
    return { ok: false, error: 'empty-token', dir };
  }

  return {
    ok: true,
    source: 'discovery',
    dir,
    endpoint,
    endpointText: endpointText(endpoint),
    token,
    pid: Number.isInteger(pid) && pid > 0 ? pid : null,
    dshVersion: typeof meta.dshVersion === 'string' ? meta.dshVersion : '',
  };
}

// ---------------------------------------------------------------------------
// SSE 行解析：按空行切帧，支持 \n、\r\n、\r，多行 data 拼接，注释心跳忽略
// ---------------------------------------------------------------------------

function findFrameBoundary(text) {
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '\n') {
      if (text[i + 1] === '\n') return { index: i, next: i + 2 };
    } else if (ch === '\r') {
      if (text[i + 1] === '\r') return { index: i, next: i + 2 };
      if (text[i + 1] === '\n') {
        if (text[i + 2] === '\n') return { index: i, next: i + 3 };
        if (text[i + 2] === '\r' && text[i + 3] === '\n') return { index: i, next: i + 4 };
      }
    }
  }
  return null;
}

function createSseParser(onFrame) {
  let buffer = '';
  const emit = typeof onFrame === 'function' ? onFrame : () => {};

  function dispatch(frameText) {
    const lines = frameText.split(/\r\n|\n|\r/);
    let event = '';
    let id = null;
    const dataLines = [];
    let sawField = false;

    for (const line of lines) {
      if (!line) continue;
      if (line.charCodeAt(0) === 58) continue; // ':' 开头的注释 / 心跳
      const colon = line.indexOf(':');
      let field;
      let value;
      if (colon === -1) {
        field = line;
        value = '';
      } else {
        field = line.slice(0, colon);
        value = line.slice(colon + 1);
        if (value.startsWith(' ')) value = value.slice(1);
      }
      sawField = true;
      if (field === 'data') dataLines.push(value);
      else if (field === 'event') event = value;
      else if (field === 'id') id = value;
    }

    if (!sawField) return;
    if (!dataLines.length && !event) return;
    emit({
      id: id == null ? '' : id,
      event: event || 'message',
      data: dataLines.join('\n'),
    });
  }

  return {
    push(chunk) {
      buffer += String(chunk == null ? '' : chunk);
      let boundary = findFrameBoundary(buffer);
      while (boundary) {
        const frameText = buffer.slice(0, boundary.index);
        buffer = buffer.slice(boundary.next);
        dispatch(frameText);
        boundary = findFrameBoundary(buffer);
      }
    },
    flush() {
      if (!buffer.trim()) {
        buffer = '';
        return;
      }
      const rest = buffer;
      buffer = '';
      dispatch(rest);
    },
    get pending() {
      return buffer;
    },
  };
}

function parseJson(text) {
  if (typeof text !== 'string' || !text) return null;
  try {
    return JSON.parse(text);
  } catch (e) {
    return null;
  }
}

function snapshotTurn(value) {
  const raw = value && typeof value === 'object' ? value.turn : value;
  const turn = Number(raw);
  return raw != null && Number.isFinite(turn) && turn >= 0 ? Math.floor(turn) : null;
}

// ---------------------------------------------------------------------------
// 重连退避：500 → 1000 → 2000 → 4000 → 8000 → 10000(封顶)，±50% 抖动
// ---------------------------------------------------------------------------

function nextBackoff(attempt, random = Math.random) {
  const n = Math.max(0, Math.floor(Number(attempt) || 0));
  const base = Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * Math.pow(2, Math.min(n, 10)));
  let roll = 0.5;
  if (typeof random === 'function') {
    const value = Number(random());
    if (Number.isFinite(value)) roll = Math.min(1, Math.max(0, value));
  }
  const delay = Math.round(base * (0.5 + roll));
  return Math.max(BACKOFF_FLOOR_MS, Math.min(BACKOFF_MAX_MS, delay));
}

// ---------------------------------------------------------------------------
// Transport
// ---------------------------------------------------------------------------

class AgentTransport {
  constructor(options = {}) {
    const opts = options && typeof options === 'object' ? options : {};
    this.options = opts;
    this.log = typeof opts.log === 'function' ? opts.log : () => {};
    this.random = typeof opts.random === 'function' ? opts.random : Math.random;
    this.setTimeoutFn = opts.timers && typeof opts.timers.setTimeout === 'function'
      ? opts.timers.setTimeout
      : setTimeout;
    this.clearTimeoutFn = opts.timers && typeof opts.timers.clearTimeout === 'function'
      ? opts.timers.clearTimeout
      : clearTimeout;
    this.dshHome = opts.dshHome || '';
    this.env = opts.env || process.env;
    this.pidCheck = typeof opts.isPidAlive === 'function' ? opts.isPidAlive : isPidAlive;

    // GLM direct mode: OpenAI-compatible chat, no DSH bridge required.
    this.glm = opts.glm && typeof opts.glm === 'object' ? opts.glm : null;
    this.glmHistory = [];
    this.glmStreams = new Set();
    this.glmTurn = 0;

    this.sendTimeoutMs = Math.max(1000, Number(opts.sendTimeoutMs) || REQUEST_TIMEOUT_MS);
    this.statusTimeoutMs = Math.max(500, Number(opts.statusTimeoutMs) || STATUS_TIMEOUT_MS);
    this.queryTimeoutMs = Math.max(500, Number(opts.queryTimeoutMs) || QUERY_TIMEOUT_MS);

    // 手动覆盖优先：只要给了 endpoint 或 token（或对应环境变量），就完全不读发现文件。
    const configuredEndpoint = opts.endpoint || this.env.DSH_PET_BRIDGE_URL || '';
    const configuredToken = opts.token || this.env.DSH_PET_BRIDGE_TOKEN || '';
    this.manual = false;
    this.manualEndpoint = null;
    this.manualEndpointText = DEFAULT_ENDPOINT;
    this.manualToken = String(configuredToken || '');
    this.configError = '';

    if (configuredEndpoint) {
      try {
        this.manualEndpoint = normalizeEndpoint(configuredEndpoint);
        this.manualEndpointText = endpointText(this.manualEndpoint);
        this.manual = true;
      } catch (error) {
        this.configError = (error && error.message) || 'invalid endpoint';
        this.log('agent endpoint rejected: ' + this.configError);
      }
    }
    if (this.manualToken) this.manual = true;
    if (this.manual && !this.manualEndpoint) {
      try {
        this.manualEndpoint = normalizeEndpoint(DEFAULT_ENDPOINT);
      } catch (e) {}
    }
    if (this.manual && !this.manualEndpointText) this.manualEndpointText = DEFAULT_ENDPOINT;
  }

  describe() {
    if (this.glm) {
      return {
        endpoint: this.glm.endpoint || 'glm',
        secured: Boolean(this.glm.apiKey),
        source: 'manual',
      };
    }
    const target = this.resolveTarget();
    return {
      endpoint: target.endpointText || this.manualEndpointText,
      secured: Boolean(target.token),
      source: target.source || (this.manual ? 'manual' : 'discovery'),
    };
  }

  // 每次请求都重新解析：插件每次启动会轮换 token，缓存住会 401。
  resolveTarget() {
    if (this.manual) {
      return {
        ok: true,
        source: 'manual',
        endpoint: this.manualEndpoint,
        endpointText: this.manualEndpointText,
        token: this.manualToken,
        pid: null,
      };
    }
    const found = readBridgeDiscovery({
      dshHome: this.dshHome || undefined,
      env: this.env,
      isPidAlive: this.pidCheck,
    });
    if (!found.ok) {
      return {
        ok: false,
        source: 'discovery',
        error: found.error,
        endpointText: this.manualEndpointText,
        token: '',
      };
    }
    return found;
  }

  nextBackoffFor(attempt) {
    return nextBackoff(attempt, this.random);
  }

  requestJson(target, method, pathname, body = null, timeoutMs = this.sendTimeoutMs) {
    return new Promise((resolve) => {
      let settled = false;
      const finish = (value) => {
        if (settled) return;
        settled = true;
        resolve(value);
      };

      if (!target || !target.ok || !target.endpoint) {
        finish({
          ok: false,
          status: 0,
          error: (target && target.error) || 'bridge-unavailable',
          value: null,
          endpoint: (target && target.endpointText) || this.manualEndpointText,
        });
        return;
      }

      let url;
      try {
        url = new URL(target.endpoint.toString());
        const suffix = String(pathname || '');
        const queryAt = suffix.indexOf('?');
        const pathPart = queryAt >= 0 ? suffix.slice(0, queryAt) : suffix;
        const queryPart = queryAt >= 0 ? suffix.slice(queryAt + 1) : '';
        url.pathname = joinPath(url.pathname, pathPart);
        url.search = queryPart ? new URLSearchParams(queryPart).toString() : '';
      } catch (error) {
        finish({ ok: false, status: 0, error: 'bad-endpoint', value: null, endpoint: target.endpointText });
        return;
      }

      let payload = null;
      try {
        payload = body == null ? null : Buffer.from(JSON.stringify(body), 'utf8');
      } catch (error) {
        finish({ ok: false, status: 0, error: 'bad-body', value: null, endpoint: target.endpointText });
        return;
      }

      const headers = { Accept: 'application/json' };
      if (payload) {
        headers['Content-Type'] = 'application/json; charset=utf-8';
        headers['Content-Length'] = String(payload.length);
      }
      if (target.token) headers.Authorization = 'Bearer ' + target.token;

      const transport = url.protocol === 'https:' ? https : http;
      let req;
      try {
        req = transport.request(url, { method, headers }, (res) => {
          const chunks = [];
          let size = 0;
          res.on('data', (chunk) => {
            size += chunk.length;
            if (size > MAX_BODY_BYTES) {
              try { req.destroy(); } catch (e) {}
              finish({ ok: false, status: res.statusCode || 0, error: 'response-too-large', value: null, endpoint: target.endpointText });
              return;
            }
            chunks.push(chunk);
          });
          res.on('end', () => {
            const text = Buffer.concat(chunks).toString('utf8');
            let value = null;
            if (text) {
              try {
                value = JSON.parse(text);
              } catch (error) {
                finish({ ok: false, status: res.statusCode || 0, error: 'bad-json', value: null, endpoint: target.endpointText });
                return;
              }
            }
            const status = res.statusCode || 0;
            if (status >= 400) {
              const described = value && typeof value === 'object'
                ? (value.error || value.message || '')
                : '';
              finish({
                ok: false,
                status,
                error: described ? String(described) : 'http-' + status,
                value: value && typeof value === 'object' ? value : null,
                endpoint: target.endpointText,
              });
              return;
            }
            finish({
              ok: true,
              status,
              value: value && typeof value === 'object' ? value : {},
              endpoint: target.endpointText,
            });
          });
          res.on('aborted', () => {
            finish({ ok: false, status: res.statusCode || 0, error: 'aborted', value: null, endpoint: target.endpointText });
          });
          res.on('error', (error) => {
            finish({ ok: false, status: res.statusCode || 0, error: errorCode(error), value: null, endpoint: target.endpointText });
          });
        });
      } catch (error) {
        finish({ ok: false, status: 0, error: errorCode(error), value: null, endpoint: target.endpointText });
        return;
      }

      req.setTimeout(timeoutMs, () => {
        try { req.destroy(); } catch (e) {}
        finish({ ok: false, status: 0, error: 'timeout', value: null, endpoint: target.endpointText });
      });
      req.on('error', (error) => {
        finish({ ok: false, status: 0, error: errorCode(error), value: null, endpoint: target.endpointText });
      });
      if (payload) req.write(payload);
      req.end();
    });
  }

  async status() {
    if (this.glm) return this.glmStatus();
    let target = this.resolveTarget();
    const base = {
      endpoint: target.endpointText || this.manualEndpointText,
      secured: Boolean(target.token),
      source: target.source || (this.manual ? 'manual' : 'discovery'),
    };
    if (this.configError) base.configError = this.configError;
    if (!target.ok) {
      return {
        ok: false,
        connected: false,
        dsh: false,
        binding: null,
        phase: 'offline',
        error: target.error || 'bridge-unavailable',
        ...base,
      };
    }
    let result = await this.requestJson(target, 'GET', '/api/status', null, this.statusTimeoutMs);
    // 401：插件重启会轮换 token，重读一次发现文件后重试一次；仍失败就报未连接，不再循环。
    if (!result.ok && result.status === 401) {
      const retried = this.resolveTarget();
      if (retried.ok) {
        target = retried;
        base.endpoint = retried.endpointText || base.endpoint;
        base.secured = Boolean(retried.token);
        base.source = retried.source || base.source;
        result = await this.requestJson(target, 'GET', '/api/status', null, this.statusTimeoutMs);
      }
    }
    if (!result.ok) {
      return {
        ok: false,
        connected: false,
        dsh: false,
        binding: null,
        phase: 'offline',
        error: result.status === 401 ? 'unauthorized' : result.error,
        ...base,
      };
    }
    const value = result.value || {};
    const rawBindings = value.bindings && typeof value.bindings === 'object'
      ? value.bindings
      : null;
    const bindings = rawBindings
      ? {
        chat: rawBindings.chat && typeof rawBindings.chat === 'object' ? rawBindings.chat : null,
        work: rawBindings.work && typeof rawBindings.work === 'object' ? rawBindings.work : null,
      }
      : null;
    const legacyBinding = value.binding && typeof value.binding === 'object' ? value.binding : null;
    return {
      ok: value.ok !== false,
      connected: value.connected !== false,
      dsh: value.dsh === true,
      dshVersion: typeof value.dshVersion === 'string' ? value.dshVersion : '',
      bridge: value.bridge && typeof value.bridge === 'object' ? value.bridge : null,
      binding: legacyBinding || (bindings && bindings.work) || null,
      bindings,
      phase: typeof value.phase === 'string' && value.phase
        ? value.phase
        : ((legacyBinding || (bindings && bindings.work)) ? 'idle' : 'unbound'),
      proactive: value.proactive && typeof value.proactive === 'object'
        ? value.proactive
        : null,
      screen: value.screen && typeof value.screen === 'object'
        ? value.screen
        : null,
      ...base,
    };
  }

  async sessions(payload = {}) {
    if (this.glm) return this.glmSessions();
    const channel = normalizeChannel(
      typeof payload === 'string' ? payload : payload && payload.channel
    );
    const target = this.resolveTarget();
    const base = { endpoint: target.endpointText || this.manualEndpointText };
    if (!target.ok) {
      return {
        ok: false,
        sessions: [],
        channel,
        error: target.error || 'bridge-unavailable',
        ...base,
      };
    }
    const result = await this.requestJson(
      target,
      'GET',
      '/api/sessions?channel=' + encodeURIComponent(channel),
      null,
      this.queryTimeoutMs
    );
    if (!result.ok) {
      return { ok: false, sessions: [], channel, error: result.error, ...base };
    }
    const list = Array.isArray(result.value.sessions) ? result.value.sessions : [];
    const rawBindings = result.value.bindings && typeof result.value.bindings === 'object'
      ? result.value.bindings
      : null;
    const bindings = rawBindings
      ? {
        chat: rawBindings.chat && typeof rawBindings.chat === 'object' ? rawBindings.chat : null,
        work: rawBindings.work && typeof rawBindings.work === 'object' ? rawBindings.work : null,
      }
      : null;
    const sessions = [];
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      const sessionId = String(item.sessionId || '');
      if (!sessionId) continue;
      sessions.push({
        sessionId,
        title: typeof item.title === 'string' ? item.title : '',
        shortLabel: typeof item.shortLabel === 'string' && item.shortLabel
          ? item.shortLabel
          : ('会话 ' + sessionId.slice(-6)),
        updatedAt: Number(item.updatedAt) || 0,
        running: item.running === true,
        blank: item.blank === true,
      });
    }
    return {
      ok: true,
      sessions,
      channel,
      binding: result.value.binding && typeof result.value.binding === 'object'
        ? result.value.binding
        : (bindings && bindings.work) || null,
      bindings,
      ...base,
    };
  }

  /**
   * 读取统一 DSH 插件提供的情绪看板快照。
   * 返回形状与看板静态页约定的 `{ ok, value }` 一致；失败时不伪造空状态。
   */
  async emotionDashboard() {
    const target = this.resolveTarget();
    const base = { endpoint: target.endpointText || this.manualEndpointText };
    if (!target.ok) {
      return { ok: false, value: null, error: target.error || 'bridge-unavailable', ...base };
    }
    const result = await this.requestJson(
      target,
      'GET',
      '/api/emotion/dashboard',
      null,
      this.queryTimeoutMs
    );
    if (!result.ok) {
      return {
        ok: false,
        value: null,
        error: result.error,
        status: result.status,
        ...base,
      };
    }
    const value = result.value && typeof result.value === 'object'
      ? result.value
      : null;
    if (!value || value.ok !== true || !value.value || typeof value.value !== 'object') {
      return {
        ok: false,
        value: null,
        error: (value && value.error) || 'bad-emotion-dashboard',
        status: result.status,
        ...base,
      };
    }
    return { ok: true, value: value.value, ...base };
  }

  /** 按需查看只属于陪伴会话；权限状态由 Host 持久化。 */
  async screen() {
    const target = this.resolveTarget();
    const base = { endpoint: target.endpointText || this.manualEndpointText };
    if (!target.ok) {
      return {
        ok: false,
        value: null,
        error: target.error || 'bridge-unavailable',
        ...base,
      };
    }
    const result = await this.requestJson(
      target,
      'GET',
      '/api/screen',
      null,
      this.statusTimeoutMs,
    );
    if (!result.ok) {
      return {
        ok: false,
        value: null,
        error: result.error,
        status: result.status,
        ...base,
      };
    }
    const value = result.value && typeof result.value === 'object'
      ? result.value.value
      : null;
    if (!value || typeof value !== 'object') {
      return {
        ok: false,
        value: null,
        error: (result.value && result.value.error) || 'bad-screen-status',
        status: result.status,
        ...base,
      };
    }
    return { ok: true, value, ...base };
  }

  async setScreen(enabled) {
    if (typeof enabled !== 'boolean') {
      return { ok: false, value: null, error: 'bad-screen-enabled' };
    }
    const target = this.resolveTarget();
    const base = { endpoint: target.endpointText || this.manualEndpointText };
    if (!target.ok) {
      return {
        ok: false,
        value: null,
        error: target.error || 'bridge-unavailable',
        ...base,
      };
    }
    const result = await this.requestJson(
      target,
      'POST',
      '/api/screen',
      { enabled },
      this.sendTimeoutMs,
    );
    if (!result.ok) {
      return {
        ok: false,
        value: result.value && typeof result.value === 'object'
          ? result.value.value || null
          : null,
        error: result.error,
        status: result.status,
        ...base,
      };
    }
    const value = result.value && typeof result.value === 'object'
      ? result.value.value
      : null;
    if (!value || typeof value !== 'object') {
      return {
        ok: false,
        value: null,
        error: (result.value && result.value.error) || 'bad-screen-status',
        status: result.status,
        ...base,
      };
    }
    return { ok: true, value, ...base };
  }

  async screenFrame(payload = {}) {
    const requestId = String((payload && payload.requestId) || '').trim();
    if (!requestId) {
      return { ok: false, accepted: false, error: 'bad-screen-request-id' };
    }
    const target = this.resolveTarget();
    const base = { endpoint: target.endpointText || this.manualEndpointText };
    if (!target.ok) {
      return {
        ok: false,
        accepted: false,
        error: target.error || 'bridge-unavailable',
        ...base,
      };
    }
    const result = await this.requestJson(
      target,
      'POST',
      '/api/screen/frame',
      { ...payload, requestId },
      Math.max(this.sendTimeoutMs, 30_000),
    );
    if (!result.ok) {
      return {
        ok: false,
        accepted: false,
        error: result.error,
        status: result.status,
        ...base,
      };
    }
    return {
      ok: result.value?.ok !== false,
      accepted: result.value?.accepted === true,
      ...base,
    };
  }

  /**
   * 主动开口只属于陪伴 chat 通道。这里不提供 channel 参数，避免工作会话
   * 因调用方传错字段而误收主动消息。
   */
  async proactive() {
    const target = this.resolveTarget();
    const base = { endpoint: target.endpointText || this.manualEndpointText };
    if (!target.ok) {
      return {
        ok: false,
        value: null,
        error: target.error || 'bridge-unavailable',
        ...base,
      };
    }
    const result = await this.requestJson(
      target,
      'GET',
      '/api/proactive',
      null,
      this.statusTimeoutMs,
    );
    if (!result.ok) {
      return {
        ok: false,
        value: null,
        error: result.error,
        status: result.status,
        ...base,
      };
    }
    const value = result.value && typeof result.value === 'object'
      ? result.value.value
      : null;
    if (!value || typeof value !== 'object') {
      return {
        ok: false,
        value: null,
        error: (result.value && result.value.error) || 'bad-proactive-status',
        status: result.status,
        ...base,
      };
    }
    return { ok: true, value, ...base };
  }

  async setProactive(patch = {}) {
    const target = this.resolveTarget();
    const base = { endpoint: target.endpointText || this.manualEndpointText };
    if (!target.ok) {
      return {
        ok: false,
        value: null,
        error: target.error || 'bridge-unavailable',
        ...base,
      };
    }
    const input = patch && typeof patch === 'object' ? patch : {};
    const body = {};
    const keys = [
      'enabled',
      'minSilenceMinutes',
      'cooldownMinutes',
      'dailyLimit',
      'quietStart',
      'quietEnd',
    ];
    for (const key of keys) {
      if (input[key] !== undefined) body[key] = input[key];
    }
    const result = await this.requestJson(
      target,
      'POST',
      '/api/proactive',
      body,
      this.sendTimeoutMs,
    );
    if (!result.ok) {
      return {
        ok: false,
        value: null,
        error: result.error,
        status: result.status,
        ...base,
      };
    }
    const value = result.value && typeof result.value === 'object'
      ? result.value.value
      : null;
    if (!value || typeof value !== 'object') {
      return {
        ok: false,
        value: null,
        error: (result.value && result.value.error) || 'bad-proactive-status',
        status: result.status,
        ...base,
      };
    }
    return { ok: true, value, ...base };
  }

  /**
   * 主动陪伴只给 Host 一条短期本机在场信号。软件身份仍由 Host 再收窄；
   * 这条心跳不触发模型，也不会写进聊天记录。
   */
  async proactivePresence(activity = null) {
    const target = this.resolveTarget();
    const base = { endpoint: target.endpointText || this.manualEndpointText };
    if (!target.ok) {
      return { ok: false, accepted: false, error: target.error || 'bridge-unavailable', ...base };
    }
    const result = await this.requestJson(
      target,
      'POST',
      '/api/proactive/presence',
      { activity },
      this.statusTimeoutMs,
    );
    if (!result.ok) {
      return {
        ok: false,
        accepted: false,
        error: result.error,
        status: result.status,
        ...base,
      };
    }
    return {
      ok: result.value?.ok !== false,
      accepted: result.value?.accepted === true,
      clientActive: result.value?.clientActive === true,
      ...base,
    };
  }

  async bind(payload = {}) {
    const sessionId = String((payload && payload.sessionId) || '').trim();
    const channel = normalizeChannel(payload && payload.channel);
    if (!sessionId) {
      return { ok: false, binding: null, error: 'bad-session-id' };
    }
    const target = this.resolveTarget();
    if (!target.ok) {
      return { ok: false, binding: null, error: target.error || 'bridge-unavailable' };
    }
    const result = await this.requestJson(
      target,
      'POST',
      '/api/bind',
      { sessionId, channel },
      REQUEST_TIMEOUT_MS,
    );
    if (!result.ok) {
      return { ok: false, binding: null, error: result.error };
    }
    return {
      ok: true,
      binding: result.value.binding && typeof result.value.binding === 'object'
        ? result.value.binding
        : null,
      bindings: result.value.bindings && typeof result.value.bindings === 'object'
        ? result.value.bindings
        : null,
      sessionId,
      channel,
    };
  }

  async unbind(payload = {}) {
    const channel = normalizeChannel(payload && payload.channel);
    const target = this.resolveTarget();
    if (!target.ok) {
      return { ok: false, error: target.error || 'bridge-unavailable' };
    }
    const result = await this.requestJson(
      target,
      'POST',
      '/api/unbind',
      { channel },
      REQUEST_TIMEOUT_MS,
    );
    if (!result.ok) {
      return { ok: false, error: result.error };
    }
    return {
      ok: true,
      binding: null,
      bindings: result.value && result.value.bindings && typeof result.value.bindings === 'object'
        ? result.value.bindings
        : null,
      channel,
    };
  }

  // 立即返回（插件回 202），不等模型回复。
  async send(payload = {}) {
    const raw = payload && typeof payload === 'object' ? payload : {};
    if (this.glm) return this.glmSend(raw);
    const text = typeof raw.text === 'string' ? raw.text : '';
    const trimmed = text.trim();
    const requestId = String(raw.requestId || '').trim() || createRequestId();
    const channel = normalizeChannel(raw.channel);
    if (!trimmed) {
      return { ok: false, accepted: false, requestId, error: 'empty-text' };
    }
    if (text.length > MAX_TEXT_CHARS) {
      return { ok: false, accepted: false, requestId, error: 'text-too-long' };
    }
    const mode = raw.mode === 'steer' ? 'steer' : 'queue';
    const target = this.resolveTarget();
    if (!target.ok) {
      return { ok: false, accepted: false, requestId, error: target.error || 'bridge-unavailable' };
    }
    const result = await this.requestJson(
      target,
      'POST',
      '/api/chat',
      {
        requestId,
        text,
        mode,
        channel,
        ...(channel === 'chat'
          && raw.activity
          && typeof raw.activity === 'object'
          && !Array.isArray(raw.activity)
          ? { activity: raw.activity }
          : {}),
      },
      this.sendTimeoutMs
    );
    if (!result.ok) {
      return { ok: false, accepted: false, requestId, channel, error: result.error };
    }
    const value = result.value || {};
    if (value.ok === false) {
      return {
        ok: false,
        accepted: false,
        requestId,
        channel,
        error: String(value.error || 'rejected'),
      };
    }
    return {
      ok: true,
      accepted: value.accepted === true,
      requestId: String(value.requestId || requestId),
      sessionId: String(value.sessionId || ''),
      channel,
      binding: value.binding && typeof value.binding === 'object' ? value.binding : null,
      bindings: value.bindings && typeof value.bindings === 'object' ? value.bindings : null,
    };
  }

  async cancel(payload = {}) {
    const channel = normalizeChannel(payload && payload.channel);
    const target = this.resolveTarget();
    if (!target.ok) {
      return { ok: false, accepted: false, error: target.error || 'bridge-unavailable' };
    }
    const result = await this.requestJson(
      target,
      'POST',
      '/api/cancel',
      { channel },
      REQUEST_TIMEOUT_MS,
    );
    if (!result.ok) {
      return { ok: false, accepted: false, error: result.error };
    }
    const value = result.value || {};
    if (value.ok === false) {
      return { ok: false, accepted: false, error: String(value.error || 'rejected') };
    }
    return {
      ok: true,
      accepted: value.accepted !== false,
      sessionId: String(value.sessionId || ''),
      reason: value.reason == null ? '' : String(value.reason),
      channel,
    };
  }

  // -------------------------------------------------------------------------
  // SSE
  // -------------------------------------------------------------------------

  stream(handlers = {}) {
    const h = handlers && typeof handlers === 'object' ? handlers : {};
    if (this.glm) return this.glmStream(h);
    const channel = normalizeChannel(h.channel);
    const self = this;
    let closed = false;
    let req = null;
    let res = null;
    let timer = null;
    let attempt = 0;
    let connected = false;
    let loggedDown = false;
    let loggedUp = false;
    let emittedDown = false;
    let endpointLabel = this.describe().endpoint;

    function emit(message) {
      if (typeof h.onMessage !== 'function') return;
      try {
        h.onMessage(
          message && typeof message === 'object'
            ? { channel, ...message }
            : message,
        );
      } catch (error) {
        self.log('agent stream handler failed: ' + ((error && error.message) || 'unknown'));
      }
    }

    function markUp(text) {
      const wasConnected = connected;
      connected = true;
      attempt = 0;
      emittedDown = false;
      if (loggedDown && !loggedUp) {
        loggedUp = true;
        self.log('agent bridge online');
      }
      if (!wasConnected) {
        emit({ kind: 'connection', connected: true, endpoint: text });
      }
    }

    function markDown(reason, text) {
      const wasConnected = connected;
      connected = false;
      if (!loggedDown) {
        loggedDown = true;
        self.log('agent bridge offline (' + (reason || 'unreachable') + ')');
      }
      if (wasConnected || !emittedDown) {
        emittedDown = true;
        emit({
          kind: 'connection',
          connected: false,
          endpoint: text || endpointLabel,
          error: reason || 'unreachable',
        });
      }
    }

    function scheduleReconnect(reason) {
      if (closed) return;
      markDown(reason, endpointLabel);
      if (timer) return;
      const delay = self.nextBackoffFor(attempt);
      attempt += 1;
      timer = self.setTimeoutFn(() => {
        timer = null;
        connect();
      }, delay);
      if (timer && typeof timer.unref === 'function') timer.unref();
    }

    function onFrame(frame) {
      const payload = parseJson(frame.data);
      switch (frame.event) {
        case 'bridge': {
          if (payload && typeof payload === 'object') {
            endpointLabel = endpointLabel || '';
            if (typeof payload.port === 'number') {
              try {
                endpointLabel = 'http://127.0.0.1:' + payload.port;
              } catch (e) {}
            }
            emit({ kind: 'connection', connected: true, endpoint: endpointLabel, bridge: payload });
          }
          return;
        }
        case 'snapshot': {
          if (!payload || typeof payload !== 'object') return;
          emit({
            kind: 'snapshot',
            sessionId: String(payload.sessionId || ''),
            cursor: Number(payload.cursor) || 0,
            phase: typeof payload.phase === 'string' ? payload.phase : '',
            turn: snapshotTurn(payload.turn),
            approval: payload.approval && typeof payload.approval === 'object' ? payload.approval : null,
            binding: payload.binding && typeof payload.binding === 'object' ? payload.binding : null,
            recent: Array.isArray(payload.recent) ? payload.recent.slice(-24) : [],
            emotion: payload.emotion && typeof payload.emotion === 'object' ? payload.emotion : null,
          });
          return;
        }
        case 'state': {
          if (!payload || typeof payload !== 'object') return;
          emit({
            kind: 'state',
            phase: typeof payload.phase === 'string' ? payload.phase : '',
            turn: Number(payload.turn) || 0,
            tool: payload.tool || null,
          });
          return;
        }
        case 'event': {
          if (!payload || typeof payload !== 'object') return;
          const idSeq = Number(frame.id);
          const seq = Number.isFinite(Number(payload.seq))
            ? Number(payload.seq)
            : (Number.isFinite(idSeq) ? idSeq : 0);
          emit({
            kind: 'event',
            type: String(payload.type || ''),
            seq,
            time: Number(payload.time) || 0,
            data: payload.data && typeof payload.data === 'object' ? payload.data : {},
          });
          return;
        }
        case 'delta': {
          if (!payload || typeof payload !== 'object') return;
          emit({
            kind: 'delta',
            index: Number(payload.index) || 0,
            text: typeof payload.text === 'string' ? payload.text : '',
            stream: payload.stream === 'reasoning' || payload.kind === 'reasoning' ? 'reasoning' : 'text',
          });
          return;
        }
        case 'session-done': {
          if (!payload || typeof payload !== 'object') return;
          emit({
            kind: 'session-done',
            sessionId: String(payload.sessionId || ''),
            title: typeof payload.title === 'string' ? payload.title : '',
            ok: payload.ok !== false,
            resultKind: typeof payload.kind === 'string' ? payload.kind : 'completed',
            at: Number(payload.at) || Date.now(),
          });
          return;
        }
        case 'delta-end': {
          emit({ kind: 'delta-end', reason: String((payload && payload.reason) || '') });
          return;
        }
        case 'emotion': {
          if (!payload || typeof payload !== 'object') return;
          emit({
            kind: 'emotion',
            eventId: String(payload.eventId || ''),
            sessionId: String(payload.sessionId || ''),
            turn: Number(payload.turn) || 0,
            at: Number(payload.at) || 0,
            seq: String(payload.seq || ''),
            face: typeof payload.face === 'string' ? payload.face : '',
            live2d: Array.isArray(payload.live2d) ? payload.live2d.slice(0, 4) : [],
            summary: typeof payload.summary === 'string' ? payload.summary : '',
          });
          return;
        }
        case 'proactive': {
          if (!payload || typeof payload !== 'object') return;
          emit({
            kind: 'proactive',
            requestId: String(payload.requestId || ''),
            state: String(payload.state || ''),
            at: Number(payload.at) || 0,
          });
          return;
        }
        case 'screen-request': {
          if (!payload || typeof payload !== 'object') return;
          emit({
            kind: 'screen-request',
            requestId: String(payload.requestId || ''),
            timeoutMs: Number(payload.timeoutMs) || 0,
            maxWidth: Number(payload.maxWidth) || 1600,
            maxHeight: Number(payload.maxHeight) || 1000,
            quality: Number(payload.quality) || 82,
            maxBytes: Number(payload.maxBytes) || 2 * 1024 * 1024,
          });
          return;
        }
        case 'notify': {
          if (!payload || typeof payload !== 'object') return;
          emit({
            kind: 'notify',
            notifyKind: String(payload.kind || ''),
            key: String(payload.key || ''),
            turn: Number(payload.turn) || 0,
            detail: typeof payload.detail === 'string' ? payload.detail : '',
            id: payload.id == null ? '' : String(payload.id),
          });
          return;
        }
        case 'bye': {
          emit({ kind: 'bye', reason: String((payload && payload.reason) || '') });
          return;
        }
        default:
          return;
      }
    }

    function connect() {
      if (closed) return;
      timer = null;
      const target = self.resolveTarget();
      endpointLabel = target.endpointText || self.manualEndpointText || endpointLabel;
      if (!target.ok) {
        scheduleReconnect(target.error || 'bridge-unavailable');
        return;
      }

      let url;
      try {
        url = new URL(target.endpoint.toString());
        url.pathname = joinPath(url.pathname, '/api/events');
        url.searchParams.set('channel', channel);
      } catch (error) {
        scheduleReconnect('bad-endpoint');
        return;
      }

      const transport = url.protocol === 'https:' ? https : http;
      const headers = { Accept: 'text/event-stream', 'Cache-Control': 'no-store' };
      if (target.token) headers.Authorization = 'Bearer ' + target.token;

      let localReq;
      try {
        localReq = transport.request(url, { method: 'GET', headers }, (response) => {
          if (closed) {
            try { response.destroy(); } catch (e) {}
            return;
          }
          res = response;
          if ((response.statusCode || 0) !== 200) {
            const code = response.statusCode || 0;
            try { response.resume(); } catch (e) {}
            if (code === 409) {
              // 409 unbound：桥接在线，只是还没有可跟随的会话。
              // 这不是「DSH 未连接」，也不能重连轰炸——绑定成功后主进程会重开流。
              markUp(endpointLabel);
              emit({
                kind: 'connection',
                connected: true,
                endpoint: endpointLabel,
                reason: 'unbound',
              });
              return;
            }
            scheduleReconnect('http-' + code);
            return;
          }

          markUp(endpointLabel);
          const parser = createSseParser(onFrame);
          response.setEncoding('utf8');
          response.on('data', (chunk) => {
            if (!closed) parser.push(chunk);
          });
          response.on('end', () => {
            if (!closed) scheduleReconnect('stream-ended');
          });
          response.on('error', (error) => {
            if (!closed) scheduleReconnect(errorCode(error));
          });
          response.on('close', () => {
            if (!closed) scheduleReconnect('stream-closed');
          });
        });
      } catch (error) {
        scheduleReconnect(errorCode(error));
        return;
      }

      req = localReq;
      localReq.setTimeout(0); // SSE 是长连接，不能套请求超时
      localReq.on('error', (error) => {
        if (!closed) scheduleReconnect(errorCode(error));
      });
      localReq.end();
    }

    connect();

    return {
      close() {
        if (closed) return;
        closed = true;
        connected = false;
        if (timer) {
          try { self.clearTimeoutFn(timer); } catch (e) {}
          timer = null;
        }
        try { if (res && typeof res.destroy === 'function') res.destroy(); } catch (e) {}
        try { if (req && typeof req.destroy === 'function') req.destroy(); } catch (e) {}
        res = null;
        req = null;
      },
      get connected() {
        return connected;
      },
      get endpoint() {
        return endpointLabel;
      },
    };
  }

  // -------------------------------------------------------------------------
  // GLM direct mode (OpenAI-compatible). No DSH bridge required.
  // -------------------------------------------------------------------------

  glmStream(handlers = {}) {
    const sink = (msg) => {
      if (typeof handlers.onMessage !== 'function') return;
      try {
        handlers.onMessage(Object.assign({ channel: 'chat' }, msg));
      } catch (error) {
        this.log('glm stream handler failed: ' + ((error && error.message) || 'unknown'));
      }
    };
    this.glmStreams.add(sink);
    this.log('glm agent stream armed endpoint=' + (this.glm.endpoint || 'glm'));
    const self = this;
    setTimeout(() => {
      sink({ kind: 'connection', connected: true, endpoint: self.glm.endpoint || 'glm' });
      sink({
        kind: 'snapshot',
        sessionId: 'glm-local',
        cursor: 0,
        phase: self.glmStreams.size > 0 ? 'idle' : 'offline',
        turn: null,
        approval: null,
        binding: { sessionId: 'glm-local', title: '本地 GLM' },
        recent: [],
        emotion: null,
      });
    }, 40);
    return {
      close() { self.glmStreams.delete(sink); },
      get connected() { return true; },
      get endpoint() { return self.glm.endpoint || 'glm'; },
    };
  }

  emitGlm(message) {
    for (const sink of this.glmStreams) {
      try { sink(message); } catch (e) {}
    }
  }

  async glmStatus() {
    return {
      ok: true,
      connected: true,
      dsh: false,
      glm: true,
      dshVersion: 'glm',
      bridge: null,
      binding: { sessionId: 'glm-local', title: '本地 GLM' },
      bindings: {
        chat: {
          sessionId: 'glm-local',
          title: '本地 GLM',
          locked: true,
          running: false,
          blank: false,
          phase: 'completed',
        },
        work: null,
      },
      phase: 'idle',
      proactive: null,
      screen: null,
      endpoint: this.glm.endpoint || 'glm',
      secured: Boolean(this.glm.apiKey),
      source: 'manual',
    };
  }

  async glmSessions() {
    return {
      ok: true,
      sessions: [{ sessionId: 'glm-local', title: '本地 GLM', cwd: '', updatedAt: Date.now() }],
      current: 'glm-local',
      channel: 'chat',
    };
  }

  async glmSend(payload = {}) {
    const raw = payload && typeof payload === 'object' ? payload : {};
    const text = String(raw.text || '').trim();
    const requestId = String(raw.requestId || '').trim() || createRequestId();
    if (!text) return { ok: false, accepted: false, requestId, error: 'empty-text' };
    if (!this.glm.apiKey) {
      return { ok: false, accepted: false, requestId, error: 'glm-not-configured' };
    }
    this.log('glm send: ' + text.slice(0, 60));
    this.glmTurn += 1;
    const turn = this.glmTurn;
    const base = turn * 1000;
    const history = this.glmHistory;
    history.push({ role: 'user', content: text });
    if (history.length > 40) history.splice(0, history.length - 40);

    this.emitGlm({ kind: 'event', channel: 'chat', type: 'turn/start', seq: base + 1, data: { turn } });
    this.emitGlm({
      kind: 'event', channel: 'chat', type: 'user/message', seq: base + 2,
      data: { text, turn },
    });

    const self = this;
    (async () => {
      let full = '';
      try {
        full = await this.glmComplete(history, () => {});
      } catch (error) {
        self.log('glm chat failed: ' + ((error && error.message) || 'unknown'));
        full = '（我这边连不上模型了，等我一下再试好不好）';
      }
      if (full) history.push({ role: 'assistant', content: full });
      self.emitGlm({
        kind: 'event', channel: 'chat', type: 'assistant/message', seq: base + 3,
        data: { text: full, turn },
      });
      self.emitGlm({ kind: 'event', channel: 'chat', type: 'turn/end', seq: base + 4, data: { reason: 'completed' } });
    })();

    return {
      ok: true,
      accepted: true,
      requestId,
      sessionId: 'glm-local',
      channel: 'chat',
      binding: { sessionId: 'glm-local', title: '本地 GLM' },
      bindings: null,
    };
  }

  // One-shot vision comment on a screenshot (GLM-4V-Flash, free).
  async glmVisionComment(imageBase64, prompt) {
    const cfg = this.glm;
    if (!cfg || !cfg.apiKey) throw new Error('glm-not-configured');
    const url = 'https://open.bigmodel.cn/api/paas/v4/chat/completions';
    const body = {
      model: cfg.visionModel || 'glm-4v-flash',
      messages: [{
        role: 'user',
        content: [
          { type: 'text', text: String(prompt || '看看这张屏幕截图，用一两句话评论一下。') },
          {
            type: 'image_url',
            image_url: { url: 'data:image/jpeg;base64,' + String(imageBase64 || '') },
          },
        ],
      }],
      stream: false,
    };
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + cfg.apiKey,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(60000),
    });
    if (!response.ok) throw new Error('GLM vision HTTP ' + response.status);
    const data = await response.json();
    const choice = data && data.choices && data.choices[0];
    const content = choice && choice.message ? choice.message.content : '';
    return String(content || '').trim();
  }

  async glmComplete(history, onDelta) {    const cfg = this.glm;
    const url = String(cfg.endpoint || 'https://open.bigmodel.cn/api/paas/v4/chat/completions');
    const messages = [];
    if (cfg.systemPrompt) messages.push({ role: 'system', content: String(cfg.systemPrompt) });
    for (const item of history) messages.push(item);
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + cfg.apiKey,
      },
      body: JSON.stringify({
        model: cfg.model || 'glm-4-flash',
        messages,
        stream: true,
        temperature: 0.8,
        max_tokens: 80,
        ...(String(cfg.model || '').includes('glm-4.5') ? { thinking: { type: 'disabled' } } : {}),
      }),
      signal: AbortSignal.timeout(60000),
    });
    if (response.ok !== true) throw new Error('GLM HTTP ' + response.status);
    this.log('glm http ' + response.status);
    if (!response.body) {
      const data = await response.json();
      const text = (data && data.choices && data.choices[0]
        && data.choices[0].message && data.choices[0].message.content) || '';
      if (onDelta) onDelta(text);
      return text;
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let full = '';
    while (true) {
      const step = await reader.read();
      if (step.done) break;
      buffer += decoder.decode(step.value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data:')) continue;
        const payload = trimmed.slice(5).trim();
        if (!payload || payload === '[DONE]') continue;
        try {
          const parsed = JSON.parse(payload);
          const delta = parsed && parsed.choices && parsed.choices[0]
            && parsed.choices[0].delta && parsed.choices[0].delta.content;
          if (delta) {
            full += delta;
            if (onDelta) onDelta(full);
          }
        } catch (error) {}
      }
    }
    return full;
  }
}

module.exports = {
  AgentTransport,
  DEFAULT_ENDPOINT,
  normalizeEndpoint,
  endpointText,
  dshHomeDir,
  isPidAlive,
  readBridgeDiscovery,
  createSseParser,
  nextBackoff,
  createRequestId,
};
