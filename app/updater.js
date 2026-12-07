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
// FishPet updater core. This module only talks to the public release feed,
// downloads a verified Setup executable, and exposes deterministic helpers for
// the Electron main process and tests. It never touches user data.
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pipeline } = require('stream/promises');
// 安装/补丁流程要拉起 PowerShell，缺这一行会让「一键更新」直接报
// "spawn is not defined"。
const { spawn, execFileSync } = require('node:child_process');

const RELEASE_API_URL =
  'https://api.github.com/repos/JTomBall/dsh-edition/releases/latest';
const MIRROR_PREFIX = 'https://gh-proxy.org/';
const MIRROR_PREFIXES = ['https://gh-proxy.org/', 'https://gh-proxy.com/'];
const RELEASE_CACHE_MS = 10 * 60 * 1000;
const METADATA_TIMEOUT_MS = 20 * 1000;
const DOWNLOAD_TIMEOUT_MS = 20 * 60 * 1000;

function normalizeVersion(value) {
  return String(value || '')
    .trim()
    .replace(/^v/i, '')
    .match(/\d+(?:\.\d+){0,3}/)?.[0] || '';
}

function versionParts(value) {
  const normalized = normalizeVersion(value);
  if (!normalized) return [];
  return normalized.split('.').map((part) => Number(part) || 0);
}

function compareVersions(left, right) {
  const a = versionParts(left);
  const b = versionParts(right);
  const length = Math.max(a.length, b.length);
  for (let index = 0; index < length; index += 1) {
    const av = a[index] || 0;
    const bv = b[index] || 0;
    if (av > bv) return 1;
    if (av < bv) return -1;
  }
  return 0;
}

function parseSha256(text) {
  const match = String(text || '').match(/\b[a-f0-9]{64}\b/i);
  return match ? match[0].toLowerCase() : '';
}

function selectInstallerAsset(assets) {
  if (!Array.isArray(assets)) return null;
  return assets.find((asset) => {
    const name = String(asset?.name || '');
    return /^FishPet-Setup-.+\.exe$/i.test(name)
      && !/\.(sha256|sig|json)$/i.test(name);
  }) || null;
}

function selectChecksumAsset(assets, installerAsset) {
  if (!Array.isArray(assets)) return null;
  const installerName = String(installerAsset?.name || '');
  return assets.find((asset) => {
    const name = String(asset?.name || '');
    if (!name || name === installerName) return false;
    if (/\.sha256$/i.test(name)) {
      return !installerName || name.includes(installerName);
    }
    return false;
  }) || null;
}

function mirrorUrls(url) {
  const value = String(url || '');
  if (!/^https:\/\/(?:api\.)?github\.com\//i.test(value)) return [];
  return MIRROR_PREFIXES.map((prefix) => prefix + value);
}

function mirrorUrl(url) {
  const list = mirrorUrls(url);
  return list[0] || '';
}

function uniqueUrls(values) {
  const seen = new Set();
  return values
    .map((value) => String(value || '').trim())
    .filter((value) => {
      if (!value || seen.has(value)) return false;
      seen.add(value);
      return true;
    });
}

function responseUrls(primary, extra = []) {
  return uniqueUrls([
    ...(process.env.FISH_PET_DOWNLOAD_MIRROR === '0' ? [] : mirrorUrls(primary)),
    primary,
    ...extra,
  ]);
}


// 增量补丁：只包含 app/ 目录的 zip，体积约 1 MB，用于快速更新
function selectPatchAsset(assets) {
  if (!Array.isArray(assets)) return null;
  return assets.find((asset) => {
    const name = String(asset?.name || '');
    return /^fishpet-app-.+\.zip$/i.test(name) && !/\.sha256$/i.test(name);
  }) || null;
}

function selectPatchChecksumAsset(assets, patchAsset) {
  if (!Array.isArray(assets) || !patchAsset) return null;
  const patchName = String(patchAsset.name || '');
  return assets.find((asset) => {
    const name = String(asset?.name || '');
    return /\.sha256$/i.test(name) && name.includes(patchName);
  }) || null;
}

function apiUrls() {
  const override = String(process.env.FISH_PET_UPDATE_API || '').trim();
  if (override) return [override];
  return uniqueUrls([
    ...(process.env.FISH_PET_DOWNLOAD_MIRROR === '0' ? [] : mirrorUrls(RELEASE_API_URL)),
    RELEASE_API_URL,
  ]);
}

async function fetchWithTimeout(fetchImpl, url, options = {}, timeoutMs = METADATA_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, {
      ...options,
      signal: controller.signal,
      redirect: 'follow',
    });
  } finally {
    clearTimeout(timer);
  }
}

async function fetchText(fetchImpl, urls, options = {}, timeoutMs = METADATA_TIMEOUT_MS) {
  let lastError = 'update-feed-unavailable';
  for (const url of uniqueUrls(urls)) {
    try {
      const response = await fetchWithTimeout(fetchImpl, url, options, timeoutMs);
      if (!response.ok) {
        lastError = `http-${response.status}`;
        continue;
      }
      return { ok: true, text: await response.text(), url };
    } catch (error) {
      lastError = error?.name === 'AbortError' ? 'timeout' : (error?.message || 'network-error');
    }
  }
  return { ok: false, error: lastError };
}

let cachedRelease = null;

async function readRelease(fetchImpl, force = false) {
  if (
    !force
    && cachedRelease
    && Date.now() - cachedRelease.fetchedAt < RELEASE_CACHE_MS
  ) {
    return cachedRelease.value;
  }
  const result = await fetchText(fetchImpl, apiUrls(), {
    headers: {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'FishPet-Desktop-Updater',
    },
  });
  if (!result.ok) {
    return { ok: false, error: result.error };
  }
  let release;
  try {
    release = JSON.parse(result.text);
  } catch {
    return { ok: false, error: 'bad-update-json' };
  }
  const value = { ok: true, release, source: result.url };
  cachedRelease = { fetchedAt: Date.now(), value };
  return value;
}

async function checkForUpdate(options = {}) {
  const currentVersion = normalizeVersion(options.currentVersion);
  if (!currentVersion) return { ok: false, error: 'current-version-missing' };
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  if (typeof fetchImpl !== 'function') return { ok: false, error: 'fetch-unavailable' };

  const feed = await readRelease(fetchImpl, options.force === true);
  if (!feed.ok) {
    return {
      ok: false,
      currentVersion,
      error: feed.error || 'update-feed-unavailable',
    };
  }

  const release = feed.release || {};
  const latestVersion = normalizeVersion(release.tag_name || release.name);
  const installerAsset = selectInstallerAsset(release.assets);
  const checksumAsset = selectChecksumAsset(release.assets, installerAsset);
  const patchAsset = selectPatchAsset(release.assets);
  const patchChecksumAsset = selectPatchChecksumAsset(release.assets, patchAsset);
  const patchDigest = String(patchAsset?.digest || '');
  const patchSha256 = /^sha256:/i.test(patchDigest)
    ? parseSha256(patchDigest.replace(/^sha256:/i, ''))
    : '';
  const available = Boolean(
    latestVersion
    && compareVersions(latestVersion, currentVersion) > 0
  );
  const digest = String(installerAsset?.digest || '');
  const expectedSha256 = /^sha256:/i.test(digest)
    ? parseSha256(digest.replace(/^sha256:/i, ''))
    : '';

  return {
    ok: true,
    currentVersion,
    latestVersion,
    available: available && Boolean(patchAsset?.browser_download_url || installerAsset?.browser_download_url),
    newerReleaseFound: available,
    releaseName: String(release.name || ''),
    releaseUrl: String(release.html_url || ''),
    publishedAt: String(release.published_at || ''),
    notes: String(release.body || ''),
    installer: installerAsset
      ? {
        name: String(installerAsset.name || ''),
        size: Number(installerAsset.size) || 0,
        downloadUrl: String(installerAsset.browser_download_url || ''),
        checksumUrl: String(checksumAsset?.browser_download_url || ''),
        expectedSha256,
      }
      : null,
    patch: patchAsset
      ? {
        name: String(patchAsset.name || ''),
        size: Number(patchAsset.size) || 0,
        downloadUrl: String(patchAsset.browser_download_url || ''),
        checksumUrl: String(patchChecksumAsset?.browser_download_url || ''),
        expectedSha256: patchSha256,
      }
      : null,
    error: available && !patchAsset && !installerAsset ? 'release-has-no-installer' : '',
  };
}

async function sha256File(file) {
  const hash = crypto.createHash('sha256');
  await pipeline(fs.createReadStream(file), hash);
  return hash.digest('hex');
}

async function resolveExpectedSha256(fetchImpl, update) {
  const installer = update?.installer || {};
  if (installer.expectedSha256) return installer.expectedSha256.toLowerCase();
  if (!installer.checksumUrl) return '';
  const result = await fetchText(
    fetchImpl,
    responseUrls(installer.checksumUrl),
    { headers: { 'User-Agent': 'FishPet-Desktop-Updater' } },
  );
  return result.ok ? parseSha256(result.text) : '';
}

async function downloadToFile(fetchImpl, url, target, onProgress) {
  const response = await fetchWithTimeout(
    fetchImpl,
    url,
    { headers: { 'User-Agent': 'FishPet-Desktop-Updater' } },
    DOWNLOAD_TIMEOUT_MS,
  );
  if (!response.ok) throw new Error(`http-${response.status}`);
  if (!response.body) throw new Error('empty-download-body');
  const total = Number(response.headers.get('content-length')) || 0;
  let received = 0;
  const input = response.body;
  const output = fs.createWriteStream(target);
  try {
    for await (const chunk of input) {
      received += chunk.length;
      if (!output.write(chunk)) {
        await new Promise((resolve) => output.once('drain', resolve));
      }
      if (typeof onProgress === 'function') {
        onProgress({
          received,
          total,
          percent: total > 0 ? Math.min(100, Math.round(received / total * 100)) : 0,
        });
      }
    }
  } finally {
    await new Promise((resolve, reject) => {
      output.end((error) => (error ? reject(error) : resolve()));
    });
  }
  return { ok: true, received, total };
}


// 增量补丁下载：只包含 app/ 目录的 zip，体积远小于完整安装包
async function downloadPatch(options = {}) {
  const update = options.update;
  const patch = update?.patch;
  if (!update?.available || !patch?.downloadUrl || !patch?.name) {
    return { ok: false, error: 'no-patch-available' };
  }
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  if (typeof fetchImpl !== 'function') return { ok: false, error: 'fetch-unavailable' };
  const updatesDir = options.updatesDir || path.join(os.tmpdir(), 'FishPet-Updates');
  fs.mkdirSync(updatesDir, { recursive: true });
  const safeName = path.basename(patch.name).replace(/[^a-z0-9._-]/gi, '_');
  const target = path.join(updatesDir, safeName);
  const partial = target + '.part';
  try { fs.rmSync(partial, { force: true }); } catch {}

  const expected = String(options.expectedSha256 || patch.expectedSha256 || '').toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(expected)) {
    return { ok: false, error: 'checksum-missing' };
  }

  let lastError = 'download-failed';
  for (const url of responseUrls(patch.downloadUrl)) {
    try {
      const result = await downloadToFile(fetchImpl, url, partial, (progress) => options.onProgress?.({
        ...progress,
        phase: 'downloading',
      }));
      if (!result.ok) { lastError = result.error || 'download-failed'; continue; }
      const actual = await sha256File(partial);
      if (actual !== expected) {
        lastError = 'checksum-mismatch';
        try { fs.rmSync(partial, { force: true }); } catch {}
        continue;
      }
      fs.rmSync(target, { force: true });
      fs.renameSync(partial, target);
      return { ok: true, path: target, name: safeName };
    } catch (error) {
      lastError = error?.message || 'download-failed';
    }
  }
  return { ok: false, error: lastError };
}

async function downloadInstaller(options = {}) {
  const update = options.update;
  const installer = update?.installer;
  if (!update?.available || !installer?.downloadUrl || !installer?.name) {
    return { ok: false, error: 'no-update-available' };
  }
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  if (typeof fetchImpl !== 'function') return { ok: false, error: 'fetch-unavailable' };

  const updatesDir = options.updatesDir
    || path.join(os.tmpdir(), 'FishPet-Updates');
  fs.mkdirSync(updatesDir, { recursive: true });
  const safeName = path.basename(installer.name).replace(/[^a-z0-9._-]/gi, '_');
  const target = path.join(updatesDir, safeName);
  const partial = target + '.part';
  try {
    fs.rmSync(partial, { force: true });
  } catch {}

  const expected = String(
    options.expectedSha256 || await resolveExpectedSha256(fetchImpl, update)
  ).toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(expected)) {
    return { ok: false, error: 'checksum-missing' };
  }

  let lastError = 'download-failed';
  for (const url of responseUrls(installer.downloadUrl)) {
    try {
      const result = await downloadToFile(
        fetchImpl,
        url,
        partial,
        (progress) => options.onProgress?.({
          ...progress,
          phase: 'downloading',
          source: url,
        }),
      );
      const actual = await sha256File(partial);
      if (actual !== expected) {
        fs.rmSync(partial, { force: true });
        lastError = 'checksum-mismatch';
        continue;
      }
      fs.rmSync(target, { force: true });
      fs.renameSync(partial, target);
      return {
        ok: true,
        file: target,
        size: result.received,
        sha256: actual,
        source: url,
      };
    } catch (error) {
      try { fs.rmSync(partial, { force: true }); } catch {}
      lastError = error?.name === 'AbortError' ? 'timeout' : (error?.message || 'download-failed');
    }
  }
  return { ok: false, error: lastError };
}

function clearReleaseCache() {
  cachedRelease = null;
}

function readPackageVersion(file) {
  try {
    return String(JSON.parse(fs.readFileSync(file, 'utf8')).version || '');
  } catch {
    return '';
  }
}

// Electron 退出时会连带杀掉它 spawn 的非 detached 子进程（实测：app.quit() 之后
// PowerShell 立刻消失，update.log 一行都不写）。所以安装/重启助手必须交给
// 任务计划程序启动，进程树完全脱离桌宠，桌宠退出不会带走它。
//
// 但任务计划程序直接跑 powershell 会在用户会话里弹出 Windows Terminal：窗口不会
// 自己消失，而且桌宠会变成那个控制台的子进程 —— 关掉窗口就把桌宠一起带走。
// 所以再包一层 wscript：助手完全无窗口，桌宠也不再附着在任何控制台上。
function launchViaScheduledTask(taskName, scriptPath, scriptArgs) {
  const command = 'powershell.exe -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "'
    + scriptPath + '" ' + String(scriptArgs || '');
  let vbsPath = '';
  try {
    vbsPath = path.join(path.dirname(scriptPath), taskName + '-run.vbs');
    const vbs = [
      'Set sh = CreateObject("WScript.Shell")',
      'sh.Run "' + command.replace(/"/g, '""') + '", 0, False',
      '',
    ].join('\r\n');
    fs.writeFileSync(vbsPath, vbs, 'ascii');
  } catch (error) {
    vbsPath = '';
  }
  const tr = vbsPath ? 'wscript.exe "' + vbsPath + '"' : command;
  execFileSync('schtasks', [
    '/create', '/tn', taskName, '/tr', tr,
    '/sc', 'once', '/st', '00:00', '/f',
  ], { stdio: 'ignore', windowsHide: true });
  execFileSync('schtasks', ['/run', '/tn', taskName], {
    stdio: 'ignore', windowsHide: true,
  });
}

function createUpdater(options = {}) {
  const app = options.app;
  const installDir = path.resolve(options.installDir || path.join(__dirname, '..'));
  const log = typeof options.log === 'function' ? options.log : () => {};
  const notify = typeof options.notify === 'function' ? options.notify : () => {};
  const relaunch = typeof options.relaunch === 'function' ? options.relaunch : () => {};
  const workRoot = path.join(
    process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'),
    'FishPet-Updates',
  );
  let lastUpdate = null;
  let lastCheckAt = 0;
  let checking = null;
  let installing = false;
  let automaticTimer = null;
  let automaticStartTimer = null;

  function currentVersion() {
    return normalizeVersion(
      app && typeof app.getVersion === 'function'
        ? app.getVersion()
        : readPackageVersion(path.join(__dirname, 'package.json')),
    ) || '0.0.0';
  }

  function state(extra = {}) {
    const hasUpdate = lastUpdate?.available === true;
    let phase = extra.phase || '';
    if (!phase) {
      if (checking) phase = 'checking';
      else if (installing) phase = 'downloading';
      else if (hasUpdate) phase = 'available';
      else if (lastCheckAt) phase = 'current';
      else phase = 'idle';
    }
    return {
      ok: true,
      checking: Boolean(checking),
      installing,
      currentVersion: currentVersion(),
      latestVersion: lastUpdate?.latestVersion || '',
      latestTag: lastUpdate?.latestVersion || '',
      latestLabel: lastUpdate?.releaseName || '',
      hasUpdate,
      updateAvailable: hasUpdate,
      lastCheckAt,
      phase,
      percent: null,
      downloading: false,
      error: '',
      message: '',
      ...extra,
    };
  }

  function send(phase, extra = {}) {
    const value = state({ phase, ...extra });
    notify({ kind: phase, at: Date.now(), ...value });
    return value;
  }

  async function performCheck(manual = false) {
    send('checking', { manual });
    const result = await checkForUpdate({
      currentVersion: currentVersion(),
      force: Boolean(manual),
    });
    if (!result.ok) {
      throw Object.assign(new Error(result.error || 'update check failed'), {
        code: String(result.error || 'UPDATE_CHECK_FAILED').toUpperCase(),
      });
    }
    lastUpdate = result;
    lastCheckAt = Date.now();
    log(
      'update check current=' + result.currentVersion +
      ' latest=' + result.latestVersion +
      ' available=' + (result.available ? 'yes' : 'no'),
    );
    const phase = result.available ? 'available' : 'current';
    send(phase, { manual, checking: false });
    return state({ phase, manual });
  }

  async function check(manual = false) {
    if (checking) return checking;
    checking = performCheck(Boolean(manual)).finally(() => {
      checking = null;
    });
    try {
      return await checking;
    } catch (error) {
      log('update check failed ' + (error?.message || error));
      send('error', {
        manual: Boolean(manual),
        error: error?.code || 'UPDATE_CHECK_FAILED',
        message: error?.message || 'update check failed',
      });
      throw error;
    }
  }

  // 解压补丁到 app/ 目录（覆盖同名文件）
  async function applyPatchFile(patchPath) {
    const appDir = path.join(installDir, 'app');
    const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const escape = (value) => String(value).replace(/\x27/g, "\x27\x27");
    const script = "Expand-Archive -LiteralPath \x27" + escape(patchPath) +
      "\x27 -DestinationPath \x27" + escape(appDir) + "\x27 -Force";
    return new Promise((resolve) => {
      try {
        const child = spawn(powershell, [
          '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
          '-Command', script,
        ], { windowsHide: true });
        child.on('exit', (code) => resolve(code === 0));
        child.on('error', () => resolve(false));
      } catch {
        resolve(false);
      }
    });
  }
  async function install() {
    if (installing) return state({ phase: 'downloading', started: false });
    installing = true;
    try {
      if (!lastUpdate || !lastUpdate.available) await check(true);
      if (!lastUpdate?.available) {
        throw Object.assign(new Error('already up to date'), {
          code: 'UPDATE_NOT_AVAILABLE',
        });
      }
      send('downloading', { percent: 0, downloading: true });
      // 优先尝试增量补丁：只下载 app/ 目录，体积约 1 MB，无需运行安装器
      if (lastUpdate.patch && lastUpdate.patch.downloadUrl) {
        log('trying patch ' + lastUpdate.patch.name);
        const patched = await downloadPatch({
          update: lastUpdate,
          updatesDir: workRoot,
          onProgress: (progress) => {
            send('downloading', {
              percent: progress.percent,
              received: progress.received,
              total: progress.total,
              downloading: true,
              patch: true,
            });
          },
        });
        if (patched.ok) {
          send('preparing', { percent: 100, downloading: false, patch: true });
          const applied = await applyPatchFile(patched.path);
          if (applied) {
            log('patch applied, relaunching');
            send('ready', { patch: true });
            // 增量补丁只覆盖 app/，没有安装器帮忙重启；这里拉起一个等待进程，
            // 等本进程退出后把新版启动起来（同样不能 detached）。
            try {
              const restartHelper = path.join(workRoot, 'restart-helper.ps1');
              fs.mkdirSync(workRoot, { recursive: true });
              fs.copyFileSync(path.join(__dirname, 'restart-helper.ps1'), restartHelper);
              launchViaScheduledTask(
                'FishPet-Restart-Helper',
                restartHelper,
                '-ParentPid ' + String(process.pid) + ' -InstallDir "' + installDir + '"',
              );
              log('restart helper launched via task scheduler');
            } catch (error) {
              log('restart helper failed ' + ((error && error.message) || error));
            }
            setTimeout(() => { try { relaunch(); } catch {} }, 900);
            return state({ phase: 'ready', patch: true });
          }
          log('patch extract failed, falling back to full installer');
        } else {
          log('patch download failed (' + patched.error + '), falling back');
        }
      }

      const downloaded = await downloadInstaller({
        update: lastUpdate,
        updatesDir: workRoot,
        onProgress: (progress) => {
          send('downloading', {
            percent: progress.percent,
            received: progress.received,
            total: progress.total,
            downloading: true,
          });
        },
      });
      if (!downloaded.ok) {
        throw Object.assign(new Error(downloaded.error || 'download failed'), {
          code: String(downloaded.error || 'UPDATE_DOWNLOAD_FAILED').toUpperCase(),
        });
      }

      send('preparing', { percent: 100, downloading: false });
      const helper = path.join(workRoot, 'apply-update.ps1');
      const sourceHelper = path.join(__dirname, 'update-helper.ps1');
      fs.mkdirSync(workRoot, { recursive: true });
      fs.copyFileSync(sourceHelper, helper);
      launchViaScheduledTask(
        'FishPet-Update-Helper',
        helper,
        '-ParentPid ' + String(process.pid)
          + ' -InstallDir "' + installDir + '"'
          + ' -SetupFile "' + downloaded.file + '"'
          + ' -WorkRoot "' + workRoot + '"',
      );
      send('restarting', { started: true, downloading: false, percent: 100 });
      log('setup update helper launched file=' + downloaded.file);
      setTimeout(() => {
        try { relaunch(); } catch (error) {
          log('update relaunch request failed ' + (error?.message || error));
        }
      }, 600);
      return state({ phase: 'restarting', started: true, percent: 100 });
    } catch (error) {
      log('update install failed ' + (error?.message || error));
      send('error', {
        downloading: false,
        error: error?.code || 'UPDATE_INSTALL_FAILED',
        message: error?.message || 'update install failed',
      });
      throw error;
    } finally {
      installing = false;
    }
  }

  function scheduleAutomaticCheck() {
    if (automaticTimer || automaticStartTimer) return;
    // 每次启动都检查一次（不受 6 小时间隔限制），首装用户也能立刻收到更新提示
    automaticStartTimer = setTimeout(() => {
      automaticStartTimer = null;
      check(false).catch(() => {});
    }, 5_000);
    // 运行期间每 1 小时复查一次
    automaticTimer = setInterval(() => {
      check(false).catch(() => {});
    }, 60 * 60 * 1000);
    automaticStartTimer.unref?.();
    automaticTimer.unref?.();
  }

  function dispose() {
    if (automaticStartTimer) clearTimeout(automaticStartTimer);
    if (automaticTimer) clearInterval(automaticTimer);
    automaticStartTimer = null;
    automaticTimer = null;
  }

  return {
    state,
    check,
    install,
    scheduleAutomaticCheck,
    dispose,
    releasePage: () => lastUpdate?.releaseUrl
      || 'https://github.com/JTomBall/dsh-edition/releases/latest',
  };
}

module.exports = {
  RELEASE_API_URL,
  checkForUpdate,
  clearReleaseCache,
  compareVersions,
  createUpdater,
  downloadInstaller,
  normalizeVersion,
  parseSha256,
  selectChecksumAsset,
  selectInstallerAsset,
  sha256File,
};