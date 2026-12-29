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
const vm = require('vm');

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
  'telegram_bot_ext.js',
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

function fileMeta(filePath) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return { sha1: 'MISSING', size: 0, mtimeMs: 0, lines: 0 };
    const buf = fs.readFileSync(filePath);
    const st = fs.statSync(filePath);
    const sha1 = crypto.createHash('sha1').update(buf).digest('hex').slice(0, 8);
    const lines = buf.toString('utf8').split(/\r?\n/).length;
    return { sha1, size: buf.length, mtimeMs: Math.round(st.mtimeMs), lines };
  } catch {
    return { sha1: 'ERR', size: 0, mtimeMs: 0, lines: 0 };
  }
}

function validateJsSyntax(code, filename = 'module.js') {
  try {
    const src = String(code || '').replace(/^#!.*\r?\n/, '');
    if (!src.trim()) return { ok: false, error: 'empty-file' };
    // Wrap in CommonJS function wrapper matching Node's module loader
    new vm.Script(`(function(exports, require, module, __filename, __dirname) {\n${src}\n});`, { filename });
    return { ok: true };
  } catch (e) {
    return { ok: false, error: (e && e.message) || 'syntax-error' };
  }
}

function pickMoreAdvanced(fn, macMeta, pcMeta, { blueprintMode = 'mac-primary' } = {}) {
  const m = macMeta || { sha1: 'MISSING', size: 0, mtimeMs: 0, lines: 0 };
  const p = pcMeta || { sha1: 'MISSING', size: 0, mtimeMs: 0, lines: 0 };
  if (m.sha1 === p.sha1) return { winner: null, reason: 'identical' };
  if (m.sha1 === 'MISSING' && p.sha1 !== 'MISSING' && p.sha1 !== 'ERR') {
    return { winner: 'pc', direction: 'PC→Mac', reason: 'Mac 缺失该模块' };
  }
  if (p.sha1 === 'MISSING' && m.sha1 !== 'MISSING' && m.sha1 !== 'ERR') {
    return { winner: 'mac', direction: 'Mac→PC', reason: 'PC 缺失该模块' };
  }
  if (m.sha1 === 'ERR' || p.sha1 === 'ERR') return { winner: null, blocked: 'read-error' };

  // Mac-Primary Blueprint Mode: Mac mini is the authoritative source; ASUS PC aligns to Mac
  if (blueprintMode === 'mac-primary') {
    if (p.size > 500 && m.size < p.size * 0.6) {
      return {
        winner: null,
        blocked: `安全拦截：Mac 蓝本(${m.size}B)比 PC(${p.size}B)缩小超40%，请人工确认`,
      };
    }
    return { winner: 'mac', direction: 'Mac→PC', reason: '以 Mac mini 主中枢蓝本为准同步 ASUS 端' };
  }

  let winner = 'pc';
  let reason = '';
  const dt = Number(p.mtimeMs || 0) - Number(m.mtimeMs || 0);
  if (Math.abs(dt) >= 3000) {
    winner = dt > 0 ? 'pc' : 'mac';
    const diffMin = Math.max(1, Math.round(Math.abs(dt) / 60000));
    reason = `${winner === 'pc' ? 'PC' : 'Mac'} 版更新更晚（领先约 ${diffMin} 分钟）`;
  } else if (Number(p.lines || 0) !== Number(m.lines || 0)) {
    winner = Number(p.lines || 0) > Number(m.lines || 0) ? 'pc' : 'mac';
    reason = `${winner === 'pc' ? 'PC' : 'Mac'} 版代码行数更多（${p.lines} vs ${m.lines}）`;
  } else {
    winner = Number(p.size || 0) >= Number(m.size || 0) ? 'pc' : 'mac';
    reason = `${winner === 'pc' ? 'PC' : 'Mac'} 版体积更完整`;
  }

  const winMeta = winner === 'pc' ? p : m;
  const loseMeta = winner === 'pc' ? m : p;
  if (loseMeta.size > 500 && winMeta.size < loseMeta.size * 0.6) {
    return {
      winner: null,
      blocked: `安全拦截：候选新版(${winMeta.size}B)比旧版(${loseMeta.size}B)缩小超40%，请人工确认`,
    };
  }
  return { winner, direction: winner === 'pc' ? 'PC→Mac' : 'Mac→PC', reason };
}

/**
 * Build a strictly zero-secret structural manifest for either Mac mini or Windows PC.
 */
function buildSyncManifest({ appDir, dataDir, hostLabel = '' }) {
  const uaDir = path.join(dataDir, 'user-accounts');
  const modules = {};
  const moduleMeta = {};
  for (const fn of CORE_JS_MODULES) {
    const meta = fileMeta(path.join(appDir, fn));
    modules[fn] = meta.sha1;
    moduleMeta[fn] = meta;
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
    moduleMeta,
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
  autoSync = true,
  fetchPcManifest,
  pullPcModuleFile,
  pushPcModuleFile,
  pullPcDataFile,
  pushPcDataFile,
  onAutoSynced,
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

  function saveMacDataCheckpoint(key, fp) {
    try {
      if (!fs.existsSync(fp)) return '';
      const ckRoot = path.join(dataDir, 'sync-checkpoints');
      const tag = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 15);
      const ckDir = path.join(ckRoot, tag);
      fs.mkdirSync(ckDir, { recursive: true });
      const dest = path.join(ckDir, `${key}.json`);
      fs.copyFileSync(fp, dest);
      const dirs = fs.readdirSync(ckRoot).sort();
      while (dirs.length > 10) {
        const old = dirs.shift();
        try { fs.rmSync(path.join(ckRoot, old), { recursive: true, force: true }); } catch {}
      }
      return dest;
    } catch { return ''; }
  }

  async function autoMirrorOperationalData(macM, pcM) {
    if (typeof pullPcDataFile !== 'function' || typeof pushPcDataFile !== 'function') return [];
    const dataSynced = [];
    const md = (macM && macM.data) || {};
    const pd = (pcM && pcM.data) || {};
    const uaDir = path.join(dataDir, 'user-accounts');

    // 1. Ledger: richer/newer wins with automatic target checkpoint
    const ml = md.ledger || {};
    const pl = pd.ledger || {};
    if (ml.entries !== pl.entries || ml.mufg !== pl.mufg || ml.smbc !== pl.smbc) {
      const macPath = path.join(uaDir, 'expense-ledger.json');
      if (Number(ml.entries || 0) >= Number(pl.entries || 0) && fs.existsSync(macPath)) {
        const macObj = readJsonSafe(macPath, null);
        if (macObj && Array.isArray(macObj.entries)) {
          const r = await pushPcDataFile('ledger', macObj);
          if (r && r.ok) {
            dataSynced.push({ file: 'expense-ledger.json', direction: 'Mac→PC', reason: `Mac=${ml.entries}条 vs PC=${pl.entries}条` });
            log(`sync-data auto-mirror Mac->PC ledger (${ml.entries} vs ${pl.entries})`);
          }
        }
      } else if (Number(pl.entries || 0) > Number(ml.entries || 0)) {
        const pulled = await pullPcDataFile('ledger');
        if (pulled && pulled.ok && pulled.data && Array.isArray(pulled.data.entries)) {
          saveMacDataCheckpoint('ledger', macPath);
          const tmp = macPath + '.sync-tmp';
          fs.writeFileSync(tmp, JSON.stringify(pulled.data, null, 2) + '\n', 'utf8');
          fs.renameSync(tmp, macPath);
          dataSynced.push({ file: 'expense-ledger.json', direction: 'PC→Mac', reason: `PC=${pl.entries}条 vs Mac=${ml.entries}条` });
          log(`sync-data auto-mirror PC->Mac ledger (${pl.entries} vs ${ml.entries})`);
        }
      }
    }

    // 2. Parcels: richer/newer wins (merges non-credential fields only, always checkpointed)
    const mp = md.parcels || {};
    const pp = pd.parcels || {};
    const mTrackSig = (mp.activeTracks || []).join(',');
    const pTrackSig = (pp.activeTracks || []).join(',');
    if (mp.total !== pp.total || mp.activeCount !== pp.activeCount || mTrackSig !== pTrackSig) {
      const macPath = path.join(uaDir, 'mail-parcel.json');
      if (Number(mp.total || 0) >= Number(pp.total || 0) && fs.existsSync(macPath)) {
        const macObj = readJsonSafe(macPath, null);
        if (macObj && Array.isArray(macObj.parcels)) {
          const safePayload = {
            parcels: macObj.parcels,
            processedUids: macObj.processedUids || {},
            pendingDigest: macObj.pendingDigest || [],
            lastScanAt: macObj.lastScanAt || 0,
          };
          const r = await pushPcDataFile('parcels', safePayload);
          if (r && r.ok) {
            dataSynced.push({ file: 'mail-parcel.json', direction: 'Mac→PC', reason: `Mac=${mp.total}条/在途${mp.activeCount} vs PC=${pp.total}条/在途${pp.activeCount}` });
            log(`sync-data auto-mirror Mac->PC parcels (${mp.total} vs ${pp.total})`);
          }
        }
      } else if (Number(pp.total || 0) > Number(mp.total || 0)) {
        const pulled = await pullPcDataFile('parcels');
        if (pulled && pulled.ok && pulled.data && Array.isArray(pulled.data.parcels)) {
          saveMacDataCheckpoint('parcels', macPath);
          const existing = readJsonSafe(macPath, {}) || {};
          const merged = {
            ...existing,
            parcels: pulled.data.parcels,
            processedUids: pulled.data.processedUids || existing.processedUids || {},
            pendingDigest: pulled.data.pendingDigest || existing.pendingDigest || [],
            lastScanAt: pulled.data.lastScanAt || existing.lastScanAt || 0,
          };
          const tmp = macPath + '.sync-tmp';
          fs.writeFileSync(tmp, JSON.stringify(merged, null, 2) + '\n', 'utf8');
          fs.renameSync(tmp, macPath);
          dataSynced.push({ file: 'mail-parcel.json', direction: 'PC→Mac', reason: `PC=${pp.total}条 vs Mac=${mp.total}条` });
          log(`sync-data auto-mirror PC->Mac parcels (${pp.total} vs ${mp.total})`);
        }
      }
    }

    // 3. Partner Journal: newer timestamp ALWAYS wins (regardless of Mac-primary), always checkpointed
    const mj = Number(md.journalLastAt || 0);
    const pj = Number(pd.journalLastAt || 0);
    if (Math.abs(mj - pj) > 60 * 60 * 1000) {
      const macPath = path.join(dataDir, 'partner-journal.json');
      if (pj > mj) {
        const pulled = await pullPcDataFile('journal');
        if (pulled && pulled.ok && Array.isArray(pulled.data) && pulled.data.length) {
          saveMacDataCheckpoint('journal', macPath);
          const tmp = macPath + '.sync-tmp';
          fs.writeFileSync(tmp, JSON.stringify(pulled.data, null, 2) + '\n', 'utf8');
          fs.renameSync(tmp, macPath);
          dataSynced.push({ file: 'partner-journal.json', direction: 'PC→Mac', reason: `PC 领先约 ${Math.round((pj - mj) / 3600000)} 小时` });
          log(`sync-data auto-mirror PC->Mac journal (PC ahead ${Math.round((pj - mj) / 3600000)}h)`);
        }
      } else if (mj > pj && fs.existsSync(macPath)) {
        const macArr = readJsonSafe(macPath, null);
        if (Array.isArray(macArr) && macArr.length) {
          const r = await pushPcDataFile('journal', macArr);
          if (r && r.ok) {
            dataSynced.push({ file: 'partner-journal.json', direction: 'Mac→PC', reason: `Mac 领先约 ${Math.round((mj - pj) / 3600000)} 小时` });
            log(`sync-data auto-mirror Mac->PC journal (Mac ahead ${Math.round((mj - pj) / 3600000)}h)`);
          }
        }
      }
    }

    return dataSynced;
  }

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

      let macM = buildSyncManifest({ appDir, dataDir, hostLabel: 'Mac mini' });
      let cmp = compareManifests(macM, pcRes);
      const autoSynced = [];
      const syncBlocked = [];
      let macUpdated = false;
      let pcUpdated = false;

      // Auto-resolve code module drift: compare which side is more advanced, syntax-check, backup & sync!
      if (autoSync && cmp.codeDiffs.length > 0 && typeof pullPcModuleFile === 'function' && typeof pushPcModuleFile === 'function') {
        const driftedFiles = CORE_JS_MODULES.filter((fn) => {
          const mh = (macM.modules && macM.modules[fn]) || 'MISSING';
          const ph = (pcRes.modules && pcRes.modules[fn]) || 'MISSING';
          return mh !== ph;
        });
        for (const fn of driftedFiles) {
          const mMeta = (macM.moduleMeta && macM.moduleMeta[fn]) || fileMeta(path.join(appDir, fn));
          const pMeta = (pcRes.moduleMeta && pcRes.moduleMeta[fn]) || { sha1: (pcRes.modules && pcRes.modules[fn]) || 'MISSING', size: 0, mtimeMs: 0, lines: 0 };
          const pick = pickMoreAdvanced(fn, mMeta, pMeta);
          if (!pick.winner) {
            if (pick.blocked) syncBlocked.push(`${fn}：${pick.blocked}`);
            continue;
          }
          try {
            if (pick.winner === 'pc') {
              const pulled = await pullPcModuleFile(fn);
              if (!pulled || !pulled.ok || typeof pulled.content !== 'string') {
                syncBlocked.push(`${fn}：从 PC 拉取失败（${(pulled && pulled.error) || 'unknown'}）`);
                continue;
              }
              const syn = validateJsSyntax(pulled.content, fn);
              if (!syn.ok) {
                syncBlocked.push(`${fn}：PC 版语法校验未通过（${syn.error}），已拒绝覆盖`);
                continue;
              }
              const targetPath = path.join(appDir, fn);
              try { if (fs.existsSync(targetPath)) fs.copyFileSync(targetPath, targetPath + '.sync-bak'); } catch {}
              const tmpPath = targetPath + '.sync-tmp';
              fs.writeFileSync(tmpPath, pulled.content, 'utf8');
              fs.renameSync(tmpPath, targetPath);
              if (pulled.mtimeMs) {
                try { const mt = new Date(Number(pulled.mtimeMs)); fs.utimesSync(targetPath, mt, mt); } catch {}
              }
              macUpdated = true;
              autoSynced.push({ file: fn, direction: 'PC→Mac', reason: pick.reason, fromSha: mMeta.sha1, toSha: pMeta.sha1 });
              log(`sync-diff auto-sync PC->Mac ${fn} (${mMeta.sha1} -> ${pMeta.sha1}) ${pick.reason}`);
            } else {
              const srcPath = path.join(appDir, fn);
              const content = fs.readFileSync(srcPath, 'utf8');
              const syn = validateJsSyntax(content, fn);
              if (!syn.ok) {
                syncBlocked.push(`${fn}：Mac 版语法校验未通过（${syn.error}），已拒绝推送`);
                continue;
              }
              const pushed = await pushPcModuleFile(fn, content, mMeta.mtimeMs);
              if (!pushed || !pushed.ok) {
                syncBlocked.push(`${fn}：推送到 PC 失败（${(pushed && pushed.error) || 'unknown'}）`);
                continue;
              }
              pcUpdated = true;
              autoSynced.push({ file: fn, direction: 'Mac→PC', reason: pick.reason, fromSha: pMeta.sha1, toSha: mMeta.sha1 });
              log(`sync-diff auto-sync Mac->PC ${fn} (${pMeta.sha1} -> ${mMeta.sha1}) ${pick.reason}`);
            }
          } catch (err) {
            syncBlocked.push(`${fn}：自动同步异常（${(err && err.message) || err}）`);
          }
        }
        if (autoSynced.length > 0) {
          // Re-verify dual-end state immediately after code sync
          const freshPc = await fetchPcManifest().catch(() => pcRes);
          macM = buildSyncManifest({ appDir, dataDir, hostLabel: 'Mac mini' });
          cmp = compareManifests(macM, (freshPc && freshPc.ok && freshPc.modules) ? freshPc : pcRes);
        }
      }

      // Silently auto-mirror routine operational data (ledger, parcels, partner-journal) to newer/richer version with checkpoints
      // so routine Mac polling & PC journaling never become noisy emergency alarms
      if (autoSync && cmp.dataDiffs.length > 0) {
        const dataMirrored = await autoMirrorOperationalData(macM, pcRes).catch(() => []);
        if (dataMirrored.length > 0) {
          for (const dm of dataMirrored) {
            autoSynced.push({ file: dm.file, direction: dm.direction, reason: dm.reason, fromSha: 'data', toSha: 'synced', isDataMirror: true });
          }
          const freshPc2 = await fetchPcManifest().catch(() => pcRes);
          macM = buildSyncManifest({ appDir, dataDir, hostLabel: 'Mac mini' });
          cmp = compareManifests(macM, (freshPc2 && freshPc2.ok && freshPc2.modules) ? freshPc2 : pcRes);
        }
      }

      if (syncBlocked.length) {
        cmp.allDiffs = [...cmp.allDiffs, ...syncBlocked.map((x) => `🛡️ 自动同步拦截：${x}`)];
        cmp.diffCount = cmp.allDiffs.length;
      }

      const status = cmp.diffCount === 0
        ? (autoSynced.length > 0 ? 'auto_synced_clean' : 'ok_clean')
        : 'drift_detected';
      state.lastCheckedAt = now;
      state.lastStatus = status;
      state.lastPcOnline = true;
      state.lastDiffCount = cmp.diffCount;
      state.lastDiffs = cmp.allDiffs;
      state.lastAutoSynced = autoSynced;
      state.history.push({ at: new Date(now).toISOString(), status, diffCount: cmp.diffCount, autoSyncedCount: autoSynced.length, manual });
      state.history = state.history.slice(-12);

      const codeAutoSynced = autoSynced.filter((x) => !x.isDataMirror);
      if (codeAutoSynced.length > 0 && typeof onAutoSynced === 'function') {
        await onAutoSynced({
          autoSynced: codeAutoSynced,
          macUpdated,
          pcUpdated,
          remainingDiffCount: cmp.diffCount,
          checkedAt: new Date(now).toISOString(),
        }).catch((e) => log('sync-diff onAutoSynced err: ' + ((e && e.message) || e)));
      }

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
            autoSynced,
            checkedAt: new Date(now).toISOString(),
          }).catch((e) => log('sync-diff notify err: ' + ((e && e.message) || e)));
        }
      }
      save();
      log(`sync-diff: ${status} diffs=${cmp.diffCount} autoSynced=${autoSynced.length}${alerted ? ' (alerted)' : ''}${manual ? ' (manual)' : ''}`);
      return {
        ok: true,
        status,
        pcOnline: true,
        diffCount: cmp.diffCount,
        codeDiffs: cmp.codeDiffs,
        dataDiffs: cmp.dataDiffs,
        diffs: cmp.allDiffs,
        autoSynced,
        syncBlocked,
        macUpdated,
        pcUpdated,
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
    if (r.status === 'auto_synced_clean' && Array.isArray(r.autoSynced) && r.autoSynced.length) {
      const sLines = r.autoSynced.map((x, i) => `${i + 1}. \`${x.file}\`（${x.direction} · ${x.reason} · ${x.fromSha}→${x.toSha}）`).join('\n');
      return `🔄 **Mac ↔ 台式机巡检自动对齐完成（已全部同步，0 残余差异）**\n\n${sLines}\n\n• 均已通过 V8 语法校验与防截断安全门禁，无需人工干预`;
    }
    if (r.diffCount === 0) {
      return `✅ **Mac ↔ 台式机双端比对：完全一致（0 差异）**\n• ${CORE_JS_MODULES.length} 个核心代码模块哈希 100% 对齐\n• 提醒、声线、推送开关、账本、快递、二游日历、行情持仓、iCloud CalDAV 全部一致\n• 巡检周期：每 ${state.intervalHours} 小时 + 15 分钟空闲自检（发现差异自动择新同步，台式机未开机自动 pass）`;
    }
    const lines = (r.diffs || []).map((d, i) => `${i + 1}. ${d}`).join('\n');
    const syncedNote = Array.isArray(r.autoSynced) && r.autoSynced.length
      ? `\n\n✅ 本次已自动同步：${r.autoSynced.map((x) => `${x.file}(${x.direction})`).join('、')}`
      : '';
    return `⚠️ **Mac ↔ 台式机双端差异巡检发现 ${r.diffCount} 处待处理项**\n\n${lines}${syncedNote}\n\n• 巡检周期：每 ${state.intervalHours} 小时自动比对（台式机未开机自动 pass）`;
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
  validateJsSyntax,
  pickMoreAdvanced,
  createSyncDiffGuard,
};
