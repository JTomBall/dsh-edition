/* ===========================================================================
 * 大肥鱼桌宠（非自用版通用）—— 热更新重启强制弹窗：跨版本差异目录 + 顶置最新操作手册
 * ---------------------------------------------------------------------------
 * 适用于统合版（fishpet-unified）与给fu的分支（主人自用版 asus-local 不启用）：
 * 1. 每次热更新重启后强制置顶弹出一次（自动对比 prevVersion -> currentVersion）；
 * 2. 若用户跨多版本升级（例如 v1.15 -> v1.19），自动合并整理期间全部版本的新增/优化/修复差异；
 * 3. 操作手册页自动同步最新 app/docs/manual.md，并在最顶部动态顶置本次升级涉及的新功能速查；
 * 4. 顶部同步展示本次新增云端可选模块，由用户自主一键实装或暂不安装。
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

function normalizeVer(raw) {
  const s = String(raw || '').trim();
  // Prefer explicit v-prefixed version tags (e.g. v1.19 / fu-v1.24 / asus-v1.25) so dates like 2026.12.25 never shadow the version!
  const prefixed = s.match(/(?:fu-v|asus-v|\bv)(\d+(?:\.\d+){1,3})/i);
  if (prefixed) return prefixed[1];
  const plain = s.match(/(?:^|[^\d.])(?!20\d\d\.)(\d{1,2}\.\d+(?:\.\d+){0,2})(?!\d)/);
  return plain ? plain[1] : '';
}

function compareSemver(a, b) {
  const pa = normalizeVer(a).split('.').filter(Boolean).map((n) => Number(n) || 0);
  const pb = normalizeVer(b).split('.').filter(Boolean).map((n) => Number(n) || 0);
  if (!pa.length && !pb.length) return 0;
  if (!pa.length) return -1;
  if (!pb.length) return 1;
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const av = pa[i] || 0;
    const bv = pb[i] || 0;
    if (av > bv) return 1;
    if (av < bv) return -1;
  }
  return 0;
}

function parseChangelogSections(changelogMd) {
  const raw = String(changelogMd || '').replace(/\r\n/g, '\n').trim();
  if (!raw) return [];
  const lines = raw.split('\n');
  const sections = [];
  let cur = null;

  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i];
    const hm = ln.match(/^#{1,2}\s+(.+)$/);
    if (hm) {
      const heading = hm[1].trim();
      const ver = normalizeVer(heading);
      // Treat top-level `#` headings or `## vX.Y` headings as version boundaries
      if (/^#\s+/.test(ln) || ver) {
        if (cur) {
          cur.body = cur.bodyLines.join('\n').trim();
          sections.push(cur);
        }
        cur = { heading, version: ver, bodyLines: [] };
        continue;
      }
    }
    if (cur) cur.bodyLines.push(ln);
  }
  if (cur) {
    cur.body = cur.bodyLines.join('\n').trim();
    sections.push(cur);
  }
  return sections;
}

function extractTopChangelogSection(changelogMd) {
  const secs = parseChangelogSections(changelogMd);
  if (secs.length) {
    return { heading: secs[0].heading, version: secs[0].version, body: secs[0].body };
  }
  const raw = String(changelogMd || '').replace(/\r\n/g, '\n').trim();
  return { heading: '本次版本更新', version: '', body: raw.split('\n').slice(0, 14).join('\n').trim() };
}

function buildVersionDiffSummary(changelogMd, prevVersion, currentVersion) {
  const prevNorm = normalizeVer(prevVersion);
  const curNorm = normalizeVer(currentVersion);
  const secs = parseChangelogSections(changelogMd);
  const top = extractTopChangelogSection(changelogMd);

  if (!prevNorm || !curNorm || compareSemver(curNorm, prevNorm) <= 0) {
    return {
      isUpgrade: false,
      isCrossVersion: false,
      prevVersion: prevNorm,
      currentVersion: curNorm || top.version,
      matchedCount: secs.length ? 1 : 0,
      badgeText: curNorm ? `✨ 当前版本 v${curNorm}` : '✨ 最新版本',
      pinnedHeading: top.heading || (curNorm ? `v${curNorm} 最新功能` : '本次版本更新'),
      pinnedBody: top.body,
      diffVersions: top.version ? [top.version] : [],
    };
  }

  const between = secs.filter((s) => s.version && compareSemver(s.version, prevNorm) > 0 && compareSemver(s.version, curNorm) <= 0);
  if (!between.length) {
    return {
      isUpgrade: true,
      isCrossVersion: false,
      prevVersion: prevNorm,
      currentVersion: curNorm,
      matchedCount: 1,
      badgeText: `🚀 已热更新：v${prevNorm} → v${curNorm}`,
      pinnedHeading: `从 v${prevNorm} 升级至 v${curNorm} · ${top.heading}`,
      pinnedBody: top.body,
      diffVersions: [curNorm],
    };
  }

  const isCross = between.length > 1;
  const mergedBody = between.length === 1
    ? between[0].body
    : between.map((s) => `### 🆕 ${s.heading}\n${s.body}`).join('\n\n---\n\n');

  return {
    isUpgrade: true,
    isCrossVersion: isCross,
    prevVersion: prevNorm,
    currentVersion: curNorm,
    matchedCount: between.length,
    badgeText: isCross
      ? `🚀 跨版本热更新：v${prevNorm} → v${curNorm}（自动汇总 ${between.length} 个版本差异）`
      : `🚀 已热更新：v${prevNorm} → v${curNorm}`,
    pinnedHeading: isCross
      ? `版本对比汇总（v${prevNorm} → v${curNorm} · 共跨越 ${between.length} 个版本）`
      : `本次升级详情（v${prevNorm} → v${curNorm}）`,
    pinnedBody: mergedBody,
    diffVersions: between.map((s) => s.version),
  };
}

function buildPinnedManualMd(manualMd, diff) {
  const base = String(manualMd || '').trim();
  if (!diff || !diff.pinnedBody) return base || '暂无操作手册。';
  // If manual already starts with the exact current version pin banner, only inject cross-version diff banner when jumping >1 version
  const hasCurrentPin = diff.currentVersion && base.slice(0, 320).includes(`v${diff.currentVersion}`);
  if (hasCurrentPin && !diff.isCrossVersion) {
    return base;
  }
  const header = diff.isUpgrade
    ? `# 🌟 本次升级最新内容顶置（v${diff.prevVersion} → v${diff.currentVersion}）`
    : `# 🌟 最新版本速览（${diff.currentVersion ? 'v' + diff.currentVersion : '最新版'}）`;
  const banner = `${header}\n\n> 以下为系统根据你升级前后的版本号自动整理的新增与变更要点，向下继续查看全功能设置与操作手册。\n\n${diff.pinnedBody}\n\n---\n\n`;
  return banner + base;
}

function createWhatsNewController(options = {}) {
  const appDir = String(options.appDir || __dirname);
  const rootDir = String(options.rootDir || path.resolve(appDir, '..'));
  const editionTitle = String(options.editionTitle || '大肥鱼桌宠');
  const getPort = typeof options.getPort === 'function' ? options.getPort : () => 0;
  const getVersion = typeof options.getVersion === 'function' ? options.getVersion : () => '';
  const getLastSeenVersion = typeof options.getLastSeenVersion === 'function' ? options.getLastSeenVersion : () => '';
  const setLastSeenVersion = typeof options.setLastSeenVersion === 'function' ? options.setLastSeenVersion : () => {};
  const getNewAddons = typeof options.getNewAddons === 'function' ? options.getNewAddons : () => [];
  const onInstallAddon = typeof options.installAddon === 'function' ? options.installAddon : async () => ({ ok: false, error: 'unsupported' });
  const onDismissAddon = typeof options.dismissAddon === 'function' ? options.dismissAddon : () => ({ ok: true });
  const onOpenAddon = typeof options.openAddon === 'function' ? options.openAddon : () => ({ ok: false });
  const onRestartNow = typeof options.restartNow === 'function' ? options.restartNow : () => ({ ok: false });
  const log = typeof options.log === 'function' ? options.log : () => {};
  const BrowserWindow = options.BrowserWindow;
  const ipcMain = options.ipcMain;

  let whatsNewWin = null;
  // Snapshot previous version before markVersionSeen() overwrites prefs, so the popup always computes exact prev -> cur diff
  let capturedPrevVersion = String(getLastSeenVersion() || '').trim();

  function loadPayload() {
    const version = String(getVersion() || '').trim();
    const changelogMd = readTextSafe(path.join(appDir, 'docs', 'changelog.md'))
      || readTextSafe(path.join(rootDir, '更新说明.md'))
      || '暂无更新日志。';
    const rawManualMd = readTextSafe(path.join(appDir, 'docs', 'manual.md'))
      || readTextSafe(path.join(rootDir, '操作手册.md'))
      || readTextSafe(path.join(rootDir, 'README.md'))
      || '暂无操作手册。';
    const diff = buildVersionDiffSummary(changelogMd, capturedPrevVersion, version);
    const manualMd = buildPinnedManualMd(rawManualMd, diff);
    let newAddons = [];
    try {
      const list = getNewAddons();
      if (Array.isArray(list)) newAddons = list;
    } catch {}
    return {
      editionTitle,
      version,
      prevVersion: diff.prevVersion,
      isUpgrade: diff.isUpgrade,
      isCrossVersion: diff.isCrossVersion,
      matchedCount: diff.matchedCount,
      badgeText: diff.badgeText,
      pinnedHeading: diff.pinnedHeading,
      pinnedBody: diff.pinnedBody,
      changelogMd,
      manualMd,
      newAddons,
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
    ipcMain.handle('pet:whats-new-install-addon', async (_e, id) => await onInstallAddon(String(id || '').trim()));
    ipcMain.handle('pet:whats-new-dismiss-addon', (_e, id) => onDismissAddon(String(id || '').trim()));
    ipcMain.handle('pet:whats-new-open-addon', (_e, id) => onOpenAddon(String(id || '').trim()));
    ipcMain.handle('pet:whats-new-restart', () => onRestartNow());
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
    const prevNow = String(getLastSeenVersion() || '').trim();
    if (prevNow && prevNow !== String(getVersion() || '').trim()) {
      capturedPrevVersion = prevNow;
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
    const forceFront = Boolean(opts.forceFront || opts.reason === 'first-launch-after-update');
    whatsNewWin = new BrowserWindow({
      width: 860,
      height: 700,
      minWidth: 600,
      minHeight: 500,
      center: true,
      show: false,
      title: editionTitle + ' · 更新目录与操作手册',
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
      if (forceFront) {
        try { whatsNewWin.setAlwaysOnTop(true, 'screen-saver'); } catch {}
      }
      whatsNewWin.show();
      whatsNewWin.focus();
      if (forceFront) {
        setTimeout(() => {
          try { if (whatsNewWin && !whatsNewWin.isDestroyed()) whatsNewWin.setAlwaysOnTop(false); } catch {}
        }, 900);
      }
    });
    whatsNewWin.on('closed', () => {
      markVersionSeen();
      whatsNewWin = null;
    });
    whatsNewWin.loadURL(`http://127.0.0.1:${port}/app/whats-new.html`);
    log('whats-new window opened reason=' + String(opts.reason || 'manual') + ' prev=' + capturedPrevVersion + ' ver=' + String(getVersion() || ''));
    return true;
  }

  function maybeShowOnStartup() {
    if (!shouldShowOnStartup()) return false;
    return openWindow({ reason: 'first-launch-after-update', markSeen: true, forceFront: true });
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
  parseChangelogSections,
  buildVersionDiffSummary,
  buildPinnedManualMd,
  normalizeVer,
  compareSemver,
};
