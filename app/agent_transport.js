/* ===========================================================================
 * 大肥鱼桌宠 —— 非官方个人实验分支（DeepSeek 直连 纯净版）
 * ---------------------------------------------------------------------------
 * 源码来源：https://github.com/ygc06/fishpet-release
 * 本分支修改者：JTomBall
 *
 * DeepSeek 直连 直连通信层：完全脱离 DSH 桥接，直接对接智谱 GLM 模型，
 * 并内置流式输出、停止生成、对话记忆持久化、异步六轴情绪判读、
 * 主动陪伴调度与屏幕按需查看权限管理。
 * =========================================================================== */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { URL } = require('node:url');
const { GlmEmotionEngine } = require('./glm_emotion');
const { GlmCompanionController } = require('./glm_companion');

const DEFAULT_GLM_ENDPOINT = 'https://api.deepseek.com/v1/chat/completions';
const DEFAULT_GLM_MODEL = 'deepseek-chat';
const DEFAULT_FALLBACK_MODELS = Object.freeze([]);
const DEFAULT_VISION_MODEL = 'glm-4v-flash';
const MAX_HISTORY_MESSAGES = 40;
const MAX_TEXT_CHARS = 8000;

const DEFAULT_SYSTEM_PROMPT = '你是住在主人电脑桌面上的蓝鲸少女桌宠「大肥鱼」。'
  + '性格温柔、灵动、有点小俏皮和粘人，像陪伴在身边的贴心小搭档。'
  + '回复简短自然（平时 1~3 句口语中文即可，需要解释时再展开），不要使用生硬客服腔，也不要复述括号里的背景参考或系统提示。';


function resolveModelChain(cfg) {
  const primary = String((cfg && cfg.model) || DEFAULT_GLM_MODEL).trim() || DEFAULT_GLM_MODEL;
  const custom = Array.isArray(cfg && cfg.fallbackModels) ? cfg.fallbackModels : [];
  const out = [];
  for (const m of [primary, ...custom, ...DEFAULT_FALLBACK_MODELS]) {
    const name = String(m || '').trim();
    if (name && !out.includes(name)) out.push(name);
  }
  return out;
}

function createRequestId() {
  try {
    if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  } catch {}
  return 'req-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
}

function safeHost(endpoint) {
  try {
    return new URL(String(endpoint || DEFAULT_GLM_ENDPOINT)).host;
  } catch {
    return 'open.bigmodel.cn';
  }
}

function formatLocalTimeContext(now = new Date()) {
  const y = now.getFullYear();
  const m = now.getMonth() + 1;
  const d = now.getDate();
  const weekdays = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  const wd = weekdays[now.getDay()] || '';
  const hh = now.getHours();
  const mm = String(now.getMinutes()).padStart(2, '0');
  const hhStr = String(hh).padStart(2, '0');
  let period = '晚上';
  if (hh < 5) period = '凌晨';
  else if (hh < 9) period = '早上';
  else if (hh < 11) period = '上午';
  else if (hh < 14) period = '中午';
  else if (hh < 18) period = '下午';
  else if (hh < 22) period = '晚上';
  else period = '深夜';
  return `[背景参考 · 当前本地时间：${y}年${m}月${d}日 ${wd} ${hhStr}:${mm}（${period}）。自然以此为准聊天即可，不必刻意提及本提示。]`;
}

const ACTIVITY_APP_LABELS = Object.freeze({
  vscode: '正在写代码（IDE）',
  cursor: '正在写代码（编辑器）',
  dsh: '正在用开发工具',
  terminal: '正在看终端命令行',
  browser: '正在浏览网页',
  wechat: '正在聊天软件交流',
  qq: '正在聊天软件交流',
  discord: '正在语音/社区交流',
  telegram: '正在聊天软件交流',
  slack: '正在工作群交流',
  teams: '正在开会或办公沟通',
  feishu: '正在办公沟通',
  office: '正在处理文档/办公',
  files: '正在整理文件',
  steam: '正在游戏平台/玩游戏',
  game: '正在玩游戏',
  media: '正在看视频或听音乐',
  fishpet: '正在和你（大肥鱼）互动',
  private: '处于私密场景（请保持体贴、不追问内容）',
  unknown: '正在电脑前忙着',
});

function formatActivityHint(activity) {
  if (!activity || typeof activity !== 'object') return '';
  const parts = [];
  if (activity.state === 'locked') {
    parts.push('电脑已锁屏');
  } else {
    const appId = activity.app && activity.app.id ? String(activity.app.id).toLowerCase() : '';
    if (appId && ACTIVITY_APP_LABELS[appId]) {
      parts.push(ACTIVITY_APP_LABELS[appId]);
    } else if (activity.label || activity.summary) {
      parts.push(String(activity.label || activity.summary));
    } else if (activity.state === 'idle') {
      parts.push('暂时没有键鼠操作');
    } else if (activity.state === 'active') {
      parts.push('正在电脑前活跃操作');
    }
    const dur = Number(activity.durationSec);
    if (Number.isFinite(dur) && dur >= 120) {
      parts.push('已持续约 ' + Math.round(dur / 60) + ' 分钟');
    }
  }
  const idleSec = Number(activity.idleSec ?? activity.idleSeconds);
  if (Number.isFinite(idleSec) && idleSec >= 60) {
    parts.push('已安静约 ' + Math.round(idleSec / 60) + ' 分钟');
  }
  return parts.length ? parts.join('，') : '';
}

class AgentTransport {
  constructor(options = {}) {
    const opts = options && typeof options === 'object' ? options : {};
    this.log = typeof opts.log === 'function' ? opts.log : () => {};
    this.dataDir = opts.dataDir || path.join(process.env.APPDATA || '', 'FishPet');
    this.historyFile = path.join(this.dataDir, 'deepseek-history.json');
    this.getActivity = typeof opts.getActivity === 'function' ? opts.getActivity : () => null;

    this.glm = { endpoint: DEFAULT_GLM_ENDPOINT, model: DEFAULT_GLM_MODEL, systemPrompt: DEFAULT_SYSTEM_PROMPT, ...(opts.glm && typeof opts.glm === 'object' ? opts.glm : {}) };
    this.glmStreams = new Set();
    this.glmTurn = 0;
    this.activeAbort = null;
    this.busy = false;
    this.glmHistory = this.loadHistory();

    this.emotion = new GlmEmotionEngine({
      stateFile: path.join(this.dataDir, 'emotion-state.json'),
      getGlmConfig: () => this.glm,
      log: this.log,
    });

    this.companion = new GlmCompanionController({
      dataDir: this.dataDir,
      log: this.log,
      getActivity: () => this.getActivity(),
      isBusy: () => this.busy,
      isConfigured: () => Boolean(this.glm && this.glm.apiKey),
      onTriggerProactive: (ctx) => this.proactiveSpeak(ctx),
    });
  }

  loadHistory() {
    try {
      if (!fs.existsSync(this.historyFile)) return [];
      const raw = fs.readFileSync(this.historyFile, 'utf8').replace(/^\uFEFF/, '');
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      return parsed
        .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
        .slice(-MAX_HISTORY_MESSAGES)
        .map((m) => ({ role: m.role, content: m.content }));
    } catch {
      return [];
    }
  }

  saveHistory() {
    try {
      fs.mkdirSync(this.dataDir, { recursive: true });
      const tmp = this.historyFile + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(this.glmHistory.slice(-MAX_HISTORY_MESSAGES), null, 2), 'utf8');
      fs.renameSync(tmp, this.historyFile);
    } catch (error) {
      this.log('glm history save failed: ' + ((error && error.message) || 'unknown'));
    }
  }

  pushHistory(role, content) {
    const text = String(content || '').trim();
    if (!text) return;
    this.glmHistory.push({ role, content: text });
    if (this.glmHistory.length > MAX_HISTORY_MESSAGES) {
      this.glmHistory.splice(0, this.glmHistory.length - MAX_HISTORY_MESSAGES);
    }
    this.saveHistory();
  }

  recordLocalExchange(userText, assistantText) {
    if (userText) this.pushHistory('user', userText);
    if (assistantText) this.pushHistory('assistant', assistantText);
    this.companion.recordInteraction();
  }

  clearHistory() {
    this.glmHistory = [];
    this.saveHistory();
    this.log('glm history cleared');
    return { ok: true, historyCount: 0 };
  }

  describe() {
    return {
      endpoint: this.glm.endpoint || DEFAULT_GLM_ENDPOINT,
      secured: Boolean(this.glm.apiKey),
      source: 'glm-direct',
    };
  }

  glmInfo() {
    const configured = Boolean(this.glm && this.glm.apiKey);
    return {
      ok: true,
      configured,
      model: String((this.glm && this.glm.model) || DEFAULT_GLM_MODEL),
      visionModel: String((this.glm && this.glm.visionModel) || DEFAULT_VISION_MODEL),
      endpointHost: safeHost(this.glm && this.glm.endpoint),
      historyCount: this.glmHistory.length,
      busy: this.busy,
    };
  }

  startBackground() {
    this.companion.start();
  }

  dispose() {
    this.companion.stop();
    if (this.activeAbort) {
      try { this.activeAbort.abort(); } catch {}
      this.activeAbort = null;
    }
    this.busy = false;
  }

  recordInteraction() {
    this.companion.recordInteraction();
  }

  emitGlm(message) {
    for (const sink of this.glmStreams) {
      try { sink(message); } catch {}
    }
  }

  stream(handlers = {}) {
    const h = handlers && typeof handlers === 'object' ? handlers : {};
    const sink = (msg) => {
      if (typeof h.onMessage !== 'function') return;
      try {
        h.onMessage(Object.assign({ channel: 'chat' }, msg));
      } catch (error) {
        this.log('glm stream handler failed: ' + ((error && error.message) || 'unknown'));
      }
    };
    this.glmStreams.add(sink);
    const configured = Boolean(this.glm && this.glm.apiKey);
    this.log('glm agent stream armed model=' + String(this.glm.model || DEFAULT_GLM_MODEL));
    const self = this;
    setTimeout(() => {
      const recent = self.glmHistory.slice(-16).map((item, idx) => ({
        role: item.role,
        text: item.content,
        seq: idx + 1,
      }));
      sink({
        kind: 'connection',
        connected: configured,
        endpoint: self.glm.endpoint || DEFAULT_GLM_ENDPOINT,
        error: configured ? '' : 'glm-not-configured',
      });
      sink({
        kind: 'snapshot',
        sessionId: 'deepseek-local',
        cursor: recent.length,
        phase: configured ? (self.busy ? 'streaming' : 'idle') : 'offline',
        turn: self.glmTurn || null,
        approval: null,
        binding: { sessionId: 'deepseek-local', title: 'DeepSeek 直连 · ' + String(self.glm.model || DEFAULT_GLM_MODEL) },
        recent,
        emotion: null,
      });
    }, 40);
    return {
      close() { self.glmStreams.delete(sink); },
      get connected() { return configured; },
      get endpoint() { return self.glm.endpoint || DEFAULT_GLM_ENDPOINT; },
    };
  }

  async status() {
    const configured = Boolean(this.glm && this.glm.apiKey);
    const modelName = String((this.glm && this.glm.model) || DEFAULT_GLM_MODEL);
    const proactiveState = this.companion.proactiveStatus();
    const screenState = this.companion.screenStatus();
    return {
      ok: true,
      connected: configured,
      dsh: false,
      glm: true,
      glmInfo: this.glmInfo(),
      bridge: null,
      binding: { sessionId: 'deepseek-local', title: 'DeepSeek 直连 · ' + modelName },
      bindings: {
        chat: {
          sessionId: 'deepseek-local',
          title: 'DeepSeek 直连 · ' + modelName,
          locked: true,
          running: this.busy,
          blank: this.glmHistory.length === 0,
          phase: configured ? (this.busy ? 'streaming' : 'idle') : 'offline',
        },
        work: null,
      },
      phase: configured ? (this.busy ? 'streaming' : 'idle') : 'offline',
      proactive: proactiveState.value,
      screen: screenState.value,
      endpoint: this.glm.endpoint || DEFAULT_GLM_ENDPOINT,
      secured: configured,
      source: 'glm-direct',
      error: configured ? '' : 'glm-not-configured',
    };
  }

  async emotionDashboard() {
    return this.emotion.dashboardSnapshot(this.getActivity());
  }

  async proactive() {
    return this.companion.proactiveStatus();
  }

  async setProactive(patch = {}) {
    return this.companion.updateProactive(patch);
  }

  async screen() {
    return this.companion.screenStatus();
  }

  async setScreen(enabled) {
    return this.companion.setScreenEnabled(enabled === true);
  }

  checkScreenCaptureGate() {
    return this.companion.checkScreenCaptureGate();
  }

  markScreenCaptured() {
    this.companion.markScreenCaptured();
  }

  configure(next = {}) {
    const patch = next && typeof next === 'object' ? next : {};
    this.glm = {
      ...this.glm,
      endpoint: String(patch.endpoint || this.glm.endpoint || DEFAULT_GLM_ENDPOINT).trim() || DEFAULT_GLM_ENDPOINT,
      model: String(patch.model || this.glm.model || DEFAULT_GLM_MODEL).trim() || DEFAULT_GLM_MODEL,
      apiKey: patch.apiKey !== undefined ? String(patch.apiKey || '').trim() : String(this.glm.apiKey || '').trim(),
      systemPrompt: String(patch.systemPrompt || this.glm.systemPrompt || DEFAULT_SYSTEM_PROMPT),
    };
    const configured = Boolean(this.glm.apiKey);
    this.emitGlm({
      kind: 'connection',
      connected: configured,
      endpoint: this.glm.endpoint,
      error: configured ? '' : 'deepseek-not-configured',
    });
    return this.glmInfo();
  }

  async sessions() {
    const modelName = String((this.glm && this.glm.model) || DEFAULT_GLM_MODEL);
    const item = {
      sessionId: 'deepseek-local',
      title: 'DeepSeek 直连 · ' + modelName,
      shortLabel: 'DeepSeek 直连',
      updatedAt: Date.now(),
      running: this.busy,
      blank: this.glmHistory.length === 0,
    };
    return { ok: true, sessions: [item], bindings: { chat: item, work: null } };
  }

  async bind() {
    const modelName = String((this.glm && this.glm.model) || DEFAULT_GLM_MODEL);
    return { ok: true, binding: { sessionId: 'deepseek-local', title: 'DeepSeek 直连 · ' + modelName } };
  }

  async unbind() {
    this.clearHistory();
    return { ok: true };
  }

  async proactivePresence() {
    this.recordInteraction();
    return { ok: true };
  }

  async screenFrame() {
    return { ok: true };
  }

  async testConnection(override = null) {
    const cfg = override && typeof override === 'object'
      ? {
        ...this.glm,
        endpoint: String(override.endpoint || this.glm.endpoint || DEFAULT_GLM_ENDPOINT).trim() || DEFAULT_GLM_ENDPOINT,
        model: String(override.model || this.glm.model || DEFAULT_GLM_MODEL).trim() || DEFAULT_GLM_MODEL,
        apiKey: override.apiKey !== undefined ? String(override.apiKey || '').trim() : String(this.glm.apiKey || '').trim(),
      }
      : this.glm;
    if (!cfg || !cfg.apiKey) {
      return {
        ok: false,
        errorCode: 'ERR_FIELD_EMPTY',
        error: '未配置 DeepSeek API Key，请先在设置中填写有效密钥',
        detail: 'glm.apiKey is empty',
        model: String((cfg && cfg.model) || DEFAULT_GLM_MODEL),
      };
    }
    const url = String(cfg.endpoint || DEFAULT_GLM_ENDPOINT);
    const chain = resolveModelChain(cfg);
    let lastError = 'connection-failed';
    for (const model of chain) {
      const started = Date.now();
      try {
        const response = await fetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer ' + cfg.apiKey,
          },
          body: JSON.stringify({
            model,
            messages: [{ role: 'user', content: 'hi' }],
            stream: false,
            max_tokens: 4,
            ...(model.includes('glm-4.5') ? { thinking: { type: 'disabled' } } : {}),
          }),
          signal: AbortSignal.timeout(15_000),
        });
        const latencyMs = Date.now() - started;
        if (response.ok) {
          this.log(`glm connection test ok model=${model} ${latencyMs}ms`);
          return {
            ok: true,
            latencyMs,
            model,
            fallbackUsed: model !== chain[0],
            endpointHost: safeHost(url),
          };
        }
        lastError = 'HTTP ' + response.status;
        if (response.status === 401 || response.status === 403) {
          return {
            ok: false,
            errorCode: 'ERR_AUTH_MISMATCH',
            error: 'DeepSeek API Key 无效或余额不足/无权访问该模型（HTTP ' + response.status + '）',
            detail: lastError,
            latencyMs,
            model,
          };
        }
        if (response.status === 429 || response.status === 503) {
          this.log(`glm connection test ${model} HTTP ${response.status}, trying fallback`);
          continue;
        }
        const errCode = (response.status >= 500 || response.status === 408) ? 'ERR_NETWORK' : 'ERR_UNKNOWN';
        return { ok: false, errorCode: errCode, error: lastError, detail: lastError, latencyMs, model };
      } catch (error) {
        lastError = (error && error.message) || 'connection-failed';
        const isNet = /abort|timeout|ETIMEDOUT|ENOTFOUND|ECONN|EAI_AGAIN|fetch failed|network|socket|TLS|CERT|EHOSTUNREACH/i.test(lastError)
          || (error && error.name === 'AbortError');
        this.log('glm connection test failed: ' + lastError);
        return {
          ok: false,
          errorCode: isNet ? 'ERR_NETWORK' : 'ERR_UNKNOWN',
          error: isNet ? '无法连接到 DeepSeek 接口或请求超时' : lastError,
          detail: lastError,
          model,
        };
      }
    }
    return {
      ok: false,
      errorCode: 'ERR_NETWORK',
      error: lastError + '（当前高峰限流，请稍后再试）',
      detail: lastError,
      model: chain[0],
    };
  }

  async cancel() {
    if (!this.activeAbort) {
      return { ok: true, accepted: false, reason: 'not-running', channel: 'chat' };
    }
    try {
      this.activeAbort.abort();
      this.log('glm generation cancelled by user');
      return { ok: true, accepted: true, sessionId: 'deepseek-local', reason: 'cancelled', channel: 'chat' };
    } catch (error) {
      return { ok: false, accepted: false, error: (error && error.message) || 'cancel-failed', channel: 'chat' };
    }
  }

  async send(payload = {}) {
    const raw = payload && typeof payload === 'object' ? payload : {};
    const text = String(raw.text || '').trim();
    const requestId = String(raw.requestId || '').trim() || createRequestId();
    if (!text) return { ok: false, accepted: false, requestId, error: 'empty-text' };
    if (text.length > MAX_TEXT_CHARS) {
      return { ok: false, accepted: false, requestId, error: 'text-too-long' };
    }
    if (!this.glm || !this.glm.apiKey) {
      return { ok: false, accepted: false, requestId, error: 'glm-not-configured' };
    }
    if (this.busy) {
      return { ok: false, accepted: false, requestId, error: 'busy' };
    }

    this.companion.recordInteraction();
    this.log('glm send: ' + text.slice(0, 60));
    this.glmTurn += 1;
    const turn = this.glmTurn;
    const base = turn * 1000;
    const activityHint = formatActivityHint(raw.activity || this.getActivity());
    const contextNote = Array.isArray(raw.contextNotes)
      ? raw.contextNotes.filter(Boolean).join('\n')
      : String(raw.contextNote || '').trim();

    this.pushHistory('user', text);
    const snapshotHistory = this.glmHistory.slice();

    this.emitGlm({ kind: 'event', channel: 'chat', type: 'turn/start', seq: base + 1, data: { turn } });
    this.emitGlm({
      kind: 'event', channel: 'chat', type: 'user/message', seq: base + 2,
      data: { text, turn },
    });

    const controller = new AbortController();
    this.activeAbort = controller;
    this.busy = true;

    const self = this;
    (async () => {
      let full = '';
      let usage = null;
      let aborted = false;
      let failed = false;
      let deltaIndex = 0;
      try {
        const res = await self.glmComplete(snapshotHistory, {
          signal: controller.signal,
          activityHint,
          contextNote,
          onDelta: (chunk) => {
            deltaIndex += 1;
            self.emitGlm({
              kind: 'delta',
              channel: 'chat',
              index: deltaIndex,
              text: chunk,
              stream: 'text',
            });
          },
        });
        full = res.text;
        usage = res.usage;
      } catch (error) {
        if (controller.signal.aborted || (error && error.name === 'AbortError')) {
          aborted = true;
          self.log('glm chat aborted');
        } else {
          failed = true;
          const msg = (error && error.message) || 'unknown';
          self.log('glm chat failed: ' + msg);
          full = /429|1305/.test(msg)
            ? '（DeepSeek 接口当前有点拥挤限流了，稍等几秒再试好不好）'
            : '（我这边连不上 DeepSeek 接口了，检查下设置里的 API Key 或网络好不好）';
        }
      } finally {
        if (self.activeAbort === controller) self.activeAbort = null;
        self.busy = false;
      }

      self.emitGlm({ kind: 'delta-end', channel: 'chat', reason: aborted ? 'cancelled' : 'completed' });
      if (aborted) {
        if (full) {
          self.pushHistory('assistant', full);
          self.emitGlm({
            kind: 'event', channel: 'chat', type: 'assistant/message', seq: base + 3,
            data: { text: full, turn },
          });
        }
        self.emitGlm({ kind: 'event', channel: 'chat', type: 'turn/end', seq: base + 4, data: { reason: 'cancelled' } });
        return;
      }

      if (full && !failed) self.pushHistory('assistant', full);
      self.emitGlm({
        kind: 'event', channel: 'chat', type: 'assistant/message', seq: base + 3,
        data: { text: full, turn },
      });
      self.emitGlm({ kind: 'event', channel: 'chat', type: 'turn/end', seq: base + 4, data: { reason: 'completed' } });

      // 异步情绪判读：不阻塞主回复，完成后推送 emotion 事件驱动 Live2D 与看板
      if (full && !failed) {
        self.emotion.judgeTurn({
          turn,
          userText: text,
          replyText: full,
          replyUsage: usage,
          onEmotionEvent: (ev) => self.emitGlm(ev),
        }).catch(() => {});
      }
    })();

    return {
      ok: true,
      accepted: true,
      requestId,
      sessionId: 'deepseek-local',
      channel: 'chat',
      binding: { sessionId: 'deepseek-local', title: 'DeepSeek 直连 · ' + String(this.glm.model || DEFAULT_GLM_MODEL) },
      bindings: null,
    };
  }

  async proactiveSpeak({ activity, silentMinutes } = {}) {
    if (!this.glm || !this.glm.apiKey || this.busy) return false;
    this.busy = true;
    const requestId = createRequestId();
    this.glmTurn += 1;
    const turn = this.glmTurn;
    const base = turn * 1000;
    const now = new Date();
    const clock = now.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
    const activityHint = formatActivityHint(activity);

    const promptLines = [
      `[内心参考：现在大概是 ${clock}，已经好一会儿没和主人搭话了。`,
      activityHint ? `大致感觉主人${activityHint}。` : '',
      '自然轻声随口搭一两句话吧，简短柔和不打扰；不要报具体过了多少分钟、不要点破具体软件名，也不要提及这段提示。]',
    ].filter(Boolean).join('');

    const messages = this.glmHistory.slice(-12).concat([{ role: 'user', content: promptLines }]);
    const controller = new AbortController();
    this.activeAbort = controller;

    this.emitGlm({ kind: 'proactive', channel: 'chat', requestId, state: 'started', at: Date.now() });
    this.emitGlm({ kind: 'event', channel: 'chat', type: 'turn/start', seq: base + 1, data: { turn } });

    let full = '';
    let usage = null;
    try {
      let deltaIndex = 0;
      const res = await this.glmComplete(messages, {
        signal: controller.signal,
        maxTokens: 120,
        onDelta: (chunk) => {
          deltaIndex += 1;
          this.emitGlm({ kind: 'delta', channel: 'chat', index: deltaIndex, text: chunk, stream: 'text' });
        },
      });
      full = String(res.text || '').trim();
      usage = res.usage;
    } catch (error) {
      this.log('glm proactive speak failed: ' + ((error && error.message) || 'unknown'));
      this.emitGlm({ kind: 'proactive', channel: 'chat', requestId, state: 'cancelled', at: Date.now() });
      this.emitGlm({ kind: 'event', channel: 'chat', type: 'turn/end', seq: base + 4, data: { reason: 'failed' } });
      return false;
    } finally {
      if (this.activeAbort === controller) this.activeAbort = null;
      this.busy = false;
    }

    if (!full) {
      this.emitGlm({ kind: 'proactive', channel: 'chat', requestId, state: 'cancelled', at: Date.now() });
      this.emitGlm({ kind: 'event', channel: 'chat', type: 'turn/end', seq: base + 4, data: { reason: 'empty' } });
      return false;
    }

    this.pushHistory('assistant', full);
    this.emitGlm({ kind: 'delta-end', channel: 'chat', reason: 'completed' });
    this.emitGlm({
      kind: 'event', channel: 'chat', type: 'assistant/message', seq: base + 3,
      data: { text: full, turn },
    });
    this.emitGlm({ kind: 'event', channel: 'chat', type: 'turn/end', seq: base + 4, data: { reason: 'completed' } });

    this.emotion.judgeTurn({
      turn,
      userText: '（主动陪伴搭话）',
      replyText: full,
      replyUsage: usage,
      onEmotionEvent: (ev) => this.emitGlm(ev),
    }).catch(() => {});

    return true;
  }

  async glmComplete(history, options = {}) {
    const cfg = this.glm;
    const url = String(cfg.endpoint || DEFAULT_GLM_ENDPOINT);
    const chain = resolveModelChain(cfg);
    const maxTokens = Number(options.maxTokens) || Number(cfg.maxTokens) || 320;
    const messages = [];
    const now = new Date();
    const timeContext = formatLocalTimeContext(now);
    const shortClock = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    const hh = now.getHours();
    const shortPeriod = hh < 5 ? '凌晨' : hh < 9 ? '早上' : hh < 11 ? '上午' : hh < 14 ? '中午' : hh < 18 ? '下午' : hh < 22 ? '晚上' : '深夜';
    let systemContent = cfg.systemPrompt ? String(cfg.systemPrompt) : '';
    systemContent = (systemContent ? systemContent + '\n\n' : '') + timeContext;
    if (this.emotion && typeof this.emotion.promptSummary === 'function') {
      systemContent += `\n[内心心情参考：${this.emotion.promptSummary()}。自然流露在语气里即可，不必生硬报出情绪维度或数值。]`;
    }
    if (options.activityHint) {
      systemContent += `\n[陪伴氛围参考：主人大致${options.activityHint}。顺口关心即可，不要点破软件名称或具体操作。]`;
    }
    if (systemContent) messages.push({ role: 'system', content: systemContent });
    for (let i = 0; i < history.length; i += 1) {
      const item = history[i];
      if (i === history.length - 1 && item && item.role === 'user' && !String(item.content || '').startsWith('[系统提醒')) {
        const prefixParts = [`[当前时间 ${shortClock} ${shortPeriod}]`];
        if (options.contextNote) prefixParts.push(String(options.contextNote));
        messages.push({ role: 'user', content: `${prefixParts.join('\n')}\n${item.content}` });
      } else {
        messages.push(item);
      }
    }

    const timeoutController = new AbortController();
    const timer = setTimeout(() => timeoutController.abort(), 60_000);
    const onExternalAbort = () => timeoutController.abort();
    if (options.signal) {
      if (options.signal.aborted) {
        clearTimeout(timer);
        const err = new Error('aborted');
        err.name = 'AbortError';
        throw err;
      }
      options.signal.addEventListener('abort', onExternalAbort, { once: true });
    }

    try {
      let response = null;
      let lastError = 'GLM HTTP 429';
      for (let idx = 0; idx < chain.length; idx += 1) {
        const model = chain[idx];
        response = await fetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer ' + cfg.apiKey,
          },
          body: JSON.stringify({
            model,
            messages,
            stream: true,
            temperature: 0.8,
            max_tokens: maxTokens,
            ...(model.includes('glm-4.5') ? { thinking: { type: 'disabled' } } : {}),
          }),
          signal: timeoutController.signal,
        });
        if (response.ok) {
          if (idx > 0) this.log(`glm http 200 model=${model} (fallback from ${chain[0]})`);
          else this.log(`glm http 200 model=${model}`);
          break;
        }
        const status = response.status;
        let errDetail = '';
        try { errDetail = (await response.text()).slice(0, 160); } catch {}
        lastError = `GLM HTTP ${status}` + (errDetail ? ` ${errDetail}` : '');
        if ((status === 429 || status === 503) && idx < chain.length - 1) {
          this.log(`glm ${model} hit HTTP ${status}, switching to fallback ${chain[idx + 1]}`);
          continue;
        }
        throw new Error(lastError);
      }
      if (!response || response.ok !== true) throw new Error(lastError);

      if (!response.body) {
        const data = await response.json();
        const text = (data?.choices?.[0]?.message?.content) || '';
        if (options.onDelta && text) options.onDelta(text);
        const u = data?.usage || null;
        return {
          text,
          usage: u ? {
            inputTokens: Number(u.prompt_tokens) || 0,
            outputTokens: Number(u.completion_tokens) || 0,
            totalTokens: Number(u.total_tokens) || 0,
          } : null,
        };
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let full = '';
      let usage = null;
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
            const delta = parsed?.choices?.[0]?.delta?.content;
            if (delta) {
              full += delta;
              if (options.onDelta) options.onDelta(delta);
            }
            if (parsed?.usage) {
              usage = {
                inputTokens: Number(parsed.usage.prompt_tokens) || 0,
                outputTokens: Number(parsed.usage.completion_tokens) || 0,
                totalTokens: Number(parsed.usage.total_tokens) || 0,
              };
            }
          } catch {}
        }
      }
      return { text: full, usage };
    } finally {
      clearTimeout(timer);
      if (options.signal) options.signal.removeEventListener('abort', onExternalAbort);
    }
  }
}

module.exports = {
  AgentTransport,
  DEFAULT_GLM_ENDPOINT,
  DEFAULT_GLM_MODEL,
  createRequestId,
};
