/* ===========================================================================
 * 大肥鱼桌宠 —— 盘前作战简报 (08:45 JST) & 收盘盈亏复盘卡 (15:40 JST)
 * ---------------------------------------------------------------------------
 * 严格按东京时间 (Asia/Tokyo) 工作日触发，避开休市日，持久化防重启重发；
 * 支持手动演练 (/ritual_pre / /ritual_post) 与一键开关 (/ritual_toggle)。
 * =========================================================================== */
'use strict';

const fs = require('fs');
const path = require('path');
const { formatMoney, formatSignedPct } = require('./portfolio_tracker');

function getTokyoClock(nowMs = Date.now()) {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Tokyo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  const map = {};
  for (const p of fmt.formatToParts(new Date(nowMs))) map[p.type] = p.value;
  const hh = Number(map.hour === '24' ? 0 : map.hour);
  const mm = Number(map.minute || 0);
  const isWeekday = !/^(Sat|Sun)$/i.test(String(map.weekday || ''));
  return {
    dayKey: `${map.year}-${map.month}-${map.day}`,
    weekday: map.weekday || '',
    isWeekday,
    hour: hh,
    minute: mm,
    totalMinutes: hh * 60 + mm,
    hm: `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`,
  };
}

class MarketRitualService {
  constructor(options = {}) {
    this.storageFile = options.storageFile || '';
    this.marketWatch = options.marketWatch || null;
    this.portfolioTracker = options.portfolioTracker || null;
    this.profitGuard = options.profitGuard || null;
    this.kabuGateway = options.kabuGateway || null;
    this.aiService = options.aiService || null;
    this.onDeliver = typeof options.onDeliver === 'function' ? options.onDeliver : async () => {};
    this.log = typeof options.log === 'function' ? options.log : () => {};
    this.timer = null;
    this.running = false;
    this.state = this._load();
  }

  _load() {
    const def = {
      enabled: true,
      preMarketHm: '08:45',
      postMarketHm: '15:40',
      lastPreDay: '',
      lastPostDay: '',
    };
    try {
      if (this.storageFile && fs.existsSync(this.storageFile)) {
        const raw = JSON.parse(fs.readFileSync(this.storageFile, 'utf8'));
        if (raw && typeof raw === 'object') return { ...def, ...raw };
      }
    } catch {}
    return def;
  }

  _save() {
    if (!this.storageFile) return;
    try {
      const dir = path.dirname(this.storageFile);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(this.storageFile, JSON.stringify(this.state, null, 2), 'utf8');
    } catch {}
  }

  isEnabled() {
    return this.state.enabled !== false;
  }

  setEnabled(on) {
    this.state.enabled = Boolean(on);
    this._save();
    return this.state.enabled;
  }

  _isJpHolidayClosed(snap) {
    if (!snap || !Array.isArray(snap.items)) return false;
    const jpItems = snap.items.filter((i) => i && (/\.T$/i.test(i.symbol) || i.symbol === '^N225'));
    return jpItems.length > 0 && jpItems.every((i) => i.holidayClosed === true);
  }

  async buildPreMarketBrief({ force = false } = {}) {
    if (this.marketWatch) {
      await this.marketWatch.refreshAll({ emitAlerts: false, forceFresh: true }).catch(() => {});
    }
    const snap = this.marketWatch ? this.marketWatch.getSnapshot() : null;
    if (!force && this._isJpHolidayClosed(snap)) {
      return { skipped: 'jp-holiday' };
    }
    const clk = getTokyoClock();
    const lines = [
      `🌅 盘前作战简报（${clk.dayKey} ${clk.hm} JST · 距东证开盘约 15 分钟）`,
      '━━━━━━━━━━━━━━',
    ];

    // 1. 隔夜美股与汇率风向
    const items = (snap && Array.isArray(snap.items)) ? snap.items : [];
    const overnight = items.filter((i) => i && i.ok && (/(\^DJI|\^IXIC|\^GSPC|JPYCNY|USDJPY|=X)/i.test(i.symbol)));
    if (overnight.length) {
      lines.push('🌍 隔夜外盘与汇率：');
      for (const it of overnight.slice(0, 5)) {
        lines.push(`• ${it.name}：${it.priceText}（${it.changePctText}）`);
      }
    }

    // 2. 持仓盘前基线
    if (this.portfolioTracker && this.portfolioTracker.listTrades(1).length) {
      const qInfo = this.portfolioTracker.getQuotesMap();
      const rep = this.portfolioTracker.computeReport({ quotesMap: qInfo.map, jpyCnyRate: qInfo.jpyCnyRate });
      const pCompact = this.portfolioTracker.formatSummaryText(rep, { compact: true });
      if (pCompact) {
        lines.push('');
        lines.push('💰 当前持仓基线：');
        lines.push(pCompact);
      }
    }

    // 3. 锁盈哨兵戒备状态
    if (this.profitGuard && this.profitGuard.listRules().length) {
      const gCompact = this.profitGuard.formatListText({ compact: true });
      if (gCompact) {
        lines.push('');
        lines.push('🛡 锁盈抛售哨兵：');
        lines.push(gCompact);
      }
    }

    // 4. UFJ kabuステーション 登录巡检
    if (this.kabuGateway) {
      try {
        const probe = await this.kabuGateway.probeOnline('live');
        lines.push('');
        lines.push(probe.online
          ? '🏦 UFJ kabuステーション：🟢 端口 18080 绿灯在线'
          : '🏦 UFJ kabuステーション：⚪ 尚未检测到绿灯（今天若要实盘同步/批单，开盘前记得登录点亮右上角 </>）');
      } catch {}
    }

    return {
      kind: 'pre_market',
      title: `🌅 盘前作战简报 · ${clk.dayKey}`,
      text: lines.join('\n'),
      replyMarkup: {
        inline_keyboard: [[
          { text: '💰 持仓收益', callback_data: 'pos:refresh' },
          { text: '🛡 锁盈哨兵', callback_data: 'grd:refresh' },
          { text: '🏦 UFJ 状态', callback_data: 'kabu:status' },
        ]],
      },
    };
  }

  async buildPostMarketReview({ force = false } = {}) {
    if (this.marketWatch) {
      await this.marketWatch.refreshAll({ emitAlerts: false, forceFresh: true }).catch(() => {});
    }
    const snap = this.marketWatch ? this.marketWatch.getSnapshot() : null;
    if (!force && this._isJpHolidayClosed(snap)) {
      return { skipped: 'jp-holiday' };
    }
    const clk = getTokyoClock();
    const lines = [
      `🌇 东证收盘盈亏复盘卡（${clk.dayKey} ${clk.hm} JST）`,
      '━━━━━━━━━━━━━━',
    ];

    // 1. 日股核心行情
    const items = (snap && Array.isArray(snap.items)) ? snap.items : [];
    const jpList = items.filter((i) => i && i.ok && (/\.T$/i.test(i.symbol) || i.symbol === '^N225' || /JPYCNY/i.test(i.symbol)));
    if (jpList.length) {
      lines.push('📊 收盘核心行情：');
      for (const it of jpList.slice(0, 6)) {
        lines.push(`• ${it.name}：${it.priceText}（${it.changePctText}）`);
      }
    }

    // 2. 今日持仓总盈亏与当日变化
    let posSummaryForAi = '';
    if (this.portfolioTracker && this.portfolioTracker.listTrades(1).length) {
      const qInfo = await this.portfolioTracker.ensureLiveQuotes({ forceFresh: true });
      const rep = this.portfolioTracker.computeReport({ quotesMap: qInfo.map, jpyCnyRate: qInfo.jpyCnyRate });
      lines.push('');
      lines.push('💰 持仓收盘结算：');
      for (const p of rep.positions) {
        if (p.qty <= 0) continue;
        const cnyStr = p.cnyPnl != null ? ` ≈ ${formatMoney(p.cnyPnl, 'CNY', { signed: true })} RMB` : '';
        const dayStr = p.dayPnl != null ? ` ｜ 今日 ${formatMoney(p.dayPnl, p.currency, { signed: true })}` : '';
        const row = `• ${p.name}（${p.qty}${p.unit}）：总浮盈 ${formatMoney(p.unrealizedPnl, p.currency, { signed: true })}（${formatSignedPct(p.unrealizedPct)}）${cnyStr}${dayStr}`;
        lines.push(row);
        posSummaryForAi += row + '\n';
      }
    }

    // 3. 锁盈哨兵收盘巡检
    if (this.profitGuard && this.profitGuard.listRules().length) {
      const gCompact = this.profitGuard.formatListText({ compact: true });
      if (gCompact) {
        lines.push('');
        lines.push('🛡 锁盈哨兵状态：');
        lines.push(gCompact);
      }
    }

    // 4. 轻量 2 句收盘复盘点评（内置 AI，超时 10s 无感跳过）
    if (this.aiService && typeof this.aiService.complete === 'function' && (jpList.length || posSummaryForAi)) {
      try {
        const fact = `收盘行情：\n${jpList.map((i) => `${i.name} ${i.priceText} (${i.changePctText})`).join('；')}\n持仓：\n${posSummaryForAi || '无'}`;
        const aiRes = await this.aiService.complete({
          systemPrompt: '你是主人的私人投资参谋。根据今天东证收盘行情和持仓数据，写出 2 句极精炼的收盘复盘（总计 90 字以内，客观冷静、指出明日关注点，不要免责套话、不要 Markdown 符号）。',
          prompt: fact,
          timeoutMs: 10000,
          maxTokens: 160,
          temperature: 0.5,
        });
        if (aiRes && aiRes.ok && aiRes.text && aiRes.text.trim()) {
          lines.push('');
          lines.push('🧠 参谋收盘速评：');
          lines.push(aiRes.text.trim());
        }
      } catch {}
    }

    return {
      kind: 'post_market',
      title: `🌇 收盘盈亏复盘 · ${clk.dayKey}`,
      text: lines.join('\n'),
      replyMarkup: {
        inline_keyboard: [[
          { text: '💰 详细持仓', callback_data: 'pos:refresh' },
          { text: '🛡 锁盈哨兵', callback_data: 'grd:refresh' },
          { text: '🔄 刷新行情', callback_data: 'mkt:refresh:ALL' },
        ]],
      },
    };
  }

  async tick(nowMs = Date.now()) {
    if (!this.isEnabled() || this.running) return;
    const clk = getTokyoClock(nowMs);
    if (!clk.isWeekday) return;

    // 08:45 ~ 08:52 JST 触发盘前简报
    const wantPre = clk.totalMinutes >= (8 * 60 + 45) && clk.totalMinutes <= (8 * 60 + 55) && this.state.lastPreDay !== clk.dayKey;
    // 15:40 ~ 15:52 JST 触发收盘复盘
    const wantPost = clk.totalMinutes >= (15 * 60 + 40) && clk.totalMinutes <= (15 * 60 + 55) && this.state.lastPostDay !== clk.dayKey;
    if (!wantPre && !wantPost) return;

    this.running = true;
    try {
      if (wantPre) {
        this.state.lastPreDay = clk.dayKey;
        this._save();
        const res = await this.buildPreMarketBrief();
        if (res && !res.skipped && res.text) {
          await this.onDeliver(res);
          this.log('market-ritual delivered pre_market ' + clk.dayKey);
        }
      } else if (wantPost) {
        this.state.lastPostDay = clk.dayKey;
        this._save();
        const res = await this.buildPostMarketReview();
        if (res && !res.skipped && res.text) {
          await this.onDeliver(res);
          this.log('market-ritual delivered post_market ' + clk.dayKey);
        }
      }
    } catch (e) {
      this.log('market-ritual tick err: ' + ((e && e.message) || e));
    } finally {
      this.running = false;
    }
  }

  formatStatusText() {
    return [
      '📆 盘前/收盘每日战报状态',
      `• 自动推送：${this.isEnabled() ? '✅ 已开启（工作日 JST）' : '⛔ 已暂停'}`,
      `• 盘前作战简报：工作日 ${this.state.preMarketHm} JST（上次：${this.state.lastPreDay || '尚未推送'}）`,
      `• 收盘盈亏复盘：工作日 ${this.state.postMarketHm} JST（上次：${this.state.lastPostDay || '尚未推送'}）`,
      '',
      '快捷分支：/ritual_pre 演练盘前 ｜ /ritual_post 演练收盘 ｜ /ritual_toggle 开关',
    ].join('\n');
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => { this.tick().catch(() => {}); }, 60 * 1000);
    if (this.timer.unref) this.timer.unref();
    setTimeout(() => { this.tick().catch(() => {}); }, 15000).unref?.();
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}

function createMarketRitualService(options) {
  return new MarketRitualService(options);
}

module.exports = {
  createMarketRitualService,
  MarketRitualService,
  getTokyoClock,
};
