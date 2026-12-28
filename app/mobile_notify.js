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
  return String(raw || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function formatTelegramHtml(rawText) {
  const src = String(rawText || '');
  if (!src) return { text: '', parseMode: '' };
  const hasMd = /(```|`[^`\n]+`|\*\*[^*\n]+\*\*|^#{1,4}\s+|\[[^\]\n]+\]\((?:https?|file):\/\/[^)\n]+\))/m.test(src);
  if (!hasMd) return { text: src, parseMode: '' };
  const tokens = [];
  const stash = (html) => { const i = tokens.length; tokens.push(html); return `\u0000TGTOK${i}\u0000`; };
  let s = src
    .replace(/```(?:[a-zA-Z0-9_+-]+)?\r?\n([\s\S]*?)```/g, (_m, b) => stash(`<pre><code>${escapeTelegramHtml(String(b || '').replace(/\n$/, ''))}</code></pre>`))
    .replace(/`([^`\r\n]+)`/g, (_m, b) => stash(`<code>${escapeTelegramHtml(b)}</code>`))
    .replace(/\[([^\]\r\n]+)\]\(file:\/\/\/[^)\r\n]+\)/gi, (_m, l) => stash(`<code>${escapeTelegramHtml(l)}</code>`))
    .replace(/\[([^\]\r\n]+)\]\((https?:\/\/[^)\s\r\n]+)\)/gi, (_m, l, u) => stash(`<a href="${escapeTelegramHtml(u).replace(/"/g, '&quot;')}">${escapeTelegramHtml(l)}</a>`));
  s = escapeTelegramHtml(s)
    .replace(/^(#{1,4})\s+(.+)$/gm, (_m, _h, t) => `<b>${t.trim()}</b>`)
    .replace(/\*\*([^*\r\n]+?)\*\*/g, '<b>$1</b>')
    .replace(/\u0000TGTOK(\d+)\u0000/g, (_m, i) => tokens[Number(i)] || '');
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
        if (idx === chunks.length - 1 && options.replyMarkup && typeof options.replyMarkup === 'object') {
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
    if (replyMarkup && typeof replyMarkup === 'object') {
      payload.reply_markup = replyMarkup;
    } else {
      payload.reply_markup = { inline_keyboard: [] };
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
      const r2 = await fetch(fileUrl, { signal: AbortSignal.timeout(30000) });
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
    // 硬件紧急告警随时推送；提醒在「提醒始终推手机」开启时也绕过离席限制
    const bypassAway = priority === 'urgent'
      || eventKey === 'workDone'
      || eventKey === 'marketAlert' || eventKey === 'priceWatch'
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
            { command: 'brief', description: '今日综合简报（天气/日程/二游/商品）' },
            { command: 'price', description: '海外商品盯梢列表与添加（/price add 链接）' },
            { command: 'game', description: '二游更新日历与维护倒计时' },
            { command: 'daily', description: '二游每日日课打卡（与二游卡片同步）' },
            { command: 'pass', description: '小月卡与大月卡/战令到期追踪' },
            { command: 'meal', description: 'AI 饮食热量估算与口味修正（拍照或文字）' },
            { command: 'weight', description: '记录体重（如 /weight 54.2）' },
            { command: 'today', description: '查看今日日程与待办提醒' },
            { command: 'cal', description: '查看近7天日程或新建（/cal add 明天 14:30 标题）' },
            { command: 'route', description: '出行路线规划（默认Google Maps，支持到达反推）' },
            { command: 'scan', description: '生活单据拍照一键识别入日历/提醒' },
            { command: 'mail', description: 'Gmail 多账号管家状态（支持 /mail_clean /mail_setup）' },
            { command: 'mail_digest', description: '提前查看待汇报的新邮件归档摘要（定时 12:40 / 18:00）' },
            { command: 'mail_clean', description: '巡检 Gmail 抓快递并预览安全分类归档' },
            { command: 'mail_setup', description: '绑定多个 Gmail 16 位应用专用密码（IMAP 安全归档）' },
            { command: 'pkg', description: '在途快递追踪卡片（支持 /pkg_list /pkg_add /pkg_refresh /pkg_done）' },
            { command: 'pkg_list', description: '查询已拉取快递详单（含发出方与邮件货物摘要）' },
            { command: 'pkg_add', description: '手动录入快递单号（已自动抓过会触发语音吐槽防重）' },
            { command: 'pkg_refresh', description: '刷新黑猫/佐川/日本郵便最新物流节点' },
            { command: 'pkg_done', description: '标记快递已签收完成（/pkg_done 1）' },
            { command: 'ledger', description: '双银行记账总览（/ledger_mufg /ledger_smbc /ledger_bills）' },
            { command: 'ledger_mufg', description: '查看三菱UFJ (MUFG) 残高与最近流水' },
            { command: 'ledger_smbc', description: '查看三井住友 (SMBC) 残高与最近流水' },
            { command: 'ledger_set', description: '更新银行残高（/ledger_set mufg 500000）' },
            { command: 'ledger_find', description: '按商户或金额核查消费与退款（/ledger_find 关键词）' },
            { command: 'ledger_bills', description: '查看固定账单与月末对账排期' },
            { command: 'weather', description: '实时天气与未来3天预报（/weather 城市）' },
            { command: 'search', description: '联网实时速查（/search 关键词）' },
            { command: 'reminders', description: '查看或取消待触发提醒' },
            { command: 'remind', description: '新建提醒（/remind 18:30 买牛奶）' },
            { command: 'backups', description: '查看备份保险箱最近列表' },
            { command: 'find', description: '搜索并取回备份原件（/find 关键词）' },
            { command: 'backup', description: '保存文字到备份保险箱（/backup 内容）' },
            { command: 'status', description: '电脑硬件状态 / 温度' },
            { command: 'fan', description: '查看或调节风扇（/fan 65）' },
            { command: 'screen', description: '远程截屏查看电脑桌面' },
            { command: 'say', description: '让桌面大肥鱼当场说话（/say 内容）' },
            { command: 'uac', description: '查询当前 UAC 授权弹窗状态' },
            { command: 'notify', description: '远程开关推送/仅离席模式（/notify on|off|away）' },
            { command: 'logs', description: '查看最近运行日志（已脱敏）' },
            { command: 'work', description: '切到主工作区（20分钟阶梯心跳守护，空闲10分自动解除）' },
            { command: 'work_status', description: '查看 DS 主工作区当前进度、步数与活跃状态' },
            { command: 'chat', description: '切回陪聊（严格单侧，5分钟无输入静默解除并补推）' },
            { command: 'voice', description: '开关 /chat 外部语音朗读（/voice on|off）' },
            { command: 'target', description: '查看当前收发模式与单侧锁定状态' },
            { command: 'sleep', description: '电脑睡眠（需20秒内确认）' },
            { command: 'lock', description: '立即锁屏' },
            { command: 'restart', description: '重启大肥鱼桌宠（自动建回滚点）' },
            { command: 'rollback', description: '查看或一键回滚至最近 3 次重启快照' },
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
          this.handleIncomingUpdate(upd).catch((err) => { this.log('notify telegram update handler err: ' + ((err && err.message) || 'unknown')); });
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
    if (!text && !photos && !document && !voice) return;
    // 2026-12-07：诊断日志——记录收到的 Telegram 消息
    this.log('telegram recv chatId=' + chatId + ' text=' + (text || caption || (voice ? '[voice]' : '')).slice(0, 60));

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
          + '🛍 商品盯梢：/price [add 链接|refresh|del] 海外商品盯梢\n'
          + '📦 邮箱与快递：/mail [/mail_digest /mail_clean /mail_setup] 多邮箱安全分类归档与自动抓单；/pkg [/pkg_list 含发出方与货物摘要 /pkg_add 单号 /pkg_refresh /pkg_done] 双路快递追踪（重复录入语音吐槽）＋ 发置き配照片识图定位\n'
          + '💳 双银行记账对账：/ledger [/ledger_mufg /ledger_smbc /ledger_set /ledger_find /ledger_bills] 多银行分账、邮件 0-Token 自动记账、直传银行明细 PDF 自动平账到 ¥0\n'
          + '📅 日程与出行：/today /cal [add 日期时间 标题] 查写日程；/route 起点 到 终点 [时间/几点前到] 路线规划；/game 二游日历；/daily /pass 二游日课与月卡战令\n'
          + '🍱 饮食与体重：发食物照点「🍱 记饮食/算热量」或 /meal 菜品描述 估卡路里并支持打字按口味重算；/weight 体重kg；/workout 运动 分钟\n'
          + '⏰ 提醒同步：/remind 18:30 买牛奶 或直接发「明天下午3点提醒我开会」；/reminders 查看/取消\n'
          + '📦 备份保险箱：发图片/文件自动备份到电脑；/backup 文本；/backups 列表；/find 关键词 找回\n'
          + '🖥 电脑与排错：/status 温度硬件；/fan 65 调风扇；/screen 截屏；/uac 查授权；/notify 切推送；/logs 查日志；/say 说话\n'
          + '⚡ 电源管理：/lock 锁屏；/sleep 睡眠；/restart 重启桌宠（自动建回滚点）；/rollback 查看/回滚最近3次快照；/reboot 重启；/shutdown 关机；/logoff 注销（高危操作需20秒内确认）\n'
          + '💬 会话模式：/work 主工作区；/chat 陪聊（支持天气/日程/路线/二游/联网智能上下文与原声语音）；/voice 开关语音；/target 查状态');
      await this.sendTelegramMessage(helpText, { chatId });
      return;
    }

    if (this.onTelegramCommand) {
      try {
        await this.onTelegramCommand({
          chatId,
          text,
          caption,
          photo: photos ? photos[photos.length - 1] : null,
          document,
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
