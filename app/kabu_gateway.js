/* ===========================================================================
 * 大肥鱼桌宠 —— 三菱UFJ eスマート証券 kabuステーション® 安全交易网关 (kabu_gateway.js)
 * ---------------------------------------------------------------------------
 * 跨平台解耦设计：
 *   • Windows 主力机：直连本机 http://127.0.0.1:18080/kabusapi（本番）或 18081（验证）
 *   • Mac mini 中枢：配置 remoteBaseUrl + remoteToken 无缝指向 VMware Win11 虚机中继
 *
 * 三层风控「资金笼子」护栏：
 *   1) 密码零明文落盘：仅从 Windows DPAPI 加密文件或环境变量读取
 *   2) 默认只读 + 半自动二次确认（提案 Token 3 分钟过期 + 防重放）
 *   3) 硬限额与一键熔断：单笔限额 / 日累计限额 / 标的纯数字白名单 / 紧急停止 (/kabu_stop)
 * =========================================================================== */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

function localDayKey(ts = Date.now()) {
  const d = new Date(ts);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function normalizeJpCode(raw) {
  const s = String(raw || '').trim().toUpperCase();
  if (!s) return '';
  if (/^MX225$/i.test(s)) return '1346';
  if (/^GX225$/i.test(s)) return '632A';
  if (/^(?:上場高配当|高配当)$/i.test(s)) return '1489';
  return s.replace(/\.T$/i, '').replace(/@\d+$/, '');
}

function loadWindowsDpapiFile(filePath) {
  if (process.platform !== 'win32' || !filePath || !fs.existsSync(filePath)) return '';
  try {
    const ps = [
      '$enc = (Get-Content -Raw -LiteralPath $env:KABU_SECRET_FILE).Trim();',
      '$sec = ConvertTo-SecureString $enc;',
      '$ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec);',
      'try { [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr) }',
    ].join(' ');
    const out = execFileSync('powershell.exe', ['-NoProfile', '-Command', ps], {
      env: { ...process.env, KABU_SECRET_FILE: filePath },
      encoding: 'utf8',
      timeout: 6000,
      windowsHide: true,
    });
    return String(out || '').trim();
  } catch {
    return '';
  }
}

function getMacHardwareKey() {
  if (process.platform !== 'darwin') return null;
  try {
    const out = execFileSync('/usr/sbin/ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice'], {
      encoding: 'utf8',
      timeout: 3000,
    });
    const m = out.match(/"IOPlatformUUID"\s*=\s*"([^"]+)"/);
    const uuid = m ? m[1] : '';
    if (!uuid) return null;
    return crypto.createHash('sha256').update('fishpet-kabu-mac-v1:' + uuid).digest();
  } catch {
    return null;
  }
}

function loadMacEncryptedSecret(filePath, fieldName) {
  if (process.platform !== 'darwin' || !filePath || !fs.existsSync(filePath)) return '';
  try {
    const key = getMacHardwareKey();
    if (!key) return '';
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (!raw || !raw.iv || !raw.tag || !raw.ct) return '';
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(raw.iv, 'base64'));
    decipher.setAuthTag(Buffer.from(raw.tag, 'base64'));
    const plain = Buffer.concat([decipher.update(Buffer.from(raw.ct, 'base64')), decipher.final()]).toString('utf8');
    const obj = JSON.parse(plain);
    return String((obj && obj[fieldName]) || '').trim();
  } catch {
    return '';
  }
}

function resolveMacUtmVmIp(vmMac, fallbackHost = '') {
  if (process.platform === 'darwin' && vmMac) {
    try {
      const leases = fs.readFileSync('/var/db/dhcpd_leases', 'utf8');
      const normMac = String(vmMac).toLowerCase().trim();
      const blocks = leases.split('}');
      for (const blk of blocks) {
        if (blk.toLowerCase().includes(normMac)) {
          const m = blk.match(/ip_address\s*=\s*([0-9.]+)/);
          if (m && m[1]) return m[1].trim();
        }
      }
    } catch {}
  }
  return String(fallbackHost || '').trim();
}

class KabuGatewayService {
  constructor(options = {}) {
    this.storageFile = options.storageFile || '';
    this.secretDir = options.secretDir || (this.storageFile ? path.dirname(this.storageFile) : '');
    this.log = typeof options.log === 'function' ? options.log : () => {};
    this.tokenCache = { live: { token: '', at: 0 }, sim: { token: '', at: 0 } };
    this.pendingProposals = new Map(); // token -> proposal
    this.config = this._load();
  }

  _defaultConfig() {
    return {
      version: 1,
      enabled: true,
      remoteBaseUrl: '', // Mac mini 指向 Windows 虚机中继时填写，例如 http://192.168.56.10:18090
      remoteToken: '',
      livePort: 18080,
      simPort: 18081,
      vmHost: '',
      vmMac: '',
      vmLivePort: 18082,
      vmSimPort: 18083,
      allowRealOrder: false, // 默认安全锁：只允许模拟/只读，需显式开启才放行真单
      frozen: false, // 一键紧急熔断状态
      maxOrderJpy: 100000, // 单笔上限（默认 10 万日元）
      maxDailyJpy: 300000, // 单日累计上限（默认 30 万日元）
      whitelist: ['1346', '1570', '1571', '1357', '1489', '632A'],
      dailyUsed: { day: localDayKey(), amountJpy: 0, orderCount: 0 },
      auditLog: [],
    };
  }

  _load() {
    const def = this._defaultConfig();
    try {
      if (this.storageFile && fs.existsSync(this.storageFile)) {
        const raw = JSON.parse(fs.readFileSync(this.storageFile, 'utf8'));
        if (raw && typeof raw === 'object') {
          return {
            ...def,
            ...raw,
            whitelist: Array.isArray(raw.whitelist) ? raw.whitelist : def.whitelist,
            dailyUsed: raw.dailyUsed && typeof raw.dailyUsed === 'object' ? raw.dailyUsed : def.dailyUsed,
            auditLog: Array.isArray(raw.auditLog) ? raw.auditLog.slice(-40) : [],
          };
        }
      }
    } catch (e) {
      this.log('kabu-gateway load err: ' + ((e && e.message) || e));
    }
    return def;
  }

  _save() {
    if (!this.storageFile) return;
    try {
      const dir = path.dirname(this.storageFile);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      const tmp = this.storageFile + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(this.config, null, 2), 'utf8');
      fs.renameSync(tmp, this.storageFile);
    } catch (e) {
      this.log('kabu-gateway save err: ' + ((e && e.message) || e));
    }
  }

  _getApiPassword(env = 'live') {
    const isSim = env === 'sim';
    if (isSim && process.env.KABU_SIM_API_PASSWORD) return String(process.env.KABU_SIM_API_PASSWORD).trim();
    if (!isSim && process.env.KABU_API_PASSWORD) return String(process.env.KABU_API_PASSWORD).trim();
    const cacheKey = isSim ? '_cachedSimApiPass' : '_cachedApiPass';
    if (this[cacheKey]) return this[cacheKey];
    const storageDir = this.storageFile ? path.dirname(this.storageFile) : '';
    const appData = process.env.APPDATA || '';
    const fileNames = isSim ? ['kabu-sim-secret.dpapi', 'kabu-secret.dpapi'] : ['kabu-secret.dpapi'];
    const dirs = [
      this.secretDir,
      storageDir,
      appData ? path.join(appData, 'fishpet', 'user-accounts') : '',
      appData ? path.join(appData, 'fishpet') : '',
      appData ? path.join(appData, 'FishPet') : '',
    ].filter(Boolean);
    const candidates = [];
    for (const fn of fileNames) {
      for (const d of dirs) candidates.push(path.join(d, fn));
    }
    for (const p of Array.from(new Set(candidates))) {
      const val = loadWindowsDpapiFile(p);
      if (val) {
        this[cacheKey] = val;
        return val;
      }
    }
    if (process.platform === 'darwin') {
      const macEncPaths = [
        storageDir ? path.join(storageDir, 'kabu-secrets.mac.enc') : '',
        this.secretDir ? path.join(this.secretDir, 'user-accounts', 'kabu-secrets.mac.enc') : '',
        this.secretDir ? path.join(this.secretDir, 'kabu-secrets.mac.enc') : '',
      ].filter(Boolean);
      const field = isSim ? 'simApiPassword' : 'liveApiPassword';
      for (const p of Array.from(new Set(macEncPaths))) {
        const val = loadMacEncryptedSecret(p, field) || (isSim ? loadMacEncryptedSecret(p, 'liveApiPassword') : '');
        if (val) {
          this[cacheKey] = val;
          return val;
        }
      }
    }
    return '';
  }

  _getTradePassword() {
    if (process.env.KABU_TRADE_PASSWORD) return String(process.env.KABU_TRADE_PASSWORD).trim();
    if (this._cachedTradePass) return this._cachedTradePass;
    const storageDir = this.storageFile ? path.dirname(this.storageFile) : '';
    const appData = process.env.APPDATA || '';
    const candidates = Array.from(new Set([
      this.secretDir ? path.join(this.secretDir, 'kabu-trade-pass.dpapi') : '',
      storageDir ? path.join(storageDir, 'kabu-trade-pass.dpapi') : '',
      appData ? path.join(appData, 'fishpet', 'user-accounts', 'kabu-trade-pass.dpapi') : '',
      appData ? path.join(appData, 'fishpet', 'kabu-trade-pass.dpapi') : '',
      appData ? path.join(appData, 'FishPet', 'kabu-trade-pass.dpapi') : '',
    ].filter(Boolean)));
    for (const p of candidates) {
      const val = loadWindowsDpapiFile(p);
      if (val) {
        this._cachedTradePass = val;
        return val;
      }
    }
    if (process.platform === 'darwin') {
      const macEncPaths = [
        storageDir ? path.join(storageDir, 'kabu-secrets.mac.enc') : '',
        this.secretDir ? path.join(this.secretDir, 'user-accounts', 'kabu-secrets.mac.enc') : '',
        this.secretDir ? path.join(this.secretDir, 'kabu-secrets.mac.enc') : '',
      ].filter(Boolean);
      for (const p of Array.from(new Set(macEncPaths))) {
        const val = loadMacEncryptedSecret(p, 'tradePassword');
        if (val) {
          this._cachedTradePass = val;
          return val;
        }
      }
    }
    return '';
  }

  getBaseUrl(env = 'live') {
    if (this.config.remoteBaseUrl) {
      return String(this.config.remoteBaseUrl).replace(/\/+$/, '') + (env === 'sim' ? '/sim' : '');
    }
    if (this.config.vmHost || this.config.vmMac) {
      const host = resolveMacUtmVmIp(this.config.vmMac, this.config.vmHost);
      if (host) {
        const port = env === 'sim' ? (Number(this.config.vmSimPort) || 18083) : (Number(this.config.vmLivePort) || 18082);
        return `http://${host}:${port}/kabusapi`;
      }
    }
    const port = env === 'sim' ? (this.config.simPort || 18081) : (this.config.livePort || 18080);
    return `http://localhost:${port}/kabusapi`;
  }

  async _reqJson(url, opts = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), opts.timeoutMs || 5000);
    try {
      const headers = {
        'Content-Type': 'application/json',
        ...(opts.headers || {}),
      };
      if (this.config.remoteBaseUrl && this.config.remoteToken) {
        headers['X-Hub-Token'] = this.config.remoteToken;
      }
      const res = await fetch(url, {
        method: opts.method || 'GET',
        headers,
        body: opts.body ? JSON.stringify(opts.body) : undefined,
        signal: controller.signal,
      });
      const text = await res.text();
      let data = null;
      try { data = JSON.parse(text); } catch { data = text; }
      return { ok: res.ok, status: res.status, data };
    } catch (err) {
      return { ok: false, status: 0, error: (err && err.message) || 'connect-failed' };
    } finally {
      clearTimeout(timer);
    }
  }

  async probeOnline(env = 'live') {
    const base = this.getBaseUrl(env);
    const r = await this._reqJson(`${base}/token`, {
      method: 'POST',
      body: { APIPassword: '' },
      timeoutMs: 1800,
    });
    return {
      online: r.status > 0,
      status: r.status,
      baseUrl: base,
      error: r.status > 0 ? '' : (r.error || '端口无响应（kabuステーション 未启动或未开启 API）'),
    };
  }

  async getToken(env = 'live', { forceFresh = false } = {}) {
    const bucket = env === 'sim' ? 'sim' : 'live';
    const cached = this.tokenCache[bucket];
    if (!forceFresh && cached && cached.token && (Date.now() - cached.at < 30 * 60 * 1000)) {
      return { ok: true, token: cached.token };
    }
    const apiPassword = this._getApiPassword(bucket);
    if (!apiPassword) {
      return { ok: false, error: '尚未保存 kabuステーション API 密码（请先在电脑运行 kabu_smoke_test.js --save-secret）' };
    }
    const base = this.getBaseUrl(bucket);
    const r = await this._reqJson(`${base}/token`, {
      method: 'POST',
      body: { APIPassword: apiPassword },
      timeoutMs: 5000,
    });
    if (!r.ok || !r.data || !r.data.Token) {
      return { ok: false, error: `获取 Token 失败（HTTP ${r.status}）：${(r.data && r.data.Message) || r.error || '请确认 kabuステーション 已登录且绿灯亮起'}` };
    }
    this.tokenCache[bucket] = { token: r.data.Token, at: Date.now() };
    return { ok: true, token: r.data.Token };
  }

  async fetchOverview(env = 'live') {
    const bucket = env === 'sim' ? 'sim' : 'live';
    const tok = await this.getToken(bucket);
    if (!tok.ok) return { ok: false, error: tok.error };
    const base = this.getBaseUrl(bucket);
    const headers = { 'X-API-KEY': tok.token };
    const [wallet, marginWallet, cashPos, marginPos, orders] = await Promise.all([
      this._reqJson(`${base}/wallet/cash`, { headers }),
      this._reqJson(`${base}/wallet/margin`, { headers }),
      this._reqJson(`${base}/positions?product=1`, { headers }),
      this._reqJson(`${base}/positions?product=2`, { headers }),
      this._reqJson(`${base}/orders?product=0`, { headers }),
    ]);
    const cashPositions = cashPos.ok && Array.isArray(cashPos.data) ? cashPos.data.map((p) => ({ ...p, _product: 'cash' })) : [];
    const marginPositions = marginPos.ok && Array.isArray(marginPos.data) ? marginPos.data.map((p) => ({ ...p, _product: 'margin' })) : [];
    const positions = [...cashPositions, ...marginPositions];
    return {
      ok: Boolean(wallet.ok || marginWallet.ok || cashPos.ok || marginPos.ok),
      env: bucket,
      wallet: wallet.ok ? wallet.data : null,
      marginWallet: marginWallet.ok ? marginWallet.data : null,
      cashPositions,
      marginPositions,
      positions,
      orders: orders.ok && Array.isArray(orders.data) ? orders.data : [],
      errors: [
        !wallet.ok ? `wallet: HTTP ${wallet.status}` : '',
        !cashPos.ok ? `cashPositions: HTTP ${cashPos.status}` : '',
      ].filter(Boolean),
    };
  }

  _normalizeBoard(raw, fallbackCode = '') {
    if (!raw || typeof raw !== 'object') return null;
    const sells = [];
    const buys = [];
    for (let i = 1; i <= 10; i++) {
      const s = raw[`Sell${i}`];
      if (s && Number(s.Price) > 0) sells.push({ level: i, price: Number(s.Price), qty: Number(s.Qty) || 0, time: s.Time || '' });
      const b = raw[`Buy${i}`];
      if (b && Number(b.Price) > 0) buys.push({ level: i, price: Number(b.Price), qty: Number(b.Qty) || 0, time: b.Time || '' });
    }
    const price = Number(raw.CurrentPrice ?? raw.CalcPrice ?? raw.PreviousClose ?? 0) || 0;
    const prevClose = Number(raw.PreviousClose || 0) || 0;
    const change = raw.ChangePreviousClose != null ? Number(raw.ChangePreviousClose) : (price && prevClose ? price - prevClose : 0);
    const changePct = raw.ChangePreviousClosePer != null ? Number(raw.ChangePreviousClosePer) : (prevClose ? (change / prevClose) * 100 : 0);
    return {
      symbol: String(raw.Symbol || fallbackCode || '').trim(),
      name: String(raw.SymbolName || fallbackCode || '').trim(),
      exchange: Number(raw.Exchange || 1),
      exchangeName: String(raw.ExchangeName || '東証'),
      currentPrice: price,
      currentPriceTime: String(raw.CurrentPriceTime || ''),
      previousClose: prevClose,
      change,
      changePct,
      open: Number(raw.OpeningPrice || 0) || 0,
      high: Number(raw.HighPrice || 0) || 0,
      low: Number(raw.LowPrice || 0) || 0,
      vwap: Number(raw.VWAP || 0) || 0,
      volume: Number(raw.TradingVolume || 0) || 0,
      tradingValue: Number(raw.TradingValue || 0) || 0,
      bidPrice: Number(raw.BidPrice || (buys[0] && buys[0].price) || 0) || 0,
      bidQty: Number(raw.BidQty || (buys[0] && buys[0].qty) || 0) || 0,
      askPrice: Number(raw.AskPrice || (sells[0] && sells[0].price) || 0) || 0,
      askQty: Number(raw.AskQty || (sells[0] && sells[0].qty) || 0) || 0,
      overSellQty: Number(raw.OverSellQty || 0) || 0,
      underBuyQty: Number(raw.UnderBuyQty || 0) || 0,
      sells,
      buys,
    };
  }

  async fetchBoard(symbol, env = 'live') {
    const bucket = env === 'sim' ? 'sim' : 'live';
    const code = normalizeJpCode(symbol);
    if (!code) return { ok: false, error: '标的编码无效' };
    const tok = await this.getToken(bucket);
    if (!tok.ok) return { ok: false, error: tok.error };
    const base = this.getBaseUrl(bucket);
    const r = await this._reqJson(`${base}/board/${encodeURIComponent(code)}@1`, {
      headers: { 'X-API-KEY': tok.token },
      timeoutMs: 7000,
    });
    if (!r.ok || !r.data || typeof r.data !== 'object') {
      return { ok: false, status: r.status, error: (r.data && r.data.Message) || r.error || `HTTP ${r.status}` };
    }
    return { ok: true, env: bucket, board: this._normalizeBoard(r.data, code) };
  }

  getPendingProposals() {
    this._cleanExpiredProposals();
    const out = [];
    for (const p of this.pendingProposals.values()) {
      out.push({
        ...p,
        remainSec: Math.max(0, Math.round((p.expiresAt - Date.now()) / 1000)),
      });
    }
    return out.sort((a, b) => b.createdAt - a.createdAt);
  }

  cancelProposal(token) {
    const key = String(token || '').trim();
    if (!key) return { ok: false, error: '缺少提案编号' };
    const existed = this.pendingProposals.delete(key);
    return { ok: existed, error: existed ? '' : '提案不存在或已过期' };
  }

  async fetchDashboard(env = 'live', extraWatchlist = []) {
    const bucket = env === 'sim' ? 'sim' : 'live';
    this._ensureDailyBucket();
    this._cleanExpiredProposals();
    const [liveP, simP] = await Promise.all([
      this.probeOnline('live'),
      this.probeOnline('sim'),
    ]);
    const guard = {
      allowRealOrder: Boolean(this.config.allowRealOrder),
      frozen: Boolean(this.config.frozen),
      maxOrderJpy: Number(this.config.maxOrderJpy) || 100000,
      maxDailyJpy: Number(this.config.maxDailyJpy) || 300000,
      dailyUsed: { ...this.config.dailyUsed },
      whitelist: Array.isArray(this.config.whitelist) ? [...this.config.whitelist] : [],
      hasApiPass: Boolean(this._getApiPassword()),
      hasTradePass: Boolean(this._getTradePassword()),
    };
    const targetOnline = bucket === 'sim' ? simP.online : liveP.online;
    if (!targetOnline) {
      return {
        ok: false,
        offline: true,
        env: bucket,
        fetchedAt: Date.now(),
        error: `kabuステーション ${bucket === 'sim' ? '検証(18081)' : '本番(18080)'} 离线（请确认桌面软件已登录并亮起右上角 </> 绿灯）`,
        ports: { live: liveP.online, sim: simP.online },
        guard,
        proposals: this.getPendingProposals(),
        auditLog: (this.config.auditLog || []).slice(-15).reverse(),
      };
    }

    const ov = await this.fetchOverview(bucket);
    if (!ov.ok) {
      return {
        ok: false,
        env: bucket,
        fetchedAt: Date.now(),
        error: ov.error || '无法拉取账户概览',
        ports: { live: liveP.online, sim: simP.online },
        guard,
        proposals: this.getPendingProposals(),
        auditLog: (this.config.auditLog || []).slice(-15).reverse(),
      };
    }

    const watchSet = new Set();
    for (const p of (ov.positions || [])) {
      if (p && p.Symbol) watchSet.add(normalizeJpCode(p.Symbol));
    }
    for (const s of ['1346', '632A', '1698', '1489', '1571', '1357', ...(this.config.whitelist || []), ...(Array.isArray(extraWatchlist) ? extraWatchlist : [])]) {
      const code = normalizeJpCode(s);
      if (code) watchSet.add(code);
    }

    const tok = await this.getToken(bucket);
    const base = this.getBaseUrl(bucket);
    const quotes = [];
    if (tok.ok) {
      const syms = Array.from(watchSet).slice(0, 14);
      const settled = await Promise.allSettled(syms.map(async (code) => {
        const r = await this._reqJson(`${base}/board/${encodeURIComponent(code)}@1`, {
          headers: { 'X-API-KEY': tok.token },
          timeoutMs: 6500,
        });
        if (r.ok && r.data && typeof r.data === 'object' && r.data.Symbol) {
          return this._normalizeBoard(r.data, code);
        }
        return null;
      }));
      for (const s of settled) {
        if (s.status === 'fulfilled' && s.value) quotes.push(s.value);
      }
    }

    const cashJpy = Number(ov.wallet && ov.wallet.StockAccountWallet) || 0;
    const marginBuyingPowerJpy = Number(ov.marginWallet && ov.marginWallet.MarginAccountWallet) || 0;
    const depositKeepRate = ov.marginWallet && ov.marginWallet.DepositkeepRate != null
      ? Number(ov.marginWallet.DepositkeepRate)
      : null;
    let valuationJpy = 0;
    let costJpy = 0;
    let pnlJpy = 0;
    let marginPnlJpy = 0;
    for (const p of (ov.cashPositions || ov.positions || [])) {
      const val = Number(p.Valuation) || (Number(p.CurrentPrice || 0) * Number(p.LeavesQty || 0));
      const cost = Number(p.Price || 0) * Number(p.LeavesQty || 0);
      const pnl = p.ProfitLoss != null ? Number(p.ProfitLoss) : (val - cost);
      valuationJpy += val;
      costJpy += cost;
      pnlJpy += pnl;
    }
    for (const mp of (ov.marginPositions || [])) {
      marginPnlJpy += Number(mp.ProfitLoss || 0);
    }
    const pnlPct = costJpy > 0 ? (pnlJpy / costJpy) * 100 : 0;
    return {
      ok: true,
      env: bucket,
      fetchedAt: Date.now(),
      ports: { live: liveP.online, sim: simP.online },
      summary: {
        cashJpy: Math.round(cashJpy),
        marginBuyingPowerJpy: Math.round(marginBuyingPowerJpy),
        depositKeepRate,
        valuationJpy: Math.round(valuationJpy),
        costJpy: Math.round(costJpy),
        pnlJpy: Math.round(pnlJpy),
        marginPnlJpy: Math.round(marginPnlJpy),
        pnlPct: Number(pnlPct.toFixed(2)),
        totalEquityJpy: Math.round(cashJpy + valuationJpy),
        positionCount: (ov.cashPositions || []).length,
        marginPositionCount: (ov.marginPositions || []).length,
        orderCount: (ov.orders || []).length,
      },
      wallet: ov.wallet,
      marginWallet: ov.marginWallet,
      cashPositions: ov.cashPositions || [],
      marginPositions: ov.marginPositions || [],
      positions: ov.positions || [],
      orders: ov.orders || [],
      quotes,
      guard,
      proposals: this.getPendingProposals(),
      auditLog: (this.config.auditLog || []).slice(-15).reverse(),
      errors: ov.errors || [],
    };
  }

  _ensureDailyBucket() {
    const today = localDayKey();
    if (!this.config.dailyUsed || this.config.dailyUsed.day !== today) {
      this.config.dailyUsed = { day: today, amountJpy: 0, orderCount: 0 };
    }
  }

  _cleanExpiredProposals() {
    const now = Date.now();
    for (const [k, v] of this.pendingProposals.entries()) {
      if (!v || v.expiresAt <= now) this.pendingProposals.delete(k);
    }
  }

  /**
   * 校验并生成一张 3 分钟有效的交易提案（半自动批单入口，绝不直接发单）
   * 支持 6 种交易动作：
   *   cash_buy / cash_sell / margin_short (信用新規売·做空) / margin_buy (信用新規買)
   *   margin_cover (信用返済買·平空) / margin_close_long (信用返済売·平多)
   */
  createOrderProposal({
    symbol,
    side = 'sell',
    tradeAction = '',
    qty = 0,
    price = 0,
    orderType = 'market',
    marginTradeType = 3, // 1=制度信用, 2=一般信用(長期), 3=一般信用(デイトレ·免逆日歩)
    holdId = '',
    stopLossPrice = 0,
    env = 'sim',
    reason = '',
  } = {}) {
    this._cleanExpiredProposals();
    this._ensureDailyBucket();
    const code = normalizeJpCode(symbol);
    if (!code) return { ok: false, error: '标的编码无效' };
    if (this.config.frozen) {
      return { ok: false, error: '⛔ UFJ 交易网关已处于紧急熔断冻结状态（发 /kabu unfreeze 解除）' };
    }
    const targetEnv = env === 'live' ? 'live' : 'sim';
    if (targetEnv === 'live' && !this.config.allowRealOrder) {
      return { ok: false, error: '🔒 当前处于「只读/模拟保护模式」，未开放实盘下单权限（如需解锁可发 /kabu real on）' };
    }
    const validActions = ['cash_buy', 'cash_sell', 'margin_short', 'margin_buy', 'margin_cover', 'margin_close_long'];
    const normAction = validActions.includes(String(tradeAction || '').toLowerCase())
      ? String(tradeAction).toLowerCase()
      : (side === 'buy' ? 'cash_buy' : 'cash_sell');
    const isClosing = normAction === 'margin_cover' || normAction === 'margin_close_long' || normAction === 'cash_sell';
    if (!isClosing && !this.config.whitelist.includes(code)) {
      return { ok: false, error: `🚫 标的 ${code} 不在风控白名单内（当前允许：${this.config.whitelist.join('、')}）` };
    }
    const numQty = Number(qty);
    const estPrice = Number(price) || 0;
    if (!Number.isFinite(numQty) || numQty <= 0) {
      return { ok: false, error: '下单数量必须大于 0' };
    }
    const estAmount = estPrice > 0 ? Math.round(numQty * estPrice) : 0;
    // 平仓单(margin_cover/margin_close_long/cash_sell)优先允许风控减仓，新建开仓严格校验资金笼子
    if (!isClosing && estAmount > 0 && estAmount > this.config.maxOrderJpy) {
      return { ok: false, error: `🚫 预估金额 ¥${estAmount.toLocaleString()} 超出单笔资金笼子上限 ¥${this.config.maxOrderJpy.toLocaleString()}` };
    }
    if (!isClosing && estAmount > 0 && (this.config.dailyUsed.amountJpy + estAmount) > this.config.maxDailyJpy) {
      return { ok: false, error: `🚫 将超出今日累计资金笼子上限 ¥${this.config.maxDailyJpy.toLocaleString()}（今日已用 ¥${this.config.dailyUsed.amountJpy.toLocaleString()}）` };
    }

    const resolvedSide = (normAction === 'cash_buy' || normAction === 'margin_buy' || normAction === 'margin_cover') ? 'buy' : 'sell';
    const resolvedMarginType = [1, 2, 3].includes(Number(marginTradeType)) ? Number(marginTradeType) : 3;
    const calcStopLoss = Number(stopLossPrice) > 0
      ? Math.round(Number(stopLossPrice))
      : (normAction === 'margin_short' && estPrice > 0 ? Math.round(estPrice * 1.015) : 0);

    const actionLabels = {
      cash_buy: '现物买进',
      cash_sell: '现物卖出',
      margin_short: '信用卖空(新規売)',
      margin_buy: '信用买多(新規買)',
      margin_cover: '信用平空(返済買)',
      margin_close_long: '信用平多(返済売)',
    };
    const marginLabels = { 1: '制度信用(留意逆日歩)', 2: '一般信用·長期', 3: '一般信用·デイトレ(当日无逆日歩)' };

    const token = crypto.randomBytes(6).toString('hex');
    const proposal = {
      token,
      env: targetEnv,
      symbol: code,
      side: resolvedSide,
      tradeAction: normAction,
      actionLabel: actionLabels[normAction] || normAction,
      marginTradeType: resolvedMarginType,
      marginTradeLabel: marginLabels[resolvedMarginType] || '',
      holdId: String(holdId || '').trim(),
      stopLossPrice: calcStopLoss,
      qty: numQty,
      price: estPrice,
      estAmount,
      orderType: orderType === 'limit' ? 'limit' : 'market',
      reason: String(reason || '').trim(),
      createdAt: Date.now(),
      expiresAt: Date.now() + 3 * 60 * 1000,
    };
    this.pendingProposals.set(token, proposal);
    return { ok: true, proposal };
  }

  /**
   * 仅当用户手动确认按钮点击后才真正调用 /sendorder（支持现物 + 信用卖空/买多/返済平仓）
   */
  async confirmAndSendOrder(token) {
    this._cleanExpiredProposals();
    const proposal = this.pendingProposals.get(String(token || ''));
    if (!proposal) return { ok: false, error: '该交易确认单已过期或已执行' };
    this.pendingProposals.delete(proposal.token);

    if (this.config.frozen) return { ok: false, error: '⛔ 网关已紧急熔断，拒绝执行下单' };
    if (proposal.env === 'live' && !this.config.allowRealOrder) {
      return { ok: false, error: '🔒 实盘下单权限未解锁' };
    }
    const tradePass = this._getTradePassword();
    if (proposal.env === 'live' && !tradePass) {
      return { ok: false, error: '尚未配置交易密码（kabu-trade-pass.dpapi / KABU_TRADE_PASSWORD），拒绝发实盘单' };
    }

    const tok = await this.getToken(proposal.env);
    if (!tok.ok) return { ok: false, error: tok.error };

    const base = this.getBaseUrl(proposal.env);
    const act = proposal.tradeAction || (proposal.side === 'buy' ? 'cash_buy' : 'cash_sell');
    const isMarginNew = act === 'margin_short' || act === 'margin_buy';
    const isMarginClose = act === 'margin_cover' || act === 'margin_close_long';
    const cashMargin = isMarginNew ? 2 : (isMarginClose ? 3 : 1);
    const apiSide = (act === 'cash_buy' || act === 'margin_buy' || act === 'margin_cover') ? '2' : '1';
    const delivType = (act === 'cash_buy' || act === 'margin_cover') ? 2 : 0;

    const fundType = isMarginNew || isMarginClose ? '11' : 'AA'; // AA=信用代用(现物), 11=信用
    let orderExchange = 27; // 東証+（2025+ kabuステーション实盘现物/信用新规标准市场码；旧 1 会报 100378）

    const body = {
      Password: tradePass || 'sim_test_only',
      Symbol: proposal.symbol,
      Exchange: orderExchange,
      SecurityType: 1, // 株式/ETF
      Side: apiSide, // 1=売, 2=買
      CashMargin: cashMargin, // 1=現物, 2=信用新規, 3=信用返済
      DelivType: delivType, // 2=お預り金, 0=指定なし
      FundType: fundType,
      AccountType: 4, // 特定口座
      Qty: proposal.qty,
      FrontOrderType: proposal.orderType === 'limit' ? 20 : 10, // 10=成行, 20=指値
      Price: proposal.orderType === 'limit' ? proposal.price : 0,
      ExpireDay: 0, // 当日
    };
    if (isMarginNew || isMarginClose) {
      body.MarginTradeType = [1, 2, 3].includes(Number(proposal.marginTradeType)) ? Number(proposal.marginTradeType) : 3;
    }
    if (isMarginClose) {
      if (proposal.holdId) {
        body.ClosePositions = [{ HoldID: proposal.holdId, Qty: proposal.qty }];
      } else {
        // 自动向 /positions?product=2 反查真实未平信用建玉 HoldID（FIFO），避免 kabu API 报「建玉が選択されていません」
        let autoClose = [];
        try {
          const wantSide = act === 'margin_cover' ? '1' : '2'; // 平空查空仓(Side=1)，平多查多仓(Side=2)
          const posRes = await this._reqJson(`${base}/positions?product=2&symbol=${encodeURIComponent(proposal.symbol)}&addinfo=false`, {
            headers: { 'X-API-KEY': tok.token },
            timeoutMs: 5000,
          });
          if (posRes.ok && Array.isArray(posRes.data)) {
            let rem = Number(proposal.qty) || 0;
            const matched = posRes.data
              .filter((p) => p && String(p.Symbol) === String(proposal.symbol) && String(p.Side) === wantSide && Number(p.LeavesQty) > 0 && p.ExecutionID)
              .sort((a, b) => Number(a.ExecutionDay || 0) - Number(b.ExecutionDay || 0));
            for (const p of matched) {
              if (rem <= 0) break;
              const take = Math.min(rem, Number(p.LeavesQty));
              if (take > 0) {
                autoClose.push({ HoldID: String(p.ExecutionID), Qty: take });
                if (Number(p.Exchange) > 0) body.Exchange = Number(p.Exchange);
                rem -= take;
              }
            }
          }
        } catch {}
        if (autoClose.length) {
          body.ClosePositions = autoClose;
        } else {
          body.ClosePositionOrder = 0; // 兜底：日付(古い順)・損益(高い順)
        }
      }
    }

    const res = await this._reqJson(`${base}/sendorder`, {
      method: 'POST',
      headers: { 'X-API-KEY': tok.token },
      body,
      timeoutMs: 8000,
    });

    this._ensureDailyBucket();
    if (res.ok && res.data && res.data.Result === 0) {
      if (proposal.env === 'live' && proposal.estAmount > 0 && !isMarginClose) {
        this.config.dailyUsed.amountJpy += proposal.estAmount;
        this.config.dailyUsed.orderCount += 1;
      }
      this.config.auditLog.push({
        at: Date.now(),
        env: proposal.env,
        symbol: proposal.symbol,
        side: proposal.side,
        tradeAction: act,
        qty: proposal.qty,
        price: proposal.price,
        stopLossPrice: proposal.stopLossPrice || 0,
        orderId: res.data.OrderId || null,
        ok: true,
      });
      this.config.auditLog = this.config.auditLog.slice(-40);
      this._save();
      return { ok: true, orderId: res.data.OrderId || '(sim)', proposal, raw: res.data };
    }

    const errDetail = (res.data && (res.data.Message || JSON.stringify(res.data))) || res.error || `HTTP ${res.status}`;
    this.config.auditLog.push({
      at: Date.now(),
      env: proposal.env,
      symbol: proposal.symbol,
      side: proposal.side,
      qty: proposal.qty,
      ok: false,
      error: String(errDetail).slice(0, 120),
    });
    this.config.auditLog = this.config.auditLog.slice(-40);
    this._save();
    return { ok: false, error: `发单失败：${errDetail}`, proposal };
  }

  async emergencyStop() {
    this.config.frozen = true;
    this.pendingProposals.clear();
    this._save();
    // 若本番在线且配齐交易密码，尝试撤销全部可撤未成交挂单
    let canceledCount = 0;
    let cancelNote = '已冻结网关全部下单权限并清空待确认提案';
    try {
      const probe = await this.probeOnline('live');
      const tradePass = this._getTradePassword();
      if (probe.online && tradePass) {
        const ov = await this.fetchOverview('live');
        if (ov.ok && Array.isArray(ov.orders)) {
          const active = ov.orders.filter((o) => o && (o.State === 1 || o.State === 2 || o.State === 3) && o.ID);
          const tok = await this.getToken('live');
          if (tok.ok && active.length) {
            const base = this.getBaseUrl('live');
            for (const o of active) {
              const r = await this._reqJson(`${base}/cancelorder`, {
                method: 'PUT',
                headers: { 'X-API-KEY': tok.token },
                body: { OrderId: o.ID, Password: tradePass },
              });
              if (r.ok) canceledCount += 1;
            }
            cancelNote += `，并已自动撤销 ${canceledCount}/${active.length} 笔未成交挂单`;
          }
        }
      }
    } catch {}
    return { ok: true, frozen: true, canceledCount, note: cancelNote };
  }

  unfreeze() {
    this.config.frozen = false;
    this._save();
    return { ok: true, frozen: false };
  }

  setRealOrderEnabled(enabled) {
    this.config.allowRealOrder = Boolean(enabled);
    this._save();
    return { ok: true, allowRealOrder: this.config.allowRealOrder };
  }

  async formatStatusText() {
    this._ensureDailyBucket();
    const [liveP, simP] = await Promise.all([
      this.probeOnline('live'),
      this.probeOnline('sim'),
    ]);
    const hasApiPass = Boolean(this._getApiPassword());
    const hasTradePass = Boolean(this._getTradePassword());
    return [
      '🏦 三菱UFJ eスマート（kabuステーション®）网关面板',
      `• 本番端口 (18080)：${liveP.online ? '🟢 在线就绪' : '⚪ 离线（未启动或未亮绿灯）'}`,
      `• 验证端口 (18081)：${simP.online ? '🟢 在线就绪' : '⚪ 离线'}`,
      `• 本机加密凭据：API 密码 ${hasApiPass ? '✅' : '⚪ 未存'} ｜ 交易密码 ${hasTradePass ? '✅' : '⚪ 未存'}`,
      `• 风控资金笼子：${this.config.frozen ? '⛔ 已紧急熔断冻结' : (this.config.allowRealOrder ? '⚡ 半自动实盘已解锁（需二次确认）' : '🔒 安全只读/模拟模式')}`,
      `• 限额护栏：单笔 ≤ ¥${this.config.maxOrderJpy.toLocaleString()} ｜ 今日已用 ¥${this.config.dailyUsed.amountJpy.toLocaleString()} / ¥${this.config.maxDailyJpy.toLocaleString()}`,
      `• 白名单标的：${this.config.whitelist.join('、')}`,
      '',
      '快捷指令：/kabu_sync 同步持仓 ｜ /kabu_sim 验证联调 ｜ /kabu_stop 紧急熔断',
    ].join('\n');
  }

  formatOverviewText(ov) {
    if (!ov || !ov.ok) {
      return `⚠️ 无法拉取 UFJ 账户数据：${(ov && ov.error) || '请确认 kabuステーション 已启动并亮起右上角绿灯'}`;
    }
    const envLabel = ov.env === 'sim' ? '验证环境(18081)' : '本番实盘(18080)';
    const lines = [`🏦 UFJ eスマート 实时账户快照（${envLabel}）`];
    if (ov.wallet) {
      const cash = Number(ov.wallet.StockAccountWallet || 0);
      lines.push(`• 现物买力：¥${Math.round(cash).toLocaleString()}`);
    }
    lines.push(`• 当前持仓（${ov.positions.length} 只）：`);
    if (!ov.positions.length) {
      lines.push('  （暂无持仓或验证环境返回空）');
    } else {
      for (const p of ov.positions.slice(0, 12)) {
        const pnl = Number(p.ProfitLoss || 0);
        const sign = pnl >= 0 ? '+' : '';
        lines.push(`  - ${p.Symbol} ${p.SymbolName || ''}：${p.LeavesQty} 股/口 @ ¥${p.Price} → 现价 ¥${p.CurrentPrice}（${sign}¥${Math.round(pnl).toLocaleString()}）`);
      }
    }
    lines.push(`• 当日委托：${ov.orders.length} 笔`);
    return lines.join('\n');
  }
}

function createKabuGateway(options) {
  return new KabuGatewayService(options);
}

module.exports = {
  createKabuGateway,
  KabuGatewayService,
  normalizeJpCode,
};
