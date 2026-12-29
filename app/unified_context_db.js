'use strict';

/**
 * Unified Context Database (汇总数据库引擎)
 * -----------------------------------------
 * Consolidates all enabled local/hub module stores into a single persistent JSON
 * (`user-accounts/unified-context-db.json`) and generates query-aware compact LLM
 * context blocks so desktop chat, J.A.R.V.I.S., Fu's edition, and Unified public
 * edition always have live ground-truth data instead of returning empty.
 *
 * Editions & Privacy Boundaries:
 *   - 'owner'   : Full Mac mini J.A.R.V.I.S. / ASUS self-use data (pantry, health,
 *                 meds, reminders, parcels, games, finance/kabu, priceWatch, slg)
 *   - 'fu'      : Fu's exclusive branch (strictly NO stock/FX/kabu, NO owner data)
 *   - 'unified' : Public Unified edition (strictly NO overseas price-watch, NO owner data)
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

function createUnifiedContextDb({
  dataDir,
  userAccountsDir,
  edition = 'owner', // 'owner' | 'fu' | 'unified'
  providers = {},    // optional live in-memory getters: { getReminders, getParcels, getGames, getPortfolio, getMarket, getPriceWatch, getWeather }
  log = () => {},
} = {}) {
  const rootDataDir = dataDir || path.dirname(userAccountsDir || process.cwd());
  const uaDir = userAccountsDir || path.join(rootDataDir, 'user-accounts');
  const dbFile = path.join(uaDir, 'unified-context-db.json');

  let cachedSnapshot = null;
  let lastBuildAt = 0;

  function buildPantryAndHealth(today) {
    const hf = readJsonSafe(path.join(uaDir, 'health-fitness.json'), null);
    const mp = readJsonSafe(path.join(uaDir, 'meal-planner.json'), null);
    const meds = readJsonSafe(path.join(uaDir, 'medications.json'), null);
    const icloudDays = readJsonSafe(path.join(uaDir, 'health-icloud-days.json'), null);

    const foodLibrary = Array.isArray(hf && hf.foodLibrary) ? hf.foodLibrary : [];
    const meals = Array.isArray(hf && hf.meals) ? hf.meals : [];
    const weights = Array.isArray(hf && hf.weights) ? hf.weights : [];
    const smokingLogs = Array.isArray(hf && hf.smokingLogs) ? hf.smokingLogs : [];

    const todayMeals = meals.filter((m) => m && m.day === today);
    const todayKcal = Math.round(todayMeals.reduce((s, m) => s + Number(m.caloriesKcal || 0), 0));
    const todayProteinG = Math.round(todayMeals.reduce((s, m) => s + Number(m.proteinG || 0), 0));
    const todayWaterMl = Math.round(todayMeals.reduce((s, m) => s + Number(m.waterMl || 0), 0));

    const pantryItems = foodLibrary.map((f) => {
      const remDays = f.expiryDate ? diffDaysYmd(f.expiryDate, today) : null;
      return {
        name: String(f.name || '').trim(),
        category: String(f.category || '其他').trim(),
        kcal: Number(f.kcalPerServing || f.kcalPer100 || 0),
        proteinG: Number(f.proteinG || 0),
        serving: String(f.servingLabel || '').slice(0, 36),
        expiryDate: f.expiryDate || '',
        expiryDaysLeft: remDays,
      };
    }).filter((x) => x.name);

    const expiringSoon = pantryItems
      .filter((x) => x.expiryDaysLeft !== null && x.expiryDaysLeft <= 14)
      .sort((a, b) => a.expiryDaysLeft - b.expiryDaysLeft);

    const latestWeight = weights.length ? weights[weights.length - 1] : null;
    const todayActivity = icloudDays && icloudDays.days && icloudDays.days[today] ? icloudDays.days[today] : null;
    const medList = Array.isArray(meds && (meds.medications || meds.items)) ? (meds.medications || meds.items) : [];

    return {
      pantryCount: pantryItems.length,
      pantryItems,
      expiringSoon,
      todayMeals: todayMeals.map((m) => ({
        dishName: m.dishName || m.caption || '饮食记录',
        kcal: Math.round(Number(m.caloriesKcal || 0)),
        proteinG: Math.round(Number(m.proteinG || 0)),
      })),
      todayKcal,
      todayProteinG,
      todayWaterMl,
      targetKcal: Number((mp && mp.config && mp.config.holidayDailyTargetKcal) || 2000),
      latestWeightKg: latestWeight ? Number(latestWeight.weightKg || latestWeight.weight || 0) : null,
      todaySteps: todayActivity ? Number(todayActivity.steps || 0) : null,
      todaySmokingCount: smokingLogs.filter((s) => s && s.day === today).length,
      medications: medList.map((m) => `${m.name || m.title || ''}${m.timing ? `(${m.timing})` : ''}`).filter(Boolean),
    };
  }

  function buildReminders() {
    if (providers.getReminders) {
      try {
        const list = providers.getReminders();
        if (Array.isArray(list)) return list.slice(0, 20);
      } catch {}
    }
    const raw = readJsonSafe(path.join(rootDataDir, 'pet-reminders.json'), null)
      || readJsonSafe(path.join(uaDir, 'pet-reminders.json'), null);
    const items = Array.isArray(raw) ? raw : (Array.isArray(raw && raw.reminders) ? raw.reminders : []);
    return items
      .filter((r) => r && !r.done && !r.deleted && r.enabled !== false)
      .slice(0, 20)
      .map((r) => ({
        label: String(r.label || r.text || r.title || '').slice(0, 80),
        time: String(r.time || r.dueAt || r.cron || r.dailyTime || '').slice(0, 40),
        repeat: r.repeat || (r.dailyTime ? 'daily' : ''),
      }));
  }

  function buildParcels() {
    if (providers.getParcels) {
      try {
        const txt = providers.getParcels();
        if (txt) return { brief: String(txt).slice(0, 900) };
      } catch {}
    }
    const mp = readJsonSafe(path.join(uaDir, 'mail-parcel.json'), null);
    const parcels = Array.isArray(mp && mp.parcels) ? mp.parcels : [];
    const active = parcels.filter((p) => p && !p.delivered && !p.archived && p.status !== 'delivered');
    return {
      activeCount: active.length,
      items: active.slice(0, 12).map((p) => ({
        title: String(p.itemSummary || p.title || p.shop || p.trackingNumber || '快递').slice(0, 60),
        carrier: p.carrier || '',
        trackingNo: p.trackingNumber || p.trackingNo || '',
        status: p.latestStatus || p.statusText || p.status || '运输中',
      })),
    };
  }

  function buildGames(today) {
    const gdt = readJsonSafe(path.join(uaDir, 'game-daily-tracker.json'), null);
    const wuwa648 = readJsonSafe(path.join(uaDir, 'wuwa-double648-watch.json'), null);
    const slg = readJsonSafe(path.join(uaDir, 'slg-tracker.json'), null);
    let calendarBrief = '';
    if (providers.getGames) {
      try { calendarBrief = String(providers.getGames() || '').slice(0, 900); } catch {}
    }
    const daily = [];
    if (gdt && gdt.daily && typeof gdt.daily === 'object') {
      for (const [gid, st] of Object.entries(gdt.daily)) {
        if (st && typeof st === 'object') {
          daily.push({ gameId: gid, name: st.name || gid, done: Boolean(st.doneDate === today || st.done) });
        }
      }
    }
    const passes = [];
    const mpMap = (gdt && gdt.monthlyPasses) || {};
    for (const [gid, rec] of Object.entries(mpMap)) {
      if (!rec || !rec.expiresOn) continue;
      passes.push({ gameId: gid, name: rec.name || gid, remDays: diffDaysYmd(rec.expiresOn, today), expiresOn: rec.expiresOn });
    }
    return {
      daily,
      passes: passes.sort((a, b) => (a.remDays ?? 999) - (b.remDays ?? 999)),
      wuwa648: wuwa648 ? { active: Boolean(wuwa648.active), purchased: Boolean(wuwa648.purchased), cycle: wuwa648.cycle } : null,
      slgServers: slg && slg.servers ? Object.values(slg.servers).slice(0, 8) : [],
      calendarBrief,
    };
  }

  function buildFinance(today) {
    // Strictly EXCLUDE stock/FX/kabu in Fu edition!
    const allowMarket = edition !== 'fu';
    const ledger = readJsonSafe(path.join(uaDir, 'expense-ledger.json'), null);
    const ym = today.slice(0, 7);
    const entries = Array.isArray(ledger && ledger.entries) ? ledger.entries : [];
    const monthEntries = entries.filter((e) => e && String(e.date || e.day || '').startsWith(ym) && !e.excluded);
    const monthCount = monthEntries.length;

    let portfolioBrief = '';
    let marketBrief = '';
    let kabuBrief = '';
    if (allowMarket) {
      if (providers.getPortfolio) {
        try { portfolioBrief = String(providers.getPortfolio() || '').slice(0, 800); } catch {}
      }
      if (providers.getMarket) {
        try { marketBrief = String(providers.getMarket() || '').slice(0, 600); } catch {}
      }
      if (edition === 'owner') {
        const kabu = readJsonSafe(path.join(uaDir, 'kabu-advisor.json'), null);
        if (kabu && kabu.lastScanSummary) kabuBrief = String(kabu.lastScanSummary).slice(0, 400);
      }
    }
    return {
      month: ym,
      monthExpenseCount: monthCount,
      portfolioBrief,
      marketBrief,
      kabuBrief,
    };
  }

  function buildPriceWatch() {
    // Strictly EXCLUDE overseas price watch in Unified public edition (Rule #3)!
    if (edition === 'unified') return null;
    if (providers.getPriceWatch) {
      try {
        const txt = providers.getPriceWatch();
        if (txt) return { brief: String(txt).slice(0, 700) };
      } catch {}
    }
    return null;
  }

  function buildSnapshot({ force = false } = {}) {
    const now = Date.now();
    if (!force && cachedSnapshot && (now - lastBuildAt) < 15_000) {
      return cachedSnapshot;
    }
    const today = jstTodayYmd(now);
    const qqSynced = readJsonSafe(path.join(uaDir, 'qq-synced-summary.json'), null);
    const snap = {
      schemaVersion: 1,
      edition,
      today,
      updatedAt: now,
      healthPantry: buildPantryAndHealth(today),
      reminders: buildReminders(),
      parcels: buildParcels(),
      games: buildGames(today),
      finance: buildFinance(today),
      priceWatch: buildPriceWatch(),
      qqSynced: qqSynced && qqSynced.data ? { memberCode: qqSynced.memberCode, pulledAt: qqSynced.pulledAt, ...qqSynced.data } : null,
    };
    cachedSnapshot = snap;
    lastBuildAt = now;
    writeJsonAtomic(dbFile, snap);
    return snap;
  }

  function formatChatContext(queryText = '', { maxChars = 2800, force = false } = {}) {
    const snap = buildSnapshot({ force });
    const q = String(queryText || '');
    const hp = snap.healthPantry || {};
    const sections = [];

    // 1. Always-present global index header so the pet ALWAYS knows what live data exists!
    const overviewParts = [];
    if (hp.pantryCount > 0) overviewParts.push(`食料库 ${hp.pantryCount} 项`);
    overviewParts.push(`今日饮食 ${hp.todayKcal || 0} kcal（蛋白 ${hp.todayProteinG || 0}g，目标 ~${hp.targetKcal || 2000} kcal）`);
    if (hp.latestWeightKg) overviewParts.push(`体重 ${hp.latestWeightKg} kg`);
    if (hp.todaySteps !== null) overviewParts.push(`今日步数 ${hp.todaySteps}`);
    if (snap.reminders.length) overviewParts.push(`活跃提醒 ${snap.reminders.length} 条`);
    if (snap.parcels && (snap.parcels.activeCount || snap.parcels.brief)) {
      overviewParts.push(`快递 ${snap.parcels.activeCount != null ? `${snap.parcels.activeCount} 件在途` : '已同步'}`);
    }
    if (snap.games && snap.games.daily && snap.games.daily.length) {
      const doneN = snap.games.daily.filter((d) => d.done).length;
      overviewParts.push(`二游日课 ${doneN}/${snap.games.daily.length}`);
    }
    sections.push(`【统一汇总数据库总览（${snap.today} · ${edition === 'owner' ? 'J.A.R.V.I.S. 实时权威库' : '本地汇总库'}）】\n${overviewParts.join(' ｜ ')}`);

    // 2. Query-aware detailed expansion (also auto-expand pantry on ANY food/meal/ingredient mention!)
    const pantryNameHit = Array.isArray(hp.pantryItems) && hp.pantryItems.some((item) => {
      const n = String((item && item.name) || '').trim();
      return n.length >= 2 && q.includes(n.slice(0, Math.min(4, n.length)));
    });
    const wantPantry = pantryNameHit || /(?:食料|食物|食材|冰箱|柜子|家里有啥|家里有什么|吃啥|吃什么|吃了|刚吃|打算吃|能吃|晚餐|午餐|早餐|早饭|午饭|晚饭|加餐|夜宵|热量|卡路里|大卡|kcal|减脂|蛋白|脂肪|碳水|钠|保质期|临期|过期|菜单|食谱|做饭|配餐|零食|药|体重|步数|饮食|喝水|抽烟|健康|鸡蛋|全蛋|鸡爪|鸡胸|牛肉|猪肉|鱼|虾|牛奶|酸奶|豆浆|豆腐|米饭|面|面包|燕麦|蔬菜|水果|香肠|沙拉|咖啡|外卖|火锅|烧烤)/i.test(q);
    if (wantPantry) {
      const lines = [];
      if (hp.todayMeals && hp.todayMeals.length) {
        lines.push(`• 今日已吃（合计 ${hp.todayKcal} kcal / 蛋白 ${hp.todayProteinG}g）：` + hp.todayMeals.map((m) => `${m.dishName}(${m.kcal}kcal)`).join('、'));
      } else {
        lines.push(`• 今日尚未录入饮食（预算约 ${hp.targetKcal} kcal）`);
      }
      if (hp.expiringSoon && hp.expiringSoon.length) {
        lines.push('• ⚠️ 临期/需优先消耗：' + hp.expiringSoon.slice(0, 8).map((x) => `${x.name}(${x.expiryDate}, ${x.expiryDaysLeft <= 0 ? '已到期/今天到期' : `剩${x.expiryDaysLeft}天`})`).join('、'));
      }
      if (hp.pantryItems && hp.pantryItems.length) {
        // Prioritize main food / protein / meals / staples first, then condiments
        const mains = hp.pantryItems.filter((x) => !/调料|酱|饮品|茶/.test(x.category));
        const extras = hp.pantryItems.filter((x) => /调料|酱|饮品|茶/.test(x.category));
        const ordered = [...mains, ...extras];
        const listStr = ordered.map((x) => `${x.name}(${x.kcal}kcal${x.proteinG ? `/P${x.proteinG}g` : ''}${x.expiryDate ? `/期${x.expiryDate.slice(5)}` : ''})`).join('；');
        lines.push(`• 食料库现有（共 ${hp.pantryCount} 项）：${listStr}`);
      }
      if (hp.medications && hp.medications.length) {
        lines.push(`• 常服药：${hp.medications.join('、')}`);
      }
      sections.push('【食料库与健康实时数据】\n' + lines.join('\n'));
    }

    const wantRemind = /(?:提醒|日程|安排|待办|计划|闹钟|几点|干啥|做什么)/i.test(q);
    if (wantRemind && snap.reminders.length) {
      sections.push('【当前活跃提醒】\n' + snap.reminders.slice(0, 10).map((r) => `• ${r.time ? `[${r.time}] ` : ''}${r.label}`).join('\n'));
    }

    const wantParcel = /(?:快递|物流|包裹|单号|到哪|收货|未取|未收)/i.test(q);
    if (wantParcel && snap.parcels) {
      if (snap.parcels.brief) {
        sections.push('【在途快递实时状态】\n' + snap.parcels.brief);
      } else if (snap.parcels.items && snap.parcels.items.length) {
        sections.push('【在途快递】\n' + snap.parcels.items.map((p) => `• ${p.title}（${p.carrier} ${p.trackingNo}）：${p.status}`).join('\n'));
      }
    }

    const wantGames = /(?:二游|游戏|日历|月卡|大月卡|战令|日课|清体力|鸣潮|原神|崩铁|绝区零|蓝色星原|白银之城|终末地|1999|方舟|少前|三谋|率土|648|双倍|卡池|配队)/i.test(q);
    if (wantGames && snap.games) {
      const gLines = [];
      if (snap.games.daily && snap.games.daily.length) {
        gLines.push('• 今日日课：' + snap.games.daily.map((d) => `${d.name}${d.done ? '✅' : '⬜'}`).join(' '));
      }
      if (snap.games.passes && snap.games.passes.length) {
        gLines.push('• 小月卡倒计时：' + snap.games.passes.slice(0, 10).map((p) => `${p.name}(剩${p.remDays}天)`).join('、'));
      }
      if (snap.games.wuwa648) {
        gLines.push(`• 鸣潮648双倍守护：${snap.games.wuwa648.purchased ? '已确认购买并终止' : `守护中(${snap.games.wuwa648.cycle})`}`);
      }
      if (snap.games.calendarBrief) gLines.push(snap.games.calendarBrief);
      if (gLines.length) sections.push('【二游与区服实时数据】\n' + gLines.join('\n'));
    }

    const wantFinance = /(?:行情|股票|基金|持仓|仓位|盈亏|外汇|汇率|日元|账本|花了|消费|支出|预算|kabu|做空|止盈)/i.test(q);
    if (wantFinance && snap.finance) {
      const fLines = [`• 本月账本记录：${snap.finance.month} 共 ${snap.finance.monthExpenseCount} 笔`];
      if (snap.finance.portfolioBrief) fLines.push(snap.finance.portfolioBrief);
      if (snap.finance.marketBrief) fLines.push(snap.finance.marketBrief);
      if (snap.finance.kabuBrief) fLines.push('• kabu策略：' + snap.finance.kabuBrief);
      sections.push('【账本与行情数据】\n' + fLines.join('\n'));
    }

    const wantPrice = /(?:盯梢|降价|补货|煤炉|mercari|ebay|商品监控)/i.test(q);
    if (wantPrice && snap.priceWatch && snap.priceWatch.brief) {
      sections.push('【商品盯梢数据】\n' + snap.priceWatch.brief);
    }

    // Merge user's own opt-in QQ-side bidirectional synced summary (when bound!)
    if (snap.qqSynced) {
      const qs = snap.qqSynced;
      const qLines = [];
      if (qs.dailyList && qs.dailyList.length) qLines.push(`• QQ端二游日课：${qs.dailyList.join(' ')}`);
      if (qs.passes && qs.passes.length) qLines.push(`• QQ端月卡：${qs.passes.join('、')}`);
      if (qs.doubleWatches && qs.doubleWatches.length) qLines.push(`• QQ端周年双倍提醒：${qs.doubleWatches.join('、')}`);
      if (qs.slgServers && qs.slgServers.length) qLines.push(`• QQ端三谋/率土区服：${qs.slgServers.join('；')}`);
      if (qs.fuReminders && qs.fuReminders.length) qLines.push(`• QQ端提醒：${qs.fuReminders.join('、')}`);
      if (qs.activeParcels && qs.activeParcels.length) qLines.push(`• QQ端快递：${qs.activeParcels.join('、')}`);
      if (qLines.length) {
        sections.push(`【QQ 同步回流数据（${qs.memberCode || '已绑定'}）】\n` + qLines.join('\n'));
      }
    }

    const full = sections.join('\n\n');
    return full.length > maxChars ? full.slice(0, maxChars - 16) + '\n…（已按长度截断）' : full;
  }

  return {
    dbFile,
    buildSnapshot,
    formatChatContext,
  };
}

module.exports = { createUnifiedContextDb };
