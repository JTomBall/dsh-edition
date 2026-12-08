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
// Windows 前台软件采集器。PowerShell 子进程只读取前台窗口所属进程的进程名、
// 空闲时间和是否全屏；不读取窗口标题、URL、文件、键盘或屏幕内容。
'use strict';

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const {
  createActivityTracker,
  toAgentActivity,
} = require('./activity_state');

const RESTART_DELAY_MS = 5_000;

function powershellPath() {
  if (process.env.SystemRoot) {
    const fixed = path.join(
      process.env.SystemRoot,
      'System32',
      'WindowsPowerShell',
      'v1.0',
      'powershell.exe',
    );
    if (fs.existsSync(fixed)) return fixed;
  }
  return 'powershell.exe';
}

function parseProbeLine(line) {
  const text = String(line || '').trim();
  if (!text) return null;
  try {
    const value = JSON.parse(text);
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

function createActivityMonitor(options = {}) {
  const platform = options.platform || process.platform;
  const clock = typeof options.clock === 'function' ? options.clock : Date.now;
  const spawnImpl = typeof options.spawnImpl === 'function' ? options.spawnImpl : spawn;
  const log = typeof options.log === 'function' ? options.log : () => {};
  const onChange = typeof options.onChange === 'function' ? options.onChange : () => {};
  const probePath = options.probePath || path.join(__dirname, 'activity_probe.ps1');
  const intervalMs = Math.max(1_000, Math.min(30_000, Number(options.intervalMs) || 2_000));
  const tracker = createActivityTracker({
    clock,
    enabled: options.enabled,
    idleThresholdSec: options.idleThresholdSec,
  });

  let child = null;
  let stopping = false;
  let lineBuffer = '';
  let restartTimer = null;
  let lastEmitted = '';

  function emit(snapshot = tracker.snapshot()) {
    const text = JSON.stringify(snapshot);
    if (text === lastEmitted) return snapshot;
    lastEmitted = text;
    try {
      onChange(snapshot);
    } catch (error) {
      log('activity-change-failed');
    }
    return snapshot;
  }

  function clearRestart() {
    if (!restartTimer) return;
    clearTimeout(restartTimer);
    restartTimer = null;
  }

  function stopChild() {
    const current = child;
    child = null;
    lineBuffer = '';
    if (!current) return;
    try {
      current.kill();
    } catch {
      /* 已退出 */
    }
  }

  function scheduleRestart() {
    if (stopping || !tracker.enabled || restartTimer) return;
    restartTimer = setTimeout(() => {
      restartTimer = null;
      start();
    }, RESTART_DELAY_MS);
    restartTimer.unref?.();
  }

  function handleLine(line) {
    const probe = parseProbeLine(line);
    if (!probe) {
      emit(tracker.fail('probe-bad-json'));
      return;
    }
    if (probe.error) {
      emit(tracker.fail('probe-failed'));
      return;
    }
    emit(tracker.ingest({
      processName: probe.processName,
      idleSec: probe.idleSec,
      fullscreen: probe.fullscreen,
      locked: probe.locked,
      isSelf: options.isSelfProcess
        ? options.isSelfProcess(probe.pid)
        : false,
    }, Number(clock())));
  }

  function start() {
    stopping = false;
    clearRestart();
    if (!tracker.enabled || platform !== 'win32' || child) {
      if (platform !== 'win32') emit(tracker.fail('unsupported-platform'));
      return emit();
    }
    const nativeExe = path.join(path.dirname(probePath), 'activity-probe.exe');
    const useNative = !options.probePath && fs.existsSync(nativeExe);
    if (!useNative && !fs.existsSync(probePath)) {
      emit(tracker.fail('probe-missing'));
      return;
    }

    try {
      child = useNative
        ? spawnImpl(nativeExe, ['-IntervalMs', String(intervalMs)], {
            windowsHide: true,
            stdio: ['ignore', 'pipe', 'pipe'],
          })
        : spawnImpl(powershellPath(), [
            '-NoLogo',
            '-NoProfile',
            '-NonInteractive',
            '-ExecutionPolicy',
            'Bypass',
            '-File',
            probePath,
            '-IntervalMs',
            String(intervalMs),
          ], {
            windowsHide: true,
            stdio: ['ignore', 'pipe', 'pipe'],
          });
    } catch {
      child = null;
      emit(tracker.fail('probe-spawn-failed'));
      scheduleRestart();
      return;
    }

    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (chunk) => {
      lineBuffer += String(chunk);
      let newline = lineBuffer.indexOf('\n');
      while (newline >= 0) {
        const line = lineBuffer.slice(0, newline).replace(/\r$/, '');
        lineBuffer = lineBuffer.slice(newline + 1);
        handleLine(line);
        newline = lineBuffer.indexOf('\n');
      }
    });
    child.stderr?.on('data', (chunk) => {
      if (String(chunk || '').trim()) log('activity-probe-stderr');
    });
    child.on('error', () => {
      child = null;
      emit(tracker.fail('probe-process-failed'));
      scheduleRestart();
    });
    child.on('exit', () => {
      child = null;
      lineBuffer = '';
      if (stopping || !tracker.enabled) return;
      emit(tracker.fail('probe-stopped'));
      scheduleRestart();
    });
    emit(tracker.snapshot());
  }

  function setEnabled(enabled) {
    const next = enabled !== false;
    clearRestart();
    if (!next) {
      stopping = true;
      stopChild();
    }
    const snapshot = tracker.setEnabled(next);
    lastEmitted = '';
    if (next) start();
    else emit(snapshot);
    return snapshot;
  }

  function clear() {
    return emit(tracker.clear(Number(clock())));
  }

  function snapshot() {
    return tracker.snapshot(Number(clock()));
  }

  function agentActivity() {
    return toAgentActivity(snapshot());
  }

  function dispose() {
    stopping = true;
    clearRestart();
    stopChild();
  }

  if (tracker.enabled) start();
  else emit(tracker.snapshot());

  return {
    start,
    dispose,
    setEnabled,
    clear,
    snapshot,
    agentActivity,
  };
}

module.exports = {
  RESTART_DELAY_MS,
  createActivityMonitor,
  parseProbeLine,
  powershellPath,
};
