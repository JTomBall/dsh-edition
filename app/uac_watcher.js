/* ===========================================================================
 * 大肥鱼桌宠 —— UAC 授权等待监听 & Telegram Bot 主动询问模块（全版本通用）
 * ---------------------------------------------------------------------------
 * 1. 当桌宠运行中检测到 Windows UAC 审批进程（consent.exe）持续等待 >= 3 秒时，
 *    自动尝试识别触发程序并通过 Telegram Bot 向用户发消息询问并附交互按钮；
 * 2. 60 秒后若仍未处理且用户未静音，补发一次温和提醒；
 * 3. UAC 窗口关闭后立即补发「已处理/关闭」通知；
 * 4. 仅在 Telegram 已配置且就绪时才运行，平时极轻量（tasklist 精确过滤，不拉起 PowerShell）；
 * 5. 严格遵守 Windows UAC 安全边界：只提醒与询问，绝不尝试绕过或自动点击 UAC。
 * =========================================================================== */
'use strict';

const { execFile } = require('child_process');
const path = require('path');

const POWERSHELL = path.join(
  process.env.SystemRoot || 'C:\\Windows',
  'System32',
  'WindowsPowerShell',
  'v1.0',
  'powershell.exe'
);

function createUacWatcher(options = {}) {
  const getNotifier = typeof options.getNotifier === 'function' ? options.getNotifier : () => null;
  const log = typeof options.log === 'function' ? options.log : () => {};
  const pollIntervalMs = Math.max(1500, Number(options.pollIntervalMs) || 3000);
  const debounceMs = Math.max(1500, Number(options.debounceMs) || 3000);
  const remindAfterMs = Math.max(30000, Number(options.remindAfterMs) || 60000);

  let timer = null;
  let checking = false;
  let stopped = false;

  // Active UAC prompt state
  let activeSince = 0;
  let activeId = '';
  let activeSource = '';
  let notified = false;
  let reminded = false;
  let mutedId = '';

  function probeConsentPids() {
    return new Promise((resolve) => {
      if (process.platform !== 'win32') { resolve([]); return; }
      execFile('tasklist.exe', ['/FI', 'IMAGENAME eq consent.exe', '/FO', 'CSV', '/NH'], {
        windowsHide: true,
        timeout: 2500,
        maxBuffer: 64 * 1024,
      }, (err, stdout) => {
        if (err) { resolve([]); return; }
        const text = String(stdout || '');
        const pids = [];
        for (const line of text.split(/\r?\n/)) {
          const m = line.match(/^"consent\.exe","(\d+)"/i);
          if (m) pids.push(Number(m[1]));
        }
        resolve(pids);
      });
    });
  }

  function inspectTriggerProcess() {
    return new Promise((resolve) => {
      if (process.platform !== 'win32') { resolve(''); return; }
      // Best-effort: inspect consent.exe CommandLine ("consent.exe <hwnd> <reqPid> ...") to identify requester
      const cmd = `$c = Get-CimInstance Win32_Process -Filter "Name='consent.exe'" -ErrorAction SilentlyContinue | Select-Object -First 1; if (-not $c) { exit 0 }; $cl = [string]$c.CommandLine; if ($cl -match 'consent\\.exe"?\\s+\\d+\\s+(\\d+)') { $rp = [int]$Matches[1]; $p = Get-CimInstance Win32_Process -Filter ("ProcessId=" + $rp) -ErrorAction SilentlyContinue; if ($p) { Write-Output ($p.Name + '|' + [string]$p.ExecutablePath); exit 0 } }; Write-Output ''`;
      execFile(POWERSHELL, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', cmd], {
        windowsHide: true,
        timeout: 3500,
        maxBuffer: 64 * 1024,
      }, (err, stdout) => {
        if (err) { resolve(''); return; }
        const line = String(stdout || '').trim();
        if (!line) { resolve(''); return; }
        const parts = line.split('|');
        const name = (parts[0] || '').trim();
        resolve(name);
      });
    });
  }

  function isTelegramAvailable() {
    const notifier = getNotifier();
    if (!notifier || typeof notifier.telegramReady !== 'function') return null;
    if (!notifier.telegramReady()) return null;
    if (notifier.config && notifier.config.events && notifier.config.events.uacAlert === false) return null;
    return notifier;
  }

  function buildUacKeyboard(id) {
    return {
      inline_keyboard: [
        [
          { text: '🔍 再查一次状态', callback_data: 'uac:status:' + id },
          { text: '👀 截屏看看', callback_data: 'uac:screen:' + id },
        ],
        [
          { text: '🔕 这次知道了，别再提醒', callback_data: 'uac:mute:' + id },
        ],
      ],
    };
  }

  async function tick() {
    if (stopped || checking) return;
    const notifier = isTelegramAvailable();
    if (!notifier) return;
    checking = true;
    try {
      const pids = await probeConsentPids();
      const now = Date.now();
      if (pids.length > 0) {
        if (!activeSince) {
          activeSince = now;
          activeId = String(pids[0]) + '_' + String(now).slice(-5);
          activeSource = '';
          notified = false;
          reminded = false;
        }
        const waitedMs = now - activeSince;
        if (!notified && waitedMs >= debounceMs) {
          notified = true;
          activeSource = await inspectTriggerProcess().catch(() => '');
          const waitedSec = Math.max(1, Math.round(waitedMs / 1000));
          const who = activeSource ? activeSource : '未知程序（系统 UAC 审批）';
          const msg =
            '🛡️ 电脑端正在等待你的 UAC 管理员授权确认\n' +
            `• 触发程序：${who}\n` +
            `• 已等待：约 ${waitedSec} 秒\n\n` +
            '请问现在要处理这次提权请求吗？（受 Windows 安全桌面限制，需回到电脑点击「是」或「否」；点完后我会自动告诉你结果）';
          log(`uac-watcher detected consent.exe pid=${pids[0]} source=${who}`);
          await notifier.sendTelegramMessage(msg, {
            replyMarkup: buildUacKeyboard(activeId),
          }).catch(() => {});
        } else if (notified && !reminded && mutedId !== activeId && waitedMs >= remindAfterMs) {
          reminded = true;
          const waitedSec = Math.round(waitedMs / 1000);
          const who = activeSource ? `（${activeSource}）` : '';
          await notifier.sendTelegramMessage(
            `⏱️ 提醒：电脑端的 UAC 管理员授权窗口${who}仍在等待确认（已等待 ${waitedSec} 秒）。`,
            { replyMarkup: buildUacKeyboard(activeId) }
          ).catch(() => {});
        }
      } else if (activeSince) {
        const wasNotified = notified;
        const wasMuted = mutedId === activeId;
        const waitedSec = Math.max(1, Math.round((now - activeSince) / 1000));
        const who = activeSource ? `（${activeSource}）` : '';
        activeSince = 0;
        activeId = '';
        activeSource = '';
        notified = false;
        reminded = false;
        if (wasNotified && !wasMuted) {
          log(`uac-watcher consent.exe closed after ${waitedSec}s`);
          await notifier.sendTelegramMessage(
            `✅ 电脑端的 UAC 授权窗口${who}已处理并关闭（共等待约 ${waitedSec} 秒）。`
          ).catch(() => {});
        }
      }
    } catch (e) {
      log('uac-watcher error: ' + ((e && e.message) || e));
    } finally {
      checking = false;
    }
  }

  function start() {
    if (timer || process.platform !== 'win32') return;
    stopped = false;
    timer = setInterval(() => { tick().catch(() => {}); }, pollIntervalMs);
    log('uac-watcher started');
  }

  function stop() {
    stopped = true;
    if (timer) { clearInterval(timer); timer = null; }
  }

  function muteCurrent(id) {
    mutedId = id || activeId || 'muted';
  }

  async function getLiveStatus() {
    const pids = await probeConsentPids();
    if (!pids.length) {
      return { waiting: false, waitedSec: 0, source: '' };
    }
    const waitedSec = activeSince ? Math.max(1, Math.round((Date.now() - activeSince) / 1000)) : 1;
    const source = activeSource || (await inspectTriggerProcess().catch(() => ''));
    return { waiting: true, pid: pids[0], waitedSec, source };
  }

  return {
    start,
    stop,
    muteCurrent,
    getLiveStatus,
    probeConsentPids,
  };
}

module.exports = {
  createUacWatcher,
};
