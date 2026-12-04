/* ===========================================================================
 * 大肥鱼桌宠 —— 低开销硬件状态读取模块
 * ---------------------------------------------------------------------------
 * 1. CPU/内存占比：纯 Node.js os 模块（0 ms、0 MB、不拉起 PowerShell）；
 * 2. 显卡温度/功耗/显存：支持无管理员权限的 nvidia-smi 轻量直读（0 MB 常驻）；
 * 3. CPU 真实温度/主板风扇：按需调用 .NET 4.8 无头传感桥 fishpet-sensor.exe
 *    （或复用已运行的 127.0.0.1:8085），5 分钟空闲自动退出回 0 MB；
 * 4. 后台 60s 过载警报仅走 readLightSnapshot()，绝不唤醒传感器进程或 PowerShell。
 * =========================================================================== */
'use strict';

const os = require('os');
const { execFile } = require('child_process');
const lhm = require('./lhm');

// Pure Node.js CPU load delta tracker (0 child processes, 0 MB overhead)
let prevCpuTimes = null;

function sampleCpuTotals() {
  const cpus = os.cpus() || [];
  let idle = 0;
  let total = 0;
  for (const cpu of cpus) {
    const t = cpu.times || {};
    idle += t.idle || 0;
    total += (t.user || 0) + (t.nice || 0) + (t.sys || 0) + (t.irq || 0) + (t.idle || 0);
  }
  return { idle, total };
}

function readNodeCpuLoad() {
  const cur = sampleCpuTotals();
  if (!prevCpuTimes) {
    prevCpuTimes = cur;
    return null;
  }
  const dTotal = cur.total - prevCpuTimes.total;
  const dIdle = cur.idle - prevCpuTimes.idle;
  prevCpuTimes = cur;
  if (dTotal <= 0) return null;
  return Math.max(0, Math.min(100, Math.round(((dTotal - dIdle) / dTotal) * 100)));
}

function readNodeMemory() {
  const totalBytes = os.totalmem();
  const freeBytes = os.freemem();
  const usedBytes = Math.max(0, totalBytes - freeBytes);
  const toGB = (b) => Number((b / (1024 * 1024 * 1024)).toFixed(1));
  return {
    memUsedGB: toGB(usedBytes),
    memTotalGB: toGB(totalBytes),
  };
}

/**
 * Zero-overhead CPU% + RAM GB snapshot for background 60s alert polling.
 * Never spawns PowerShell, LHM, or fishpet-sensor.exe.
 */
async function readLightSnapshot() {
  let cpuLoad = readNodeCpuLoad();
  if (cpuLoad === null) {
    await new Promise((r) => setTimeout(r, 120));
    cpuLoad = readNodeCpuLoad();
  }
  const mem = readNodeMemory();
  const parts = [];
  if (cpuLoad != null) parts.push('CPU 使用率 ' + cpuLoad + '%');
  if (mem.memUsedGB != null) parts.push('内存 ' + mem.memUsedGB + '/' + mem.memTotalGB + ' GB');
  return {
    ok: true,
    source: 'node-os',
    maxTemp: null,
    cpuLoad,
    memUsedGB: mem.memUsedGB,
    memTotalGB: mem.memTotalGB,
    fans: [],
    line: parts.join('，'),
  };
}

let nvidiaSmiAvailable = null;

function readNvidiaSmi() {
  if (nvidiaSmiAvailable === false) return Promise.resolve(null);
  return new Promise((resolve) => {
    execFile(
      'nvidia-smi',
      [
        '--query-gpu=temperature.gpu,power.draw,utilization.gpu,memory.used,memory.total',
        '--format=csv,noheader,nounits',
      ],
      { timeout: 3000, windowsHide: true },
      (err, stdout) => {
        if (err) {
          if (err.code === 'ENOENT') nvidiaSmiAvailable = false;
          resolve(null);
          return;
        }
        nvidiaSmiAvailable = true;
        const firstLine = String(stdout || '').trim().split(/\r?\n/)[0] || '';
        const cols = firstLine.split(',').map((s) => parseFloat(s.trim()));
        if (cols.length < 5) {
          resolve(null);
          return;
        }
        const num = (v) => (Number.isFinite(v) ? v : null);
        resolve({
          gpuTemp: num(cols[0]),
          gpuPower: num(cols[1]),
          gpuLoad: num(cols[2]),
          gpuMemUsedMB: num(cols[3]),
          gpuMemTotalMB: num(cols[4]),
        });
      },
    );
  });
}

async function readSnapshot() {
  const mem = readNodeMemory();
  let sensors = null;
  try {
    sensors = await lhm.readSensors();
  } catch {
    sensors = null;
  }

  let gpuTemp = sensors && sensors.gpuTemp != null ? sensors.gpuTemp : null;
  let gpuPower = sensors && sensors.gpuPower != null ? sensors.gpuPower : null;
  let gpuLoad = sensors && sensors.gpuLoad != null ? sensors.gpuLoad : null;
  let gpuMemUsedMB = sensors && sensors.gpuMemUsedMB != null ? sensors.gpuMemUsedMB : null;
  let gpuMemTotalMB = sensors && sensors.gpuMemTotalMB != null ? sensors.gpuMemTotalMB : null;

  // Fill GPU metrics from nvidia-smi (0 MB resident, works even without admin) if missing
  if (gpuTemp === null || gpuPower === null || gpuMemUsedMB === null) {
    const nv = await readNvidiaSmi();
    if (nv) {
      if (gpuTemp === null) gpuTemp = nv.gpuTemp;
      if (gpuPower === null) gpuPower = nv.gpuPower;
      if (gpuLoad === null) gpuLoad = nv.gpuLoad;
      if (gpuMemUsedMB === null) gpuMemUsedMB = nv.gpuMemUsedMB;
      if (gpuMemTotalMB === null) gpuMemTotalMB = nv.gpuMemTotalMB;
    }
  }

  let cpuLoad = (sensors && sensors.cpuLoad != null) ? Math.round(Number(sensors.cpuLoad)) : readNodeCpuLoad();
  if (cpuLoad === null) {
    await new Promise((r) => setTimeout(r, 120));
    cpuLoad = readNodeCpuLoad();
  }

  const maxTemp = (sensors && sensors.maxTemp != null) ? Number(sensors.maxTemp) : null;
  const cpuPower = (sensors && sensors.cpuPower != null && Number(sensors.cpuPower) > 0) ? Number(sensors.cpuPower) : null;
  const fans = (sensors && Array.isArray(sensors.fans)) ? sensors.fans : [];

  const merged = {
    ok: true,
    source: (sensors && sensors.source) || (gpuTemp != null ? 'nvidia-smi' : 'node-os'),
    maxTemp,
    cpuLoad,
    cpuPower,
    gpuPower,
    gpuTemp,
    gpuLoad,
    gpuMemUsedMB,
    gpuMemTotalMB,
    fans,
    fanRpm: fans.length ? fans[0].value : null,
    memUsedGB: mem.memUsedGB,
    memTotalGB: mem.memTotalGB,
  };

  const parts = [];
  if (merged.maxTemp != null) parts.push('CPU 温度 ' + merged.maxTemp.toFixed(1) + '°C');
  if (merged.cpuLoad != null) parts.push('CPU 使用率 ' + merged.cpuLoad + '%');
  if (merged.cpuPower != null) parts.push('CPU 功耗 ' + merged.cpuPower.toFixed(0) + 'W');
  if (merged.gpuTemp != null) parts.push('显卡温度 ' + merged.gpuTemp.toFixed(1) + '°C');
  if (merged.gpuPower != null) parts.push('显卡功耗 ' + merged.gpuPower.toFixed(0) + 'W');
  if (merged.fans.length) parts.push('风扇 ' + Number(merged.fans[0].value).toFixed(0) + ' RPM');
  if (merged.memUsedGB != null) parts.push('内存 ' + merged.memUsedGB + '/' + merged.memTotalGB + ' GB');
  merged.line = parts.join('，');
  return merged;
}

function formatSnapshot(hw) {
  if (!hw || hw.ok !== true) return '';
  if (hw.line) return hw.line;
  const parts = [];
  if (hw.maxTemp != null) parts.push('CPU 温度 ' + Number(hw.maxTemp).toFixed(1) + '°C');
  if (hw.cpuLoad != null) parts.push('CPU 使用率 ' + hw.cpuLoad + '%');
  if (hw.memUsedGB != null) parts.push('内存 ' + hw.memUsedGB + '/' + hw.memTotalGB + ' GB');
  return parts.join('，');
}

function stop() {
  try { lhm.stopSensor(); } catch { /* ignore */ }
}

module.exports = {
  readSnapshot,
  readLightSnapshot,
  formatSnapshot,
  stop,
};
