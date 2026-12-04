/* ===========================================================================
 * 大肥鱼桌宠（DSH 自用版专属）—— 全球指数/股票行情监控与异动推送引擎
 * ---------------------------------------------------------------------------
 * 1. 数据源：Yahoo Finance v8 Chart JSON (2m 分时，免费免 Key，全球指数/日股/美股/外汇通用)
 *    + Stooq 轻量 CSV 兜底；
 * 2. 异动检测：日内阶梯大幅涨跌 + 短时急涨急跌 + 持续单边涨跌（默认 10~15 分钟敏感窗口）；
 * 3. 所有阈值、轮询间隔、涨跌配色与自选标的均支持在设置页随时调节；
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
  colorScheme: 'cn-jp', // 'cn-jp' 红涨绿跌 | 'intl' 绿涨红跌
  pollMinutes: 2,
  dailyPct: 1.5,
  flashPct: 0.8,
  flashMinutes: 10,
  trendMinutes: 12,
  trendPct: 0.5,
  fxDailyPct: 0.45,
  fxFlashPct: 0.22,
  fxTrendPct: 0.15,
  cooldownMinutes: 25,
  symbols: DEFAULT_SYMBOLS,
});

function isFxSymbol(symbol) {
  return /=X$/i.test(String(symbol || '').trim());
}

function thresholdsForSymbol(symbol, cfg) {
  if (isFxSymbol(symbol)) {
    return {
      isFx: true,
      dailyPct: clampNum(cfg.fxDailyPct, 0.05, 5, DEFAULT_CONFIG.fxDailyPct, 2),
      flashPct: clampNum(cfg.fxFlashPct, 0.03, 3, DEFAULT_CONFIG.fxFlashPct, 2),
      trendPct: clampNum(cfg.fxTrendPct, 0.03, 3, DEFAULT_CONFIG.fxTrendPct, 2),
      hysteresis: 0.06,
    };
  }
  return {
    isFx: false,
    dailyPct: cfg.dailyPct,
    flashPct: cfg.flashPct,
    trendPct: cfg.trendPct,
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
    colorScheme: src.colorScheme === 'intl' ? 'intl' : 'cn-jp',
    pollMinutes: Math.round(clampNum(src.pollMinutes, 1, 30, DEFAULT_CONFIG.pollMinutes, 0)),
    dailyPct: clampNum(src.dailyPct, 0.3, 15, DEFAULT_CONFIG.dailyPct, 2),
    flashPct: clampNum(src.flashPct, 0.2, 10, DEFAULT_CONFIG.flashPct, 2),
    flashMinutes: Math.round(clampNum(src.flashMinutes, 4, 30, DEFAULT_CONFIG.flashMinutes, 0)),
    trendMinutes: Math.round(clampNum(src.trendMinutes, 6, 30, DEFAULT_CONFIG.trendMinutes, 0)),
    trendPct: clampNum(src.trendPct, 0.15, 10, DEFAULT_CONFIG.trendPct, 2),
    fxDailyPct: clampNum(src.fxDailyPct, 0.05, 5, DEFAULT_CONFIG.fxDailyPct, 2),
    fxFlashPct: clampNum(src.fxFlashPct, 0.03, 3, DEFAULT_CONFIG.fxFlashPct, 2),
    fxTrendPct: clampNum(src.fxTrendPct, 0.03, 3, DEFAULT_CONFIG.fxTrendPct, 2),
    cooldownMinutes: Math.round(clampNum(src.cooldownMinutes, 5, 180, DEFAULT_CONFIG.cooldownMinutes, 0)),
    symbols,
  };
}

function todayKey(nowMs = Date.now()) {
  const d = new Date(nowMs);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function formatPrice(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return '—';
  if (Math.abs(n) >= 1000) return n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (Math.abs(n) >= 10) return n.toFixed(2);
  if (Math.abs(n) >= 1) return n.toFixed(3);
  return n.toFixed(4);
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

async function fetchYahooChart(symbol) {
  let lastErr = null;
  for (const host of YAHOO_HOSTS) {
    const url = `https://${host}/v8/finance/chart/${encodeURIComponent(symbol)}?interval=2m&range=1d`;
    try {
      const res = await fetch(url, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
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
        const c = closes[i];
        if (typeof c === 'number' && Number.isFinite(c) && c > 0) {
          bars.push({ t: Number(timestamps[i]) * 1000, c });
        }
      }
      const price = Number.isFinite(Number(meta.regularMarketPrice))
        ? Number(meta.regularMarketPrice)
        : (bars.length ? bars[bars.length - 1].c : NaN);
      const prevClose = Number.isFinite(Number(meta.chartPreviousClose))
        ? Number(meta.chartPreviousClose)
        : (Number.isFinite(Number(meta.previousClose)) ? Number(meta.previousClose) : (bars.length ? bars[0].c : NaN));
      if (!Number.isFinite(price)) {
        throw new Error('empty-price');
      }
      const change = Number.isFinite(prevClose) ? (price - prevClose) : 0;
      const changePct = (Number.isFinite(prevClose) && prevClose > 0) ? (change / prevClose) * 100 : 0;
      const nowSec = Math.floor(Date.now() / 1000);
      const reg = meta.currentTradingPeriod && meta.currentTradingPeriod.regular;
      const inRegWindow = Boolean(reg && nowSec >= Number(reg.start) && nowSec <= Number(reg.end));
      const lastBarAgeMs = bars.length ? (Date.now() - bars[bars.length - 1].t) : Infinity;
      const isTrading = inRegWindow || lastBarAgeMs <= 20 * 60 * 1000;
      return {
        ok: true,
        source: 'yahoo',
        symbol,
        price,
        prevClose: Number.isFinite(prevClose) ? prevClose : price,
        change,
        changePct,
        currency: String(meta.currency || ''),
        exchange: String(meta.exchangeName || ''),
        isTrading,
        updatedAt: Date.now(),
        lastBarAt: bars.length ? bars[bars.length - 1].t : Date.now(),
        bars: bars.slice(-120),
      };
    } catch (err) {
      lastErr = err;
      if (err && err.notFound) break;
    }
  }
  throw lastErr || new Error('yahoo-fetch-failed');
}

async function fetchStooqFallback(symbol) {
  const s = mapSymbolToStooq(symbol);
  const url = `https://stooq.com/q/l/?s=${encodeURIComponent(s)}&f=sd2t2ohlcv&h&e=csv`;
  const res = await fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0', Referer: 'https://quote.eastmoney.com/' },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error('stooq HTTP ' + res.status);
  const text = await res.text();
  const lines = text.trim().split(/\r?\n/);
  if (lines.length < 2) throw new Error('stooq-empty');
  const cols = lines[1].split(',');
  const open = Number(cols[3]);
  const close = Number(cols[6]);
  if (!Number.isFinite(close) || close <= 0) throw new Error('stooq-no-data');
  const base = (Number.isFinite(open) && open > 0) ? open : close;
  const change = close - base;
  const changePct = base > 0 ? (change / base) * 100 : 0;
  return {
    ok: true,
    source: 'stooq',
    symbol,
    price: close,
    prevClose: base,
    change,
    changePct,
    currency: '',
    exchange: 'stooq',
    isTrading: true,
    updatedAt: Date.now(),
    lastBarAt: Date.now(),
    bars: [{ t: Date.now(), c: close }],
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
    'JPYCNY=X': { secid: '120.JPYCNYC', scaleDiv: 100 }, // 100日元人民币中间价 ÷ 100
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
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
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
    const tr = await fetch(tUrl, { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(6000) });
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
  if (!bars.length) bars = [{ t: Date.now(), c: price }];
  const lastBarAgeMs = Date.now() - bars[bars.length - 1].t;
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
    isTrading: lastBarAgeMs <= 25 * 60 * 1000,
    updatedAt: Date.now(),
    lastBarAt: bars[bars.length - 1].t,
    bars: bars.slice(-120),
  };
}

async function fetchQuote(symbol) {
  try {
    return await fetchYahooChart(symbol);
  } catch (yahooErr) {
    if (yahooErr && yahooErr.notFound) throw yahooErr;
    try {
      return await fetchEastMoneyFallback(symbol);
    } catch {
      try {
        return await fetchStooqFallback(symbol);
      } catch {
        throw yahooErr;
      }
    }
  }
}

/**
 * Pure detector for unit testing & live evaluation.
 * Returns { flashMove, trendMove } analytics + triggered alerts list.
 */
function analyzeBars(bars, cfg, symbol = '') {
  const th = symbol ? thresholdsForSymbol(symbol, cfg) : { flashPct: cfg.flashPct, trendPct: cfg.trendPct };
  const list = Array.isArray(bars) ? bars : [];
  if (list.length < 2) {
    return { flashPct: 0, flashDirection: null, trendPct: 0, trendDirection: null, trendBars: 0, trendSpanMin: 0 };
  }
  const latest = list[list.length - 1];
  const flashWinMs = (cfg.flashMinutes || 10) * 60 * 1000;
  const trendWinMs = (cfg.trendMinutes || 12) * 60 * 1000;

  // 1. Short-term flash move within flashMinutes
  let refFlash = list[0];
  for (let i = list.length - 2; i >= 0; i--) {
    refFlash = list[i];
    if (latest.t - list[i].t >= flashWinMs) break;
  }
  const flashSpanMin = Math.max(1, Math.round((latest.t - refFlash.t) / 60000));
  const flashPct = refFlash.c > 0 ? ((latest.c - refFlash.c) / refFlash.c) * 100 : 0;
  const flashDirection = Math.abs(flashPct) >= th.flashPct
    ? (flashPct > 0 ? 'up' : 'down')
    : null;

  // 2. Sustained directional move over trendMinutes (default 10~15 min, sensitive)
  const trendSlice = list.filter((b) => latest.t - b.t <= trendWinMs + 60000);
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

  return {
    flashPct,
    flashSpanMin,
    flashDirection,
    trendPct,
    trendSpanMin,
    trendDirection,
    trendBars: trendSlice.length,
  };
}

class MarketWatchService {
  constructor(options = {}) {
    this.storageFile = String(options.storageFile || '').trim();
    this.log = typeof options.log === 'function' ? options.log : () => {};
    this.onAlert = typeof options.onAlert === 'function' ? options.onAlert : () => {};
    this.onUpdate = typeof options.onUpdate === 'function' ? options.onUpdate : () => {};
    this.config = this.loadConfig();
    this.quotes = new Map(); // symbol -> quote + analytics
    this.stateBySymbol = new Map(); // symbol -> { day, dailyTier, lastFlashAt, lastTrendAt, mutedDay }
    this.timer = null;
    this.polling = false;
    this.lastUpdatedAt = 0;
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
    this.reschedule();
    return this.getSnapshot();
  }

  getSymbolState(symbol, nowMs = Date.now()) {
    const day = todayKey(nowMs);
    let st = this.stateBySymbol.get(symbol);
    if (!st || st.day !== day) {
      st = {
        day,
        dailyTier: 0,
        lastFlashAt: 0,
        lastTrendAt: 0,
        mutedDay: st && st.mutedDay === day ? day : '',
      };
      this.stateBySymbol.set(symbol, st);
    }
    return st;
  }

  muteSymbolToday(symbol) {
    const sym = String(symbol || '').trim().toUpperCase();
    if (!sym) return false;
    const st = this.getSymbolState(sym);
    st.mutedDay = todayKey();
    this.log('market-watch muted today: ' + sym);
    return true;
  }

  isMutedToday(symbol) {
    const st = this.stateBySymbol.get(String(symbol || '').trim().toUpperCase());
    return Boolean(st && st.mutedDay === todayKey());
  }

  async verifySymbol(rawSymbol) {
    const symbol = String(rawSymbol || '').trim().toUpperCase();
    if (!symbol) {
      return { ok: false, errorCode: 'ERR_FIELD_EMPTY', error: '请先输入股票或指数代码（如 ^N225、1306.T、USDJPY=X）' };
    }
    try {
      const q = await fetchQuote(symbol);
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
    if (!quote.isTrading) return alerts;
    const st = this.getSymbolState(item.symbol, nowMs);
    if (st.mutedDay === st.day) return alerts;

    const cooldownMs = Math.max(5, this.config.cooldownMinutes) * 60 * 1000;
    const pct = Number(quote.changePct) || 0;
    const absPct = Math.abs(pct);
    const th = thresholdsForSymbol(item.symbol, this.config);
    const tierStep = th.dailyPct;
    const hysteresis = th.hysteresis;

    // 1. Daily big-move ladder (+1/-1 at dailyPct, +2/-2 at 2*dailyPct, +3/-3 at 3*dailyPct)
    let tier = 0;
    if (absPct >= tierStep * 3) tier = 3;
    else if (absPct >= tierStep * 2) tier = 2;
    else if (absPct >= tierStep) tier = 1;
    const signedTier = pct >= 0 ? tier : -tier;

    const crossedNewTier = signedTier !== 0 && (
      Math.sign(signedTier) !== Math.sign(st.dailyTier)
      || (Math.abs(signedTier) > Math.abs(st.dailyTier) && absPct >= tierStep * Math.abs(signedTier))
    );
    if (crossedNewTier) {
      st.dailyTier = signedTier;
      const isUp = signedTier > 0;
      const severe = Math.abs(signedTier) >= 2;
      const verb = isUp ? (severe ? '大幅拉升' : '明显上涨') : (severe ? '大幅下挫' : '明显下跌');
      const arrow = isUp ? '📈' : '📉';
      alerts.push({
        kind: 'daily',
        symbol: item.symbol,
        name: item.name,
        direction: isUp ? 'up' : 'down',
        severe,
        tier: signedTier,
        price: quote.price,
        changePct: pct,
        chatLine: `${item.name} 今日${verb}啦，现在 ${formatPrice(quote.price)}（${formatSignedPct(pct)}），要不要瞄一眼？`,
        pushTitle: `${arrow} ${item.name} 今日${verb} ${formatSignedPct(pct)}`,
        pushBody: `最新 ${formatPrice(quote.price)}（较昨收 ${formatSignedPct(pct)}，触发 ${Math.abs(signedTier)} 档阈值 ±${(tierStep * Math.abs(signedTier)).toFixed(1)}%）`,
      });
    } else if (st.dailyTier !== 0 && absPct < Math.max(0.2, tierStep - hysteresis)) {
      // Price returned cleanly near flat: allow fresh re-trigger later
      st.dailyTier = 0;
    }

    const analysis = quote.analysis || analyzeBars(quote.bars, this.config, item.symbol);

    // 2. Short-term flash move (within flashMinutes, default 10 min)
    if (analysis.flashDirection && (nowMs - st.lastFlashAt >= cooldownMs)) {
      st.lastFlashAt = nowMs;
      const isUp = analysis.flashDirection === 'up';
      const severe = Math.abs(analysis.flashPct) >= th.flashPct * 1.6;
      const verb = isUp ? '短时急涨' : '短时急跌';
      const arrow = isUp ? '🚀' : '⚡';
      alerts.push({
        kind: 'flash',
        symbol: item.symbol,
        name: item.name,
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
    }

    // 3. Sustained continuous trend (default 12 min / 10~15 min sensitive window)
    if (analysis.trendDirection && !alerts.some((a) => a.kind === 'flash') && (nowMs - st.lastTrendAt >= cooldownMs)) {
      st.lastTrendAt = nowMs;
      const isUp = analysis.trendDirection === 'up';
      const verb = isUp ? '持续走高' : '持续走低';
      const arrow = isUp ? '📈' : '📉';
      alerts.push({
        kind: 'trend',
        symbol: item.symbol,
        name: item.name,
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
    }

    return alerts;
  }

  async refreshAll({ emitAlerts = true } = {}) {
    if (this.polling) return this.getSnapshot();
    const active = (this.config.symbols || []).filter((s) => s.enabled !== false);
    if (!active.length) return this.getSnapshot();
    this.polling = true;
    try {
      const results = await Promise.allSettled(active.map(async (item) => {
        const q = await fetchQuote(item.symbol);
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
      const snap = this.getSnapshot();
      try { this.onUpdate(snap); } catch {}
      return snap;
    } finally {
      this.polling = false;
    }
  }

  getSnapshot() {
    const items = (this.config.symbols || []).map((item) => {
      const q = this.quotes.get(item.symbol);
      const a = q && q.analysis;
      let trendTag = '';
      if (a && a.flashDirection) {
        trendTag = (a.flashDirection === 'up' ? '急涨 ' : '急跌 ') + formatSignedPct(a.flashPct);
      } else if (a && a.trendDirection) {
        trendTag = (a.trendDirection === 'up' ? '连涨 ' : '连跌 ') + a.trendSpanMin + 'm';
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
        isTrading: Boolean(q && q.isTrading),
        currency: q ? q.currency : '',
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

  formatBriefText() {
    const snap = this.getSnapshot();
    const lines = snap.items.filter((i) => i.enabled).map((i) => {
      if (!i.ok) return `• ${i.name}（${i.symbol}）：暂未拉取`;
      const state = i.isTrading ? '盘中' : '休市';
      const tag = i.trendTag ? ` · ${i.trendTag}` : '';
      return `• ${i.name}：${i.priceText}（${i.changePctText}，${state}${tag}）`;
    });
    return lines.length ? lines.join('\n') : '尚未配置关注标的。';
  }

  reschedule() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (!this.config.enabled) return;
    const anyTrading = [...this.quotes.values()].some((q) => q && q.isTrading);
    const intervalMin = (this.lastUpdatedAt === 0 || anyTrading)
      ? Math.max(1, this.config.pollMinutes)
      : Math.max(15, this.config.pollMinutes * 5);
    this.timer = setInterval(() => {
      this.refreshAll({ emitAlerts: true }).catch(() => {});
    }, intervalMin * 60 * 1000);
  }

  start() {
    if (!this.config.enabled) return;
    setTimeout(() => {
      this.refreshAll({ emitAlerts: false }).then(() => this.reschedule()).catch(() => this.reschedule());
    }, 6000);
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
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
  formatSignedPct,
  DEFAULT_CONFIG,
  DEFAULT_SYMBOLS,
  isFxSymbol,
  thresholdsForSymbol,
  fetchEastMoneyFallback,
};
