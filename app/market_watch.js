/* ===========================================================================
 * 大肥鱼桌宠（DSH 自用版专属）—— 全球指数/股票行情监控与异动推送引擎
 * ---------------------------------------------------------------------------
 * 1. 数据源：Yahoo Finance v8 Chart JSON (2m 分时，免费免 Key，全球指数/日股/美股/外汇通用)
 *    + 东方财富国内直连兜底 + Stooq 轻量 CSV 兜底；
 * 2. 休开市时钟引擎（Intl.DateTimeFormat 自动适配夏/冬令时）：
 *    - 精准识别 日股(TSE 09:00-11:30 / 12:30-15:30 JST)、美股(NYSE/NASDAQ 09:30-16:00 ET)、
 *      外汇(24/5 美东周日17:00-周五17:00)、A股、港股、英股、欧股、加密(24/7)；
 *    - 休市/午休/周末/节假日严格静音，绝不推送价格变化情况；
 *    - 开市与休市时间点按市场汇总推送一次提醒（含各标的开/收盘价，并自动切快/慢轮询）；
 * 3. 异动检测：日内阶梯大幅涨跌 + 短时急涨急跌 + 持续单边涨跌（外汇独立高灵敏度阈值）；
 * 4. 仅通过桌宠气泡/语音与 iOS (Bark/Telegram) 推送，不触发 Windows 系统级通知。
 * =========================================================================== */
'use strict';

const fs = require('fs');
const path = require('path');

const YAHOO_HOSTS = ['query1.finance.yahoo.com', 'query2.finance.yahoo.com'];
const FETCH_TIMEOUT_MS = 9000;

const DEFAULT_SYMBOLS = [
  { symbol: '1346.T', name: 'MX225', enabled: true },
  { symbol: '632A.T', name: 'GX225', enabled: true },
  { symbol: '1698.T', name: '上場高配当', enabled: true },
  { symbol: '^N225', name: '日经平均', enabled: true },
  { symbol: '^DJI', name: 'DJI指数', enabled: true },
  { symbol: 'JPYCNY=X', name: '日元→人民币', enabled: true },
];

const DEFAULT_CONFIG = Object.freeze({
  enabled: true,
  sessionAlerts: true,
  colorScheme: 'cn-jp', // 'cn-jp' 红涨绿跌 | 'intl' 绿涨红跌
  pollMinutes: 2,
  dailyPct: 1.5,
  flashPct: 0.8,
  flashMinutes: 10,
  trendMinutes: 12,
  trendPct: 0.30,
  slowTrendMinutes: 36,
  slowTrendPct: 0.45,
  fxDailyPct: 0.45,
  fxFlashPct: 0.22,
  fxTrendPct: 0.15,
  fxSlowTrendPct: 0.20,
  cooldownMinutes: 25,
  symbols: DEFAULT_SYMBOLS,
});

// ---------------------------------------------------------------------------
// Global Market Trading Hours Engine (DST-aware via Intl.DateTimeFormat)
// ---------------------------------------------------------------------------
const MARKET_PROFILES = Object.freeze({
  JP: {
    id: 'JP',
    name: '日本股市',
    shortName: '日股',
    timeZone: 'Asia/Tokyo',
    mode: 'sessions',
    // TSE extended closing time from 15:00 to 15:30 JST since Nov 5, 2024
    sessions: [
      [9 * 60, 11 * 60 + 30],      // 09:00 - 11:30 JST
      [12 * 60 + 30, 15 * 60 + 30], // 12:30 - 15:30 JST
    ],
  },
  US: {
    id: 'US',
    name: '美国股市',
    shortName: '美股',
    timeZone: 'America/New_York',
    mode: 'sessions',
    sessions: [
      [9 * 60 + 30, 16 * 60], // 09:30 - 16:00 ET (auto EST/EDT)
    ],
  },
  FX: {
    id: 'FX',
    name: '外汇市场',
    shortName: '外汇',
    timeZone: 'America/New_York',
    mode: 'fx24x5',
    // Standard global FX: Sunday 17:00 ET -> Friday 17:00 ET (auto DST)
    openDow: 0,
    openMin: 17 * 60,
    closeDow: 5,
    closeMin: 17 * 60,
  },
  CN: {
    id: 'CN',
    name: '中国A股',
    shortName: 'A股',
    timeZone: 'Asia/Shanghai',
    mode: 'sessions',
    sessions: [
      [9 * 60 + 30, 11 * 60 + 30],
      [13 * 60, 15 * 60],
    ],
  },
  HK: {
    id: 'HK',
    name: '香港股市',
    shortName: '港股',
    timeZone: 'Asia/Hong_Kong',
    mode: 'sessions',
    sessions: [
      [9 * 60 + 30, 12 * 60],
      [13 * 60, 16 * 60],
    ],
  },
  UK: {
    id: 'UK',
    name: '伦敦股市',
    shortName: '英股',
    timeZone: 'Europe/London',
    mode: 'sessions',
    sessions: [
      [8 * 60, 16 * 60 + 30],
    ],
  },
  EU: {
    id: 'EU',
    name: '欧洲股市',
    shortName: '欧股',
    timeZone: 'Europe/Berlin',
    mode: 'sessions',
    sessions: [
      [9 * 60, 17 * 60 + 30],
    ],
  },
  CRYPTO: {
    id: 'CRYPTO',
    name: '加密货币',
    shortName: '加密',
    timeZone: 'UTC',
    mode: '24x7',
  },
});

const WEEKDAY_MAP = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
const dtfCache = new Map();

function getZonedParts(nowMs, timeZone) {
  let dtf = dtfCache.get(timeZone);
  if (!dtf) {
    dtf = new Intl.DateTimeFormat('en-US', {
      timeZone,
      weekday: 'short',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
    dtfCache.set(timeZone, dtf);
  }
  const parts = dtf.formatToParts(new Date(nowMs));
  const map = {};
  for (const p of parts) map[p.type] = p.value;
  const year = Number(map.year);
  const month = Number(map.month);
  const day = Number(map.day);
  const hour = Number(map.hour) % 24;
  const minute = Number(map.minute);
  const second = Number(map.second);
  const dow = WEEKDAY_MAP[map.weekday] ?? 0;
  return {
    year,
    month,
    day,
    hour,
    minute,
    second,
    dow,
    mins: hour * 60 + minute,
    dateKey: `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
  };
}

function getTimeZoneOffsetMs(nowMs, timeZone) {
  const p = getZonedParts(nowMs, timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  const roundedNow = Math.floor(nowMs / 1000) * 1000;
  return asUtc - roundedNow;
}

/**
 * Convert a wall-clock (year, month, day, hour, minute) in `timeZone` to UTC epoch ms.
 * Handles DST boundaries accurately via two-pass offset convergence.
 */
function zonedWallClockToMs(year, month, day, hour, minute, timeZone) {
  const targetUtcGuess = Date.UTC(year, month - 1, day, hour, minute, 0);
  const off1 = getTimeZoneOffsetMs(targetUtcGuess, timeZone);
  const guess1 = targetUtcGuess - off1;
  const off2 = getTimeZoneOffsetMs(guess1, timeZone);
  return targetUtcGuess - off2;
}

function addCalendarDays(year, month, day, deltaDays) {
  const d = new Date(Date.UTC(year, month - 1, day + deltaDays, 12, 0, 0));
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
}

function formatLocalHm(ms) {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function formatLocalDateTimeShort(ms) {
  const d = new Date(ms);
  if (!Number.isFinite(d.getTime())) return '';
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${mm}-${dd} ${formatLocalHm(ms)}`;
}

function formatLocalShortEvent(ms, nowMs = Date.now()) {
  const d = new Date(ms);
  const n = new Date(nowMs);
  const hm = formatLocalHm(ms);
  const dayStart = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diffDays = Math.round((dayStart(d) - dayStart(n)) / 86400000);
  if (diffDays === 0) return hm;
  if (diffDays === 1) return `明天 ${hm}`;
  const wk = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][d.getDay()];
  return `${wk} ${hm}`;
}

function isFxSymbol(symbol) {
  return /=X$/i.test(String(symbol || '').trim());
}

function classifyMarket(symbol) {
  const s = String(symbol || '').trim().toUpperCase();
  if (!s) return MARKET_PROFILES.US;
  if (isFxSymbol(s)) return MARKET_PROFILES.FX;
  if (/-(USD|USDT|BTC|ETH)$/i.test(s)) return MARKET_PROFILES.CRYPTO;
  if (s.endsWith('.T') || s === '^N225' || s === '^TOPX' || s === '^JPXNK400') return MARKET_PROFILES.JP;
  if (s.endsWith('.SS') || s.endsWith('.SZ') || s.endsWith('.BJ') || s === '^SSEC') return MARKET_PROFILES.CN;
  if (s.endsWith('.HK') || s === '^HSI' || s === '^HSCE' || s === '^HSTECH') return MARKET_PROFILES.HK;
  if (s.endsWith('.L') || s === '^FTSE') return MARKET_PROFILES.UK;
  if (/\.(DE|PA|AS|MI|MC|SW|F)$/i.test(s) || s === '^GDAXI' || s === '^FCHI' || s === '^STOXX50E') return MARKET_PROFILES.EU;
  return MARKET_PROFILES.US;
}

function getMarketSessionInfo(symbolOrProfile, nowMs = Date.now()) {
  const profile = (typeof symbolOrProfile === 'string')
    ? classifyMarket(symbolOrProfile)
    : (symbolOrProfile && MARKET_PROFILES[symbolOrProfile.id] ? symbolOrProfile : MARKET_PROFILES.US);

  if (profile.mode === '24x7') {
    return {
      marketId: profile.id,
      marketName: profile.name,
      shortName: profile.shortName,
      timeZone: profile.timeZone,
      phase: 'open',
      isOpen: true,
      label: '24h 交易中',
      tradingDay: todayKey(nowMs),
      localHoursText: '24小时全天交易',
      nextEvent: null,
    };
  }

  const z = getZonedParts(nowMs, profile.timeZone);

  if (profile.mode === 'fx24x5') {
    const openMins = profile.openMin; // Sun 17:00 ET
    const closeMins = profile.closeMin; // Fri 17:00 ET
    let isOpen = false;
    if (z.dow >= 1 && z.dow <= 4) {
      isOpen = true;
    } else if (z.dow === 0) {
      isOpen = z.mins >= openMins;
    } else if (z.dow === 5) {
      isOpen = z.mins < closeMins;
    } else {
      isOpen = false; // Saturday
    }

    // Compute exact upcoming open/close instant
    let nextEvent = null;
    if (isOpen) {
      const daysUntilFri = (5 - z.dow + 7) % 7;
      const fri = addCalendarDays(z.year, z.month, z.day, daysUntilFri);
      const closeMs = zonedWallClockToMs(fri.year, fri.month, fri.day, Math.floor(closeMins / 60), closeMins % 60, profile.timeZone);
      nextEvent = { type: 'close', atMs: closeMs, localText: `${formatLocalShortEvent(closeMs, nowMs)}休市` };
    } else {
      const daysUntilSun = z.dow === 0 ? 0 : (7 - z.dow);
      const sun = addCalendarDays(z.year, z.month, z.day, daysUntilSun);
      const openMs = zonedWallClockToMs(sun.year, sun.month, sun.day, Math.floor(openMins / 60), openMins % 60, profile.timeZone);
      nextEvent = { type: 'open', atMs: openMs, localText: `${formatLocalShortEvent(openMs, nowMs)}开市` };
    }

    // Compute local display string for FX weekly open/close using current week's DST
    const daysToSun = -z.dow;
    const refSun = addCalendarDays(z.year, z.month, z.day, daysToSun);
    const refFri = addCalendarDays(refSun.year, refSun.month, refSun.day, 5);
    const refOpenMs = zonedWallClockToMs(refSun.year, refSun.month, refSun.day, Math.floor(openMins / 60), openMins % 60, profile.timeZone);
    const refCloseMs = zonedWallClockToMs(refFri.year, refFri.month, refFri.day, Math.floor(closeMins / 60), closeMins % 60, profile.timeZone);
    const wkNames = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
    const openD = new Date(refOpenMs);
    const closeD = new Date(refCloseMs);
    const localHoursText = `${wkNames[openD.getDay()]} ${formatLocalHm(refOpenMs)} - ${wkNames[closeD.getDay()]} ${formatLocalHm(refCloseMs)}`;

    // Stable weekly cycle key (Sunday date in NY) so Sun open & Fri close dedup cleanly
    const cycleSun = addCalendarDays(z.year, z.month, z.day, -z.dow);
    const cycleKey = `${cycleSun.year}-${String(cycleSun.month).padStart(2, '0')}-${String(cycleSun.day).padStart(2, '0')}`;

    return {
      marketId: profile.id,
      marketName: profile.name,
      shortName: profile.shortName,
      timeZone: profile.timeZone,
      phase: isOpen ? 'open' : 'weekend',
      isOpen,
      label: isOpen ? '盘中' : '周末休市',
      tradingDay: cycleKey,
      localHoursText,
      nextEvent,
    };
  }

  // Standard equity exchange sessions (Mon-Fri)
  const sessions = profile.sessions;
  const firstOpen = sessions[0][0];
  const lastClose = sessions[sessions.length - 1][1];
  const isWeekday = z.dow >= 1 && z.dow <= 5;

  let phase = 'closed';
  if (!isWeekday) {
    phase = 'weekend';
  } else {
    let inAny = false;
    for (const [s, e] of sessions) {
      if (z.mins >= s && z.mins < e) {
        inAny = true;
        break;
      }
    }
    if (inAny) {
      phase = 'open';
    } else if (sessions.length > 1 && z.mins >= sessions[0][1] && z.mins < sessions[sessions.length - 1][0]) {
      phase = 'lunch';
    } else {
      phase = 'closed';
    }
  }

  // Compute local schedule text for today (auto-converted to user's machine timezone)
  const refDate = isWeekday
    ? { year: z.year, month: z.month, day: z.day }
    : addCalendarDays(z.year, z.month, z.day, z.dow === 6 ? 2 : 1);
  const segTexts = sessions.map(([s, e]) => {
    const sm = zonedWallClockToMs(refDate.year, refDate.month, refDate.day, Math.floor(s / 60), s % 60, profile.timeZone);
    const em = zonedWallClockToMs(refDate.year, refDate.month, refDate.day, Math.floor(e / 60), e % 60, profile.timeZone);
    return `${formatLocalHm(sm)}-${formatLocalHm(em)}`;
  });
  const localHoursText = segTexts.join(' / ');

  // Compute next open or close event
  let nextEvent = null;
  if (phase === 'open') {
    const closeMs = zonedWallClockToMs(z.year, z.month, z.day, Math.floor(lastClose / 60), lastClose % 60, profile.timeZone);
    nextEvent = { type: 'close', atMs: closeMs, localText: `${formatLocalShortEvent(closeMs, nowMs)}休市` };
  } else if (phase === 'lunch') {
    const pmStart = sessions[sessions.length - 1][0];
    const pmMs = zonedWallClockToMs(z.year, z.month, z.day, Math.floor(pmStart / 60), pmStart % 60, profile.timeZone);
    nextEvent = { type: 'reopen', atMs: pmMs, localText: `${formatLocalHm(pmMs)}午盘` };
  } else {
    // Find next trading day's morning open
    let deltaDays = 0;
    if (isWeekday && z.mins < firstOpen) {
      deltaDays = 0;
    } else if (z.dow === 5) {
      deltaDays = 3; // Fri after close -> Mon
    } else if (z.dow === 6) {
      deltaDays = 2; // Sat -> Mon
    } else {
      deltaDays = 1; // Mon-Thu after close or Sun -> next day
    }
    const nextDay = addCalendarDays(z.year, z.month, z.day, deltaDays);
    const openMs = zonedWallClockToMs(nextDay.year, nextDay.month, nextDay.day, Math.floor(firstOpen / 60), firstOpen % 60, profile.timeZone);
    nextEvent = { type: 'open', atMs: openMs, localText: `${formatLocalShortEvent(openMs, nowMs)}开市` };
  }

  const labelMap = {
    open: '盘中',
    lunch: '午休',
    closed: '已休市',
    weekend: '周末休市',
  };

  return {
    marketId: profile.id,
    marketName: profile.name,
    shortName: profile.shortName,
    timeZone: profile.timeZone,
    phase,
    isOpen: phase === 'open',
    label: labelMap[phase] || '已休市',
    tradingDay: z.dateKey,
    localHoursText,
    nextEvent,
  };
}

function thresholdsForSymbol(symbol, cfg) {
  if (isFxSymbol(symbol)) {
    return {
      isFx: true,
      dailyPct: clampNum(cfg.fxDailyPct, 0.05, 5, DEFAULT_CONFIG.fxDailyPct, 2),
      flashPct: clampNum(cfg.fxFlashPct, 0.03, 3, DEFAULT_CONFIG.fxFlashPct, 2),
      trendPct: clampNum(cfg.fxTrendPct, 0.03, 3, DEFAULT_CONFIG.fxTrendPct, 2),
      slowTrendPct: clampNum(cfg.fxSlowTrendPct, 0.05, 5, DEFAULT_CONFIG.fxSlowTrendPct, 2),
      hysteresis: 0.06,
    };
  }
  return {
    isFx: false,
    dailyPct: cfg.dailyPct,
    flashPct: cfg.flashPct,
    trendPct: cfg.trendPct,
    slowTrendPct: clampNum(cfg.slowTrendPct, 0.2, 10, DEFAULT_CONFIG.slowTrendPct, 2),
    hysteresis: 0.2,
  };
}

function clampNum(val, min, max, fallback, digits = 2) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  const c = Math.max(min, Math.min(max, n));
  return Number(c.toFixed(digits));
}

function normalizeSymbolItem(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const symbol = String(raw.symbol || '').trim().toUpperCase();
  if (!symbol || symbol.length > 24) return null;
  const name = String(raw.name || symbol).trim().slice(0, 24) || symbol;
  return {
    symbol,
    name,
    enabled: raw.enabled !== false,
  };
}

function normalizeConfig(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const listRaw = Array.isArray(src.symbols) ? src.symbols : DEFAULT_SYMBOLS;
  const seen = new Set();
  const symbols = [];
  for (const item of listRaw) {
    const norm = normalizeSymbolItem(item);
    if (!norm || seen.has(norm.symbol)) continue;
    seen.add(norm.symbol);
    symbols.push(norm);
    if (symbols.length >= 12) break;
  }
  return {
    enabled: src.enabled !== false,
    sessionAlerts: src.sessionAlerts !== false,
    colorScheme: src.colorScheme === 'intl' ? 'intl' : 'cn-jp',
    pollMinutes: Math.round(clampNum(src.pollMinutes, 1, 30, DEFAULT_CONFIG.pollMinutes, 0)),
    dailyPct: clampNum(src.dailyPct, 0.3, 15, DEFAULT_CONFIG.dailyPct, 2),
    flashPct: clampNum(src.flashPct, 0.2, 10, DEFAULT_CONFIG.flashPct, 2),
    flashMinutes: Math.round(clampNum(src.flashMinutes, 4, 30, DEFAULT_CONFIG.flashMinutes, 0)),
    trendMinutes: Math.round(clampNum(src.trendMinutes, 6, 30, DEFAULT_CONFIG.trendMinutes, 0)),
    trendPct: clampNum(src.trendPct, 0.15, 10, DEFAULT_CONFIG.trendPct, 2),
    slowTrendMinutes: Math.round(clampNum(src.slowTrendMinutes, 20, 90, DEFAULT_CONFIG.slowTrendMinutes, 0)),
    slowTrendPct: clampNum(src.slowTrendPct, 0.2, 10, DEFAULT_CONFIG.slowTrendPct, 2),
    fxDailyPct: clampNum(src.fxDailyPct, 0.05, 5, DEFAULT_CONFIG.fxDailyPct, 2),
    fxFlashPct: clampNum(src.fxFlashPct, 0.03, 3, DEFAULT_CONFIG.fxFlashPct, 2),
    fxTrendPct: clampNum(src.fxTrendPct, 0.03, 3, DEFAULT_CONFIG.fxTrendPct, 2),
    fxSlowTrendPct: clampNum(src.fxSlowTrendPct, 0.05, 5, DEFAULT_CONFIG.fxSlowTrendPct, 2),
    cooldownMinutes: Math.round(clampNum(src.cooldownMinutes, 5, 180, DEFAULT_CONFIG.cooldownMinutes, 0)),
    symbols,
  };
}

function todayKey(nowMs = Date.now()) {
  const d = new Date(nowMs);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function getVisiblePriceDecimals(val) {
  const n = Math.abs(Number(val));
  if (!Number.isFinite(n)) return 2;
  if (n >= 10) return 2;
  if (n >= 1) return 3;
  if (n >= 0.1) return 4;
  return 5;
}

function getPriceSensitivityEpsilon(val) {
  // Permanent precision gate: only report when price moves at or before (visibleDecimals + 2)
  // e.g. JPY/CNY shows 5 decimals (0.04114) -> sensitive to 7th decimal (1e-7) and above
  return Math.pow(10, -(getVisiblePriceDecimals(val) + 2));
}

function hasReportablePriceChange(currPrice, lastPrice) {
  const c = Number(currPrice);
  const p = Number(lastPrice);
  if (!Number.isFinite(c) || c <= 0) return false;
  if (!Number.isFinite(p) || p <= 0) return true;
  const eps = getPriceSensitivityEpsilon(c);
  return Math.abs(c - p) >= eps * (1 - 1e-9);
}

function formatPrice(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return '—';
  if (Math.abs(n) >= 1000) return n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (Math.abs(n) >= 10) return n.toFixed(2);
  if (Math.abs(n) >= 1) return n.toFixed(3);
  if (Math.abs(n) >= 0.1) return n.toFixed(4);
  return n.toFixed(5);
}

function formatSignedPct(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return '—';
  return (n >= 0 ? '+' : '') + n.toFixed(2) + '%';
}

function mapSymbolToStooq(symbol) {
  const s = String(symbol || '').trim().toUpperCase();
  if (s === '^N225') return '^nkx';
  if (s === '^GSPC') return '^spx';
  if (s === '^IXIC') return '^ndq';
  if (s === '^DJI') return '^dji';
  if (s === '^HSI') return '^hsi';
  if (s === 'USDJPY=X') return 'usdjpy';
  if (s.endsWith('.T')) return s.slice(0, -2).toLowerCase() + '.jp';
  return s.toLowerCase();
}

// Low-unit FX pairs like JPYCNY=X (~0.0414) suffer 4-decimal rounding (0.24%/tick) and bid/ask sawtooth on Yahoo;
// fetching the inverse pair (CNYJPY=X ~24.12) and inverting 1/x yields ~60x higher precision and smooth mid-market bars.
const INVERSE_FX_YAHOO_MAP = Object.freeze({
  'JPYCNY=X': 'CNYJPY=X',
  'JPYUSD=X': 'USDJPY=X',
  'JPYEUR=X': 'EURJPY=X',
  'JPYGBP=X': 'GBPJPY=X',
  'JPYHKD=X': 'HKDJPY=X',
  'KRWCNY=X': 'CNYKRW=X',
  'KRWUSD=X': 'USDKRW=X',
});

async function fetchYahooChart(symbol) {
  const symUpper = String(symbol || '').trim().toUpperCase();
  const invPair = INVERSE_FX_YAHOO_MAP[symUpper] || '';
  const querySym = invPair || symUpper;
  const invert = Boolean(invPair);
  let lastErr = null;
  for (const host of YAHOO_HOSTS) {
    const url = `https://${host}/v8/finance/chart/${encodeURIComponent(querySym)}?interval=2m&range=1d&includePrePost=true`;
    try {
      const res = await fetch(url, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(YAHOO_GFW_TIMEOUT_MS),
      });
      if (!res.ok) {
        const err = new Error('HTTP ' + res.status);
        err.status = res.status;
        throw err;
      }
      const data = await res.json();
      const result = data && data.chart && Array.isArray(data.chart.result) && data.chart.result[0];
      if (!result || !result.meta) {
        const yErr = data && data.chart && data.chart.error && data.chart.error.description;
        const err = new Error(yErr || 'symbol-not-found');
        err.notFound = true;
        throw err;
      }
      const meta = result.meta;
      const timestamps = Array.isArray(result.timestamp) ? result.timestamp : [];
      const quote0 = result.indicators && Array.isArray(result.indicators.quote) && result.indicators.quote[0];
      const closes = quote0 && Array.isArray(quote0.close) ? quote0.close : [];
      const bars = [];
      for (let i = 0; i < timestamps.length; i++) {
        const rawC = closes[i];
        if (typeof rawC === 'number' && Number.isFinite(rawC) && rawC > 0) {
          bars.push({ t: Number(timestamps[i]) * 1000, c: invert ? (1 / rawC) : rawC });
        }
      }
      const rawPrice = Number.isFinite(Number(meta.regularMarketPrice))
        ? Number(meta.regularMarketPrice)
        : (bars.length ? (invert ? 1 / bars[bars.length - 1].c : bars[bars.length - 1].c) : NaN);
      const rawPrevClose = Number.isFinite(Number(meta.chartPreviousClose))
        ? Number(meta.chartPreviousClose)
        : (Number.isFinite(Number(meta.previousClose)) ? Number(meta.previousClose) : NaN);
      const price = (Number.isFinite(rawPrice) && rawPrice > 0)
        ? (invert ? (1 / rawPrice) : rawPrice)
        : (bars.length ? bars[bars.length - 1].c : NaN);
      const prevClose = (Number.isFinite(rawPrevClose) && rawPrevClose > 0)
        ? (invert ? (1 / rawPrevClose) : rawPrevClose)
        : (bars.length ? bars[0].c : NaN);
      if (!Number.isFinite(price)) {
        throw new Error('empty-price');
      }
      const change = Number.isFinite(prevClose) ? (price - prevClose) : 0;
      const changePct = (Number.isFinite(prevClose) && prevClose > 0) ? (change / prevClose) * 100 : 0;
      const nowMs = Date.now();
      const nowSec = Math.floor(nowMs / 1000);
      const session = getMarketSessionInfo(symUpper, nowMs);
      const reg = meta.currentTradingPeriod && meta.currentTradingPeriod.regular;
      const hasReg = Boolean(reg && Number.isFinite(Number(reg.start)) && Number.isFinite(Number(reg.end)));
      const inYahooReg = hasReg && nowSec >= Number(reg.start) - 120 && nowSec <= Number(reg.end) + 120;
      // Holiday / early-close guard for stock exchanges: if schedule says open, but Yahoo regular period is strictly elsewhere
      const holidayClosed = Boolean(session.isOpen && session.marketId !== 'FX' && session.marketId !== 'CRYPTO' && hasReg && !inYahooReg);
      // Strict trading state: NEVER stays true after scheduled close/lunch/weekend or exchange holiday
      const isTrading = session.isOpen && !holidayClosed;
      // Extended hours (pre/post market): Yahoo v8 chart includes extended bars when includePrePost=true
      let extSession = '';
      let extPrice = null;
      let extChangePct = null;
      const lastBar = bars.length ? bars[bars.length - 1] : null;
      const prePeriod = meta.currentTradingPeriod && meta.currentTradingPeriod.pre;
      const postPeriod = meta.currentTradingPeriod && meta.currentTradingPeriod.post;
      if (!invert && !isTrading) {
        if (lastBar && Number.isFinite(lastBar.t) && Number.isFinite(lastBar.c) && lastBar.c > 0) {
          const lbSec = Math.floor(lastBar.t / 1000);
          if (postPeriod && lbSec >= Number(postPeriod.start) && lbSec <= Number(postPeriod.end) + 300) {
            extSession = 'post';
            extPrice = lastBar.c;
            extChangePct = price > 0 ? ((extPrice - price) / price) * 100 : null;
          } else if (prePeriod && lbSec >= Number(prePeriod.start) && lbSec <= Number(prePeriod.end) + 300) {
            extSession = 'pre';
            extPrice = lastBar.c;
            extChangePct = price > 0 ? ((extPrice - price) / price) * 100 : null;
          }
        }
        if (!extSession) {
          const postP = Number(meta.postMarketPrice);
          const preP = Number(meta.preMarketPrice);
          const postT = Number(meta.postMarketTime) || 0;
          const preT = Number(meta.preMarketTime) || 0;
          if (Number.isFinite(postP) && postP > 0 && postT >= preT) {
            extSession = 'post';
            extPrice = postP;
            const postPct = Number(meta.postMarketChangePercent);
            extChangePct = Number.isFinite(postPct) ? postPct : (price > 0 ? ((postP - price) / price) * 100 : null);
          } else if (Number.isFinite(preP) && preP > 0) {
            extSession = 'pre';
            extPrice = preP;
            const prePct = Number(meta.preMarketChangePercent);
            extChangePct = Number.isFinite(prePct) ? prePct : (price > 0 ? ((preP - price) / price) * 100 : null);
          }
        }
      }
      // Keep only regular-session bars for intraday flash/trend alerts so thin pre/post bars don't distort regular analysis
      const regularBars = (hasReg && bars.length)
        ? bars.filter((b) => b.t >= (Number(reg.start) - 60) * 1000 && b.t <= (Number(reg.end) + 60) * 1000)
        : bars;
      const effectiveBars = regularBars.length ? regularBars : bars;
      const regTimeSec = Number(meta.regularMarketTime);
      const quoteTimeMs = (extSession && lastBar)
        ? lastBar.t
        : ((Number.isFinite(regTimeSec) && regTimeSec > 0)
          ? regTimeSec * 1000
          : (effectiveBars.length ? effectiveBars[effectiveBars.length - 1].t : nowMs));
      return {
        ok: true,
        source: invert ? 'yahoo-inv' : 'yahoo',
        symbol: symUpper,
        nameFromMeta: String(meta.shortName || meta.longName || '').trim(),
        price,
        prevClose: Number.isFinite(prevClose) ? prevClose : price,
        change,
        changePct,
        extSession,
        extPrice,
        extChangePct,
        currency: invert ? symUpper.slice(3, 6) : String(meta.currency || ''),
        exchange: String(meta.exchangeName || ''),
        isTrading,
        holidayClosed,
        marketId: session.marketId,
        marketPhase: holidayClosed ? 'holiday' : session.phase,
        updatedAt: nowMs,
        quoteTimeMs,
        lastBarAt: effectiveBars.length ? effectiveBars[effectiveBars.length - 1].t : nowMs,
        bars: effectiveBars.slice(-120),
      };
    } catch (err) {
      lastErr = err;
      if (err && err.notFound) break;
    }
  }
  throw lastErr || new Error('yahoo-fetch-failed');
}

// ── GFW 友好国内直连兜底引擎：Yahoo（带熔断） → 腾讯财经 → 新浪财经 → 东方财富 → ER-API ──
const YAHOO_GFW_TIMEOUT_MS = 5500;
const YAHOO_GFW_COOLDOWN_MS = 10 * 60 * 1000;
let yahooBlockedUntil = 0;

function mapSymbolToTencent(symbol) {
  const s = String(symbol || '').trim().toUpperCase();
  const idxMap = {
    '^DJI': 'us.DJI',
    '^GSPC': 'us.INX',
    '^IXIC': 'us.IXIC',
    '^HSI': 'hkHSI',
    '000001.SS': 'sh000001',
    '399001.SZ': 'sz399001',
    '399006.SZ': 'sz399006',
  };
  if (idxMap[s]) return { code: idxMap[s], market: idxMap[s].slice(0, 2) };
  if (/^\d{6}\.SS$/.test(s)) return { code: 'sh' + s.slice(0, 6), market: 'sh' };
  if (/^\d{6}\.SZ$/.test(s)) return { code: 'sz' + s.slice(0, 6), market: 'sz' };
  if (/^\d{1,5}\.HK$/.test(s)) {
    const num = s.slice(0, -3).padStart(5, '0');
    return { code: 'hk' + num, market: 'hk' };
  }
  if (/^[A-Z]{1,5}(?:-[A-Z])?$/.test(s)) {
    return { code: 'us' + s.replace('-', '.'), market: 'us' };
  }
  return null;
}

async function fetchTencentFallback(symbol) {
  const mapped = mapSymbolToTencent(symbol);
  if (!mapped) throw new Error('tencent-unmapped');
  const url = 'https://qt.gtimg.cn/q=' + encodeURIComponent(mapped.code);
  const res = await fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0' },
    signal: AbortSignal.timeout(6000),
  });
  if (!res.ok) throw new Error('tencent HTTP ' + res.status);
  const text = await res.text();
  const m = text.match(/="([^"]*)"/);
  if (!m || !m[1]) throw new Error('tencent-empty');
  const cols = m[1].split('~');
  const price = Number(cols[3]);
  const prevClose = Number(cols[4]);
  if (!Number.isFinite(price) || price <= 0) throw new Error('tencent-no-price');
  const base = (Number.isFinite(prevClose) && prevClose > 0) ? prevClose : price;
  const change = price - base;
  const changePct = base > 0 ? (change / base) * 100 : 0;
  const nowMs = Date.now();
  const session = getMarketSessionInfo(symbol, nowMs);
  return {
    ok: true,
    source: 'tencent',
    symbol: String(symbol || '').trim().toUpperCase(),
    price,
    prevClose: base,
    change,
    changePct,
    currency: mapped.market === 'us' ? 'USD' : mapped.market === 'hk' ? 'HKD' : 'CNY',
    exchange: 'tencent',
    isTrading: session.isOpen,
    holidayClosed: false,
    marketId: session.marketId,
    marketPhase: session.phase,
    updatedAt: nowMs,
    lastBarAt: nowMs,
    bars: [{ t: nowMs, c: price }],
  };
}

function mapSymbolToSina(symbol) {
  const s = String(symbol || '').trim().toUpperCase();
  if (s === '^N225') return { code: 'znb_NKY', kind: 'znb' };
  if (s === '^TOPX') return { code: 'znb_TPX', kind: 'znb' };
  if (s === '^DJI') return { code: 'gb_dji', kind: 'gb' };
  if (s === '^GSPC') return { code: 'gb_inx', kind: 'gb' };
  if (s === '^IXIC') return { code: 'gb_ixic', kind: 'gb' };
  if (/^[A-Z]{6}=X$/.test(s)) return { code: 'fx_s' + s.slice(0, 6).toLowerCase(), kind: 'fx' };
  if (/^[A-Z]{1,5}$/.test(s)) return { code: 'gb_' + s.toLowerCase(), kind: 'gb' };
  return null;
}

async function fetchSinaFallback(symbol) {
  const mapped = mapSymbolToSina(symbol);
  if (!mapped) throw new Error('sina-unmapped');
  const url = 'https://hq.sinajs.cn/list=' + encodeURIComponent(mapped.code);
  const res = await fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0', Referer: 'https://finance.sina.com.cn/' },
    signal: AbortSignal.timeout(6000),
  });
  if (!res.ok) throw new Error('sina HTTP ' + res.status);
  const text = await res.text();
  const m = text.match(/="([^"]*)"/);
  if (!m || !m[1]) throw new Error('sina-empty');
  const cols = m[1].split(',');
  let price = NaN;
  let prevClose = NaN;
  if (mapped.kind === 'znb') {
    // znb_NKY: [0]name, [1]price, [2]change, [3]changePct, ..., [9]prevClose
    price = Number(cols[1]);
    const chg = Number(cols[2]);
    const p9 = Number(cols[9]);
    prevClose = (Number.isFinite(p9) && p9 > 0) ? p9 : (Number.isFinite(chg) ? price - chg : price);
  } else if (mapped.kind === 'gb') {
    // gb_nvda / gb_dji: [0]name, [1]price, [2]changePct, [3]time, [4]change, ..., [26]prevClose
    price = Number(cols[1]);
    const chg = Number(cols[4]);
    const p26 = Number(cols[26]);
    prevClose = (Number.isFinite(p26) && p26 > 0) ? p26 : (Number.isFinite(chg) ? price - chg : price);
  } else if (mapped.kind === 'fx') {
    // fx_s*: [0]time, [1]bid/price, [2]ask, [3]prevClose, ..., [8]price
    const p8 = Number(cols[8]);
    const p1 = Number(cols[1]);
    price = (Number.isFinite(p8) && p8 > 0) ? p8 : p1;
    const p3 = Number(cols[3]);
    prevClose = (Number.isFinite(p3) && p3 > 0) ? p3 : price;
  }
  if (!Number.isFinite(price) || price <= 0) throw new Error('sina-no-price');
  const base = (Number.isFinite(prevClose) && prevClose > 0) ? prevClose : price;
  const change = price - base;
  const changePct = base > 0 ? (change / base) * 100 : 0;
  const nowMs = Date.now();
  const symUpper = String(symbol || '').trim().toUpperCase();
  const session = getMarketSessionInfo(symUpper, nowMs);
  return {
    ok: true,
    source: 'sina',
    symbol: symUpper,
    price,
    prevClose: base,
    change,
    changePct,
    currency: mapped.kind === 'fx' ? symUpper.slice(3, 6) : '',
    exchange: 'sina',
    isTrading: session.isOpen,
    holidayClosed: false,
    marketId: session.marketId,
    marketPhase: session.phase,
    updatedAt: nowMs,
    lastBarAt: nowMs,
    bars: [{ t: nowMs, c: price }],
  };
}

async function fetchErApiFxFallback(symbol) {
  const s = String(symbol || '').trim().toUpperCase();
  if (!/^[A-Z]{6}=X$/.test(s)) throw new Error('erapi-not-fx');
  const baseCur = s.slice(0, 3);
  const quoteCur = s.slice(3, 6);
  const url = 'https://open.er-api.com/v6/latest/' + encodeURIComponent(baseCur);
  const res = await fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0' },
    signal: AbortSignal.timeout(6000),
  });
  if (!res.ok) throw new Error('erapi HTTP ' + res.status);
  const j = await res.json();
  const rate = j && j.rates ? Number(j.rates[quoteCur]) : NaN;
  if (!Number.isFinite(rate) || rate <= 0) throw new Error('erapi-no-rate');
  const nowMs = Date.now();
  const session = getMarketSessionInfo(s, nowMs);
  return {
    ok: true,
    source: 'er-api',
    symbol: s,
    price: rate,
    prevClose: rate,
    change: 0,
    changePct: 0,
    currency: quoteCur,
    exchange: 'er-api',
    isTrading: session.isOpen,
    holidayClosed: false,
    marketId: session.marketId,
    marketPhase: session.phase,
    updatedAt: nowMs,
    lastBarAt: nowMs,
    bars: [{ t: nowMs, c: rate }],
  };
}

function mapSymbolToEastMoney(symbol) {
  const s = String(symbol || '').trim().toUpperCase();
  const table = {
    '^N225': { secid: '100.N225', scaleDiv: 1 },
    '^DJI': { secid: '100.DJIA', scaleDiv: 1 },
    '^GSPC': { secid: '100.SPX', scaleDiv: 1 },
    '^IXIC': { secid: '100.NDX', scaleDiv: 1 },
    '^HSI': { secid: '100.HSI', scaleDiv: 1 },
    'USDJPY=X': { secid: '119.USDJPY', scaleDiv: 1 },
    'JPYCNY=X': { secid: '120.JPYCNYC', scaleDiv: 100 },
    '000001.SS': { secid: '1.000001', scaleDiv: 1 },
    '399001.SZ': { secid: '0.399001', scaleDiv: 1 },
  };
  return table[s] || null;
}

async function fetchEastMoneyFallback(symbol) {
  const mapped = mapSymbolToEastMoney(symbol);
  if (!mapped) throw new Error('eastmoney-unmapped');
  const url = `https://push2.eastmoney.com/api/qt/stock/get?secid=${encodeURIComponent(mapped.secid)}&fields=f43,f57,f58,f59,f60`;
  const res = await fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0', Referer: 'https://quote.eastmoney.com/' },
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) throw new Error('eastmoney HTTP ' + res.status);
  const j = await res.json();
  const d = j && j.data;
  if (!d || !Number.isFinite(Number(d.f43)) || Number(d.f43) <= 0) throw new Error('eastmoney-empty');
  const dec = Number.isFinite(Number(d.f59)) ? Math.max(0, Math.min(6, Number(d.f59))) : 2;
  const factor = Math.pow(10, dec) * (mapped.scaleDiv || 1);
  const price = Number(d.f43) / factor;
  const prevClose = (Number.isFinite(Number(d.f60)) && Number(d.f60) > 0) ? (Number(d.f60) / factor) : price;
  const change = price - prevClose;
  const changePct = prevClose > 0 ? (change / prevClose) * 100 : 0;

  let bars = [];
  try {
    const tUrl = `https://push2his.eastmoney.com/api/qt/stock/trends2/get?secid=${encodeURIComponent(mapped.secid)}&fields1=f1,f2,f3,f4,f5,f6,f7,f8&fields2=f51,f53&ndays=1`;
    const tr = await fetch(tUrl, { headers: { 'User-Agent': 'Mozilla/5.0', Referer: 'https://quote.eastmoney.com/' }, signal: AbortSignal.timeout(4500) });
    if (tr.ok) {
      const tj = await tr.json();
      const trends = tj && tj.data && Array.isArray(tj.data.trends) ? tj.data.trends : [];
      for (let i = 0; i < trends.length; i += 2) {
        const parts = String(trends[i]).split(',');
        const ts = Date.parse(String(parts[0] || '').replace(' ', 'T') + '+08:00');
        const c = Number(parts[1]) / (mapped.scaleDiv || 1);
        if (Number.isFinite(ts) && Number.isFinite(c) && c > 0) bars.push({ t: ts, c });
      }
    }
  } catch {}
  const nowMs = Date.now();
  if (!bars.length) bars = [{ t: nowMs, c: price }];
  const session = getMarketSessionInfo(symbol, nowMs);
  return {
    ok: true,
    source: 'eastmoney',
    symbol,
    price,
    prevClose,
    change,
    changePct,
    currency: '',
    exchange: 'eastmoney',
    isTrading: session.isOpen,
    holidayClosed: false,
    marketId: session.marketId,
    marketPhase: session.phase,
    updatedAt: nowMs,
    lastBarAt: bars[bars.length - 1].t,
    bars: bars.slice(-120),
  };
}

async function fetchYahooJpFallback(symbol) {
  const symUpper = String(symbol || '').trim().toUpperCase();
  if (!symUpper.endsWith('.T')) throw new Error('yahoo-jp-unmapped');
  const url = `https://finance.yahoo.co.jp/quote/${encodeURIComponent(symUpper)}`;
  const res = await fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' },
    signal: AbortSignal.timeout(5500),
  });
  if (!res.ok) throw new Error('yahoo-jp HTTP ' + res.status);
  const html = await res.text();
  const priceM = html.match(/_CommonPriceBoard__price_[^"]*">[\s\S]{0,400}?_StyledNumber__value_[^"]*">([\d,]+(?:\.\d+)?)</);
  if (!priceM) throw new Error('yahoo-jp price not found');
  const price = Number(priceM[1].replace(/,/g, ''));
  if (!Number.isFinite(price) || price <= 0) throw new Error('yahoo-jp invalid price');
  let change = 0;
  let changePct = 0;
  const chgBlock = html.match(/前日比<\/dt><dd[^>]*>([\s\S]{0,600}?)<\/dd>/);
  if (chgBlock) {
    const plain = chgBlock[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
    const vals = [...plain.matchAll(/([+-]?\d[\d,]*(?:\.\d+)?)\s*(%?)/g)];
    if (vals.length >= 1) change = Number(vals[0][1].replace(/,/g, '')) || 0;
    const pctHit = vals.find((v) => v[2] === '%');
    if (pctHit) {
      changePct = Number(pctHit[1].replace(/,/g, '')) || 0;
    } else if (price - change > 0) {
      changePct = (change / (price - change)) * 100;
    }
  }
  const prevClose = (price - change > 0) ? (price - change) : price;
  const titleM = html.match(/<title>([^<]+)<\/title>/i);
  const nameFromMeta = titleM ? titleM[1].split('【')[0].trim().slice(0, 24) : '';
  const nowMs = Date.now();
  const session = getMarketSessionInfo(symUpper, nowMs);
  return {
    ok: true,
    source: 'yahoo-jp',
    symbol: symUpper,
    nameFromMeta,
    price,
    prevClose,
    change,
    changePct,
    extSession: '',
    extPrice: null,
    extChangePct: null,
    currency: 'JPY',
    exchange: 'TSE',
    isTrading: session.isOpen,
    holidayClosed: false,
    marketId: session.marketId,
    marketPhase: session.phase,
    updatedAt: nowMs,
    quoteTimeMs: nowMs,
    lastBarAt: nowMs,
    bars: [{ t: nowMs, c: price }],
  };
}

async function fetchStooqFallback(symbol) {
  const stooqSym = mapSymbolToStooq(symbol);
  if (!stooqSym) throw new Error('stooq-unmapped');
  const url = `https://stooq.com/q/l/?s=${encodeURIComponent(stooqSym)}&f=sd2t2ohlcvn&h&e=csv`;
  const res = await fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' },
    signal: AbortSignal.timeout(5500),
  });
  if (!res.ok) throw new Error('stooq HTTP ' + res.status);
  const text = (await res.text()).trim();
  const lines = text.split(/\r?\n/).filter(Boolean);
  if (lines.length < 2) throw new Error('stooq empty');
  const cols = lines[1].split(',');
  // Symbol,Date,Time,Open,High,Low,Close,Volume,Name
  const dateStr = String(cols[1] || '').trim();
  const timeStr = String(cols[2] || '').trim();
  const open = Number(cols[3]);
  const close = Number(cols[6]);
  if (!Number.isFinite(close) || close <= 0) throw new Error('stooq invalid close');
  let prevClose = (Number.isFinite(open) && open > 0) ? open : close;
  // Try fetching last 2 daily bars to compute accurate close-to-close changePct
  try {
    const dUrl = `https://stooq.com/q/d/l/?s=${encodeURIComponent(stooqSym)}&i=d`;
    const dr = await fetch(dUrl, {
      headers: { 'User-Agent': 'Mozilla/5.0' },
      signal: AbortSignal.timeout(4000),
    });
    if (dr.ok) {
      const dLines = (await dr.text()).trim().split(/\r?\n/).filter(Boolean);
      if (dLines.length >= 3) {
        const lastRow = dLines[dLines.length - 1].split(',');
        const prevRow = dLines[dLines.length - 2].split(',');
        const prevC = Number(prevRow[4]);
        const lastD = String(lastRow[0] || '').trim();
        if (Number.isFinite(prevC) && prevC > 0 && lastD === dateStr) {
          prevClose = prevC;
        }
      }
    }
  } catch {}
  const change = close - prevClose;
  const changePct = prevClose > 0 ? (change / prevClose) * 100 : 0;
  const nowMs = Date.now();
  const parsedTs = Date.parse(`${dateStr}T${timeStr || '15:30:00'}Z`);
  const quoteTimeMs = Number.isFinite(parsedTs) ? parsedTs : nowMs;
  const session = getMarketSessionInfo(symbol, nowMs);
  return {
    ok: true,
    source: 'stooq',
    symbol: String(symbol || '').trim().toUpperCase(),
    nameFromMeta: String(cols[8] || '').trim(),
    price: close,
    prevClose,
    change,
    changePct,
    extSession: '',
    extPrice: null,
    extChangePct: null,
    currency: String(symbol || '').toUpperCase().endsWith('.T') ? 'JPY' : '',
    exchange: 'stooq',
    isTrading: session.isOpen,
    holidayClosed: false,
    marketId: session.marketId,
    marketPhase: session.phase,
    updatedAt: nowMs,
    quoteTimeMs,
    lastBarAt: quoteTimeMs,
    bars: [{ t: quoteTimeMs, c: close }],
  };
}

async function fetchQuote(symbol, options = {}) {
  const simulateGfw = process.env.FISHPET_SIMULATE_GFW === '1';
  const forceFresh = Boolean(options && options.forceFresh);
  if (forceFresh) {
    // Manual refresh clears Yahoo cooldown so transient hiccups do not lock users out for 10 min
    yahooBlockedUntil = 0;
  }
  const now = Date.now();
  let yahooErr = null;

  if (!simulateGfw && now >= yahooBlockedUntil) {
    try {
      return await fetchYahooChart(symbol);
    } catch (err) {
      yahooErr = err;
      if (err && err.notFound) throw err;
      // Network/timeout block (e.g. GFW): trip circuit breaker for 10 min so subsequent symbols hit CN direct in <250ms
      yahooBlockedUntil = Date.now() + YAHOO_GFW_COOLDOWN_MS;
    }
  } else {
    yahooErr = new Error(simulateGfw ? 'simulated-gfw' : 'yahoo-gfw-cooldown');
  }

  // Fallback chain: Tencent -> Sina -> EastMoney -> YahooJP (.T) -> Stooq -> ER-API
  try { return await fetchTencentFallback(symbol); } catch {}
  try { return await fetchSinaFallback(symbol); } catch {}
  try { return await fetchEastMoneyFallback(symbol); } catch {}
  try { return await fetchYahooJpFallback(symbol); } catch {}
  try { return await fetchStooqFallback(symbol); } catch {}
  try { return await fetchErApiFxFallback(symbol); } catch {}
  throw yahooErr || new Error('quote-fetch-failed');
}

/**
 * Pure detector for unit testing & live evaluation.
 * Returns { flashMove, trendMove } analytics + triggered alerts list.
 */
function analyzeBars(bars, cfg, symbol = '') {
  const th = symbol
    ? thresholdsForSymbol(symbol, cfg)
    : {
        flashPct: cfg.flashPct,
        trendPct: cfg.trendPct,
        slowTrendPct: clampNum(cfg.slowTrendPct, 0.2, 10, DEFAULT_CONFIG.slowTrendPct, 2),
      };
  const list = Array.isArray(bars) ? bars : [];
  if (list.length < 2) {
    return {
      flashPct: 0, flashDirection: null,
      trendPct: 0, trendDirection: null, trendBars: 0, trendSpanMin: 0,
      slowTrendPct: 0, slowTrendDirection: null, slowTrendBars: 0, slowTrendSpanMin: 0,
    };
  }
  // Keep only continuous current session bars (stop at lunch/overnight gap > 15 min)
  let sessionStartIdx = 0;
  for (let i = list.length - 1; i >= 1; i--) {
    if (list[i].t - list[i - 1].t > 15 * 60 * 1000) {
      sessionStartIdx = i;
      break;
    }
  }
  const sessionList = list.slice(sessionStartIdx);
  if (sessionList.length < 2) {
    return {
      flashPct: 0, flashDirection: null,
      trendPct: 0, trendDirection: null, trendBars: 0, trendSpanMin: 0,
      slowTrendPct: 0, slowTrendDirection: null, slowTrendBars: 0, slowTrendSpanMin: 0,
    };
  }

  const latest = sessionList[sessionList.length - 1];
  const flashWinMs = (cfg.flashMinutes || 10) * 60 * 1000;
  const trendWinMs = (cfg.trendMinutes || 12) * 60 * 1000;
  const slowTrendWinMs = (cfg.slowTrendMinutes || 36) * 60 * 1000;

  // 1. Short-term flash move within flashMinutes
  let refFlash = sessionList[0];
  for (let i = sessionList.length - 2; i >= 0; i--) {
    refFlash = sessionList[i];
    if (latest.t - sessionList[i].t >= flashWinMs) break;
  }
  const flashSpanMin = Math.max(1, Math.round((latest.t - refFlash.t) / 60000));
  const flashPct = refFlash.c > 0 ? ((latest.c - refFlash.c) / refFlash.c) * 100 : 0;
  const flashDirection = Math.abs(flashPct) >= th.flashPct
    ? (flashPct > 0 ? 'up' : 'down')
    : null;

  // 2. Fast sustained directional move over trendMinutes (default 12 min, sensitive ±0.30%)
  const trendSlice = sessionList.filter((b) => latest.t - b.t <= trendWinMs + 60000);
  let trendDirection = null;
  let trendPct = 0;
  let trendSpanMin = 0;
  if (trendSlice.length >= 4) {
    const first = trendSlice[0];
    trendSpanMin = Math.max(1, Math.round((latest.t - first.t) / 60000));
    trendPct = first.c > 0 ? ((latest.c - first.c) / first.c) * 100 : 0;
    const totalMove = Math.abs(latest.c - first.c);
    if (trendSpanMin >= Math.max(6, Math.floor((cfg.trendMinutes || 12) * 0.65)) && Math.abs(trendPct) >= th.trendPct && totalMove > 0) {
      const dir = trendPct > 0 ? 1 : -1;
      let sameSteps = 0;
      let nonZeroSteps = 0;
      let maxCounterStep = 0;
      for (let i = 1; i < trendSlice.length; i++) {
        const diff = trendSlice[i].c - trendSlice[i - 1].c;
        if (diff === 0) continue;
        nonZeroSteps++;
        if (diff * dir > 0) sameSteps++;
        else maxCounterStep = Math.max(maxCounterStep, Math.abs(diff));
      }
      const lastStep1 = trendSlice[trendSlice.length - 1].c - trendSlice[trendSlice.length - 2].c;
      const lastStep2 = trendSlice[trendSlice.length - 2].c - trendSlice[trendSlice.length - 3].c;
      const ratio = nonZeroSteps > 0 ? (sameSteps / nonZeroSteps) : 0;
      const tailConsistent = (lastStep1 * dir >= 0) && ((lastStep1 * dir > 0) || (lastStep2 * dir > 0));
      if (nonZeroSteps >= 3 && ratio >= 0.72 && maxCounterStep <= totalMove * 0.30 && tailConsistent) {
        trendDirection = dir > 0 ? 'up' : 'down';
      }
    }
  }

  // 3. Medium-window slow drift over slowTrendMinutes (default 36 min, catches slow grind up/down ±0.45%)
  const slowSlice = sessionList.filter((b) => latest.t - b.t <= slowTrendWinMs + 120000);
  let slowTrendDirection = null;
  let slowTrendPct = 0;
  let slowTrendSpanMin = 0;
  if (slowSlice.length >= 8) {
    const first = slowSlice[0];
    slowTrendSpanMin = Math.max(1, Math.round((latest.t - first.t) / 60000));
    slowTrendPct = first.c > 0 ? ((latest.c - first.c) / first.c) * 100 : 0;
    const totalMove = Math.abs(latest.c - first.c);
    const minSlowSpan = Math.max(18, Math.floor((cfg.slowTrendMinutes || 36) * 0.6));
    if (slowTrendSpanMin >= minSlowSpan && Math.abs(slowTrendPct) >= th.slowTrendPct && totalMove > 0) {
      const dir = slowTrendPct > 0 ? 1 : -1;
      let sameSteps = 0;
      let nonZeroSteps = 0;
      let maxCounterStep = 0;
      let peakPrice = first.c;
      let maxPullback = 0;
      for (let i = 1; i < slowSlice.length; i++) {
        const cur = slowSlice[i].c;
        const diff = cur - slowSlice[i - 1].c;
        if (diff !== 0) {
          nonZeroSteps++;
          if (diff * dir > 0) sameSteps++;
          else maxCounterStep = Math.max(maxCounterStep, Math.abs(diff));
        }
        if ((cur - peakPrice) * dir > 0) peakPrice = cur;
        else maxPullback = Math.max(maxPullback, Math.abs(cur - peakPrice));
      }
      const ratio = nonZeroSteps > 0 ? (sameSteps / nonZeroSteps) : 0;
      const tailMove = (latest.c - slowSlice[slowSlice.length - 4].c) * dir;
      const nearExtreme = Math.abs(latest.c - peakPrice) <= totalMove * 0.25;
      if (nonZeroSteps >= 6 && ratio >= 0.56 && maxCounterStep <= totalMove * 0.35 && maxPullback <= totalMove * 0.48 && tailMove > 0 && nearExtreme) {
        slowTrendDirection = dir > 0 ? 'up' : 'down';
      }
    }
  }

  return {
    flashPct,
    flashSpanMin,
    flashDirection,
    trendPct,
    trendSpanMin,
    trendDirection,
    trendBars: trendSlice.length,
    slowTrendPct,
    slowTrendSpanMin,
    slowTrendDirection,
    slowTrendBars: slowSlice.length,
  };
}

class MarketWatchService {
  constructor(options = {}) {
    this.storageFile = String(options.storageFile || '').trim();
    this.alertStateFile = this.storageFile
      ? path.join(path.dirname(this.storageFile), 'market-watch-alert-state.json')
      : '';
    this.log = typeof options.log === 'function' ? options.log : () => {};
    this.onAlert = typeof options.onAlert === 'function' ? options.onAlert : () => {};
    this.onUpdate = typeof options.onUpdate === 'function' ? options.onUpdate : () => {};
    this.fetchQuoteFn = typeof options.fetchQuote === 'function' ? options.fetchQuote : fetchQuote;
    this.config = this.loadConfig();
    this.quotes = new Map(); // symbol -> quote + analytics
    this.stateBySymbol = this.loadAlertState(); // symbol -> persisted daily alert state across restarts
    this.lastMarketPhase = new Map(); // marketId -> { phase, tradingDay }
    this.emittedBells = new Set(); // "marketId:tradingDay:open|close"
    this.timer = null;
    this.sessionTimer = null;
    this.polling = false;
    this.checkingSessions = false;
    this.lastUpdatedAt = 0;
    this.currentIntervalMin = 0;
  }

  loadConfig() {
    try {
      if (this.storageFile && fs.existsSync(this.storageFile)) {
        const raw = JSON.parse(fs.readFileSync(this.storageFile, 'utf8'));
        return normalizeConfig(raw);
      }
    } catch (e) {
      this.log('market-watch load config failed: ' + ((e && e.message) || e));
    }
    return normalizeConfig(DEFAULT_CONFIG);
  }

  saveConfig(next) {
    this.config = normalizeConfig({ ...this.config, ...(next && typeof next === 'object' ? next : {}) });
    if (this.storageFile) {
      try {
        fs.mkdirSync(path.dirname(this.storageFile), { recursive: true });
        fs.writeFileSync(this.storageFile, JSON.stringify(this.config, null, 2) + '\n', 'utf8');
      } catch (e) {
        this.log('market-watch save config failed: ' + ((e && e.message) || e));
      }
    }
    this.initSessionBaseline(Date.now());
    this.reschedule(true);
    return this.getSnapshot();
  }

  getActiveMarkets() {
    const map = new Map(); // marketId -> { profile, items: [] }
    for (const item of (this.config.symbols || [])) {
      if (item.enabled === false) continue;
      const profile = classifyMarket(item.symbol);
      if (!map.has(profile.id)) {
        map.set(profile.id, { profile, items: [] });
      }
      map.get(profile.id).items.push(item);
    }
    return map;
  }

  initSessionBaseline(nowMs = Date.now()) {
    const activeMarkets = this.getActiveMarkets();
    for (const [marketId, entry] of activeMarkets.entries()) {
      if (entry.profile.mode === '24x7') continue;
      const cur = getMarketSessionInfo(entry.profile, nowMs);
      if (!this.lastMarketPhase.has(marketId)) {
        this.lastMarketPhase.set(marketId, { phase: cur.phase, tradingDay: cur.tradingDay });
      }
    }
  }

  getSymbolState(symbol, nowMs = Date.now()) {
    const day = todayKey(nowMs);
    let st = this.stateBySymbol.get(symbol);
    if (!st || st.day !== day) {
      st = {
        day,
        dailyTier: 0,
        maxUpTier: 0,
        maxDownTier: 0,
        lastAnyAlertAt: 0,
        lastDailyAt: 0,
        lastFlashAt: 0,
        lastTrendAt: 0,
        alertBaselineAt: 0,
        lastAlertPrice: 0,
        lastAlertDir: '',
        mutedDay: st && st.mutedDay === day ? day : '',
      };
      this.stateBySymbol.set(symbol, st);
    }
    return st;
  }

  loadAlertState(nowMs = Date.now()) {
    const map = new Map();
    if (!this.alertStateFile || !fs.existsSync(this.alertStateFile)) return map;
    try {
      const raw = JSON.parse(fs.readFileSync(this.alertStateFile, 'utf8'));
      const today = todayKey(nowMs);
      if (raw && typeof raw === 'object') {
        for (const [sym, st] of Object.entries(raw)) {
          if (st && typeof st === 'object' && st.day === today) {
            map.set(sym, {
              day: today,
              dailyTier: Number(st.dailyTier) || 0,
              maxUpTier: Number(st.maxUpTier) || 0,
              maxDownTier: Number(st.maxDownTier) || 0,
              lastAnyAlertAt: Number(st.lastAnyAlertAt) || 0,
              lastDailyAt: Number(st.lastDailyAt) || 0,
              lastFlashAt: Number(st.lastFlashAt) || 0,
              lastTrendAt: Number(st.lastTrendAt) || 0,
              lastSlowTrendAt: Number(st.lastSlowTrendAt) || 0,
              alertBaselineAt: Number(st.alertBaselineAt) || 0,
              lastAlertPrice: Number(st.lastAlertPrice) || 0,
              lastAlertDir: String(st.lastAlertDir || ''),
              mutedDay: String(st.mutedDay || ''),
            });
          }
        }
      }
    } catch (e) {
      this.log('market-watch load alert state failed: ' + ((e && e.message) || e));
    }
    return map;
  }

  saveAlertState() {
    if (!this.alertStateFile) return;
    try {
      const today = todayKey();
      const out = {};
      for (const [sym, st] of this.stateBySymbol.entries()) {
        if (st && st.day === today) out[sym] = st;
      }
      fs.mkdirSync(path.dirname(this.alertStateFile), { recursive: true });
      const tmp = this.alertStateFile + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(out, null, 2) + '\n', 'utf8');
      fs.renameSync(tmp, this.alertStateFile);
    } catch (e) {
      this.log('market-watch save alert state failed: ' + ((e && e.message) || e));
    }
  }

  muteSymbolToday(symbol) {
    const sym = String(symbol || '').trim().toUpperCase();
    if (!sym) return false;
    const st = this.getSymbolState(sym);
    st.mutedDay = todayKey();
    this.saveAlertState();
    this.log('market-watch muted today: ' + sym);
    return true;
  }

  unmuteSymbolToday(symbol) {
    const sym = String(symbol || '').trim().toUpperCase();
    if (!sym || sym === 'ALL') {
      let count = 0;
      for (const [, st] of this.stateBySymbol.entries()) {
        if (st && st.mutedDay) {
          st.mutedDay = '';
          count++;
        }
      }
      if (count > 0) this.saveAlertState();
      this.log('market-watch unmuted all today count=' + count);
      return count;
    }
    const st = this.stateBySymbol.get(sym);
    if (st && st.mutedDay) {
      st.mutedDay = '';
      this.saveAlertState();
      this.log('market-watch unmuted today: ' + sym);
      return 1;
    }
    return 0;
  }

  isMutedToday(symbol) {
    const st = this.stateBySymbol.get(String(symbol || '').trim().toUpperCase());
    return Boolean(st && st.mutedDay === todayKey());
  }

  findWatchedItem(rawQuery) {
    const q = String(rawQuery || '').trim();
    if (!q) return null;
    const qu = q.toUpperCase();
    const list = this.config.symbols || [];
    const exact = list.find((s) => s.symbol.toUpperCase() === qu || s.name.toUpperCase() === qu);
    if (exact) return exact;
    const numM = q.match(/^#?(\d+)$/);
    if (numM) {
      const idx = Number(numM[1]) - 1;
      if (idx >= 0 && idx < list.length) return list[idx];
    }
    return list.find((s) => s.symbol.toUpperCase().includes(qu) || s.name.toLowerCase().includes(q.toLowerCase())) || null;
  }

  async addSymbol(rawSymbol, customName = '') {
    const symbol = String(rawSymbol || '').trim().toUpperCase();
    if (!symbol || symbol.length > 24) {
      return { ok: false, error: '代码格式无效（示例：NVDA、7203.T、^N225、USDJPY=X）' };
    }
    const existing = (this.config.symbols || []).find((s) => s.symbol === symbol);
    const verified = await this.verifySymbol(symbol);
    if (!verified.ok) return verified;
    const q = verified.quote;
    const displayName = String(customName || (existing && existing.name) || q.nameFromMeta || symbol).trim().slice(0, 24) || symbol;
    if (existing) {
      existing.enabled = true;
      if (customName) existing.name = displayName;
      this.quotes.set(symbol, { ...q, name: existing.name, analysis: analyzeBars(q.bars, this.config, symbol) });
      this.saveConfig({ symbols: this.config.symbols });
      return { ok: true, existed: true, item: { ...existing }, quote: q };
    }
    if ((this.config.symbols || []).length >= 12) {
      return { ok: false, error: '自选列表最多支持 12 个标的，请先用 /market del 删除不需要的标的。' };
    }
    const nextItem = { symbol, name: displayName, enabled: true };
    const nextSymbols = [...(this.config.symbols || []), nextItem];
    this.quotes.set(symbol, { ...q, name: displayName, analysis: analyzeBars(q.bars, this.config, symbol) });
    this.saveConfig({ symbols: nextSymbols });
    return { ok: true, existed: false, item: nextItem, quote: q };
  }

  removeSymbol(rawQuery) {
    const target = this.findWatchedItem(rawQuery);
    if (!target) {
      return { ok: false, error: `自选列表中未找到「${rawQuery}」` };
    }
    const nextSymbols = (this.config.symbols || []).filter((s) => s.symbol !== target.symbol);
    this.quotes.delete(target.symbol);
    this.saveConfig({ symbols: nextSymbols });
    return { ok: true, removed: target };
  }

  async refreshSymbol(rawSymbol, { emitAlerts = false, forceFresh = true } = {}) {
    const watched = this.findWatchedItem(rawSymbol);
    const symbol = watched ? watched.symbol : String(rawSymbol || '').trim().toUpperCase();
    if (!symbol) return { ok: false, error: '请指定标的代码' };
    try {
      const q = await this.fetchQuoteFn(symbol, { forceFresh });
      const analysis = analyzeBars(q.bars, this.config, symbol);
      const name = watched ? watched.name : (q.nameFromMeta || symbol);
      const enriched = { ...q, name, analysis };
      if (watched) {
        this.quotes.set(symbol, enriched);
        this.lastUpdatedAt = Date.now();
        if (emitAlerts && this.config.enabled) {
          const alerts = this.evaluateQuoteAlerts(watched, enriched);
          for (const alert of alerts) {
            try { this.onAlert(alert); } catch (e) { this.log('market-watch onAlert err: ' + ((e && e.message) || e)); }
          }
        }
        try { this.onUpdate(this.getSnapshot()); } catch {}
      }
      return { ok: true, watched: Boolean(watched), symbol, name, quote: enriched };
    } catch (err) {
      const rawMsg = String((err && err.message) || err || '查询失败');
      return {
        ok: false,
        watched: Boolean(watched),
        symbol,
        error: (err && err.notFound)
          ? `未找到代码「${symbol}」（示例：NVDA、7203.T、^N225、USDJPY=X）`
          : ('拉取行情失败：' + rawMsg),
      };
    }
  }

  formatSingleQuote(res, nowMs = Date.now()) {
    if (!res || !res.ok || !res.quote) {
      return `⚠️ ${(res && res.error) || '行情拉取失败'}`;
    }
    const q = res.quote;
    const session = getMarketSessionInfo(q.symbol, nowMs);
    const isHoliday = Boolean(q.holidayClosed && session.isOpen);
    const phaseLabel = isHoliday ? '节假日休市' : session.label;
    const nextHint = session.nextEvent ? ` · ${session.nextEvent.localText}` : '';
    const extStr = (q.extPrice != null && q.extSession)
      ? `\n• ${q.extSession === 'post' ? '盘后' : '盘前'}：${formatPrice(q.extPrice)}${q.extChangePct != null ? `（${formatSignedPct(q.extChangePct)}）` : ''}`
      : '';
    const qt = q.quoteTimeMs ? formatLocalDateTimeShort(q.quoteTimeMs) : formatLocalDateTimeShort(q.updatedAt || nowMs);
    const srcTag = q.source ? ` · ${q.source}` : '';
    return `📊 ${res.name || q.symbol}（${q.symbol}）\n`
      + `• 现价：${formatPrice(q.price)}（较昨收 ${formatSignedPct(q.changePct)}）${extStr}\n`
      + `• 状态：${phaseLabel}${nextHint}\n`
      + `• 报价时间：${qt}${srcTag}`;
  }

  async verifySymbol(rawSymbol) {
    const symbol = String(rawSymbol || '').trim().toUpperCase();
    if (!symbol) {
      return { ok: false, errorCode: 'ERR_FIELD_EMPTY', error: '请先输入股票或指数代码（如 ^N225、1306.T、USDJPY=X）' };
    }
    try {
      const q = await this.fetchQuoteFn(symbol, { forceFresh: true });
      return { ok: true, quote: q };
    } catch (err) {
      const rawMsg = String((err && err.message) || err || '查询失败');
      if (err && err.notFound) {
        return {
          ok: false,
          errorCode: 'ERR_UNKNOWN',
          error: `未找到代码「${symbol}」，请检查 Yahoo 代码格式（如日经 ^N225、日股 7203.T、美股 ^GSPC）`,
          detail: rawMsg,
        };
      }
      const isNet = /timeout|abort|ETIMEDOUT|ENOTFOUND|ECONN|fetch failed|network|HTTP 429|HTTP 5\d\d/i.test(rawMsg);
      return {
        ok: false,
        errorCode: isNet ? 'ERR_NETWORK' : 'ERR_UNKNOWN',
        error: isNet ? '行情服务器连接异常或请求超时，请检查网络/代理后重试' : ('行情拉取失败：' + rawMsg),
        detail: rawMsg,
      };
    }
  }

  evaluateQuoteAlerts(item, quote, nowMs = Date.now()) {
    const alerts = [];
    if (!this.config.enabled || !quote || !quote.ok) return alerts;
    // Strict schedule + holiday gate: NEVER push price change alerts when market is closed / lunch / weekend / holiday
    const session = getMarketSessionInfo(item.symbol, nowMs);
    if (!session.isOpen || quote.holidayClosed || !quote.isTrading) return alerts;

    const st = this.getSymbolState(item.symbol, nowMs);
    if (st.mutedDay === st.day) return alerts;

    // Permanent precision sensitivity floor: suppress repeat alerts unless price actually changed
    // at or before (visibleDecimals + 2) decimal places (e.g. 5 visible decimals -> >= 1e-7)
    if (st.lastAlertPrice > 0 && !hasReportablePriceChange(quote.price, st.lastAlertPrice)) {
      return alerts;
    }

    const cooldownMs = Math.max(5, this.config.cooldownMinutes) * 60 * 1000;
    const pct = Number(quote.changePct) || 0;
    const absPct = Math.abs(pct);
    const th = thresholdsForSymbol(item.symbol, this.config);
    const tierStep = th.dailyPct;
    const latestBarMs = (Array.isArray(quote.bars) && quote.bars.length) ? quote.bars[quote.bars.length - 1].t : 0;
    const inUnifiedCooldown = (nowMs - st.lastAnyAlertAt) < cooldownMs;

    // 1. Daily big-move ladder (+1/+2/+3 and -1/-2/-3):
    //    High-water mark per direction per trading day — the SAME tier NEVER re-fires when price oscillates around the boundary!
    //    Only crossing a brand-new higher tier (e.g. -1 -> -2) or reversing to the opposite side (+1) can fire.
    let tier = 0;
    if (absPct >= tierStep * 3) tier = 3;
    else if (absPct >= tierStep * 2) tier = 2;
    else if (absPct >= tierStep) tier = 1;
    const signedTier = pct >= 0 ? tier : -tier;

    const isNewHighWater = (signedTier > 0 && signedTier > st.maxUpTier)
      || (signedTier < 0 && Math.abs(signedTier) > st.maxDownTier);
    // Allow severe new tier (>=2) to break unified cooldown; tier 1 respects unified cooldown if another alert just fired
    const dailyAllowed = isNewHighWater && (!inUnifiedCooldown || Math.abs(signedTier) >= 2);
    if (dailyAllowed) {
      st.dailyTier = signedTier;
      if (signedTier > 0) st.maxUpTier = Math.max(st.maxUpTier, signedTier);
      if (signedTier < 0) st.maxDownTier = Math.max(st.maxDownTier, Math.abs(signedTier));
      st.lastDailyAt = nowMs;
      st.lastAnyAlertAt = nowMs;
      st.lastAlertPrice = quote.price;
      st.lastAlertDir = signedTier > 0 ? 'up' : 'down';
      // Reset short-term flash/trend baseline clock from this alert onward!
      st.alertBaselineAt = Math.max(st.alertBaselineAt || 0, latestBarMs || nowMs);
      const isUp = signedTier > 0;
      const severe = Math.abs(signedTier) >= 2;
      const verb = isUp ? (severe ? '大幅拉升' : '明显上涨') : (severe ? '大幅下挫' : '明显下跌');
      const arrow = isUp ? '📈' : '📉';
      alerts.push({
        kind: 'daily',
        symbol: item.symbol,
        name: item.name,
        marketId: session.marketId,
        marketName: session.marketName,
        direction: isUp ? 'up' : 'down',
        severe,
        tier: signedTier,
        price: quote.price,
        changePct: pct,
        chatLine: `${item.name} 今日${verb}啦，现在 ${formatPrice(quote.price)}（${formatSignedPct(pct)}），要不要瞄一眼？`,
        pushTitle: `${arrow} ${item.name} 今日${verb} ${formatSignedPct(pct)}`,
        pushBody: `最新 ${formatPrice(quote.price)}（较昨收 ${formatSignedPct(pct)}，触发 ${Math.abs(signedTier)} 档阈值 ±${(tierStep * Math.abs(signedTier)).toFixed(2)}%）`,
      });
      // Do not stack flash/trend on top of a daily alert in the same poll cycle
      this.saveAlertState();
      return alerts;
    }

    // If this symbol is still inside unified cooldown, skip flash/trend completely
    if (inUnifiedCooldown) return alerts;

    // Guard against stale previous-session bars right after open
    const barsFresh = !latestBarMs || (nowMs - latestBarMs <= 45 * 60 * 1000);
    if (!barsFresh) return alerts;

    // CRITICAL: Reset window after previous alert — only analyze bars AFTER st.alertBaselineAt!
    // This guarantees that once an alert fires, the flash/trend timer & baseline truly resets to zero.
    const rawBars = Array.isArray(quote.bars) ? quote.bars : [];
    const postAlertBars = st.alertBaselineAt > 0
      ? rawBars.filter((b) => b && b.t >= st.alertBaselineAt)
      : rawBars;
    const analysis = analyzeBars(postAlertBars, this.config, item.symbol);

    // Suppress range-bound bounce back to the exact same price level we already alerted in the same direction
    const isSameLevelBounce = (dir) => {
      if (!st.lastAlertPrice || st.lastAlertDir !== dir) return false;
      const moveFromLast = ((quote.price - st.lastAlertPrice) / st.lastAlertPrice) * 100;
      const needed = th.flashPct * 0.5;
      return dir === 'up' ? (moveFromLast < needed) : (moveFromLast > -needed);
    };

    // 2. Short-term flash move (within flashMinutes, default 10 min)
    if (analysis.flashDirection && !isSameLevelBounce(analysis.flashDirection) && (nowMs - st.lastFlashAt >= cooldownMs)) {
      st.lastFlashAt = nowMs;
      st.lastAnyAlertAt = nowMs;
      st.lastAlertPrice = quote.price;
      st.lastAlertDir = analysis.flashDirection;
      st.alertBaselineAt = Math.max(st.alertBaselineAt || 0, latestBarMs || nowMs);
      const isUp = analysis.flashDirection === 'up';
      const severe = Math.abs(analysis.flashPct) >= th.flashPct * 1.6;
      const verb = isUp ? '短时急涨' : '短时急跌';
      const arrow = isUp ? '🚀' : '⚡';
      alerts.push({
        kind: 'flash',
        symbol: item.symbol,
        name: item.name,
        marketId: session.marketId,
        marketName: session.marketName,
        direction: analysis.flashDirection,
        severe,
        price: quote.price,
        changePct: pct,
        flashPct: analysis.flashPct,
        flashSpanMin: analysis.flashSpanMin,
        chatLine: `${item.name} 刚刚 ${analysis.flashSpanMin} 分钟内${verb}了 ${formatSignedPct(analysis.flashPct)}，现价 ${formatPrice(quote.price)}（日内 ${formatSignedPct(pct)}）！`,
        pushTitle: `${arrow} ${item.name} ${analysis.flashSpanMin}分钟${verb} ${formatSignedPct(analysis.flashPct)}`,
        pushBody: `最新 ${formatPrice(quote.price)}（日内 ${formatSignedPct(pct)}，阈值 ±${th.flashPct}%）`,
      });
      this.saveAlertState();
      return alerts;
    }

    // 3. Sustained continuous trend (fast window: default 12 min ±0.30%)
    if (analysis.trendDirection && !isSameLevelBounce(analysis.trendDirection) && (nowMs - st.lastTrendAt >= cooldownMs)) {
      st.lastTrendAt = nowMs;
      st.lastAnyAlertAt = nowMs;
      st.lastAlertPrice = quote.price;
      st.lastAlertDir = analysis.trendDirection;
      st.alertBaselineAt = Math.max(st.alertBaselineAt || 0, latestBarMs || nowMs);
      const isUp = analysis.trendDirection === 'up';
      const verb = isUp ? '持续走高' : '持续走低';
      const arrow = isUp ? '📈' : '📉';
      alerts.push({
        kind: 'trend',
        symbol: item.symbol,
        name: item.name,
        marketId: session.marketId,
        marketName: session.marketName,
        direction: analysis.trendDirection,
        severe: false,
        price: quote.price,
        changePct: pct,
        trendPct: analysis.trendPct,
        trendSpanMin: analysis.trendSpanMin,
        chatLine: `${item.name} 已经连续约 ${analysis.trendSpanMin} 分钟${verb}（区间 ${formatSignedPct(analysis.trendPct)}），现在 ${formatPrice(quote.price)}。`,
        pushTitle: `${arrow} ${item.name} 持续${isUp ? '上涨' : '下跌'} ${analysis.trendSpanMin} 分钟`,
        pushBody: `近 ${analysis.trendSpanMin} 分钟单边 ${formatSignedPct(analysis.trendPct)} · 最新 ${formatPrice(quote.price)}（日内 ${formatSignedPct(pct)}）`,
      });
      this.saveAlertState();
      return alerts;
    }

    // 4. Medium-window slow drift (default 36 min ±0.45%, catches slow grind up/down)
    if (analysis.slowTrendDirection && !isSameLevelBounce(analysis.slowTrendDirection) && (nowMs - (st.lastSlowTrendAt || 0) >= cooldownMs) && (nowMs - st.lastTrendAt >= cooldownMs)) {
      st.lastSlowTrendAt = nowMs;
      st.lastAnyAlertAt = nowMs;
      st.lastAlertPrice = quote.price;
      st.lastAlertDir = analysis.slowTrendDirection;
      st.alertBaselineAt = Math.max(st.alertBaselineAt || 0, latestBarMs || nowMs);
      const isUp = analysis.slowTrendDirection === 'up';
      const verb = isUp ? '缓慢攀升' : '缓慢阴跌';
      const arrow = isUp ? '📈' : '📉';
      alerts.push({
        kind: 'slow_trend',
        symbol: item.symbol,
        name: item.name,
        marketId: session.marketId,
        marketName: session.marketName,
        direction: analysis.slowTrendDirection,
        severe: false,
        price: quote.price,
        changePct: pct,
        trendPct: analysis.slowTrendPct,
        trendSpanMin: analysis.slowTrendSpanMin,
        chatLine: `${item.name} 近 ${analysis.slowTrendSpanMin} 分钟一直在${verb}（区间 ${formatSignedPct(analysis.slowTrendPct)}），现在 ${formatPrice(quote.price)}（日内 ${formatSignedPct(pct)}）。`,
        pushTitle: `${arrow} ${item.name} ${verb} ${analysis.slowTrendSpanMin} 分钟`,
        pushBody: `近 ${analysis.slowTrendSpanMin} 分钟累计 ${formatSignedPct(analysis.slowTrendPct)} · 最新 ${formatPrice(quote.price)}（日内 ${formatSignedPct(pct)}）`,
      });
      this.saveAlertState();
    }

    return alerts;
  }

  async refreshMarketSymbols(items) {
    const list = Array.isArray(items) ? items : [];
    const refreshed = [];
    await Promise.allSettled(list.map(async (item) => {
      try {
        const q = await this.fetchQuoteFn(item.symbol, { forceFresh: true });
        const analysis = analyzeBars(q.bars, this.config, item.symbol);
        const enriched = { ...q, name: item.name, analysis };
        this.quotes.set(item.symbol, enriched);
        refreshed.push(enriched);
      } catch {}
    }));
    if (refreshed.length) {
      this.lastUpdatedAt = Date.now();
      try { this.onUpdate(this.getSnapshot()); } catch {}
    }
    return refreshed;
  }

  buildSessionBellAlert(eventType, profile, items, session, nowMs = Date.now()) {
    const hm = formatLocalHm(nowMs);
    const quoteLines = items.map((item) => {
      const q = this.quotes.get(item.symbol);
      if (q && q.ok) return `• ${item.name}：${formatPrice(q.price)}（${formatSignedPct(q.changePct)}）`;
      return `• ${item.name}：等待报价`;
    });
    const inlineBrief = items.slice(0, 3).map((item) => {
      const q = this.quotes.get(item.symbol);
      if (q && q.ok) return `${item.name} ${formatPrice(q.price)}（${formatSignedPct(q.changePct)}）`;
      return item.name;
    }).join('、');

    if (eventType === 'open') {
      const isFx = profile.id === 'FX';
      const title = isFx
        ? `🔔 ${profile.name}本周已开市（${hm}）`
        : `🔔 ${profile.name}已开市（${hm}）`;
      const bodyLines = [
        ...quoteLines,
        `交易时段（本机）：${session.localHoursText}`,
        '盘中异动监控已自动开启。',
      ];
      return {
        kind: 'session_open',
        symbol: 'ALL',
        marketId: profile.id,
        marketName: profile.name,
        direction: 'neutral',
        severe: false,
        price: null,
        changePct: null,
        chatLine: `${title}！${inlineBrief ? `当前关注：${inlineBrief}。` : ''}盘中异动盯盘已开启，休市前有波动我会叫你～`,
        pushTitle: title,
        pushBody: bodyLines.join('\n'),
      };
    }

    const isFx = profile.id === 'FX';
    const title = isFx
      ? `🏁 ${profile.name}本周已休市（${hm}）`
      : `🏁 ${profile.name}已休市（${hm}）`;
    const nextHint = session.nextEvent ? `下次开市：${session.nextEvent.localText}` : '';
    const bodyLines = [
      ...quoteLines,
      '休市后已暂停该市场变化推送' + (nextHint ? ` · ${nextHint}` : '。'),
    ];
    return {
      kind: 'session_close',
      symbol: 'ALL',
      marketId: profile.id,
      marketName: profile.name,
      direction: 'neutral',
      severe: false,
      price: null,
      changePct: null,
      chatLine: `${title}！${inlineBrief ? `收盘参考：${inlineBrief}。` : ''}休市后不会再推价格变化啦${nextHint ? `（${nextHint}）` : ''}～`,
      pushTitle: title,
      pushBody: bodyLines.join('\n'),
    };
  }

  /**
   * Check all active markets for exact open / close transitions at `nowMs`.
   * Pure clock check every 15s; only fetches quotes when an open/close boundary is crossed.
   */
  async checkSessionTransitions(nowMs = Date.now(), { skipNetwork = false } = {}) {
    if (!this.config.enabled) return [];
    const activeMarkets = this.getActiveMarkets();
    const emitted = [];
    let anyTransition = false;

    for (const [marketId, entry] of activeMarkets.entries()) {
      const { profile, items } = entry;
      if (profile.mode === '24x7') continue;

      const cur = getMarketSessionInfo(profile, nowMs);
      const prev = this.lastMarketPhase.get(marketId);
      if (!prev) {
        this.lastMarketPhase.set(marketId, { phase: cur.phase, tradingDay: cur.tradingDay });
        continue;
      }

      if (prev.phase !== cur.phase || prev.tradingDay !== cur.tradingDay) {
        this.lastMarketPhase.set(marketId, { phase: cur.phase, tradingDay: cur.tradingDay });
        anyTransition = true;

        const zNow = getZonedParts(nowMs, profile.timeZone);
        let nearOpenWindow = false;
        let nearCloseWindow = false;
        if (profile.mode === 'sessions') {
          const firstOpen = profile.sessions[0][0];
          const lastClose = profile.sessions[profile.sessions.length - 1][1];
          nearOpenWindow = zNow.dow >= 1 && zNow.dow <= 5 && zNow.mins >= firstOpen && zNow.mins <= firstOpen + 20;
          nearCloseWindow = zNow.dateKey === prev.tradingDay && zNow.mins >= lastClose && zNow.mins <= lastClose + 20;
        } else if (profile.mode === 'fx24x5') {
          nearOpenWindow = zNow.dow === profile.openDow && zNow.mins >= profile.openMin && zNow.mins <= profile.openMin + 20;
          nearCloseWindow = zNow.dow === profile.closeDow && zNow.mins >= profile.closeMin && zNow.mins <= profile.closeMin + 20;
        }

        const openKey = `${marketId}:${cur.tradingDay}:open`;
        const closeKey = `${marketId}:${prev.tradingDay}:close`;

        // Morning / weekly OPEN bell: closed|weekend -> open (NOT lunch -> open, and within 20 min of bell to avoid stale sleep-wakeup bells)
        if (cur.phase === 'open' && (prev.phase === 'closed' || prev.phase === 'weekend') && nearOpenWindow && !this.emittedBells.has(openKey)) {
          this.emittedBells.add(openKey);
          if (this.config.sessionAlerts) {
            let refreshed = [];
            if (!skipNetwork) {
              refreshed = await this.refreshMarketSymbols(items);
            }
            // If Yahoo confirms every equity ticker in this market is on a public holiday, skip false open bell
            const allHoliday = profile.mode === 'sessions'
              && refreshed.length > 0
              && refreshed.every((q) => q && q.holidayClosed);
            if (allHoliday) {
              this.log(`market-watch holiday skip open bell: ${marketId} (${cur.tradingDay})`);
            } else {
              const alert = this.buildSessionBellAlert('open', profile, items, cur, nowMs);
              emitted.push(alert);
              this.log(`market-watch bell open: ${marketId} (${cur.tradingDay})`);
              try { this.onAlert(alert); } catch (e) { this.log('market-watch onAlert err: ' + ((e && e.message) || e)); }
            }
          }
        }

        // Daily / weekly CLOSE bell: open -> closed|weekend (NOT open -> lunch, and within 20 min of bell)
        if (prev.phase === 'open' && (cur.phase === 'closed' || cur.phase === 'weekend') && nearCloseWindow && !this.emittedBells.has(closeKey)) {
          this.emittedBells.add(closeKey);
          if (this.config.sessionAlerts) {
            const emitCloseBell = async () => {
              let refreshed = [];
              if (!skipNetwork) {
                refreshed = await this.refreshMarketSymbols(items);
              }
              const allHoliday = profile.mode === 'sessions'
                && refreshed.length > 0
                && refreshed.every((q) => q && q.holidayClosed);
              if (allHoliday) {
                this.log(`market-watch holiday skip close bell: ${marketId} (${prev.tradingDay})`);
              } else {
                const alert = this.buildSessionBellAlert('close', profile, items, cur, Date.now());
                emitted.push(alert);
                this.log(`market-watch bell close: ${marketId} (${prev.tradingDay})`);
                try { this.onAlert(alert); } catch (e) { this.log('market-watch onAlert err: ' + ((e && e.message) || e)); }
              }
            };
            // For stock exchanges right at close bell (e.g. TSE 15:30:01), wait 90s so Yahoo settles closing auction price
            const needAuctionSettle = !skipNetwork && profile.mode === 'sessions'
              && zNow.mins <= (profile.sessions[profile.sessions.length - 1][1] + 1);
            if (needAuctionSettle) {
              this.log(`market-watch close bell settle wait 90s: ${marketId} (${prev.tradingDay})`);
              setTimeout(() => { emitCloseBell().catch(() => {}); }, 90 * 1000);
            } else {
              await emitCloseBell();
            }
          }
        }
      }
    }

    if (anyTransition) {
      // Keep emittedBells bounded
      if (this.emittedBells.size > 64) {
        const keep = [...this.emittedBells].slice(-32);
        this.emittedBells = new Set(keep);
      }
      this.reschedule(false);
      try { this.onUpdate(this.getSnapshot()); } catch {}
    }

    return emitted;
  }

  async refreshAll({ emitAlerts = true, forceFresh = false } = {}) {
    if (this.polling) {
      if (this.pollingPromise) {
        try { await this.pollingPromise; } catch {}
      }
      // If caller asked for a manual forceFresh refresh and data is older than 2s or any item failed, run a fresh pass
      if (!forceFresh || (Date.now() - this.lastUpdatedAt < 2000 && this.getSnapshot().items.every((i) => !i.enabled || i.ok))) {
        return this.getSnapshot();
      }
    }
    const active = (this.config.symbols || []).filter((s) => s.enabled !== false);
    if (!active.length) return this.getSnapshot();
    this.polling = true;
    const run = (async () => {
      try {
        const results = await Promise.allSettled(active.map(async (item) => {
          const q = await this.fetchQuoteFn(item.symbol, { forceFresh });
          const analysis = analyzeBars(q.bars, this.config, item.symbol);
          const enriched = { ...q, name: item.name, analysis };
          this.quotes.set(item.symbol, enriched);
          if (emitAlerts && this.config.enabled) {
            const alerts = this.evaluateQuoteAlerts(item, enriched);
            for (const alert of alerts) {
              try { this.onAlert(alert); } catch (e) { this.log('market-watch onAlert err: ' + ((e && e.message) || e)); }
            }
          }
          return enriched;
        }));
        this.lastUpdatedAt = Date.now();
        const failCount = results.filter((r) => r.status === 'rejected').length;
        if (failCount) {
          this.log(`market-watch refresh partial fail=${failCount}/${active.length}`);
        }
        this.reschedule(false);
        const snap = this.getSnapshot();
        try { this.onUpdate(snap); } catch {}
        return snap;
      } finally {
        this.polling = false;
        this.pollingPromise = null;
      }
    })();
    this.pollingPromise = run;
    return await run;
  }

  getSnapshot(nowMs = Date.now()) {
    const items = (this.config.symbols || []).map((item) => {
      const q = this.quotes.get(item.symbol);
      const a = q && q.analysis;
      const session = getMarketSessionInfo(item.symbol, nowMs);
      const isHoliday = Boolean(q && q.holidayClosed && session.isOpen);
      const isTrading = session.isOpen && !isHoliday;
      const phaseLabel = isHoliday ? '节假日休市' : session.label;
      let trendTag = '';
      if (isTrading) {
        if (a && a.flashDirection) {
          trendTag = (a.flashDirection === 'up' ? '急涨 ' : '急跌 ') + formatSignedPct(a.flashPct);
        } else if (a && a.trendDirection) {
          trendTag = (a.trendDirection === 'up' ? '连涨 ' : '连跌 ') + a.trendSpanMin + 'm';
        }
      }
      return {
        symbol: item.symbol,
        name: item.name,
        enabled: item.enabled !== false,
        mutedToday: this.isMutedToday(item.symbol),
        ok: Boolean(q && q.ok),
        price: q ? q.price : null,
        priceText: q ? formatPrice(q.price) : '—',
        prevClose: q ? q.prevClose : null,
        change: q ? q.change : null,
        changePct: q ? q.changePct : null,
        changePctText: q ? formatSignedPct(q.changePct) : '—',
        isTrading,
        marketId: session.marketId,
        marketName: session.marketName,
        marketPhase: isHoliday ? 'holiday' : session.phase,
        marketPhaseLabel: phaseLabel,
        marketHoursText: session.localHoursText,
        nextEventText: session.nextEvent ? session.nextEvent.localText : '',
        currency: q ? q.currency : '',
        source: q ? (q.source || '') : '',
        extSession: q ? (q.extSession || '') : '',
        extPrice: q && q.extPrice != null ? q.extPrice : null,
        extPriceText: q && q.extPrice != null ? formatPrice(q.extPrice) : '',
        extChangePct: q && q.extChangePct != null ? q.extChangePct : null,
        extChangePctText: q && q.extChangePct != null ? formatSignedPct(q.extChangePct) : '',
        quoteTimeMs: q ? (q.quoteTimeMs || q.updatedAt || 0) : 0,
        trendTag,
        updatedAt: q ? q.updatedAt : 0,
      };
    });
    return {
      config: { ...this.config, symbols: this.config.symbols.map((s) => ({ ...s })) },
      items,
      lastUpdatedAt: this.lastUpdatedAt,
    };
  }

  formatBriefText(nowMs = Date.now()) {
    const snap = this.getSnapshot(nowMs);
    const lines = snap.items.filter((i) => i.enabled).map((i) => {
      if (!i.ok) return `• ${i.name}（${i.symbol}）：暂未拉取（${i.marketPhaseLabel}）`;
      const state = i.marketPhaseLabel + (i.nextEventText ? ` · ${i.nextEventText}` : '');
      const extTag = (i.extPrice != null && i.extSession)
        ? `｜${i.extSession === 'post' ? '盘后' : '盘前'} ${i.extPriceText}${i.extChangePct != null ? ' ' + i.extChangePctText : ''}`
        : '';
      const muteTag = i.mutedToday ? ' 🔕' : '';
      const tag = i.trendTag ? ` · ${i.trendTag}` : '';
      return `• ${i.name}：${i.priceText}（${i.changePctText}${extTag}，${state}${tag}）${muteTag}`;
    });
    if (!lines.length) return '尚未配置关注标的。';
    const updatedTag = snap.lastUpdatedAt ? `\n🕒 刷新于 ${formatLocalDateTimeShort(snap.lastUpdatedAt)}` : '';
    return lines.join('\n') + updatedTag;
  }

  hasAnyOpenMarket(nowMs = Date.now()) {
    for (const item of (this.config.symbols || [])) {
      if (item.enabled === false) continue;
      const session = getMarketSessionInfo(item.symbol, nowMs);
      if (session.isOpen) return true;
    }
    return false;
  }

  reschedule(force = false) {
    if (!this.config.enabled) {
      if (this.timer) {
        clearInterval(this.timer);
        this.timer = null;
      }
      this.currentIntervalMin = 0;
      return;
    }
    const anyOpen = this.hasAnyOpenMarket(Date.now());
    const intervalMin = (this.lastUpdatedAt === 0 || anyOpen)
      ? Math.max(1, this.config.pollMinutes)
      : Math.max(20, this.config.pollMinutes * 10);
    if (!force && this.timer && this.currentIntervalMin === intervalMin) return;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.currentIntervalMin = intervalMin;
    this.timer = setInterval(() => {
      // Only emit price-change alerts if at least one market is actually open
      const openNow = this.hasAnyOpenMarket(Date.now());
      this.refreshAll({ emitAlerts: openNow }).catch(() => {});
    }, intervalMin * 60 * 1000);
  }

  start() {
    if (!this.config.enabled) return;
    this.initSessionBaseline(Date.now());
    if (!this.sessionTimer) {
      this.sessionTimer = setInterval(() => {
        if (this.checkingSessions) return;
        this.checkingSessions = true;
        this.checkSessionTransitions(Date.now()).catch(() => {}).finally(() => {
          this.checkingSessions = false;
        });
      }, 15 * 1000);
    }
    setTimeout(() => {
      this.refreshAll({ emitAlerts: false }).then(() => this.reschedule(true)).catch(() => this.reschedule(true));
    }, 6000);
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.sessionTimer) {
      clearInterval(this.sessionTimer);
      this.sessionTimer = null;
    }
    this.currentIntervalMin = 0;
  }
}

function createMarketWatchService(options) {
  return new MarketWatchService(options);
}

module.exports = {
  createMarketWatchService,
  MarketWatchService,
  analyzeBars,
  fetchQuote,
  formatPrice,
  getVisiblePriceDecimals,
  getPriceSensitivityEpsilon,
  hasReportablePriceChange,
  formatSignedPct,
  DEFAULT_CONFIG,
  DEFAULT_SYMBOLS,
  MARKET_PROFILES,
  isFxSymbol,
  classifyMarket,
  getMarketSessionInfo,
  thresholdsForSymbol,
  fetchTencentFallback,
  fetchSinaFallback,
  fetchErApiFxFallback,
  fetchEastMoneyFallback,
  fetchYahooJpFallback,
  fetchStooqFallback,
};
