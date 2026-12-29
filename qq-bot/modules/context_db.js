'use strict';

/**
 * Sandboxed Multi-User Unified Summary Database for QQ Bot
 * --------------------------------------------------------
 * Strictly isolated inside `~/qq-bot-stack/data/` (ZERO reads of owner's private
 * `fishpet-hub-data`). Aggregates each QQ user's own sandboxed data across ALL
 * QQ bot modules into a single per-user summary cache (`unified-user-db.json`),
 * so Fu and every group member can ask natural questions in free chat and always
 * receive real answers grounded in their own stored data.
 */

const fs = require('node:fs');
const path = require('node:path');

function readJsonSafe(p, fallback = null) {
  try {
    if (!p || !fs.existsSync(p)) return fallback;
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(p, obj) {
  try {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    const tmp = `${p}.tmp.${process.pid}.${Date.now()}`;
    fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n', 'utf8');
    fs.renameSync(tmp, p);
  } catch {}
}

function jstTodayYmd(nowMs = Date.now()) {
  return new Date(nowMs + 9 * 3600 * 1000).toISOString().slice(0, 10);
}

function diffDaysYmd(targetYmd, baseYmd) {
  const a = Date.parse(`${targetYmd}T00:00:00Z`);
  const b = Date.parse(`${baseYmd}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.round((a - b) / 86400000);
}

function createQqUserSummaryDb({ stackDir, fuQq = '', log = () => {} } = {}) {
  const dataDir = path.join(stackDir, 'data');
  const memoryDir = path.join(stackDir, 'memory');
  const outFile = path.join(dataDir, 'unified-user-db.json');

  function collectForUser(senderQq, { groupId = '' } = {}) {
    const uid = String(senderQq || '').trim();
    if (!uid) return null;
    const today = jstTodayYmd();

    // 1. Game calendar, monthly/battle passes, anniversary double-topup watches
    const gcProf = readJsonSafe(path.join(dataDir, 'game-calendar', `user-${uid.replace(/[^0-9a-zA-Z_-]/g, '')}.json`), null);
    const passes = [];
    if (gcProf && gcProf.monthlyPasses) {
      for (const r of Object.values(gcProf.monthlyPasses)) {
        if (r && r.expiresOn) passes.push(`${r.gameName}(小月卡剩${diffDaysYmd(r.expiresOn, today)}天)`);
      }
    }
    const doubleWatches = [];
    if (gcProf && gcProf.doubleTopups) {
      for (const w of Object.values(gcProf.doubleTopups)) {
        if (w) doubleWatches.push(`${w.gameName}${w.tierLabel || '双倍'}(${w.purchased ? '已买终止' : `守护中·${w.nextAnnivDate || '待定'}`})`);
      }
    }

    // 2. Game daily checklist
    const gdAll = readJsonSafe(path.join(dataDir, 'game-daily.json'), null);
    const gdUser = gdAll && gdAll.users && gdAll.users[uid];
    const dailyList = [];
    if (gdUser && Array.isArray(gdUser.games)) {
      const doneMap = (gdUser.doneDay === today && gdUser.done) ? gdUser.done : {};
      for (const g of gdUser.games) {
        dailyList.push(`${g}${doneMap[g] ? '✅' : '⬜'}`);
      }
    }

    // 3. SLG (三谋 / 率土) independent servers
    const slgAll = readJsonSafe(path.join(dataDir, 'slg-tracker.json'), null);
    const slgUser = slgAll && slgAll.users && slgAll.users[uid];
    const slgServers = [];
    if (slgUser && slgUser.servers && typeof slgUser.servers === 'object') {
      for (const sv of Object.values(slgUser.servers)) {
        if (sv) slgServers.push(`${sv.gameName || sv.game} ${sv.serverName}(${sv.season || '未知赛季'}${slgUser.activeServerId === sv.id ? '·当前锁定' : ''})`);
      }
    }

    // 4. Personal life: meals, parcels, lightweight expense notepad
    const plAll = readJsonSafe(path.join(dataDir, 'personal-life.json'), null);
    const plUser = plAll && plAll.users && plAll.users[uid];
    const todayMeals = (plUser && Array.isArray(plUser.meals) ? plUser.meals : []).filter((m) => m && m.day === today);
    const todayKcal = Math.round(todayMeals.reduce((s, m) => s + Number(m.kcal || 0), 0));
    const activeParcels = (plUser && Array.isArray(plUser.parcels) ? plUser.parcels : []).filter((p) => p && !p.delivered);
    const monthPrefix = today.slice(0, 7);
    const monthExpenses = (plUser && Array.isArray(plUser.expenses) ? plUser.expenses : []).filter((e) => e && String(e.day || '').startsWith(monthPrefix));
    const monthExpenseSum = Math.round(monthExpenses.reduce((s, e) => s + Number(e.amount || 0), 0) * 100) / 100;

    // 5. Group/personal public price watches
    const pwAll = readJsonSafe(path.join(dataDir, 'group-price-watch.json'), null);
    const bucketKey = groupId ? `g:${groupId}` : `u:${uid}`;
    const pwItems = (pwAll && pwAll.buckets && Array.isArray(pwAll.buckets[bucketKey])) ? pwAll.buckets[bucketKey] : [];

    // 6. Fu-exclusive reminders & wishes (strictly only when uid === fuQq)
    let fuReminders = [];
    if (fuQq && uid === String(fuQq)) {
      const fuMem = readJsonSafe(path.join(memoryDir, 'fu-memory.json'), null);
      if (fuMem && Array.isArray(fuMem.reminders)) {
        fuReminders = fuMem.reminders.filter((r) => r && !r.fired).slice(0, 8).map((r) => `${r.text}(${r.timeText || r.dueAt || ''})`);
      }
    }

    const summary = {
      qq: uid,
      today,
      updatedAt: Date.now(),
      subscribedGames: (gcProf && Array.isArray(gcProf.subscribedGames)) ? gcProf.subscribedGames : [],
      passes,
      doubleWatches,
      dailyList,
      slgServers,
      todayMealsCount: todayMeals.length,
      todayKcal,
      activeParcels: activeParcels.map((p) => `${p.label || p.trackingNo}(${p.lastStatus || '运输中'})`),
      monthExpenseCount: monthExpenses.length,
      monthExpenseSum,
      priceWatchCount: pwItems.length,
      priceWatchTitles: pwItems.slice(0, 5).map((x) => x.title || x.url),
      fuReminders,
    };

    // Persist into unified-user-db.json index (strictly partitioned by QQ user ID)
    try {
      const idx = readJsonSafe(outFile, { updatedAt: 0, users: {} });
      idx.updatedAt = Date.now();
      idx.users = idx.users || {};
      idx.users[uid] = summary;
      writeJsonAtomic(outFile, idx);
    } catch {}

    return summary;
  }

  function formatPromptBlock(senderQq, { groupId = '' } = {}) {
    const s = collectForUser(senderQq, { groupId });
    if (!s) return '';
    const lines = [];
    if (s.dailyList.length) lines.push(`• 今日二游日课：${s.dailyList.join(' ')}`);
    if (s.passes.length) lines.push(`• 月卡倒计时：${s.passes.join('、')}`);
    if (s.doubleWatches.length) lines.push(`• 周年庆首充双倍提醒：${s.doubleWatches.join('、')}`);
    if (s.slgServers.length) lines.push(`• 三谋/率土绑定区服：${s.slgServers.join('；')}`);
    if (s.todayMealsCount > 0) lines.push(`• 今日饮食记录：${s.todayMealsCount} 顿，合计约 ${s.todayKcal} kcal`);
    if (s.activeParcels.length) lines.push(`• 在途快递：${s.activeParcels.join('、')}`);
    if (s.monthExpenseCount > 0) lines.push(`• 本月独立小账本：${s.monthExpenseCount} 笔，合计 ¥${s.monthExpenseSum}`);
    if (s.priceWatchTitles.length) lines.push(`• 当前盯梢商品（${s.priceWatchCount}）：${s.priceWatchTitles.join('、')}`);
    if (s.fuReminders.length) lines.push(`• 待触发定时提醒：${s.fuReminders.join('、')}`);
    if (!lines.length) return '';
    return `[当前说话人的专属隔离汇总数据库（${s.today} · 仅该用户本人数据，供自由聊天直接引用，绝不编造未记录项）：\n${lines.join('\n')}\n]`;
  }

  return {
    outFile,
    collectForUser,
    formatPromptBlock,
  };
}

module.exports = { createQqUserSummaryDb };
