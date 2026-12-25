/* ===========================================================================
 * 大肥鱼桌宠（自用版专属）—— 持仓购入记录与实时收益计算引擎
 * ---------------------------------------------------------------------------
 * 1. 持久化存储于 %APPDATA%\fishpet\user-accounts\portfolio.json；
 * 2. 支持自然语言与命令记录买入/卖出（如「记录 mx225 1口59480购入10口」）、
 *    分批加仓加权平均成本、部分卖出已实现盈亏、实时浮动盈亏与收益率、
 *    持有天数，以及联动 JPYCNY=X 汇率自动折算人民币参考；
 * 3. 与 market_watch.js 联动，直接复用自选行情别称映射与实时报价。
 * =========================================================================== */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const KNOWN_SYMBOL_ALIASES = Object.freeze({
  mx225: { symbol: '1346.T', name: 'MX225', currency: 'JPY', unit: '口' },
  '1346': { symbol: '1346.T', name: 'MX225', currency: 'JPY', unit: '口' },
  '1346.t': { symbol: '1346.T', name: 'MX225', currency: 'JPY', unit: '口' },
  gx225: { symbol: '632A.T', name: 'GX225', currency: 'JPY', unit: '口' },
  '632a': { symbol: '632A.T', name: 'GX225', currency: 'JPY', unit: '口' },
  '632a.t': { symbol: '632A.T', name: 'GX225', currency: 'JPY', unit: '口' },
  '1698': { symbol: '1698.T', name: '上場高配当', currency: 'JPY', unit: '口' },
  '1698.t': { symbol: '1698.T', name: '上場高配当', currency: 'JPY', unit: '口' },
  '上場高配当': { symbol: '1698.T', name: '上場高配当', currency: 'JPY', unit: '口' },
  '高配当': { symbol: '1698.T', name: '上場高配当', currency: 'JPY', unit: '口' },
  '日经': { symbol: '^N225', name: '日经平均', currency: 'JPY', unit: '份' },
  '日经平均': { symbol: '^N225', name: '日经平均', currency: 'JPY', unit: '份' },
  '日经225': { symbol: '^N225', name: '日经平均', currency: 'JPY', unit: '份' },
  n225: { symbol: '^N225', name: '日经平均', currency: 'JPY', unit: '份' },
  dji: { symbol: '^DJI', name: 'DJI指数', currency: 'USD', unit: '份' },
});

function pad2(n) {
  return String(Math.floor(Number(n) || 0)).padStart(2, '0');
}

function formatLocalDateTime(ts) {
  const d = new Date(Number(ts) || Date.now());
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function formatShortDate(ts) {
  const d = new Date(Number(ts) || Date.now());
  return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function inferCurrency(symbol) {
  const s = String(symbol || '').toUpperCase();
  if (/\.T$|^\^N225$|^TOPX/i.test(s)) return 'JPY';
  if (/\.HK$/i.test(s)) return 'HKD';
  if (/\.(SS|SZ|BJ)$/i.test(s)) return 'CNY';
  if (/\.L$/i.test(s)) return 'GBP';
  return 'USD';
}

function currencySymbol(code) {
  const c = String(code || 'JPY').toUpperCase();
  if (c === 'JPY') return '¥';
  if (c === 'CNY' || c === 'RMB') return '¥';
  if (c === 'USD') return '$';
  if (c === 'HKD') return 'HK$';
  if (c === 'EUR') return '€';
  if (c === 'GBP') return '£';
  return c + ' ';
}

function formatMoney(amount, currency = 'JPY', { signed = false } = {}) {
  const n = Number(amount);
  if (!Number.isFinite(n)) return '--';
  const c = String(currency || 'JPY').toUpperCase();
  const abs = Math.abs(n);
  const digits = (c === 'JPY' && Math.abs(abs - Math.round(abs)) < 0.005) ? 0 : 2;
  const numStr = abs.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
  const sym = currencySymbol(c);
  if (signed) {
    const sign = n > 0 ? '+' : (n < 0 ? '-' : '');
    return `${sign}${sym}${numStr}`;
  }
  return n < 0 ? `-${sym}${numStr}` : `${sym}${numStr}`;
}

function formatSignedPct(pct) {
  const n = Number(pct);
  if (!Number.isFinite(n)) return '--';
  const sign = n > 0 ? '+' : '';
  return `${sign}${n.toFixed(2)}%`;
}

function formatQty(qty, unit = '口') {
  const n = Number(qty);
  if (!Number.isFinite(n)) return '--';
  const txt = Number.isInteger(n) ? String(n) : String(Number(n.toFixed(4)));
  return `${txt}${unit || ''}`;
}

function parseOptionalTradeDate(rawText, nowMs = Date.now()) {
  const s = String(rawText || '');
  const now = new Date(nowMs);
  // YYYY-MM-DD HH:MM or YYYY/MM/DD HH:MM
  let m = s.match(/(\d{4})[-/年](\d{1,2})[-/月](\d{1,2})日?(?:[T\s]+(\d{1,2})\s*[:：]\s*(\d{2})(?::(\d{2}))?)?/);
  if (m) {
    const d = new Date(
      Number(m[1]), Number(m[2]) - 1, Number(m[3]),
      m[4] != null ? Number(m[4]) : now.getHours(),
      m[5] != null ? Number(m[5]) : now.getMinutes(),
      m[6] != null ? Number(m[6]) : 0,
      0
    );
    if (Number.isFinite(d.getTime())) return d.getTime();
  }
  // MM月DD日 HH:MM or MM-DD HH:MM
  m = s.match(/(?<!\d)(\d{1,2})[-/月](\d{1,2})日?(?:\s+(\d{1,2})\s*[:：]\s*(\d{2}))?/);
  if (m && Number(m[1]) >= 1 && Number(m[1]) <= 12 && Number(m[2]) >= 1 && Number(m[2]) <= 31) {
    const d = new Date(
      now.getFullYear(), Number(m[1]) - 1, Number(m[2]),
      m[3] != null ? Number(m[3]) : now.getHours(),
      m[4] != null ? Number(m[4]) : now.getMinutes(),
      0, 0
    );
    if (d.getTime() > nowMs + 7 * 86400000) d.setFullYear(d.getFullYear() - 1);
    if (Number.isFinite(d.getTime())) return d.getTime();
  }
  if (/前天/.test(s)) return nowMs - 2 * 86400000;
  if (/昨天|昨日/.test(s)) return nowMs - 86400000;
  return null;
}

/**
 * 解析自然语言买卖记录与持仓收益查询意图。
 * 支持示例：
 * - 「记录 mx225 1口59480购入10口」
 * - 「买入 MX225 10口 59480」 / 「59480购入10口mx225」
 * - 「卖出 5口 MX225 64500」
 * - 「看看持仓」 / 「算一下收益」 / 「MX225赚了多少」
 * - 「查看交易记录」 / 「删除第1条交易记录」
 */
function parsePortfolioChatIntent(rawText, nowMs = Date.now()) {
  const original = String(rawText || '').trim();
  if (!original || original.length > 220) return null;
  // 排除显式斜杠指令（交给 /pos 命令处理）
  if (/^\//.test(original)) return null;

  // 1. 删除/撤销交易记录
  const delM = original.match(/^(?:请|帮我|麻烦)?(?:删除|删掉|撤销|取消)(?:一下)?(?:第\s*(\d+)\s*(?:条|笔)|最[近新](?:一[条笔])?)(?:交易|购入|买入|卖出|持仓)(?:记录|流水)?$/i);
  if (delM) {
    return { action: 'remove', target: delM[1] ? Number(delM[1]) : 'latest' };
  }

  // 2. 查看交易流水
  if (/^(?:请|帮我|麻烦)?(?:看看|查看|查一下|列出)?(?:我的|最近的?)?(?:交易|购入|买入|买卖)(?:记录|明细|流水|历史)[吗呢呀吧？?。]*$/i.test(original)) {
    return { action: 'history', query: '' };
  }

  // 3. 记录买入 / 卖出（核心解析；避免把日常购物「买了2瓶牛奶500日元」「买了两根1.5m线」误判成股票交易）
  const hasStrictBuy = /(?:购入|买入|买进|加仓|建仓|入场|定投)/i.test(original);
  const hasStrictSell = /(?:卖出|减仓|清仓|止盈|止损|平仓)/i.test(original);
  const hasLooseTrade = /(?:买了|买了点|卖掉|卖了)/i.test(original);
  const hasMarketAssetCue = /(?:口|股|份|手|仓|股票|基金|etf|nisa|证券|mx225|gx225|上場高配当|高配当|日经|n225|dji|纳指|标普|道指|\b\d{4}\.T\b|\b632A\b|\b1346\b|\b1698\b|\b[A-Z]{2,5}\.(?:T|HK|SS|SZ|L)\b)/i.test(original);
  const hasBuy = hasStrictBuy || (hasLooseTrade && /(?:买了|买了点)/.test(original) && hasMarketAssetCue);
  const hasSell = hasStrictSell || (hasLooseTrade && /(?:卖掉|卖了)/.test(original) && hasMarketAssetCue);
  if (hasBuy || hasSell) {
    const side = hasSell && !hasBuy ? 'sell' : 'buy';
    const explicitAt = parseOptionalTradeDate(original, nowMs);

    // 剥离日期时间片段，避免日期数字干扰价格/数量识别
    let s = original
      .replace(/\d{4}[-/年]\d{1,2}[-/月]\d{1,2}日?(?:[T\s]+\d{1,2}\s*[:：]\s*\d{2}(?::\d{2})?)?/g, ' ')
      .replace(/(?<!\d)\d{1,2}[-/月]\d{1,2}日?(?:\s+\d{1,2}\s*[:：]\s*\d{2})?/g, ' ')
      .replace(/(?:今天|今日|昨天|昨日|前天|刚才)/g, ' ')
      .replace(/[，,。！!？?、；;]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    let price = null;
    let qty = null;
    let unit = '口';

    // 模式 A：「1口 59480」/「每口 59480」/「每股 120」/「单价 59480」/「均价 59480」/「价格 59480」/「@59480」
    const unitPriceM = s.match(/(?:(?:每|1)\s*(口|股|份|手)\s*(?:价?格?为?|是|@)?|单价|均价|成本价?|成交价|价格|@)\s*[¥￥$£€]?\s*(\d+(?:,\d{3})*(?:\.\d+)?)\s*(?:日元|円|美元|元|块)?/i);
    if (unitPriceM) {
      if (unitPriceM[1]) unit = unitPriceM[1];
      price = Number(unitPriceM[2].replace(/,/g, ''));
      s = s.replace(unitPriceM[0], ' ');
    }

    // 模式 B：带明确数量单位的「10口 / 100股 / 5份 / 2手」（优先匹配紧跟在 购入/买入/卖出 前后的）
    const qtyUnitM = s.match(/(?:(?:购入|买入|买进|加仓|建仓|买了|定投|卖出|卖掉|减仓|清仓|卖了)\s*)?(\d+(?:\.\d+)?)\s*(口|股|份|手)/i);
    if (qtyUnitM) {
      qty = Number(qtyUnitM[1]);
      unit = qtyUnitM[2] || unit;
      s = s.replace(qtyUnitM[0], ' ');
    }

    // 兜底提取剩余数字（例如「买入 mx225 59480 10」或「59480 购入 10」）
    // 先把已知代码（1346.T / 632A.T / 1698.T / MX225 / GX225）保护起来不误判为数字
    const symTokenM = s.match(/(?:mx225|gx225|上場高配当|高配当|日经225|日经平均|日经|n225|dji|\^?[A-Za-z0-9]{2,6}\.(?:T|HK|SS|SZ|L)|\b\d{4}\.T\b|\b632A\b|\b1346\b|\b1698\b|\b[A-Z]{2,5}\b)/i);
    let symbolHint = symTokenM ? symTokenM[0] : '';
    let restForNums = symbolHint ? s.replace(symbolHint, ' ') : s;

    const bareNums = [...restForNums.matchAll(/[¥￥$£€]?\s*(\d+(?:,\d{3})*(?:\.\d+)?)/g)]
      .map((m) => Number(m[1].replace(/,/g, '')))
      .filter((n) => Number.isFinite(n) && n > 0);

    if (price == null && bareNums.length) {
      price = bareNums.shift();
    }
    if (qty == null && bareNums.length) {
      qty = bareNums.shift();
    }

    // 如果还没提取到 symbolHint，尝试剥除动词/助词后取核心标的名称
    if (!symbolHint) {
      const cleaned = s
        .replace(/^(?:请|帮我|麻烦)?(?:记录|记一下|记一笔|登记|添加|加一条)?\s*/i, '')
        .replace(/(?:购入|买入|买进|加仓|建仓|买了|定投|卖出|卖掉|减仓|清仓|卖了|以|用|按|价格|单价|均价|成本|日元|円|美元|元|块)/gi, ' ')
        .replace(/[¥￥$£€]?\d+(?:,\d{3})*(?:\.\d+)?/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      symbolHint = cleaned.split(/\s+/)[0] || '';
    }

    if (symbolHint && Number.isFinite(price) && price > 0 && Number.isFinite(qty) && qty > 0) {
      return {
        action: 'trade',
        side,
        query: symbolHint,
        price,
        qty,
        unit,
        at: explicitAt || nowMs,
        rawText: original,
      };
    }
  }

  // 4. 查询持仓与实时收益
  const queryRe = /(?:(?:看看|查一下|查看|算一下|算算|计算|统计|报一下|看看我的|我的)?(?:持仓|仓位|浮盈|浮亏|盈亏|收益率?|赚了多少|亏了多少|收益怎么样|收益情况|购入收益|投资收益))|(?:(?:mx225|gx225|上場高配当|高配当|1346|632A|1698).*(?:赚了多少|亏了多少|收益|盈亏|持仓|浮盈|成本))/i;
  if (queryRe.test(original)) {
    const symM = original.match(/(mx225|gx225|上場高配当|高配当|1346(?:\.T)?|632A(?:\.T)?|1698(?:\.T)?|[A-Z]{2,5}(?:\.[A-Z]{1,2})?)/i);
    return { action: 'summary', query: symM ? symM[1] : '' };
  }

  return null;
}

class PortfolioTracker {
  constructor(options = {}) {
    this.storageFile = options.storageFile || '';
    this.marketWatch = options.marketWatch || null;
    this.log = typeof options.log === 'function' ? options.log : () => {};
    this.data = { version: 1, updatedAt: 0, trades: [] };
    this.load();
  }

  load() {
    try {
      if (this.storageFile && fs.existsSync(this.storageFile)) {
        const raw = fs.readFileSync(this.storageFile, 'utf8').replace(/^\uFEFF/, '');
        const parsed = JSON.parse(raw);
        if (parsed && Array.isArray(parsed.trades)) {
          this.data = {
            version: 1,
            updatedAt: Number(parsed.updatedAt) || 0,
            trades: parsed.trades.filter((t) => t && t.symbol && Number(t.price) > 0 && Number(t.qty) > 0),
          };
          return;
        }
      }
    } catch (e) {
      this.log('portfolio load err: ' + ((e && e.message) || e));
    }
    this.data = { version: 1, updatedAt: 0, trades: [] };
  }

  save() {
    if (!this.storageFile) return false;
    try {
      this.data.updatedAt = Date.now();
      fs.mkdirSync(path.dirname(this.storageFile), { recursive: true });
      fs.writeFileSync(this.storageFile, JSON.stringify(this.data, null, 2) + '\n', 'utf8');
      return true;
    } catch (e) {
      this.log('portfolio save err: ' + ((e && e.message) || e));
      return false;
    }
  }

  parseIntent(rawText, nowMs = Date.now()) {
    return parsePortfolioChatIntent(rawText, nowMs);
  }

  resolveSymbol(rawQuery) {
    const raw = String(rawQuery || '').trim();
    if (!raw) return null;
    const key = raw.toLowerCase();

    // 1. 优先查 marketWatch 当前自选列表（精准匹配 symbol 或 name）
    if (this.marketWatch && typeof this.marketWatch.getSnapshot === 'function') {
      try {
        const snap = this.marketWatch.getSnapshot();
        const items = Array.isArray(snap.items) ? snap.items : [];
        for (const it of items) {
          const sym = String(it.symbol || '');
          const nm = String(it.name || '');
          if (sym.toLowerCase() === key || nm.toLowerCase() === key || sym.toLowerCase().replace(/\.t$/i, '') === key) {
            return {
              symbol: sym.toUpperCase(),
              name: nm || sym.toUpperCase(),
              currency: inferCurrency(sym),
              unit: /\.T$/i.test(sym) ? '口' : '股',
            };
          }
        }
        for (const it of items) {
          const nm = String(it.name || '');
          if (nm && (nm.toLowerCase().includes(key) || key.includes(nm.toLowerCase()))) {
            return {
              symbol: String(it.symbol).toUpperCase(),
              name: nm,
              currency: inferCurrency(it.symbol),
              unit: /\.T$/i.test(it.symbol) ? '口' : '股',
            };
          }
        }
      } catch {}
    }

    // 2. 内置高频别名表
    if (KNOWN_SYMBOL_ALIASES[key]) {
      return { ...KNOWN_SYMBOL_ALIASES[key] };
    }

    // 3. 4 位纯数字日股代码自动补 .T
    if (/^\d{4}$/.test(raw) || /^\d{3}[A-Za-z]$/.test(raw)) {
      const sym = raw.toUpperCase() + '.T';
      return { symbol: sym, name: raw.toUpperCase(), currency: 'JPY', unit: '口' };
    }

    const sym = raw.toUpperCase();
    return {
      symbol: sym,
      name: sym,
      currency: inferCurrency(sym),
      unit: /\.T$/i.test(sym) ? '口' : '股',
    };
  }

  recordTrade({
    side = 'buy',
    symbol,
    name = '',
    price,
    qty,
    unit = '',
    currency = '',
    fee = 0,
    at = Date.now(),
    note = '',
    source = 'manual',
  } = {}) {
    const resolved = this.resolveSymbol(symbol || name);
    const numPrice = Number(price);
    const numQty = Number(qty);
    const numFee = Math.max(0, Number(fee) || 0);
    if (!resolved || !Number.isFinite(numPrice) || numPrice <= 0 || !Number.isFinite(numQty) || numQty <= 0) {
      return { ok: false, error: '标的、成交单价或数量无效' };
    }
    const cleanSide = String(side || 'buy').toLowerCase() === 'sell' ? 'sell' : 'buy';
    const ts = Number.isFinite(Number(at)) && Number(at) > 0 ? Number(at) : Date.now();
    const trade = {
      id: 'tr-' + crypto.randomBytes(4).toString('hex'),
      side: cleanSide,
      symbol: resolved.symbol,
      name: String(name || resolved.name || resolved.symbol).trim(),
      price: numPrice,
      qty: numQty,
      unit: String(unit || resolved.unit || '口').trim(),
      currency: String(currency || resolved.currency || inferCurrency(resolved.symbol)).toUpperCase(),
      fee: numFee,
      at: ts,
      note: String(note || '').trim().slice(0, 120),
      source: String(source || 'manual'),
    };
    this.data.trades.push(trade);
    this.data.trades.sort((a, b) => Number(a.at || 0) - Number(b.at || 0));
    this.save();
    this.log(`portfolio record ${trade.side} ${trade.symbol} qty=${trade.qty}${trade.unit} price=${trade.price} at=${formatLocalDateTime(trade.at)}`);
    return { ok: true, trade };
  }

  removeTrade(target) {
    if (!this.data.trades.length) return { ok: false, error: '当前没有任何交易记录' };
    const sortedDesc = [...this.data.trades].sort((a, b) => Number(b.at || 0) - Number(a.at || 0));
    let hit = null;
    if (target === 'latest' || target === 'last') {
      hit = sortedDesc[0];
    } else if (/^\d+$/.test(String(target || '').trim())) {
      const idx = Number(target) - 1;
      if (idx >= 0 && idx < sortedDesc.length) hit = sortedDesc[idx];
    } else {
      const q = String(target || '').trim().toLowerCase();
      hit = this.data.trades.find((t) => String(t.id || '').toLowerCase() === q);
    }
    if (!hit) return { ok: false, error: '未找到对应的交易记录' };
    this.data.trades = this.data.trades.filter((t) => t.id !== hit.id);
    this.save();
    return { ok: true, removed: hit };
  }

  listTrades(limit = 15, symbolFilter = '') {
    const filterSym = symbolFilter ? (this.resolveSymbol(symbolFilter) || {}).symbol : '';
    const rows = this.data.trades
      .filter((t) => !filterSym || t.symbol === filterSym)
      .sort((a, b) => Number(b.at || 0) - Number(a.at || 0));
    return rows.slice(0, Math.max(1, Number(limit) || 15));
  }

  getQuotesMap() {
    const map = new Map();
    let jpyCnyRate = null;
    if (this.marketWatch && typeof this.marketWatch.getSnapshot === 'function') {
      try {
        const snap = this.marketWatch.getSnapshot();
        for (const it of (Array.isArray(snap.items) ? snap.items : [])) {
          if (it && it.symbol) {
            map.set(String(it.symbol).toUpperCase(), it);
            if (String(it.symbol).toUpperCase() === 'JPYCNY=X' && it.ok && Number.isFinite(Number(it.price))) {
              jpyCnyRate = Number(it.price);
            }
          }
        }
      } catch {}
    }
    return { map, jpyCnyRate };
  }

  async ensureLiveQuotes({ forceFresh = false, symbolFilter = '' } = {}) {
    if (!this.marketWatch) return this.getQuotesMap();
    const filterSym = symbolFilter ? (this.resolveSymbol(symbolFilter) || {}).symbol : '';
    const needed = new Set(
      this.data.trades
        .map((t) => t.symbol)
        .filter((s) => !filterSym || s === filterSym)
    );
    if (!needed.size) return this.getQuotesMap();
    try {
      if (forceFresh || !this.marketWatch.lastUpdatedAt || Date.now() - this.marketWatch.lastUpdatedAt > 90000) {
        await this.marketWatch.refreshAll({ emitAlerts: false, forceFresh });
      }
    } catch {}
    const res = this.getQuotesMap();
    // 对不在自选里的持仓标的，单独拉一次实时价
    for (const sym of needed) {
      const existing = res.map.get(sym);
      if (!existing || !existing.ok) {
        if (typeof this.marketWatch.refreshSymbol === 'function') {
          try {
            const single = await this.marketWatch.refreshSymbol(sym, { emitAlerts: false, forceFresh });
            if (single && single.ok && single.quote) {
              res.map.set(sym, {
                ok: true,
                symbol: sym,
                name: single.name || sym,
                price: single.quote.price,
                prevClose: single.quote.prevClose,
                changePct: single.quote.changePct,
                marketPhaseLabel: single.session ? single.session.phaseLabel : '',
              });
            }
          } catch {}
        }
      }
    }
    return res;
  }

  computeReport({ quotesMap = null, jpyCnyRate = null, symbolFilter = '', nowMs = Date.now() } = {}) {
    const qInfo = quotesMap ? { map: quotesMap, jpyCnyRate } : this.getQuotesMap();
    const filterSym = symbolFilter ? (this.resolveSymbol(symbolFilter) || {}).symbol : '';
    const bySym = new Map();

    const ordered = [...this.data.trades].sort((a, b) => Number(a.at || 0) - Number(b.at || 0));
    for (const t of ordered) {
      if (filterSym && t.symbol !== filterSym) continue;
      if (!bySym.has(t.symbol)) {
        bySym.set(t.symbol, {
          symbol: t.symbol,
          name: t.name || t.symbol,
          currency: t.currency || inferCurrency(t.symbol),
          unit: t.unit || '口',
          qty: 0,
          costBasis: 0,
          avgCost: 0,
          realizedPnl: 0,
          totalBoughtQty: 0,
          totalSoldQty: 0,
          firstBuyAt: 0,
          lastTradeAt: 0,
          trades: [],
        });
      }
      const pos = bySym.get(t.symbol);
      pos.trades.push(t);
      pos.lastTradeAt = Math.max(pos.lastTradeAt, Number(t.at || 0));
      const fee = Number(t.fee) || 0;
      if (t.side === 'buy') {
        if (!pos.firstBuyAt) pos.firstBuyAt = Number(t.at || 0);
        pos.costBasis += t.price * t.qty + fee;
        pos.qty += t.qty;
        pos.totalBoughtQty += t.qty;
        pos.avgCost = pos.qty > 0 ? pos.costBasis / pos.qty : 0;
      } else {
        const sellQty = Math.min(t.qty, pos.qty > 0 ? pos.qty : t.qty);
        const unitCost = pos.avgCost > 0 ? pos.avgCost : t.price;
        pos.realizedPnl += (t.price - unitCost) * sellQty - fee;
        pos.qty = Math.max(0, pos.qty - t.qty);
        pos.costBasis = pos.qty * pos.avgCost;
        pos.totalSoldQty += t.qty;
        if (pos.qty <= 1e-9) {
          pos.qty = 0;
          pos.costBasis = 0;
        }
      }
    }

    const positions = [];
    const totalsByCurrency = {};

    for (const pos of bySym.values()) {
      const q = qInfo.map.get(pos.symbol);
      const livePrice = (q && q.ok && Number.isFinite(Number(q.price))) ? Number(q.price) : null;
      const changePct = (q && q.ok && Number.isFinite(Number(q.changePct))) ? Number(q.changePct) : null;
      const prevClose = (q && q.ok && Number.isFinite(Number(q.prevClose))) ? Number(q.prevClose) : null;
      const marketValue = (livePrice != null && pos.qty > 0) ? livePrice * pos.qty : null;
      const unrealizedPnl = (marketValue != null) ? (marketValue - pos.costBasis) : null;
      const unrealizedPct = (unrealizedPnl != null && pos.costBasis > 0) ? (unrealizedPnl / pos.costBasis) * 100 : null;
      const totalPnl = (unrealizedPnl != null ? unrealizedPnl : 0) + pos.realizedPnl;
      let dayPnl = null;
      if (livePrice != null && pos.qty > 0) {
        if (prevClose != null && prevClose > 0) {
          dayPnl = (livePrice - prevClose) * pos.qty;
        } else if (changePct != null) {
          const estPrev = livePrice / (1 + changePct / 100);
          dayPnl = (livePrice - estPrev) * pos.qty;
        }
      }
      const holdDays = pos.firstBuyAt ? Math.max(0, Math.floor((nowMs - pos.firstBuyAt) / 86400000)) : 0;
      const cnyPnl = (pos.currency === 'JPY' && qInfo.jpyCnyRate && unrealizedPnl != null)
        ? unrealizedPnl * qInfo.jpyCnyRate
        : null;
      const cnyMarketValue = (pos.currency === 'JPY' && qInfo.jpyCnyRate && marketValue != null)
        ? marketValue * qInfo.jpyCnyRate
        : null;

      const enriched = {
        ...pos,
        livePrice,
        changePct,
        marketPhaseLabel: (q && q.marketPhaseLabel) || '',
        marketValue,
        unrealizedPnl,
        unrealizedPct,
        totalPnl,
        dayPnl,
        holdDays,
        cnyPnl,
        cnyMarketValue,
      };
      positions.push(enriched);

      const cur = pos.currency;
      if (!totalsByCurrency[cur]) {
        totalsByCurrency[cur] = { currency: cur, costBasis: 0, marketValue: 0, unrealizedPnl: 0, realizedPnl: 0, dayPnl: 0, hasLive: false };
      }
      const agg = totalsByCurrency[cur];
      agg.costBasis += pos.costBasis;
      agg.realizedPnl += pos.realizedPnl;
      if (marketValue != null) {
        agg.marketValue += marketValue;
        agg.unrealizedPnl += unrealizedPnl;
        agg.hasLive = true;
      }
      if (dayPnl != null) agg.dayPnl += dayPnl;
    }

    return {
      positions,
      totalsByCurrency,
      jpyCnyRate: qInfo.jpyCnyRate,
      tradeCount: this.data.trades.length,
      generatedAt: nowMs,
    };
  }

  formatSummaryText(report, { compact = false } = {}) {
    if (!report || !report.positions.length) {
      return '目前还没有记录任何持仓哦～\n直接发「记录 mx225 1口59480购入10口」或 `/pos buy MX225 59480 10` 即可开始追踪收益。';
    }
    const lines = [];
    for (const p of report.positions) {
      if (p.qty <= 0 && Math.abs(p.realizedPnl) < 0.01) continue;
      const cur = p.currency;
      const emoji = p.unrealizedPnl == null ? '📌' : (p.unrealizedPnl >= 0 ? '📈' : '📉');
      if (compact) {
        const pnlPart = p.unrealizedPnl != null
          ? `${formatMoney(p.unrealizedPnl, cur, { signed: true })}（${formatSignedPct(p.unrealizedPct)}）`
          : '待拉现价';
        const cnyPart = p.cnyPnl != null ? ` ≈ ${formatMoney(p.cnyPnl, 'CNY', { signed: true })} RMB` : '';
        lines.push(`• ${p.name}（${formatQty(p.qty, p.unit)} @ ${formatMoney(p.avgCost, cur)} → 现价 ${p.livePrice != null ? formatMoney(p.livePrice, cur) : '--'}）：${pnlPart}${cnyPart}`);
        continue;
      }
      lines.push(`${emoji} ${p.name}（${p.symbol}）${p.marketPhaseLabel ? ` · ${p.marketPhaseLabel}` : ''}`);
      if (p.qty > 0) {
        lines.push(`• 持仓：${formatQty(p.qty, p.unit)} ｜ 均价 ${formatMoney(p.avgCost, cur)} ｜ 成本 ${formatMoney(p.costBasis, cur)}`);
        if (p.livePrice != null) {
          const dayPart = p.dayPnl != null ? ` ｜ 今日 ${formatMoney(p.dayPnl, cur, { signed: true })}` : '';
          lines.push(`• 现价：${formatMoney(p.livePrice, cur)}（${formatSignedPct(p.changePct)}）｜ 市值 ${formatMoney(p.marketValue, cur)}`);
          const cnyNote = p.cnyPnl != null ? `（约 ${formatMoney(p.cnyPnl, 'CNY', { signed: true })} RMB）` : '';
          lines.push(`• 浮动盈亏：${formatMoney(p.unrealizedPnl, cur, { signed: true })}（${formatSignedPct(p.unrealizedPct)}）${cnyNote}${dayPart}`);
        } else {
          lines.push('• 现价：暂未获取到实时报价（稍后刷新）');
        }
      } else {
        lines.push('• 状态：已清仓');
      }
      if (Math.abs(p.realizedPnl) >= 0.01) {
        lines.push(`• 已实现盈亏：${formatMoney(p.realizedPnl, cur, { signed: true })}`);
      }
      if (p.firstBuyAt) {
        lines.push(`• 首笔购入：${formatLocalDateTime(p.firstBuyAt)}（已持有 ${p.holdDays} 天，共 ${p.trades.length} 笔记录）`);
      }
      lines.push('');
    }

    if (!compact && report.positions.length > 1) {
      const aggLines = [];
      for (const agg of Object.values(report.totalsByCurrency)) {
        if (!agg.hasLive) continue;
        const pct = agg.costBasis > 0 ? (agg.unrealizedPnl / agg.costBasis) * 100 : 0;
        const cnyPart = (agg.currency === 'JPY' && report.jpyCnyRate)
          ? `（约 ${formatMoney(agg.unrealizedPnl * report.jpyCnyRate, 'CNY', { signed: true })} RMB）`
          : '';
        aggLines.push(`• [${agg.currency}] 成本 ${formatMoney(agg.costBasis, agg.currency)} → 市值 ${formatMoney(agg.marketValue, agg.currency)} ｜ 浮盈 ${formatMoney(agg.unrealizedPnl, agg.currency, { signed: true })}（${formatSignedPct(pct)}）${cnyPart}`);
      }
      if (aggLines.length) {
        lines.push('━━━━━━━━━━━━━━');
        lines.push('💰 汇总：');
        lines.push(...aggLines);
      }
    }
    if (!compact && report.jpyCnyRate) {
      lines.push(`🕒 折算汇率参考 JPY→CNY：${report.jpyCnyRate.toFixed(5)}`);
    }
    return lines.join('\n').trim();
  }

  formatHistoryText(limit = 12, symbolFilter = '') {
    const list = this.listTrades(limit, symbolFilter);
    if (!list.length) return '暂无交易记录哦～';
    return list.map((t, i) => {
      const tag = t.side === 'sell' ? '🔴 卖出' : '🟢 买入';
      const total = t.price * t.qty;
      const notePart = t.note ? ` · ${t.note}` : '';
      return `${i + 1}. [${formatShortDate(t.at)}] ${tag} ${t.name}（${t.symbol}）${formatQty(t.qty, t.unit)} @ ${formatMoney(t.price, t.currency)}（共 ${formatMoney(total, t.currency)}）${notePart}`;
    }).join('\n');
  }
}

function createPortfolioTracker(options) {
  return new PortfolioTracker(options);
}

module.exports = {
  createPortfolioTracker,
  PortfolioTracker,
  parsePortfolioChatIntent,
  formatMoney,
  formatSignedPct,
  formatLocalDateTime,
};
