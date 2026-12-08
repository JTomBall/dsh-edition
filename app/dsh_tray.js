/* ===========================================================================
 * 大肥鱼桌宠（DSH 版通用）—— 零侵入 DSH 窗口托盘收纳控制器
 * ---------------------------------------------------------------------------
 * 完全不修改 DeepSeek Harness\resources\app.asar：
 * 1. 点 DSH 右上角「最小化（—）」自动通过 Win32 SW_HIDE 收进大肥鱼托盘，不占任务栏；
 * 2. 支持在大肥鱼托盘或设置页一键「收纳 DSH 到托盘 / 显示 DSH 窗口」；
 * 3. 若 DSH 未运行，可一键静默启动并收进托盘；
 * 4. 大肥鱼退出或助手断开时自动把隐藏的 DSH 恢复到任务栏，绝不失联。
 * =========================================================================== */
'use strict';

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const POWERSHELL = path.join(
  process.env.SystemRoot || 'C:\\Windows',
  'System32',
  'WindowsPowerShell',
  'v1.0',
  'powershell.exe'
);

function findDshExecutable() {
  const candidates = [
    path.join(process.env.LOCALAPPDATA || '', 'Programs', 'DeepSeek Harness', 'DeepSeek Harness.exe'),
    path.join(process.env.ProgramFiles || 'C:\\Program Files', 'DeepSeek Harness', 'DeepSeek Harness.exe'),
  ];
  for (const p of candidates) {
    try { if (p && fs.existsSync(p)) return p; } catch {}
  }
  return '';
}

function createDshTrayController(options = {}) {
  const appDir = String(options.appDir || __dirname);
  const scriptPath = path.join(appDir, 'dsh-window-ctl.ps1');
  const log = typeof options.log === 'function' ? options.log : () => {};
  const onStateChange = typeof options.onStateChange === 'function' ? options.onStateChange : () => {};

  let proc = null;
  let stopping = false;
  let state = {
    autoHide: options.initialAutoHide !== false,
    running: false,
    hidden: false,
    hiddenCount: 0,
  };

  function sendCmd(cmd) {
    if (!proc || proc.killed || !proc.stdin || proc.stdin.destroyed) return false;
    try {
      proc.stdin.write(String(cmd) + '\n');
      return true;
    } catch {
      return false;
    }
  }

  function start() {
    if (proc || stopping) return;
    const nativeExe = path.join(appDir, 'dsh-window-ctl.exe');
    const useNative = fs.existsSync(nativeExe);
    if (!useNative && !fs.existsSync(scriptPath)) return;
    try {
      proc = useNative
        ? spawn(nativeExe, [
            '-AutoHide', state.autoHide ? '1' : '0',
            '-PollMs', '450',
          ], {
            windowsHide: true,
            stdio: ['pipe', 'pipe', 'ignore'],
          })
        : spawn(POWERSHELL, [
            '-NoProfile',
            '-ExecutionPolicy', 'Bypass',
            '-File', scriptPath,
            '-AutoHide', state.autoHide ? '1' : '0',
            '-PollMs', '450',
          ], {
            windowsHide: true,
            stdio: ['pipe', 'pipe', 'ignore'],
          });
      let buf = '';
      proc.stdout.on('data', (chunk) => {
        buf += chunk.toString('utf8');
        let nl;
        while ((nl = buf.indexOf('\n')) !== -1) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (!line.startsWith('{')) continue;
          try {
            const msg = JSON.parse(line);
            state = {
              autoHide: typeof msg.autoHide === 'boolean' ? msg.autoHide : state.autoHide,
              running: Boolean(msg.running),
              hidden: Boolean(msg.hidden),
              hiddenCount: Number(msg.hiddenCount) || 0,
            };
            if (msg.event && msg.event !== 'tick') {
              log(`dsh-tray event=${msg.event} running=${state.running} hidden=${state.hidden}`);
            }
            try { onStateChange({ ...state }); } catch {}
          } catch {}
        }
      });
      proc.on('exit', () => {
        proc = null;
        if (!stopping) {
          setTimeout(() => { if (!stopping) start(); }, 3000);
        }
      });
      log('dsh-tray helper started autoHide=' + state.autoHide);
    } catch (e) {
      log('dsh-tray start failed: ' + ((e && e.message) || e));
    }
  }

  function setAutoHide(enabled) {
    state.autoHide = enabled === true;
    sendCmd(state.autoHide ? 'auto:1' : 'auto:0');
    try { onStateChange({ ...state }); } catch {}
    return { ...state };
  }

  function hideNow() {
    if (!proc) start();
    sendCmd('hide');
    return { ok: true, state: { ...state } };
  }

  function showNow() {
    if (!proc) start();
    sendCmd('show');
    return { ok: true, state: { ...state } };
  }

  function toggle() {
    if (state.hidden) return showNow();
    if (!state.running) return launchHidden();
    return hideNow();
  }

  function launchHidden() {
    const exe = findDshExecutable();
    if (!exe) return { ok: false, error: '未找到 DeepSeek Harness.exe 安装路径' };
    if (!proc) start();
    sendCmd('hide-next');
    try {
      const child = spawn(exe, [], { detached: true, stdio: 'ignore' });
      child.unref();
      log('dsh-tray launched DSH silently -> ' + exe);
      return { ok: true, launched: true, state: { ...state } };
    } catch (e) {
      return { ok: false, error: (e && e.message) || '启动失败' };
    }
  }

  function getState() {
    return { ...state };
  }

  function restoreAndStop() {
    stopping = true;
    if (proc) {
      sendCmd('quit');
      const p = proc;
      proc = null;
      setTimeout(() => { try { p.kill(); } catch {} }, 600);
    }
  }

  return {
    start,
    setAutoHide,
    hideNow,
    showNow,
    toggle,
    launchHidden,
    getState,
    restoreAndStop,
  };
}

module.exports = {
  createDshTrayController,
};
