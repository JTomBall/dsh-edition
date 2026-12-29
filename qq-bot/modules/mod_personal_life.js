'use strict';

/**
 * Sandboxed Personal Life Suite for QQ Private DMs (Section 二 · Items 8, 9, 10)
 * -------------------------------------------------------------------------------
 * Strictly isolated per-QQ inside `~/qq-bot-stack/data/personal-life/user-<qq>.json`.
 * ZERO reads/writes to Owner's private `fishpet-hub-data` (MUFG/SMBC/Health/Parcels).
 *
 *   8. Photo/Text Meal Calorie Estimator + colloquial portion/flavor recalculation
 *   9. Live Carrier Parcel Tracking (`parcel_tracker.js` + 45m status-change push)
 *  10. Lightweight Independent Expense Notepad (`记账 午饭 35` / `本月花了多少`)
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

function loadParcelLib() {
  const candidates = [
    path.join(__dirname, '..', 'lib', 'parcel_tracker.js'),
    path.join(__dirname, '..', '..', 'app', 'parcel_tracker.js'),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return require(p);
  }
  return null;
}

const parcelLib = loadParcelLib();

function readJsonSafe(p, fallback) {
  try { if (fs.existsSync(p)) return JSON.parse(fs.readFileSync(p, 'utf8')); } catch {}
  return fallback;
}

function writeJsonAtomic(p, obj) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = `${p}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, p);
}

function getTodayYmd(nowMs = Date.now()) {
  return new Date(nowMs + 9 * 3600 * 1000).toISOString().slice(0, 10);
}

function createPersonalLifeModules({ dataDir, llm, sendQqPrivate, log = () => {} } = {}) {
  const dir = path.join(dataDir, 'personal-life');
  fs.mkdirSync(dir, { recursive: true });

  function userFile(qq) {
    return path.join(dir, `user-${String(qq).replace(/[^0-9a-zA-Z_-]/g, '')}.json`);
  }

  function loadUser(qq) {
    const def = { qq: String(qq), meals: [], parcels: [], expenses: [] };
    const saved = readJsonSafe(userFile(qq), null);
    if (!saved || typeof saved !== 'object') return def;
    return {
      ...def,
      ...saved,
      meals: Array.isArray(saved.meals) ? saved.meals : [],
      parcels: Array.isArray(saved.parcels) ? saved.parcels : [],
      expenses: Array.isArray(saved.expenses) ? saved.expenses : [],
    };
  }

  function saveUser(qq, prof) {
    writeJsonAtomic(userFile(qq), prof);
  }

  // -----------------------------------------------------------------------
  // 8. Photo / Text Meal Calorie Estimator + Recalc (Isolated per QQ)
  // -----------------------------------------------------------------------
  const mealMod = {
    id: 'personal_meal',
    name: '拍照估食物热量小本本',
    scope: ['owner_dm', 'fu_dm', 'group'],
    match: ({ cleanText, imageUrls = [] }) => {
      const t = String(cleanText || '').trim();
      if (imageUrls.length > 0 && /(?:算热量|记饮食|卡路里|多少卡|热量多少|吃了啥|记录饮食)/i.test(t)) return true;
      if (/^(?:帮我|请)?(?:记饮食|算热量|记录饮食|今日饮食|今天吃了多少|饮食汇总|查饮食)/i.test(t)) return true;
      if (/^(?:刚才那顿|上一顿|改一下热量|重算热量)\s*.+/i.test(t)) return true;
      return false;
    },
    run: async ({ cleanText, imageUrls = [], senderQq }) => {
      const uid = String(senderQq || 'anon');
      const prof = loadUser(uid);
      const today = getTodayYmd();
      const t = String(cleanText || '').trim();

      if (/^(?:帮我|请)?(?:今日饮食|今天吃了多少|饮食汇总|查饮食)[吗呢呀？?]*$/i.test(t)) {
        const list = prof.meals.filter((m) => m.date === today);
        if (!list.length) return { text: '🍱 今天还没有记录饮食哦～直接拍饭菜照片附一句「算热量」或打字「记饮食 番茄炒蛋+米饭」就行！' };
        const sumKcal = list.reduce((a, b) => a + (Number(b.kcal) || 0), 0);
        const sumP = list.reduce((a, b) => a + (Number(b.proteinG) || 0), 0);
        const lines = [`🍱 今日饮食汇总（${today} · 合计约 **${Math.round(sumKcal)} kcal** · 蛋白 ${Math.round(sumP)}g）`];
        list.forEach((m, i) => lines.push(`${i + 1}. ${m.name} — ${m.kcal} kcal（P ${m.proteinG}g / C ${m.carbsG}g / F ${m.fatG}g）`));
        lines.push('\n💡 口语修正：「上一顿 半糖少油只吃了一半」可立刻重算！');
        return { text: lines.join('\n') };
      }

      const isRecalc = /^(?:刚才那顿|上一顿|改一下热量|重算热量)/i.test(t);
      const lastMeal = isRecalc ? prof.meals[prof.meals.length - 1] : null;
      if (isRecalc && !lastMeal) return { text: '🍱 还没有可重算的上一餐记录哦～' };

      const sysPrompt = '你是专业营养师。严格输出纯 JSON（不要 Markdown 代码块）：{"name":"简短菜名","kcal":整数,"proteinG":整数,"carbsG":整数,"fatG":整数,"tip":"一句简短点评"}。';
      let rawText = '';
      if (imageUrls.length > 0 && llm && typeof llm.describeImage === 'function') {
        const vr = await llm.describeImage(imageUrls[0], `${sysPrompt}\n请估算图中食物的总热量与三大营养素。用户说明：${t}`);
        if (vr && vr.ok) rawText = vr.text;
      } else if (llm && typeof llm.complete === 'function') {
        const userQ = isRecalc
          ? `原记录：${lastMeal.name}（${lastMeal.kcal} kcal, P ${lastMeal.proteinG}g, C ${lastMeal.carbsG}g, F ${lastMeal.fatG}g）。请根据修正说明重新估算：${t}`
          : `请估算这顿饮食的热量与三大营养素：${t}`;
        const cr = await llm.complete(sysPrompt, [{ role: 'user', content: userQ }], { maxTokens: 220 });
        if (cr && cr.ok) rawText = cr.text;
      }
      const m = String(rawText || '').replace(/```(?:json)?|```/gi, '').match(/\{[\s\S]*\}/);
      if (!m) return { text: '🍱 没能估出热量，换句清晰一点的菜品描述（比如「记饮食 牛肉面一碗 少油」）试试～' };
      try {
        const obj = JSON.parse(m[0]);
        const entry = {
          id: 'meal_' + crypto.randomBytes(3).toString('hex'),
          date: today,
          at: Date.now(),
          name: String(obj.name || '一餐').slice(0, 40),
          kcal: Math.max(0, Math.round(Number(obj.kcal) || 0)),
          proteinG: Math.max(0, Math.round(Number(obj.proteinG) || 0)),
          carbsG: Math.max(0, Math.round(Number(obj.carbsG) || 0)),
          fatG: Math.max(0, Math.round(Number(obj.fatG) || 0)),
        };
        if (isRecalc && lastMeal) Object.assign(lastMeal, entry, { id: lastMeal.id });
        else prof.meals.push(entry);
        if (prof.meals.length > 200) prof.meals = prof.meals.slice(-200);
        saveUser(uid, prof);
        const todaySum = prof.meals.filter((x) => x.date === today).reduce((a, b) => a + (Number(b.kcal) || 0), 0);
        return {
          text: `🍱 ${isRecalc ? '已按新描述重算并更新' : '已记入今日饮食'}：**${entry.name}**\n• 热量：约 **${entry.kcal} kcal**（蛋白 ${entry.proteinG}g｜碳水 ${entry.carbsG}g｜脂肪 ${entry.fatG}g）\n• 今日累计：约 **${Math.round(todaySum)} kcal**${obj.tip ? `\n• 💡 ${obj.tip}` : ''}`,
        };
      } catch {
        return { text: '🍱 热量数据解析小抽风，稍后再试一次～' };
      }
    },
  };

  // -----------------------------------------------------------------------
  // 9. Live Carrier Parcel Tracking (Upgrades static notepad to real live queries)
  // -----------------------------------------------------------------------
  async function querySingleTracking(trackingNo, carrierHint = '') {
    if (!parcelLib || typeof parcelLib.queryCarrierLive !== 'function') {
      return { ok: false, error: '物流查询模块暂未加载' };
    }
    const cleanNo = parcelLib.normalizeTrackingNo ? parcelLib.normalizeTrackingNo(trackingNo) : String(trackingNo || '').trim();
    const carrier = carrierHint || (parcelLib.detectCarrier ? parcelLib.detectCarrier(cleanNo) : 'unknown');
    const res = await parcelLib.queryCarrierLive(carrier, cleanNo).catch((e) => ({ ok: false, error: (e && e.message) || 'query-err' }));
    return { ...res, carrier, trackingNo: cleanNo };
  }

  const liveParcelMod = {
    id: 'live_parcel',
    name: '真实快递物流自动追踪',
    scope: ['owner_dm', 'fu_dm'],
    match: ({ cleanText }) => {
      const t = String(cleanText || '').trim();
      return /^(?:帮我|请)?(?:查物流|刷新快递|查快递进度|追踪快递|查单号)/i.test(t);
    },
    run: async ({ cleanText, senderQq }) => {
      const uid = String(senderQq || 'anon');
      const prof = loadUser(uid);
      const t = String(cleanText || '').trim();

      const numM = t.match(/[A-Za-z]{0,4}\d{9,18}/);
      if (numM) {
        const trackNo = numM[0];
        const name = t.replace(/^(?:帮我|请)?(?:查物流|刷新快递|查快递进度|追踪快递|查单号)\s*/i, '').replace(trackNo, '').trim() || '新包裹';
        const q = await querySingleTracking(trackNo);
        let item = prof.parcels.find((p) => p.trackingNo === trackNo);
        if (!item) {
          item = { id: 'lp_' + crypto.randomBytes(3).toString('hex'), trackingNo: trackNo, name, carrier: q.carrier || 'unknown', status: 'pending', lastEvent: '', done: false, updatedAt: Date.now() };
          prof.parcels.push(item);
        }
        if (q && q.ok) {
          item.status = q.status || item.status;
          item.lastEvent = q.latestText || q.summary || '';
          item.updatedAt = Date.now();
          if (item.status === 'delivered') item.done = true;
        }
        saveUser(uid, prof);
        const carrierName = (parcelLib && parcelLib.getCarrierInfo && parcelLib.getCarrierInfo(item.carrier).name) || item.carrier;
        const stLabel = (parcelLib && parcelLib.statusLabel && parcelLib.statusLabel(item.status)) || item.status;
        return {
          text: `📦 实时物流查询（${carrierName} · ${item.trackingNo}）\n• 包裹：${item.name}\n• 状态：**${stLabel}**${item.lastEvent ? `\n• 最新节点：${item.lastEvent}` : ''}${!q.ok ? `\n• 说明：${q.error || '承运商暂未返回公开节点，已加入自动盯梢'}` : ''}`,
        };
      }

      const active = prof.parcels.filter((p) => !p.done);
      if (!active.length) {
        return { text: '📦 你还没有在追踪的实时物流单号哦～发 `查物流 单号 商品名` 就能自动查实时节点并每 45 分钟帮盯派送状态！' };
      }
      const lines = [`📦 已刷新 ${active.length} 个在途包裹实时物流：`];
      for (const item of active.slice(0, 8)) {
        const q = await querySingleTracking(item.trackingNo, item.carrier);
        if (q && q.ok) {
          item.status = q.status || item.status;
          item.lastEvent = q.latestText || q.summary || item.lastEvent;
          if (item.status === 'delivered') item.done = true;
        }
        const stLabel = (parcelLib && parcelLib.statusLabel && parcelLib.statusLabel(item.status)) || item.status;
        lines.push(`• ${item.name}（${item.trackingNo}）— **${stLabel}**${item.lastEvent ? `\n  └ ${item.lastEvent}` : ''}`);
      }
      saveUser(uid, prof);
      return { text: lines.join('\n') };
    },
  };

  // 45-min background parcel status watcher
  const parcelTimer = setInterval(async () => {
    try {
      const files = fs.readdirSync(dir).filter((f) => f.startsWith('user-') && f.endsWith('.json'));
      for (const f of files) {
        const p = path.join(dir, f);
        const prof = readJsonSafe(p, null);
        if (!prof || !Array.isArray(prof.parcels)) continue;
        let changed = false;
        for (const item of prof.parcels) {
          if (item.done) continue;
          const q = await querySingleTracking(item.trackingNo, item.carrier);
          if (!q || !q.ok) continue;
          const newStatus = q.status || item.status;
          if (newStatus !== item.status && (newStatus === 'out_for_delivery' || newStatus === 'delivered')) {
            item.status = newStatus;
            item.lastEvent = q.latestText || q.summary || '';
            if (newStatus === 'delivered') item.done = true;
            changed = true;
            const stLabel = (parcelLib && parcelLib.statusLabel && parcelLib.statusLabel(newStatus)) || newStatus;
            if (sendQqPrivate && prof.qq) {
              await sendQqPrivate(prof.qq, `📦 快递进度更新：**${item.name}**（${item.trackingNo}）→ **${stLabel}**${item.lastEvent ? `\n${item.lastEvent}` : ''}`).catch(() => {});
            }
          }
        }
        if (changed) writeJsonAtomic(p, prof);
      }
    } catch (e) {
      log('live_parcel tick err: ' + ((e && e.message) || e));
    }
  }, 45 * 60 * 1000);
  parcelTimer.unref?.();

  // -----------------------------------------------------------------------
  // 10. Lightweight Independent Expense Notepad (Per-QQ Isolated)
  // -----------------------------------------------------------------------
  const expenseMod = {
    id: 'personal_expense',
    name: '轻量独立口语记账本',
    scope: ['owner_dm', 'fu_dm'],
    match: ({ cleanText }) => {
      const t = String(cleanText || '').trim();
      if (!t || t.length > 60) return false;
      if (/^(?:帮我|请)?(?:记账|记一笔|花了|消费了)\s*\S+/i.test(t)) return true;
      if (/^(?:帮我|请)?(?:查账单|我的账单|本月花了多少|今天花了多少|今日开销|本月开销|撤销记账|删掉上一笔记账)[吗呢呀？?]*$/i.test(t)) return true;
      return false;
    },
    run: async ({ cleanText, senderQq }) => {
      const uid = String(senderQq || 'anon');
      const prof = loadUser(uid);
      const today = getTodayYmd();
      const ym = today.slice(0, 7);
      const t = String(cleanText || '').trim();

      if (/^(?:帮我|请)?(?:撤销记账|删掉上一笔记账)$/i.test(t)) {
        const last = prof.expenses.pop();
        if (!last) return { text: '📒 账本里还没有可撤销的记录哦～' };
        saveUser(uid, prof);
        return { text: `↩️ 已撤销上一笔记账：${last.item} ${last.amount}${last.currency}（${last.date}）` };
      }

      if (/^(?:帮我|请)?(?:查账单|我的账单|本月花了多少|今天花了多少|今日开销|本月开销)[吗呢呀？?]*$/i.test(t)) {
        const isToday = /今天|今日/.test(t);
        const list = prof.expenses.filter((e) => (isToday ? e.date === today : String(e.date || '').startsWith(ym)));
        if (!list.length) return { text: `📒 ${isToday ? '今天' : '本月'}还没有记账记录哦～发「记账 午饭 35」或「花了 180 买周边」秒记！` };
        const byCur = {};
        for (const e of list) {
          const c = e.currency || '元';
          byCur[c] = (byCur[c] || 0) + (Number(e.amount) || 0);
        }
        const sumStr = Object.entries(byCur).map(([c, v]) => `${v.toFixed(2).replace(/\.00$/, '')} ${c}`).join(' + ');
        const lines = [`📒 ${isToday ? `今日账单（${today}）` : `本月账单（${ym}）`}｜共 ${list.length} 笔｜合计：**${sumStr}**`];
        list.slice(-8).forEach((e, i) => lines.push(`${i + 1}. [${e.date.slice(5)}] ${e.item} — ${e.amount} ${e.currency || '元'}`));
        lines.push('\n💡 发「撤销记账」可撤回最新一笔（此小账本完全独立，不互通任何银行账户）');
        return { text: lines.join('\n') };
      }

      const numM = t.match(/(\d+(?:\.\d{1,2})?)\s*(日元|円|元|块|rmb|美元|刀)?/i);
      if (!numM) return { text: '📒 没看到金额哦～试试：`记账 午饭 35` 或 `花了 180 买周边`' };
      const amount = Number(numM[1]);
      const currency = /日元|円/.test(numM[2] || '') ? '日元' : (/美元|刀/.test(numM[2] || '') ? '美元' : '元');
      const item = t
        .replace(/^(?:帮我|请)?(?:记账|记一笔|花了|消费了)\s*/i, '')
        .replace(numM[0], '')
        .trim() || '日常消费';
      const rec = { id: 'exp_' + crypto.randomBytes(3).toString('hex'), date: today, at: Date.now(), item: item.slice(0, 32), amount, currency };
      prof.expenses.push(rec);
      if (prof.expenses.length > 500) prof.expenses = prof.expenses.slice(-500);
      saveUser(uid, prof);
      const monthSum = prof.expenses.filter((e) => String(e.date || '').startsWith(ym) && (e.currency || '元') === currency).reduce((a, b) => a + Number(b.amount || 0), 0);
      return {
        text: `📒 已记账：**${rec.item}** — ${rec.amount} ${rec.currency}（${today}）\n• 本月同币种累计：${monthSum.toFixed(2).replace(/\.00$/, '')} ${rec.currency}（发「查账单」看明细）`,
      };
    },
  };

  return [mealMod, liveParcelMod, expenseMod];
}

module.exports = { createPersonalLifeModules };
