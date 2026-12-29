/* ===========================================================================
 * 大肥鱼桌宠（自用版专属）—— iOS 手机推送与远程互动模块（Bark + Telegram Bot）
 * ---------------------------------------------------------------------------
 * 仅用于自用版（asus-local），所有密钥仅存放在本机 %APPDATA%\fishpet\pet-notify.json，
 * 不进入源码、不进入安装包；绝不触发或回退到 Edge 语音。
 * =========================================================================== */
'use strict';

const fs = require('fs');
const path = require('path');

const DEFAULT_NOTIFY_CONFIG = Object.freeze({
  enabled: false,
  onlyWhenAway: true,
  reminderAlwaysPush: true,
  awaySeconds: 180,
  bark: {
    enabled: true,
    server: 'https://api.day.app',
    deviceKey: '',
    icon: '',
    group: '大肥鱼',
    sound: '',
    openTelegramOnTap: true,
  },
  telegram: {
    enabled: true,
    botToken: '',
    chatId: '',
    botUsername: '',
    polling: true,
    sendVoice: true,
  },
  events: {
    hardwareAlert: true,
    reminder: true,
    dailyBrief: true,
    idlePeek: true,
    workDone: true,
    uacAlert: true,
    gameCalendar: true,
  },
});

function str(v, fallback = '') {
  return typeof v === 'string' ? v.trim() : fallback;
}

function obj(v) {
  return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
}

function clampInt(v, min, max, fallback) {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

// 支持用户直接粘贴 iOS Bark App 里复制出来的整条 URL，或只填 deviceKey
function parseBarkInput(rawInput, fallbackServer = 'https://api.day.app') {
  const input = str(rawInput);
  const defServer = str(fallbackServer, 'https://api.day.app').replace(/\/+$/, '');
  if (!input) return { server: defServer, deviceKey: '' };
  if (/^https?:\/\//i.test(input)) {
    try {
      const u = new URL(input);
      const segments = u.pathname.split('/').filter(Boolean);
      const server = u.origin;
      const deviceKey = segments[0] && segments[0].toLowerCase() !== 'push'
        ? decodeURIComponent(segments[0])
        : '';
      return { server, deviceKey };
    } catch {
      return { server: defServer, deviceKey: '' };
    }
  }
  return { server: defServer, deviceKey: input.replace(/^\/+|\/+$/g, '') };
}

function normalizeConfig(rawValue) {
  const raw = obj(rawValue);
  const rawBark = obj(raw.bark);
  const rawTg = obj(raw.telegram);
  const rawEvents = obj(raw.events);

  let barkServer = str(rawBark.server, DEFAULT_NOTIFY_CONFIG.bark.server).replace(/\/+$/, '');
  let barkKey = str(rawBark.deviceKey);
  if (rawBark.url) {
    const parsed = parseBarkInput(rawBark.url, barkServer);
    barkServer = parsed.server;
    barkKey = parsed.deviceKey;
  } else if (/^https?:\/\//i.test(barkKey)) {
    const parsed = parseBarkInput(barkKey, barkServer);
    barkServer = parsed.server;
    barkKey = parsed.deviceKey;
  }

  return {
    enabled: raw.enabled === true,
    onlyWhenAway: raw.onlyWhenAway !== false,
    reminderAlwaysPush: raw.reminderAlwaysPush !== false,
    awaySeconds: clampInt(raw.awaySeconds, 30, 3600, DEFAULT_NOTIFY_CONFIG.awaySeconds),
    bark: {
      enabled: rawBark.enabled !== false,
      server: barkServer || DEFAULT_NOTIFY_CONFIG.bark.server,
      deviceKey: barkKey,
      icon: str(rawBark.icon),
      group: str(rawBark.group, DEFAULT_NOTIFY_CONFIG.bark.group),
      sound: str(rawBark.sound),
      openTelegramOnTap: rawBark.openTelegramOnTap !== false,
    },
    telegram: {
      enabled: rawTg.enabled !== false,
      botToken: str(rawTg.botToken),
      chatId: str(rawTg.chatId),
      botUsername: str(rawTg.botUsername).replace(/^@+/, ''),
      polling: rawTg.polling !== false,
      sendVoice: rawTg.sendVoice !== false,
    },
    events: {
      hardwareAlert: rawEvents.hardwareAlert !== false,
      reminder: rawEvents.reminder !== false,
      dailyBrief: rawEvents.dailyBrief !== false,
      idlePeek: rawEvents.idlePeek !== false,
      workDone: rawEvents.workDone !== false,
      uacAlert: rawEvents.uacAlert !== false,
      gameCalendar: rawEvents.gameCalendar !== false,
    },
  };
}

function maskSecret(value, head = 4, tail = 4) {
  const s = str(value);
  if (!s) return '';
  if (s.length <= head + tail + 2) return s.slice(0, 2) + '••••';
  return s.slice(0, head) + '••••' + s.slice(-tail);
}

function readJsonSafe(file) {
  if (!file) return {};
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) || {};
  } catch {
    return {};
  }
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

function escapeTelegramHtml(raw) {
  return String(raw || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * 轻量安全的 Markdown -> Telegram HTML 转换器：
 *  - 代码块 ```...``` -> <pre><code>...</code></pre>
 *  - 行内代码 `...` -> <code>...</code>
 *  - 本地 file:// 链接 [name](file:///...) -> 干净的 <code>name</code>（不再在手机屏幕裸露长路径）
 *  - 网页链接 [label](https://...) -> <a href="...">label</a>
 *  - 标题 ### 标题 -> <b>标题</b>
 *  - 加粗 **内容** -> <b>内容</b>
 * 仅在检测到常见 Markdown 语法时启用 HTML 模式，避免影响普通纯文本；若 Telegram 返回解析错会自动回退纯文本。
 */
function formatTelegramHtml(rawText) {
  const src = String(rawText || '');
  if (!src) return { text: '', parseMode: '' };
  const hasMd = /(```|`[^`\n]+`|\*\*[^*\n]+\*\*|^#{1,4}\s+|\[[^\]\n]+\]\((?:https?|file):\/\/[^)\n]+\))/m.test(src);
  if (!hasMd) return { text: src, parseMode: '' };

  const tokens = [];
  const stash = (html) => {
    const idx = tokens.length;
    tokens.push(html);
    return `\u0000TGTOK${idx}\u0000`;
  };

  let s = src;
  // 1. 提取 fenced code blocks
  s = s.replace(/```(?:[a-zA-Z0-9_+-]+)?\r?\n([\s\S]*?)```/g, (_m, body) => {
    return stash(`<pre><code>${escapeTelegramHtml(String(body || '').replace(/\n$/, ''))}</code></pre>`);
  });
  // 2. 提取行内 code（避免内部符号被误转）
  s = s.replace(/`([^`\r\n]+)`/g, (_m, body) => {
    return stash(`<code>${escapeTelegramHtml(body)}</code>`);
  });
  // 3. 本地 file:// 链接折叠为清爽文件名
  s = s.replace(/\[([^\]\r\n]+)\]\(file:\/\/\/[^)\r\n]+\)/gi, (_m, label) => {
    return stash(`<code>${escapeTelegramHtml(label)}</code>`);
  });
  // 4. 网页链接转为可点击 <a>
  s = s.replace(/\[([^\]\r\n]+)\]\((https?:\/\/[^)\s\r\n]+)\)/gi, (_m, label, url) => {
    const safeUrl = escapeTelegramHtml(url).replace(/"/g, '&quot;');
    return stash(`<a href="${safeUrl}">${escapeTelegramHtml(label)}</a>`);
  });

  // 5. 转义剩余普通文本的 HTML 特殊字符
  s = escapeTelegramHtml(s);

  // 6. 标题行 ### 标题 -> <b>标题</b>
  s = s.replace(/^(#{1,4})\s+(.+)$/gm, (_m, _h, title) => `<b>${title.trim()}</b>`);
  // 7. 粗体 **text** -> <b>text</b>（不跨行，避免孤立星号误伤）
  s = s.replace(/\*\*([^*\r\n]+?)\*\*/g, '<b>$1</b>');

  // 8. 还原占位符
  s = s.replace(/\u0000TGTOK(\d+)\u0000/g, (_m, i) => tokens[Number(i)] || '');
  return { text: s, parseMode: 'HTML' };
}

class MobileNotifier {
  constructor(options = {}) {
    this.configFile = str(options.configFile);
    this.log = typeof options.log === 'function' ? options.log : () => {};
    this.getIdleSeconds = typeof options.getIdleSeconds === 'function'
      ? options.getIdleSeconds
      : () => 0;
    this.onTelegramCommand = typeof options.onTelegramCommand === 'function'
      ? options.onTelegramCommand
      : null;
    this.onTelegramCallback = typeof options.onTelegramCallback === 'function'
      ? options.onTelegramCallback
      : null;
    this.onConfigSaved = typeof options.onConfigSaved === 'function'
      ? options.onConfigSaved
      : null;
    this._mediaGroups = new Map();

    this.config = normalizeConfig(readJsonSafe(this.configFile));
    this.pollingActive = false;
    this.pollAbort = null;
    this.pollTimer = null;
    this.lastUpdateId = 0;
    this.pollRunning = false;
    this.lastError = '';
    this.lastPushAt = 0;
  }

  saveConfig() {
    const ok = writeJsonSafe(this.configFile, this.config);
    if (ok && this.onConfigSaved) {
      try { this.onConfigSaved(this.publicState()); } catch {}
    }
    return ok;
  }

  barkConfigured() {
    return Boolean(this.config.bark.enabled && this.config.bark.server && this.config.bark.deviceKey);
  }

  telegramConfigured() {
    return Boolean(this.config.telegram.enabled && this.config.telegram.botToken);
  }

  telegramReady() {
    return Boolean(this.telegramConfigured() && this.config.telegram.chatId);
  }

  publicState() {
    const c = this.config;
    return {
      enabled: c.enabled,
      onlyWhenAway: c.onlyWhenAway,
      reminderAlwaysPush: c.reminderAlwaysPush,
      awaySeconds: c.awaySeconds,
      configFile: this.configFile,
      lastError: this.lastError,
      lastPushAt: this.lastPushAt,
      bark: {
        enabled: c.bark.enabled,
        configured: this.barkConfigured(),
        server: c.bark.server,
        deviceKeyMasked: maskSecret(c.bark.deviceKey, 4, 4),
        group: c.bark.group,
        icon: c.bark.icon,
        openTelegramOnTap: c.bark.openTelegramOnTap,
      },
      telegram: {
        enabled: c.telegram.enabled,
        configured: this.telegramConfigured(),
        bound: Boolean(c.telegram.chatId),
        botTokenMasked: maskSecret(c.telegram.botToken, 6, 4),
        chatId: c.telegram.chatId,
        botUsername: c.telegram.botUsername,
        polling: c.telegram.polling,
        pollingActive: this.pollingActive,
        sendVoice: c.telegram.sendVoice,
      },
      events: { ...c.events },
    };
  }

  async updateConfig(patch = {}) {
    const p = obj(patch);
    const next = JSON.parse(JSON.stringify(this.config));

    if (typeof p.enabled === 'boolean') next.enabled = p.enabled;
    if (typeof p.onlyWhenAway === 'boolean') next.onlyWhenAway = p.onlyWhenAway;
    if (typeof p.reminderAlwaysPush === 'boolean') next.reminderAlwaysPush = p.reminderAlwaysPush;
    if (p.awaySeconds != null) next.awaySeconds = clampInt(p.awaySeconds, 30, 3600, next.awaySeconds);

    if (p.bark && typeof p.bark === 'object') {
      if (typeof p.bark.enabled === 'boolean') next.bark.enabled = p.bark.enabled;
      if (typeof p.bark.openTelegramOnTap === 'boolean') next.bark.openTelegramOnTap = p.bark.openTelegramOnTap;
      if (typeof p.bark.group === 'string') next.bark.group = str(p.bark.group, '大肥鱼');
      if (typeof p.bark.icon === 'string') next.bark.icon = str(p.bark.icon);
      if (typeof p.bark.sound === 'string') next.bark.sound = str(p.bark.sound);
      if (typeof p.bark.server === 'string' && str(p.bark.server)) {
        next.bark.server = str(p.bark.server).replace(/\/+$/, '');
      }
      // 仅当用户显式输入新值（非空且不含脱敏符号）时才覆盖 deviceKey
      const rawUrlOrKey = typeof p.bark.url === 'string' ? p.bark.url : p.bark.deviceKey;
      if (typeof rawUrlOrKey === 'string') {
        const trimmed = rawUrlOrKey.trim();
        if (trimmed === '__CLEAR__') {
          next.bark.deviceKey = '';
        } else if (trimmed && !trimmed.includes('••••')) {
          const parsed = parseBarkInput(trimmed, next.bark.server);
          next.bark.server = parsed.server;
          next.bark.deviceKey = parsed.deviceKey;
        }
      }
    }

    if (p.telegram && typeof p.telegram === 'object') {
      if (typeof p.telegram.enabled === 'boolean') next.telegram.enabled = p.telegram.enabled;
      if (typeof p.telegram.polling === 'boolean') next.telegram.polling = p.telegram.polling;
      if (typeof p.telegram.sendVoice === 'boolean') next.telegram.sendVoice = p.telegram.sendVoice;
      if (typeof p.telegram.chatId === 'string') next.telegram.chatId = str(p.telegram.chatId);
      if (typeof p.telegram.botToken === 'string') {
        const trimmed = p.telegram.botToken.trim();
        if (trimmed === '__CLEAR__') {
          next.telegram.botToken = '';
          next.telegram.botUsername = '';
        } else if (trimmed && !trimmed.includes('••••')) {
          if (trimmed !== next.telegram.botToken) {
            next.telegram.botToken = trimmed;
            next.telegram.botUsername = '';
          }
        }
      }
    }

    if (p.events && typeof p.events === 'object') {
      for (const k of Object.keys(next.events)) {
        if (typeof p.events[k] === 'boolean') next.events[k] = p.events[k];
      }
    }

    this.config = normalizeConfig(next);
    this.saveConfig();

    if (this.config.enabled && this.telegramConfigured()) {
      await this.refreshTelegramMe();
      this.syncPolling();
    } else {
      this.stopPolling();
    }
    return this.publicState();
  }

  barkTapUrl() {
    if (!this.config.bark.openTelegramOnTap || !this.config.telegram.enabled) return '';
    if (this.config.telegram.botUsername) {
      return 'tg://resolve?domain=' + encodeURIComponent(this.config.telegram.botUsername);
    }
    return 'tg://';
  }

  async sendBark({ title, body, priority = 'normal', group = '', url = '', call = false }) {
    if (!this.barkConfigured()) return { ok: false, skipped: 'bark-not-configured' };
    const endpoint = this.config.bark.server.replace(/\/+$/, '') + '/push';
    const level = (priority === 'urgent' || priority === 'reminder')
      ? 'timeSensitive'
      : priority === 'quiet'
        ? 'passive'
        : 'active';
    const payload = {
      device_key: this.config.bark.deviceKey,
      title: str(title, '大肥鱼'),
      body: str(body).slice(0, 1000),
      group: str(group) || (priority === 'urgent'
        ? (this.config.bark.group + '-告警')
        : priority === 'reminder'
          ? (this.config.bark.group + '-提醒')
          : this.config.bark.group),
      level,
    };
    if (priority === 'urgent') {
      payload.sound = this.config.bark.sound || 'alarm';
      payload.badge = 1;
    } else if (this.config.bark.sound) {
      payload.sound = this.config.bark.sound;
    }
    if (call === true) {
      payload.call = '1';
      payload.badge = 1;
    }
    if (this.config.bark.icon) payload.icon = this.config.bark.icon;
    const tapUrl = str(url) || this.barkTapUrl();
    if (tapUrl) payload.url = tapUrl;

    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(12000),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || (json && json.code && json.code !== 200)) {
        const msg = 'Bark HTTP ' + res.status + (json.message ? ' ' + json.message : '');
        this.lastError = msg;
        this.log('notify bark failed: ' + msg);
        return { ok: false, error: msg };
      }
      this.lastPushAt = Date.now();
      return { ok: true };
    } catch (error) {
      const msg = 'Bark ' + ((error && error.message) || 'network-error');
      this.lastError = msg;
      this.log('notify bark failed: ' + msg);
      return { ok: false, error: msg };
    }
  }

  tgApiUrl(method) {
    return 'https://api.telegram.org/bot' + this.config.telegram.botToken + '/' + method;
  }

  async refreshTelegramMe() {
    if (!this.telegramConfigured()) return null;
    try {
      const res = await fetch(this.tgApiUrl('getMe'), {
        signal: AbortSignal.timeout(10000),
      });
      const json = await res.json().catch(() => null);
      if (res.ok && json && json.ok && json.result && json.result.username) {
        const name = String(json.result.username).trim();
        if (name && name !== this.config.telegram.botUsername) {
          this.config.telegram.botUsername = name;
          this.saveConfig();
        }
        return json.result;
      }
    } catch (error) {
      this.log('notify telegram getMe failed: ' + ((error && error.message) || 'unknown'));
    }
    return null;
  }

  async sendTelegramMessage(text, options = {}) {
    const chatId = str(options.chatId) || this.config.telegram.chatId;
    if (!this.telegramConfigured() || !chatId) {
      return { ok: false, skipped: 'telegram-not-ready' };
    }
    const fullText = str(text);
    if (!fullText) return { ok: false, skipped: 'empty-text' };
    // 超长文本自动分片（每片 <= 3900 字，仅最后一片附带按钮），避免 Telegram 4096 上限截断主工作区最终结果
    const chunks = [];
    if (fullText.length <= 3950) {
      chunks.push(fullText);
    } else {
      for (let i = 0; i < fullText.length; i += 3900) {
        chunks.push(fullText.slice(i, i + 3900));
      }
    }
    let lastRes = { ok: false };
    const useHtml = options.parseMode !== 'plain' && options.rawText !== true;
    for (let idx = 0; idx < chunks.length; idx++) {
      const rawChunk = chunks[idx];
      const formatted = useHtml ? formatTelegramHtml(rawChunk) : { text: rawChunk, parseMode: '' };
      const sendOnce = async (chunkText, parseMode) => {
        const payload = {
          chat_id: chatId,
          text: chunkText,
          disable_notification: options.silent === true,
        };
        if (parseMode) {
          payload.parse_mode = parseMode;
          if (options.disablePreview !== false) payload.disable_web_page_preview = true;
        }
        if (idx === chunks.length - 1 && options.noJarvisBtn !== true) {
          const jarvisUrl = 'https://ajaymac-mini.tail0429d3.ts.net/';
          const jarvisRow = [{ text: '⚡ 进入 J.A.R.V.I.S. ↗', url: jarvisUrl }];
          if (options.replyMarkup && typeof options.replyMarkup === 'object' && Array.isArray(options.replyMarkup.inline_keyboard)) {
            const kb = options.replyMarkup.inline_keyboard.map((r) => (Array.isArray(r) ? r.slice() : []));
            const hasJarvis = kb.some((r) => r.some((b) => b && (String(b.url || '').includes('tail0429d3.ts.net') || /J\.A\.R\.V\.I\.S/i.test(String(b.text || '')))));
            if (!hasJarvis) kb.push(jarvisRow);
            payload.reply_markup = { ...options.replyMarkup, inline_keyboard: kb };
          } else if (options.replyMarkup && typeof options.replyMarkup === 'object') {
            payload.reply_markup = options.replyMarkup;
          } else {
            payload.reply_markup = { inline_keyboard: [jarvisRow] };
          }
        } else if (idx === chunks.length - 1 && options.replyMarkup && typeof options.replyMarkup === 'object') {
          payload.reply_markup = options.replyMarkup;
        }
        const res = await fetch(this.tgApiUrl('sendMessage'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json; charset=utf-8' },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(12000),
        });
        const json = await res.json().catch(() => ({}));
        return { res, json };
      };
      try {
        let { res, json } = await sendOnce(formatted.text, formatted.parseMode);
        // 若 HTML 标签解析异常，自动无感降级纯文本重发，绝不丢消息
        if ((!res.ok || !json.ok) && formatted.parseMode) {
          this.log('notify telegram HTML fallback to plain: ' + ((json && json.description) || res.status));
          ({ res, json } = await sendOnce(rawChunk, ''));
        }
        if (!res.ok || !json.ok) {
          const msg = 'Telegram HTTP ' + res.status + (json.description ? ' ' + json.description : '');
          this.lastError = msg;
          this.log('notify telegram sendMessage failed: ' + msg);
          return { ok: false, error: msg };
        }
        this.lastPushAt = Date.now();
        lastRes = { ok: true, messageId: json.result && json.result.message_id };
      } catch (error) {
        const msg = 'Telegram ' + ((error && error.message) || 'network-error');
        this.lastError = msg;
        this.log('notify telegram sendMessage failed: ' + msg);
        return { ok: false, error: msg };
      }
    }
    return lastRes;
  }

  async sendChatAction(action = 'typing', chatId = '') {
    const cid = str(chatId) || this.config.telegram.chatId;
    if (!this.telegramConfigured() || !cid) return { ok: false };
    try {
      const res = await fetch(this.tgApiUrl('sendChatAction'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
        body: JSON.stringify({ chat_id: cid, action: str(action, 'typing') }),
        signal: AbortSignal.timeout(6000),
      });
      return { ok: res.ok };
    } catch {
      return { ok: false };
    }
  }

  async answerCallbackQuery(callbackQueryId, text = '') {
    if (!this.telegramConfigured() || !callbackQueryId) return { ok: false };
    try {
      const res = await fetch(this.tgApiUrl('answerCallbackQuery'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
        body: JSON.stringify({
          callback_query_id: String(callbackQueryId),
          text: str(text).slice(0, 180),
        }),
        signal: AbortSignal.timeout(8000),
      });
      return { ok: res.ok };
    } catch {
      return { ok: false };
    }
  }

  async editTelegramMessageText(chatId, messageId, text, replyMarkup = null) {
    const cid = str(chatId) || this.config.telegram.chatId;
    if (!this.telegramConfigured() || !cid || !messageId) return { ok: false };
    const payload = {
      chat_id: cid,
      message_id: Number(messageId),
      text: str(text).slice(0, 4000),
    };
    const jarvisRow = [{ text: '⚡ 进入 J.A.R.V.I.S. ↗', url: 'https://ajaymac-mini.tail0429d3.ts.net/' }];
    if (replyMarkup && typeof replyMarkup === 'object' && Array.isArray(replyMarkup.inline_keyboard)) {
      const kb = replyMarkup.inline_keyboard.map((r) => (Array.isArray(r) ? r.slice() : []));
      const hasJarvis = kb.some((r) => r.some((b) => b && (String(b.url || '').includes('tail0429d3.ts.net') || /J\.A\.R\.V\.I\.S/i.test(String(b.text || '')))));
      if (!hasJarvis) kb.push(jarvisRow);
      payload.reply_markup = { ...replyMarkup, inline_keyboard: kb };
    } else if (replyMarkup && typeof replyMarkup === 'object') {
      payload.reply_markup = replyMarkup;
    } else {
      payload.reply_markup = { inline_keyboard: [jarvisRow] };
    }
    try {
      const res = await fetch(this.tgApiUrl('editMessageText'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(10000),
      });
      return { ok: res.ok };
    } catch {
      return { ok: false };
    }
  }

  async deleteTelegramMessage(chatId, messageId) {
    const cid = str(chatId) || this.config.telegram.chatId;
    if (!this.telegramConfigured() || !cid || !messageId) return { ok: false };
    try {
      const res = await fetch(this.tgApiUrl('deleteMessage'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
        body: JSON.stringify({ chat_id: cid, message_id: Number(messageId) }),
        signal: AbortSignal.timeout(8000),
      });
      return { ok: res.ok };
    } catch {
      return { ok: false };
    }
  }

  async sendTelegramPhoto(bufferOrBase64, caption = '', options = {}) {
    const chatId = str(options.chatId) || this.config.telegram.chatId;
    if (!this.telegramConfigured() || !chatId) {
      return { ok: false, skipped: 'telegram-not-ready' };
    }
    try {
      const buf = Buffer.isBuffer(bufferOrBase64)
        ? bufferOrBase64
        : Buffer.from(String(bufferOrBase64 || '').replace(/^data:[^,]+,/, ''), 'base64');
      if (!buf.length) return { ok: false, error: 'empty-photo' };
      const form = new FormData();
      form.append('chat_id', chatId);
      if (caption) form.append('caption', str(caption).slice(0, 1000));
      form.append('photo', new Blob([buf], { type: 'image/jpeg' }), 'screen.jpg');
      const res = await fetch(this.tgApiUrl('sendPhoto'), {
        method: 'POST',
        body: form,
        signal: AbortSignal.timeout(25000),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.ok) {
        const msg = 'Telegram photo HTTP ' + res.status + (json.description ? ' ' + json.description : '');
        this.log('notify telegram sendPhoto failed: ' + msg);
        return { ok: false, error: msg };
      }
      this.lastPushAt = Date.now();
      return { ok: true };
    } catch (error) {
      const msg = 'Telegram photo ' + ((error && error.message) || 'network-error');
      this.log('notify telegram sendPhoto failed: ' + msg);
      return { ok: false, error: msg };
    }
  }

  async sendTelegramAudio(audioBytes, title = '大肥鱼语音', options = {}) {
    const chatId = str(options.chatId) || this.config.telegram.chatId;
    if (!this.telegramConfigured() || !chatId) {
      return { ok: false, skipped: 'telegram-not-ready' };
    }
    try {
      const buf = Buffer.isBuffer(audioBytes) ? audioBytes : Buffer.from(audioBytes || []);
      if (!buf.length) return { ok: false, error: 'empty-audio' };
      const mime = str(options.mime, 'audio/mpeg');
      const ext = mime.includes('wav') ? 'wav' : mime.includes('ogg') ? 'ogg' : 'mp3';
      const form = new FormData();
      form.append('chat_id', chatId);
      form.append('title', str(title, '大肥鱼语音').slice(0, 64));
      form.append('performer', '大肥鱼');
      form.append('audio', new Blob([buf], { type: mime }), 'fishpet.' + ext);
      const res = await fetch(this.tgApiUrl('sendAudio'), {
        method: 'POST',
        body: form,
        signal: AbortSignal.timeout(25000),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.ok) {
        const msg = 'Telegram audio HTTP ' + res.status + (json.description ? ' ' + json.description : '');
        this.log('notify telegram sendAudio failed: ' + msg);
        return { ok: false, error: msg };
      }
      this.lastPushAt = Date.now();
      return { ok: true };
    } catch (error) {
      const msg = 'Telegram audio ' + ((error && error.message) || 'network-error');
      this.log('notify telegram sendAudio failed: ' + msg);
      return { ok: false, error: msg };
    }
  }

  async sendTelegramDocument(buffer, fileName = 'backup.bin', caption = '', options = {}) {
    const chatId = str(options.chatId) || this.config.telegram.chatId;
    if (!this.telegramConfigured() || !chatId) {
      return { ok: false, skipped: 'telegram-not-ready' };
    }
    try {
      const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || []);
      if (!buf.length) return { ok: false, error: 'empty-document' };
      const mime = str(options.mime, 'application/octet-stream');
      const form = new FormData();
      form.append('chat_id', chatId);
      if (caption) form.append('caption', str(caption).slice(0, 1000));
      form.append('document', new Blob([buf], { type: mime }), str(fileName, 'backup.bin'));
      const res = await fetch(this.tgApiUrl('sendDocument'), {
        method: 'POST',
        body: form,
        signal: AbortSignal.timeout(30000),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.ok) {
        const msg = 'Telegram doc HTTP ' + res.status + (json.description ? ' ' + json.description : '');
        this.log('notify telegram sendDocument failed: ' + msg);
        return { ok: false, error: msg };
      }
      this.lastPushAt = Date.now();
      return { ok: true };
    } catch (error) {
      const msg = 'Telegram doc ' + ((error && error.message) || 'network-error');
      this.log('notify telegram sendDocument failed: ' + msg);
      return { ok: false, error: msg };
    }
  }

  async downloadTelegramFile(fileId) {
    if (!this.telegramConfigured() || !fileId) {
      return { ok: false, error: 'telegram-not-configured' };
    }
    try {
      const r1 = await fetch(this.tgApiUrl('getFile') + '?file_id=' + encodeURIComponent(String(fileId)), {
        signal: AbortSignal.timeout(12000),
      });
      const j1 = await r1.json().catch(() => null);
      if (!r1.ok || !j1 || !j1.ok || !j1.result || !j1.result.file_path) {
        return { ok: false, error: 'getFile failed' };
      }
      const filePath = String(j1.result.file_path);
      const fileUrl = 'https://api.telegram.org/file/bot' + this.config.telegram.botToken + '/' + filePath;
      const r2 = await fetch(fileUrl, { signal: AbortSignal.timeout(60000) });
      if (!r2.ok) return { ok: false, error: 'file download HTTP ' + r2.status };
      const buf = Buffer.from(await r2.arrayBuffer());
      if (buf.length > 20 * 1024 * 1024) return { ok: false, error: 'file too large (>20MB)' };
      return { ok: true, buffer: buf, filePath, size: buf.length };
    } catch (error) {
      return { ok: false, error: (error && error.message) || 'download-error' };
    }
  }

  shouldPushEvent(eventKey, priority, force) {
    if (force) return true;
    if (!this.config.enabled) return false;
    if (eventKey && Object.prototype.hasOwnProperty.call(this.config.events, eventKey)) {
      if (!this.config.events[eventKey]) return false;
    }
    // 硬件紧急告警、行情/哨兵/价格盯梢、定时战报、二游日历、快递邮件与常驻提醒均绕过离席静默限制
    const bypassAway = priority === 'urgent'
      || eventKey === 'workDone'
      || eventKey === 'marketAlert' || eventKey === 'priceWatch'
      || eventKey === 'dailyBrief' || eventKey === 'gameCalendar'
      || eventKey === 'mailParcel' || eventKey === 'kabuAlert'
      || (eventKey === 'reminder' && this.config.reminderAlwaysPush !== false);
    if (!bypassAway && this.config.onlyWhenAway) {
      const idleSec = Number(this.getIdleSeconds()) || 0;
      if (idleSec < this.config.awaySeconds) return false;
    }
    return true;
  }

  async notify({ event = '', title = '大肥鱼', body = '', priority = 'normal', force = false, photoBase64 = '', audioBytes = null, audioMime = 'audio/mpeg', replyMarkup = null, barkCall = false }) {
    const cleanBody = str(body);
    if (!cleanBody) return { ok: false, skipped: 'empty-body' };
    if (!this.shouldPushEvent(event, priority, force)) {
      return { ok: false, skipped: 'filtered' };
    }
    const results = { bark: null, telegram: null };
    const tasks = [];

    if (this.barkConfigured()) {
      tasks.push(
        this.sendBark({ title, body: cleanBody, priority, call: barkCall === true })
          .then((r) => { results.bark = r; })
      );
    }
    if (this.telegramReady()) {
      const tgText = title && title !== '大肥鱼' ? `【${title}】\n${cleanBody}` : cleanBody;
      tasks.push((async () => {
        if (photoBase64) {
          results.telegram = await this.sendTelegramPhoto(photoBase64, tgText);
        } else {
          results.telegram = await this.sendTelegramMessage(tgText, {
            silent: priority === 'quiet',
            replyMarkup,
          });
        }
        if (audioBytes && this.config.telegram.sendVoice) {
          await this.sendTelegramAudio(audioBytes, title || '大肥鱼', { mime: audioMime });
        }
      })());
    }

    if (!tasks.length) {
      return { ok: false, skipped: 'no-channel-ready', results };
    }
    await Promise.all(tasks);
    const anyOk = Boolean((results.bark && results.bark.ok) || (results.telegram && results.telegram.ok));
    if (anyOk) this.lastError = '';
    return { ok: anyOk, results };
  }

    // 注册 Telegram 命令菜单（手机端输入 / 能看到完整命令列表）
    async setCommands() {
      if (!this.telegramConfigured()) return { ok: false, skipped: 'not-configured' };
      const commands = Array.isArray(this.customCommands) && this.customCommands.length
        ? this.customCommands
        : [
            { command: 'brief', description: '今日综合简报（天气/日程/行情/二游/商品）' },
            { command: 'market', description: '自选行情、单股查询与增删（/market NVDA）' },
            { command: 'pos', description: '持仓与实时收益面板（支持 /pos_buy /pos_sell /pos_history）' },
            { command: 'pos_buy', description: '记录买入持仓（/pos_buy MX225 59480 10）' },
            { command: 'pos_sell', description: '记录卖出持仓（/pos_sell MX225 65000 5）' },
            { command: 'pos_history', description: '查看交易流水与一键撤销' },
            { command: 'guard', description: '锁盈抛售哨兵面板（支持 /guard_add /guard_trail /guard_edit /guard_test）' },
            { command: 'guard_add', description: '固定门槛锁盈（/guard_add MX225 10% 9.5%）' },
            { command: 'guard_trail', description: '移动追踪止盈（/guard_trail MX225 8% 1.5%）' },
            { command: 'guard_edit', description: '修改已有锁盈哨兵参数（/guard_edit MX225 10% 1.5%）' },
            { command: 'guard_test', description: '演练三联抛售警报（Telegram+Bark+语音）' },
            { command: 'kabu', description: 'UFJ kabuステーション 网关状态与风控笼子' },
            { command: 'kabu_sync', description: '同步 UFJ 真实持仓、买力与委托' },
            { command: 'kabu_sim', description: '联调 UFJ 验证环境 (18081，零资金风险)' },
            { command: 'kabu_scan', description: '运行 kabu 策略顾问与做空对冲体检（只给建议）' },
            { command: 'kabu_short', description: '生成手动信用做空确认草案（默认 18081 模拟）' },
            { command: 'kabu_cover', description: '生成手动信用平空(返済買)确认草案' },
            { command: 'kabu_stop', description: 'UFJ 网关一键紧急熔断（冻结并撤挂单）' },
            { command: 'meal', description: '记录饮食并由 AI 估算热量（支持拍照/口味修正）' },
            { command: 'weight', description: '记录今日体重与体脂（/weight 68.5）' },
            { command: 'workout', description: '记录今日运动/训练（/workout 力量训练 45 320）' },
            { command: 'gym', description: '查看或打卡双健身房会员槽位' },
            { command: 'ritual', description: '盘前 08:45 / 收盘 15:40 每日战报状态' },
            { command: 'ritual_pre', description: '立即演练一份盘前作战简报' },
            { command: 'ritual_post', description: '立即演练一份收盘盈亏复盘卡' },
            { command: 'scan', description: '日本生活单据拍照一键识别入日历/提醒' },
            { command: 'mail', description: 'Gmail 邮箱管家状态（/mail_digest /mail_clean /mail_setup）' },
            { command: 'mail_digest', description: '提前查看待汇报的新邮件归档摘要（定时 12:40 / 18:00）' },
            { command: 'mail_clean', description: '巡检 Gmail 抓快递并预览安全分类归档' },
            { command: 'mail_setup', description: '配置 Gmail 16 位应用专用密码（IMAP 安全归档）' },
            { command: 'pkg', description: '在途快递追踪卡片（支持 /pkg_list /pkg_add /pkg_refresh /pkg_done）' },
            { command: 'pkg_list', description: '查询已拉取快递详单（含发出方与邮件货物摘要）' },
            { command: 'pkg_add', description: '手动录入快递单号（已自动抓过会触发语音吐槽防重）' },
            { command: 'pkg_refresh', description: '刷新黑猫/佐川/日本郵便最新物流节点' },
            { command: 'pkg_done', description: '标记快递已签收完成（/pkg_done 1）' },
            { command: 'ledger', description: 'MUFG/SMBC 双银行账本总览（/ledger_mufg /ledger_smbc /ledger_bills）' },
            { command: 'ledger_mufg', description: '查看三菱UFJ (MUFG) 残高与最近刷卡流水' },
            { command: 'ledger_smbc', description: '查看三井住友 (SMBC) 残高与最近流水' },
            { command: 'ledger_set', description: '更新银行残高（/ledger_set mufg 588386）' },
            { command: 'ledger_find', description: '按商户或金额核查消费与退款（/ledger_find じゃんぱら）' },
            { command: 'ledger_bills', description: '查看每月年金转账与月末对账排期' },
            { command: 'care', description: '每日护肤/护发/造型手册（自动匹配早晚）' },
            { command: 'care_am', description: '早上出门 3 步（VC100防晒/路线A·B/SHIRO）' },
            { command: 'care_pm', description: '晚上洗完澡 5 步（CeraVe圆罐/绿瓶/Y-LINE）' },
            { command: 'care_bottles', description: '6款瓶身外观速认 + CeraVe 防拿错对照' },
            { command: 'price', description: '海外商品盯梢列表与添加（/price add 链接）' },
            { command: 'game', description: '二游更新日历与维护倒计时' },
            { command: 'daily', description: '今日二游日课清单（同步卡片勾选 · 一键打卡）' },
            { command: 'daily_done', description: '标记二游日课完成（/daily_done 原神 或 all）' },
            { command: 'daily_mp', description: '登记/续费小月卡（/daily_mp 白银之城 30）' },
            { command: 'daily_bp', description: '登记大月卡/战令周期与到期预警' },
            { command: 'daily_pass', description: '查看全部月卡与战令到期状态' },
            { command: 'today', description: '查看今日日程与待办提醒' },
            { command: 'cal', description: '查看近7天日程或新建（/cal add 明天 14:30 标题）' },
            { command: 'route', description: '出行路线规划（默认Google Maps，支持到达反推）' },
            { command: 'weather', description: '实时天气与未来3天预报（/weather 城市）' },
            { command: 'search', description: '联网实时速查（/search 关键词）' },
            { command: 'reminders', description: '查看或取消待触发提醒' },
            { command: 'remind', description: '新建提醒（/remind 18:30 买牛奶）' },
            { command: 'backups', description: '查看备份保险箱最近列表' },
            { command: 'find', description: '搜索并取回备份原件（/find 关键词）' },
            { command: 'backup', description: '保存文字到备份保险箱（/backup 内容）' },
            { command: 'status', description: '电脑硬件状态 / 温度' },
            { command: 'sync_diff', description: '比对 Mac 与台式机双端差异（每3h自动巡检）' },
            { command: 'fan', description: '查看或调节 ASUS 风扇（/fan 65）' },
            { command: 'screen', description: '远程截屏当前桌面（附 Mac/虚拟机/台式机 切换钮）' },
            { command: 'screen_mac', description: '远程截取 Mac mini 当前桌面发图' },
            { command: 'screen_vm', description: '远程截取 Mac mini Win11 虚拟机桌面发图' },
            { command: 'screen_pc', description: '远程截取 ASUS 台式机当前桌面发图' },
            { command: 'screen_all', description: '三端连拍（Mac mini + 虚拟机 + 台式机）' },
            { command: 'qq_status', description: 'QQ 沙盒机器人状态面板、待审与记忆池' },
            { command: 'qq_restart', description: '一键热重启 Mac mini QQ 沙盒机器人' },
            { command: 'qq_mute', description: 'QQ 机器人一键全局急停或单群静音' },
            { command: 'qq_allow', description: 'QQ 群白名单管理（/qq_allow 群号）' },
            { command: 'qq_mem', description: '查看 QQ 群当前脱敏公共记忆池' },
            { command: 'qq_fu_intro', description: '向 fu 发送大肥鱼 QQ 功能自我介绍' },
            { command: 'say', description: '指定音箱播报（/say [床头|mr3|阵列|哈基米] 内容）' },
            { command: 'uac', description: '查询当前 UAC 授权弹窗状态' },
            { command: 'notify', description: '远程开关推送/仅离席模式（/notify on|off|away）' },
            { command: 'logs', description: '查看最近运行日志（已脱敏）' },
            { command: 'agy', description: '反重力首席参谋（无参常驻对话，/agy help 看下级指令）' },
            { command: 'consult', description: '带大肥鱼实时情报请反重力参谋会诊' },
            { command: 'agy_status', description: '参谋状态面板（CLI/模式/指令桥/异动唤醒/额度）' },
            { command: 'agy_mode', description: '切换参谋权限模式（首席参谋/实战编辑/全权委托）' },
            { command: 'agy_usage', description: '查看反重力剩余额度与重置倒计时（0 消耗）' },
            { command: 'balance', description: '查询 DeepSeek/DSH 实时余额与低余额充值预警（0 消耗）' },
            { command: 'agy_alert', description: '开关反重力额度重置自动提醒（/agy_alert on|off）' },
            { command: 'agy_escalate', description: '开关或调冷却：大肥鱼异动反向唤醒快评' },
            { command: 'agy_new', description: '清空上下文，开启一段全新反重力参谋话题' },
            { command: 'agy_cwd', description: '查看或切换反重力工作区目录（/agy_cwd 路径）' },
            { command: 'agy_model', description: '查看或指定反重力模型（/agy_model 模型名|default）' },
            { command: 'agy_stop', description: '中断当前正在执行的反重力任务' },
            { command: 'agy_help', description: '查看 /agy 全部下级指令与隐藏指令桥说明' },
            { command: 'qa', description: '四段式质量门禁面板（先本地→哈基米审→DSH修→过审直通）' },
            { command: 'qa_pass', description: '手动标记某任务过审直通（/qa_pass 任务key）' },
            { command: 'qa_reset', description: '重置某任务为待重审（/qa_reset 任务key）' },
            { command: 'watch', description: 'Apple Watch 原生快捷指令对讲网关状态与接口' },
            { command: 'work', description: '切到主工作区（20分钟阶梯心跳守护，空闲10分自动解除）' },
            { command: 'work_status', description: '查看 DS 主工作区当前进度、步数与活跃状态' },
            { command: 'chat', description: '切回陪聊（严格单侧，5分钟无输入静默解除并补推）' },
            { command: 'voice', description: '开关 /chat 外部语音朗读（/voice on|off）' },
            { command: 'theater', description: '双声线抢麦剧场概率与剧本面板（/theater_test 试演）' },
            { command: 'theater_test', description: '立刻在电脑上试演一次哈基米×大肥鱼双声线剧场' },
            { command: 'target', description: '查看当前收发模式与单侧锁定状态' },
            { command: 'sleep', description: '电脑睡眠（需20秒内确认）' },
            { command: 'lock', description: '立即锁屏' },
            { command: 'restart', description: '重启大肥鱼桌宠（自动建回滚点）' },
            { command: 'rollback', description: '查看或回滚最近3次重启快照' },
            { command: 'reboot', description: '重启电脑（需20秒内确认）' },
            { command: 'shutdown', description: '关机（需20秒内确认）' },
            { command: 'logoff', description: '注销（需20秒内确认）' },
          ];
      try {
        const res = await fetch(this.tgApiUrl('setMyCommands'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json; charset=utf-8' },
          body: JSON.stringify({ commands }),
          signal: AbortSignal.timeout(12000),
        });
        const json = await res.json().catch(() => ({}));
        this.log('telegram setMyCommands ok=' + Boolean(json && json.ok));
        return { ok: Boolean(json && json.ok), result: json };
      } catch (error) {
        this.log('telegram setMyCommands failed: ' + ((error && error.message) || 'unknown'));
        return { ok: false, error: (error && error.message) || 'request-failed' };
      }
    }

  async sendTest() {
    const now = new Date();
    const hh = String(now.getHours()).padStart(2, '0');
    const mm = String(now.getMinutes()).padStart(2, '0');
    const results = { bark: null, telegram: null };
    if (this.barkConfigured()) {
      results.bark = await this.sendBark({
        title: '大肥鱼 · iOS 推送测试',
        body: `测试成功（${hh}:${mm}）！点这条通知可以直接跳到 Telegram 找我聊天～`,
        priority: 'normal',
      });
    }
    if (this.telegramReady()) {
      results.telegram = await this.sendTelegramMessage(
        `【大肥鱼 · iOS 推送测试】\n测试成功（${hh}:${mm}）！你可以直接在这里回复我，或发送 /status 查看家里电脑的温度和风扇。`
      );
    } else if (this.telegramConfigured() && !this.config.telegram.chatId) {
      results.telegram = {
        ok: false,
        error: '已填 Bot Token，请在 iPhone Telegram 里给你的 Bot 发一句 /start 完成自动绑定',
      };
    }
    const ok = Boolean((results.bark && results.bark.ok) || (results.telegram && results.telegram.ok));
    return { ok, results, state: this.publicState() };
  }

  syncPolling() {
    if (this.config.enabled && this.telegramConfigured() && this.config.telegram.polling) {
      this.startPolling();
    } else {
      this.stopPolling();
    }
  }

  startPolling() {
    if (this.pollingActive) return;
    if (!this.telegramConfigured()) return;
    this.pollingActive = true;
    this.log('notify telegram polling started');
    this.refreshTelegramMe().catch(() => {});
    this.scheduleNextPoll(200);
  }

  stopPolling() {
    this.pollingActive = false;
    if (this.pollTimer) {
      clearTimeout(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.pollAbort) {
      try { this.pollAbort.abort(); } catch {}
      this.pollAbort = null;
    }
  }

  scheduleNextPoll(delayMs) {
    if (!this.pollingActive) return;
    if (this.pollTimer) clearTimeout(this.pollTimer);
    this.pollTimer = setTimeout(() => {
      this.pollTimer = null;
      this.pollOnce();
    }, delayMs);
    if (this.pollTimer && typeof this.pollTimer.unref === 'function') {
      this.pollTimer.unref();
    }
  }

  async pollOnce() {
    if (!this.pollingActive || this.pollRunning) return;
    this.pollRunning = true;
    let nextDelay = 600;
    try {
      this.pollAbort = new AbortController();
      const timeoutId = setTimeout(() => {
        try { this.pollAbort && this.pollAbort.abort(); } catch {}
      }, 32000);
      const url = this.tgApiUrl('getUpdates')
        + '?timeout=25&allowed_updates=' + encodeURIComponent(JSON.stringify(['message', 'callback_query']))
        + (this.lastUpdateId ? '&offset=' + (this.lastUpdateId + 1) : '');
      const res = await fetch(url, { signal: this.pollAbort.signal });
      clearTimeout(timeoutId);
      const json = await res.json().catch(() => null);
      if (res.ok && json && json.ok && Array.isArray(json.result)) {
        for (const upd of json.result) {
          if (typeof upd.update_id === 'number' && upd.update_id > this.lastUpdateId) {
            this.lastUpdateId = upd.update_id;
          }
          // 必须非阻塞异步派发：绝不能让长任务（如 /agy 参谋执行）卡住 getUpdates 长轮询，
          // 否则任务期间点击「⏹ 中断」按钮或发 /agy_stop 会被彻底阻塞直到任务结束才收到！
          // 直接调用 async 方法会同步执行前置判断（含 media_group_id 组图聚合）再在首个 await 处让出，兼顾顺序与实时性。
          this.handleIncomingUpdate(upd).catch((err) => {
            this.log('notify telegram dispatch error: ' + ((err && err.message) || 'unknown'));
          });
        }
      } else {
        nextDelay = 5000;
        if (json && json.description) {
          this.log('notify telegram poll error: ' + json.description);
        }
      }
    } catch (error) {
      if (this.pollingActive && (!error || error.name !== 'AbortError')) {
        nextDelay = 5000;
      }
    } finally {
      this.pollRunning = false;
      this.pollAbort = null;
      if (this.pollingActive) this.scheduleNextPoll(nextDelay);
    }
  }

  async handleIncomingUpdate(upd) {
    // 1. 处理内联按钮点击（callback_query：知道了 / 贪睡 / 取消提醒）
    const cb = upd && upd.callback_query;
    if (cb && cb.id) {
      const cbChatId = String((cb.message && cb.message.chat && cb.message.chat.id) || (cb.from && cb.from.id) || '');
      if (!this.config.telegram.chatId || cbChatId !== this.config.telegram.chatId) {
        await this.answerCallbackQuery(cb.id, '无权限');
        return;
      }
      if (this.onTelegramCallback) {
        try {
          await this.onTelegramCallback({
            chatId: cbChatId,
            messageId: cb.message && cb.message.message_id,
            text: (cb.message && cb.message.text) || '',
            callbackQueryId: cb.id,
            data: String(cb.data || ''),
            notifier: this,
          });
        } catch (error) {
          this.log('notify telegram callback error: ' + ((error && error.message) || 'unknown'));
          await this.answerCallbackQuery(cb.id, '处理失败');
        }
      } else {
        await this.answerCallbackQuery(cb.id);
      }
      return;
    }

    const msg = upd && upd.message;
    if (!msg || !msg.chat) return;
    const chatId = String(msg.chat.id);
    const text = String(msg.text || '').trim();
    const caption = String(msg.caption || '').trim();
    const photos = Array.isArray(msg.photo) && msg.photo.length ? msg.photo : null;
    const rawVideo = msg.video && msg.video.file_id
      ? {
          file_id: msg.video.file_id,
          file_name: msg.video.file_name || `video_${Date.now()}.mp4`,
          mime_type: msg.video.mime_type || 'video/mp4',
          file_size: msg.video.file_size || 0,
        }
      : null;
    const rawAnimation = msg.animation && msg.animation.file_id
      ? {
          file_id: msg.animation.file_id,
          file_name: msg.animation.file_name || `anim_${Date.now()}.gif.mp4`,
          mime_type: msg.animation.mime_type || 'video/mp4',
          file_size: msg.animation.file_size || 0,
        }
      : null;
    const rawVideoNote = msg.video_note && msg.video_note.file_id
      ? {
          file_id: msg.video_note.file_id,
          file_name: `videonote_${Date.now()}.mp4`,
          mime_type: 'video/mp4',
          file_size: msg.video_note.file_size || 0,
        }
      : null;
    const document = (msg.document && msg.document.file_id)
      ? msg.document
      : (rawVideo || rawAnimation || rawVideoNote);
    const voice = (msg.voice && msg.voice.file_id) ? msg.voice : ((msg.audio && msg.audio.file_id) ? msg.audio : null);
    const mediaGroupId = msg.media_group_id ? String(msg.media_group_id) : '';
    if (!text && !photos && !document && !voice) return;
    // 2026-12-07：诊断日志——记录收到的 Telegram 消息
    this.log('telegram recv chatId=' + chatId + (mediaGroupId ? (' group=' + mediaGroupId) : '') + ' text=' + (text || caption || (voice ? '[voice]' : '')).slice(0, 60));

    // 自动首次绑定（绑定后锁定只接受你本人的 chatId，拒绝陌生人）
    if (!this.config.telegram.chatId) {
      this.config.telegram.chatId = chatId;
      this.saveConfig();
      this.log('notify telegram auto-bound chatId=' + chatId);
      await this.sendTelegramMessage(
        '绑定成功啦！以后家里电脑的大肥鱼会在这里给你发提醒、陪你聊天、还能帮你安全备份图片和文件。\n'
        + '输入 /help 查看全部快捷指令～',
        { chatId }
      );
      return;
    }

    if (chatId !== this.config.telegram.chatId) {
      this.log('notify telegram ignored unauthorized chatId=' + chatId);
      return;
    }

    if (text && (/^\/start(@\w+)?$/i.test(text) || /^\/help(@\w+)?$/i.test(text))) {
      const helpText = typeof this.helpTextBuilder === 'function'
        ? this.helpTextBuilder()
        : ('大肥鱼远程助手在线！\n'
          + '📋 简报与信息：/brief 综合简报；/weather [城市] 天气预报；/search 关键词 联网速查\n'
          + '📊 行情与持仓：/market [代码|add|del|unmute] 查/管行情；/pos [/pos_buy /pos_sell /pos_history] 持仓收益；/guard [/guard_add /guard_trail /guard_edit /guard_test] 锁盈哨兵；/kabu [/kabu_sync /kabu_sim /kabu_stop] UFJ 交易网关；/ritual [/ritual_pre /ritual_post] 盘前收盘战报；/price [add 链接|refresh|del] 海外商品盯梢\n'
          + '📅 日程与单据：/today /cal [add 日期时间 标题] 查写日程；/route 起点 到 终点 [时间/几点前到] 路线规划；/scan 发单据照片一键识别入日历与提醒；/care [/care_am /care_pm /care_bottles] 护肤护发手册；/game 二游日历；/daily [/daily_done /daily_mp /daily_bp /daily_pass] 二游每日日课与月卡战令提醒\n'
          + '📦 邮箱与快递：/mail [/mail_digest 12:40与18:00定时汇总 /mail_clean /mail_setup] Gmail 扫到即变已读归档与自动抓单；/pkg [/pkg_list 含发出方与货物摘要 /pkg_add 单号 /pkg_refresh /pkg_done] 双路快递追踪（重复录入语音吐槽）＋ 发置き配照片识图定位\n'
          + '💳 双银行记账对账：/ledger [/ledger_mufg /ledger_smbc /ledger_set /ledger_find /ledger_bills] MUFG/SMBC 分账管理、邮件 0-Token 自动记账、直传银行明细 PDF 自动平账到 ¥0；/chat 口语支持「记录MUFG残高 xxx」「这个月花了多少」「じゃんぱら退款查一下」\n'
          + '⏰ 提醒同步：/remind 18:30 买牛奶 或直接发「明天下午3点提醒我开会」；/reminders 查看/取消\n'
          + '📦 备份保险箱：发图片/文件自动备份到电脑；/backup 文本；/backups 列表；/find 关键词 找回\n'
          + '🖥 电脑与排错：/status 温度硬件；/sync_diff 双端差异比对（每3h自动巡检）；/fan 65 调风扇；/screen [/screen_mac /screen_vm /screen_pc /screen_all] 三端桌面截屏发图；/uac 查授权；/notify 切推送；/logs 查日志；/say 说话\n'
          + '⚡ 电源管理：/lock 锁屏；/sleep 睡眠；/restart 重启桌宠（自动建回滚点）；/rollback 查看/回滚最近3次快照；/reboot 重启；/shutdown 关机；/logoff 注销（高危操作需20秒内确认）\n'
          + '🧠 首席参谋与门禁：/agy [问题|help|status|mode|usage|alert|escalate|brief|new|cwd|model|stop]（亦支持 /agy_status 等快捷斜杠）；/consult 带实时情报会诊；/watch 查看 Apple Watch 原生对讲网关；/qa [/qa_pass /qa_reset] 四段式质量门禁（先本地→哈基米审→DSH修1次→复查过审直通）；/balance（/dsh_balance）查 DeepSeek/DSH 实时余额与一键充值入口\n'
          + '💬 会话模式：/agy 反重力参谋、/work 主工作区（/work_status 查进度，均带20分钟阶梯心跳守护）；/chat 陪聊（智能上下文+原声语音）；喊「大肥鱼/哈基米/主工作区」自动交接切换；/voice 开关语音；/theater 双声线抢麦剧场（/theater_test 试演）；/target 查状态');
      await this.sendTelegramMessage(helpText, { chatId });
      return;
    }

    if (this.onTelegramCommand) {
      const bestPhoto = photos ? photos[photos.length - 1] : null;
      const singleAttachment = (bestPhoto || document) ? {
        isDoc: Boolean(document),
        photo: bestPhoto,
        document,
        fileId: document ? document.file_id : bestPhoto.file_id,
        rawName: document ? String(document.file_name || 'document.bin') : 'photo.jpg',
        mime: document ? String(document.mime_type || 'application/octet-stream') : 'image/jpeg',
        fileSize: document ? Number(document.file_size || 0) : Number(bestPhoto.file_size || 0),
        caption,
      } : null;

      // 组团相册发图（相同 media_group_id）防抖聚合 1.6s，只派发一次，让用户仅需确认一次
      if (mediaGroupId && singleAttachment) {
        const gKey = chatId + ':' + mediaGroupId;
        let grp = this._mediaGroups.get(gKey);
        if (!grp) {
          grp = { chatId, mediaGroupId, items: [], captions: [], timer: null };
          this._mediaGroups.set(gKey, grp);
        }
        grp.items.push(singleAttachment);
        if (caption) grp.captions.push(caption);
        if (grp.timer) clearTimeout(grp.timer);
        grp.timer = setTimeout(async () => {
          this._mediaGroups.delete(gKey);
          const mergedCaption = grp.captions.join('\n').trim();
          const first = grp.items[0];
          try {
            await this.onTelegramCommand({
              chatId: grp.chatId,
              text: '',
              caption: mergedCaption,
              photo: first && first.photo ? first.photo : null,
              document: first && first.document ? first.document : null,
              attachments: grp.items,
              mediaGroupId: grp.mediaGroupId,
              voice: null,
              notifier: this,
            });
          } catch (error) {
            this.log('notify telegram media-group handler error: ' + ((error && error.message) || 'unknown'));
            await this.sendTelegramMessage('处理组团图片时卡了一下：' + ((error && error.message) || '未知错误'), { chatId: grp.chatId });
          }
        }, 1600);
        return;
      }

      try {
        await this.onTelegramCommand({
          chatId,
          text,
          caption,
          photo: bestPhoto,
          document,
          attachments: singleAttachment ? [singleAttachment] : null,
          mediaGroupId: '',
          voice,
          notifier: this,
        });
      } catch (error) {
        this.log('notify telegram handler error: ' + ((error && error.message) || 'unknown'));
        await this.sendTelegramMessage('刚刚处理消息时卡了一下：' + ((error && error.message) || '未知错误'), { chatId });
      }
    }
  }

  dispose() {
    this.stopPolling();
  }
}

function createMobileNotifier(options) {
  return new MobileNotifier(options);
}

module.exports = {
  createMobileNotifier,
  parseBarkInput,
  normalizeConfig,
  MobileNotifier,
};
