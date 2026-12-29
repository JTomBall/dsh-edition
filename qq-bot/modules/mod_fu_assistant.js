'use strict';

/**
 * Fu Exclusive QQ Private Assistant Module (Isolated from Owner's Private Hub)
 * ----------------------------------------------------------------------------
 * Designed specifically for Fu (`fuQq = 2943300650`), matching `给fu的` edition scope
 * (NO stock/FX market module; keeps reminders, parcels, mail/DSH bridge relay,
 * public tools, and a wish/feature-request forwarder to Owner's Telegram).
 *
 * Also sends a one-time friendly self-introduction automatically when Fu is added
 * as a QQ friend (or manually triggered by Owner via `/qq_fu_intro`).
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

function readJson(p, fallback) {
  try {
    if (!fs.existsSync(p)) return fallback;
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(p, obj) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = p + '.tmp.' + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, p);
}

function parseSimpleReminderTime(text, now = new Date()) {
  const s = String(text || '').trim();
  const isDaily = /每天|每日/.test(s);
  const isTomorrow = /明天|明日/.test(s);
  const isAfterTomorrow = /后天/.test(s);

  // Relative: "30分钟后" / "2小时后"
  const relM = s.match(/(\d{1,3})\s*(?:分钟|分)\s*后/);
  if (relM) {
    const dt = new Date(now.getTime() + Number(relM[1]) * 60000);
    return { dueAt: dt.getTime(), repeat: 'none', label: formatJstTime(dt) };
  }
  const relH = s.match(/(\d{1,2})\s*(?:小时|钟头)\s*后/);
  if (relH) {
    const dt = new Date(now.getTime() + Number(relH[1]) * 3600000);
    return { dueAt: dt.getTime(), repeat: 'none', label: formatJstTime(dt) };
  }

  // Clock time: "晚上9点半" / "14:30" / "明天上午10点"
  let hour = null;
  let minute = 0;
  const hm = s.match(/(\d{1,2})\s*[:：点时]\s*(\d{1,2}|半)?/);
  if (hm) {
    hour = Number(hm[1]);
    minute = hm[2] === '半' ? 30 : (hm[2] ? Number(hm[2]) : 0);
    if (/下午|晚上|今晚|明晚/.test(s) && hour >= 1 && hour <= 11) hour += 12;
    if (/凌晨/.test(s) && hour === 12) hour = 0;
  }
  if (hour === null || hour > 23 || minute > 59) return null;

  const dt = new Date(now.getTime());
  if (isTomorrow) dt.setDate(dt.getDate() + 1);
  else if (isAfterTomorrow) dt.setDate(dt.getDate() + 2);
  dt.setHours(hour, minute, 0, 0);
  if (!isTomorrow && !isAfterTomorrow && dt.getTime() <= now.getTime() + 15000) {
    dt.setDate(dt.getDate() + 1);
  }
  return {
    dueAt: dt.getTime(),
    repeat: isDaily ? 'daily' : 'none',
    label: (isDaily ? '每天 ' : '') + formatJstTime(dt),
  };
}

function formatJstTime(dt) {
  const d = dt instanceof Date ? dt : new Date(dt);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function buildFuIntroMessage() {
  return [
    '✨ 哈喽 fu～ 我们是三位 AI 联机合体的「大肥鱼」QQ 专属分身（正如头像里的三人合照：🐱 Gemini 猫娘哈基米 + 🐋 DeepSeek 蓝鲸娘大肥鱼 + 🦊 GLM 黑银狐），已经成功加上好友啦！',
    '',
    '因为你平时不用 Telegram，主人专门帮我们把你版本里常用的手机功能搬到 QQ 私聊里了，以后随时戳我都能用：',
    '1. ⏰ 定时提醒：直接说「明天上午10点提醒我抢票」「30分钟后提醒我喝水」「每天22点提醒我吃药」，到点我就在 QQ 准时喊你（发「查提醒」看清单）',
    '2. 📦 快递记录：直接把单号发我（或说「记快递 顺丰/黑猫 单号 商品名」），随时发「查快递」看在途包裹、发「收到了 + 关键词」划掉',
    '3. 📧 邮箱/桌面联动：后续你电脑大肥鱼更新后，我在 QQ 私聊也能共享你桌面 DSH 记忆、帮你查邮件摘要',
    '4. 🎮 日常百宝箱：查任意城市天气、搜 B 站游戏攻略、解析 B 站/X 链接、发图搜番/搜画师、日常陪聊解闷',
    '5. 💡 想要新功能随时提：直接跟我说「能不能加个XX功能」或「许愿 XX」，我会立刻把你的想法推送给主人那边安排实装！',
    '',
    '现在就可以随便跟我说句话或者试着定个小提醒测试一下哦～',
  ].join('\n');
}

function createFuAssistant({ dataDir, memoryFile, sendQqPrivate, notifyOwnerTelegram, log = () => {} }) {
  const stateFile = path.join(dataDir, 'fu-assistant-state.json');
  let state = readJson(stateFile, {
    introSentAt: 0,
    reminders: [],
    parcels: [],
    wishes: [],
    mailDigestCache: [],
  });

  function saveState() {
    writeJsonAtomic(stateFile, state);
  }

  function loadFuMemory() {
    return readJson(memoryFile, {
      updatedAt: '',
      scope: 'fu-isolated-dsh-memory',
      dshSummaries: [],
      recentTurns: [],
      offlinePendingSync: [],
    });
  }

  function saveFuMemory(mem) {
    mem.updatedAt = new Date().toISOString();
    writeJsonAtomic(memoryFile, mem);
  }

  function appendFuTurn(role, text, { fromDshBridge = false } = {}) {
    const mem = loadFuMemory();
    const clean = String(text || '').trim().slice(0, 600);
    if (!clean) return;
    mem.recentTurns = (mem.recentTurns || []).slice(-29);
    mem.recentTurns.push({ at: Date.now(), role, text: clean });
    if (fromDshBridge && role === 'assistant') {
      mem.dshSummaries = (mem.dshSummaries || []).slice(-19);
      mem.dshSummaries.push({ at: Date.now(), text: clean.slice(0, 260) });
    } else if (!fromDshBridge) {
      mem.offlinePendingSync = (mem.offlinePendingSync || []).slice(-29);
      mem.offlinePendingSync.push({ at: Date.now(), role, text: clean });
    }
    saveFuMemory(mem);
  }

  function ingestDshBridgeText(text, source = 'fu-dsh-bridge') {
    const clean = String(text || '').trim();
    if (!clean) return { ok: false, error: 'empty' };
    const mem = loadFuMemory();
    mem.dshSummaries = (mem.dshSummaries || []).slice(-24);
    mem.dshSummaries.push({ at: Date.now(), source, text: clean.slice(0, 400) });
    saveFuMemory(mem);
    return { ok: true, count: mem.dshSummaries.length };
  }

  function ingestMailSummary(items = []) {
    if (!Array.isArray(items)) return { ok: false };
    state.mailDigestCache = items.slice(0, 20);
    saveState();
    return { ok: true, count: state.mailDigestCache.length };
  }

  async function maybeSendFriendIntro(fuQq, { force = false } = {}) {
    if (!fuQq) return { ok: false, reason: 'no-fu-qq' };
    if (state.introSentAt && !force) return { ok: true, skipped: true };
    const text = buildFuIntroMessage();
    const ok = await sendQqPrivate(fuQq, text);
    if (ok) {
      state.introSentAt = Date.now();
      saveState();
      log(`fu-assistant sent intro to ${fuQq}`);
      if (notifyOwnerTelegram) {
        notifyOwnerTelegram(`🤝 已自动向 fu（${fuQq}）发送大肥鱼功能自我介绍！`).catch(() => {});
      }
    }
    return { ok };
  }

  // Handle Fu-specific personal commands/natural requests; returns string reply or null to fall through to LLM
  async function handleFuMessage({ fuQq, text }) {
    const t = String(text || '').trim();
    if (!t) return null;

    // 1. Feature wish / new requirement -> forward to Owner Telegram!
    const wishMatch = t.match(/^(?:\/wish|许愿|新需求|提需求)\s*[:：]?\s*(.+)$/i)
      || (/(?:能不能加个|希望你能|以后能不能|帮我加个|想要一个|要是能.+就好了)/.test(t) ? [t, t] : null);
    if (wishMatch) {
      const wishText = String(wishMatch[1] || t).trim();
      const rec = { id: 'w_' + crypto.randomBytes(3).toString('hex'), at: Date.now(), text: wishText };
      state.wishes = (state.wishes || []).slice(-30);
      state.wishes.push(rec);
      saveState();
      if (notifyOwnerTelegram) {
        notifyOwnerTelegram(`💌 【Fu 通过 QQ 提了新需求】\n• 来源：fu（QQ ${fuQq}）\n• 原话：${wishText}\n• 时间：${formatJstTime(new Date())}`).catch(() => {});
      }
      return `收到啦！我已经把你的想法记进愿望单并转告主人啦：\n「${wishText}」\n等那边安排好我就第一时间通知你～`;
    }

    // 2. List reminders
    if (/^(?:\/rem_list|\/remind_list|(?:帮我)?(?:查一?下|看看|查看)?(?:我的)?提醒(?:列表|清单)?|有啥提醒|还有什么提醒)[吗呢呀？?]*$/i.test(t)) {
      const active = (state.reminders || []).filter((r) => !r.done);
      if (!active.length) return '⏰ 你现在还没有待触发的提醒哦～直接跟我说「明天10点提醒我XX」就能新建！';
      const lines = ['⏰ 你的待触发提醒清单：'];
      active.forEach((r, i) => lines.push(`${i + 1}. [${r.id}] ${r.label} — ${r.text}`));
      lines.push('回复「删提醒 编号」可以取消～');
      return lines.join('\n');
    }

    // 3. Delete reminder
    const delRem = t.match(/^(?:\/rem_del|(?:帮我)?(?:删提醒|删除提醒|取消提醒|去掉提醒|别提醒了?))\s+(.+)$/i);
    if (delRem) {
      const q = delRem[1].trim();
      const idx = (state.reminders || []).findIndex((r) => !r.done && (r.id === q || r.text.includes(q) || String(state.reminders.indexOf(r) + 1) === q));
      if (idx < 0) return `没找到匹配「${q}」的提醒，发「查提醒」看看编号？`;
      const [removed] = state.reminders.splice(idx, 1);
      saveState();
      return `✅ 已取消提醒：${removed.label} — ${removed.text}`;
    }

    // 4. Add reminder (natural Chinese or /remind; let SLG module handle 三谋/率土 per-server reminders)
    if ((/^\/remind\b|提醒我|喊我一?下|叫我一?下|定个?闹钟|设个?提醒/.test(t)) && !/三谋|三国[:：]?谋定天下|率土/.test(t)) {
      const parsed = parseSimpleReminderTime(t);
      if (!parsed) {
        return '⏰ 没听清具体时间哦～可以这样说：\n• 30分钟后提醒我喝水\n• 明天上午10点提醒我抢票\n• 每天22点提醒我护肤';
      }
      const cleanTask = t
        .replace(/^\/remind\s*/i, '')
        .replace(/^.*(?:提醒我|喊我一?下|叫我一?下|定个?闹钟|设个?提醒)\s*/i, '')
        .trim() || '到点啦！';
      const rec = {
        id: 'r' + crypto.randomBytes(2).toString('hex'),
        dueAt: parsed.dueAt,
        repeat: parsed.repeat,
        label: parsed.label,
        text: cleanTask,
        done: false,
        createdAt: Date.now(),
      };
      state.reminders.push(rec);
      saveState();
      return `⏰ 记好啦！[${rec.id}]\n• 时间：${rec.label}\n• 内容：${rec.text}\n到点我准时在 QQ 喊你～`;
    }

    // 5. List parcels
    if (/^(?:\/parcel|\/parcels|(?:帮我)?(?:查一?下|看看|查看)?(?:我的)?快递(?:列表|清单|到哪了)?|还有啥快递)[吗呢呀？?]*$/i.test(t)) {
      const active = (state.parcels || []).filter((p) => !p.done);
      if (!active.length) return '📦 你现在没有在途快递记录哦～发「记快递 单号 商品名」就能帮你盯上！';
      const lines = ['📦 你的在途快递清单：'];
      active.forEach((p, i) => lines.push(`${i + 1}. ${p.name || '未命名包裹'}｜单号：${p.tracking}（${p.carrier || '待识别'}）`));
      lines.push('收货后发「收到了 关键词或单号」我帮你划掉～');
      return lines.join('\n');
    }

    // 6. Add parcel
    const addPkg = t.match(/^(?:\/parcel_add|(?:帮我)?(?:记快递|加快递|快递单号|盯个?快递))\s*[:：]?\s*(.+)$/i);
    if (addPkg) {
      const body = addPkg[1].trim();
      const numMatch = body.match(/[A-Za-z]{0,4}\d{9,18}/);
      const tracking = numMatch ? numMatch[0] : '';
      const name = body.replace(tracking, '').trim() || '新包裹';
      if (!tracking) return '📦 请带上快递单号哦，例如：记快递 444012345678 新衣服';
      const rec = {
        id: 'p' + crypto.randomBytes(2).toString('hex'),
        tracking,
        name,
        carrier: /^SF/i.test(tracking) ? '顺丰' : (/^YT/i.test(tracking) ? '圆通' : '快递'),
        done: false,
        addedAt: Date.now(),
      };
      state.parcels.push(rec);
      saveState();
      return `📦 已经帮你记下啦！\n• 商品：${rec.name}\n• 单号：${rec.tracking}\n到货了喊一声「收到了 ${rec.name}」我就划掉～`;
    }

    // 7. Mark parcel delivered
    const donePkg = t.match(/^(?:\/parcel_done|收到了|签收了|拿到了|划掉快递|快递到了)\s*[:：]?\s*(.+)$/i);
    if (donePkg) {
      const q = donePkg[1].trim();
      const hit = (state.parcels || []).find((p) => !p.done && (p.tracking.includes(q) || (p.name && p.name.includes(q))));
      if (!hit) return `没找到包含「${q}」的在途快递，发「查快递」核对一下？`;
      hit.done = true;
      hit.doneAt = Date.now();
      saveState();
      return `✅ 已划掉签收包裹：${hit.name}（${hit.tracking}）～`;
    }

    // 8. Check mail digest (synced from Fu's desktop edition)
    if (/^(?:\/mail|(?:帮我)?(?:查一?下|看看|查看)?(?:新)?(?:邮件|邮箱)(?:摘要)?|有新邮件吗)[吗呢呀？?]*$/i.test(t)) {
      if (!state.mailDigestCache || !state.mailDigestCache.length) {
        return '📧 你电脑版大肥鱼还没接通 QQ 中继同步邮件呢～等主人给你的版本推完小补丁，就能直接在 QQ 查最新邮件摘要和快递啦！';
      }
      const lines = ['📧 同步自你电脑大肥鱼的最新邮件摘要：'];
      state.mailDigestCache.slice(0, 6).forEach((m, i) => lines.push(`${i + 1}. ${m.subject || m.title}（${m.from || m.time || ''}）`));
      return lines.join('\n');
    }

    return null;
  }

  // Background reminder tick (every 20s)
  let timer = null;
  function startScheduler(fuQq) {
    if (timer) clearInterval(timer);
    timer = setInterval(async () => {
      const now = Date.now();
      let changed = false;
      for (const r of state.reminders || []) {
        if (r.done) continue;
        if (now >= Number(r.dueAt || 0)) {
          changed = true;
          const ok = await sendQqPrivate(fuQq, `⏰ 叮咚！大肥鱼准点提醒来啦：\n${r.text}`);
          if (ok) log(`fu reminder fired: ${r.id} ${r.text}`);
          if (r.repeat === 'daily') {
            const next = new Date(r.dueAt + 24 * 3600 * 1000);
            r.dueAt = next.getTime();
            r.label = '每天 ' + formatJstTime(next);
          } else {
            r.done = true;
            r.firedAt = now;
          }
        }
      }
      if (changed) saveState();
    }, 20_000);
  }

  function stopScheduler() {
    if (timer) clearInterval(timer);
    timer = null;
  }

  function getStatus() {
    return {
      introSentAt: state.introSentAt,
      activeReminders: (state.reminders || []).filter((r) => !r.done).length,
      activeParcels: (state.parcels || []).filter((p) => !p.done).length,
      wishesCount: (state.wishes || []).length,
    };
  }

  return {
    handleFuMessage,
    maybeSendFriendIntro,
    appendFuTurn,
    loadFuMemory,
    ingestDshBridgeText,
    ingestMailSummary,
    startScheduler,
    stopScheduler,
    getStatus,
    buildFuIntroMessage,
  };
}

module.exports = { createFuAssistant, buildFuIntroMessage, parseSimpleReminderTime };
