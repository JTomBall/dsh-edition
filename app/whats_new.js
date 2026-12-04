/* ===========================================================================
 * 大肥鱼桌宠（公开版通用）—— 更新后首次启动指南（更新日志 + 操作手册）
 * ---------------------------------------------------------------------------
 * 仅用于 DSH 公开版与本地 GLM 版（自用版不启用）：
 * - 每次版本更新后首次启动自动弹出一次，顶置展示「本次新功能」；
 * - 同时提供完整更新日志与 README 操作手册，可随时从托盘再次打开；
 * - 优先读取 app/docs/（随 1.5MB 热更新补丁同步），缺失时回退上级目录文档。
 * =========================================================================== */
'use strict';

const fs = require('fs');
const path = require('path');

function readTextSafe(filePath) {
  try {
    if (filePath && fs.existsSync(filePath)) {
      return fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '').trim();
    }
  } catch {}
  return '';
}

function extractTopChangelogSection(changelogMd) {
  const raw = String(changelogMd || '').replace(/\r\n/g, '\n').trim();
  if (!raw) return { heading: '本次版本更新', body: '' };
  const lines = raw.split('\n');
  let start = -1;
  let end = lines.length;
  for (let i = 0; i < lines.length; i++) {
    if (/^#\s+/.test(lines[i])) {
      if (start === -1) start = i;
      else { end = i; break; }
    }
  }
  if (start === -1) {
    return { heading: '本次版本新功能', body: lines.slice(0, 12).join('\n').trim() };
  }
  const heading = lines[start].replace(/^#+\s*/, '').trim();
  const body = lines.slice(start + 1, end).join('\n').trim();
  return { heading, body };
}

function createWhatsNewController(options = {}) {
  const appDir = String(options.appDir || __dirname);
  const rootDir = String(options.rootDir || path.resolve(appDir, '..'));
  const editionTitle = String(options.editionTitle || '大肥鱼桌宠');
  const getPort = typeof options.getPort === 'function' ? options.getPort : () => 0;
  const getVersion = typeof options.getVersion === 'function' ? options.getVersion : () => '';
  const getLastSeenVersion = typeof options.getLastSeenVersion === 'function' ? options.getLastSeenVersion : () => '';
  const setLastSeenVersion = typeof options.setLastSeenVersion === 'function' ? options.setLastSeenVersion : () => {};
  const log = typeof options.log === 'function' ? options.log : () => {};
  const BrowserWindow = options.BrowserWindow;
  const ipcMain = options.ipcMain;

  let whatsNewWin = null;

  function loadPayload() {
    const version = String(getVersion() || '').trim();
    const changelogMd = readTextSafe(path.join(appDir, 'docs', 'changelog.md'))
      || readTextSafe(path.join(rootDir, '更新说明.md'))
      || '暂无更新日志。';
    const manualMd = readTextSafe(path.join(appDir, 'docs', 'manual.md'))
      || readTextSafe(path.join(rootDir, '操作手册.md'))
      || readTextSafe(path.join(rootDir, 'README.md'))
      || '暂无操作手册。';
    const pinned = extractTopChangelogSection(changelogMd);
    return {
      editionTitle,
      version,
      pinnedHeading: pinned.heading,
      pinnedBody: pinned.body,
      changelogMd,
      manualMd,
    };
  }

  function markVersionSeen() {
    const ver = String(getVersion() || '').trim();
    if (!ver) return;
    if (getLastSeenVersion() !== ver) {
      setLastSeenVersion(ver);
      log('whats-new marked seen version=' + ver);
    }
  }

  function shouldShowOnStartup() {
    const ver = String(getVersion() || '').trim();
    if (!ver) return false;
    return String(getLastSeenVersion() || '').trim() !== ver;
  }

  if (ipcMain) {
    ipcMain.handle('pet:whats-new-data', () => loadPayload());
    ipcMain.on('pet:whats-new-close', () => {
      markVersionSeen();
      if (whatsNewWin && !whatsNewWin.isDestroyed()) {
        try { whatsNewWin.close(); } catch {}
      }
    });
  }

  function openWindow(opts = {}) {
    if (!BrowserWindow) return false;
    const port = Number(getPort()) || 0;
    if (!port) {
      log('whats-new open skipped: local server port not ready');
      return false;
    }
    if (opts.markSeen !== false) {
      markVersionSeen();
    }
    if (whatsNewWin && !whatsNewWin.isDestroyed()) {
      try {
        if (whatsNewWin.isMinimized()) whatsNewWin.restore();
        whatsNewWin.show();
        whatsNewWin.focus();
      } catch {}
      return true;
    }
    const iconPath = path.join(rootDir, 'FishPet.ico');
    whatsNewWin = new BrowserWindow({
      width: 780,
      height: 640,
      minWidth: 560,
      minHeight: 460,
      center: true,
      show: false,
      title: editionTitle + ' · 更新日志与操作手册',
      icon: fs.existsSync(iconPath) ? iconPath : undefined,
      backgroundColor: '#f4f8ff',
      autoHideMenuBar: true,
      webPreferences: {
        preload: path.join(appDir, 'whats-new-preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    whatsNewWin.setMenu(null);
    whatsNewWin.once('ready-to-show', () => {
      if (!whatsNewWin || whatsNewWin.isDestroyed()) return;
      whatsNewWin.show();
      whatsNewWin.focus();
    });
    whatsNewWin.on('closed', () => {
      markVersionSeen();
      whatsNewWin = null;
    });
    whatsNewWin.loadURL(`http://127.0.0.1:${port}/app/whats-new.html`);
    log('whats-new window opened reason=' + String(opts.reason || 'manual') + ' ver=' + String(getVersion() || ''));
    return true;
  }

  function maybeShowOnStartup() {
    if (!shouldShowOnStartup()) return false;
    return openWindow({ reason: 'first-launch-after-update', markSeen: true });
  }

  return {
    loadPayload,
    shouldShowOnStartup,
    maybeShowOnStartup,
    openWindow,
    markVersionSeen,
  };
}

module.exports = {
  createWhatsNewController,
  extractTopChangelogSection,
};
