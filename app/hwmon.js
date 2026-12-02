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

// Hardware snapshot. Prefers LibreHardwareMonitor (real CPU temperature /
// fan / power) when its web server is available; falls back to Windows-native
// sources (ACPI thermal zone + performance counters).

const { execFile } = require('child_process');
const path = require('path');
const lhm = require('./lhm');

const PS51 = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';

function readWindowsNative() {
  const script = path.join(__dirname, 'hwmon.ps1');
  return new Promise((resolve, reject) => {
    execFile(
      PS51,
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script],
      { timeout: 20000, windowsHide: true },
      (error, stdout) => {
        if (error) {
          reject(error);
          return;
        }
        const text = String(stdout || '').trim();
        try {
          resolve(JSON.parse(text));
        } catch (parseError) {
          reject(new Error('hwmon output invalid: ' + text.slice(0, 120)));
        }
      },
    );
  });
}

let lhmReady = false;
let lhmLastTry = 0;

// LHM 随包内置但默认不运行；这里按需拉起并等它的 Web Server 就绪。
async function ensureLhmRunning() {
  if (lhmReady) {
    try {
      if (await lhm.isRunning()) return true;
      lhmReady = false;
    } catch {
      lhmReady = false;
    }
  }
  const now = Date.now();
  if (now - lhmLastTry < 60000) return false; // 一分钟内不重复尝试，避免每次刷新都阻塞
  lhmLastTry = now;
  try {
    if (await lhm.isRunning()) {
      lhmReady = true;
      return true;
    }
    if (!lhm.startHidden()) return false;
    for (let i = 0; i < 8; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      if (await lhm.isRunning()) {
        lhmReady = true;
        return true;
      }
    }
  } catch {
    /* ignore */
  }
  return false;
}

async function readSnapshot() {
  await ensureLhmRunning();
  // 1) Prefer LibreHardwareMonitor (real sensors)
  try {
    const sensors = await lhm.readSensors();
    if (sensors && sensors.ok) {
      const line = lhm.formatSensors(sensors);
      if (line) {
        // LHM 不提供可靠的内存总量，这里从 Windows 性能计数器补回来
        let memUsedGB = null;
        let memTotalGB = null;
        try {
          const native = await readWindowsNative();
          memUsedGB = native.memUsedGB;
          memTotalGB = native.memTotalGB;
        } catch {
          // 补不到就留空
        }
        return {
          ok: true,
          source: 'lhm',
          maxTemp: sensors.maxTemp,
          cpuLoad: sensors.cpuLoad,
          cpuPower: sensors.cpuPower,
          gpuPower: sensors.gpuPower,
          gpuTemp: sensors.gpuTemp,
          gpuLoad: sensors.gpuLoad,
          gpuMemUsedMB: sensors.gpuMemUsedMB,
          gpuMemTotalMB: sensors.gpuMemTotalMB,
          fans: sensors.fans,
          fanRpm: sensors.fans.length ? sensors.fans[0].value : null,
          memUsedGB,
          memTotalGB,
          line,
        };
      }
    }
  } catch {
    // LHM not configured / not running
  }

  // 2) Fallback: Windows-native
  const native = await readWindowsNative();
  const parts = [];
  if (native.maxTemp != null) parts.push('主板热区 ' + native.maxTemp + '°C');
  if (native.cpuLoad != null) parts.push('CPU 使用率 ' + native.cpuLoad + '%');
  if (native.memUsedGB != null) parts.push('内存 ' + native.memUsedGB + '/' + native.memTotalGB + ' GB');
  return {
    ...native,
    source: 'windows',
    line: parts.join('，'),
  };
}

function formatSnapshot(hw) {
  if (!hw || hw.ok !== true) return '';
  if (hw.line) return hw.line;
  const parts = [];
  if (hw.maxTemp != null) parts.push('主板热区 ' + hw.maxTemp + '°C');
  if (hw.cpuLoad != null) parts.push('CPU 使用率 ' + hw.cpuLoad + '%');
  if (hw.memUsedGB != null) parts.push('内存 ' + hw.memUsedGB + '/' + hw.memTotalGB + ' GB');
  return parts.join('，');
}

module.exports = {
  readSnapshot,
  formatSnapshot,
};
