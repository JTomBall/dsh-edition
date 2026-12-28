/* ===========================================================================
 * 大肥鱼桌宠 —— 轻量化硬件传感器桥接（零 .NET 10 依赖 · 按需启动 · 空闲自动退出）
 * ---------------------------------------------------------------------------
 * 1. 若本机已有外部 LHM 运行在 127.0.0.1:8085，直接复用（零额外进程、不抢端口）；
 * 2. 否则按需拉起无界面 .NET 4.8 迷你传感桥 app/tools/sensor/fishpet-sensor.exe
 *    （系统自带 .NET Framework 4.8，工作集 ~11 MB，通过 stdin/stdout 管道通信，
 *     5 分钟无查询自动退出释放回 0 MB，桌宠退出时同步退出）；
 * 3. 不再预热拉起 320 MB 完整图形界面版 LibreHardwareMonitor.exe。
 * =========================================================================== */
'use strict';

const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');

const LHM_URL = 'http://127.0.0.1:8085/data.json';
const SENSOR_IDLE_SEC = 300;

const SENSOR_EXE = (function resolveSensorExe() {
  const candidates = [
    process.env.FISHPET_SENSOR_EXE,
    path.join(__dirname, 'tools', 'sensor', 'fishpet-sensor.exe'),
    path.join(__dirname, '..', 'sensor', 'fishpet-sensor.exe'),
  ].filter(Boolean);
  for (const candidate of candidates) {
    try { if (fs.existsSync(candidate)) return candidate; } catch { /* ignore */ }
  }
  return candidates[0] || '';
})();

const LHM_EXE = SENSOR_EXE;

let sensorProc = null;
let sensorBuf = '';
let pendingPolls = [];

function flushPending(err) {
  const list = pendingPolls;
  pendingPolls = [];
  for (const p of list) {
    clearTimeout(p.timer);
    p.reject(err);
  }
}

function stopSensor() {
  const proc = sensorProc;
  sensorProc = null;
  sensorBuf = '';
  flushPending(new Error('sensor-stopped'));
  if (!proc) return;
  try {
    if (proc.stdin && !proc.stdin.destroyed) {
      proc.stdin.write('quit\n');
      proc.stdin.end();
    }
  } catch { /* ignore */ }
  setTimeout(() => {
    try { if (!proc.killed) proc.kill(); } catch { /* ignore */ }
  }, 500);
}

function ensureSensorProcess() {
  if (sensorProc && !sensorProc.killed && sensorProc.exitCode === null) {
    return sensorProc;
  }
  if (!SENSOR_EXE || !fs.existsSync(SENSOR_EXE)) {
    return null;
  }
  const proc = spawn(SENSOR_EXE, ['--daemon', '--idle-sec=' + SENSOR_IDLE_SEC], {
    cwd: path.dirname(SENSOR_EXE),
    stdio: ['pipe', 'pipe', 'ignore'],
    windowsHide: true,
  });
  sensorProc = proc;
  sensorBuf = '';
  proc.stdout.setEncoding('utf8');
  proc.stdout.on('data', (chunk) => {
    sensorBuf += chunk;
    let idx;
    while ((idx = sensorBuf.indexOf('\n')) >= 0) {
      const line = sensorBuf.slice(0, idx).trim();
      sensorBuf = sensorBuf.slice(idx + 1);
      if (!line) continue;
      const next = pendingPolls.shift();
      if (next) {
        clearTimeout(next.timer);
        try {
          next.resolve(JSON.parse(line));
        } catch (e) {
          next.reject(new Error('sensor-json-invalid'));
        }
      }
    }
  });
  proc.on('exit', () => {
    if (sensorProc === proc) {
      sensorProc = null;
      sensorBuf = '';
    }
    flushPending(new Error('sensor-exited'));
  });
  proc.on('error', (err) => {
    if (sensorProc === proc) {
      sensorProc = null;
      sensorBuf = '';
    }
    flushPending(err || new Error('sensor-error'));
  });
  return proc;
}

function pollHeadlessSensor(timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const proc = ensureSensorProcess();
    if (!proc) {
      reject(new Error('sensor-exe-missing'));
      return;
    }
    const entry = { resolve, reject, timer: null };
    entry.timer = setTimeout(() => {
      const idx = pendingPolls.indexOf(entry);
      if (idx >= 0) pendingPolls.splice(idx, 1);
      reject(new Error('sensor-timeout'));
    }, timeoutMs);
    pendingPolls.push(entry);
    try {
      proc.stdin.write('poll\n');
    } catch (err) {
      const idx = pendingPolls.indexOf(entry);
      if (idx >= 0) pendingPolls.splice(idx, 1);
      clearTimeout(entry.timer);
      reject(err);
    }
  });
}

async function fetchJson(url, timeoutMs = 1200) {
  const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!response.ok) throw new Error('http ' + response.status);
  return response.json();
}

async function isRunning() {
  if (sensorProc && !sensorProc.killed && sensorProc.exitCode === null) return true;
  try {
    const data = await fetchJson(LHM_URL, 900);
    return Boolean(data);
  } catch {
    return false;
  }
}

function startHidden() {
  return Boolean(ensureSensorProcess());
}

function walk(node, out) {
  if (!node) return;
  const text = String(node.Text || '');
  const value = String(node.Value || '');
  const type = String(node.Type || '');
  if (node.Children && node.Children.length) {
    for (const child of node.Children) walk(child, out);
    return;
  }
  if (text && value && value !== '-') out.push({ text, value, type });
}

async function readExternalHttpLhm() {
  const data = await fetchJson(LHM_URL, 1500);
  const flat = [];
  walk(data, flat);

  const cpuTemps = [];
  const fans = [];
  const fanControls = new Map();
  let cpuLoad = null;
  let cpuPower = null;
  let gpuPower = null;
  let gpuTemp = null;
  let gpuLoad = null;
  let gpuMemUsedMB = null;
  let gpuMemTotalMB = null;
  for (const sensor of flat) {
    const name = String(sensor.text || '');
    const value = String(sensor.value || '');
    const type = String(sensor.type || '');
    const numeric = parseFloat(value);
    if (!Number.isFinite(numeric)) continue;
    if (value.includes('°C')) {
      if (/gpu/i.test(name)) {
        if (/gpu core/i.test(name) && gpuTemp === null) gpuTemp = numeric;
      } else if (/package|core|ccd|cpu/i.test(name) && !/distance/i.test(name)) {
        cpuTemps.push({ name, value: numeric });
      }
    } else if (value.toUpperCase().includes('RPM')) {
      if ((/^fan\s*#\d+$/i.test(name) || /\b(?:aio|water|liquid|w_?pump|pump)\b/i.test(name)) && !/^gpu\s+fan/i.test(name)) {
        fans.push({ name, value: numeric });
      }
    } else if (type === 'Control' && value.includes('%')) {
      if ((/^fan\s*#\d+$/i.test(name) || /\b(?:aio|water|liquid|w_?pump|pump)\b/i.test(name)) && !/^gpu\s+fan/i.test(name)) {
        fanControls.set(name.toLowerCase(), numeric);
      }
    } else if (value.includes('%') && /cpu total/i.test(name)) {
      cpuLoad = numeric;
    } else if (type === 'Power' && /package/i.test(name) && !/gpu/i.test(name)) {
      cpuPower = numeric;
    } else if (type === 'Power' && /^gpu/i.test(name)) {
      if (gpuPower === null) gpuPower = numeric;
    } else if (type === 'Load' && /gpu core/i.test(name)) {
      gpuLoad = numeric;
    } else if (/^gpu memory used$/i.test(name) && value.includes('MB')) {
      gpuMemUsedMB = numeric;
    } else if (/^gpu memory total$/i.test(name) && value.includes('MB')) {
      gpuMemTotalMB = numeric;
    }
  }
  for (const f of fans) {
    const pct = fanControls.get(String(f.name || '').toLowerCase());
    if (pct != null) f.controlPct = pct;
  }

  const maxTemp = cpuTemps.length ? Math.max(...cpuTemps.map((t) => t.value)) : null;
  return {
    ok: true,
    source: 'lhm-http',
    maxTemp,
    temps: cpuTemps.slice(0, 6),
    fans: fans.slice(0, 8),
    cpuLoad,
    cpuPower,
    gpuPower,
    gpuTemp,
    gpuLoad,
    gpuMemUsedMB,
    gpuMemTotalMB,
  };
}

async function readSensors() {
  // 1) If user already runs external LHM HTTP server on 8085, reuse it with zero extra process
  try {
    const ext = await readExternalHttpLhm();
    if (ext && ext.ok) return ext;
  } catch { /* fallback to on-demand headless sensor */ }

  // 2) On-demand .NET 4.8 headless sensor (auto-exits after 5 min idle -> 0 MB)
  const res = await pollHeadlessSensor(6000);
  if (res && res.ok) {
    return {
      ok: true,
      source: 'fishpet-sensor',
      maxTemp: res.maxTemp != null ? Number(res.maxTemp) : null,
      temps: Array.isArray(res.temps) ? res.temps : [],
      fans: Array.isArray(res.fans) ? res.fans : [],
      cpuLoad: res.cpuLoad != null ? Number(res.cpuLoad) : null,
      cpuPower: res.cpuPower != null ? Number(res.cpuPower) : null,
      gpuPower: res.gpuPower != null ? Number(res.gpuPower) : null,
      gpuTemp: res.gpuTemp != null ? Number(res.gpuTemp) : null,
      gpuLoad: res.gpuLoad != null ? Number(res.gpuLoad) : null,
      gpuMemUsedMB: res.gpuMemUsedMB != null ? Number(res.gpuMemUsedMB) : null,
      gpuMemTotalMB: res.gpuMemTotalMB != null ? Number(res.gpuMemTotalMB) : null,
    };
  }
  throw new Error((res && res.error) || 'sensor-read-failed');
}

function formatSensors(sensors) {
  if (!sensors || sensors.ok !== true) return '';
  const parts = [];
  if (sensors.maxTemp != null) parts.push('CPU 温度 ' + Number(sensors.maxTemp).toFixed(1) + '°C');
  if (sensors.cpuLoad != null) parts.push('CPU 使用率 ' + Math.round(Number(sensors.cpuLoad)) + '%');
  if (sensors.cpuPower != null && Number(sensors.cpuPower) > 0) parts.push('CPU 功耗 ' + Number(sensors.cpuPower).toFixed(0) + 'W');
  if (sensors.gpuTemp != null) parts.push('显卡温度 ' + Number(sensors.gpuTemp).toFixed(1) + '°C');
  if (sensors.gpuPower != null && Number(sensors.gpuPower) > 0) parts.push('显卡功耗 ' + Number(sensors.gpuPower).toFixed(0) + 'W');
  if (Array.isArray(sensors.fans) && sensors.fans.length) parts.push('风扇 ' + Number(sensors.fans[0].value).toFixed(0) + ' RPM');
  return parts.join('，');
}

module.exports = {
  LHM_URL,
  LHM_EXE,
  SENSOR_EXE,
  isRunning,
  startHidden,
  stopSensor,
  readSensors,
  formatSensors,
};
