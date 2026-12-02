/* ===========================================================================
 * 大肥鱼桌宠 —— 非官方个人实验分支
 * ---------------------------------------------------------------------------
 * 源码来源：https://github.com/ygc06/fishpet-release
 * 本分支修改者：JTomBall
 *
 * 声明：未获原作者明确授权，仅供小范围测试交流，请勿商用或二次分发。
 *       原作者如有异议，请通过仓库 issue 联系，将立即停止分发并配合处理。
 *
 * 素材：Live2D「大肥鱼」角色模型、贴图、原角色形象版权归角色原作者
 *       （神宫凉子 / 霓虹猫_NeonNeko 等），详见《素材来源与授权说明.md》。
 *       第三方组件（Electron / Live2D Cubism / PixiJS / ws 等）各自受其许可证约束。
 * =========================================================================== */
// JTomBall和她刚出生的肥鱼仔

'use strict';

// LibreHardwareMonitor integration (optional accessory).
// - The user enables "Remote Web Server → Run" once in the LHM GUI.
// - Afterwards the pet can start LHM hidden and read real sensors from
//   http://127.0.0.1:8085/data.json.

const { spawn } = require('child_process');
const path = require('path');

const fs = require('fs');

const LHM_URL = 'http://127.0.0.1:8085/data.json';

// LHM 随安装包内置在 <安装目录>\lhm\；也兼容开发机上的独立位置。
const LHM_EXE = (function resolveLhmExe() {
  const candidates = [
    process.env.FISHPET_LHM_EXE,
    path.join(__dirname, '..', 'lhm', 'LibreHardwareMonitor.exe'),
    'C:\\Users\\11564\\Downloads\\fishpet\\lhm\\LibreHardwareMonitor.exe',
  ].filter(Boolean);
  for (const candidate of candidates) {
    try { if (fs.existsSync(candidate)) return candidate; } catch { /* ignore */ }
  }
  return candidates[candidates.length - 1] || '';
})();

async function fetchJson(url, timeoutMs = 3000) {
  const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!response.ok) throw new Error('http ' + response.status);
  return response.json();
}

async function isRunning() {
  try {
    const data = await fetchJson(LHM_URL, 2000);
    return Boolean(data);
  } catch {
    return false;
  }
}

function startHidden() {
  try {
    if (!require('fs').existsSync(LHM_EXE)) return false;
    const child = spawn(LHM_EXE, [], {
      cwd: path.dirname(LHM_EXE),
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    child.unref();
    return true;
  } catch {
    return false;
  }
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

async function readSensors() {
  const data = await fetchJson(LHM_URL, 4000);
  const flat = [];
  walk(data, flat);

  const cpuTemps = [];
  const fans = [];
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
      // GPU 温度也含 "core"，必须先排除，否则会混进 CPU 温度里
      if (/gpu/i.test(name)) {
        if (/gpu core/i.test(name) && gpuTemp === null) gpuTemp = numeric;
      } else if (/package|core|ccd|cpu/i.test(name)) {
        cpuTemps.push({ name, value: numeric });
      }
    } else if (value.toUpperCase().includes('RPM')) {
      // 只要主板的 "Fan #1..N" 通道；显卡风扇另算，混进来会误导
      if (/^fan\s*#\d+$/i.test(name)) fans.push({ name, value: numeric });
    } else if (value.includes('%') && /cpu total/i.test(name)) {
      cpuLoad = numeric;
    } else if (type === 'Power' && /package/i.test(name) && !/gpu/i.test(name)) {
      // Intel/AMD 的 CPU 功耗传感器通常叫 "CPU Package"
      cpuPower = numeric;
    } else if (type === 'Power' && /^gpu/i.test(name)) {
      // "GPU Package" 是整卡功耗
      if (gpuPower === null) gpuPower = numeric;

    } else if (type === 'Load' && /gpu core/i.test(name)) {
      gpuLoad = numeric;
    } else if (/^gpu memory used$/i.test(name) && value.includes('MB')) {
      gpuMemUsedMB = numeric;
    } else if (/^gpu memory total$/i.test(name) && value.includes('MB')) {
      gpuMemTotalMB = numeric;
    }
  }

  const maxTemp = cpuTemps.length ? Math.max(...cpuTemps.map((t) => t.value)) : null;
  return {
    ok: true,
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

function formatSensors(sensors) {
  if (!sensors || sensors.ok !== true) return '';
  const parts = [];
  if (sensors.maxTemp != null) parts.push('CPU 温度 ' + sensors.maxTemp.toFixed(1) + '°C');
  if (sensors.cpuLoad != null) parts.push('CPU 使用率 ' + sensors.cpuLoad + '%');
  if (sensors.cpuPower != null) parts.push('CPU 功耗 ' + sensors.cpuPower.toFixed(0) + 'W');
  if (sensors.gpuPower != null) parts.push('显卡功耗 ' + sensors.gpuPower.toFixed(0) + 'W');
  if (sensors.fans.length) parts.push('风扇 ' + sensors.fans[0].value.toFixed(0) + ' RPM');
  return parts.join('，');
}

module.exports = {
  LHM_URL,
  LHM_EXE,
  isRunning,
  startHidden,
  readSensors,
  formatSensors,
};
