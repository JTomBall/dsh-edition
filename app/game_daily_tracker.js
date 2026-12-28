'use strict';

/**
 * 二游每日日课追踪 + 小月卡 / 大月卡（战令）充值与到期提醒模块
 * ---------------------------------------------------------------------------
 * 1. 游戏列表严格以 game-calendar-config.json 的 enabledGames 为唯一数据源（Single Source of Truth）：
 *    用户在二游日历卡片勾选/取消任何游戏，日课与月卡追踪自动同步增减；
 * 2. 支持双触发提醒：
 *    - 触发 A：回家开机自动启动桌面大肥鱼时；
 *    - 触发 B：台式机已开机且书桌下 SwitchBot 人感 Pro 检测到入座时（/api/pc/desk-presence）；
 *    每日按 JST 05:00 游戏日重置，每游戏日最多主动提醒一次不刷屏；
 * 3. 支持 Windows 前台游戏进程自动识别打卡（累计运行 >= 2 分钟自动勾掉今日日课）；
 * 4. 支持小月卡（30 天滚动倒计时，<= 3 天预警）+ 大月卡/战令（自动关联版本更新日期，<= 5 天清级预警），
 *    并独立区分国服人民币（CNY）与国际服/日服外币结算（如白银之城国际服同步但按国际服结算）。
 */

const fs = require('fs');
const path = require('path');

const DAY_MS = 86400000;

const GAME_DAILY_META = Object.freeze({
  genshin: {
    id: 'genshin',
    name: '原神',
    aliases: ['原神', 'genshin', 'ys'],
    released: true,
    resetHourJst: 5,
    billingRegion: 'cn',
    billingCurrency: 'CNY',
    billingNote: '国服/官服人民币结算',
    mpName: '空月祝福',
    mpPrice: '¥30',
    bpName: '珍珠纪行',
    bpPrice: '¥68',
    versionDays: 42,
    processRe: /(?:yuanshen|genshinimpact)/i,
  },
  starrail: {
    id: 'starrail',
    name: '崩坏：星穹铁道',
    aliases: ['崩铁', '星铁', '星穹铁道', '崩坏星穹铁道', 'hsr', 'starrail'],
    released: true,
    resetHourJst: 5,
    billingRegion: 'cn',
    billingCurrency: 'CNY',
    billingNote: '国服人民币结算',
    mpName: '列车补给凭证',
    mpPrice: '¥30',
    bpName: '无名客的荣勋',
    bpPrice: '¥68',
    versionDays: 42,
    processRe: /(?:starrail)/i,
  },
  zzz: {
    id: 'zzz',
    name: '绝区零',
    aliases: ['绝区零', 'zzz', 'zenless'],
    released: true,
    resetHourJst: 5,
    billingRegion: 'cn',
    billingCurrency: 'CNY',
    billingNote: '国服人民币结算',
    mpName: '绳网会员',
    mpPrice: '¥30',
    bpName: '丽都城募',
    bpPrice: '¥68',
    versionDays: 42,
    processRe: /(?:zenlesszonezero)/i,
  },
  hi3: {
    id: 'hi3',
    name: '崩坏3',
    aliases: ['崩坏3', '崩3', 'hi3', 'bh3'],
    released: true,
    resetHourJst: 5,
    billingRegion: 'cn',
    billingCurrency: 'CNY',
    billingNote: '国服人民币结算',
    mpName: '月卡',
    mpPrice: '¥30',
    bpName: '进阶凭证',
    bpPrice: '¥60',
    versionDays: 42,
    processRe: /(?:bh3)/i,
  },
  wuwa: {
    id: 'wuwa',
    name: '鸣潮',
    aliases: ['鸣潮', 'wuwa', 'wuthering'],
    released: true,
    resetHourJst: 5,
    billingRegion: 'cn',
    billingCurrency: 'CNY',
    billingNote: '国服人民币结算',
    mpName: '月相观测卡',
    mpPrice: '¥30',
    bpName: '先约电台',
    bpPrice: '¥68',
    versionDays: 42,
    processRe: /(?:client-win64-shipping|wuthering)/i,
  },
  arknights: {
    id: 'arknights',
    name: '明日方舟',
    aliases: ['明日方舟', '方舟', 'arknights', 'mrfz'],
    released: true,
    resetHourJst: 5,
    billingRegion: 'cn',
    billingCurrency: 'CNY',
    billingNote: '国服人民币结算（手机/模拟器）',
    mpName: '月卡',
    mpPrice: '¥30',
    bpName: '寻访组合/活动战令',
    bpPrice: '¥68',
    versionDays: 30,
    processRe: /(?:arknights)/i,
  },
  reverse1999: {
    id: 'reverse1999',
    name: '重返未来：1999',
    aliases: ['1999', '重返未来', '重返未来1999', 'reverse1999'],
    released: true,
    resetHourJst: 6,
    billingRegion: 'cn',
    billingCurrency: 'CNY',
    billingNote: '国服人民币结算',
    mpName: '咆哮月卡',
    mpPrice: '¥30',
    bpName: '吼吼点唱机',
    bpPrice: '¥68',
    versionDays: 42,
    processRe: /(?:reverse1999)/i,
  },
  gf2: {
    id: 'gf2',
    name: '少女前线2：追放',
    aliases: ['少前2', '少女前线2', '追放', 'gf2'],
    released: true,
    resetHourJst: 6,
    billingRegion: 'cn',
    billingCurrency: 'CNY',
    billingNote: '国服人民币结算',
    mpName: '月卡',
    mpPrice: '¥30',
    bpName: '远航巡录',
    bpPrice: '¥68',
    versionDays: 42,
    processRe: /(?:gf2_exilium|gf2)/i,
  },
  silverpalace: {
    id: 'silverpalace',
    name: '白银之城',
    aliases: ['白银之城', '白銀の城', 'silverpalace', 'silver palace'],
    released: true,
    resetHourJst: 5,
    billingRegion: 'global',
    billingCurrency: 'JPY/USD',
    billingNote: '国际服（国服/国际服进度同步，按国际服外币/日元结算）',
    mpName: '小月卡（国际服）',
    mpPrice: 'JPY/USD 外币结算',
    bpName: '大月卡/战令（国际服）',
    bpPrice: 'JPY/USD 外币结算',
    versionDays: 42,
    processRe: /(?:silverpalace)/i,
  },
  endfield: {
    id: 'endfield',
    name: '明日方舟：终末地',
    aliases: ['终末地', 'endfield'],
    released: true,
    resetHourJst: 5,
    billingRegion: 'cn',
    billingCurrency: 'CNY',
    billingNote: '国服人民币结算',
    mpName: '月卡',
    mpPrice: '¥30',
    bpName: '战令',
    bpPrice: '¥68',
    versionDays: 42,
    processRe: /(?:endfield)/i,
  },
  nte: {
    id: 'nte',
    name: '异环',
    aliases: ['异环', 'nte'],
    released: true,
    resetHourJst: 5,
    billingRegion: 'cn',
    billingCurrency: 'CNY',
    billingNote: '国服人民币结算',
    mpName: '月卡',
    mpPrice: '¥30',
    bpName: '战令',
    bpPrice: '¥68',
    versionDays: 42,
    processRe: /(?:neverness|nte)/i,
  },
  azurpromilia: {
    id: 'azurpromilia',
    name: '蓝色星原：旅谣',
    aliases: ['蓝色星原', '旅谣', '蓝色旅谣', '蓝色星', 'azurpromilia'],
    released: true,
    resetHourJst: 5,
    billingRegion: 'asia',
    billingCurrency: 'JPY/USD',
    billingNote: '亚服（外币/日元结算）',
    mpName: '小月卡（亚服）',
    mpPrice: 'JPY/USD 外币结算',
    bpName: '大月卡/战令（亚服）',
    bpPrice: 'JPY/USD 外币结算',
    versionDays: 42,
    processRe: /(?:azurpromilia)/i,
  },
  petitplanet: {
    id: 'petitplanet',
    name: '星布谷地',
    aliases: ['星布谷地', 'petitplanet'],
    released: true,
    resetHourJst: 5,
    billingRegion: 'cn',
    billingCurrency: 'CNY',
    billingNote: '全服同步（国服人民币结算）',
    mpName: '月卡',
    mpPrice: '¥30',
    bpName: '战令',
    bpPrice: '¥68',
    versionDays: 42,
    processRe: /(?:petitplanet)/i,
  },
  bluearchive: {
    id: 'bluearchive',
    name: '蔚蓝档案',
    aliases: ['蔚蓝档案', 'ba', 'bluearchive', 'ブルアカ'],
    released: true,
    resetHourJst: 4,
    billingRegion: 'jp',
    billingCurrency: 'JPY',
    billingNote: '日服日元结算',
    mpName: 'マンスリーパッケージ',
    mpPrice: '¥1,000',
    bpName: 'マンスリー(ハーフ)',
    bpPrice: '¥500',
    versionDays: 30,
    processRe: /(?:bluearchive)/i,
  },
  nikke: {
    id: 'nikke',
    name: 'NIKKE：胜利女神',
    aliases: ['nikke', '妮姬', '胜利女神'],
    released: true,
    resetHourJst: 5,
    billingRegion: 'global',
    billingCurrency: 'JPY/USD',
    billingNote: '国际服/日服外币结算',
    mpName: '30日补给',
    mpPrice: '¥800',
    bpName: 'Mission Pass',
    bpPrice: '¥3,200',
    versionDays: 30,
    processRe: /(?:nikke)/i,
  },
  ananta: {
    id: 'ananta',
    name: '无限大',
    aliases: ['无限大', 'ananta'],
    released: false,
    resetHourJst: 5,
    billingRegion: 'cn',
    billingCurrency: 'CNY',
    billingNote: '公测后自动转入日课',
    mpName: '月卡',
    mpPrice: '¥30',
    bpName: '战令',
    bpPrice: '¥68',
    versionDays: 42,
    processRe: /(?:ananta)/i,
  },
});

function readJsonSafe(filePath, fallback = null) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return fallback;
  }
}

/**
 * Compute current "game day" string (YYYY-MM-DD) using JST 05:00 reset boundary.
 * E.g. 2026-12-29 04:25 JST still belongs to game-day 2026-12-28; 05:00 JST flips to 2026-12-29.
 */
function getGameDayKey(nowMs = Date.now(), resetHourJst = 5) {
  const jstMs = nowMs + 9 * 3600 * 1000 - resetHourJst * 3600 * 1000;
  const d = new Date(jstMs);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function getTodayYmdJst(nowMs = Date.now()) {
  const d = new Date(nowMs + 9 * 3600 * 1000);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}

function addDaysYmd(ymd, days) {
  const m = String(ymd || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return '';
  const dt = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + Number(days || 0)));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
}

function diffDaysYmd(targetYmd, baseYmd = getTodayYmdJst()) {
  const a = Date.parse(targetYmd + 'T00:00:00Z');
  const b = Date.parse(baseYmd + 'T00:00:00Z');
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.round((a - b) / DAY_MS);
}

function resolveGameId(rawQuery) {
  const q = String(rawQuery || '').trim().toLowerCase();
  if (!q) return '';
  if (GAME_DAILY_META[q]) return q;
  for (const meta of Object.values(GAME_DAILY_META)) {
    if (meta.name.toLowerCase() === q) return meta.id;
    if ((meta.aliases || []).some((a) => a.toLowerCase() === q)) return meta.id;
  }
  for (const meta of Object.values(GAME_DAILY_META)) {
    if (meta.name.toLowerCase().includes(q) || (meta.aliases || []).some((a) => q.includes(a.toLowerCase()))) {
      return meta.id;
    }
  }
  return '';
}

function createGameDailyTracker({
  stateFile,
  gameCalendarConfigFile,
  gameCalendarService = null,
  log = () => {},
} = {}) {
  let state = {
    version: 1,
    updatedAt: 0,
    dailyChecks: {}, // { "YYYY-MM-DD": { genshin: { done: true, by: 'manual'|'auto-proc', at } } }
    monthlyPasses: {}, // { genshin: { expiresOn: 'YYYY-MM-DD', billingCurrency, billingNote, updatedAt } }
    battlePasses: {},  // { genshin: { purchased: true, endsOn: 'YYYY-MM-DD', billingCurrency, billingNote, updatedAt } }
    billingOverrides: {
      silverpalace: {
        billingRegion: 'global',
        billingCurrency: 'JPY/USD',
        billingNote: '国际服（与国服进度同步，按国际服外币结算）',
      },
    },
    releasedOverrides: {}, // allow marking upcoming game as released once launched
    lastRemindDayKey: '',
    lastRemindAt: 0,
    lastRemindReason: '',
    lastPassAlertDay: '',
    procAccumSec: {}, // { "YYYY-MM-DD:genshin": seconds }
  };

  function load() {
    const raw = readJsonSafe(stateFile, null);
    if (raw && typeof raw === 'object') {
      state = {
        ...state,
        ...raw,
        dailyChecks: (raw.dailyChecks && typeof raw.dailyChecks === 'object') ? raw.dailyChecks : {},
        monthlyPasses: (raw.monthlyPasses && typeof raw.monthlyPasses === 'object') ? raw.monthlyPasses : {},
        battlePasses: (raw.battlePasses && typeof raw.battlePasses === 'object') ? raw.battlePasses : {},
        billingOverrides: {
          ...state.billingOverrides,
          ...((raw.billingOverrides && typeof raw.billingOverrides === 'object') ? raw.billingOverrides : {}),
        },
        releasedOverrides: (raw.releasedOverrides && typeof raw.releasedOverrides === 'object') ? raw.releasedOverrides : {},
        procAccumSec: (raw.procAccumSec && typeof raw.procAccumSec === 'object') ? raw.procAccumSec : {},
      };
    }
  }

  function save() {
    if (!stateFile) return;
    try {
      // Keep only last 14 days of dailyChecks and procAccumSec
      const dayKeys = Object.keys(state.dailyChecks).sort();
      if (dayKeys.length > 14) {
        for (const k of dayKeys.slice(0, dayKeys.length - 14)) delete state.dailyChecks[k];
      }
      const curDay = getGameDayKey();
      for (const k of Object.keys(state.procAccumSec || {})) {
        if (!k.startsWith(curDay + ':')) delete state.procAccumSec[k];
      }
      state.updatedAt = Date.now();
      fs.mkdirSync(path.dirname(stateFile), { recursive: true });
      fs.writeFileSync(stateFile, JSON.stringify(state, null, 2) + '\n', 'utf8');
    } catch (e) {
      log('game-daily-tracker save err: ' + ((e && e.message) || e));
    }
  }

  load();

  function getMeta(gameId) {
    const base = GAME_DAILY_META[gameId] || {
      id: gameId,
      name: gameId,
      aliases: [gameId],
      released: true,
      resetHourJst: 5,
      billingRegion: 'cn',
      billingCurrency: 'CNY',
      billingNote: '国服人民币结算',
      mpName: '小月卡',
      mpPrice: '¥30',
      bpName: '大月卡/战令',
      bpPrice: '¥68',
      versionDays: 42,
      processRe: null,
    };
    const billOv = state.billingOverrides && state.billingOverrides[gameId];
    const relOv = state.releasedOverrides && state.releasedOverrides[gameId];
    return {
      ...base,
      ...(billOv || {}),
      released: typeof relOv === 'boolean' ? relOv : base.released,
    };
  }

  /**
   * Read the authoritative enabled game list from game-calendar-config.json (Single Source of Truth).
   */
  function getCardGames() {
    const cfg = readJsonSafe(gameCalendarConfigFile, null);
    const enabledMap = (cfg && cfg.enabledGames && typeof cfg.enabledGames === 'object') ? cfg.enabledGames : {};
    const regionsMap = (cfg && cfg.regions && typeof cfg.regions === 'object') ? cfg.regions : {};
    const activeReleased = [];
    const activeUpcoming = [];
    for (const [id, on] of Object.entries(enabledMap)) {
      if (!on) continue;
      const meta = getMeta(id);
      const reg = Array.isArray(regionsMap[id]) ? regionsMap[id][0] : (regionsMap[id] || 'sync');
      const entry = { ...meta, calendarRegion: reg };
      if (meta.released) activeReleased.push(entry);
      else activeUpcoming.push(entry);
    }
    return { activeReleased, activeUpcoming, allEnabledIds: Object.keys(enabledMap).filter((k) => enabledMap[k]) };
  }

  function getDailyStatus(nowMs = Date.now()) {
    const dayKey = getGameDayKey(nowMs, 5);
    const checks = state.dailyChecks[dayKey] || {};
    const { activeReleased, activeUpcoming } = getCardGames();
    const games = activeReleased.map((g) => {
      const rec = checks[g.id] || null;
      return {
        ...g,
        done: Boolean(rec && rec.done),
        by: (rec && rec.by) || '',
        doneAt: (rec && rec.at) || 0,
      };
    });
    const doneCount = games.filter((g) => g.done).length;
    const pending = games.filter((g) => !g.done);
    return {
      dayKey,
      games,
      upcoming: activeUpcoming,
      totalCount: games.length,
      doneCount,
      pendingCount: pending.length,
      pending,
      allDone: games.length > 0 && pending.length === 0,
    };
  }

  function markDone(gameIdOrAll, { done = true, by = 'manual', nowMs = Date.now() } = {}) {
    const dayKey = getGameDayKey(nowMs, 5);
    if (!state.dailyChecks[dayKey]) state.dailyChecks[dayKey] = {};
    if (String(gameIdOrAll).toLowerCase() === 'all') {
      const { activeReleased } = getCardGames();
      for (const g of activeReleased) {
        state.dailyChecks[dayKey][g.id] = { done: Boolean(done), by, at: nowMs };
      }
      save();
      return { ok: true, dayKey, count: activeReleased.length, status: getDailyStatus(nowMs) };
    }
    const gid = resolveGameId(gameIdOrAll);
    if (!gid) return { ok: false, error: `未识别游戏「${gameIdOrAll}」` };
    state.dailyChecks[dayKey][gid] = { done: Boolean(done), by, at: nowMs };
    save();
    return { ok: true, dayKey, gameId: gid, gameName: getMeta(gid).name, done: Boolean(done), status: getDailyStatus(nowMs) };
  }

  function toggleDone(gameId, nowMs = Date.now()) {
    const st = getDailyStatus(nowMs);
    const cur = st.games.find((g) => g.id === gameId);
    const nextDone = cur ? !cur.done : true;
    return markDone(gameId, { done: nextDone, by: 'manual', nowMs });
  }

  /**
   * Called periodically on Windows desktop with current foreground/running process names.
   * Auto-checks off a released card-enabled game once it runs for >= 120 seconds in the current game-day.
   */
  function recordProcessTick(processNames, tickSec = 30, nowMs = Date.now()) {
    const names = Array.isArray(processNames) ? processNames.map((s) => String(s || '')) : [String(processNames || '')];
    if (!names.length) return [];
    const st = getDailyStatus(nowMs);
    const newlyDone = [];
    for (const g of st.pending) {
      if (!g.processRe) continue;
      if (names.some((n) => g.processRe.test(n))) {
        const key = `${st.dayKey}:${g.id}`;
        state.procAccumSec[key] = (Number(state.procAccumSec[key]) || 0) + Math.max(5, Number(tickSec) || 30);
        if (state.procAccumSec[key] >= 120) {
          markDone(g.id, { done: true, by: 'auto-proc', nowMs });
          newlyDone.push(g);
        } else {
          save();
        }
      }
    }
    return newlyDone;
  }

  function setMonthlyPass(gameQuery, daysRemaining = 30, opts = {}) {
    const gid = resolveGameId(gameQuery);
    if (!gid) return { ok: false, error: `未识别游戏「${gameQuery}」` };
    const meta = getMeta(gid);
    const days = Math.max(1, Math.min(365, Math.round(Number(daysRemaining) || 30)));
    const today = getTodayYmdJst();
    const cur = state.monthlyPasses[gid];
    let expiresOn = addDaysYmd(today, days);
    if (opts.extend && cur && cur.expiresOn && diffDaysYmd(cur.expiresOn, today) > 0) {
      expiresOn = addDaysYmd(cur.expiresOn, days);
    }
    const currency = String(opts.billingCurrency || meta.billingCurrency || 'CNY');
    const note = String(opts.billingNote || meta.billingNote || '');
    state.monthlyPasses[gid] = {
      gameId: gid,
      gameName: meta.name,
      mpName: meta.mpName,
      expiresOn,
      billingCurrency: currency,
      billingNote: note,
      updatedAt: Date.now(),
    };
    save();
    return { ok: true, gameId: gid, record: state.monthlyPasses[gid], remainingDays: diffDaysYmd(expiresOn, today) };
  }

  function inferNextVersionDate(gameId) {
    if (!gameCalendarService || typeof gameCalendarService.getSnapshot !== 'function') return '';
    try {
      const snap = gameCalendarService.getSnapshot();
      const events = (snap && Array.isArray(snap.events)) ? snap.events : [];
      const today = getTodayYmdJst();
      const upcoming = events
        .filter((e) => e && e.gameId === gameId && (e.category === 'version' || e.category === 'maint') && e.date && e.date > today)
        .sort((a, b) => String(a.date).localeCompare(String(b.date)));
      return upcoming.length ? upcoming[0].date : '';
    } catch {
      return '';
    }
  }

  function setBattlePass(gameQuery, { endsOn = '', daysLeft = null, purchased = true, billingCurrency = '' } = {}) {
    const gid = resolveGameId(gameQuery);
    if (!gid) return { ok: false, error: `未识别游戏「${gameQuery}」` };
    const meta = getMeta(gid);
    const today = getTodayYmdJst();
    let finalEndsOn = String(endsOn || '').trim();
    if (!finalEndsOn && Number.isFinite(Number(daysLeft)) && Number(daysLeft) > 0) {
      finalEndsOn = addDaysYmd(today, Math.round(Number(daysLeft)));
    }
    if (!finalEndsOn) {
      finalEndsOn = inferNextVersionDate(gid) || addDaysYmd(today, meta.versionDays || 42);
    }
    state.battlePasses[gid] = {
      gameId: gid,
      gameName: meta.name,
      bpName: meta.bpName,
      purchased: purchased !== false,
      endsOn: finalEndsOn,
      billingCurrency: String(billingCurrency || meta.billingCurrency || 'CNY'),
      billingNote: meta.billingNote || '',
      updatedAt: Date.now(),
    };
    save();
    return { ok: true, gameId: gid, record: state.battlePasses[gid], remainingDays: diffDaysYmd(finalEndsOn, today) };
  }

  function getPassSummary(nowMs = Date.now()) {
    const today = getTodayYmdJst(nowMs);
    const { allEnabledIds } = getCardGames();
    const enabledSet = new Set(allEnabledIds);
    const mpList = [];
    const bpList = [];
    const alerts = [];

    for (const [gid, rec] of Object.entries(state.monthlyPasses || {})) {
      if (!rec || !rec.expiresOn) continue;
      const rem = diffDaysYmd(rec.expiresOn, today);
      const item = { ...rec, remainingDays: rem, onCard: enabledSet.has(gid) };
      mpList.push(item);
      if (rem !== null && rem <= 3 && rem >= -2) {
        alerts.push({
          kind: 'mp',
          gameId: gid,
          text: rem <= 0
            ? `💳 ${rec.gameName}「${rec.mpName}」已到期（${rec.expiresOn} · ${rec.billingCurrency}）`
            : `💳 ${rec.gameName}「${rec.mpName}」仅剩 ${rem} 天到期（${rec.expiresOn} · ${rec.billingCurrency}）`,
        });
      }
    }

    for (const [gid, rec] of Object.entries(state.battlePasses || {})) {
      if (!rec || !rec.endsOn) continue;
      const rem = diffDaysYmd(rec.endsOn, today);
      const item = { ...rec, remainingDays: rem, onCard: enabledSet.has(gid) };
      bpList.push(item);
      if (rem !== null && rem <= 5 && rem >= 0) {
        alerts.push({
          kind: 'bp',
          gameId: gid,
          text: `🎫 ${rec.gameName}「${rec.bpName}」剩 ${rem} 天结束（${rec.endsOn} · ${rec.billingCurrency}），记得清满级领完奖励！`,
        });
      }
    }

    mpList.sort((a, b) => (a.remainingDays ?? 999) - (b.remainingDays ?? 999));
    bpList.sort((a, b) => (a.remainingDays ?? 999) - (b.remainingDays ?? 999));
    return { today, mpList, bpList, alerts };
  }

  /**
   * Evaluate whether a trigger ('pc_boot' | 'desk_presence') should fire today's reminder.
   * Fires at most ONCE per JST 05:00 game-day when pending dailies > 0 or urgent pass alerts exist.
   */
  function evaluateTrigger(reason = 'pc_boot', { nowMs = Date.now(), force = false } = {}) {
    const st = getDailyStatus(nowMs);
    const pass = getPassSummary(nowMs);
    if (!st.pendingCount && !pass.alerts.length) {
      return { shouldNotify: false, reason: 'nothing-pending', status: st, pass };
    }
    if (!force && state.lastRemindDayKey === st.dayKey) {
      return { shouldNotify: false, reason: 'already-reminded-today', status: st, pass };
    }
    state.lastRemindDayKey = st.dayKey;
    state.lastRemindAt = nowMs;
    state.lastRemindReason = String(reason || 'pc_boot');
    save();

    const triggerLabel = reason === 'desk_presence' ? '书桌人感检测到你坐到电脑前啦' : '欢迎回家开机';
    const pendingNames = st.pending.map((g) => g.name).join('、');
    const voiceLine = st.pendingCount
      ? `${triggerLabel}！今天二游日课还有 ${st.pendingCount} 款没清：${st.pending.slice(0, 4).map((g) => g.name).join('、')}${st.pendingCount > 4 ? '等' : ''}，顺手收个菜吧～`
      : `${triggerLabel}！有二游月卡或战令快到期啦，记得看一眼手机卡片哦～`;

    return {
      shouldNotify: true,
      triggerReason: reason,
      voiceLine,
      cardText: formatDailyCardText(nowMs, { intro: `🎮 ${triggerLabel} · 二游日课 & 月卡看板` }),
      replyMarkup: buildDailyInlineKeyboard(nowMs),
      status: st,
      pass,
    };
  }

  function formatDailyCardText(nowMs = Date.now(), { intro = '' } = {}) {
    const st = getDailyStatus(nowMs);
    const pass = getPassSummary(nowMs);
    const lines = [
      intro || `🎮 二游每日日课看板（游戏日 ${st.dayKey} · 05:00 JST 刷新）`,
      `• 已自动同步二游日历卡片勾选：当前追踪 **${st.totalCount} 款已公测**（已完成 ${st.doneCount}/${st.totalCount}）`,
    ];
    if (st.games.length) {
      lines.push('');
      for (const g of st.games) {
        const mark = g.done ? '✅' : '⬜';
        const byTag = g.done ? (g.by === 'auto-proc' ? '（🤖 自动识别已玩）' : '（已打卡）') : '';
        const billTag = g.billingRegion !== 'cn' ? ` · ${g.billingCurrency}` : '';
        lines.push(`${mark} ${g.name}${billTag}${byTag}`);
      }
    } else {
      lines.push('（二游日历卡片里当前没有开启已公测游戏）');
    }
    if (st.upcoming.length) {
      lines.push('');
      lines.push(`⏳ 卡片已勾但未开服（公测后自动入列）：${st.upcoming.map((g) => g.name).join('、')}`);
    }
    if (pass.alerts.length) {
      lines.push('');
      lines.push('🔔 月卡 / 战令临期预警：');
      for (const a of pass.alerts) lines.push(`• ${a.text}`);
    }
    return lines.join('\n');
  }

  function formatPassCardText(nowMs = Date.now()) {
    const pass = getPassSummary(nowMs);
    const lines = [`💳 二游小月卡 & 大月卡/战令管家（${pass.today}）`];
    if (pass.mpList.length) {
      lines.push('');
      lines.push('🌙 小月卡（30天滚动倒计时 · ≤3天预警）：');
      for (const m of pass.mpList) {
        const icon = m.remainingDays <= 0 ? '🔴' : (m.remainingDays <= 3 ? '🟠' : '🟢');
        const remStr = m.remainingDays <= 0 ? `已到期 ${Math.abs(m.remainingDays)} 天` : `剩 ${m.remainingDays} 天`;
        lines.push(`${icon} ${m.gameName} · ${m.mpName}：${remStr}（到期 ${m.expiresOn} · ${m.billingCurrency}）`);
      }
    } else {
      lines.push('\n🌙 小月卡：尚未登记（示范：`/daily_mp 原神 30` 或 `/daily_mp 白银之城 30`）');
    }
    if (pass.bpList.length) {
      lines.push('');
      lines.push('🎫 大月卡 / 战令（版本周期联动 · ≤5天清级预警）：');
      for (const b of pass.bpList) {
        const icon = b.remainingDays <= 5 ? '🟠' : '🟢';
        const remStr = b.remainingDays < 0 ? '本周期已结束' : `剩 ${b.remainingDays} 天`;
        lines.push(`${icon} ${b.gameName} · ${b.bpName}：${remStr}（截止 ${b.endsOn} · ${b.billingCurrency}）`);
      }
    } else {
      lines.push('\n🎫 大月卡/战令：尚未登记（示范：`/daily_bp 星铁` 自动挂钩下版本更新日，或 `/daily_bp 原神 2027-01-20`）');
    }
    lines.push('\n💱 结算备注：白银之城已标注国际服（与国服进度同步 · `JPY/USD` 外币结算）；其余默认按卡片区服匹配。');
    return lines.join('\n');
  }

  function buildDailyInlineKeyboard(nowMs = Date.now()) {
    const st = getDailyStatus(nowMs);
    const rows = [];
    for (let i = 0; i < st.games.length; i += 2) {
      const pair = st.games.slice(i, i + 2).map((g) => ({
        text: `${g.done ? '✅' : '⬜'} ${g.name.replace(/^崩坏：|^重返未来：|^少女前线2：/, '')}`,
        callback_data: `gdaily:toggle:${g.id}`,
      }));
      rows.push(pair);
    }
    rows.push([
      { text: st.allDone ? '🎉 今日已全清' : '✅ 一键全部清完', callback_data: 'gdaily:all_done' },
      { text: '💳 月卡 / 战令', callback_data: 'gdaily:pass' },
      { text: '📅 二游日历', callback_data: 'gc:refresh' },
    ]);
    return { inline_keyboard: rows };
  }

  function buildPassInlineKeyboard(nowMs = Date.now()) {
    const pass = getPassSummary(nowMs);
    const rows = [];
    for (const m of pass.mpList.slice(0, 4)) {
      rows.push([{ text: `🔄 ${m.gameName} 月卡续费 +30天`, callback_data: `gdaily:mp_ext:${m.gameId}` }]);
    }
    rows.push([
      { text: '🎮 返回今日日课', callback_data: 'gdaily:show' },
      { text: '📅 二游更新日历', callback_data: 'gc:refresh' },
    ]);
    return { inline_keyboard: rows };
  }

  function formatCompactSnapshot(nowMs = Date.now()) {
    const st = getDailyStatus(nowMs);
    const pass = getPassSummary(nowMs);
    const parts = [`今日日课(${st.dayKey}) ${st.doneCount}/${st.totalCount}`];
    if (st.pendingCount) parts.push(`未清：${st.pending.map((g) => g.name).join('、')}`);
    if (pass.alerts.length) parts.push(`临期：${pass.alerts.map((a) => a.text).join('；')}`);
    return parts.join(' | ');
  }

  async function handleTelegramCommand({ chatId, text, notifier }) {
    const t = String(text || '').trim();
    if (!t || !notifier) return false;

    // 1. /daily (show checklist)
    if (/^\/daily(@\w+)?$/i.test(t) || /^(?:看看|查一下|查看)?(?:今天|今日)?(?:二游)?(?:每日)?日课(?:清单|进度|清了吗|还有哪些)?[吗呢呀？?]*$/i.test(t)) {
      await notifier.sendTelegramMessage(formatDailyCardText(), {
        chatId,
        replyMarkup: buildDailyInlineKeyboard(),
      });
      return true;
    }

    // 2. /daily_pass (show monthly + battle pass summary)
    if (/^\/daily_pass(@\w+)?$/i.test(t) || /^(?:查一下|看看|查看)?(?:二游)?(?:小?月卡|大月卡|战令)(?:状态|到期|提醒|清单)?[吗呢呀？?]*$/i.test(t)) {
      await notifier.sendTelegramMessage(formatPassCardText(), {
        chatId,
        replyMarkup: buildPassInlineKeyboard(),
      });
      return true;
    }

    // 3. /daily_done <game|all>
    const doneCmd = t.match(/^\/daily_done(?:@\w+)?(?:\s+([\s\S]+))?$/i);
    if (doneCmd) {
      const arg = String(doneCmd[1] || '').trim();
      if (!arg) {
        const st = getDailyStatus();
        const sample = (st.pending[0] && st.pending[0].name) || '原神';
        await notifier.sendTelegramMessage(
          `🎮 标记今日日课完成用法：\n• \`/daily_done ${sample}\`（支持空格分隔多个游戏）\n• \`/daily_done all\`（今日全部清完）`,
          { chatId, replyMarkup: buildDailyInlineKeyboard() }
        );
        return true;
      }
      if (/^(?:all|全部|全清|都清了|清完了)$/i.test(arg)) {
        markDone('all', { done: true, by: 'manual' });
        await notifier.sendTelegramMessage('✅ 今日卡片全部二游日课已标记清完！\n\n' + formatDailyCardText(), {
          chatId,
          replyMarkup: buildDailyInlineKeyboard(),
        });
        return true;
      }
      const tokens = arg.split(/[\s,，、+]+/).filter(Boolean);
      const okNames = [];
      const badNames = [];
      for (const tok of tokens) {
        const r = markDone(tok, { done: true, by: 'manual' });
        if (r.ok) okNames.push(r.gameName);
        else badNames.push(tok);
      }
      const head = okNames.length ? `✅ 已打卡：${okNames.join('、')}` : '⚠️ 未识别对应游戏';
      const tail = badNames.length ? `\n（未识别：${badNames.join('、')}）` : '';
      await notifier.sendTelegramMessage(`${head}${tail}\n\n${formatDailyCardText()}`, {
        chatId,
        replyMarkup: buildDailyInlineKeyboard(),
      });
      return true;
    }

    // 4. /daily_mp <game> [days=30] [cny|jpy|usd|global]
    const mpCmd = t.match(/^\/daily_mp(?:@\w+)?(?:\s+([\s\S]+))?$/i);
    if (mpCmd) {
      const arg = String(mpCmd[1] || '').trim();
      if (!arg) {
        await notifier.sendTelegramMessage(
          '💳 登记/续费小月卡用法（30天滚动倒计时，剩 ≤3 天自动预警）：\n'
          + '• `/daily_mp 原神 30`（默认按卡片区服结算币种）\n'
          + '• `/daily_mp 白银之城 30`（自动按国际服 JPY/USD 结算）\n'
          + '• `/daily_mp 星铁 +30`（在现有剩余天数上叠加 30 天）',
          { chatId, replyMarkup: buildPassInlineKeyboard() }
        );
        return true;
      }
      const parts = arg.split(/\s+/);
      const gameQ = parts[0];
      const rawDays = parts[1] || '30';
      const extend = rawDays.startsWith('+');
      const days = Number(rawDays.replace(/^\+/, '')) || 30;
      const curTok = parts.slice(2).join(' ');
      let billingCurrency = '';
      if (/jpy|日元|日服/i.test(curTok)) billingCurrency = 'JPY';
      else if (/usd|美元|国际|global/i.test(curTok)) billingCurrency = 'JPY/USD';
      else if (/cny|rmb|国服|人民币/i.test(curTok)) billingCurrency = 'CNY';
      const r = setMonthlyPass(gameQ, days, { extend, billingCurrency });
      if (!r.ok) {
        await notifier.sendTelegramMessage(`⚠️ ${r.error}`, { chatId });
        return true;
      }
      await notifier.sendTelegramMessage(
        `✅ 已登记 **${r.record.gameName}「${r.record.mpName}」**：剩 **${r.remainingDays} 天**（到期 ${r.record.expiresOn} · ${r.record.billingCurrency}），到期前 3 天会自动提醒你续费！\n\n`
        + formatPassCardText(),
        { chatId, replyMarkup: buildPassInlineKeyboard() }
      );
      return true;
    }

    // 5. /daily_bp <game> [YYYY-MM-DD|days]
    const bpCmd = t.match(/^\/daily_bp(?:@\w+)?(?:\s+([\s\S]+))?$/i);
    if (bpCmd) {
      const arg = String(bpCmd[1] || '').trim();
      if (!arg) {
        await notifier.sendTelegramMessage(
          '🎫 登记大月卡 / 战令用法（自动关联二游日历版本结束日，剩 ≤5 天清级预警）：\n'
          + '• `/daily_bp 原神`（自动挂钩下版本更新日）\n'
          + '• `/daily_bp 白银之城 42`（自定义剩余天数，国际服外币结算）\n'
          + '• `/daily_bp 星铁 2027-02-04`（指定精确结束日）',
          { chatId, replyMarkup: buildPassInlineKeyboard() }
        );
        return true;
      }
      const parts = arg.split(/\s+/);
      const gameQ = parts[0];
      const p2 = parts[1] || '';
      const isDate = /^\d{4}-\d{2}-\d{2}$/.test(p2);
      const r = setBattlePass(gameQ, {
        endsOn: isDate ? p2 : '',
        daysLeft: (!isDate && /^\d+$/.test(p2)) ? Number(p2) : null,
        purchased: true,
      });
      if (!r.ok) {
        await notifier.sendTelegramMessage(`⚠️ ${r.error}`, { chatId });
        return true;
      }
      await notifier.sendTelegramMessage(
        `✅ 已登记 **${r.record.gameName}「${r.record.bpName}」**：截止 **${r.record.endsOn}**（剩 ${r.remainingDays} 天 · ${r.record.billingCurrency}），结束前 5 天会自动提醒清满级！\n\n`
        + formatPassCardText(),
        { chatId, replyMarkup: buildPassInlineKeyboard() }
      );
      return true;
    }

    // 6. Natural chat shortcuts: "原神星铁日课清完了" / "续了原神小月卡30天"
    const natDone = t.match(/^(.{1,24}?)(?:的)?(?:每日)?日课(?:已经)?(?:清完了|做完了|打完了|刷完了|搞定了)[!！。.~～]*$/);
    if (natDone) {
      const target = natDone[1].replace(/^(?:今天|今日|我把|把)/, '').trim();
      if (/^(?:全部|所有|二游|全)?$/.test(target)) {
        markDone('all', { done: true, by: 'manual' });
        await notifier.sendTelegramMessage('✅ 好哒，今日全部二游日课已勾完！\n\n' + formatDailyCardText(), {
          chatId,
          replyMarkup: buildDailyInlineKeyboard(),
        });
        return true;
      }
      const gid = resolveGameId(target);
      if (gid) {
        const r = markDone(gid, { done: true, by: 'manual' });
        await notifier.sendTelegramMessage(`✅ 已把「${r.gameName}」今日日课勾掉啦！\n\n` + formatDailyCardText(), {
          chatId,
          replyMarkup: buildDailyInlineKeyboard(),
        });
        return true;
      }
    }
    const natMp = t.match(/(?:续了|买了|充了|登记)(.{1,14}?)(?:的)?(?:小?月卡|空月祝福|列车补给|绳网会员)(?:(\d{1,3})\s*天)?/);
    if (natMp) {
      const gid = resolveGameId(natMp[1].trim());
      if (gid) {
        const days = Number(natMp[2]) || 30;
        const r = setMonthlyPass(gid, days, { extend: /续/.test(t) });
        if (r.ok) {
          await notifier.sendTelegramMessage(
            `✅ 已记下 **${r.record.gameName}「${r.record.mpName}」**（剩 ${r.remainingDays} 天 · 到期 ${r.record.expiresOn} · ${r.record.billingCurrency}）～`,
            { chatId, replyMarkup: buildPassInlineKeyboard() }
          );
          return true;
        }
      }
    }

    return false;
  }

  async function handleTelegramCallback({ chatId, messageId, callbackQueryId, data, notifier }) {
    const raw = String(data || '');
    if (!raw.startsWith('gdaily:')) return false;
    const parts = raw.split(':');
    const act = parts[1] || '';
    const arg = parts[2] || '';

    if (act === 'toggle' && arg) {
      const r = toggleDone(arg);
      await notifier.answerCallbackQuery(callbackQueryId, r.ok ? `${r.done ? '✅ 已打卡' : '⬜ 已取消'} ${r.gameName}` : '操作失败');
      if (messageId && typeof notifier.editTelegramMessageText === 'function') {
        await notifier.editTelegramMessageText(chatId, messageId, formatDailyCardText(), { replyMarkup: buildDailyInlineKeyboard() }).catch(() => {});
      }
      return true;
    }
    if (act === 'all_done') {
      markDone('all', { done: true, by: 'manual' });
      await notifier.answerCallbackQuery(callbackQueryId, '🎉 今日二游日课全部清完！');
      if (messageId && typeof notifier.editTelegramMessageText === 'function') {
        await notifier.editTelegramMessageText(chatId, messageId, formatDailyCardText(), { replyMarkup: buildDailyInlineKeyboard() }).catch(() => {});
      }
      return true;
    }
    if (act === 'show') {
      await notifier.answerCallbackQuery(callbackQueryId, '🎮 切换至今日日课看板');
      if (messageId && typeof notifier.editTelegramMessageText === 'function') {
        await notifier.editTelegramMessageText(chatId, messageId, formatDailyCardText(), { replyMarkup: buildDailyInlineKeyboard() }).catch(() => {});
      } else {
        await notifier.sendTelegramMessage(formatDailyCardText(), { chatId, replyMarkup: buildDailyInlineKeyboard() });
      }
      return true;
    }
    if (act === 'pass') {
      await notifier.answerCallbackQuery(callbackQueryId, '💳 查看月卡与战令状态');
      if (messageId && typeof notifier.editTelegramMessageText === 'function') {
        await notifier.editTelegramMessageText(chatId, messageId, formatPassCardText(), { replyMarkup: buildPassInlineKeyboard() }).catch(() => {});
      } else {
        await notifier.sendTelegramMessage(formatPassCardText(), { chatId, replyMarkup: buildPassInlineKeyboard() });
      }
      return true;
    }
    if (act === 'mp_ext' && arg) {
      const r = setMonthlyPass(arg, 30, { extend: true });
      await notifier.answerCallbackQuery(callbackQueryId, r.ok ? `🔄 ${r.record.gameName} 月卡 +30 天（剩 ${r.remainingDays} 天）` : '续费记录失败');
      if (messageId && typeof notifier.editTelegramMessageText === 'function') {
        await notifier.editTelegramMessageText(chatId, messageId, formatPassCardText(), { replyMarkup: buildPassInlineKeyboard() }).catch(() => {});
      }
      return true;
    }
    return false;
  }

  return {
    GAME_DAILY_META,
    getGameDayKey,
    resolveGameId,
    getCardGames,
    getDailyStatus,
    markDone,
    toggleDone,
    recordProcessTick,
    setMonthlyPass,
    setBattlePass,
    getPassSummary,
    evaluateTrigger,
    formatDailyCardText,
    formatPassCardText,
    buildDailyInlineKeyboard,
    buildPassInlineKeyboard,
    formatCompactSnapshot,
    handleTelegramCommand,
    handleTelegramCallback,
  };
}

module.exports = {
  GAME_DAILY_META,
  getGameDayKey,
  resolveGameId,
  createGameDailyTracker,
};
