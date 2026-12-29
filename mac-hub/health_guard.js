'use strict';

/**
 * 大肥鱼 Mac mini 永续中枢 —— 健康体征接收与身体异常预警引擎 (health_guard.js)
 * ---------------------------------------------------------------------------
 * 兼容双路推送格式（B + C）：
 * - 路线 B（iOS Health Auto Export JSON）：{ data: { metrics: [ { name, units, data: [...] } ] } }
 * - 路线 C（Android Google Health Connect / HA / 快捷指令 / 扁平 JSON）：
 *   支持 heartRate / restingHeartRate / spo2 / hrv / bodyTemp / sleepHours / steps / weightKg 等字段
 *   以及常见 Health Connect Record 名称（HeartRateRecord / OxygenSaturationRecord / ...）
 *
 * 隐私与安全边界：
 * - 所有数据仅存储在本机 ~/fishpet-hub-data/user-accounts/health-metrics.json，绝不上传第三方云。
 * - 异常预警带每指标 90 分钟冷却防刷屏；低血氧(<94%)与高危心率/高烧支持高优穿透警报。
 */

const fs = require('fs');
const path = require('path');

const DEFAULT_THRESHOLDS = Object.freeze({
  restingHrHighBpm: 100,        // 静息心率绝对预警线
  restingHrBaselineDelta: 15,   // 较近 7 天个人基线骤升预警线 (+15 bpm)
  hrHighBpm: 135,               // 单次异常高心率提示线（非运动剧烈飙升）
  hrLowBpm: 42,                 // 异常低心率提示线
  spo2LowPct: 94,               // 血氧偏低警报线 (<94%)
  spo2CriticalPct: 91,          // 血氧紧急警报线 (<91%)
  bodyTempHighC: 37.5,          // 发烧/体温偏高预警线
  hrvLowMs: 22,                 // HRV 极低透支线
  sleepShortHours: 5.5,         // 单晚睡眠不足预警线
  weightDeltaKg: 2.5,           // 7 日内体重异常波动预警线
});

function numOrNull(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function normalizeSpo2(raw) {
  const n = numOrNull(raw);
  if (n === null || n <= 0) return null;
  // Health Auto Export / Health Connect 有时传 0.98 比例，统一转为 98.0 (%)
  return n <= 1.05 ? Number((n * 100).toFixed(1)) : Number(n.toFixed(1));
}

function normalizeBodyTempC(raw, unit = '') {
  const n = numOrNull(raw);
  if (n === null || n <= 0) return null;
  // 若单位为华氏度或数值 > 45 判定为 °F 自动换算 °C
  if (/f/i.test(String(unit)) || n > 45) {
    return Number((((n - 32) * 5) / 9).toFixed(2));
  }
  return Number(n.toFixed(2));
}

function normalizeMetricKey(rawName) {
  const s = String(rawName || '').trim().toLowerCase().replace(/[\s_-]+/g, '');
  if (!s) return '';
  if (/(restingheartrate|restinghr|rhr)/.test(s)) return 'restingHeartRate';
  if (/(heartratevariability|hrvsdnn|hrvrmssd|^hrv$)/.test(s)) return 'hrv';
  if (/(heartrate|heartraterecord|^hr$|bpm|pulse)/.test(s)) return 'heartRate';
  if (/(bloodoxygen|oxygensaturation|spo2)/.test(s)) return 'spo2';
  if (/(bodytemperature|bodytemp|temperature|wristtemperature|tempc)/.test(s)) return 'bodyTemp';
  if (/(sleepanalysis|sleephours|sleepsession|sleepduration|sleep)/.test(s)) return 'sleepHours';
  if (/(stepcount|stepsrecord|steps)/.test(s)) return 'steps';
  if (/(bodyfatpercentage|bodyfatpct|bodyfat)/.test(s)) return 'bodyFatPct';
  if (/(bodymassindex|^bmi$)/.test(s)) return 'bmi';
  if (/(leanbodymass|leanmass|leanbodymasskg)/.test(s)) return 'leanBodyMassKg';
  if (/(weight|bodymass|weightkg)/.test(s)) return 'weightKg';
  if (/(respiratoryrate|respiration)/.test(s)) return 'respiratoryRate';
  if (/(activeenergy|activeenergyburned|activeenergykcal)/.test(s)) return 'activeEnergyKcal';
  if (/(basalenergy|basalenergyburned|basalenergykcal)/.test(s)) return 'basalEnergyKcal';
  if (/(appleexercisetime|exercisetime|exercisemin)/.test(s)) return 'exerciseMin';
  if (/(walkingrunningdistance|distancekm)/.test(s)) return 'distanceKm';
  if (/(vo2max)/.test(s)) return 'vo2Max';
  return '';
}

function normalizeUnitValue(n, metricKey, unit = '') {
  if (n === null || n === undefined) return null;
  const u = String(unit || '').toLowerCase();
  if (metricKey === 'spo2') return normalizeSpo2(n);
  if (metricKey === 'bodyTemp') return normalizeBodyTempC(n, u);
  if (metricKey === 'bodyFatPct') return Number((n <= 1.0 ? n * 100 : n).toFixed(1));
  if (metricKey === 'bmi') return Number(n.toFixed(1));
  if (metricKey === 'weightKg' || metricKey === 'leanBodyMassKg') {
    if (u === 'lb' || u === 'lbs') return Number((n / 2.20462).toFixed(2));
    if (u === 'st') return Number((n * 6.35029).toFixed(2));
    return Number(n.toFixed(2));
  }
  if (metricKey === 'activeEnergyKcal' || metricKey === 'basalEnergyKcal') {
    if (u.includes('kj')) return Math.round(n / 4.184);
    return Math.round(n);
  }
  if (metricKey === 'distanceKm') {
    if (u === 'mi' || u === 'mile' || u === 'miles') return Number((n * 1.60934).toFixed(2));
    if (u === 'm') return Number((n / 1000).toFixed(2));
    return Number(n.toFixed(2));
  }
  if (metricKey === 'exerciseMin') return Math.round(n);
  if (metricKey === 'vo2Max') return Number(n.toFixed(1));
  return n;
}

function extractSampleValue(sample, metricKey, unit = '') {
  if (sample === null || sample === undefined) return null;
  if (typeof sample === 'number' || typeof sample === 'string') {
    const n = numOrNull(sample);
    return normalizeUnitValue(n, metricKey, unit);
  }
  if (typeof sample !== 'object') return null;

  // Health Auto Export sleepAnalysis may contain asleep / totalSleep (hours or minutes)
  if (metricKey === 'sleepHours') {
    const raw = sample.asleep ?? sample.totalSleep ?? sample.inBed ?? sample.qty ?? sample.value ?? sample.hours ?? sample.minutes;
    const n = numOrNull(raw);
    if (n === null) return null;
    if (/min/i.test(String(unit)) || sample.minutes !== undefined || n > 24) {
      return Number((n / 60).toFixed(2));
    }
    return Number(n.toFixed(2));
  }

  // Health Auto Export heart_rate uses { Avg, Min, Max } or { qty }
  const raw = sample.qty ?? sample.Avg ?? sample.avg ?? sample.value ?? sample.bpm ?? sample.percentage ?? sample.celsius ?? sample.inKilograms ?? sample.count ?? sample.Max;
  return normalizeUnitValue(numOrNull(raw), metricKey, unit || sample.unit || '');
}

/**
 * 统一解析 Route B (Health Auto Export) & Route C (Google Health Connect / HA / 扁平 JSON)
 */
function parseHealthPayload(payload = {}) {
  const out = {};
  const metricObservedAt = (payload && payload.metricObservedAt && typeof payload.metricObservedAt === 'object')
    ? { ...payload.metricObservedAt }
    : {};
  let source = String(payload.source || payload.platform || '').trim();
  let observedAt = String(payload.observedAt || payload.timestamp || payload.date || '').trim();
  const sumKeys = new Set(['steps', 'activeEnergyKcal', 'basalEnergyKcal', 'exerciseMin', 'distanceKm']);
  const parseDateIso = (d) => {
    if (!d) return '';
    const ms = Date.parse(String(d).replace(/\s+\+/, '+'));
    return Number.isFinite(ms) ? new Date(ms).toISOString() : String(d);
  };

  // 1) Route B: Health Auto Export format { data: { metrics: [ { name, units, data: [...] } ] } }
  const haeMetrics = (payload.data && Array.isArray(payload.data.metrics) && payload.data.metrics)
    || (Array.isArray(payload.metrics) && payload.metrics);
  if (haeMetrics) {
    if (!source) source = 'HealthAutoExport(iOS)';
    for (const m of haeMetrics) {
      if (!m || typeof m !== 'object') continue;
      const key = normalizeMetricKey(m.name || m.type || m.metric);
      if (!key) continue;
      const unit = String(m.units || m.unit || '');
      const list = Array.isArray(m.data) ? m.data : (Array.isArray(m.samples) ? m.samples : null);
      if (list && list.length) {
        if (sumKeys.has(key)) {
          // For intraday cumulative metrics, sum only today's (latest calendar day) buckets
          const lastDateStr = String((list[list.length - 1] && list[list.length - 1].date) || '').slice(0, 10);
          const dayItems = lastDateStr
            ? list.filter((s) => String((s && s.date) || '').slice(0, 10) === lastDateStr)
            : list;
          const sum = dayItems.reduce((acc, s) => acc + (Number(extractSampleValue(s, key, unit)) || 0), 0);
          if (sum > 0) {
            out[key] = key === 'distanceKm' ? Number(sum.toFixed(2)) : Math.round(sum);
            const lastItem = dayItems[dayItems.length - 1];
            if (lastItem && lastItem.date) metricObservedAt[key] = parseDateIso(lastItem.date);
          }
        } else {
          for (let i = list.length - 1; i >= 0; i--) {
            const val = extractSampleValue(list[i], key, unit);
            if (val !== null && val > 0) {
              out[key] = val;
              if (list[i] && list[i].date) {
                const iso = parseDateIso(list[i].date);
                metricObservedAt[key] = iso;
                if (key === 'heartRate' || !observedAt) observedAt = iso;
              }
              break;
            }
          }
        }
      } else {
        const val = extractSampleValue(m, key, unit);
        if (val !== null && val > 0) out[key] = val;
      }
    }
  }

  // 2) Route C: Google Health Connect records array { records: [ { recordType, ... } ] }
  if (Array.isArray(payload.records)) {
    if (!source) source = 'HealthConnect(Android)';
    for (const rec of payload.records) {
      if (!rec || typeof rec !== 'object') continue;
      const key = normalizeMetricKey(rec.recordType || rec.type || rec.metric);
      if (!key) continue;
      const val = extractSampleValue(rec, key, rec.unit || '');
      if (val !== null && val > 0) {
        out[key] = val;
        if (!observedAt && (rec.time || rec.endTime)) observedAt = String(rec.time || rec.endTime);
      }
    }
  }

  // 3) Flat JSON / iPhone Shortcuts / Home Assistant webhook
  const flatCandidates = [payload, (payload.metrics && !Array.isArray(payload.metrics) ? payload.metrics : null)].filter(Boolean);
  for (const obj of flatCandidates) {
    for (const [k, v] of Object.entries(obj)) {
      if (v === null || v === undefined || typeof v === 'object') continue;
      const key = normalizeMetricKey(k);
      if (!key) continue;
      const val = extractSampleValue(v, key, obj.unit || '');
      if (val !== null && val > 0) {
        out[key] = val;
      }
    }
  }

  if (!source) source = 'HealthSync';
  if (!observedAt) observedAt = new Date().toISOString();

  return { source, observedAt, metricObservedAt, metrics: out };
}

function createHealthGuard(options = {}) {
  const storageFile = options.storageFile || '';
  const log = typeof options.log === 'function' ? options.log : () => {};

  function loadStore() {
    const empty = {
      thresholds: { ...DEFAULT_THRESHOLDS },
      latest: {},
      history: [],
      lastAlertAt: {},
      updatedAt: '',
    };
    if (!storageFile || !fs.existsSync(storageFile)) return empty;
    try {
      const raw = JSON.parse(fs.readFileSync(storageFile, 'utf8').replace(/^\uFEFF/, ''));
      return {
        thresholds: { ...DEFAULT_THRESHOLDS, ...(raw.thresholds || {}) },
        latest: raw.latest && typeof raw.latest === 'object' ? raw.latest : {},
        history: Array.isArray(raw.history) ? raw.history : [],
        lastAlertAt: raw.lastAlertAt && typeof raw.lastAlertAt === 'object' ? raw.lastAlertAt : {},
        updatedAt: String(raw.updatedAt || ''),
      };
    } catch {
      return empty;
    }
  }

  let store = loadStore();

  function saveStore() {
    if (!storageFile) return;
    try {
      fs.mkdirSync(path.dirname(storageFile), { recursive: true });
      fs.writeFileSync(storageFile, JSON.stringify(store, null, 2) + '\n', 'utf8');
    } catch (e) {
      log('health_guard save err: ' + ((e && e.message) || e));
    }
  }

  function getBaseline(metricKey, days = 7) {
    const cutoff = Date.now() - days * 24 * 3600 * 1000;
    const vals = store.history
      .filter((h) => h && Number(h.ts) >= cutoff && numOrNull(h.metrics && h.metrics[metricKey]) !== null)
      .map((h) => Number(h.metrics[metricKey]));
    if (vals.length < 3) return null;
    const avg = vals.reduce((a, b) => a + b, 0) / vals.length;
    return Number(avg.toFixed(1));
  }

  function evaluateAnomalies(metrics, { forceNoCooldown = false } = {}) {
    const t = store.thresholds;
    const alerts = [];
    const now = Date.now();
    const cooldownMs = 90 * 60 * 1000;

    const pushAlert = (id, severity, title, detail, advice) => {
      const last = Number(store.lastAlertAt[id] || 0);
      if (!forceNoCooldown && now - last < cooldownMs) return;
      store.lastAlertAt[id] = now;
      alerts.push({ id, severity, title, detail, advice });
    };

    // 1. 血氧 SpO2
    if (metrics.spo2 != null) {
      if (metrics.spo2 < t.spo2CriticalPct) {
        pushAlert(
          'spo2_critical',
          'critical',
          `🫁 紧急血氧过低警告（${metrics.spo2}%）`,
          `血氧读数跌破 ${t.spo2CriticalPct}%（当前 ${metrics.spo2}%）`,
          '请立即坐直深呼吸、开窗通风并重新夹紧手表/指夹复测；若复测仍低于 92% 或伴胸闷气短请立刻就医/拨 119！'
        );
      } else if (metrics.spo2 < t.spo2LowPct) {
        pushAlert(
          'spo2_low',
          'high',
          `🫁 血氧偏低提醒（${metrics.spo2}%）`,
          `血氧读数低于 ${t.spo2LowPct}%（当前 ${metrics.spo2}%）`,
          '建议重新贴紧手表复测一次，并顺手开窗换气（如在书房顺手看一眼 CO2 浓度）。'
        );
      }
    }

    // 2. 静息心率 & 单次异常心率
    if (metrics.restingHeartRate != null) {
      const base = getBaseline('restingHeartRate', 7);
      const jump = base !== null ? Number((metrics.restingHeartRate - base).toFixed(1)) : 0;
      if (metrics.restingHeartRate >= t.restingHrHighBpm) {
        pushAlert(
          'rhr_high',
          'high',
          `❤️ 静息心率过高警告（${metrics.restingHeartRate} bpm）`,
          `静息心率达到 ${metrics.restingHeartRate} bpm${base ? `（近 7 天基线 ${base} bpm）` : ''}`,
          '常见于饮酒过载、脱水、发烧前兆或极度疲劳：请立刻停酒、喝常温水或电解质饮料、安静坐卧观察 15 分钟。'
        );
      } else if (base !== null && jump >= t.restingHrBaselineDelta) {
        pushAlert(
          'rhr_spike',
          'warn',
          `❤️ 静息心率较平时骤升（+${jump} bpm）`,
          `当前静息心率 ${metrics.restingHeartRate} bpm，显著高于你近 7 天均值 ${base} bpm`,
          '身体可能处于恢复压力期（喝酒/熬夜/感冒前兆），今晚尽量早点休息多喝温水。'
        );
      }
    }

    if (metrics.heartRate != null) {
      if (metrics.heartRate >= t.hrHighBpm) {
        pushAlert(
          'hr_high',
          'high',
          `💓 实时心率偏高预警（${metrics.heartRate} bpm）`,
          `检测到实时心率飙升至 ${metrics.heartRate} bpm`,
          '如果此时并非正在剧烈运动，请马上坐下休息、补水观察 10 分钟；若伴随心慌胸痛或持续不降请及时求助！'
        );
      } else if (metrics.heartRate <= t.hrLowBpm) {
        pushAlert(
          'hr_low',
          'warn',
          `💓 心率偏低提醒（${metrics.heartRate} bpm）`,
          `检测到心率读数仅 ${metrics.heartRate} bpm`,
          '若为深度睡眠或运动体质可先观察；若清醒时伴随头晕乏力请尽快复测就医。'
        );
      }
    }

    // 3. 体温偏高
    if (metrics.bodyTemp != null && metrics.bodyTemp >= t.bodyTempHighC) {
      const sev = metrics.bodyTemp >= 38.5 ? 'critical' : 'high';
      pushAlert(
        'temp_high',
        sev,
        `🌡️ 体温偏高/发热警告（${metrics.bodyTemp}°C）`,
        `监测到体温达到 ${metrics.bodyTemp}°C（阈值 ${t.bodyTempHighC}°C）`,
        '请用体温计复测确认，注意补充电解质水并充分休息；若高烧 ≥38.5℃ 建议备好退烧药或咨询 #7119。'
      );
    }

    // 4. HRV 极低 / 睡眠透支
    if (metrics.hrv != null && metrics.hrv <= t.hrvLowMs) {
      pushAlert(
        'hrv_low',
        'warn',
        `📉 HRV 偏低·疲劳透支提醒（${metrics.hrv} ms）`,
        `心率变异性降至 ${metrics.hrv} ms（低于 ${t.hrvLowMs} ms）`,
        '自主神经负荷偏大，今天尽量少喝咖啡/酒精、晚上提早关电脑睡觉。'
      );
    }

    if (metrics.sleepHours != null && metrics.sleepHours > 0.5 && metrics.sleepHours < t.sleepShortHours) {
      pushAlert(
        'sleep_short',
        'warn',
        `😴 睡眠不足提醒（${metrics.sleepHours} 小时）`,
        `最近记录睡眠仅 ${metrics.sleepHours} 小时（低于 ${t.sleepShortHours} 小时）`,
        '今天尽量避开高强度熬夜，晚上早点进入床头晚安模式补觉！'
      );
    }

    // 5. 体重短期突增/骤降（兼容 S400 Pro 体脂秤）
    if (metrics.weightKg != null) {
      const wBase = getBaseline('weightKg', 7);
      if (wBase !== null && Math.abs(metrics.weightKg - wBase) >= t.weightDeltaKg) {
        const diff = Number((metrics.weightKg - wBase).toFixed(1));
        pushAlert(
          'weight_jump',
          'warn',
          `⚖️ 体重短期波动提醒（${diff > 0 ? '+' : ''}${diff} kg）`,
          `当前体重 ${metrics.weightKg} kg（近 7 天均值 ${wBase} kg）`,
          '留意近期饮食盐分水肿或脱水情况，保持规律作息。'
        );
      }
    }

    return alerts;
  }

  function ingest(payload, opts = {}) {
    const parsed = parseHealthPayload(payload);
    const keys = Object.keys(parsed.metrics);
    if (!keys.length) {
      return { ok: false, error: 'no-recognized-health-metrics', parsed };
    }

    const metricObsMap = {
      ...(parsed.metricObservedAt || {}),
      ...((payload && payload.metricObservedAt && typeof payload.metricObservedAt === 'object') ? payload.metricObservedAt : {}),
    };
    const nowTs = Date.now();
    let anyChanged = false;
    const changedKeys = [];
    for (const k of keys) {
      const prev = store.latest[k];
      const nextVal = parsed.metrics[k];
      const nextObs = String(metricObsMap[k] || parsed.observedAt || '');
      const prevObs = prev ? String(prev.observedAt || '') : '';
      const isOlderSample = prevObs && nextObs && Number.isFinite(Date.parse(prevObs)) && Number.isFinite(Date.parse(nextObs))
        && Date.parse(nextObs) < Date.parse(prevObs);
      if (isOlderSample) continue;
      if (!prev || prev.value !== nextVal || (nextObs && nextObs !== prevObs)) {
        anyChanged = true;
        changedKeys.push(k);
        store.latest[k] = {
          value: nextVal,
          source: parsed.source,
          observedAt: nextObs || prevObs || new Date(nowTs).toISOString(),
          receivedAt: new Date(nowTs).toISOString(),
        };
      }
    }

    // Avoid polluting 7-day history or resetting timestamps when re-polling identical stale iCloud files
    if (!anyChanged && !opts.forceNoCooldown) {
      return {
        ok: true,
        unchanged: true,
        source: parsed.source,
        observedAt: parsed.observedAt,
        ingestedKeys: [],
        metrics: parsed.metrics,
        alerts: [],
      };
    }

    // Evaluate anomalies only on newly changed/fresh metrics
    const freshMetrics = {};
    for (const k of (changedKeys.length ? changedKeys : keys)) freshMetrics[k] = parsed.metrics[k];
    const alerts = evaluateAnomalies(freshMetrics, opts);

    store.history.push({
      ts: nowTs,
      source: parsed.source,
      observedAt: parsed.observedAt,
      metrics: parsed.metrics,
    });
    // Retain up to 400 recent snapshots (~14–30 days)
    if (store.history.length > 400) {
      store.history = store.history.slice(-400);
    }
    store.updatedAt = new Date(nowTs).toISOString();
    saveStore();

    return {
      ok: true,
      source: parsed.source,
      observedAt: parsed.observedAt,
      ingestedKeys: changedKeys.length ? changedKeys : keys,
      metrics: parsed.metrics,
      alerts,
    };
  }

  function formatStatusText() {
    const l = store.latest || {};
    const rows = [];
    const fmtAge = (iso) => {
      if (!iso) return '';
      const ms = Date.parse(iso);
      if (!Number.isFinite(ms)) return '';
      const mins = Math.max(0, Math.round((Date.now() - ms) / 60000));
      const hhmm = new Date(ms).toLocaleTimeString('zh-CN', { timeZone: 'Asia/Tokyo', hour12: false, hour: '2-digit', minute: '2-digit' });
      if (mins < 60) return `${mins}分前(${hhmm})`;
      const hrs = Math.round(mins / 60);
      if (hrs < 48) return `${hrs}小时前(${hhmm})`;
      return `${Math.round(hrs / 24)}天前`;
    };
    const add = (key, icon, label, unit) => {
      if (!l[key]) return;
      const base = getBaseline(key, 7);
      const baseStr = base !== null && ['restingHeartRate', 'hrv', 'weightKg'].includes(key) ? `（7日均 ${base}${unit}）` : '';
      const sampleTime = l[key].observedAt || l[key].receivedAt;
      rows.push(`• ${icon} ${label}：**${l[key].value} ${unit}**${baseStr} · 采样 ${fmtAge(sampleTime)} [${l[key].source}]`);
    };

    add('heartRate', '💓', '心率', 'bpm');
    add('restingHeartRate', '❤️', '静息心率', 'bpm');
    add('spo2', '🫁', '血氧 SpO2', '%');
    add('hrv', '📉', 'HRV', 'ms');
    add('bodyTemp', '🌡️', '腕温/体温', '°C');
    add('sleepHours', '😴', '最近睡眠', 'h');
    add('steps', '🚶', '今日步数', '步');
    add('activeEnergyKcal', '🔥', '活动消耗', 'kcal');
    add('basalEnergyKcal', '🔋', '基础代谢', 'kcal');
    add('weightKg', '⚖️', '体重', 'kg');
    add('bodyFatPct', '🧬', '体脂率', '%');
    add('leanBodyMassKg', '💪', '瘦体重(去脂)', 'kg');
    add('bmi', '📐', 'BMI', '');

    if (!rows.length) {
      return [
        '🩺 身体体征守护已就绪（暂未收到第一条健康推送）',
        '',
        '📲 接入方式（B + C 双路线已同时开启）：',
        '• **iOS（路线 B · Health Auto Export）**：REST API URL 填 `https://ajaymac-mini.tail0429d3.ts.net/api/health/ingest`，Header 加 `Authorization: Bearer <apiToken>`，自动实时静默推送；',
        '• **Android（路线 C · Google Health Connect / HA）**：直接 POST JSON 到同一地址（如 `{"heartRate":78,"spo2":98,"bodyTemp":36.5}`）；',
        '• 也可先发 `/health_test` 演练一次身体异常警报！',
      ].join('\n');
    }

    let staleNotice = '';
    const hrObsMs = l.heartRate && Date.parse(l.heartRate.observedAt || '');
    if (Number.isFinite(hrObsMs)) {
      const staleMin = Math.round((Date.now() - hrObsMs) / 60000);
      if (staleMin >= 90) {
        const hhmm = new Date(hrObsMs).toLocaleTimeString('zh-CN', { timeZone: 'Asia/Tokyo', hour12: false, hour: '2-digit', minute: '2-digit' });
        staleNotice = `\n⚠️ 同步延迟提示：手表心率/步数最新采样停留在 ${hhmm}（${Math.round(staleMin / 60)}小时前），iPhone 端 Health Auto Export iCloud 后台同步暂未更新最新文件。打开一次 iPhone 的 Health Auto Export 即可立即推新，或配置 REST API 自动实时推送！`;
      }
    }

    return [
      '🩺 身体体征看板（已按手表真实采样时间显示）',
      ...rows,
      staleNotice,
      '',
      `🛡️ 预警红线：静息心率 ≥${store.thresholds.restingHrHighBpm} 或 +${store.thresholds.restingHrBaselineDelta}bpm ｜ 血氧 <${store.thresholds.spo2LowPct}% ｜ 体温 ≥${store.thresholds.bodyTempHighC}°C ｜ HRV ≤${store.thresholds.hrvLowMs}ms`,
      '💡 发 /health_test 可安全演练异常警报联动',
    ].filter((x, i, arr) => !(x === '' && i > 0 && arr[i - 1] === '')).join('\n');
  }

  function formatCompactBriefLine() {
    const l = store.latest || {};
    const parts = [];
    if (l.restingHeartRate) parts.push(`静息心率 ${l.restingHeartRate.value}bpm`);
    else if (l.heartRate) parts.push(`心率 ${l.heartRate.value}bpm`);
    if (l.spo2) parts.push(`血氧 ${l.spo2.value}%`);
    if (l.bodyTemp) parts.push(`体温 ${l.bodyTemp.value}°C`);
    if (l.sleepHours) parts.push(`睡眠 ${l.sleepHours.value}h`);
    if (l.weightKg) parts.push(`体重 ${l.weightKg.value}kg`);
    return parts.length ? parts.join(' ｜ ') : '';
  }

  function formatAlertMessage(alerts, { source = '', co2Ppm = null } = {}) {
    if (!Array.isArray(alerts) || !alerts.length) return null;
    const isCritical = alerts.some((a) => a.severity === 'critical');
    const isHigh = alerts.some((a) => a.severity === 'high' || a.severity === 'critical');
    const header = isCritical ? '🚨【紧急身体异常警告】' : (isHigh ? '⚠️【身体异常警告】' : '🩺【体征波动提醒】');
    const lines = [header];
    for (const a of alerts) {
      lines.push(`\n• **${a.title}**`);
      lines.push(`  原因：${a.detail}`);
      lines.push(`  建议：${a.advice}`);
    }
    if (co2Ppm != null && alerts.some((a) => a.id.startsWith('spo2'))) {
      lines.push(`\n💨 联动核查书房 CO2：当前 **${co2Ppm} ppm**${co2Ppm >= 1000 ? '（偏高，快开窗换气！）' : '（正常）'}`);
    }
    if (source) lines.push(`\n📡 数据源：${source}`);
    return {
      isCritical,
      isHigh,
      title: alerts[0].title,
      body: lines.join('\n'),
      voiceText: isCritical
        ? `紧急身体提醒！${alerts[0].title}。${alerts[0].advice}`
        : `主人注意身体哦！${alerts[0].title}，快看看手机里的健康建议并喝点水休息一下。`,
    };
  }

  return {
    ingest,
    formatStatusText,
    formatCompactBriefLine,
    formatAlertMessage,
    getSnapshot: () => ({ ...store }),
    DEFAULT_THRESHOLDS,
  };
}

module.exports = {
  createHealthGuard,
  parseHealthPayload,
  DEFAULT_THRESHOLDS,
};
