/* ===========================================================================
 * DSH 本地桥接（fishpet-bridge）+ DeepSeek 官方 API 安全沙箱双引擎适配器
 * ---------------------------------------------------------------------------
 * 1. Master 模式（仅 ownerQQs 允许）：
 *    直连本机 DSH 的 fishpet-bridge（复用 ../app/agent_transport.js），支持 work/chat 通道、
 *    SSE 流式等待最终结果、/stop 随时中断。
 * 2. Safe API 模式（访客好友 / 白名单 QQ 群强制使用，主人也可手动切入）：
 *    走 DeepSeek 官方 Chat API，按会话隔离上下文，零本机文件/Shell 权限，绝不泄露隐私。
 * =========================================================================== */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const APP_DIR = path.resolve(__dirname, '..', 'app');
const { AgentTransport } = require(path.join(APP_DIR, 'agent_transport'));

function stripDsmlArtifacts(raw) {
  let s = String(raw || '');
  s = s.replace(/<｜DSML｜[\s\S]*?<\/｜DSML｜[^>]+>/g, '');
  s = s.replace(/<｜[^｜]+｜>/g, '');
  return s.trim();
}

function loadFallbackDeepSeekKey(explicitKey = '') {
  if (explicitKey && String(explicitKey).trim().startsWith('sk-')) {
    return String(explicitKey).trim();
  }
  const candidates = [];
  if (process.env.APPDATA) {
    candidates.push(path.join(process.env.APPDATA, 'fishpet', 'user-accounts', 'deepseek-balance.json'));
  }
  candidates.push(path.join(os.homedir(), 'fishpet-hub-data', 'user-accounts', 'deepseek-balance.json'));
  for (const p of candidates) {
    try {
      if (!fs.existsSync(p)) continue;
      const j = JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, ''));
      if (j && typeof j.apiKey === 'string' && j.apiKey.trim().startsWith('sk-')) {
        return j.apiKey.trim();
      }
    } catch {}
  }
  return '';
}

class DshBridgeAdapter {
  constructor(options = {}) {
    this.log = typeof options.log === 'function' ? options.log : () => {};
    this.dshEndpoint = String(options.dshEndpoint || '').trim();
    this.dshToken = String(options.dshToken || '').trim();
    this.deepseekApiKey = String(options.deepseekApiKey || '').trim();
    this.deepseekModel = String(options.deepseekModel || 'deepseek-chat').trim();
    this.guestSystemPrompt = String(
      options.guestSystemPrompt
      || '你是一个在 QQ 上友善、机智、简洁的 AI 助手。回答自然口语化、重点清晰、不啰嗦。你没有访问宿主机电脑文件的权限。'
    );
    this.maxHistoryTurns = Math.max(4, Math.min(30, Number(options.maxHistoryTurns) || 12));

    this.transport = new AgentTransport({
      endpoint: this.dshEndpoint || undefined,
      token: this.dshToken || undefined,
      log: (msg) => this.log('[dsh-transport] ' + msg),
    });

    this.streams = new Map(); // channel -> { handle, connected, waiter, buf }
    this.guestHistory = new Map(); // chatKey -> [{ role, content }]
  }

  ensureChannelStream(channel = 'work') {
    const ch = channel === 'chat' ? 'chat' : 'work';
    if (this.streams.has(ch)) return this.streams.get(ch);

    const slot = {
      channel: ch,
      connected: false,
      waiter: null,
      buf: { messages: [], delta: '' },
      handle: null,
    };

    slot.handle = this.transport.stream({
      channel: ch,
      onEvent: (frame) => {
        if (!frame || typeof frame !== 'object') return;
        if (frame.kind === 'connection') {
          slot.connected = Boolean(frame.connected);
          return;
        }
        if (frame.kind !== 'event') return;
        const type = String(frame.type || '');
        const data = frame.data && typeof frame.data === 'object' ? frame.data : {};

        if (type === 'turn/start') {
          slot.buf = { messages: [], delta: '' };
          return;
        }
        if (type === 'assistant/message' && typeof data.text === 'string' && data.text.trim()) {
          const clean = stripDsmlArtifacts(data.text);
          if (clean) slot.buf.messages.push(clean);
          return;
        }
        if (type === 'assistant/delta' && typeof data.delta === 'string') {
          slot.buf.delta += data.delta;
          return;
        }
        if (type === 'turn/end' || type === 'turn/error') {
          const reasonKind = String(
            (data.reason && typeof data.reason === 'object' ? data.reason.kind : data.reason)
            || (type === 'turn/error' ? 'error' : 'completed')
          ).toLowerCase();
          const isError = type === 'turn/error' || /^(error|failed|aborted|blocked)$/i.test(reasonKind);
          let finalText = slot.buf.messages.length
            ? slot.buf.messages[slot.buf.messages.length - 1]
            : stripDsmlArtifacts(slot.buf.delta);
          if (!finalText && isError) {
            finalText = String(data.error || data.message || (data.reason && data.reason.message) || reasonKind || '执行异常').trim();
          }
          slot.buf = { messages: [], delta: '' };

          if (slot.waiter) {
            const w = slot.waiter;
            slot.waiter = null;
            clearTimeout(w.timer);
            w.resolve({
              ok: !isError,
              aborted: reasonKind === 'aborted' || reasonKind === 'cancelled',
              reasonKind,
              text: finalText || (isError ? '⚠️ DSH 本轮执行未完成。' : '（DSH 已完成处理，无文本输出）'),
            });
          }
        }
      },
    });

    this.streams.set(ch, slot);
    return slot;
  }

  async checkDshStatus() {
    try {
      const st = await this.transport.status();
      return { ok: Boolean(st && st.connected), raw: st };
    } catch (e) {
      return { ok: false, error: (e && e.message) || 'unreachable' };
    }
  }

  async askDsh(prompt, { channel = 'work', timeoutMs = 180000 } = {}) {
    const ch = channel === 'chat' ? 'chat' : 'work';
    const slot = this.ensureChannelStream(ch);
    if (slot.waiter) {
      return { ok: false, busy: true, text: `DSH（${ch} 通道）正在处理上一条任务，稍等或发 /stop 中断～` };
    }

    const st = await this.checkDshStatus();
    if (!st.ok) {
      return {
        ok: false,
        offline: true,
        text: '⚠️ 本机 DSH（fishpet-bridge）当前未连接，请确认电脑上的 DeepSeek Harness 已启动（也可发 /mode api 切到云端 DeepSeek API 直连模式）。',
      };
    }

    const sendRes = await this.transport.send({
      text: prompt,
      channel: ch,
      mode: 'queue',
    });
    if (!sendRes || !sendRes.ok) {
      return {
        ok: false,
        text: `⚠️ 发送给 DSH 失败：${(sendRes && sendRes.error) || 'unknown'}`,
      };
    }

    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (slot.waiter) {
          slot.waiter = null;
          resolve({
            ok: false,
            timeout: true,
            text: `⏳ DSH 处理超过 ${Math.round(timeoutMs / 1000)} 秒仍在后台运行，请稍后查看电脑或发 /stop 中断。`,
          });
        }
      }, timeoutMs);
      slot.waiter = { resolve, timer };
    });
  }

  async cancelDsh(channel = 'work') {
    const ch = channel === 'chat' ? 'chat' : 'work';
    const slot = this.streams.get(ch);
    const res = await this.transport.cancel({ channel: ch });
    if (slot && slot.waiter) {
      const w = slot.waiter;
      slot.waiter = null;
      clearTimeout(w.timer);
      w.resolve({ ok: false, aborted: true, text: '⏹ 已按指令中断当前 DSH 任务。' });
    }
    return Boolean(res && res.ok);
  }

  clearGuestHistory(chatKey) {
    this.guestHistory.delete(String(chatKey || ''));
  }

  async askDeepSeekApi(chatKey, userText, { systemPrompt = '' } = {}) {
    const apiKey = loadFallbackDeepSeekKey(this.deepseekApiKey);
    if (!apiKey) {
      return {
        ok: false,
        text: '⚠️ 未配置 DeepSeek API Key，暂无法使用安全 API 对话模式。',
      };
    }
    const key = String(chatKey || 'default');
    const hist = this.guestHistory.get(key) || [];
    hist.push({ role: 'user', content: String(userText || '').slice(0, 4000) });
    while (hist.length > this.maxHistoryTurns * 2) hist.shift();

    const messages = [
      { role: 'system', content: systemPrompt || this.guestSystemPrompt },
      ...hist,
    ];

    try {
      const res = await fetch('https://api.deepseek.com/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer ' + apiKey,
        },
        body: JSON.stringify({
          model: this.deepseekModel,
          messages,
          temperature: 0.7,
          max_tokens: 1200,
        }),
        signal: AbortSignal.timeout(60000),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json || !json.choices || !json.choices[0]) {
        const msg = (json && json.error && json.error.message) || `HTTP ${res.status}`;
        hist.pop();
        return { ok: false, text: `⚠️ DeepSeek API 调用失败：${msg}` };
      }
      const reply = String((json.choices[0].message && json.choices[0].message.content) || '').trim();
      if (reply) {
        hist.push({ role: 'assistant', content: reply });
        while (hist.length > this.maxHistoryTurns * 2) hist.shift();
        this.guestHistory.set(key, hist);
      }
      return { ok: true, text: reply || '（空回复）' };
    } catch (e) {
      hist.pop();
      return { ok: false, text: `⚠️ DeepSeek API 请求超时或网络异常：${(e && e.message) || e}` };
    }
  }

  close() {
    for (const slot of this.streams.values()) {
      if (slot.waiter) {
        clearTimeout(slot.waiter.timer);
        slot.waiter = null;
      }
      try { slot.handle && slot.handle.close(); } catch {}
    }
    this.streams.clear();
  }
}

module.exports = {
  DshBridgeAdapter,
  stripDsmlArtifacts,
};
