'use strict';

/**
 * Mac mini <-> Windows PC Dual-End Drift Auditor (3-Hour Periodic Guard)
 * ----------------------------------------------------------------------
 * - Runs on Mac mini 24x7 hub every 3 hours (configurable).
 * - If Windows desktop PC is powered off / unreachable: records `pass_pc_offline`
 *   silently and sends ZERO notifications.
 * - If Windows desktop PC is online: fetches `/api/pc/sync-manifest` (strictly
 *   zero-secret structural manifest) and compares 13 core JS modules + critical
 *   user data files against Mac mini.
 * - Silent when 100% clean; alerts Telegram ONLY when real drift is detected
 *   (deduped by diff signature for 6h on periodic runs).
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const CORE_JS_MODULES = Object.freeze([
  'reminder_center.js',
  'agy_bridge.js',
  'mail_parcel_manager.js',
  'parcel_tracker.js',
  'game_calendar.js',
  'game_daily_tracker.js',
  'expense_ledger.js',
  'paypay_csv.js',
  'apple_caldav.js',
  'mobile_notify.js',
  'voice_theater.js',
  'voice_theater_scripts.js',
  'care_guide.js',
  'route_planner.js',
  'market_watch.js',
  'profit_guard.js',
  'kabu_gateway.js',
  'kabu_advisor.js',
  'health_fitness_tracker.js',
]);

function scanRecentFatalLogErrors(dataDir) {
  const candidates = [
    path.join(dataDir, 'hub.log'),
    path.join(dataDir, 'launchd-stderr.log'),
    path.join(dataDir, 'pet-main.log'),
    path.join(dataDir, 'fishpet.log'),
  ];
  const errs = [];
  const fatalRe = /(ReferenceError|TypeError|SyntaxError|UnhandledPromiseRejection|FATAL|EADDRINUSE|deadlock)/i;
  for (const fp of candidates) {
    try {
      if (!fs.existsSync(fp)) continue;
      const st = fs.statSync(fp);
      if (Date.now() - st.mtimeMs > 20 * 60 * 1000) continue;
      const readLen = Math.min(st.size, 32768);
      if (readLen <= 0) continue;
      const fd = fs.openSync(fp, 'r');
      const buf = Buffer.alloc(readLen);
      fs.readSync(fd, buf, 0, readLen, Math.max(0, st.size - readLen));
      fs.closeSync(fd);
      const lines = buf.toString('utf8').split(/\r?\n/).slice(-120);
      for (const ln of lines) {
        if (fatalRe.test(ln) && !/sync-diff|test|probe/i.test(ln)) {
          errs.push(`${path.basename(fp)}: ${ln.trim().slice(0, 110)}`);
        }
      }
    } catch {}
  }
  return errs.slice(-3);
}

function readJsonSafe(filePath, fallback = null) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return fallback;
  }
}

function sha1Short(filePath) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return 'MISSING';
    return crypto.createHash('sha1').update(fs.readFileSync(filePath)).digest('hex').slice(0, 8);
  } catch {
    return 'ERR';
  }
}

/**
 * Build a strictly zero-secret structural manifest for either Mac mini or Windows PC.
 */
function buildSyncManifest({ appDir, dataDir, hostLabel = '' }) {
  const uaDir = path.join(dataDir, 'user-accounts');
  const modules = {};
  for (const fn of CORE_JS_MODULES) {
    modules[fn] = sha1Short(path.join(appDir, fn));
  }

  const rem = readJsonSafe(path.join(dataDir, 'pet-reminders.json'), { items: [] });
  const remItems = Array.isArray(rem && rem.items) ? rem.items : [];
  const reminders = {
    count: remItems.length,
    keys: remItems
      .map((x) => `${String(x.id || '')}|${String(x.label || '').trim()}|${String(x.repeat || 'none')}|${Boolean(x.urgent)}`)
      .sort(),
  };

  const pv = readJsonSafe(path.join(dataDir, 'pet-voice.json'), {});
  const voice = {
    provider: String((pv && pv.provider) || ''),
    voiceId: String((pv && pv.breeze && pv.breeze.voiceId) || ''),
    advisorVoiceId: String((pv && pv.breeze && pv.breeze.advisorVoiceId) || ''),
    advisorSpeed: Number((pv && pv.breeze && pv.breeze.advisorSpeed) || 0),
  };

  const pn = readJsonSafe(path.join(dataDir, 'pet-notify.json'), {});
  const notify = {
    enabled: Boolean(pn && pn.enabled),
    tgEnabled: Boolean(pn && pn.telegram && pn.telegram.enabled),
    sendVoice: Boolean(pn && pn.telegram && pn.telegram.sendVoice),
    barkEnabled: Boolean(pn && pn.bark && pn.bark.enabled),
  };

  const el = readJsonSafe(path.join(uaDir, 'expense-ledger.json'), {});
  const ledger = {
    entries: Array.isArray(el && el.entries) ? el.entries.length : 0,
    mufg: (el && el.accounts && el.accounts.mufg && el.accounts.mufg.balance != null) ? Number(el.accounts.mufg.balance) : null,
    smbc: (el && el.accounts && el.accounts.smbc && el.accounts.smbc.balance != null) ? Number(el.accounts.smbc.balance) : null,
  };

  const mp = readJsonSafe(path.join(uaDir, 'mail-parcel.json'), {});
  const mpList = Array.isArray(mp && mp.parcels) ? mp.parcels : [];
  const activeTracks = mpList
    .filter((p) => p && p.status !== 'delivered' && p.status !== 'archived')
    .map((p) => `${String(p.carrier || '')}:${String(p.trackingNo || '')}`)
    .sort();
  const parcels = {
    total: mpList.length,
    activeCount: activeTracks.length,
    activeTracks,
  };

  const gc = readJsonSafe(path.join(uaDir, 'game-calendar-config.json'), {});
  const gcMap = (gc && gc.games) || gc || {};
  const gamesEnabled = Object.entries(gcMap)
    .filter(([, v]) => v && typeof v === 'object' && v.enabled === true)
    .map(([k]) => k)
    .sort();

  const mw = readJsonSafe(path.join(uaDir, 'market-watch.json'), {});
  const marketSymbols = Array.isArray(mw && mw.symbols)
    ? mw.symbols.map((s) => String((s && (s.code || s.symbol)) || s || '')).filter(Boolean).sort()
    : [];

  const pf = readJsonSafe(path.join(uaDir, 'portfolio.json'), {});
  const pg = readJsonSafe(path.join(uaDir, 'profit-guards.json'), {});
  const pw = readJsonSafe(path.join(uaDir, 'price-watch.json'), {});
  const ics = readJsonSafe(path.join(uaDir, 'apple-ics.json'), {});

  let journalLastAt = 0;
  const pj = readJsonSafe(path.join(dataDir, 'partner-journal.json'), []);
  if (Array.isArray(pj) && pj.length) {
    journalLastAt = Number(pj[pj.length - 1] && pj[pj.length - 1].at) || 0;
  }

  const agy = readJsonSafe(path.join(dataDir, 'agy-bridge.json'), {});
  const deferredCount = Array.isArray(agy && agy.deferredInterjections) ? agy.deferredInterjections.length : 0;
  const agyLastActiveAt = Number((agy && agy.lastActiveAt) || 0);
  const q5 = agy && agy.usageWatch && agy.usageWatch.pendingResets && agy.usageWatch.pendingResets['gemini-5h'];
  const qw = agy && agy.usageWatch && agy.usageWatch.pendingResets && agy.usageWatch.pendingResets['gemini-weekly'];
  const usageLimited = Boolean(
    (q5 && Number.isFinite(Number(q5.lastPct)) && Number(q5.lastPct) <= 5)
    || (qw && Number.isFinite(Number(qw.lastPct)) && Number(qw.lastPct) <= 5)
  );
  let busyFlagAgeSec = 0;
  try {
    const bf = path.join(dataDir, 'agy-busy.flag');
    if (fs.existsSync(bf)) {
      busyFlagAgeSec = Math.round((Date.now() - fs.statSync(bf).mtimeMs) / 1000);
    }
  } catch {}
  const recentErrors = scanRecentFatalLogErrors(dataDir);

  return {
    ok: true,
    hostLabel,
    generatedAt: new Date().toISOString(),
    modules,
    health: {
      deferredCount,
      agyLastActiveAt,
      usageLimited,
      busyFlagAgeSec,
      recentErrors,
    },
    data: {
      reminders,
      voice,
      notify,
      ledger,
      parcels,
      gamesEnabled,
      marketSymbols,
      portfolioTrades: Array.isArray(pf && pf.trades) ? pf.trades.length : 0,
      profitGuardRules: Array.isArray(pg && pg.rules) ? pg.rules.length : 0,
      priceWatchItems: Array.isArray(pw && pw.items) ? pw.items.length : 0,
      caldavEnabled: Boolean(ics && ics.appleCaldav && ics.appleCaldav.enabled && ics.appleCaldav.writeCalendarUrl),
      journalLastAt,
    },
  };
}

function compareManifests(macM, pcM) {
  const codeDiffs = [];
  const dataDiffs = [];

  for (const fn of CORE_JS_MODULES) {
    const mh = (macM.modules && macM.modules[fn]) || 'MISSING';
    const ph = (pcM.modules && pcM.modules[fn]) || 'MISSING';
    if (mh !== ph) {
      codeDiffs.push(`${fn}（Mac=${mh} vs PC=${ph}）`);
    }
  }

  const md = macM.data || {};
  const pd = pcM.data || {};

  // 1. Reminders
  const mRemSet = new Set((md.reminders && md.reminders.keys) || []);
  const pRemSet = new Set((pd.reminders && pd.reminders.keys) || []);
  const onlyMacRem = [...mRemSet].filter((k) => !pRemSet.has(k)).map((k) => k.split('|')[1] || k);
  const onlyPcRem = [...pRemSet].filter((k) => !mRemSet.has(k)).map((k) => k.split('|')[1] || k);
  if (onlyMacRem.length || onlyPcRem.length) {
    const parts = [];
    if (onlyMacRem.length) parts.push(`仅Mac有: ${onlyMacRem.join('、')}`);
    if (onlyPcRem.length) parts.push(`仅PC有: ${onlyPcRem.join('、')}`);
    dataDiffs.push(`⏰ 提醒不一致（${parts.join('；')}）`);
  }

  // 2. Voice profile
  if ((md.voice && md.voice.advisorVoiceId) !== (pd.voice && pd.voice.advisorVoiceId)
    || (md.voice && md.voice.voiceId) !== (pd.voice && pd.voice.voiceId)) {
    dataDiffs.push(`🎙 声线配置不一致（Mac主=${md.voice?.voiceId || '-'} / 参谋=${md.voice?.advisorVoiceId || '-'}；PC主=${pd.voice?.voiceId || '-'} / 参谋=${pd.voice?.advisorVoiceId || '-'}）`);
  }

  // 3. Notify sendVoice flag
  if (Boolean(md.notify && md.notify.sendVoice) !== Boolean(pd.notify && pd.notify.sendVoice)) {
    dataDiffs.push(`🔔 Telegram sendVoice 开关不一致（Mac=${md.notify?.sendVoice} vs PC=${pd.notify?.sendVoice}）`);
  }

  // 4. Ledger entries / balances
  if ((md.ledger && md.ledger.entries) !== (pd.ledger && pd.ledger.entries)
    || (md.ledger && md.ledger.mufg) !== (pd.ledger && pd.ledger.mufg)
    || (md.ledger && md.ledger.smbc) !== (pd.ledger && pd.ledger.smbc)) {
    dataDiffs.push(`💳 账本差异（Mac=${md.ledger?.entries ?? 0}条/MUFG¥${md.ledger?.mufg ?? '-'} vs PC=${pd.ledger?.entries ?? 0}条/MUFG¥${pd.ledger?.mufg ?? '-'}）`);
  }

  // 5. Mail parcels active tracking
  const mTr = JSON.stringify((md.parcels && md.parcels.activeTracks) || []);
  const pTr = JSON.stringify((pd.parcels && pd.parcels.activeTracks) || []);
  if (mTr !== pTr || (md.parcels && md.parcels.total) !== (pd.parcels && pd.parcels.total)) {
    dataDiffs.push(`📦 快递数据差异（Mac=${md.parcels?.total ?? 0}条/在途${md.parcels?.activeCount ?? 0} vs PC=${pd.parcels?.total ?? 0}条/在途${pd.parcels?.activeCount ?? 0}）`);
  }

  // 6. Game calendar
  if (JSON.stringify(md.gamesEnabled || []) !== JSON.stringify(pd.gamesEnabled || [])) {
    dataDiffs.push(`🎮 二游日历开关差异（Mac=[${(md.gamesEnabled || []).join(',')}] vs PC=[${(pd.gamesEnabled || []).join(',')}]）`);
  }

  // 7. Market / portfolio / profit-guard / price-watch / caldav
  if (JSON.stringify(md.marketSymbols || []) !== JSON.stringify(pd.marketSymbols || [])) {
    dataDiffs.push(`📈 自选行情差异（Mac=${(md.marketSymbols || []).length}只 vs PC=${(pd.marketSymbols || []).length}只）`);
  }
  if (md.portfolioTrades !== pd.portfolioTrades) {
    dataDiffs.push(`💰 持仓记录差异（Mac=${md.portfolioTrades} vs PC=${pd.portfolioTrades}）`);
  }
  if (md.profitGuardRules !== pd.profitGuardRules) {
    dataDiffs.push(`🛡 锁盈哨兵差异（Mac=${md.profitGuardRules} vs PC=${pd.profitGuardRules}）`);
  }
  if (md.priceWatchItems !== pd.priceWatchItems) {
    dataDiffs.push(`🛍 海外盯梢差异（Mac=${md.priceWatchItems} vs PC=${pd.priceWatchItems}）`);
  }
  if (Boolean(md.caldavEnabled) !== Boolean(pd.caldavEnabled)) {
    dataDiffs.push(`📅 iCloud CalDAV 状态差异（Mac=${md.caldavEnabled} vs PC=${pd.caldavEnabled}）`);
  }

  // 8. Partner journal lag > 12h
  if (md.journalLastAt && pd.journalLastAt && Math.abs(md.journalLastAt - pd.journalLastAt) > 12 * 3600 * 1000) {
    const hrs = Math.round(Math.abs(md.journalLastAt - pd.journalLastAt) / 3600000);
    dataDiffs.push(`📓 搭档日志滞后约 ${hrs} 小时（${md.journalLastAt > pd.journalLastAt ? 'PC落后' : 'Mac落后'}）`);
  }

  // Health, logs & context queue audit (Rule #20)
  const mh = macM.health || {};
  const ph = pcM.health || {};
  if (Number(ph.deferredCount) > 0 && Number(ph.busyFlagAgeSec) === 0) {
    dataDiffs.push(`PC 端上下文队列存在 ${ph.deferredCount} 条未消费插话（疑似遗漏）`);
  }
  if (Number(mh.deferredCount) > 0 && Number(mh.busyFlagAgeSec) === 0) {
    dataDiffs.push(`Mac 端上下文队列存在 ${mh.deferredCount} 条未消费插话（疑似遗漏）`);
  }
  if (Number(ph.busyFlagAgeSec) > 1200) {
    dataDiffs.push(`PC 端 agy-busy.flag 已滞留 ${Math.round(ph.busyFlagAgeSec / 60)} 分钟（疑似卡锁）`);
  }
  if (Array.isArray(ph.recentErrors) && ph.recentErrors.length) {
    dataDiffs.push(`PC 端近 15 分钟日志异常：${ph.recentErrors[ph.recentErrors.length - 1]}`);
  }
  if (Array.isArray(mh.recentErrors) && mh.recentErrors.length) {
    dataDiffs.push(`Mac 端近 15 分钟日志异常：${mh.recentErrors[mh.recentErrors.length - 1]}`);
  }

  const allDiffs = [
    ...codeDiffs.map((x) => `🧩 代码模块：${x}`),
    ...dataDiffs,
  ];
  const signature = crypto.createHash('sha1').update(allDiffs.join('\n')).digest('hex').slice(0, 12);
  return { codeDiffs, dataDiffs, allDiffs, diffCount: allDiffs.length, signature };
}

function createSyncDiffGuard({
  appDir,
  dataDir,
  stateFile,
  intervalMs = 3 * 60 * 60 * 1000,
  idleIntervalMs = 15 * 60 * 1000,
  fetchPcManifest,
  notifyDrift,
  log = () => {},
} = {}) {
  let state = {
    intervalHours: Number((intervalMs / 3600000).toFixed(2)),
    lastCheckedAt: 0,
    lastStatus: 'never',
    lastPcOnline: null,
    lastDiffCount: 0,
    lastDiffs: [],
    lastAlertAt: 0,
    lastAlertSig: '',
    history: [],
  };

  function load() {
    const raw = readJsonSafe(stateFile, null);
    if (raw && typeof raw === 'object') {
      state = {
        ...state,
        ...raw,
        intervalHours: Number((intervalMs / 3600000).toFixed(2)),
        history: Array.isArray(raw.history) ? raw.history.slice(-12) : [],
      };
    }
  }
  function save() {
    if (!stateFile) return;
    try {
      fs.mkdirSync(path.dirname(stateFile), { recursive: true });
      fs.writeFileSync(stateFile, JSON.stringify(state, null, 2) + '\n', 'utf8');
    } catch (e) {
      log('sync-diff-guard save err: ' + ((e && e.message) || e));
    }
  }
  load();

  let timer = null;
  let bootTimer = null;
  let running = false;

  async function runCheck({ manual = false } = {}) {
    if (running) return { ok: true, skipped: true, reason: 'already-running', state: getStatus() };
    running = true;
    const now = Date.now();
    try {
      const pcRes = await fetchPcManifest();
      if (!pcRes || !pcRes.ok || !pcRes.modules) {
        state.lastCheckedAt = now;
        state.lastStatus = 'pass_pc_offline';
        state.lastPcOnline = false;
        state.lastDiffCount = 0;
        state.lastDiffs = [];
        state.history.push({ at: new Date(now).toISOString(), status: 'pass_pc_offline', diffCount: 0, manual });
        state.history = state.history.slice(-12);
        save();
        log(`sync-diff: pass (Windows PC offline${manual ? ', manual' : ', 3h schedule'})`);
        return {
          ok: true,
          status: 'pass_pc_offline',
          pcOnline: false,
          diffCount: 0,
          diffs: [],
          checkedAt: new Date(now).toISOString(),
        };
      }

      const macM = buildSyncManifest({ appDir, dataDir, hostLabel: 'Mac mini' });
      const cmp = compareManifests(macM, pcRes);
      const status = cmp.diffCount === 0 ? 'ok_clean' : 'drift_detected';
      state.lastCheckedAt = now;
      state.lastStatus = status;
      state.lastPcOnline = true;
      state.lastDiffCount = cmp.diffCount;
      state.lastDiffs = cmp.allDiffs;
      state.history.push({ at: new Date(now).toISOString(), status, diffCount: cmp.diffCount, manual });
      state.history = state.history.slice(-12);

      let alerted = false;
      if (!manual && cmp.diffCount > 0 && typeof notifyDrift === 'function') {
        const sameSigRecently = state.lastAlertSig === cmp.signature && (now - (state.lastAlertAt || 0)) < 6 * 3600 * 1000;
        if (!sameSigRecently) {
          state.lastAlertAt = now;
          state.lastAlertSig = cmp.signature;
          alerted = true;
          await notifyDrift({
            diffCount: cmp.diffCount,
            codeDiffs: cmp.codeDiffs,
            dataDiffs: cmp.dataDiffs,
            diffs: cmp.allDiffs,
            checkedAt: new Date(now).toISOString(),
          }).catch((e) => log('sync-diff notify err: ' + ((e && e.message) || e)));
        }
      }
      save();
      log(`sync-diff: ${status} diffs=${cmp.diffCount}${alerted ? ' (alerted)' : ''}${manual ? ' (manual)' : ''}`);
      return {
        ok: true,
        status,
        pcOnline: true,
        diffCount: cmp.diffCount,
        codeDiffs: cmp.codeDiffs,
        dataDiffs: cmp.dataDiffs,
        diffs: cmp.allDiffs,
        alerted,
        checkedAt: new Date(now).toISOString(),
      };
    } finally {
      running = false;
    }
  }

  function formatReport(res) {
    const r = res || {};
    const nextMin = state.lastCheckedAt
      ? Math.max(1, Math.round((state.lastCheckedAt + intervalMs - Date.now()) / 60000))
      : Math.round(intervalMs / 60000);
    if (r.status === 'pass_pc_offline') {
      return `⏭️ **Mac ↔ 台式机双端比对：PASS（台式机未启动/离线）**\n• 巡检周期：每 ${state.intervalHours} 小时自动比对一次，台式机未开机时静默跳过\n• 下次巡检：约 ${nextMin} 分钟后`;
    }
    if (r.diffCount === 0) {
      return `✅ **Mac ↔ 台式机双端比对：完全一致（0 差异）**\n• 13 个核心代码模块哈希 100% 对齐\n• 提醒、声线、推送开关、账本、快递、二游日历、行情持仓、iCloud CalDAV 全部一致\n• 巡检周期：每 ${state.intervalHours} 小时自动比对一次（台式机未开机自动 pass）`;
    }
    const lines = (r.diffs || []).map((d, i) => `${i + 1}. ${d}`).join('\n');
    return `⚠️ **Mac ↔ 台式机双端差异巡检发现 ${r.diffCount} 处不一致**\n\n${lines}\n\n• 巡检周期：每 ${state.intervalHours} 小时自动比对（台式机未开机自动 pass）`;
  }

  function getStatus() {
    return {
      ...state,
      nextCheckAt: state.lastCheckedAt ? new Date(state.lastCheckedAt + intervalMs).toISOString() : null,
      coreModuleCount: CORE_JS_MODULES.length,
    };
  }

  let idleTimer = null;

  function shouldRunIdle15mAudit() {
    try {
      const agy = readJsonSafe(path.join(dataDir, 'agy-bridge.json'), {});
      const lastAct = Number((agy && agy.lastActiveAt) || 0);
      const idleMs = lastAct > 0 ? (Date.now() - lastAct) : idleIntervalMs;
      const q5 = agy && agy.usageWatch && agy.usageWatch.pendingResets && agy.usageWatch.pendingResets['gemini-5h'];
      const qw = agy && agy.usageWatch && agy.usageWatch.pendingResets && agy.usageWatch.pendingResets['gemini-weekly'];
      const limited = Boolean(
        (q5 && Number.isFinite(Number(q5.lastPct)) && Number(q5.lastPct) <= 5)
        || (qw && Number.isFinite(Number(qw.lastPct)) && Number(qw.lastPct) <= 5)
      );
      return limited || idleMs >= idleIntervalMs;
    } catch {
      return true;
    }
  }

  function start() {
    if (timer) return;
    // Initial gentle check 90s after boot only if >= 3h elapsed since last run
    const elapsed = Date.now() - (state.lastCheckedAt || 0);
    if (elapsed >= intervalMs) {
      bootTimer = setTimeout(() => {
        bootTimer = null;
        runCheck({ manual: false }).catch((e) => log('sync-diff boot check err: ' + ((e && e.message) || e)));
      }, 90_000);
      if (typeof bootTimer.unref === 'function') bootTimer.unref();
    }
    timer = setInterval(() => {
      runCheck({ manual: false }).catch((e) => log('sync-diff periodic check err: ' + ((e && e.message) || e)));
    }, intervalMs);
    if (typeof timer.unref === 'function') timer.unref();

    // Rule #20: 15-minute self-audit when sustained idle/no-output or rate-limited (pass silently if PC offline)
    idleTimer = setInterval(() => {
      if (!shouldRunIdle15mAudit()) return;
      runCheck({ manual: false, reason: 'idle_15m' }).catch((e) => log('sync-diff 15m audit err: ' + ((e && e.message) || e)));
    }, Math.max(5 * 60 * 1000, idleIntervalMs));
    if (typeof idleTimer.unref === 'function') idleTimer.unref();

    log(`sync-diff-guard armed: interval=${state.intervalHours}h + idle15m=15m (pass silently when PC offline)`);
  }

  function stop() {
    if (bootTimer) { clearTimeout(bootTimer); bootTimer = null; }
    if (timer) { clearInterval(timer); timer = null; }
    if (idleTimer) { clearInterval(idleTimer); idleTimer = null; }
  }

  return {
    CORE_JS_MODULES,
    buildSyncManifest,
    compareManifests,
    runCheck,
    formatReport,
    getStatus,
    start,
    stop,
  };
}

module.exports = {
  CORE_JS_MODULES,
  buildSyncManifest,
  compareManifests,
  createSyncDiffGuard,
};
