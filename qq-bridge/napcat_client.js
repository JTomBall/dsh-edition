/* ===========================================================================
 * NapCatQQ (OneBot v11) 零依赖 WebSocket + HTTP 客户端
 * ---------------------------------------------------------------------------
 * 仅使用 Node 22/24 内置 global.WebSocket 与 global.fetch，无需 npm install。
 * 支持：
 * - 正向 WebSocket 自动重连（指数退避 2s -> 30s）与 access_token 鉴权
 * - 解析 OneBot v11 数组/CQ码消息（提取纯文本、@机器人检测、图片 URL）
 * - 防风控拟人延迟 + 长消息安全分段（避免短时间刷屏触发 QQ 风控）
 * - 持续断线超过阈值触发回调（供上层通过 Telegram + Bark 通知重新扫码）
 * =========================================================================== */
'use strict';

const EventEmitter = require('events');

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function splitLongText(raw, maxLen = 1100) {
  const text = String(raw || '').trim();
  if (!text) return [];
  if (text.length <= maxLen) return [text];
  const chunks = [];
  let rest = text;
  while (rest.length > maxLen) {
    let cut = rest.lastIndexOf('\n', maxLen);
    if (cut < maxLen * 0.45) cut = rest.lastIndexOf('。', maxLen);
    if (cut < maxLen * 0.45) cut = maxLen;
    chunks.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) chunks.push(rest);
  return chunks.filter(Boolean);
}

class NapCatClient extends EventEmitter {
  constructor(options = {}) {
    super();
    this.wsUrl = String(options.wsUrl || 'ws://127.0.0.1:3001').trim();
    this.httpUrl = String(options.httpUrl || 'http://127.0.0.1:3000').replace(/\/+$/, '');
    this.token = String(options.token || '').trim();
    this.log = typeof options.log === 'function' ? options.log : () => {};
    this.offlineAlertMs = Math.max(15000, Number(options.offlineAlertMs) || 60000);
    this.maxChunkChars = Math.max(300, Math.min(2500, Number(options.maxChunkChars) || 1100));

    this.ws = null;
    this.selfId = '';
    this.nickname = '';
    this.connected = false;
    this.closed = false;
    this.reconnectDelayMs = 2000;
    this.reconnectTimer = null;
    this.offlineTimer = null;
    this.offlineAlerted = false;
    this.pendingEcho = new Map();
    this.echoSeq = 0;
  }

  buildWsUrl() {
    const u = new URL(this.wsUrl);
    if (this.token && !u.searchParams.has('access_token')) {
      u.searchParams.set('access_token', this.token);
    }
    return u.toString();
  }

  connect() {
    if (this.closed) return;
    if (typeof WebSocket !== 'function') {
      throw new Error('当前 Node 运行时缺少内置 WebSocket，请使用 Node 22+ 或大肥鱼内置 Electron 运行时');
    }
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    const url = this.buildWsUrl();
    this.log(`napcat ws connecting -> ${this.wsUrl}`);

    let ws;
    try {
      ws = new WebSocket(url);
    } catch (e) {
      this.log('napcat ws construct err: ' + ((e && e.message) || e));
      this.scheduleReconnect();
      return;
    }
    this.ws = ws;

    ws.addEventListener('open', () => {
      if (this.closed) {
        try { ws.close(); } catch {}
        return;
      }
      this.connected = true;
      this.reconnectDelayMs = 2000;
      if (this.offlineTimer) {
        clearTimeout(this.offlineTimer);
        this.offlineTimer = null;
      }
      const wasOfflineAlerted = this.offlineAlerted;
      this.offlineAlerted = false;
      this.log('napcat ws connected!');
      this.callApi('get_login_info', {})
        .then((info) => {
          if (info && info.user_id) {
            this.selfId = String(info.user_id);
            this.nickname = String(info.nickname || '');
            this.log(`napcat logged in as QQ=${this.selfId} (${this.nickname})`);
          }
          this.emit('ready', { selfId: this.selfId, nickname: this.nickname, recovered: wasOfflineAlerted });
        })
        .catch(() => {
          this.emit('ready', { selfId: this.selfId, nickname: this.nickname, recovered: wasOfflineAlerted });
        });
    });

    ws.addEventListener('message', (ev) => {
      const raw = typeof ev.data === 'string' ? ev.data : String(ev.data || '');
      let obj;
      try { obj = JSON.parse(raw); } catch { return; }
      if (!obj || typeof obj !== 'object') return;

      // 1. API 回包（echo 匹配）
      if (obj.echo && this.pendingEcho.has(obj.echo)) {
        const entry = this.pendingEcho.get(obj.echo);
        this.pendingEcho.delete(obj.echo);
        clearTimeout(entry.timer);
        if (obj.status === 'ok' || obj.retcode === 0) {
          entry.resolve(obj.data);
        } else {
          entry.reject(new Error(obj.message || obj.wording || `onebot retcode=${obj.retcode}`));
        }
        return;
      }

      // 2. 更新 self_id
      if (obj.self_id && !this.selfId) {
        this.selfId = String(obj.self_id);
      }

      // 3. 生命周期 / 心跳
      if (obj.post_type === 'meta_event') {
        if (obj.meta_event_type === 'heartbeat' && obj.status && obj.status.online === false) {
          this.armOfflineTimer('heartbeat_offline');
        }
        return;
      }

      // 4. 聊天消息事件
      if (obj.post_type === 'message') {
        const parsed = this.parseIncomingEvent(obj);
        if (parsed) this.emit('message', parsed);
      }
    });

    ws.addEventListener('close', (ev) => {
      const wasConnected = this.connected;
      this.connected = false;
      this.ws = null;
      this.rejectAllPending('ws_closed');
      if (!this.closed) {
        this.log(`napcat ws closed code=${ev.code || 0} reason=${ev.reason || ''}`);
        if (wasConnected) this.emit('disconnect', { code: ev.code, reason: ev.reason });
        this.armOfflineTimer('ws_closed');
        this.scheduleReconnect();
      }
    });

    ws.addEventListener('error', () => {
      // close 事件会紧接着触发重连
    });
  }

  armOfflineTimer(reason) {
    if (this.closed || this.offlineAlerted || this.offlineTimer) return;
    this.offlineTimer = setTimeout(() => {
      this.offlineTimer = null;
      if (!this.closed && !this.connected && !this.offlineAlerted) {
        this.offlineAlerted = true;
        this.emit('offline_alert', { reason, selfId: this.selfId });
      }
    }, this.offlineAlertMs);
    if (this.offlineTimer && typeof this.offlineTimer.unref === 'function') this.offlineTimer.unref();
  }

  scheduleReconnect() {
    if (this.closed || this.reconnectTimer) return;
    const wait = this.reconnectDelayMs;
    this.reconnectDelayMs = Math.min(30000, Math.round(this.reconnectDelayMs * 1.6));
    this.log(`napcat ws reconnecting in ${wait}ms...`);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, wait);
    if (this.reconnectTimer && typeof this.reconnectTimer.unref === 'function') this.reconnectTimer.unref();
  }

  rejectAllPending(reason) {
    for (const [k, entry] of this.pendingEcho.entries()) {
      clearTimeout(entry.timer);
      entry.reject(new Error(reason));
      this.pendingEcho.delete(k);
    }
  }

  parseIncomingEvent(ev) {
    const isGroup = ev.message_type === 'group';
    const userId = String(ev.user_id || '');
    const groupId = isGroup ? String(ev.group_id || '') : '';
    const selfId = String(ev.self_id || this.selfId || '');
    if (!userId || (selfId && userId === selfId)) return null;

    let textParts = [];
    let images = [];
    let mentionedSelf = false;
    let replyToId = '';

    if (Array.isArray(ev.message)) {
      for (const seg of ev.message) {
        if (!seg || typeof seg !== 'object') continue;
        const t = seg.type;
        const d = seg.data || {};
        if (t === 'text' && d.text) {
          textParts.push(String(d.text));
        } else if (t === 'at') {
          if (selfId && String(d.qq || '') === selfId) mentionedSelf = true;
        } else if (t === 'image') {
          const url = String(d.url || d.file || '').trim();
          if (url && /^https?:\/\//i.test(url)) {
            images.push({ url, file: String(d.file || 'image.jpg') });
          }
        } else if (t === 'reply' && d.id) {
          replyToId = String(d.id);
        }
      }
    } else if (typeof ev.raw_message === 'string' || typeof ev.message === 'string') {
      const raw = String(ev.raw_message || ev.message || '');
      if (selfId && raw.includes(`[CQ:at,qq=${selfId}`)) mentionedSelf = true;
      const imgRe = /\[CQ:image,[^\]]*url=([^,\]]+)/g;
      let m;
      while ((m = imgRe.exec(raw))) {
        const u = m[1].replace(/&amp;/g, '&').trim();
        if (/^https?:\/\//i.test(u)) images.push({ url: u, file: 'image.jpg' });
      }
      textParts.push(raw.replace(/\[CQ:[^\]]+\]/g, ''));
    }

    const text = textParts.join('').replace(/\s+/g, ' ').trim();
    if (!text && !images.length) return null;

    const sender = ev.sender || {};
    return {
      messageId: String(ev.message_id || ''),
      isGroup,
      userId,
      groupId,
      selfId,
      senderName: String(sender.card || sender.nickname || userId),
      text,
      images,
      mentionedSelf,
      replyToId,
      timestamp: Number(ev.time || 0) * 1000 || Date.now(),
    };
  }

  async callApi(action, params = {}, timeoutMs = 15000) {
    // 优先走已连接的 WebSocket，断线时降级 HTTP API
    if (this.ws && this.connected && this.ws.readyState === 1) {
      return new Promise((resolve, reject) => {
        const echo = `nb_${Date.now().toString(36)}_${++this.echoSeq}`;
        const timer = setTimeout(() => {
          this.pendingEcho.delete(echo);
          reject(new Error(`onebot ws api timeout: ${action}`));
        }, timeoutMs);
        this.pendingEcho.set(echo, { resolve, reject, timer });
        try {
          this.ws.send(JSON.stringify({ action, params, echo }));
        } catch (e) {
          clearTimeout(timer);
          this.pendingEcho.delete(echo);
          reject(e);
        }
      });
    }

    if (!this.httpUrl) throw new Error('napcat ws disconnected and no httpUrl configured');
    const headers = { 'Content-Type': 'application/json; charset=utf-8' };
    if (this.token) headers.Authorization = 'Bearer ' + this.token;
    const res = await fetch(`${this.httpUrl}/${action}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(params || {}),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const json = await res.json().catch(() => null);
    if (!res.ok || !json || (json.status !== 'ok' && json.retcode !== 0)) {
      throw new Error((json && (json.message || json.wording)) || `http ${res.status}`);
    }
    return json.data;
  }

  async sendPrivateMsg(userId, text, replyMsgId = '') {
    const message = [];
    if (replyMsgId) message.push({ type: 'reply', data: { id: String(replyMsgId) } });
    message.push({ type: 'text', data: { text: String(text || '') } });
    return this.callApi('send_private_msg', { user_id: Number(userId) || userId, message });
  }

  async sendGroupMsg(groupId, text, { replyMsgId = '', atUserId = '' } = {}) {
    const message = [];
    if (replyMsgId) message.push({ type: 'reply', data: { id: String(replyMsgId) } });
    if (atUserId) {
      message.push({ type: 'at', data: { qq: String(atUserId) } });
      message.push({ type: 'text', data: { text: ' ' } });
    }
    message.push({ type: 'text', data: { text: String(text || '') } });
    return this.callApi('send_group_msg', { group_id: Number(groupId) || groupId, message });
  }

  async sendChunkedReply({ isGroup, userId, groupId, replyMsgId = '', text, jitter = true }) {
    const chunks = splitLongText(text, this.maxChunkChars);
    if (!chunks.length) return;
    if (jitter) {
      await sleep(550 + Math.floor(Math.random() * 750));
    }
    for (let i = 0; i < chunks.length; i += 1) {
      const part = chunks.length > 1 ? `${chunks[i]}\n（${i + 1}/${chunks.length}）` : chunks[i];
      if (isGroup) {
        await this.sendGroupMsg(groupId, part, {
          replyMsgId: i === 0 ? replyMsgId : '',
          atUserId: i === 0 && !replyMsgId ? userId : '',
        });
      } else {
        await this.sendPrivateMsg(userId, part, i === 0 ? replyMsgId : '');
      }
      if (i < chunks.length - 1) {
        await sleep(1100 + Math.floor(Math.random() * 500));
      }
    }
  }

  close() {
    this.closed = true;
    this.connected = false;
    if (this.reconnectTimer) { clearTimeout(this.reconnectTimer); this.reconnectTimer = null; }
    if (this.offlineTimer) { clearTimeout(this.offlineTimer); this.offlineTimer = null; }
    this.rejectAllPending('client_closed');
    if (this.ws) {
      try { this.ws.close(); } catch {}
      this.ws = null;
    }
  }
}

module.exports = {
  NapCatClient,
  splitLongText,
};
