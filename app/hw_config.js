/* ===========================================================================
 * 大肥鱼桌宠 —— 硬件警报阈值 & 高温自动提速风扇持久化配置（全三版通用）
 * =========================================================================== */
'use strict';

const fs = require('fs');
const path = require('path');

const BASE_DEFAULTS = Object.freeze({
  alertsEnabled: true,
  cpuTempAlertC: 88,
  gpuTempAlertC: 82,
  cpuLoadAlertPct: 95,
  memAlertPct: 92,
  autoFanBoostEnabled: true,
  autoFanCpuTriggerC: 82,
  autoFanCpuRestoreC: 72,
  autoFanGpuTriggerC: 80,
  autoFanGpuRestoreC: 65,
  autoFanTargetPct: 100,
  pumpAlertEnabled: true,
  pumpChannel: 'auto',
  pumpMinRpm: 1200,
});

function clampInt(val, min, max, fallback) {
  const n = Math.round(Number(val));
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function normalizeConfig(raw, defaults) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const d = { ...BASE_DEFAULTS, ...(defaults || {}) };

  const cpuTrigger = clampInt(src.autoFanCpuTriggerC, 65, 100, d.autoFanCpuTriggerC);
  const cpuRestoreRaw = clampInt(src.autoFanCpuRestoreC, 55, 95, d.autoFanCpuRestoreC);
  const cpuRestore = Math.min(cpuRestoreRaw, Math.max(50, cpuTrigger - 2));

  const gpuTrigger = clampInt(src.autoFanGpuTriggerC, 60, 95, d.autoFanGpuTriggerC);
  const gpuRestoreRaw = clampInt(src.autoFanGpuRestoreC, 50, 90, d.autoFanGpuRestoreC);
  const gpuRestore = Math.min(gpuRestoreRaw, Math.max(45, gpuTrigger - 2));

  return {
    alertsEnabled: src.alertsEnabled !== undefined ? Boolean(src.alertsEnabled) : Boolean(d.alertsEnabled),
    cpuTempAlertC: clampInt(src.cpuTempAlertC, 70, 105, d.cpuTempAlertC),
    gpuTempAlertC: clampInt(src.gpuTempAlertC, 65, 100, d.gpuTempAlertC),
    cpuLoadAlertPct: clampInt(src.cpuLoadAlertPct, 70, 100, d.cpuLoadAlertPct),
    memAlertPct: clampInt(src.memAlertPct, 70, 99, d.memAlertPct),
    autoFanBoostEnabled: src.autoFanBoostEnabled !== undefined ? Boolean(src.autoFanBoostEnabled) : Boolean(d.autoFanBoostEnabled),
    autoFanCpuTriggerC: cpuTrigger,
    autoFanCpuRestoreC: cpuRestore,
    autoFanGpuTriggerC: gpuTrigger,
    autoFanGpuRestoreC: gpuRestore,
    autoFanTargetPct: clampInt(src.autoFanTargetPct, 50, 100, d.autoFanTargetPct),
    pumpAlertEnabled: src.pumpAlertEnabled !== undefined ? Boolean(src.pumpAlertEnabled) : Boolean(d.pumpAlertEnabled),
    pumpChannel: String(src.pumpChannel || d.pumpChannel || 'auto').trim() || 'auto',
    pumpMinRpm: clampInt(src.pumpMinRpm, 300, 3000, d.pumpMinRpm),
  };
}

function createHwConfigStore(options = {}) {
  const filePath = String(options.filePath || '');
  const defaults = { ...BASE_DEFAULTS, ...(options.defaults || {}) };
  let current = normalizeConfig({}, defaults);

  function load() {
    if (!filePath) return current;
    try {
      if (fs.existsSync(filePath)) {
        const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, ''));
        current = normalizeConfig(parsed, defaults);
      }
    } catch {
      current = normalizeConfig({}, defaults);
    }
    return { ...current };
  }

  function save(nextObj) {
    current = normalizeConfig(nextObj, defaults);
    if (filePath) {
      try {
        fs.mkdirSync(path.dirname(filePath), { recursive: true });
        const tmp = filePath + '.tmp';
        fs.writeFileSync(tmp, JSON.stringify(current, null, 2) + '\n', 'utf8');
        fs.renameSync(tmp, filePath);
      } catch {}
    }
    return { ...current };
  }

  load();

  return {
    filePath,
    get() {
      return { ...current };
    },
    update(patch) {
      return save({ ...current, ...(patch && typeof patch === 'object' ? patch : {}) });
    },
    reset() {
      return save({ ...defaults });
    },
    defaults() {
      return normalizeConfig({}, defaults);
    },
  };
}

module.exports = {
  BASE_DEFAULTS,
  normalizeConfig,
  createHwConfigStore,
};
