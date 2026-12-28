/* ===========================================================================
 * 大肥鱼桌宠 —— 自选/持仓「达标上膛 → 回落锁盈抛售」哨兵引擎 (profit_guard.js)
 * ---------------------------------------------------------------------------
 * 支持两种止盈锁盈策略：
 *   1) fixed    固定门槛锁盈：回报到达 armValue 上膛，回落跌破 floorValue 报警抛售
 *   2) trailing 追踪移动止盈：回报到达 armValue 上膛，实时抬高 peakValue，
 *               从最高点回撤超过 trailDrop（或跌破硬保底 floorValue）报警抛售
 *
 * 支持三种度量单位（metricType）：
 *   • pct   ：收益率 %（有持仓用持仓成本均价；无持仓纯自选用设定/锁定基准价）
 *   • pnl   ：浮动盈亏金额（需有持仓或指定 qty + basePrice）
 *   • price ：绝对价格（现价直接对比）
 *
 * 五道实盘护栏：
 *   1) 防抖确认（confirmTicks，默认连续 2 帧跌破才报警；跳空/深穿则秒报）
 *   2) 交易时段隔离（仅开盘交易中评估；午休/盘后/周末/节假日静默）
 *   3) 持久化状态机（WATCHING -> ARMED -> CONFIRM -> TRIGGERED，重启不丢最高点）
 *   4) 上膛高戒备加速巡检（存在 ARMED/CONFIRM 规则时自动 30 秒刷新目标标的）
 *   5) 面向未来 UFJ kabuステーション API 的标准执行提案钩子（executionProposal）
 * =========================================================================== */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const { formatMoney, formatSignedPct } = require('./portfolio_tracker');

function pad2(n) {
  return String(n).padStart(2, '0');
}

function localDayKey(ts = Date.now()) {
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function formatHm(ts) {
  if (!ts) return '--:--';
  const d = new Date(ts);
  return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function formatMetric(value, metricType, currency = 'JPY') {
  const n = Number(value);
  if (!Number.isFinite(n)) return '--';
  if (metricType === 'pct') return formatSignedPct(n);
  if (metricType === 'pnl') return formatMoney(n, currency, { signed: true });
  return formatMoney(n, currency);
}

function formatDrop(value, metricType, currency = 'JPY') {
  const n = Math.abs(Number(value));
  if (!Number.isFinite(n)) return '--';
  if (metricType === 'pct') return `${n.toFixed(2).replace(/\.?0+$/, '')}%`;
  return formatMoney(n, currency);
}

function defaultBufferFor(metricType, armValue) {
  if (metricType === 'pct') return 0.3; // 默认 0.3% 防上下穿毛刺缓冲
  if (metricType === 'pnl') return Math.max(500, Math.abs(armValue) * 0.03);
  return Math.max(1, Math.abs(armValue) * 0.003);
}

function parseNumericToken(raw) {
  const s = String(raw || '').trim().replace(/,/g, '');
  if (!s) return null;
  const pctM = s.match(/^([+-]?\d+(?:\.\d+)?)\s*(?:%|％|个点|点)$/);
  if (pctM) return { value: Number(pctM[1]), unitHint: 'pct' };
  const wanM = s.match(/^[¥￥$£€]?\s*([+-]?\d+(?:\.\d+)?)\s*万(?:日元|元|円|块)?$/);
  if (wanM) return { value: Number(wanM[1]) * 10000, unitHint: 'money' };
  const moneyM = s.match(/^([¥￥$£€])\s*([+-]?\d+(?:\.\d+)?)$/) || s.match(/^([+-]?\d+(?:\.\d+)?)\s*(?:日元|円|元|块|美元|刀)$/);
  if (moneyM) {
    const num = Number(moneyM[1].match(/[¥￥$£€]/) ? moneyM[2] : moneyM[1]);
    return { value: num, unitHint: 'money' };
  }
  const plainM = s.match(/^([+-]?\d+(?:\.\d+)?)$/);
  if (plainM) return { value: Number(plainM[1]), unitHint: 'plain' };
  return null;
}

/**
 * 解析自然语言锁盈哨兵意图
 * 支持示例：
 *   • 「MX225 收益到10%上膛，跌破9.5%报警抛售」
 *   • 「设置 MX225 到10%开启保护，回撤1.5%追踪止盈」
 *   • 「MX225 盈利到6万激活，跌回5.5万报警卖」
 *   • 「1346 涨到66000上膛，跌破65500报警卖」
 *   • 「看看止盈哨兵 / 查看锁盈规则」
 *   • 「删除 MX225 止盈哨兵 / 暂停 MX225 锁盈 / 重新布防 MX225」
 */
function parseGuardChatIntent(rawText) {
  const text = String(rawText || '').trim();
  if (!text) return null;
  if (/^\//.test(text)) return null;

  // 1. 查询当前哨兵
  if (/^(?:看看|查一下|查看|列出|显示)?(?:我的|当前|全部|所有)?(?:锁盈|止盈|抛售|回落)?(?:哨兵|保护|监控|守卫|规则|警报)(?:状态|列表|进度)?[吗呢呀吧？?。]*$/i.test(text)) {
    return { action: 'list' };
  }

  // 2. 删除 / 暂停 / 恢复 / 重新布防
  const ctrlM = text.match(/^(?:请|帮我|麻烦)?(删除|移除|取消|关掉|关闭|暂停|停止|恢复|重启|重新布防|重新上膛|重设)\s*([A-Za-z0-9.^_\u4e00-\u9fa5-]{1,24}?)\s*(?:的)?(?:锁盈|止盈|抛售)?(?:哨兵|保护|守卫|规则)[吗呢呀吧？?。]*$/i);
  if (ctrlM) {
    const verb = ctrlM[1];
    const query = ctrlM[2].trim();
    if (/^(删除|移除|取消)$/.test(verb)) return { action: 'remove', query };
    if (/^(关掉|关闭|暂停|停止)$/.test(verb)) return { action: 'pause', query };
    if (/^(重新布防|重新上膛|重设|恢复|重启)$/.test(verb)) return { action: 'rearm', query };
  }

  // 3. 新建锁盈规则（必须包含激活阈值语义 + 跌破/回撤/报警/抛售语义）
  const hasGuardCue = /(?:上膛|锁盈|止盈|追踪止盈|移动止盈|利润保护|保护线|抛售|报警卖|报警抛|回落.*(?:报警|卖|抛)|跌破.*(?:报警|卖|抛)|跌回.*(?:报警|卖|抛)|回撤.*(?:报警|卖|抛|止盈))/i.test(text);
  if (!hasGuardCue) return null;

  const isTrailing = /(?:回撤|追踪|移动止盈|trailing)/i.test(text);

  // 提取标的（开头或「设置/给/把/监控/盯」之后）
  let symbolQuery = '';
  const symLead = text.match(/^(?:请|麻烦|帮我)?(?:设置|设定|新建|添加|给|把|开启|挂一个|挂条|监控|盯一下|盯)?\s*([A-Za-z0-9.^_-]{2,16}|MX225|GX225|上場高配当|高配当|日经(?:平均|225)?|道指|纳指|标普)/i);
  if (symLead && symLead[1]) {
    symbolQuery = symLead[1].trim();
  }
  if (!symbolQuery) return null;

  // 提取激活阈值
  const armMatch = text.match(/(?:收益(?:率)?|回报(?:率)?|盈利|浮盈|赚|涨|价(?:格)?|到|达到|突破|超过|摸到)\s*(?:到|达|达到|突破|超过|至)?\s*([+-]?[¥￥$£€]?\d+(?:,\d{3})*(?:\.\d+)?\s*(?:%|％|个点|万(?:日元|元|円)?|日元|円|元|块|美元)?)/i);
  if (!armMatch) return null;
  const armTok = parseNumericToken(armMatch[1]);
  if (!armTok || !Number.isFinite(armTok.value)) return null;

  // 判断度量类型
  let metricType = 'pct';
  if (armTok.unitHint === 'pct') {
    metricType = 'pct';
  } else if (/(?:盈利|浮盈|利润|赚到|赚了|盈亏)/.test(text)) {
    metricType = 'pnl';
  } else if (/(?:价|价格|涨到|跌到|点位)/.test(text) || (armTok.unitHint !== 'pct' && armTok.value >= 100)) {
    metricType = /(?:盈利|浮盈|赚)/.test(text) ? 'pnl' : 'price';
  }

  // 提取第二参数（回撤幅 trailDrop 或 跌破保护线 floorValue）
  let trailDrop = null;
  let floorValue = null;

  if (isTrailing) {
    const trailM = text.match(/(?:回撤|回落|跌去|下跌)\s*(?:超过|超|达|到)?\s*([¥￥$£€]?\d+(?:,\d{3})*(?:\.\d+)?\s*(?:%|％|个点|万(?:日元|元|円)?|日元|円|元|块|美元)?)/i);
    if (trailM) {
      const tTok = parseNumericToken(trailM[1]);
      if (tTok && Number.isFinite(tTok.value) && tTok.value > 0) {
        trailDrop = Math.abs(tTok.value);
      }
    }
    const floorM = text.match(/(?:保底|底线|最低|跌破|低于)\s*([+-]?[¥￥$£€]?\d+(?:,\d{3})*(?:\.\d+)?\s*(?:%|％|个点|万(?:日元|元|円)?|日元|円|元|块|美元)?)/i);
    if (floorM) {
      const fTok = parseNumericToken(floorM[1]);
      if (fTok && Number.isFinite(fTok.value)) floorValue = fTok.value;
    }
  } else {
    const floorM = text.match(/(?:跌破|跌回|跌穿|低于|回落(?:到|至|破|越过)?|下降(?:越过|到|至)?|保护线(?:设|为)?)\s*([+-]?[¥￥$£€]?\d+(?:,\d{3})*(?:\.\d+)?\s*(?:%|％|个点|万(?:日元|元|円)?|日元|円|元|块|美元)?)/i);
    if (floorM) {
      const fTok = parseNumericToken(floorM[1]);
      if (fTok && Number.isFinite(fTok.value)) floorValue = fTok.value;
    }
  }

  return {
    action: 'add',
    mode: isTrailing ? 'trailing' : 'fixed',
    query: symbolQuery,
    metricType,
    armValue: armTok.value,
    floorValue,
    trailDrop: isTrailing ? (trailDrop || (metricType === 'pct' ? 1.5 : defaultBufferFor(metricType, armTok.value) * 3)) : null,
  };
}

class ProfitGuardService {
  constructor(options = {}) {
    this.storageFile = options.storageFile || '';
    this.marketWatch = options.marketWatch || null;
    this.portfolioTracker = options.portfolioTracker || null;
    this.log = typeof options.log === 'function' ? options.log : () => {};
    this.onArmed = typeof options.onArmed === 'function' ? options.onArmed : () => {};
    this.onSellAlert = typeof options.onSellAlert === 'function' ? options.onSellAlert : () => {};
    this.onExecutionProposal = typeof options.onExecutionProposal === 'function' ? options.onExecutionProposal : null;
    this.fastPollMs = Math.max(15000, Number(options.fastPollMs) || 30000);
    this.fastPollTimer = null;
    this.fastPolling = false;
    this.data = this._load();
  }

  _load() {
    try {
      if (this.storageFile && fs.existsSync(this.storageFile)) {
        const raw = JSON.parse(fs.readFileSync(this.storageFile, 'utf8'));
        if (raw && Array.isArray(raw.rules)) {
          return { version: 1, rules: raw.rules };
        }
      }
    } catch (err) {
      this.log('profit-guard load err: ' + ((err && err.message) || err));
    }
    return { version: 1, rules: [] };
  }

  _save() {
    if (!this.storageFile) return;
    try {
      const dir = path.dirname(this.storageFile);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      const tmp = this.storageFile + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), 'utf8');
      fs.renameSync(tmp, this.storageFile);
    } catch (err) {
      this.log('profit-guard save err: ' + ((err && err.message) || err));
    }
  }

  resolveSymbol(query) {
    if (this.portfolioTracker && typeof this.portfolioTracker.resolveSymbol === 'function') {
      return this.portfolioTracker.resolveSymbol(query);
    }
    const q = String(query || '').trim();
    return { symbol: q.toUpperCase(), name: q, currency: 'JPY', unit: '股' };
  }

  _getPositionFor(symbol) {
    if (!this.portfolioTracker || typeof this.portfolioTracker.computeReport !== 'function') return null;
    try {
      const rep = this.portfolioTracker.computeReport({ symbolFilter: symbol });
      if (rep && Array.isArray(rep.positions)) {
        return rep.positions.find((p) => p.symbol === symbol && p.qty > 0) || null;
      }
    } catch {}
    return null;
  }

  _getQuoteFor(symbol, quotesMap) {
    if (quotesMap && quotesMap.has(symbol)) return quotesMap.get(symbol);
    if (this.marketWatch && typeof this.marketWatch.getSnapshot === 'function') {
      const snap = this.marketWatch.getSnapshot();
      const found = (snap && Array.isArray(snap.items))
        ? snap.items.find((it) => String(it.symbol || '').toUpperCase() === String(symbol || '').toUpperCase())
        : null;
      if (found) return found;
    }
    return null;
  }

  /**
   * 新增或更新一条锁盈哨兵规则
   */
  addRule(opts = {}) {
    const resolved = this.resolveSymbol(opts.symbol || opts.query || '');
    if (!resolved || !resolved.symbol) {
      return { ok: false, error: '未识别到有效标的（如 MX225 / 1346.T / NVDA）' };
    }
    const mode = opts.mode === 'trailing' ? 'trailing' : 'fixed';
    const metricType = (opts.metricType === 'pnl' || opts.metricType === 'price') ? opts.metricType : 'pct';
    const armValue = Number(opts.armValue);
    if (!Number.isFinite(armValue)) {
      return { ok: false, error: '请提供有效的达标激活阈值' };
    }

    const pos = this._getPositionFor(resolved.symbol);
    const liveQuote = this._getQuoteFor(resolved.symbol);
    let basePrice = Number(opts.basePrice);
    if (!Number.isFinite(basePrice) || basePrice <= 0) {
      if (pos && pos.avgCost > 0) basePrice = pos.avgCost;
      else if (liveQuote && Number(liveQuote.price) > 0) basePrice = Number(liveQuote.price);
      else basePrice = 0;
    }

    if (metricType === 'pnl' && (!pos || pos.qty <= 0) && !(Number(opts.qty) > 0 && basePrice > 0)) {
      return { ok: false, error: `${resolved.name} 暂无持仓记录，按盈利金额监控需先记录持仓（/pos buy）或改用收益率 % / 价格模式` };
    }
    if (metricType === 'pct' && basePrice <= 0) {
      return { ok: false, error: `暂未获取到 ${resolved.name} 的持仓均价或基准现价，请先加入自选或记录持仓` };
    }

    const buf = defaultBufferFor(metricType, armValue);
    let floorValue = opts.floorValue != null && Number.isFinite(Number(opts.floorValue))
      ? Number(opts.floorValue)
      : null;
    let trailDrop = opts.trailDrop != null && Number.isFinite(Number(opts.trailDrop)) && Number(opts.trailDrop) > 0
      ? Math.abs(Number(opts.trailDrop))
      : null;

    let autoBuffered = false;
    if (mode === 'fixed') {
      if (floorValue == null) {
        floorValue = Number((armValue - buf).toFixed(4));
        autoBuffered = true;
      } else if (floorValue > armValue) {
        return { ok: false, error: `保护线（${floorValue}）不能高于激活线（${armValue}）` };
      }
    } else {
      if (trailDrop == null) {
        trailDrop = metricType === 'pct' ? 1.5 : Number((buf * 3).toFixed(4));
      }
      if (floorValue != null && floorValue > armValue) {
        return { ok: false, error: `硬保底线（${floorValue}）不能高于激活线（${armValue}）` };
      }
    }

    // 尽量确保标的在 marketWatch 自选中以便持续盯盘
    if (this.marketWatch && typeof this.marketWatch.addSymbol === 'function') {
      try {
        const snap = this.marketWatch.getSnapshot();
        const exists = snap && Array.isArray(snap.items) && snap.items.some((i) => i.symbol === resolved.symbol);
        if (!exists) {
          this.marketWatch.addSymbol(resolved.symbol, resolved.name).catch(() => {});
        }
      } catch {}
    }

    const now = Date.now();
    const id = 'grd_' + crypto.randomBytes(4).toString('hex');
    const rule = {
      id,
      symbol: resolved.symbol,
      name: resolved.name || resolved.symbol,
      currency: (pos && pos.currency) || resolved.currency || 'JPY',
      unit: (pos && pos.unit) || resolved.unit || '股',
      mode, // 'fixed' | 'trailing'
      metricType, // 'pct' | 'pnl' | 'price'
      armValue,
      floorValue,
      trailDrop,
      confirmTicks: Math.max(1, Math.min(5, Number(opts.confirmTicks) || 2)),
      basePrice,
      baseSource: (pos && pos.avgCost > 0) ? 'portfolio' : 'snapshot',
      fixedQty: Number(opts.qty) > 0 ? Number(opts.qty) : 0,
      state: 'watching', // watching | armed | confirm | triggered | paused
      peakMetric: null,
      peakPrice: null,
      breachCount: 0,
      lastMetric: null,
      lastPrice: null,
      lastEvalAt: 0,
      armedAt: 0,
      triggeredAt: 0,
      mutedDay: '',
      createdAt: now,
      updatedAt: now,
      autoSell: Boolean(opts.autoSell), // 预留给未来 UFJ kabuステーション 实盘授权
    };

    // 若当前已有报价且已达到激活线，立即初始化当前读数（但不跳过正式交易时段判断，由 evaluate 决定是否当场上膛）
    if (liveQuote && Number(liveQuote.price) > 0) {
      const m = this._computeCurrentMetric(rule, Number(liveQuote.price), pos);
      if (m != null) {
        rule.lastMetric = m;
        rule.lastPrice = Number(liveQuote.price);
        if (m >= rule.armValue && opts.allowImmediateArm !== false) {
          rule.state = 'armed';
          rule.armedAt = now;
          rule.peakMetric = m;
          rule.peakPrice = Number(liveQuote.price);
        }
      }
    }

    this.data.rules.push(rule);
    this._save();
    this._syncFastPollTimer();
    return { ok: true, rule, autoBuffered };
  }

  _findRule(idOrQuery) {
    const q = String(idOrQuery || '').trim();
    if (!q) return null;
    const byId = this.data.rules.find((r) => r.id === q);
    if (byId) return byId;
    const upper = q.toUpperCase();
    const resolved = this.resolveSymbol(q);
    return this.data.rules.find((r) => (
      r.symbol.toUpperCase() === upper
      || (resolved && r.symbol.toUpperCase() === String(resolved.symbol || '').toUpperCase())
      || String(r.name || '').toLowerCase() === q.toLowerCase()
    )) || null;
  }

  listRules() {
    return this.data.rules.map((r) => ({ ...r }));
  }

  removeRule(idOrQuery) {
    const target = this._findRule(idOrQuery);
    if (!target) return { ok: false, error: '未找到对应的锁盈哨兵' };
    this.data.rules = this.data.rules.filter((r) => r.id !== target.id);
    this._save();
    this._syncFastPollTimer();
    return { ok: true, removed: target };
  }

  pauseRule(idOrQuery) {
    const target = this._findRule(idOrQuery);
    if (!target) return { ok: false, error: '未找到对应的锁盈哨兵' };
    target.state = 'paused';
    target.breachCount = 0;
    target.updatedAt = Date.now();
    this._save();
    this._syncFastPollTimer();
    return { ok: true, rule: { ...target } };
  }

  rearmRule(idOrQuery, { armImmediately = false } = {}) {
    const target = this._findRule(idOrQuery);
    if (!target) return { ok: false, error: '未找到对应的锁盈哨兵' };
    const now = Date.now();
    target.state = armImmediately ? 'armed' : 'watching';
    target.breachCount = 0;
    target.mutedDay = '';
    target.triggeredAt = 0;
    if (armImmediately) {
      target.armedAt = now;
      if (Number.isFinite(target.lastMetric)) {
        target.peakMetric = target.lastMetric;
        target.peakPrice = target.lastPrice;
      }
    } else {
      target.armedAt = 0;
      target.peakMetric = null;
      target.peakPrice = null;
    }
    target.updatedAt = now;
    this._save();
    this._syncFastPollTimer();
    return { ok: true, rule: { ...target } };
  }

  updateRule(idOrQuery, patch = {}) {
    const target = this._findRule(idOrQuery);
    if (!target) return { ok: false, error: '未找到对应的锁盈哨兵' };

    const nextMode = (patch.mode === 'trailing' || patch.mode === 'fixed') ? patch.mode : target.mode;
    const nextMetricType = (patch.metricType === 'pct' || patch.metricType === 'pnl' || patch.metricType === 'price')
      ? patch.metricType
      : target.metricType;
    const nextArm = patch.armValue !== undefined && patch.armValue !== null && Number.isFinite(Number(patch.armValue))
      ? Number(Number(patch.armValue).toFixed(4))
      : target.armValue;
    let nextFloor = target.floorValue;
    if (patch.floorValue !== undefined) {
      nextFloor = (patch.floorValue === null || patch.floorValue === '')
        ? null
        : Number(Number(patch.floorValue).toFixed(4));
    }
    let nextTrail = target.trailDrop;
    if (patch.trailDrop !== undefined && patch.trailDrop !== null && Number.isFinite(Number(patch.trailDrop))) {
      nextTrail = Math.max(nextMetricType === 'pct' ? 0.1 : 1, Math.abs(Number(Number(patch.trailDrop).toFixed(4))));
    }

    const buf = defaultBufferFor(nextMetricType, nextArm);
    if (nextMode === 'fixed') {
      if (nextFloor == null || !Number.isFinite(nextFloor) || nextFloor >= nextArm) {
        nextFloor = Number((nextArm - buf).toFixed(4));
      }
      nextTrail = null;
    } else {
      if (nextTrail == null || !Number.isFinite(nextTrail) || nextTrail <= 0) {
        nextTrail = nextMetricType === 'pct' ? 1.5 : Number((buf * 3).toFixed(4));
      }
      if (nextFloor != null && Number.isFinite(nextFloor) && nextFloor > nextArm) {
        nextFloor = Number((nextArm - nextTrail).toFixed(4));
      }
    }

    target.mode = nextMode;
    target.metricType = nextMetricType;
    target.armValue = nextArm;
    target.floorValue = nextFloor;
    target.trailDrop = nextTrail;
    target.breachCount = 0;
    if (target.state === 'triggered') {
      target.state = 'watching';
      target.triggeredAt = 0;
      target.peakMetric = null;
      target.peakPrice = null;
    } else if (target.state === 'armed' && Number.isFinite(target.lastMetric) && target.lastMetric < target.armValue) {
      target.state = 'watching';
      target.armedAt = 0;
      target.peakMetric = null;
      target.peakPrice = null;
    }
    target.updatedAt = Date.now();
    this._save();
    this._syncFastPollTimer();
    return { ok: true, rule: { ...target } };
  }

  muteRuleToday(idOrQuery, nowMs = Date.now()) {
    const target = this._findRule(idOrQuery);
    if (!target) return { ok: false, error: '未找到对应的锁盈哨兵' };
    target.mutedDay = localDayKey(nowMs);
    target.updatedAt = nowMs;
    this._save();
    return { ok: true, rule: { ...target } };
  }

  _computeCurrentMetric(rule, livePrice, pos) {
    const price = Number(livePrice);
    if (!Number.isFinite(price) || price <= 0) return null;
    if (rule.metricType === 'price') return price;

    const avgCost = (pos && pos.qty > 0 && pos.avgCost > 0) ? pos.avgCost : rule.basePrice;
    const qty = (pos && pos.qty > 0) ? pos.qty : rule.fixedQty;

    if (rule.metricType === 'pct') {
      if (!Number.isFinite(avgCost) || avgCost <= 0) return null;
      return ((price - avgCost) / avgCost) * 100;
    }
    if (rule.metricType === 'pnl') {
      if (!Number.isFinite(avgCost) || avgCost <= 0 || !Number.isFinite(qty) || qty <= 0) return null;
      return (price - avgCost) * qty;
    }
    return null;
  }

  computeEffectiveFloor(rule) {
    if (rule.mode === 'trailing') {
      const peak = Number.isFinite(rule.peakMetric) ? rule.peakMetric : rule.armValue;
      const trailFloor = peak - Number(rule.trailDrop || 0);
      if (rule.floorValue != null && Number.isFinite(rule.floorValue)) {
        return Math.max(rule.floorValue, trailFloor);
      }
      return trailFloor;
    }
    return Number(rule.floorValue);
  }

  /**
   * 核心单帧评估（供 marketWatch.onUpdate / 高频定时巡检 / 单元测试调用）
   * @param {Object} quote  { symbol, name, price, ok, isTrading, holidayClosed, marketPhaseLabel }
   * @param {Object} opts   { nowMs, bypassSession, positionOverride }
   * @returns {Array<Object>} 触发的事件列表（armed / sell_alert）
   */
  evaluateQuote(quote, opts = {}) {
    const events = [];
    if (!quote || !quote.ok || !Number.isFinite(Number(quote.price)) || Number(quote.price) <= 0) {
      return events;
    }
    const nowMs = Number(opts.nowMs) || Date.now();
    const sym = String(quote.symbol || '').toUpperCase();
    const tradingOpen = Boolean(opts.bypassSession) || (quote.isTrading !== false && !quote.holidayClosed);
    if (!tradingOpen) return events;

    const today = localDayKey(nowMs);
    let dirty = false;

    for (const rule of this.data.rules) {
      if (rule.symbol.toUpperCase() !== sym) continue;
      if (rule.state === 'paused' || rule.state === 'triggered') continue;
      if (rule.mutedDay === today) continue;

      const pos = opts.positionOverride !== undefined ? opts.positionOverride : this._getPositionFor(rule.symbol);
      const price = Number(quote.price);
      const metric = this._computeCurrentMetric(rule, price, pos);
      if (metric == null || !Number.isFinite(metric)) continue;

      rule.lastMetric = metric;
      rule.lastPrice = price;
      rule.lastEvalAt = nowMs;
      dirty = true;

      // 阶段 1：WATCHING -> 检查是否首次达标上膛
      if (rule.state === 'watching') {
        if (metric >= rule.armValue) {
          rule.state = 'armed';
          rule.armedAt = nowMs;
          rule.peakMetric = metric;
          rule.peakPrice = price;
          rule.breachCount = 0;
          rule.updatedAt = nowMs;

          const floorNow = this.computeEffectiveFloor(rule);
          const ev = {
            type: 'armed',
            rule: { ...rule },
            metric,
            price,
            effectiveFloor: floorNow,
            pos,
            title: `🎯 锁盈上膛 · ${rule.name} ${formatMetric(metric, rule.metricType, rule.currency)}`,
            body: this._buildArmedBody(rule, metric, price, floorNow, pos),
            chatLine: `锁盈哨兵上膛啦！${rule.name} 已经涨到 ${formatMetric(metric, rule.metricType, rule.currency)}，开始帮你盯着 ${formatMetric(floorNow, rule.metricType, rule.currency)} 这道保护线哦～`,
          };
          events.push(ev);
          try { this.onArmed(ev); } catch (e) { this.log('profit-guard onArmed err: ' + ((e && e.message) || e)); }
        }
        continue;
      }

      // 阶段 2 / 3：ARMED 或 CONFIRM
      if (rule.state === 'armed' || rule.state === 'confirm') {
        // 更新期间最高点
        if (rule.peakMetric == null || metric > rule.peakMetric) {
          rule.peakMetric = metric;
          rule.peakPrice = price;
        }

        const effectiveFloor = this.computeEffectiveFloor(rule);

        if (metric <= effectiveFloor) {
          // 检测是否属于「跳空低开 / 单帧深穿」→ 跳过防抖立刻秒报
          const deepMargin = rule.metricType === 'pct'
            ? 0.5
            : (rule.metricType === 'pnl' ? Math.max(1000, Math.abs(rule.armValue) * 0.05) : Math.max(2, price * 0.005));
          const isDeepBreach = (effectiveFloor - metric) >= deepMargin;

          rule.breachCount = (rule.breachCount || 0) + 1;
          if (isDeepBreach || rule.breachCount >= rule.confirmTicks) {
            rule.state = 'triggered';
            rule.triggeredAt = nowMs;
            rule.updatedAt = nowMs;

            const sellQty = (pos && pos.qty > 0) ? pos.qty : (rule.fixedQty || 0);
            const executionProposal = {
              symbol: rule.symbol,
              name: rule.name,
              side: 'sell',
              qty: sellQty,
              unit: rule.unit,
              refPrice: price,
              currency: rule.currency,
              reason: rule.mode === 'trailing'
                ? `追踪止盈触发（最高 ${formatMetric(rule.peakMetric, rule.metricType, rule.currency)} → 现 ${formatMetric(metric, rule.metricType, rule.currency)}，跌穿保护线 ${formatMetric(effectiveFloor, rule.metricType, rule.currency)}）`
                : `固定锁盈触发（达标 ${formatMetric(rule.armValue, rule.metricType, rule.currency)} 后回落跌破 ${formatMetric(effectiveFloor, rule.metricType, rule.currency)}）`,
              autoSell: Boolean(rule.autoSell),
              createdAt: nowMs,
            };

            const ev = {
              type: 'sell_alert',
              rule: { ...rule },
              metric,
              price,
              peakMetric: rule.peakMetric,
              peakPrice: rule.peakPrice,
              effectiveFloor,
              deepBreach: isDeepBreach,
              pos,
              executionProposal,
              title: `🚨 锁盈抛售警报 · ${rule.name} 跌破保护线！`,
              body: this._buildSellAlertBody(rule, metric, price, effectiveFloor, pos, isDeepBreach),
              voiceFact: this._buildSellVoiceFact(rule, metric, price, effectiveFloor, pos),
            };
            events.push(ev);
            try { this.onSellAlert(ev); } catch (e) { this.log('profit-guard onSellAlert err: ' + ((e && e.message) || e)); }
            if (this.onExecutionProposal) {
              try { this.onExecutionProposal(executionProposal, ev); } catch (e) { this.log('profit-guard execHook err: ' + ((e && e.message) || e)); }
            }
          } else {
            rule.state = 'confirm';
            rule.updatedAt = nowMs;
          }
        } else {
          // 重新站回保护线上方 → 清除毛刺计数，回到 ARMED
          if (rule.state === 'confirm' || rule.breachCount > 0) {
            rule.state = 'armed';
            rule.breachCount = 0;
            rule.updatedAt = nowMs;
          }
        }
      }
    }

    if (dirty) {
      this._save();
      this._syncFastPollTimer();
    }
    return events;
  }

  evaluateFromMarketSnapshot(snap, opts = {}) {
    if (!snap || !Array.isArray(snap.items) || !this.data.rules.length) return [];
    const allEvents = [];
    for (const item of snap.items) {
      if (!item || !item.ok) continue;
      const evs = this.evaluateQuote(item, opts);
      if (evs.length) allEvents.push(...evs);
    }
    return allEvents;
  }

  buildTestAlert(idOrQuery) {
    const rule = this._findRule(idOrQuery);
    const sampleRule = rule || {
      id: 'grd_demo',
      symbol: '1346.T',
      name: 'MX225',
      currency: 'JPY',
      unit: '口',
      mode: 'trailing',
      metricType: 'pct',
      armValue: 10,
      floorValue: 9.5,
      trailDrop: 1.5,
      peakMetric: 12.4,
      peakPrice: 66855,
      state: 'triggered',
    };
    const metric = sampleRule.mode === 'trailing'
      ? Number(((sampleRule.peakMetric || sampleRule.armValue) - (sampleRule.trailDrop || 1.5) - 0.1).toFixed(2))
      : Number(((sampleRule.floorValue != null ? sampleRule.floorValue : sampleRule.armValue) - 0.2).toFixed(2));
    const price = sampleRule.lastPrice || sampleRule.basePrice || 65900;
    const floor = this.computeEffectiveFloor(sampleRule);
    return {
      type: 'sell_alert',
      isTest: true,
      rule: { ...sampleRule },
      metric,
      price,
      peakMetric: sampleRule.peakMetric || sampleRule.armValue,
      effectiveFloor: floor,
      title: `🚨 [演练] 锁盈抛售警报 · ${sampleRule.name}`,
      body: this._buildSellAlertBody(sampleRule, metric, price, floor, null, false) + '\n\n（本次为模拟演练，不会改动真实规则状态）',
      voiceFact: `演练播报：${sampleRule.name} 触发锁盈抛售警报，当前回报 ${formatMetric(metric, sampleRule.metricType, sampleRule.currency)}，已跌破保护线 ${formatMetric(floor, sampleRule.metricType, sampleRule.currency)}，建议尽快查看并决定是否抛售。`,
    };
  }

  _buildArmedBody(rule, metric, price, effectiveFloor, pos) {
    const modeLabel = rule.mode === 'trailing'
      ? `追踪止盈（高点回撤 ${formatDrop(rule.trailDrop, rule.metricType, rule.currency)}）`
      : '固定门槛锁盈';
    const lines = [
      `• 标的：${rule.name}（${rule.symbol}）`,
      `• 策略：${modeLabel}`,
      `• 当前读数：${formatMetric(metric, rule.metricType, rule.currency)}（现价 ${formatMoney(price, rule.currency)}）`,
      `• 激活线：${formatMetric(rule.armValue, rule.metricType, rule.currency)} ✅ 已达标`,
      `• 当前保护线：${formatMetric(effectiveFloor, rule.metricType, rule.currency)}（跌破并确认将拉响三联抛售警报）`,
      `• 高戒备巡检：已自动切换为 30 秒高频盯盘`,
    ];
    if (pos && pos.qty > 0) {
      lines.push(`• 持仓规模：${pos.qty}${pos.unit}（成本均价 ${formatMoney(pos.avgCost, rule.currency)}）`);
    }
    return lines.join('\n');
  }

  _buildSellAlertBody(rule, metric, price, effectiveFloor, pos, isDeepBreach) {
    const modeLabel = rule.mode === 'trailing'
      ? `追踪止盈（高点回撤 ${formatDrop(rule.trailDrop, rule.metricType, rule.currency)}）`
      : '固定门槛锁盈';
    const lines = [
      `• 标的：${rule.name}（${rule.symbol}）`,
      `• 策略：${modeLabel}${isDeepBreach ? ' ⚡跳空/深穿秒报' : ''}`,
      `• 当前现价：${formatMoney(price, rule.currency)} ｜ 当前读数：${formatMetric(metric, rule.metricType, rule.currency)}`,
      `• 曾达最高：${formatMetric(rule.peakMetric != null ? rule.peakMetric : rule.armValue, rule.metricType, rule.currency)}`,
      `• 跌破保护线：${formatMetric(effectiveFloor, rule.metricType, rule.currency)}`,
    ];
    if (pos && pos.qty > 0) {
      const estPnl = (price - pos.avgCost) * pos.qty;
      lines.push(`• 持仓参考：${pos.qty}${pos.unit} @ ${formatMoney(pos.avgCost, rule.currency)} → 当前锁盈约 ${formatMoney(estPnl, rule.currency, { signed: true })}`);
    }
    lines.push('• 建议操作：立即评估分批或全仓抛售锁定利润（接入 UFJ API 后可在此一键发单）');
    return lines.join('\n');
  }

  _buildSellVoiceFact(rule, metric, price, effectiveFloor, pos) {
    const posStr = (pos && pos.qty > 0)
      ? `你持有 ${pos.qty}${pos.unit}，`
      : '';
    return `锁盈抛售紧急警报！${rule.name} 当前报价 ${formatMoney(price, rule.currency)}，回报 ${formatMetric(metric, rule.metricType, rule.currency)}，已经从高点回落跌破保护线 ${formatMetric(effectiveFloor, rule.metricType, rule.currency)}。${posStr}请马上看一眼手机确认是否抛售锁盈。`;
  }

  formatListText({ compact = false } = {}) {
    if (!this.data.rules.length) {
      return compact
        ? ''
        : '🛡 当前还没有设置任何锁盈抛售哨兵哦～\n\n快捷示例：\n• /guard add MX225 10% 9.5%（固定锁盈：到10%上膛，跌破9.5%报警卖）\n• /guard trail MX225 8% 1.5%（追踪止盈：到8%上膛，高点回撤1.5%报警卖）\n• 或直接说「MX225 收益到10%上膛，跌破9.5%报警抛售」';
    }
    const stateEmoji = {
      watching: '👀 蹲守中',
      armed: '🎯 已上膛(高戒备)',
      confirm: '⚠️ 跌破确认中',
      triggered: '🚨 已触发抛售警报',
      paused: '⏸ 已暂停',
    };
    const lines = [];
    for (let i = 0; i < this.data.rules.length; i += 1) {
      const r = this.data.rules[i];
      const pos = this._getPositionFor(r.symbol);
      const quote = this._getQuoteFor(r.symbol);
      const livePrice = quote && Number(quote.price) > 0 ? Number(quote.price) : r.lastPrice;
      const curMetric = livePrice ? this._computeCurrentMetric(r, livePrice, pos) : r.lastMetric;
      const floor = this.computeEffectiveFloor(r);
      const modeTag = r.mode === 'trailing'
        ? `追踪止盈(回撤${formatDrop(r.trailDrop, r.metricType, r.currency)})`
        : '固定锁盈';

      if (compact) {
        lines.push(`• ${r.name} [${stateEmoji[r.state] || r.state}] ${modeTag}：当前 ${formatMetric(curMetric, r.metricType, r.currency)} ｜ 激活 ${formatMetric(r.armValue, r.metricType, r.currency)} ｜ 保护线 ${formatMetric(floor, r.metricType, r.currency)}`);
        continue;
      }

      lines.push(`${i + 1}. ${r.name}（${r.symbol}） · ${stateEmoji[r.state] || r.state}`);
      lines.push(`   • 策略：${modeTag} ｜ ID: ${r.id}`);
      lines.push(`   • 当前：${formatMetric(curMetric, r.metricType, r.currency)}${livePrice ? `（现价 ${formatMoney(livePrice, r.currency)}）` : ''} ｜ 激活线：${formatMetric(r.armValue, r.metricType, r.currency)}`);
      if (r.state === 'armed' || r.state === 'confirm' || r.state === 'triggered') {
        lines.push(`   • 曾达最高：${formatMetric(r.peakMetric, r.metricType, r.currency)} ｜ 当前保护线：${formatMetric(floor, r.metricType, r.currency)}`);
      } else {
        lines.push(`   • 预计保护线：${formatMetric(floor, r.metricType, r.currency)}（达标上膛后生效）`);
      }
      if (r.triggeredAt) {
        lines.push(`   • 触发时间：${formatHm(r.triggeredAt)}`);
      }
    }
    return lines.join('\n');
  }

  hasHighAlertRules() {
    return this.data.rules.some((r) => r.state === 'armed' || r.state === 'confirm');
  }

  _syncFastPollTimer() {
    if (!this.marketWatch || typeof this.marketWatch.refreshSymbol !== 'function') return;
    const needFast = this.hasHighAlertRules();
    if (needFast && !this.fastPollTimer) {
      this.log(`profit-guard armed fast-poll started (${Math.round(this.fastPollMs / 1000)}s)`);
      this.fastPollTimer = setInterval(() => {
        this._runFastPollTick().catch(() => {});
      }, this.fastPollMs);
      if (this.fastPollTimer.unref) this.fastPollTimer.unref();
    } else if (!needFast && this.fastPollTimer) {
      clearInterval(this.fastPollTimer);
      this.fastPollTimer = null;
      this.log('profit-guard armed fast-poll stopped (no armed rules)');
    }
  }

  async _runFastPollTick() {
    if (this.fastPolling || !this.marketWatch) return;
    const armedSymbols = [...new Set(
      this.data.rules
        .filter((r) => r.state === 'armed' || r.state === 'confirm')
        .map((r) => r.symbol)
    )];
    if (!armedSymbols.length) {
      this._syncFastPollTimer();
      return;
    }
    this.fastPolling = true;
    try {
      const snap = this.marketWatch.getSnapshot ? this.marketWatch.getSnapshot() : null;
      for (const sym of armedSymbols) {
        const curItem = snap && Array.isArray(snap.items) ? snap.items.find((i) => i.symbol === sym) : null;
        // 仅在开盘中加速拉价，休市时避免无效请求
        if (curItem && (curItem.holidayClosed || curItem.isTrading === false)) continue;
        try {
          await this.marketWatch.refreshSymbol(sym, { emitAlerts: false, forceFresh: true });
          const freshSnap = this.marketWatch.getSnapshot();
          const freshItem = freshSnap && Array.isArray(freshSnap.items)
            ? freshSnap.items.find((i) => i.symbol === sym)
            : null;
          if (freshItem && freshItem.ok) {
            this.evaluateQuote(freshItem);
          }
        } catch (err) {
          this.log(`profit-guard fast-poll ${sym} err: ` + ((err && err.message) || err));
        }
      }
    } finally {
      this.fastPolling = false;
    }
  }

  start() {
    this._syncFastPollTimer();
  }

  stop() {
    if (this.fastPollTimer) {
      clearInterval(this.fastPollTimer);
      this.fastPollTimer = null;
    }
  }
}

function createProfitGuardService(options) {
  return new ProfitGuardService(options);
}

module.exports = {
  createProfitGuardService,
  ProfitGuardService,
  parseGuardChatIntent,
  formatMetric,
  formatDrop,
};
