/* ===========================================================================
 * DSH ↔ NapCatQQ (OneBot v11) 独立桥接守护进程
 * ---------------------------------------------------------------------------
 * 特点：
 * 1. 与大肥鱼桌宠完全解耦，独立进程运行、零外部 npm 依赖（Node 22+ / Electron Node 即跑）
 * 2. 严格白名单与权限分级：
 *    - ownerQQs（你的主力 QQ 大号）：私聊直连本机 DSH（work/chat/api 可切），支持图片落盘给 DSH
 *    - allowedFriendQQs / allowedGroupIds：严格沙箱隔离（仅走云端 DeepSeek API，零电脑权限）
 *    - 非白名单：100% 静默丢弃
 * 3. 防风控：拟人延迟、长消息分段、单会话并发锁与限流
 * 4. 掉线告警：NapCat 持续掉线 > 60s 自动借用本机 Telegram + Bark 通知重新扫码
 * =========================================================================== */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const { NapCatClient } = require('./napcat_client');
const { DshBridgeAdapter } = require('./dsh_client');

const APP_DIR = path.resolve(__dirname, '..', 'app');
const { createDeepSeekBalance } = require(path.join(APP_DIR, 'deepseek_balance'));

const BASE_DIR = __dirname;
const CONFIG_FILE = path.join(BASE_DIR, 'config.json');
const EXAMPLE_FILE = path.join(BASE_DIR, 'config.example.json');
const LOG_DIR = path.join(BASE_DIR, 'logs');
const INBOX_DIR = path.join(BASE_DIR, 'inbox');

fs.mkdirSync(LOG_DIR, { recursive: true });
fs.mkdirSync(INBOX_DIR, { recursive: true });

function log(msg) {
  const line = `[${new Date().toISOString()}] ${msg}\n`;
  process.stdout.write(line);
  try {
    fs.appendFileSync(path.join(LOG_DIR, 'qq-bridge.log'), line, 'utf8');
  } catch {}
}

function loadOrBootstrapConfig() {
  if (!fs.existsSync(CONFIG_FILE)) {
    let tpl = {
      napcat: {
        wsUrl: 'ws://127.0.0.1:3001',
        httpUrl: 'http://127.0.0.1:3000',
        token: crypto.randomBytes(16).toString('hex'),
        offlineAlertMs: 60000,
      },
      dsh: {
        defaultOwnerMode: 'work',
        endpoint: '',
        token: '',
        timeoutMs: 180000,
        fallbackToApiWhenOffline: true,
      },
      deepseekApi: {
        apiKey: '',
        model: 'deepseek-chat',
        guestSystemPrompt: '你是一个在 QQ 上友善、机智、简洁的 AI 助手。回答自然口语化、重点清晰。',
      },
      whitelist: {
        ownerQQs: [],
        allowedFriendQQs: [],
        allowedGroupIds: [],
        groupRequireAt: true,
        groupPrefix: '/ask',
      },
      rateLimit: {
        minIntervalMs: 2500,
        maxChunkChars: 1100,
      },
    };
    if (fs.existsSync(EXAMPLE_FILE)) {
      try {
        const ex = JSON.parse(fs.readFileSync(EXAMPLE_FILE, 'utf8'));
        tpl = { ...tpl, ...ex, napcat: { ...tpl.napcat, ...(ex.napcat || {}), token: crypto.randomBytes(16).toString('hex') } };
      } catch {}
    }
    fs.writeFileSync(CONFIG_FILE, JSON.stringify(tpl, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
    log(`首次运行：已自动生成本地配置文件 ${CONFIG_FILE}（已生成随机 OneBot Token，请填入 ownerQQs 后重启）`);
  }
  return JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8').replace(/^\uFEFF/, ''));
}

async function notifyOwnerViaFishPetChannels(title, body) {
  const candidates = [];
  if (process.env.APPDATA) candidates.push(path.join(process.env.APPDATA, 'fishpet', 'pet-notify.json'));
  candidates.push(path.join(os.homedir(), 'fishpet-hub-data', 'pet-notify.json'));
  let cfg = null;
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) {
        cfg = JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, ''));
        break;
      }
    } catch {}
  }
  if (!cfg) return;

  if (cfg.telegram && cfg.telegram.botToken && cfg.telegram.chatId) {
    try {
      await fetch(`https://api.telegram.org/bot${cfg.telegram.botToken}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: String(cfg.telegram.chatId), text: `${title}\n\n${body}` }),
        signal: AbortSignal.timeout(10000),
      });
    } catch (e) {
      log('tg alert err: ' + ((e && e.message) || e));
    }
  }
  if (cfg.bark && cfg.bark.serverUrl && cfg.bark.deviceKey) {
    try {
      const base = String(cfg.bark.serverUrl).replace(/\/+$/, '');
      await fetch(`${base}/${encodeURIComponent(cfg.bark.deviceKey)}/${encodeURIComponent(title)}/${encodeURIComponent(body)}`, {
        signal: AbortSignal.timeout(10000),
      });
    } catch (e) {
      log('bark alert err: ' + ((e && e.message) || e));
    }
  }
}

async function downloadImageToInbox(url, prefix = 'qq') {
  const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  const ct = String(res.headers.get('content-type') || '').toLowerCase();
  const ext = ct.includes('png') ? '.png' : (ct.includes('webp') ? '.webp' : (ct.includes('gif') ? '.gif' : '.jpg'));
  const filePath = path.join(INBOX_DIR, `${Date.now()}-${prefix}-${crypto.randomBytes(3).toString('hex')}${ext}`);
  fs.writeFileSync(filePath, buf);
  return filePath;
}

function createBridge(customCfg = null) {
  const cfg = customCfg || loadOrBootstrapConfig();
  const wl = cfg.whitelist || {};
  const ownerSet = new Set((wl.ownerQQs || []).map((x) => String(x).trim()).filter(Boolean));
  const friendSet = new Set((wl.allowedFriendQQs || []).map((x) => String(x).trim()).filter(Boolean));
  const groupSet = new Set((wl.allowedGroupIds || []).map((x) => String(x).trim()).filter(Boolean));
  const groupRequireAt = wl.groupRequireAt !== false;
  const groupPrefix = String(wl.groupPrefix || '/ask').trim();
  const minIntervalMs = Math.max(800, Number((cfg.rateLimit && cfg.rateLimit.minIntervalMs) || 2500));

  let ownerMode = String((cfg.dsh && cfg.dsh.defaultOwnerMode) || 'work').toLowerCase();
  if (!['work', 'chat', 'api'].includes(ownerMode)) ownerMode = 'work';

  const napcat = new NapCatClient({
    wsUrl: cfg.napcat && cfg.napcat.wsUrl,
    httpUrl: cfg.napcat && cfg.napcat.httpUrl,
    token: cfg.napcat && cfg.napcat.token,
    offlineAlertMs: cfg.napcat && cfg.napcat.offlineAlertMs,
    maxChunkChars: cfg.rateLimit && cfg.rateLimit.maxChunkChars,
    log,
  });

  const dsh = new DshBridgeAdapter({
    dshEndpoint: cfg.dsh && cfg.dsh.endpoint,
    dshToken: cfg.dsh && cfg.dsh.token,
    deepseekApiKey: cfg.deepseekApi && cfg.deepseekApi.apiKey,
    deepseekModel: cfg.deepseekApi && cfg.deepseekApi.model,
    guestSystemPrompt: cfg.deepseekApi && cfg.deepseekApi.guestSystemPrompt,
    log,
  });

  const balCfgPath = process.env.APPDATA
    ? path.join(process.env.APPDATA, 'fishpet', 'user-accounts', 'deepseek-balance.json')
    : path.join(os.homedir(), 'fishpet-hub-data', 'user-accounts', 'deepseek-balance.json');
  const dsBalance = createDeepSeekBalance({ configFile: balCfgPath, hostLabel: 'QQ 独立桥接', log });

  const busyChats = new Set();
  const lastReplyAt = new Map();

  function classifyAccess(ev) {
    if (!ev) return { allowed: false };
    const isOwner = ownerSet.has(ev.userId);
    if (!ev.isGroup) {
      if (isOwner) return { allowed: true, role: 'owner', chatKey: `p:${ev.userId}` };
      if (friendSet.has(ev.userId)) return { allowed: true, role: 'guest', chatKey: `p:${ev.userId}` };
      return { allowed: false };
    }
    // 群聊：必须在白名单群内，且满足 @小号 或前缀触发；群内一律强制走安全沙箱，绝不暴露本机 DSH 写权限
    if (!groupSet.has(ev.groupId)) return { allowed: false };
    const hasPrefix = groupPrefix && ev.text.startsWith(groupPrefix);
    if (groupRequireAt && !ev.mentionedSelf && !hasPrefix && !ev.text.startsWith('/')) {
      return { allowed: false };
    }
    return { allowed: true, role: 'group_safe', chatKey: `g:${ev.groupId}` };
  }

  async function handleMessage(ev) {
    const access = classifyAccess(ev);
    if (!access.allowed) return;

    const now = Date.now();
    const prev = lastReplyAt.get(access.chatKey) || 0;
    if (now - prev < minIntervalMs && access.role !== 'owner') {
      return;
    }

    let text = ev.text;
    if (ev.isGroup && groupPrefix && text.startsWith(groupPrefix)) {
      text = text.slice(groupPrefix.length).trim();
    }

    // 通用指令处理
    if (/^\/help$/i.test(text)) {
      const help = access.role === 'owner'
        ? [
            '🤖 DSH ↔ QQ 独立桥接（主人通道）',
            `• 当前模式：${ownerMode}（work=DSH主工作区 / chat=DSH陪聊 / api=云端安全直连）`,
            '• /mode work|chat|api — 切换对话引擎',
            '• /stop — 立即中断当前 DSH 执行',
            '• /new — 清空云端 API 模式的上下文',
            '• /status — 查看 NapCat + DSH + 余额状态',
            '• /balance — 查询 DeepSeek 实时余额',
          ].join('\n')
        : '🤖 QQ 助手在线！直接发消息（群里 @我）即可对话；发 /new 可开启新话题。';
      await napcat.sendChunkedReply({ isGroup: ev.isGroup, userId: ev.userId, groupId: ev.groupId, replyMsgId: ev.messageId, text: help, jitter: false });
      return;
    }

    if (/^\/new$/i.test(text)) {
      dsh.clearGuestHistory(access.chatKey);
      await napcat.sendChunkedReply({ isGroup: ev.isGroup, userId: ev.userId, groupId: ev.groupId, replyMsgId: ev.messageId, text: '✨ 已开启新话题上下文～', jitter: false });
      return;
    }

    if (access.role === 'owner') {
      const modeM = text.match(/^\/mode(?:\s+(work|chat|api))?$/i);
      if (modeM) {
        if (modeM[1]) ownerMode = modeM[1].toLowerCase();
        await napcat.sendChunkedReply({
          isGroup: false,
          userId: ev.userId,
          replyMsgId: ev.messageId,
          text: `⚙️ 当前主人通道模式：${ownerMode}\n可选：/mode work（DSH主工作区）｜/mode chat（DSH陪聊）｜/mode api（云端API直连）`,
          jitter: false,
        });
        return;
      }

      if (/^\/stop$/i.test(text)) {
        const ch = ownerMode === 'chat' ? 'chat' : 'work';
        const ok = await dsh.cancelDsh(ch);
        await napcat.sendChunkedReply({
          isGroup: false,
          userId: ev.userId,
          replyMsgId: ev.messageId,
          text: ok ? `⏹ 已通知 DSH（${ch}）中断当前任务。` : '当前没有正在运行的 DSH 任务。',
          jitter: false,
        });
        return;
      }

      if (/^\/balance$/i.test(text)) {
        const r = await dsBalance.fetchBalance();
        await napcat.sendChunkedReply({
          isGroup: false,
          userId: ev.userId,
          replyMsgId: ev.messageId,
          text: dsBalance.formatBalanceText(r),
          jitter: false,
        });
        return;
      }

      if (/^\/status$/i.test(text)) {
        const [dshSt, balRes] = await Promise.all([
          dsh.checkDshStatus(),
          dsBalance.isConfigured() ? dsBalance.fetchBalance() : Promise.resolve(null),
        ]);
        const balLine = balRes && balRes.ok ? `¥${balRes.cny.total.toFixed(2)}` : '未配置';
        const statusText = [
          '📡 DSH ↔ QQ 桥接状态',
          `• NapCat QQ：${napcat.connected ? `🟢 在线 (${napcat.selfId || '已连接'})` : '🔴 离线'}`,
          `• 本机 DSH：${dshSt.ok ? '🟢 已连接 (fishpet-bridge)' : '🔴 未连接'}`,
          `• 主人模式：${ownerMode}`,
          `• DeepSeek 余额：${balLine}`,
          `• 白名单：主人 ${ownerSet.size} / 好友 ${friendSet.size} / 群 ${groupSet.size}`,
        ].join('\n');
        await napcat.sendChunkedReply({ isGroup: false, userId: ev.userId, replyMsgId: ev.messageId, text: statusText, jitter: false });
        return;
      }
    }

    if (busyChats.has(access.chatKey)) {
      await napcat.sendChunkedReply({
        isGroup: ev.isGroup,
        userId: ev.userId,
        groupId: ev.groupId,
        replyMsgId: ev.messageId,
        text: '⏳ 上一条还在思考中，稍等几秒哦～' + (access.role === 'owner' ? '（发 /stop 可中断）' : ''),
        jitter: false,
      });
      return;
    }

    busyChats.add(access.chatKey);
    lastReplyAt.set(access.chatKey, now);
    try {
      let prompt = text;

      // 主人私聊发图：下载到本地 inbox，交给 DSH 查阅
      if (access.role === 'owner' && ownerMode !== 'api' && ev.images.length) {
        const saved = [];
        for (const img of ev.images.slice(0, 4)) {
          try {
            saved.push(await downloadImageToInbox(img.url, 'qq'));
          } catch (e) {
            log('qq image download err: ' + ((e && e.message) || e));
          }
        }
        if (saved.length) {
          const pathsText = saved.map((p, i) => `${i + 1}. ${p}`).join('\n');
          prompt = `[主人通过 QQ 发来 ${saved.length} 张图片，已保存在本机路径：\n${pathsText}]\n${prompt || '请查看图片内容并回复。'}`;
        }
      }

      if (!prompt) return;

      let res;
      const fallbackToApi = !cfg.dsh || cfg.dsh.fallbackToApiWhenOffline !== false;
      if (access.role === 'owner' && ownerMode !== 'api') {
        log(`route OWNER -> DSH(${ownerMode}) qq=${ev.userId} len=${prompt.length}`);
        res = await dsh.askDsh(prompt, {
          channel: ownerMode,
          timeoutMs: Number((cfg.dsh && cfg.dsh.timeoutMs) || 180000),
        });
        if (res && res.offline && fallbackToApi) {
          log(`DSH offline -> auto fallback to DeepSeek API for owner qq=${ev.userId}`);
          const apiRes = await dsh.askDeepSeekApi(access.chatKey, prompt);
          if (apiRes && apiRes.ok) {
            res = { ok: true, text: `[DSH 离线 · 自动切 24h 云端永续]\n${apiRes.text}` };
          }
        }
      } else {
        const tag = ev.isGroup ? `[QQ群成员 ${ev.senderName}] ` : '';
        log(`route ${access.role.toUpperCase()} -> DeepSeekAPI key=${access.chatKey} len=${prompt.length}`);
        res = await dsh.askDeepSeekApi(access.chatKey, tag + prompt);
      }

      await napcat.sendChunkedReply({
        isGroup: ev.isGroup,
        userId: ev.userId,
        groupId: ev.groupId,
        replyMsgId: ev.messageId,
        text: (res && res.text) || '（暂时没有返回内容）',
      });
    } catch (e) {
      log('handleMessage err: ' + ((e && e.message) || e));
    } finally {
      busyChats.delete(access.chatKey);
    }
  }

  napcat.on('ready', ({ selfId, nickname, recovered }) => {
    if (recovered) {
      notifyOwnerViaFishPetChannels('🟢 QQ 独立桥接已恢复在线', `NapCatQQ 小号（${selfId || nickname || '已重连'}）已恢复连接。`).catch(() => {});
    }
    if (ownerSet.size === 0 && friendSet.size === 0 && groupSet.size === 0) {
      log('⚠️ 注意：config.json 中 whitelist 全部为空，目前所有消息都会静默忽略。请填入 ownerQQs 后重启！');
    }
  });

  napcat.on('offline_alert', ({ reason, selfId }) => {
    log(`napcat offline alert triggered reason=${reason}`);
    notifyOwnerViaFishPetChannels(
      '⚠️ QQ 独立桥接已掉线',
      `NapCatQQ（${selfId || '小号'}）已断线超过 1 分钟（原因：${reason}），请检查电脑/Mac mini 上的 NapCat 是否需要重新扫码登录。`
    ).catch(() => {});
  });

  napcat.on('message', (ev) => {
    handleMessage(ev).catch((e) => log('message dispatch err: ' + ((e && e.message) || e)));
  });

  return {
    cfg,
    napcat,
    dsh,
    classifyAccess,
    handleMessage,
    start() {
      napcat.connect();
      if (ownerSet.size > 0 && ownerMode !== 'api') {
        dsh.ensureChannelStream(ownerMode);
      }
      log(`dsh-qq-bridge started (mode=${ownerMode}, owners=${ownerSet.size}, friends=${friendSet.size}, groups=${groupSet.size})`);
    },
    stop() {
      napcat.close();
      dsh.close();
    },
  };
}

if (require.main === module) {
  const bridge = createBridge();
  bridge.start();
  const shutdown = () => {
    log('dsh-qq-bridge shutting down...');
    bridge.stop();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

module.exports = { createBridge };
