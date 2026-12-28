/* ===========================================================================
 * 大肥鱼桌宠 —— kabuステーション® 半自动策略顾问与做空风控引擎 (kabu_advisor.js)
 * ---------------------------------------------------------------------------
 * 铁律：advisoryOnly = true（只做行情分析与策略建议，绝不直接调用 /sendorder！）
 *
 * 四大独立策略探针（可逐项开关）：
 *   1) profit_lock    ：现物持仓追踪锁盈 / 硬止损建议
 *   2) vwap_orderbook ：10 档盘口买卖失衡 + VWAP 乖离日内异动建议
 *   3) short_hedge    ：急跌做空 & 反向 ETF 双路线对冲建议（路线A 信用卖空 vs 路线B 买 1571/1357）
 *   4) margin_shield  ：信用建玉止盈/硬止损 + 保証金維持率红线(<40%/35%) + 收盘前平仓提醒
 * =========================================================================== */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

function getJstParts(nowMs = Date.now()) {
  const jst = new Date(nowMs + 9 * 3600 * 1000);
  return {
    dayKey: jst.toISOString().slice(0, 10),
    dow: jst.getUTCDay(), // 0 Sun .. 6 Sat
    hour: jst.getUTCHours(),
    min: jst.getUTCMinutes(),
    hm: jst.getUTCHours() * 100 + jst.getUTCMinutes(),
  };
}

function isTseLiveSession(nowMs = Date.now()) {
  const p = getJstParts(nowMs);
  if (p.dow === 0 || p.dow === 6) return { open: false, label: '周末休市', ...p };
  if (p.hm >= 900 && p.hm <= 1130) return { open: true, label: '東証前場(09:00-11:30)', ...p };
  if (p.hm >= 1230 && p.hm <= 1530) return { open: true, label: '東証後場(12:30-15:30)', ...p };
  if (p.hm > 1130 && p.hm < 1230) return { open: false, label: '東証午休(11:30-12:30)', ...p };
  return { open: false, label: '東証休市时段', ...p };
}

function fmtJpy(n) {
  return '¥' + Math.round(Number(n) || 0).toLocaleString('en-US');
}

function fmtPct(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return '0.00%';
  return (v > 0 ? '+' : '') + v.toFixed(2) + '%';
}

function defaultState() {
  return {
    version: 1,
    advisoryOnly: true, // 永久硬锁：只给建议，必须手动确认
    enabled: true,
    pollSeconds: 60,
    cooldownMinutes: 25,
    strategies: {
      profit_lock: {
        enabled: true,
        takeProfitPct: 6.0,    // 浮盈 >= 6% 上膛提示分批锁盈
        trailDropPct: 1.2,     // 较峰值回撤 >= 1.2% 建议减仓锁盈
        stopLossPct: -3.0,     // 现物浮亏 <= -3% 提示防守/对冲
      },
      vwap_orderbook: {
        enabled: true,
        obRatioHigh: 2.2,      // 买盘总量 / 卖盘总量 >= 2.2
        obRatioLow: 0.45,      // 买盘总量 / 卖盘总量 <= 0.45
        vwapDevPct: 0.65,      // 现价偏离 VWAP >= 0.65%
      },
      short_hedge: {
        enabled: true,
        triggerDropPct: -1.2,  // 日内跌幅 <= -1.2% 触发双路线做空/对冲建议
        defaultStopLossPct: 1.5, // 做空强制硬止损上浮 +1.5%
        hedgeEtf: '1571',      // 反向 ETF 默认 1571 (-1x)，也可切换 1357 (-2x)
        maxSuggestJpy: 70000,  // 单次建议金额参考上限（低于资金笼子 ¥100,000）
      },
      margin_shield: {
        enabled: true,
        keepRateWarn: 40,      // 保証金維持率 < 40% 预警
        keepRateDanger: 35,    // < 35% 紧急报警（远早于追証线）
        shortTakeProfitPct: 2.0,
        shortStopLossPct: -1.5,
        dayTradeCloseHm: 1510, // 15:10 JST 提醒当日平掉一般信用デイトレ仓位
      },
    },
    peakPnlBySymbol: {},       // symbol -> { day, peakPct }
    cooldownByKey: {},         // "strategy:symbol:dir" -> timestamp
    mutedSymbolsToday: {},     // symbol -> dayKey
    adviceCards: [],           // 最近 20 条策略建议卡
    lastScanAt: 0,
    lastScanNote: '',
  };
}

class KabuAdvisorService {
  constructor(options = {}) {
    this.storageFile = options.storageFile || '';
    this.kabuGateway = options.kabuGateway || null;
    this.onAdvice = typeof options.onAdvice === 'function' ? options.onAdvice : () => {};
    this.log = typeof options.log === 'function' ? options.log : () => {};
    this.state = this._load();
    this.timer = null;
    this.scanning = false;
  }

  _load() {
    const def = defaultState();
    try {
      if (this.storageFile && fs.existsSync(this.storageFile)) {
        const raw = JSON.parse(fs.readFileSync(this.storageFile, 'utf8'));
        if (raw && typeof raw === 'object') {
          return {
            ...def,
            ...raw,
            advisoryOnly: true, // 永远强制为只给建议模式
            strategies: {
              profit_lock: { ...def.strategies.profit_lock, ...((raw.strategies && raw.strategies.profit_lock) || {}) },
              vwap_orderbook: { ...def.strategies.vwap_orderbook, ...((raw.strategies && raw.strategies.vwap_orderbook) || {}) },
              short_hedge: { ...def.strategies.short_hedge, ...((raw.strategies && raw.strategies.short_hedge) || {}) },
              margin_shield: { ...def.strategies.margin_shield, ...((raw.strategies && raw.strategies.margin_shield) || {}) },
            },
            peakPnlBySymbol: raw.peakPnlBySymbol && typeof raw.peakPnlBySymbol === 'object' ? raw.peakPnlBySymbol : {},
            cooldownByKey: raw.cooldownByKey && typeof raw.cooldownByKey === 'object' ? raw.cooldownByKey : {},
            mutedSymbolsToday: raw.mutedSymbolsToday && typeof raw.mutedSymbolsToday === 'object' ? raw.mutedSymbolsToday : {},
            adviceCards: Array.isArray(raw.adviceCards) ? raw.adviceCards.slice(0, 20) : [],
          };
        }
      }
    } catch (e) {
      this.log('kabu-advisor load err: ' + ((e && e.message) || e));
    }
    return def;
  }

  _save() {
    if (!this.storageFile) return;
    try {
      fs.mkdirSync(path.dirname(this.storageFile), { recursive: true });
      const tmp = this.storageFile + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2) + '\n', 'utf8');
      fs.renameSync(tmp, this.storageFile);
    } catch (e) {
      this.log('kabu-advisor save err: ' + ((e && e.message) || e));
    }
  }

  getState(nowMs = Date.now()) {
    const session = isTseLiveSession(nowMs);
    return {
      ok: true,
      advisoryOnly: true,
      enabled: Boolean(this.state.enabled),
      session,
      strategies: this.state.strategies,
      cooldownMinutes: this.state.cooldownMinutes,
      lastScanAt: this.state.lastScanAt || 0,
      lastScanNote: this.state.lastScanNote || '',
      adviceCards: (this.state.adviceCards || []).filter((c) => c && !c.dismissed).slice(0, 12),
    };
  }

  updateConfig(patch = {}) {
    if (!patch || typeof patch !== 'object') return this.getState();
    if (typeof patch.enabled === 'boolean') this.state.enabled = patch.enabled;
    if (patch.cooldownMinutes != null) {
      this.state.cooldownMinutes = Math.max(5, Math.min(180, Number(patch.cooldownMinutes) || 25));
    }
    if (patch.strategies && typeof patch.strategies === 'object') {
      for (const k of ['profit_lock', 'vwap_orderbook', 'short_hedge', 'margin_shield']) {
        if (patch.strategies[k] && typeof patch.strategies[k] === 'object') {
          this.state.strategies[k] = { ...this.state.strategies[k], ...patch.strategies[k] };
        }
      }
    }
    this.state.advisoryOnly = true;
    this._save();
    return this.getState();
  }

  dismissAdvice({ id, muteSymbol } = {}) {
    const today = getJstParts().dayKey;
    if (id) {
      for (const c of (this.state.adviceCards || [])) {
        if (c && c.id === id) c.dismissed = true;
      }
    }
    if (muteSymbol) {
      const sym = String(muteSymbol).trim().toUpperCase();
      if (sym) {
        this.state.mutedSymbolsToday[sym] = today;
        for (const c of (this.state.adviceCards || [])) {
          if (c && c.symbol === sym) c.dismissed = true;
        }
      }
    }
    this._save();
    return this.getState();
  }

  _canEmit(dedupKey, symbol, nowMs, bypassCooldown = false) {
    if (bypassCooldown) return true;
    const today = getJstParts(nowMs).dayKey;
    if (symbol && this.state.mutedSymbolsToday[symbol] === today) return false;
    const lastAt = Number(this.state.cooldownByKey[dedupKey] || 0);
    const cdMs = Math.max(5, Number(this.state.cooldownMinutes) || 25) * 60 * 1000;
    return (nowMs - lastAt) >= cdMs;
  }

  _recordCard(card, dedupKey, nowMs) {
    if (dedupKey) this.state.cooldownByKey[dedupKey] = nowMs;
    this.state.adviceCards = [card, ...(this.state.adviceCards || []).filter((x) => x && x.dedupKey !== dedupKey)].slice(0, 20);
  }

  _buildCard({ strategy, severity = 'info', symbol, symbolName = '', title, summary, rationale = [], stopLossPrice = 0, riskNote = '', routes = [], dedupKey = '', isDemo = false, nowMs = Date.now() }) {
    return {
      id: 'adv_' + crypto.randomBytes(4).toString('hex'),
      createdAt: nowMs,
      strategy,
      severity, // info | warn | urgent
      symbol: String(symbol || '').toUpperCase(),
      symbolName,
      title,
      summary,
      rationale,
      stopLossPrice: Number(stopLossPrice) || 0,
      riskNote,
      routes, // [{ key: 'A'|'B', label, tradeAction, symbol, qty, price, orderType, marginTradeType, stopLossPrice, holdId, note }]
      dedupKey,
      isDemo: Boolean(isDemo),
      dismissed: false,
    };
  }

  /**
   * 评估四套只读策略探针（绝不自动下单）
   */
  evaluateDashboard(dash, { nowMs = Date.now(), manual = false, includeDrill = false } = {}) {
    const newCards = [];
    if (!dash || !dash.ok) return newCards;
    const session = isTseLiveSession(nowMs);
    const st = this.state.strategies;
    const quotesBySym = new Map();
    for (const q of (dash.quotes || [])) {
      if (q && q.symbol) quotesBySym.set(String(q.symbol).toUpperCase(), q);
    }

    const cashPositions = Array.isArray(dash.cashPositions) ? dash.cashPositions : (dash.positions || []).filter((p) => p._product !== 'margin');
    const marginPositions = Array.isArray(dash.marginPositions) ? dash.marginPositions : (dash.positions || []).filter((p) => p._product === 'margin');
    const marginPower = Number(dash.summary && dash.summary.marginBuyingPowerJpy) || 0;
    const keepRate = dash.summary && dash.summary.depositKeepRate != null ? Number(dash.summary.depositKeepRate) : null;

    // ── 1) 现物持仓锁盈 & 止损顾问 ──
    if (st.profit_lock && st.profit_lock.enabled) {
      const cfg = st.profit_lock;
      for (const p of cashPositions) {
        const sym = String(p.Symbol || '').toUpperCase();
        const qty = Number(p.LeavesQty || 0);
        const curPx = Number(p.CurrentPrice || 0);
        const pnl = Number(p.ProfitLoss || 0);
        const rate = Number(p.ProfitLossRate || 0);
        if (!sym || qty <= 0 || curPx <= 0) continue;

        const peakRec = this.state.peakPnlBySymbol[sym];
        const peakPct = (peakRec && peakRec.day === session.dayKey) ? Math.max(peakRec.peakPct, rate) : rate;
        this.state.peakPnlBySymbol[sym] = { day: session.dayKey, peakPct };
        const dropFromPeak = peakPct - rate;

        if (rate >= cfg.takeProfitPct || (peakPct >= cfg.takeProfitPct && dropFromPeak >= cfg.trailDropPct)) {
          const key = `profit_lock:${sym}:take`;
          if (this._canEmit(key, sym, nowMs, manual)) {
            const sellQty = Math.max(1, Math.floor(qty / 2));
            const card = this._buildCard({
              strategy: 'profit_lock',
              severity: 'warn',
              symbol: sym,
              symbolName: p.SymbolName || sym,
              title: `💰 锁盈止盈建议 · ${sym}（浮盈 ${fmtPct(rate)}）`,
              summary: `当前持仓 ${qty} 口，现价 ¥${curPx.toLocaleString()}，浮盈 ${fmtJpy(pnl)}（${fmtPct(rate)}），已触及目标锁盈区间（峰值 ${fmtPct(peakPct)}）。`,
              rationale: [
                `建议分批落袋 ${sellQty} 口（保留底仓享受后续趋势）`,
                `或直接用信用卖空 1~${sellQty} 口对冲锁定利润（不卖出原现物）`,
              ],
              stopLossPrice: Math.round(curPx * 0.985),
              riskNote: '纯策略建议，需你手动点击生成草案并二次确认。',
              routes: [
                { key: 'A', label: `现物卖出 ${sellQty} 口锁盈`, tradeAction: 'cash_sell', symbol: sym, qty: sellQty, price: curPx, orderType: 'limit', note: '直接兑现部分盈利' },
                { key: 'B', label: `信用卖空 ${Math.min(sellQty, 2)} 口锁盈对冲`, tradeAction: 'margin_short', symbol: sym, qty: Math.min(sellQty, 2), price: curPx, orderType: 'limit', marginTradeType: 3, stopLossPrice: Math.round(curPx * 1.015), note: '一般信用デイトレ对冲锁盈' },
              ],
              dedupKey: key,
              nowMs,
            });
            this._recordCard(card, key, nowMs);
            newCards.push(card);
          }
        } else if (rate <= cfg.stopLossPct) {
          const key = `profit_lock:${sym}:stop`;
          if (this._canEmit(key, sym, nowMs, manual)) {
            const hedgeQty = Math.max(1, Math.min(2, Math.floor(qty / 3) || 1));
            const card = this._buildCard({
              strategy: 'profit_lock',
              severity: 'urgent',
              symbol: sym,
              symbolName: p.SymbolName || sym,
              title: `🛡️ 持仓防守预警 · ${sym}（浮亏 ${fmtPct(rate)}）`,
              summary: `持仓 ${qty} 口跌破防守阈值 ${fmtPct(cfg.stopLossPct)}（当前浮亏 ${fmtJpy(pnl)}）。`,
              rationale: [`可选择减仓止损，或用反向 ETF / 信用空单对冲下行风险`],
              stopLossPrice: Math.round(curPx * 1.015),
              riskNote: '纯风控提醒，绝不自动砍仓。',
              routes: [
                { key: 'A', label: `信用卖空 ${sym} × ${hedgeQty} 对冲`, tradeAction: 'margin_short', symbol: sym, qty: hedgeQty, price: curPx, orderType: 'limit', marginTradeType: 3, stopLossPrice: Math.round(curPx * 1.015), note: '一般信用空单对冲' },
                { key: 'B', label: `现物减仓 ${hedgeQty} 口`, tradeAction: 'cash_sell', symbol: sym, qty: hedgeQty, price: curPx, orderType: 'limit', note: '降低仓位暴露' },
              ],
              dedupKey: key,
              nowMs,
            });
            this._recordCard(card, key, nowMs);
            newCards.push(card);
          }
        }
      }
    }

    // ── 2) 10 档盘口失衡 + VWAP 乖离顾问 ──
    if (st.vwap_orderbook && st.vwap_orderbook.enabled) {
      const cfg = st.vwap_orderbook;
      for (const q of (dash.quotes || [])) {
        if (!q || !q.symbol || !q.currentPrice) continue;
        const sellVol = (q.sells || []).reduce((a, b) => a + (Number(b.qty) || 0), 0);
        const buyVol = (q.buys || []).reduce((a, b) => a + (Number(b.qty) || 0), 0);
        if (sellVol <= 0 || buyVol <= 0) continue;
        const ratio = buyVol / sellVol;
        const vwapDev = q.vwap > 0 ? ((q.currentPrice - q.vwap) / q.vwap) * 100 : 0;

        if (ratio <= cfg.obRatioLow && vwapDev <= -cfg.vwapDevPct) {
          const key = `vwap_ob:${q.symbol}:bear`;
          if (this._canEmit(key, q.symbol, nowMs, manual)) {
            const sl = Math.round(q.currentPrice * 1.015);
            const card = this._buildCard({
              strategy: 'vwap_orderbook',
              severity: 'warn',
              symbol: q.symbol,
              symbolName: q.name,
              title: `📉 盘口承压走弱 · ${q.symbol}（买/卖盘 ${ratio.toFixed(2)}x）`,
              summary: `现价 ¥${q.currentPrice.toLocaleString()} 低于 VWAP ¥${Math.round(q.vwap).toLocaleString()}（${fmtPct(vwapDev)}），上方卖盘挂单显著压制。`,
              rationale: [
                `10 档挂单对比：买盘 ${buyVol.toLocaleString()} vs 卖盘 ${sellVol.toLocaleString()}`,
                `短线偏向空头动能，可轻仓试空（带硬止损 ¥${sl.toLocaleString()}）或观望`,
              ],
              stopLossPrice: sl,
              riskNote: '做空务必设硬止损；优先选「一般信用デイトレ」避免逆日歩。',
              routes: [
                { key: 'A', label: `信用卖空 ${q.symbol} × 1（デイトレ）`, tradeAction: 'margin_short', symbol: q.symbol, qty: 1, price: q.currentPrice, orderType: 'limit', marginTradeType: 3, stopLossPrice: sl, note: `建议硬止损 ¥${sl.toLocaleString()}` },
                { key: 'B', label: `买反向 ETF 1571 × 10 对冲`, tradeAction: 'cash_buy', symbol: '1571', qty: 10, price: (quotesBySym.get('1571') || {}).currentPrice || 316, orderType: 'limit', note: '无追証/无逆日歩' },
              ],
              dedupKey: key,
              nowMs,
            });
            this._recordCard(card, key, nowMs);
            newCards.push(card);
          }
        } else if (ratio >= cfg.obRatioHigh && vwapDev >= cfg.vwapDevPct) {
          const key = `vwap_ob:${q.symbol}:bull`;
          if (this._canEmit(key, q.symbol, nowMs, manual)) {
            const card = this._buildCard({
              strategy: 'vwap_orderbook',
              severity: 'info',
              symbol: q.symbol,
              symbolName: q.name,
              title: `📈 盘口承接强劲 · ${q.symbol}（买/卖盘 ${ratio.toFixed(2)}x）`,
              summary: `现价 ¥${q.currentPrice.toLocaleString()} 站稳 VWAP 之上（${fmtPct(vwapDev)}），下方买盘挂单强劲。`,
              rationale: [`10 档挂单对比：买盘 ${buyVol.toLocaleString()} vs 卖盘 ${sellVol.toLocaleString()}`],
              stopLossPrice: Math.round(q.currentPrice * 0.985),
              riskNote: '顺势参考建议，请结合大盘节奏手动决策。',
              routes: [
                { key: 'A', label: `现物/信用买进 ${q.symbol} × 1`, tradeAction: 'cash_buy', symbol: q.symbol, qty: 1, price: q.currentPrice, orderType: 'limit', note: '回踩 VWAP 附近低吸更佳' },
              ],
              dedupKey: key,
              nowMs,
            });
            this._recordCard(card, key, nowMs);
            newCards.push(card);
          }
        }
      }
    }

    // ── 3) 急跌做空 & 反向 ETF 双路线对冲顾问 ──
    if (st.short_hedge && st.short_hedge.enabled) {
      const cfg = st.short_hedge;
      const q1346 = quotesBySym.get('1346');
      const qInv = quotesBySym.get(cfg.hedgeEtf || '1571') || quotesBySym.get('1571') || quotesBySym.get('1357');
      if (q1346 && q1346.currentPrice > 0 && q1346.changePct <= cfg.triggerDropPct) {
        const key = `short_hedge:1346:drop`;
        if (this._canEmit(key, '1346', nowMs, manual)) {
          const sl = Math.round(q1346.currentPrice * (1 + (cfg.defaultStopLossPct || 1.5) / 100));
          const invCode = qInv ? qInv.symbol : '1571';
          const invPx = qInv && qInv.currentPrice > 0 ? qInv.currentPrice : 316;
          const invQty = Math.max(1, Math.min(20, Math.floor(Math.min(cfg.maxSuggestJpy || 70000, 15000) / invPx)));
          const card = this._buildCard({
            strategy: 'short_hedge',
            severity: 'warn',
            symbol: '1346',
            symbolName: q1346.name,
            title: `🔻 急跌做空 / 双路线对冲建议 · 1346（${fmtPct(q1346.changePct)}）`,
            summary: `1346 日内下跌 ${fmtPct(q1346.changePct)}（现价 ¥${q1346.currentPrice.toLocaleString()}），可二选一手动对冲现有多头或试空：`,
            rationale: [
              `路线 A（真·信用卖空 1346 × 1 口）：占信用余力约 ${fmtJpy(q1346.currentPrice)}（当前可用 ${fmtJpy(marginPower)}），强制建议硬止损 ¥${sl.toLocaleString()}（+${cfg.defaultStopLossPct}%）`,
              `路线 B（买反向 ETF ${invCode} × ${invQty} 口）：约 ${fmtJpy(invPx * invQty)}，最大亏损锁死本金，零追証/零逆日歩`,
            ],
            stopLossPrice: sl,
            riskNote: '空单建议默认配「一般信用デイトレ」防逆日歩；绝不自动下单。',
            routes: [
              { key: 'A', label: `路线A：信用卖空 1346 × 1（止损 ¥${sl.toLocaleString()}）`, tradeAction: 'margin_short', symbol: '1346', qty: 1, price: q1346.currentPrice, orderType: 'limit', marginTradeType: 3, stopLossPrice: sl, note: '一般信用デイトレ · 当日平仓免逆日歩' },
              { key: 'B', label: `路线B：买反向 ETF ${invCode} × ${invQty}`, tradeAction: 'cash_buy', symbol: invCode, qty: invQty, price: invPx, orderType: 'limit', note: '无追証 / 可安心过夜对冲' },
            ],
            dedupKey: key,
            nowMs,
          });
          this._recordCard(card, key, nowMs);
          newCards.push(card);
        }
      }
    }

    // ── 4) 信用建玉止盈/硬止损 & 維持率红线护盾 ──
    if (st.margin_shield && st.margin_shield.enabled) {
      const cfg = st.margin_shield;
      if (keepRate != null && keepRate > 0 && keepRate < cfg.keepRateWarn) {
        const urgent = keepRate < cfg.keepRateDanger;
        const key = `margin_shield:keeprate:${urgent ? 'danger' : 'warn'}`;
        if (this._canEmit(key, 'MARGIN', nowMs, manual)) {
          const card = this._buildCard({
            strategy: 'margin_shield',
            severity: urgent ? 'urgent' : 'warn',
            symbol: 'MARGIN',
            symbolName: '信用口座維持率',
            title: `${urgent ? '🚨 紧急' : '⚠️ 预警'} 保証金維持率降至 ${keepRate.toFixed(1)}%`,
            summary: `当前信用維持率 ${keepRate.toFixed(1)}%（预警线 ${cfg.keepRateWarn}% / 红线 ${cfg.keepRateDanger}%），请立即评估减仓或补保证金防止追証！`,
            rationale: ['请在下方信用建玉清单中点击「生成返済平仓草案」手动降杠杆'],
            riskNote: '券商追証线通常在 20%–30%，建议尽早手动降仓。',
            routes: [],
            dedupKey: key,
            nowMs,
          });
          this._recordCard(card, key, nowMs);
          newCards.push(card);
        }
      }

      for (const mp of marginPositions) {
        const sym = String(mp.Symbol || '').toUpperCase();
        const isShort = String(mp.Side) === '1';
        const qty = Number(mp.LeavesQty || 0);
        const curPx = Number(mp.CurrentPrice || 0);
        const rate = Number(mp.ProfitLossRate || 0);
        const pnl = Number(mp.ProfitLoss || 0);
        const holdId = String(mp.HoldID || mp.ExecutionID || '');
        if (!sym || qty <= 0) continue;

        const closeAction = isShort ? 'margin_cover' : 'margin_close_long';
        const closeVerb = isShort ? '信用返済買(平空)' : '信用返済売(平多)';
        const isNearClose = session.open && session.hm >= (cfg.dayTradeCloseHm || 1510) && Number(mp.MarginTradeType) === 3;

        if (rate <= cfg.shortStopLossPct || rate >= cfg.shortTakeProfitPct || isNearClose) {
          const reasonTag = rate <= cfg.shortStopLossPct ? '硬止损' : (isNearClose ? '收盘前平仓' : '止盈');
          const key = `margin_shield:${sym}:${holdId || 'any'}:${reasonTag}`;
          if (this._canEmit(key, sym, nowMs, manual)) {
            const card = this._buildCard({
              strategy: 'margin_shield',
              severity: rate <= cfg.shortStopLossPct ? 'urgent' : 'warn',
              symbol: sym,
              symbolName: mp.SymbolName || sym,
              title: `🛡️ 信用${isShort ? '空单' : '多单'}${reasonTag}建议 · ${sym}（${fmtPct(rate)}）`,
              summary: `${isShort ? '売建(空仓)' : '買建(多仓)'} ${qty} 口，浮盈亏 ${fmtJpy(pnl)}（${fmtPct(rate)}），建议手动执行 ${closeVerb}。`,
              rationale: [
                isNearClose ? '一般信用デイトレ需在 15:30 收盘前自行平仓，避免券商强制反手结算' : `触发 ${reasonTag} 阈值（止盈 +${cfg.shortTakeProfitPct}% / 硬止损 ${cfg.shortStopLossPct}%）`,
              ],
              riskNote: '点击按钮仅生成 3 分钟确认草案，绝不自动平仓。',
              routes: [
                { key: 'A', label: `${closeVerb} ${sym} × ${qty}（成行）`, tradeAction: closeAction, symbol: sym, qty, price: curPx, orderType: 'market', marginTradeType: Number(mp.MarginTradeType) || 3, holdId, note: holdId ? `绑定建玉 ${holdId}` : '按时间优先平仓' },
              ],
              dedupKey: key,
              nowMs,
            });
            this._recordCard(card, key, nowMs);
            newCards.push(card);
          }
        }
      }
    }

    // ── 5) 手动体检/演练模式：休市或当前无异动时生成 1 张基于真实持仓与 10 档盘口的实战演练参考卡 ──
    if (includeDrill && newCards.length === 0) {
      const q1346 = quotesBySym.get('1346');
      const q1571 = quotesBySym.get('1571');
      const pos1346 = cashPositions.find((p) => String(p.Symbol) === '1346');
      if (q1346 && q1346.currentPrice > 0) {
        const px = q1346.currentPrice;
        const sl = Math.round(px * 1.015);
        const invPx = (q1571 && q1571.currentPrice) || 316;
        const sellVol = (q1346.sells || []).reduce((a, b) => a + (Number(b.qty) || 0), 0);
        const buyVol = (q1346.buys || []).reduce((a, b) => a + (Number(b.qty) || 0), 0);
        const ratioTxt = sellVol > 0 ? `${(buyVol / sellVol).toFixed(2)}x` : '—';
        const pnlLine = pos1346
          ? `实盘持有 1346 × ${pos1346.LeavesQty} 口，当前浮盈 ${fmtJpy(pos1346.ProfitLoss)}（${fmtPct(pos1346.ProfitLossRate)}），距 6% 锁盈上膛仅差 ${Math.max(0, 6 - Number(pos1346.ProfitLossRate || 0)).toFixed(2)}%。`
          : `1346 现价 ¥${px.toLocaleString()}（昨收 ${fmtPct(q1346.changePct)}）。`;
        const card = this._buildCard({
          strategy: 'short_hedge',
          severity: 'info',
          symbol: '1346',
          symbolName: q1346.name,
          title: `🧪 实盘体检 & 做空对冲演练卡 · 1346（${session.label}）`,
          summary: `${pnlLine} 信用新建余力 ${fmtJpy(marginPower)}，10 档买/卖盘比 ${ratioTxt}。`,
          rationale: [
            `演练路线 A（信用新規売 · 做空 1346 × 1 口）：建议硬止损 ¥${sl.toLocaleString()}（+1.5%），一般信用デイトレ当日免逆日歩`,
            `演练路线 B（买反向 ETF 1571 × 10 口对冲）：约 ${fmtJpy(invPx * 10)}，零追証、零逆日歩`,
            `💡 现在即可点下方「生成検証草案(18081)」零资金风险试玩二次确认流程！`,
          ],
          stopLossPrice: sl,
          riskNote: '此为基于你真实 18080 持仓与盘口生成的体检演练卡，绝不会自动下单。',
          routes: [
            { key: 'A', label: `路线A：信用卖空 1346 × 1（止损 ¥${sl.toLocaleString()}）`, tradeAction: 'margin_short', symbol: '1346', qty: 1, price: px, orderType: 'limit', marginTradeType: 3, stopLossPrice: sl, note: '一般信用デイトレ · 建议先在検証 18081 演练' },
            { key: 'B', label: `路线B：买反向 ETF 1571 × 10`, tradeAction: 'cash_buy', symbol: '1571', qty: 10, price: invPx, orderType: 'limit', note: '无追証 / 现物对冲演练' },
          ],
          dedupKey: 'drill:1346',
          isDemo: true,
          nowMs,
        });
        this._recordCard(card, 'drill:1346', nowMs);
        newCards.push(card);
      }
    }

    this.state.lastScanAt = nowMs;
    this.state.lastScanNote = `${session.label} · 扫描 ${(dash.quotes || []).length} 只标的 / ${cashPositions.length} 现物 / ${marginPositions.length} 信用 · 产出 ${newCards.length} 条建议`;
    this._save();
    return newCards;
  }

  async runScan({ env = 'live', manual = false, includeDrill = false } = {}) {
    if (!this.kabuGateway) return { ok: false, error: 'kabu-gateway-unavailable' };
    if (this.scanning) return { ok: false, error: 'scan-in-progress' };
    const nowMs = Date.now();
    const session = isTseLiveSession(nowMs);
    if (!manual && (!this.state.enabled || !session.open)) {
      return { ok: true, skipped: true, reason: !this.state.enabled ? 'disabled' : session.label };
    }
    this.scanning = true;
    try {
      const dash = await this.kabuGateway.fetchDashboard(env);
      if (!dash || !dash.ok) {
        return { ok: false, error: (dash && dash.error) || '无法拉取 kabu 实时数据', state: this.getState(nowMs) };
      }
      const newCards = this.evaluateDashboard(dash, { nowMs, manual, includeDrill: manual || includeDrill });
      if (!manual && newCards.length) {
        for (const c of newCards) {
          try { await this.onAdvice(c, dash); } catch (e) { this.log('kabu-advisor onAdvice err: ' + ((e && e.message) || e)); }
        }
      }
      return {
        ok: true,
        newCards,
        session,
        marginSummary: {
          marginBuyingPowerJpy: dash.summary.marginBuyingPowerJpy,
          depositKeepRate: dash.summary.depositKeepRate,
          marginPositionCount: dash.summary.marginPositionCount,
        },
        state: this.getState(nowMs),
      };
    } finally {
      this.scanning = false;
    }
  }

  /**
   * 仅当用户手动点击「生成草案」后调用：创建 3 分钟二次确认草案（仍绝不直接发单！）
   */
  createDraftFromAdvice({ adviceId, routeKey = 'A', env = 'sim' } = {}) {
    if (!this.kabuGateway) return { ok: false, error: 'kabu-gateway-unavailable' };
    const card = (this.state.adviceCards || []).find((c) => c && c.id === adviceId);
    if (!card) return { ok: false, error: '该策略建议卡已过期或不存在，请先点击「立即体检」刷新' };
    const route = (card.routes || []).find((r) => String(r.key).toUpperCase() === String(routeKey || 'A').toUpperCase()) || (card.routes || [])[0];
    if (!route) return { ok: false, error: '该提示卡无对应下单方案' };
    const res = this.kabuGateway.createOrderProposal({
      env: env === 'live' ? 'live' : 'sim',
      symbol: route.symbol,
      tradeAction: route.tradeAction,
      qty: route.qty,
      price: route.price,
      orderType: route.orderType || 'limit',
      marginTradeType: route.marginTradeType || 3,
      holdId: route.holdId || '',
      stopLossPrice: route.stopLossPrice || card.stopLossPrice || 0,
      reason: `advisor:${card.strategy}:${route.key}`,
    });
    return { ...res, card, route, proposals: this.kabuGateway.getPendingProposals() };
  }

  formatAdviceTelegramText(card) {
    if (!card) return '';
    const lines = [
      `🎯 **kabu 策略顾问建议（仅建议 · 需手动确认）**`,
      `**${card.title}**`,
      card.summary,
    ];
    if (Array.isArray(card.rationale) && card.rationale.length) {
      lines.push('');
      for (const r of card.rationale) lines.push(`• ${r}`);
    }
    if (card.stopLossPrice > 0) {
      lines.push(`\n🛑 建议硬止损参考价：¥${Math.round(card.stopLossPrice).toLocaleString('en-US')}`);
    }
    if (card.riskNote) lines.push(`ℹ️ ${card.riskNote}`);
    return lines.join('\n');
  }

  buildAdviceTelegramMarkup(card) {
    if (!card) return undefined;
    const rows = [];
    for (const r of (card.routes || []).slice(0, 2)) {
      rows.push([
        { text: `🧪 検証草案·${r.key} (${r.symbol})`, callback_data: `kabuadv:draft:${card.id}:${r.key}:sim` },
        { text: `⚡ 实盘草案·${r.key}`, callback_data: `kabuadv:draft:${card.id}:${r.key}:live` },
      ]);
    }
    rows.push([
      { text: '🔕 今日忽略此标的', callback_data: `kabuadv:mute:${card.id}:${card.symbol}` },
      { text: '🔄 重新扫描', callback_data: 'kabuadv:scan' },
    ]);
    return { inline_keyboard: rows };
  }

  start() {
    if (this.timer) return;
    const ms = Math.max(30, Number(this.state.pollSeconds) || 60) * 1000;
    this.timer = setInterval(() => {
      this.runScan({ env: 'live', manual: false }).catch((e) => this.log('kabu-advisor tick err: ' + ((e && e.message) || e)));
    }, ms);
    if (this.timer && typeof this.timer.unref === 'function') this.timer.unref();
    this.log('kabu-advisor started (advisoryOnly=true, TSE session gated)');
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}

function createKabuAdvisor(options) {
  return new KabuAdvisorService(options);
}

module.exports = {
  createKabuAdvisor,
  KabuAdvisorService,
  isTseLiveSession,
};
