'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

function readJsonSafe(file, fallback) {
  try {
    if (fs.existsSync(file)) {
      return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) || fallback;
    }
  } catch {}
  return fallback;
}

function writeJsonAtomic(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp.' + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, file);
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function localDateKey(d = new Date()) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function localMonthKey(d = new Date()) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`;
}

function daysInMonth(ym) {
  const [y, m] = String(ym || localMonthKey()).split('-').map(Number);
  if (!y || !m) return 30;
  return new Date(y, m, 0).getDate();
}

function defaultState() {
  return {
    energy: {
      provider: 'keiyogas',
      contractAmps: 40,
      electricTariff: {
        planName: '京葉ガスでんき マイホームあかり (40A)',
        baseYen: 1123.20,
        tier1LimitKwh: 400,
        tier1Rate: 24.10,
        tier2Rate: 25.96,
        fuelAdjRate: -5.32,
        renewableRate: 3.49,
        dailyBaselineKwh: 9.5,
      },
      gasTariff: {
        planName: '京葉ガス 一般料金 (白井市)',
        tiers: [
          { maxM3: 20, baseYen: 815.10, unitRate: 158.0 },
          { maxM3: 100, baseYen: 1171.50, unitRate: 140.2 },
          { maxM3: 350, baseYen: 1986.60, unitRate: 132.0 },
          { maxM3: 99999, baseYen: 6609.90, unitRate: 118.8 },
        ],
        rawAdjRate: 0,
        dailyBaselineM3: 1.15,
      },
      // Daily or monthly actuals: { date: 'YYYY-MM-DD' or 'YYYY-MM', value: number, yen?: number, source: string }
      electricActuals: [],
      gasActuals: [],
      // Daily HA cumulative energy snapshots keyed by YYYY-MM-DD
      haDailyKwh: {},
    },
    washer: {
      manualStage: 'idle', // idle | washing | spinning | drying | done
      updatedAt: 0,
      note: '',
    },
    floorplan: {
      // Optional user overrides: { [entityIdOrDeviceKey]: roomId }
      bindings: {},
    },
    study: {
      unibankUrl: 'https://jtomball.github.io/unibank-trainer/',
      goals: [],
      checkins: [], // ['YYYY-MM-DD', ...]
      totalSolved: 0,
    },
    subscriptions: [
      { id: 'sub-ur-rent', name: 'UR 住宅房租', dayOfMonth: 25, amountYen: 64600, bank: 'MUFG', category: '房租', enabled: true },
      { id: 'sub-keiyogas', name: '京葉ガス（電気＋ガス）', dayOfMonth: 27, amountYen: 11500, bank: 'MUFG', category: '光熱費', enabled: true },
      { id: 'sub-pension', name: '国民年金（月底最后工作日扣款）', dayOfMonth: 31, amountYen: 17920, bank: 'SMBC', category: '社保年金', enabled: true },
      { id: 'sub-merpay', name: 'メルペイ（煤炉 Pay 月结扣款）', dayOfMonth: 16, amountYen: 0, bank: 'SMBC', category: '信用支付', enabled: true },
      { id: 'sub-fiber', name: '自宅光纤网费', dayOfMonth: 27, amountYen: 4400, bank: 'SMBC', category: '通信費', enabled: true },
    ],
    goodnight: {
      keepOnPatterns: ['mac', 'router', 'fridge', '冰箱', '路由器', 'hub', 'nas'],
      xiaoaiAnnounce: true,
      sleepWindowsPc: true,
    },
    downloads: [],
  };
}

// Compute Keiyo Gas electric bill (JPY, tax included) for given monthly kWh
function calcKeiyoElectricYen(kwh, tariff = {}) {
  const k = Math.max(0, Number(kwh) || 0);
  const base = Number(tariff.baseYen ?? 1123.2);
  const t1Lim = Number(tariff.tier1LimitKwh ?? 400);
  const t1 = Number(tariff.tier1Rate ?? 24.1);
  const t2 = Number(tariff.tier2Rate ?? 25.96);
  const fuel = Number(tariff.fuelAdjRate ?? -5.32);
  const ren = Number(tariff.renewableRate ?? 3.49);
  const energyPart = k <= t1Lim ? k * t1 : (t1Lim * t1 + (k - t1Lim) * t2);
  return Math.max(0, Math.round(base + energyPart + k * (fuel + ren)));
}

// Compute Keiyo Gas bill (JPY, tax included) for given monthly m3
function calcKeiyoGasYen(m3, tariff = {}) {
  const v = Math.max(0, Number(m3) || 0);
  const tiers = Array.isArray(tariff.tiers) && tariff.tiers.length ? tariff.tiers : defaultState().energy.gasTariff.tiers;
  const rawAdj = Number(tariff.rawAdjRate ?? 0);
  let tier = tiers[tiers.length - 1];
  for (const t of tiers) {
    if (v <= Number(t.maxM3)) {
      tier = t;
      break;
    }
  }
  return Math.max(0, Math.round(Number(tier.baseYen || 0) + v * (Number(tier.unitRate || 150) + rawAdj)));
}

function createJarvisModules(deps = {}) {
  const dataDir = deps.dataDir || path.join(os.homedir(), 'fishpet-hub-data');
  const stateFile = path.join(dataDir, 'jarvis-state.json');
  const lectureDataDir = path.join(dataDir, 'lecture-copilot');
  const log = typeof deps.log === 'function' ? deps.log : () => {};

  const activeDownloadProcs = new Map(); // jobId -> ChildProcess
  let deepSeekCache = { ts: 0, data: null };

  function loadState() {
    const def = defaultState();
    const saved = readJsonSafe(stateFile, {});
    return {
      ...def,
      ...saved,
      energy: {
        ...def.energy,
        ...(saved.energy || {}),
        electricTariff: { ...def.energy.electricTariff, ...((saved.energy && saved.energy.electricTariff) || {}) },
        gasTariff: { ...def.energy.gasTariff, ...((saved.energy && saved.energy.gasTariff) || {}) },
        electricActuals: Array.isArray(saved.energy && saved.energy.electricActuals) ? saved.energy.electricActuals : [],
        gasActuals: Array.isArray(saved.energy && saved.energy.gasActuals) ? saved.energy.gasActuals : [],
        haDailyKwh: (saved.energy && saved.energy.haDailyKwh && typeof saved.energy.haDailyKwh === 'object') ? saved.energy.haDailyKwh : {},
      },
      washer: { ...def.washer, ...(saved.washer || {}) },
      floorplan: { ...def.floorplan, ...(saved.floorplan || {}), bindings: { ...((saved.floorplan && saved.floorplan.bindings) || {}) } },
      study: {
        ...def.study,
        ...(saved.study || {}),
        goals: Array.isArray(saved.study && saved.study.goals) ? saved.study.goals : [],
        checkins: Array.isArray(saved.study && saved.study.checkins) ? saved.study.checkins : [],
      },
      subscriptions: Array.isArray(saved.subscriptions) && saved.subscriptions.length ? saved.subscriptions : def.subscriptions,
      goodnight: { ...def.goodnight, ...(saved.goodnight || {}) },
      downloads: Array.isArray(saved.downloads) ? saved.downloads.slice(0, 40) : [],
    };
  }

  let state = loadState();
  function saveState() {
    try {
      writeJsonAtomic(stateFile, state);
    } catch (e) {
      log('jarvis saveState failed: ' + ((e && e.message) || e));
    }
  }

  // -------------------------------------------------------------------------
  // 1. 40A Power Monitor + Washer State + Keiyo Gas Forecast vs Actual Engine
  // -------------------------------------------------------------------------
  function extractPowerAndWasher(haStates = [], rainText = '') {
    const devices = [];
    let totalWatts = 0;
    let smartMeterWatts = null;
    let totalTodayKwh = 0;
    let washerWatts = null;
    let washerEntity = null;

    for (const s of (Array.isArray(haStates) ? haStates : [])) {
      const eid = String(s.entity_id || '');
      const attrs = s.attributes || {};
      const name = String(attrs.friendly_name || eid);
      const unit = String(attrs.unit_of_measurement || '');
      const dc = String(attrs.device_class || '');
      const val = Number(s.state);
      if (Number.isNaN(val)) continue;

      const isPower = dc === 'power' || /^W$/i.test(unit) || /_power$|current_power|instantaneous_power/i.test(eid);
      const isEnergy = dc === 'energy' || /^kWh$/i.test(unit);

      if (isPower) {
        const w = /^kW$/i.test(unit) ? val * 1000 : val;
        const isWholeHome = /smart_meter|b_route|echonet|分電盤|主干|total_power/i.test(eid + name);
        if (isWholeHome) {
          smartMeterWatts = w;
        } else {
          totalWatts += Math.max(0, w);
        }
        devices.push({
          entityId: eid,
          name: name.replace(/\s*(current\s*)?power|\s*功率|\s*消費電力/ig, '').trim() || name,
          watts: Number(w.toFixed(1)),
          amps: Number((w / 100).toFixed(2)),
          wholeHome: isWholeHome,
        });
        if (/washer|laundry|洗衣机|洗濯/i.test(eid + name)) {
          washerWatts = w;
          washerEntity = eid;
        }
      } else if (isEnergy && /today|daily|今日|当日/i.test(eid + name)) {
        totalTodayKwh += Math.max(0, val);
      }
    }

    const effectiveWatts = smartMeterWatts !== null ? smartMeterWatts : totalWatts;
    const effectiveAmps = Number((effectiveWatts / 100).toFixed(2));
    const contractAmps = Number(state.energy.contractAmps || 40);
    const headroomAmps = Number(Math.max(0, contractAmps - effectiveAmps).toFixed(2));
    const hairDryerSafe = headroomAmps >= 12.5; // Standard 1200W dryer ~12A
    const level = effectiveAmps >= 34 ? 'danger' : (effectiveAmps >= 26 ? 'warn' : 'safe');

    // Record today's HA kWh if positive
    const todayKey = localDateKey();
    if (totalTodayKwh > 0 && state.energy.haDailyKwh[todayKey] !== Number(totalTodayKwh.toFixed(2))) {
      state.energy.haDailyKwh[todayKey] = Number(totalTodayKwh.toFixed(2));
      saveState();
    }

    // Washer stage inference
    let washerStage = state.washer.manualStage || 'idle';
    let washerSource = 'manual';
    if (washerWatts !== null) {
      washerSource = 'sensor';
      if (washerWatts < 4) washerStage = 'idle';
      else if (washerWatts < 80) washerStage = 'washing';
      else if (washerWatts < 350) washerStage = 'spinning';
      else washerStage = 'drying';
    }
    const rainBad = /雨|降|傘|湿|雷|雪/.test(String(rainText || '')) && !/无雨|無雨|晴|不会下|不下/.test(String(rainText || ''));
    const balconyAdvice = rainBad
      ? '🌧️ 近期可能有雨，建议室内除湿或烘干'
      : '☀️ 白井近期无降雨告警，可安心阳台晾晒';

    return {
      contractAmps,
      totalWatts: Number(effectiveWatts.toFixed(1)),
      totalAmps: effectiveAmps,
      headroomAmps,
      headroomWatts: Math.round(headroomAmps * 100),
      hairDryerSafe,
      level,
      source: smartMeterWatts !== null ? 'smart_meter_b_route' : (devices.length ? 'tapo_plugs' : 'awaiting_plugs'),
      todayKwh: Number(totalTodayKwh.toFixed(2)),
      devices: devices.sort((a, b) => b.watts - a.watts).slice(0, 12),
      washer: {
        stage: washerStage,
        watts: washerWatts,
        entityId: washerEntity,
        source: washerSource,
        updatedAt: state.washer.updatedAt || 0,
        balconyAdvice,
      },
    };
  }

  function buildKeiyoDualSeries(targetMonth = localMonthKey()) {
    const eTar = state.energy.electricTariff;
    const gTar = state.energy.gasTariff;
    const ym = /^\d{4}-\d{2}$/.test(targetMonth) ? targetMonth : localMonthKey();
    const totalDays = daysInMonth(ym);
    const today = new Date();
    const isCurrentMonth = ym === localMonthKey(today);
    const curDay = isCurrentMonth ? today.getDate() : totalDays;

    // Build daily predicted vs actual for targetMonth
    const eDailyMap = new Map();
    for (const a of state.energy.electricActuals) {
      if (String(a.date || '').startsWith(ym + '-')) {
        eDailyMap.set(a.date, Number(a.value || 0));
      }
    }
    for (const [dk, v] of Object.entries(state.energy.haDailyKwh || {})) {
      if (dk.startsWith(ym + '-') && !eDailyMap.has(dk) && Number(v) > 0) {
        eDailyMap.set(dk, Number(v));
      }
    }
    const gDailyMap = new Map();
    for (const a of state.energy.gasActuals) {
      if (String(a.date || '').startsWith(ym + '-')) {
        gDailyMap.set(a.date, Number(a.value || 0));
      }
    }

    // Dynamic daily forecast rate adapts to observed actuals if available
    const eActualVals = Array.from(eDailyMap.values()).filter((n) => n > 0);
    const eDailyEst = eActualVals.length
      ? (eActualVals.reduce((s, x) => s + x, 0) / eActualVals.length)
      : Number(eTar.dailyBaselineKwh || 9.5);
    const gActualVals = Array.from(gDailyMap.values()).filter((n) => n > 0);
    const gDailyEst = gActualVals.length
      ? (gActualVals.reduce((s, x) => s + x, 0) / gActualVals.length)
      : Number(gTar.dailyBaselineM3 || 1.15);

    const buildDailySeries = (actualMap, dailyEst, calcYen) => {
      const points = [];
      let cumPred = 0;
      let cumAct = 0;
      let hasAnyActual = actualMap.size > 0;
      for (let d = 1; d <= totalDays; d++) {
        const dk = `${ym}-${pad2(d)}`;
        // Slight weekend uplift (+10%) for realistic residential shape
        const dow = new Date(`${dk}T12:00:00`).getDay();
        const factor = (dow === 0 || dow === 6) ? 1.08 : 0.97;
        const predDay = Number((dailyEst * factor).toFixed(2));
        cumPred += predDay;
        const hasAct = actualMap.has(dk);
        if (hasAct) cumAct += actualMap.get(dk);
        points.push({
          label: `${d}日`,
          date: dk,
          predDaily: predDay,
          actDaily: hasAct ? Number(actualMap.get(dk).toFixed(2)) : null,
          predCum: Number(cumPred.toFixed(2)),
          actCum: hasAct ? Number(cumAct.toFixed(2)) : null,
          predCumYen: calcYen(cumPred),
          actCumYen: hasAct ? calcYen(cumAct) : null,
        });
      }
      const monthPredVal = Number(cumPred.toFixed(1));
      const monthPredYen = calcYen(monthPredVal);
      const actualSoFarVal = Number(cumAct.toFixed(1));
      return {
        dailyEst: Number(dailyEst.toFixed(2)),
        hasAnyActual,
        actualDays: actualMap.size,
        actualSoFarVal,
        monthPredVal,
        monthPredYen,
        points,
      };
    };

    // Build 12-month series (Jan..Dec of ym's year, or next year if December & user starts in Jan!)
    const baseYear = Number(ym.slice(0, 4)) || today.getFullYear();
    const seasonFactorE = [1.28, 1.20, 1.02, 0.85, 0.80, 0.92, 1.18, 1.32, 1.10, 0.85, 0.95, 1.22];
    const seasonFactorG = [1.45, 1.38, 1.18, 0.95, 0.78, 0.68, 0.62, 0.58, 0.68, 0.88, 1.15, 1.38];

    const buildMonthlySeries = (actualList, dailyBase, seasonFactors, calcYen) => {
      const byMonth = new Map();
      for (const a of actualList) {
        const mk = String(a.date || '').slice(0, 7);
        if (!mk.startsWith(String(baseYear) + '-')) continue;
        // If entry is exact month ('YYYY-MM'), overwrite; if daily ('YYYY-MM-DD'), sum
        if (a.date.length === 7) {
          byMonth.set(mk, { val: Number(a.value || 0), yen: a.yen != null ? Number(a.yen) : null, exact: true });
        } else {
          const prev = byMonth.get(mk);
          if (!prev || !prev.exact) {
            byMonth.set(mk, { val: (prev ? prev.val : 0) + Number(a.value || 0), yen: null, exact: false });
          }
        }
      }
      const months = [];
      for (let m = 1; m <= 12; m++) {
        const mk = `${baseYear}-${pad2(m)}`;
        const dim = daysInMonth(mk);
        const predVal = Number((dailyBase * dim * seasonFactors[m - 1]).toFixed(1));
        const predYen = calcYen(predVal);
        const act = byMonth.get(mk);
        const actVal = act ? Number(act.val.toFixed(1)) : null;
        const actYen = act ? (act.yen != null ? Math.round(act.yen) : calcYen(act.val)) : null;
        months.push({ label: `${m}月`, month: mk, predVal, predYen, actVal, actYen });
      }
      return months;
    };

    const electricDaily = buildDailySeries(eDailyMap, eDailyEst, (v) => calcKeiyoElectricYen(v, eTar));
    const gasDaily = buildDailySeries(gDailyMap, gDailyEst, (v) => calcKeiyoGasYen(v, gTar));
    const electricMonthly = buildMonthlySeries(state.energy.electricActuals, Number(eTar.dailyBaselineKwh || 9.5), seasonFactorE, (v) => calcKeiyoElectricYen(v, eTar));
    const gasMonthly = buildMonthlySeries(state.energy.gasActuals, Number(gTar.dailyBaselineM3 || 1.15), seasonFactorG, (v) => calcKeiyoGasYen(v, gTar));

    return {
      provider: '京葉ガス (電気＋ガス)',
      month: ym,
      year: baseYear,
      curDay,
      apiNote: '京葉ガス无公开 REST API：电力可接 Tapo P110M / 东电 B-Route 智能电表实时采集，燃气与月度实绩支持一键录入或粘贴ウィズ京葉ガス CSV。',
      electricTariff: eTar,
      gasTariff: gTar,
      electric: {
        unit: 'kWh',
        daily: electricDaily,
        monthly: electricMonthly,
        recentActuals: state.energy.electricActuals.slice(-12).reverse(),
      },
      gas: {
        unit: 'm³',
        daily: gasDaily,
        monthly: gasMonthly,
        recentActuals: state.energy.gasActuals.slice(-12).reverse(),
      },
      combinedMonthPredYen: electricDaily.monthPredYen + gasDaily.monthPredYen,
    };
  }

  function addEnergyReading({ kind = 'electric', date = localDateKey(), value = 0, yen = null, source = 'manual' } = {}) {
    const v = Number(value);
    const dt = String(date || '').trim();
    if (!/^\d{4}-\d{2}(-\d{2})?$/.test(dt)) return { ok: false, error: '日期格式应为 YYYY-MM-DD 或 YYYY-MM' };
    if (Number.isNaN(v) || v < 0) return { ok: false, error: '数值必须为非负数' };
    const list = kind === 'gas' ? state.energy.gasActuals : state.energy.electricActuals;
    const calcYen = kind === 'gas'
      ? calcKeiyoGasYen(v, state.energy.gasTariff)
      : calcKeiyoElectricYen(v, state.energy.electricTariff);
    const entry = {
      date: dt,
      value: Number(v.toFixed(2)),
      yen: yen !== null && yen !== '' && !Number.isNaN(Number(yen)) ? Math.round(Number(yen)) : (dt.length === 7 ? calcYen : null),
      source: String(source || 'manual'),
      updatedAt: Date.now(),
    };
    const idx = list.findIndex((x) => x.date === dt);
    if (idx >= 0) list[idx] = entry;
    else list.push(entry);
    list.sort((a, b) => String(a.date).localeCompare(String(b.date)));
    saveState();
    return { ok: true, entry };
  }

  function importEnergyCsv({ kind = 'electric', csvText = '' } = {}) {
    const lines = String(csvText || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    let imported = 0;
    for (const line of lines) {
      // Accept "2027-01-05, 11.4" or "2027/01/05,11.4,420" or "2027-01,280,8900"
      const cols = line.split(/[,\t;]+/).map((c) => c.trim().replace(/^"|"$/g, ''));
      if (cols.length < 2) continue;
      const rawDate = cols[0].replace(/\//g, '-');
      const mDate = rawDate.match(/^(\d{4})-(\d{1,2})(?:-(\d{1,2}))?$/);
      if (!mDate) continue;
      const normDate = mDate[3] ? `${mDate[1]}-${pad2(mDate[2])}-${pad2(mDate[3])}` : `${mDate[1]}-${pad2(mDate[2])}`;
      const val = Number(String(cols[1]).replace(/[^\d.-]/g, ''));
      const yen = cols[2] ? Number(String(cols[2]).replace(/[^\d.-]/g, '')) : null;
      if (Number.isNaN(val)) continue;
      const r = addEnergyReading({ kind, date: normDate, value: val, yen: Number.isNaN(yen) ? null : yen, source: 'csv' });
      if (r.ok) imported += 1;
    }
    return { ok: imported > 0, imported, error: imported ? '' : '未识别到有效 CSV 行（格式：2027-01-05, 10.5 或 2027-01, 280, 8200）' };
  }

  function updateEnergyConfig(patch = {}) {
    if (patch.contractAmps) state.energy.contractAmps = Number(patch.contractAmps) || 40;
    if (patch.electricTariff && typeof patch.electricTariff === 'object') {
      for (const k of ['baseYen', 'tier1LimitKwh', 'tier1Rate', 'tier2Rate', 'fuelAdjRate', 'renewableRate', 'dailyBaselineKwh']) {
        if (patch.electricTariff[k] !== undefined && !Number.isNaN(Number(patch.electricTariff[k]))) {
          state.energy.electricTariff[k] = Number(patch.electricTariff[k]);
        }
      }
    }
    if (patch.gasTariff && typeof patch.gasTariff === 'object') {
      for (const k of ['rawAdjRate', 'dailyBaselineM3']) {
        if (patch.gasTariff[k] !== undefined && !Number.isNaN(Number(patch.gasTariff[k]))) {
          state.energy.gasTariff[k] = Number(patch.gasTariff[k]);
        }
      }
    }
    saveState();
    return { ok: true, energy: buildKeiyoDualSeries() };
  }

  // -------------------------------------------------------------------------
  // 2. Dual Printer Station (Epson EW-056A + 58mm Thermal Receipt Printer)
  // -------------------------------------------------------------------------
  async function getPrinterStatus() {
    const printerCtrl = deps.printerCtrl;
    if (!printerCtrl) return { ok: false, printers: [], defaultPrinter: '', ink: null };
    const cups = await printerCtrl.detectCupsPrinters().catch(() => ({ ok: false, printers: [], defaultPrinter: '' }));
    const ink = await printerCtrl.refreshInkLevels().catch(() => null);
    const thermal = (cups.printers || []).find((p) => /thermal|pos|58|receipt|bt|xp-|mpt|niimbot|phomemo/i.test(p)) || '';
    const inkjet = (cups.printers || []).find((p) => /epson|ew-056|056a/i.test(p)) || cups.defaultPrinter || '';
    return {
      ok: true,
      printers: cups.printers || [],
      defaultPrinter: cups.defaultPrinter || '',
      inkjetQueue: inkjet,
      thermalQueue: thermal,
      ink: ink && ink.ok ? ink.levels : null,
      note: (cups.printers || []).length
        ? `已发现 ${cups.printers.length} 台 CUPS 打印机`
        : 'Mac mini 暂未添加 CUPS 打印机（在「系统设置 → 打印机与扫描仪」添加 Epson EW-056A 或 58mm 热敏机后即可一键打印）',
    };
  }

  async function printDailyActionReceipt({ calendarEvents = [], parcels = [], rainText = '', energyPredYen = 0 } = {}) {
    const now = new Date();
    const headerDate = `${now.getFullYear()}/${pad2(now.getMonth() + 1)}/${pad2(now.getDate())} ${pad2(now.getHours())}:${pad2(now.getMinutes())}`;
    const streak = computeStudyStreak();
    const lines = [
      '==============================',
      '   J.A.R.V.I.S. DAILY TICKET  ',
      `   ${headerDate}  401室`,
      '==============================',
      '',
      '[今日日程]',
      ...(calendarEvents.length
        ? calendarEvents.slice(0, 6).map((c) => {
            const dt = new Date(c.start);
            const hm = isNaN(dt) ? '' : `${pad2(dt.getMonth() + 1)}/${pad2(dt.getDate())} ${pad2(dt.getHours())}:${pad2(dt.getMinutes())} `;
            return `- ${hm}${String(c.subject || '').slice(0, 22)}`;
          })
        : ['- 今日无日程安排']),
      '',
      `[在途快递 (${parcels.length}件)]`,
      ...(parcels.length
        ? parcels.slice(0, 6).map((p) => `- ${String(p.item || '').slice(0, 20)} (${p.etaDate || p.status})`)
        : ['- 全部快递已签收']),
      '',
      '[刷题与能耗]',
      `- 连续打卡: ${streak} 天 | 累计 ${state.study.totalSolved || 0} 题`,
      `- 京葉ガス本月估算: ¥${Math.round(energyPredYen).toLocaleString()}`,
      ...(rainText ? ['', '[雨云提示]', String(rainText).replace(/\s+/g, ' ').slice(0, 80)] : []),
      '',
      '------------------------------',
      '  HAVE A PRODUCTIVE DAY!      ',
      '==============================',
      '',
    ];
    const receiptText = lines.join('\n');
    const printerCtrl = deps.printerCtrl;
    const status = await getPrinterStatus();
    let printResult = { ok: false, error: '未检测到本地 CUPS 打印机，已生成小票预览' };
    if (printerCtrl && status.printers.length) {
      printResult = await printerCtrl.printTextNote(receiptText, 'JARVIS-Daily-Receipt');
    }
    return { ok: true, printed: Boolean(printResult && printResult.ok), printResult, receiptText };
  }

  // -------------------------------------------------------------------------
  // 3. Remote yt-dlp Download Queue -> /Volumes/HDD/Media/*
  // -------------------------------------------------------------------------
  function resolveDownloadDir(category = 'Downloads') {
    const allowed = { Downloads: 'Downloads', Movies: 'Movies', TV: 'TV', Anime: 'Anime' };
    const sub = allowed[category] || 'Downloads';
    const hddMedia = '/Volumes/HDD/Media';
    if (fs.existsSync(hddMedia)) {
      const dir = path.join(hddMedia, sub);
      fs.mkdirSync(dir, { recursive: true });
      return dir;
    }
    const fallback = path.join(dataDir, 'downloads', sub);
    fs.mkdirSync(fallback, { recursive: true });
    return fallback;
  }

  function findYtDlpBin() {
    const candidates = [
      path.join(os.homedir(), '.local', 'bin', 'yt-dlp'),
      '/opt/homebrew/bin/yt-dlp',
      '/usr/local/bin/yt-dlp',
      'yt-dlp',
    ];
    for (const c of candidates) {
      if (c === 'yt-dlp' || fs.existsSync(c)) return c;
    }
    return 'yt-dlp';
  }

  function enqueueDownload({ url = '', category = 'Downloads', audioOnly = false } = {}) {
    const cleanUrl = String(url || '').trim();
    if (!/^https?:\/\/\S+/i.test(cleanUrl)) {
      return { ok: false, error: '请输入有效的 http/https 视频或音频链接' };
    }
    const destDir = resolveDownloadDir(category);
    const id = 'dl-' + Date.now().toString(36) + '-' + crypto.randomBytes(2).toString('hex');
    const job = {
      id,
      url: cleanUrl,
      category: category || 'Downloads',
      audioOnly: Boolean(audioOnly),
      destDir,
      status: 'running',
      progress: 0,
      speed: '',
      eta: '',
      title: cleanUrl.slice(0, 64),
      error: '',
      createdAt: Date.now(),
      finishedAt: 0,
    };
    state.downloads.unshift(job);
    if (state.downloads.length > 40) state.downloads.length = 40;
    saveState();

    const bin = findYtDlpBin();
    const outTpl = path.join(destDir, '%(title).100s [%(id)s].%(ext)s');
    const args = audioOnly
      ? ['--newline', '-x', '--audio-format', 'mp3', '--audio-quality', '0', '-o', outTpl, cleanUrl]
      : ['--newline', '-f', 'bv*+ba/b', '--merge-output-format', 'mp4', '-o', outTpl, cleanUrl];

    const env = {
      ...process.env,
      PATH: `${path.join(os.homedir(), '.local', 'bin')}:/opt/homebrew/bin:/usr/local/bin:${process.env.PATH || ''}`,
    };

    try {
      const child = spawn(bin, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
      activeDownloadProcs.set(id, child);
      let errBuf = '';

      const parseLine = (line) => {
        const s = String(line || '').trim();
        if (!s) return;
        const destM = s.match(/\[download\]\s+Destination:\s+(.+)/i) || s.match(/\[Merger\]\s+Merging formats into\s+"(.+)"/i);
        if (destM) job.title = path.basename(destM[1]);
        const progM = s.match(/\[download\]\s+([\d.]+)%\s+of\s+\S+(?:\s+at\s+(\S+))?(?:\s+ETA\s+(\S+))?/i);
        if (progM) {
          job.progress = Math.min(100, Number(progM[1]) || 0);
          if (progM[2]) job.speed = progM[2];
          if (progM[3]) job.eta = progM[3];
        }
      };

      child.stdout.on('data', (chunk) => {
        String(chunk).split(/\r?\n/).forEach(parseLine);
      });
      child.stderr.on('data', (chunk) => {
        const txt = String(chunk);
        errBuf = (errBuf + txt).slice(-800);
        txt.split(/\r?\n/).forEach(parseLine);
      });
      child.on('error', (err) => {
        activeDownloadProcs.delete(id);
        job.status = 'failed';
        job.error = (err && err.message) || 'spawn-failed';
        job.finishedAt = Date.now();
        saveState();
      });
      child.on('close', (code) => {
        activeDownloadProcs.delete(id);
        if (job.status === 'cancelled') return;
        if (code === 0) {
          job.status = 'done';
          job.progress = 100;
          job.eta = '00:00';
        } else {
          job.status = 'failed';
          job.error = errBuf.trim().slice(-240) || `exit code ${code}`;
        }
        job.finishedAt = Date.now();
        saveState();
      });
    } catch (e) {
      job.status = 'failed';
      job.error = (e && e.message) || 'spawn-error';
      saveState();
      return { ok: false, error: job.error, job };
    }
    return { ok: true, job };
  }

  function cancelDownload(id) {
    const job = state.downloads.find((j) => j.id === id);
    if (!job) return { ok: false, error: '任务不存在' };
    const proc = activeDownloadProcs.get(id);
    if (proc) {
      job.status = 'cancelled';
      try { proc.kill('SIGTERM'); } catch {}
      activeDownloadProcs.delete(id);
      job.finishedAt = Date.now();
      saveState();
      return { ok: true, job };
    }
    return { ok: false, error: '该任务当前不在运行中' };
  }

  // -------------------------------------------------------------------------
  // 4. Study & Question Bank Hub (Generic: Lecture Copilot + UniBank Trainer)
  // -------------------------------------------------------------------------
  function computeStudyStreak() {
    const set = new Set(state.study.checkins || []);
    if (!set.size) return 0;
    let streak = 0;
    const d = new Date();
    if (!set.has(localDateKey(d))) d.setDate(d.getDate() - 1);
    while (set.has(localDateKey(d))) {
      streak += 1;
      d.setDate(d.getDate() - 1);
    }
    return streak;
  }

  function getStudySnapshot() {
    const today = localDateKey();
    const goals = (state.study.goals || []).map((g) => {
      const targetMs = new Date(`${g.targetDate}T00:00:00`).getTime();
      const daysLeft = Number.isNaN(targetMs) ? null : Math.ceil((targetMs - Date.now()) / 86400000);
      return { ...g, daysLeft };
    });
    let sessionCount = 0;
    let bookCount = 0;
    try {
      const sessDir = path.join(lectureDataDir, 'sessions');
      if (fs.existsSync(sessDir)) sessionCount = fs.readdirSync(sessDir).filter((f) => f.endsWith('.json')).length;
      const booksDir = path.join(lectureDataDir, 'books');
      if (fs.existsSync(booksDir)) bookCount = fs.readdirSync(booksDir).filter((f) => f.endsWith('.json')).length;
    } catch {}
    return {
      unibankUrl: state.study.unibankUrl || 'https://jtomball.github.io/unibank-trainer/',
      streak: computeStudyStreak(),
      checkedInToday: (state.study.checkins || []).includes(today),
      totalSolved: Number(state.study.totalSolved || 0),
      goals,
      lectureStats: { sessionCount, bookCount },
    };
  }

  function searchLectureKnowledge(query = '') {
    const q = String(query || '').trim().toLowerCase();
    if (!q) return { ok: true, query: '', sessions: [], books: [] };
    const sessions = [];
    const books = [];

    const makeSnippet = (text, idx) => {
      const start = Math.max(0, idx - 45);
      const end = Math.min(text.length, idx + q.length + 85);
      return (start > 0 ? '…' : '') + text.slice(start, end).replace(/\s+/g, ' ') + (end < text.length ? '…' : '');
    };

    try {
      const sessDir = path.join(lectureDataDir, 'sessions');
      if (fs.existsSync(sessDir)) {
        for (const f of fs.readdirSync(sessDir).filter((x) => x.endsWith('.json'))) {
          const obj = readJsonSafe(path.join(sessDir, f), null);
          if (!obj) continue;
          const title = obj.title || obj.subject || f.replace(/\.json$/, '');
          const corpus = [
            title,
            obj.summary || '',
            obj.notes || '',
            ...(Array.isArray(obj.segments) ? obj.segments.map((s) => `${s.text || ''} ${s.zh || ''} ${s.ja || ''}`) : []),
            ...(Array.isArray(obj.transcript) ? obj.transcript.map((s) => `${s.text || ''} ${s.zh || ''}`) : []),
          ].join('\n');
          const pos = corpus.toLowerCase().indexOf(q);
          if (pos >= 0) {
            sessions.push({
              id: obj.id || f.replace(/\.json$/, ''),
              title,
              createdAt: obj.createdAt || obj.startedAt || '',
              snippet: makeSnippet(corpus, pos),
            });
          }
        }
      }
    } catch {}

    try {
      const booksDir = path.join(lectureDataDir, 'books');
      if (fs.existsSync(booksDir)) {
        for (const f of fs.readdirSync(booksDir).filter((x) => x.endsWith('.json'))) {
          const obj = readJsonSafe(path.join(booksDir, f), null);
          if (!obj) continue;
          const title = obj.title || obj.filename || f.replace(/\.json$/, '');
          const textParts = [title];
          if (Array.isArray(obj.pages)) {
            for (const p of obj.pages) {
              const txt = String(p.text || p || '');
              const pos = txt.toLowerCase().indexOf(q);
              if (pos >= 0) {
                books.push({
                  id: obj.id || f.replace(/\.json$/, ''),
                  title,
                  page: p.page || p.num || '?',
                  snippet: makeSnippet(txt, pos),
                });
                if (books.length >= 12) break;
              }
            }
          } else if (typeof obj.text === 'string') {
            const pos = obj.text.toLowerCase().indexOf(q);
            if (pos >= 0) {
              books.push({ id: obj.id || f, title, page: '-', snippet: makeSnippet(obj.text, pos) });
            }
          }
          if (books.length >= 12) break;
        }
      }
    } catch {}

    return { ok: true, query, sessions: sessions.slice(0, 12), books: books.slice(0, 12) };
  }

  function handleStudyAction(body = {}) {
    const action = String(body.action || '');
    if (action === 'checkin') {
      const today = localDateKey();
      if (!state.study.checkins.includes(today)) state.study.checkins.push(today);
      const addCount = Math.max(0, Number(body.solvedCount || 0));
      state.study.totalSolved = Number(state.study.totalSolved || 0) + addCount;
      saveState();
      return { ok: true, study: getStudySnapshot() };
    }
    if (action === 'add_goal') {
      const title = String(body.title || '').trim();
      const targetDate = String(body.targetDate || '').trim();
      if (!title || !/^\d{4}-\d{2}-\d{2}$/.test(targetDate)) {
        return { ok: false, error: '请填写目标名称和有效日期 (YYYY-MM-DD)' };
      }
      state.study.goals.push({ id: 'g-' + Date.now().toString(36), title, targetDate });
      saveState();
      return { ok: true, study: getStudySnapshot() };
    }
    if (action === 'remove_goal') {
      state.study.goals = (state.study.goals || []).filter((g) => g.id !== body.id);
      saveState();
      return { ok: true, study: getStudySnapshot() };
    }
    return { ok: false, error: 'unknown-study-action' };
  }

  // -------------------------------------------------------------------------
  // 5. 401 UR 3DK Interactive Floorplan Room Mapping
  // -------------------------------------------------------------------------
  function buildFloorplan401(ha = {}) {
    const rooms = [
      { id: 'balcony', name: '阳台', x: 10, y: 8, w: 340, h: 36, temp: null, hum: null, nightlights: [], controls: [], sensors: [] },
      { id: 'bedroom', name: '卧室 (和室/洋室)', x: 10, y: 48, w: 165, h: 120, temp: null, hum: null, nightlights: [], controls: [], sensors: [] },
      { id: 'study', name: '书房 / 电脑房', x: 185, y: 48, w: 165, h: 120, temp: null, hum: null, nightlights: [], controls: [], sensors: [] },
      { id: 'living_dk', name: '客厅 / DK', x: 10, y: 174, w: 205, h: 108, temp: null, hum: null, nightlights: [], controls: [], sensors: [] },
      { id: 'kitchen', name: '厨房', x: 222, y: 174, w: 128, h: 108, temp: null, hum: null, nightlights: [], controls: [], sensors: [] },
      { id: 'bath_dry', name: '干区 / 浴室', x: 10, y: 288, w: 140, h: 84, temp: null, hum: null, nightlights: [], controls: [], sensors: [] },
      { id: 'toilet', name: '厕所', x: 156, y: 288, w: 86, h: 84, temp: null, hum: null, nightlights: [], controls: [], sensors: [] },
      { id: 'genkan', name: '玄关 / 廊下', x: 248, y: 288, w: 102, h: 84, temp: null, hum: null, nightlights: [], controls: [], sensors: [] },
    ];
    const roomById = new Map(rooms.map((r) => [r.id, r]));
    const bindings = state.floorplan.bindings || {};

    const guessRoomId = (key, name) => {
      if (bindings[key]) return bindings[key];
      const s = String(name || '') + ' ' + String(key || '');
      if (/阳台|balcony|室外|屋外/i.test(s)) return 'balcony';
      if (/床|卧|寝|bed/i.test(s)) return 'bedroom';
      if (/书房|电脑|桌|study|desk|pc/i.test(s)) return 'study';
      if (/厨房|kitchen|电饭煲|水壶/i.test(s)) return 'kitchen';
      if (/干区|浴室|洗面|脱衣|洗|bath|laundry/i.test(s)) return 'bath_dry';
      if (/厕|toilet|马桶|卫/i.test(s)) return 'toilet';
      if (/玄关|门|廊|entry|genkan/i.test(s)) return 'genkan';
      if (/客厅|living|tv|xbox/i.test(s)) return 'living_dk';
      return null;
    };

    // Place climate sensors (paired by deviceKey; unassigned fall back cleanly to bedroom -> study -> living_dk)
    const fallbackClimateRooms = ['bedroom', 'study', 'living_dk', 'bath_dry', 'balcony'];
    let fbIdx = 0;
    const climateByDev = new Map();
    for (const c of (ha.climateSensors || [])) {
      const k = c.deviceKey || c.entityId;
      if (!climateByDev.has(k)) climateByDev.set(k, { key: k, name: c.name, temp: null, hum: null });
      const entry = climateByDev.get(k);
      if (c.kind === 'temperature') entry.temp = c.state;
      else entry.hum = c.state;
    }
    for (const entry of climateByDev.values()) {
      let rid = guessRoomId(entry.key, entry.name);
      if (!rid) {
        rid = fallbackClimateRooms[fbIdx % fallbackClimateRooms.length];
        fbIdx += 1;
      }
      const room = roomById.get(rid);
      if (room) {
        room.temp = entry.temp;
        room.hum = entry.hum;
        room.sensors.push(entry);
      }
    }

    // Place nightlights
    for (const nl of (ha.nightlights || [])) {
      const rid = guessRoomId(nl.name, nl.name) || 'genkan';
      const room = roomById.get(rid);
      if (room) room.nightlights.push(nl);
    }

    // Place controllable HA entities
    for (const ctrl of (ha.controls || [])) {
      const rid = guessRoomId(ctrl.entityId, ctrl.name) || 'living_dk';
      const room = roomById.get(rid);
      if (room) room.controls.push(ctrl);
    }

    return { rooms, bindings };
  }

  function bindFloorplanDevice(deviceKey, roomId) {
    if (!deviceKey || !roomId) return { ok: false, error: 'missing-params' };
    state.floorplan.bindings[String(deviceKey)] = String(roomId);
    saveState();
    return { ok: true, bindings: state.floorplan.bindings };
  }

  // -------------------------------------------------------------------------
  // 6. Subscriptions + AI Quota Sentinel
  // -------------------------------------------------------------------------
  async function getSentinelSnapshot(agyQuota = null) {
    let deepSeek = null;
    const ds = deps.deepSeekBalance;
    if (ds && ds.isConfigured && ds.isConfigured()) {
      if (Date.now() - deepSeekCache.ts > 5 * 60 * 1000 || !deepSeekCache.data) {
        deepSeekCache = { ts: Date.now(), data: await ds.fetchBalance().catch((e) => ({ ok: false, error: e.message })) };
      }
      deepSeek = deepSeekCache.data;
    }

    const today = new Date();
    const curDay = today.getDate();
    const dim = daysInMonth(localMonthKey(today));
    const subs = (state.subscriptions || []).map((s) => {
      const dom = Math.min(31, Math.max(1, Number(s.dayOfMonth || 1)));
      let daysUntil = dom - curDay;
      if (daysUntil < 0) daysUntil = (dim - curDay) + dom;
      return { ...s, daysUntil };
    }).sort((a, b) => a.daysUntil - b.daysUntil);

    const monthlyFixedYen = subs.filter((s) => s.enabled !== false).reduce((sum, s) => sum + Number(s.amountYen || 0), 0);

    return {
      deepSeek,
      deepSeekTopUpUrl: 'https://platform.deepseek.com/top_up',
      agyQuota,
      subscriptions: subs,
      monthlyFixedYen,
    };
  }

  async function refreshDeepSeekBalance() {
    const ds = deps.deepSeekBalance;
    if (!ds || !ds.isConfigured || !ds.isConfigured()) {
      return { ok: false, error: '尚未配置 DeepSeek 查账 API Key', topUpUrl: 'https://platform.deepseek.com/top_up' };
    }
    const res = await ds.fetchBalance().catch((e) => ({ ok: false, error: e.message }));
    deepSeekCache = { ts: Date.now(), data: res };
    return { ...res, topUpUrl: 'https://platform.deepseek.com/top_up' };
  }

  function handleSubscriptionAction(body = {}) {
    const action = String(body.action || '');
    if (action === 'add') {
      const name = String(body.name || '').trim();
      const dayOfMonth = Math.min(31, Math.max(1, Number(body.dayOfMonth || 1)));
      const amountYen = Math.max(0, Number(body.amountYen || 0));
      if (!name) return { ok: false, error: '请填写项目名称' };
      state.subscriptions.push({
        id: 'sub-' + Date.now().toString(36),
        name,
        dayOfMonth,
        amountYen,
        bank: String(body.bank || 'MUFG'),
        category: String(body.category || '固定支出'),
        enabled: true,
      });
      saveState();
      return { ok: true, subscriptions: state.subscriptions };
    }
    if (action === 'remove') {
      state.subscriptions = state.subscriptions.filter((s) => s.id !== body.id);
      saveState();
      return { ok: true, subscriptions: state.subscriptions };
    }
    return { ok: false, error: 'unknown-sub-action' };
  }

  // -------------------------------------------------------------------------
  // 7. Goodnight Macro & Xbox Control
  // -------------------------------------------------------------------------
  async function executeGoodnight({ haUrl, haToken, controlWindowsPc, wolTargets, speakOnMacSpeaker } = {}) {
    const steps = [];
    const keepRe = new RegExp((state.goodnight.keepOnPatterns || ['mac', 'router', 'fridge']).join('|'), 'i');

    if (haUrl && haToken) {
      try {
        const r = await fetch(haUrl + '/api/states', {
          headers: { Authorization: 'Bearer ' + haToken },
          signal: AbortSignal.timeout(5000),
        });
        if (r.ok) {
          const states = await r.json();
          let offCount = 0;
          for (const s of (Array.isArray(states) ? states : [])) {
            const eid = String(s.entity_id || '');
            const dom = eid.split('.')[0];
            const name = String((s.attributes && s.attributes.friendly_name) || eid);
            if ((dom === 'light' || dom === 'switch' || dom === 'fan') && s.state === 'on' && !keepRe.test(eid + name)) {
              await fetch(`${haUrl}/api/services/${dom}/turn_off`, {
                method: 'POST',
                headers: { Authorization: 'Bearer ' + haToken, 'Content-Type': 'application/json' },
                body: JSON.stringify({ entity_id: eid }),
                signal: AbortSignal.timeout(4000),
              }).catch(() => {});
              offCount += 1;
            }
          }
          steps.push(`HA 已关闭 ${offCount} 个照明/开关设备（自动保留常开设备）`);
        }
      } catch (e) {
        steps.push('HA 关灯跳过：' + ((e && e.message) || 'unreachable'));
      }
    }

    if (state.goodnight.sleepWindowsPc && typeof controlWindowsPc === 'function' && Array.isArray(wolTargets) && wolTargets[0]) {
      const pcRes = await controlWindowsPc('display_off', wolTargets[0]).catch(() => ({ ok: false }));
      if (pcRes && pcRes.ok) steps.push('Windows 台式机已熄屏');
      else steps.push('Windows 台式机当前离线或已休眠');
    }

    if (state.goodnight.xiaoaiAnnounce && haUrl && haToken) {
      await fetch(`${haUrl}/api/services/notify/send_message`, {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + haToken, 'Content-Type': 'application/json' },
        body: JSON.stringify({ entity_id: 'notify.xiaomi_cn_986618023_l05c_play_text_a_5_3', message: '晚安，全屋设备已切入夜间睡眠模式，好好休息。' }),
        signal: AbortSignal.timeout(5000),
      }).catch(() => {});
      steps.push('小爱音箱已轻声晚安播报');
    } else if (typeof speakOnMacSpeaker === 'function') {
      speakOnMacSpeaker('晚安，全屋已切入睡眠模式。').catch(() => {});
    }

    return { ok: true, steps };
  }

  return {
    extractPowerAndWasher,
    buildKeiyoDualSeries,
    addEnergyReading,
    importEnergyCsv,
    updateEnergyConfig,
    setWasherManualStage(stage) {
      state.washer.manualStage = String(stage || 'idle');
      state.washer.updatedAt = Date.now();
      saveState();
      return { ok: true, washer: state.washer };
    },
    getPrinterStatus,
    printDailyActionReceipt,
    getDownloads: () => state.downloads.slice(0, 25),
    enqueueDownload,
    cancelDownload,
    getStudySnapshot,
    searchLectureKnowledge,
    handleStudyAction,
    buildFloorplan401,
    bindFloorplanDevice,
    getSentinelSnapshot,
    refreshDeepSeekBalance,
    handleSubscriptionAction,
    executeGoodnight,
  };
}

module.exports = {
  createJarvisModules,
  calcKeiyoElectricYen,
  calcKeiyoGasYen,
};
