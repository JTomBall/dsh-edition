/* ===========================================================================
 * 大肥鱼自用版 · Apple Watch / iPhone 快捷指令原生对讲网关（Windows 本机）
 * ---------------------------------------------------------------------------
 * 彻底绕开第三方 Apple Watch Telegram 小程序的麦克风卡死问题：
 * - 走 Apple Watch 原生「快捷指令 + 系统听写」（与语音备忘录同源原生 Mic）
 * - 与 Mac mini 永续中枢 100% 同协议（POST /api/watch/coach 与 POST /api/agy）
 * - 支持：
 *   1. 同步原声对讲（?audio=1 / returnAudio: true）：直接返回外部云端声源 API 语音流
 *   2. 异步防超时模式（?async=1 / async: true）：1 秒内秒回执，后台算完自动推送 Telegram + Bark + 桌面气泡
 *   3. 大肥鱼 ↔ 哈基米 喊名无缝接棒（喊「大肥鱼…」0 哈基米消耗，喊「哈基米…」直连参谋）
 * - 安全边界：严格 Bearer / X-FishPet-Token 鉴权，令牌自动生成并仅保存在本地 user-accounts/watch-intercom.json
 * =========================================================================== */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');

function readJsonSafe(file, fallback) {
  try {
    if (file && fs.existsSync(file)) {
      return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) || fallback;
    }
  } catch {}
  return fallback;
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

function detectPrimaryLanIp() {
  try {
    const nets = os.networkInterfaces();
    const candidates = [];
    for (const [name, addrs] of Object.entries(nets || {})) {
      for (const a of (addrs || [])) {
        if (!a || a.family !== 'IPv4' || a.internal) continue;
        if (a.address.startsWith('169.254.')) continue;
        const prio = /^192\.168\./.test(a.address) ? 1 : (/^100\./.test(a.address) ? 2 : (/^10\./.test(a.address) ? 3 : 4));
        candidates.push({ name, ip: a.address, prio });
      }
    }
    candidates.sort((a, b) => a.prio - b.prio);
    return candidates[0] ? candidates[0].ip : '127.0.0.1';
  } catch {
    return '127.0.0.1';
  }
}

function resolveWatchHandoff(text, petName = '大肥鱼') {
  const s = String(text || '').trim();
  if (!s) return null;
  const fishRe = new RegExp(`^(?:喂|嘿|嗨|请问|找|喊|叫|切换?给?|交给?|转给?)?(?:${petName}|肥鱼|小鱼)(?:[，,：:。！!\\s]+(.*))?$`, 'i');
  const agyRe = /^(?:喂|嘿|嗨|请问|找|喊|叫|切换?给?|交给?|转给?)?(?:哈基米|参谋|反重力|首席参谋|agy)(?:[，,：:。！!\s]+(.*))?$/i;
  const fm = s.match(fishRe);
  if (fm) {
    const rest = String(fm[1] || '').trim();
    return { toTarget: 'chat', switchOnly: !rest, forwardedText: rest };
  }
  const am = s.match(agyRe);
  if (am) {
    const rest = String(am[1] || '').trim();
    return { toTarget: 'agy', switchOnly: !rest, forwardedText: rest };
  }
  return null;
}

function readJsonBody(req, maxBytes = 256 * 1024) {
  return new Promise((resolve) => {
    let raw = '';
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size <= maxBytes) raw += chunk.toString('utf8');
    });
    req.on('end', () => {
      if (!raw.trim()) return resolve({});
      try {
        const parsed = JSON.parse(raw);
        resolve(parsed && typeof parsed === 'object' ? parsed : { text: String(parsed) });
      } catch {
        // 兼容 Shortcuts 直接发纯文本 body
        resolve({ text: raw.trim() });
      }
    });
    req.on('error', () => resolve({}));
  });
}

function createWatchIntercomServer({
  configFile,
  petName = '大肥鱼',
  log = () => {},
  askAgy = null,
  askFish = null,
  synthesizeAudio = null,
  deliverAsyncResult = null,
  emitDesktopChat = null,
} = {}) {
  let cfg = readJsonSafe(configFile, null);
  let dirty = false;
  if (!cfg || typeof cfg !== 'object') {
    cfg = {};
    dirty = true;
  }
  if (typeof cfg.enabled !== 'boolean') { cfg.enabled = true; dirty = true; }
  if (!Number.isFinite(Number(cfg.port)) || Number(cfg.port) < 1024) { cfg.port = 18790; dirty = true; }
  if (!cfg.apiToken || String(cfg.apiToken).length < 16) {
    cfg.apiToken = crypto.randomBytes(16).toString('hex');
    dirty = true;
  }
  if (dirty) writeJsonSafe(configFile, cfg);

  let server = null;
  let watchTarget = 'agy'; // 默认直连哈基米，喊「大肥鱼」切换 0 哈基米消耗

  function sendJson(res, code, obj) {
    res.writeHead(code, {
      'Content-Type': 'application/json; charset=utf-8',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type, X-FishPet-Token',
      'Cache-Control': 'no-store',
    });
    res.end(JSON.stringify(obj));
  }

  async function sendAudioOrJson(res, { text, target, wantAudio, statusCode = 200, isAsync = false, handoff = false }) {
    const cleanText = String(text || '').trim();
    if (wantAudio && typeof synthesizeAudio === 'function' && cleanText) {
      try {
        const v = await synthesizeAudio(cleanText);
        if (v && v.audio) {
          res.writeHead(statusCode, {
            'Content-Type': v.mime || 'audio/mpeg',
            'Content-Length': v.audio.length,
            'X-FishPet-Target': target || watchTarget,
            'X-FishPet-Text': encodeURIComponent(cleanText.slice(0, 600)),
            ...(isAsync ? { 'X-FishPet-Async': '1' } : {}),
            'Cache-Control': 'no-store',
          });
          res.end(v.audio);
          return;
        }
      } catch (e) {
        log('watch_intercom tts err: ' + ((e && e.message) || e));
      }
    }
    sendJson(res, statusCode, {
      ok: true,
      accepted: Boolean(isAsync),
      async: Boolean(isAsync),
      target: target || watchTarget,
      handoff: Boolean(handoff),
      text: cleanText,
    });
  }

  async function handleRequest(req, res) {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Headers': 'Authorization, Content-Type, X-FishPet-Token',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      });
      res.end();
      return;
    }

    const u = new URL(req.url || '/', 'http://127.0.0.1');
    if (u.pathname === '/api/health' && req.method === 'GET') {
      return sendJson(res, 200, {
        ok: true,
        mode: 'windows-watch-intercom',
        hostname: os.hostname(),
        lanIp: detectPrimaryLanIp(),
        port: cfg.port,
        target: watchTarget,
      });
    }

    // 鉴权（Bearer / X-FishPet-Token / ?token=）
    const auth = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim()
      || String(req.headers['x-fishpet-token'] || '').trim()
      || String(u.searchParams.get('token') || '').trim();
    if (!cfg.apiToken || auth !== cfg.apiToken) {
      return sendJson(res, 401, { ok: false, error: 'unauthorized' });
    }

    if (req.method !== 'POST') {
      return sendJson(res, 405, { ok: false, error: 'method-not-allowed' });
    }

    const body = await readJsonBody(req);
    const rawQ = String(body.text || body.prompt || body.q || '').trim();
    if (!rawQ) {
      return sendJson(res, 400, { ok: false, error: 'empty-text' });
    }

    const isAgyOnly = u.pathname === '/api/agy';
    const isCoach = u.pathname === '/api/watch/coach' || u.pathname === '/api/ask';
    if (!isAgyOnly && !isCoach) {
      return sendJson(res, 404, { ok: false, error: 'not-found' });
    }

    const isAsync = body.async === true || u.searchParams.get('async') === '1';
    const wantAudio = isAgyOnly
      ? (body.returnAudio === true || u.searchParams.get('audio') === '1')
      : (body.returnAudio === true || u.searchParams.get('audio') === '1');

    let targetNow = isAgyOnly ? 'agy' : (u.pathname === '/api/ask' ? 'chat' : watchTarget);
    let activeQ = rawQ;
    let handoffPrefix = '';
    let switched = false;

    if (u.pathname === '/api/watch/coach') {
      if (body.target === 'agy' || body.target === 'chat') {
        watchTarget = body.target;
        targetNow = body.target;
      }
      const handoff = resolveWatchHandoff(rawQ, petName);
      if (handoff) {
        switched = handoff.toTarget !== watchTarget;
        watchTarget = handoff.toTarget;
        targetNow = watchTarget;
        if (handoff.switchOnly) {
          const ack = switched
            ? (targetNow === 'chat'
              ? `${petName}接棒啦！现在归我听你指挥，不花哈基米额度，直接说事儿吧！`
              : '哈基米接棒就位！我在听，直接说吧！')
            : (targetNow === 'chat'
              ? `${petName}本来就在接听啦，直接说事儿吧！`
              : '哈基米本来就在听着呢，直接说吧！');
          return await sendAudioOrJson(res, { text: ack, target: targetNow, wantAudio, handoff: switched });
        }
        if (switched) {
          handoffPrefix = targetNow === 'chat' ? `${petName}接棒！` : '哈基米接棒！';
        }
        activeQ = handoff.forwardedText || rawQ;
      }
    }

    const runTargetTask = async (isBg) => {
      if (targetNow === 'chat') {
        if (typeof askFish !== 'function') return `${petName}当前未接通本地问答通道。`;
        const promptFish = isBg
          ? `[来自 Apple Watch 后台对讲任务：请简洁清晰回答]\n${activeQ}`
          : `[来自 Apple Watch 实时对讲机：请用2到4句简洁口语化中文直接回复，不要带Markdown符号，方便手表播报]\n${activeQ}`;
        const r = await askFish(promptFish);
        return String((r && r.text) || r || '').trim() || '收到啦，但我刚才走神了一下，再说一遍嘛～';
      }
      if (typeof askAgy !== 'function') return '哈基米桥接当前不可用。';
      const promptAgy = isBg
        ? `[主人通过 Apple Watch 原生快捷指令发来对讲任务，处理完将推送回手表通知，请给出清晰结论]\n${activeQ}`
        : `[主人通过 Apple Watch 原生语音对讲机提问！请用2到4句简洁口语化中文直接回复，不要带Markdown符号，方便手表播报]\n${activeQ}`;
      const r = await askAgy(promptAgy, {
        forceNew: body.forceNew === true,
        includeContext: body.includeContext !== false,
      });
      if (!r || !r.ok) {
        return `⚠️ 哈基米暂时没接上：${(r && r.error) || '未知错误'}`;
      }
      return String(r.text || '').trim() || '（哈基米已处理完，未返回文本）';
    };

    log(`watch_intercom req path=${u.pathname} target=${targetNow} async=${isAsync} audio=${wantAudio} q=${activeQ.slice(0, 32)}`);

    if (isAsync) {
      const ackText = handoffPrefix
        ? `${handoffPrefix}收到！我正在后台处理，弄完立刻推你手表通知！`
        : (targetNow === 'chat'
          ? `收到啦，${petName}正在后台帮你处理，弄完立刻推你通知！`
          : '收到！哈基米正在后台处理，弄完立刻把结果推回你手表！');
      (async () => {
        try {
          const reply = await runTargetTask(true);
          if (typeof deliverAsyncResult === 'function') {
            await deliverAsyncResult({ target: targetNow, question: activeQ, reply });
          }
          if (body.speakLocal === true && typeof emitDesktopChat === 'function') {
            emitDesktopChat(reply.slice(0, 220));
          }
        } catch (err) {
          log('watch_intercom async err: ' + ((err && err.message) || err));
        }
      })();
      return await sendAudioOrJson(res, {
        text: ackText,
        target: targetNow,
        wantAudio,
        statusCode: 202,
        isAsync: true,
        handoff: switched,
      });
    }

    try {
      const reply = await runTargetTask(false);
      const finalSpoken = handoffPrefix ? `${handoffPrefix}${reply}` : reply;
      if (body.speakLocal === true && typeof emitDesktopChat === 'function') {
        emitDesktopChat(finalSpoken.slice(0, 220));
      }
      return await sendAudioOrJson(res, {
        text: finalSpoken,
        target: targetNow,
        wantAudio,
        statusCode: 200,
        handoff: switched,
      });
    } catch (err) {
      log('watch_intercom sync err: ' + ((err && err.message) || err));
      return sendJson(res, 500, { ok: false, error: (err && err.message) || String(err) });
    }
  }

  function start() {
    if (!cfg.enabled || server) return;
    try {
      server = http.createServer((req, res) => {
        handleRequest(req, res).catch((err) => {
          log('watch_intercom unhandled err: ' + ((err && err.message) || err));
          try { sendJson(res, 500, { ok: false, error: 'internal-error' }); } catch {}
        });
      });
      server.on('error', (err) => {
        log('watch_intercom listen err: ' + ((err && err.message) || err));
        server = null;
      });
      server.listen(cfg.port, '0.0.0.0', () => {
        log(`watch_intercom listening on 0.0.0.0:${cfg.port} (lan=${detectPrimaryLanIp()})`);
      });
    } catch (e) {
      log('watch_intercom start failed: ' + ((e && e.message) || e));
    }
  }

  function stop() {
    if (!server) return;
    try { server.close(); } catch {}
    server = null;
  }

  function formatStatusText() {
    const ip = detectPrimaryLanIp();
    const running = Boolean(server && server.listening);
    const masked = cfg.apiToken ? `${cfg.apiToken.slice(0, 4)}…${cfg.apiToken.slice(-4)}` : '未生成';
    return [
      '⌚ Apple Watch 原生快捷指令对讲网关（Windows 本机）',
      `• 运行状态：${running ? `🟢 监听中（0.0.0.0:${cfg.port}）` : '🔴 未运行'}`,
      `• 当前接听对象：${watchTarget === 'agy' ? '🧠 哈基米（喊「大肥鱼…」可随时切换）' : `🐟 ${petName}（喊「哈基米…」可随时切换）`}`,
      `• 异步防超时接口（推荐）：http://${ip}:${cfg.port}/api/watch/coach?async=1`,
      `• 同步原声语音接口（短答）：http://${ip}:${cfg.port}/api/watch/coach?audio=1`,
      `• 直连哈基米接口：http://${ip}:${cfg.port}/api/agy?async=1`,
      `• Bearer 令牌：${masked}（完整令牌存在本机 user-accounts/watch-intercom.json）`,
    ].join('\n');
  }

  return {
    start,
    stop,
    getConfig: () => ({ enabled: cfg.enabled, port: cfg.port, lanIp: detectPrimaryLanIp(), configFile }),
    formatStatusText,
    isListening: () => Boolean(server && server.listening),
  };
}

module.exports = {
  createWatchIntercomServer,
  detectPrimaryLanIp,
  resolveWatchHandoff,
};
