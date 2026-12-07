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
// Optional DSH setup. Absence of DSH is a supported product state: the pet is a
// complete desktop mascot on its own. This module only prepares the local plugin
// when an existing DSH desktop profile is found.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const PLUGIN_NAME = '@local/dsh-fishpet-emotion';
const EXPECTED_PLUGIN_VERSION = '0.9.15';

function versionParts(value) {
  return String(value || '')
    .match(/\d+(?:\.\d+){0,3}/)?.[0]
    ?.split('.')
    .map((part) => Number(part) || 0) || [];
}

function versionAtLeast(value, minimum) {
  const a = versionParts(value);
  const b = versionParts(minimum);
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const av = a[index] || 0;
    const bv = b[index] || 0;
    if (av > bv) return true;
    if (av < bv) return false;
  }
  return Boolean(b.length);
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return null;
  }
}

function firstExisting(paths) {
  return paths.find((candidate) => {
    try { return fs.existsSync(candidate); } catch { return false; }
  }) || '';
}

function dshHome(env = process.env) {
  const configured = String(env.DSH_HOME || '').trim();
  return configured || path.join(os.homedir(), '.dsh');
}

function dshExecutableCandidates(env = process.env) {
  const local = env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const programFiles = env.ProgramFiles || 'C:\\Program Files';
  return [
    path.join(local, 'Programs', 'DeepSeek Harness', 'DeepSeek Harness.exe'),
    path.join(programFiles, 'DeepSeek Harness', 'DeepSeek Harness.exe'),
  ];
}

function runtimeDependency(env, name) {
  const local = env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const programFiles = env.ProgramFiles || 'C:\\Program Files';
  return [
    path.join(
      local,
      'Programs',
      'DeepSeek Harness',
      'resources',
      'runtime',
      'primary-runtime',
      'dependencies',
      name,
    ),
    path.join(
      programFiles,
      'DeepSeek Harness',
      'resources',
      'runtime',
      'primary-runtime',
      'dependencies',
      name,
    ),
  ].find((candidate) => fs.existsSync(candidate)) || '';
}

function detectDsh(options = {}) {
  const env = options.env || process.env;
  const home = options.dshHome || dshHome(env);
  const profileDir = path.join(home, 'profiles', 'desktop');
  const profileFile = path.join(profileDir, 'package.json');
  const pluginPackageFile = path.join(
    profileDir,
    'node_modules',
    '@local',
    'dsh-fishpet-emotion',
    'package.json',
  );
  const bridgeFile = path.join(home, 'fishpet-bridge', 'bridge.json');
  const disabled = String(env.FISH_PET_DISABLE_DSH || '') === '1';
  const profile = disabled ? null : readJson(profileFile);
  const pluginPackage = disabled ? null : readJson(pluginPackageFile);
  const executable = disabled ? '' : firstExisting(dshExecutableCandidates(env));
  const profileFound = Boolean(profile);
  const pluginInstalled = Boolean(
    pluginPackage
    && pluginPackage.name === PLUGIN_NAME
    && fs.existsSync(path.join(path.dirname(pluginPackageFile), 'src', 'unified.js')),
  );
  const pluginCurrent = versionAtLeast(pluginPackage?.version, EXPECTED_PLUGIN_VERSION);
  return {
    installed: Boolean(executable || profileFound),
    executable: Boolean(executable),
    home,
    profileDir,
    profileFile,
    pluginPackageFile,
    profileFound,
    pluginInstalled,
    pluginCurrent,
    pluginVersion: String(pluginPackage?.version || ''),
    bridgeFileFound: fs.existsSync(bridgeFile),
    dependencyConfigured: Boolean(
      profile?.dependencies
      && Object.prototype.hasOwnProperty.call(profile.dependencies, PLUGIN_NAME)
    ),
    bundleEnabled: Array.isArray(profile?.dsh?.profile?.bundles)
      && profile.dsh.profile.bundles.includes(PLUGIN_NAME),
    needsSetup: Boolean(
      profile
      && (
        !pluginInstalled
        || !pluginCurrent
        || !profile?.dependencies
        || !Object.prototype.hasOwnProperty.call(profile.dependencies, PLUGIN_NAME)
        || !Array.isArray(profile?.dsh?.profile?.bundles)
        || !profile.dsh.profile.bundles.includes(PLUGIN_NAME)
      )
    ),
  };
}

function publicDshStatus(options = {}) {
  const status = detectDsh(options);
  return {
    installed: status.installed,
    profileFound: status.profileFound,
    pluginInstalled: status.pluginInstalled,
    pluginVersion: status.pluginVersion,
    pluginCurrent: status.pluginCurrent,
    bridgeFileFound: status.bridgeFileFound,
    needsSetup: Boolean(
      status.profileFound
      && (
        !status.pluginInstalled
        || !status.pluginCurrent
        || !status.dependencyConfigured
        || !status.bundleEnabled
      )
    ),
  };
}

function processRunning(imageName) {
  if (process.platform !== 'win32') return false;
  return new Promise((resolve) => {
    const child = spawn(
      'tasklist.exe',
      ['/FI', `IMAGENAME eq ${imageName}`, '/FO', 'CSV', '/NH'],
      { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] },
    );
    let output = '';
    child.stdout.on('data', (chunk) => { output += chunk.toString('utf8'); });
    child.on('error', () => resolve(false));
    child.on('exit', () => {
      resolve(output.toLowerCase().includes(String(imageName).toLowerCase()));
    });
  });
}

function runNode(node, pnpm, args, options = {}) {
  return new Promise((resolve) => {
    const child = spawn(node, [pnpm, ...args], {
      cwd: options.cwd,
      windowsHide: true,
      env: {
        ...process.env,
        CI: '1',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    const timeoutMs = Number(options.timeoutMs) || 120_000;
    const timer = setTimeout(() => {
      try { child.kill(); } catch {}
      resolve({ ok: false, code: -1, error: 'timeout', stdout, stderr });
    }, timeoutMs);
    child.stdout.on('data', (chunk) => {
      stdout = (stdout + chunk.toString('utf8')).slice(-12000);
    });
    child.stderr.on('data', (chunk) => {
      stderr = (stderr + chunk.toString('utf8')).slice(-12000);
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      resolve({ ok: false, code: -1, error: error?.message || 'spawn-failed', stdout, stderr });
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      resolve({ ok: code === 0, code: Number(code) || 0, stdout, stderr });
    });
  });
}

function writeJsonAtomic(file, value) {
  const temp = file + '.fishpet-temp';
  fs.writeFileSync(temp, JSON.stringify(value, null, 2) + '\n', 'utf8');
  fs.copyFileSync(temp, file);
  fs.rmSync(temp, { force: true });
}

async function ensureDshSetup(options = {}) {
  const env = options.env || process.env;
  const detected = detectDsh({ env, dshHome: options.dshHome });
  if (!detected.installed) {
    return { ok: true, action: 'standalone', status: publicDshStatus({ env, dshHome: options.dshHome }) };
  }
  if (!detected.profileFound) {
    return { ok: true, action: 'profile-missing', status: publicDshStatus({ env, dshHome: options.dshHome }) };
  }
  if (!detected.needsSetup) {
    return { ok: true, action: 'already-ready', status: publicDshStatus({ env, dshHome: options.dshHome }) };
  }
  if (
    options.waitForExit !== false
    && await processRunning('DeepSeek Harness.exe')
  ) {
    return { ok: true, action: 'waiting-for-dsh-exit', status: publicDshStatus({ env, dshHome: options.dshHome }) };
  }

  const packageFile = options.pluginFile
    || path.join(options.appRoot || process.cwd(), 'plugin', 'fishpet-emotion.tgz');
  if (!fs.existsSync(packageFile)) {
    return { ok: false, action: 'failed', error: 'bundled-plugin-missing' };
  }

  const stableDir = path.join(detected.home, 'fishpet-installer');
  const stableFile = path.join(stableDir, 'fishpet-emotion.tgz');
  fs.mkdirSync(stableDir, { recursive: true });
  fs.copyFileSync(packageFile, stableFile);

  const nodeRoot = runtimeDependency(env, 'node');
  const pnpmRoot = runtimeDependency(env, 'pnpm');
  const node = firstExisting([
    path.join(nodeRoot, 'bin', 'node.exe'),
    process.execPath,
  ]);
  const pnpm = firstExisting([
    path.join(pnpmRoot, 'bin', 'pnpm.mjs'),
    path.join(pnpmRoot, 'bin', 'pnpm.cjs'),
  ]);
  if (!node || !pnpm) {
    return { ok: false, action: 'failed', error: 'dsh-package-manager-missing' };
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  fs.copyFileSync(detected.profileFile, detected.profileFile + '.fishpet-backup-' + stamp);
  const spec = 'file:' + stableFile.replace(/\\/g, '/');
  const installed = await runNode(node, pnpm, [
    '--dir',
    detected.profileDir,
    'add',
    `${PLUGIN_NAME}@${spec}`,
    '--save-exact',
    '--ignore-scripts',
    '--prefer-offline',
    '--config.minimum-release-age=0',
  ], { cwd: detected.profileDir, timeoutMs: options.timeoutMs || 120_000 });

  if (!installed.ok) {
    try { fs.copyFileSync(detected.profileFile + '.fishpet-backup-' + stamp, detected.profileFile); } catch {}
    return {
      ok: false,
      action: 'failed',
      error: installed.error || `pnpm-exit-${installed.code}`,
      detail: String(installed.stderr || installed.stdout || '').slice(-1200),
    };
  }

  const manifest = readJson(detected.profileFile);
  if (manifest) {
    manifest.dsh = manifest.dsh && typeof manifest.dsh === 'object' ? manifest.dsh : {};
    manifest.dsh.profile = manifest.dsh.profile && typeof manifest.dsh.profile === 'object'
      ? manifest.dsh.profile
      : {};
    const bundles = Array.isArray(manifest.dsh.profile.bundles)
      ? manifest.dsh.profile.bundles
      : [];
    if (!bundles.includes(PLUGIN_NAME)) bundles.push(PLUGIN_NAME);
    manifest.dsh.profile.bundles = bundles;
    writeJsonAtomic(detected.profileFile, manifest);
  }

  return {
    ok: true,
    action: 'installed',
    restartRequired: true,
    status: publicDshStatus({ env, dshHome: options.dshHome }),
  };
}

module.exports = {
  EXPECTED_PLUGIN_VERSION,
  PLUGIN_NAME,
  detectDsh,
  ensureDshSetup,
  publicDshStatus,
};
