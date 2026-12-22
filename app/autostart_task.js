/* ===========================================================================
 * Windows 提权开机自启计划任务管理模块（零外部依赖 · 遵循 Windows 官方安全边界）
 * ---------------------------------------------------------------------------
 * 背景：
 *   桌宠启用 `~ RUNASADMIN` 后，若继续通过普通注册表 `HKCU\...\Run` 或
 *   `Limited` 计划任务开机自启，每次开机都会触发 Windows UAC 弹窗。
 * 方案（微软官方任务计划程序标准做法，绝不绕过 UAC）：
 *   1. 仅在当前进程已获管理员权限运行（用户已授权 UAC）时，使用系统原生
 *      `schtasks` 注册带 `HighestAvailable` 与电池友好设置的登录计划任务；
 *   2. 确认高权限计划任务生效后，自动清理重复的 `HKCU\...\Run` 登录项；
 *   3. 同步为已存在的 `FishPet-DSH` 等低权限开机任务升级至 `HighestAvailable`；
 *   4. 若当前非管理员，绝不尝试提权绕过，自动平滑回退 Electron 标准登录项。
 * =========================================================================== */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

function escapeXml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function escapeVbsString(str) {
  return String(str || '').replace(/"/g, '""');
}

function getCurrentUserId() {
  const user = String(process.env.USERNAME || '').trim();
  const domain = String(process.env.USERDOMAIN || '').trim();
  if (domain && user) return `${domain}\\${user}`;
  if (user) return user;
  try {
    const out = execFileSync('whoami.exe', [], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 4000,
    });
    return String(out || '').trim();
  } catch {
    return '';
  }
}

function isProcessElevatedWin32() {
  if (process.platform !== 'win32') return false;
  try {
    execFileSync('net.exe', ['session'], {
      stdio: 'ignore',
      windowsHide: true,
      timeout: 4000,
    });
    return true;
  } catch {
    return false;
  }
}

function queryScheduledTaskXml(taskName) {
  if (process.platform !== 'win32' || !taskName) {
    return { exists: false, enabled: false, isHighest: false, xml: '' };
  }
  try {
    const buf = execFileSync('schtasks.exe', ['/query', '/tn', taskName, '/xml'], {
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
      timeout: 6000,
    });
    let xml = '';
    if (Buffer.isBuffer(buf)) {
      if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
        xml = buf.slice(2).toString('utf16le');
      } else if (buf.length >= 2 && buf[1] === 0x00) {
        xml = buf.toString('utf16le');
      } else {
        xml = buf.toString('utf8');
      }
    } else {
      xml = String(buf || '');
    }
    const settingsBlock = (xml.match(/<Settings>[\s\S]*?<\/Settings>/i) || [''])[0];
    const explicitlyDisabled = /<Enabled>\s*false\s*<\/Enabled>/i.test(settingsBlock);
    const isHighest = /<RunLevel>\s*HighestAvailable\s*<\/RunLevel>/i.test(xml);
    return {
      exists: true,
      enabled: !explicitlyDisabled,
      isHighest,
      xml,
    };
  } catch {
    return { exists: false, enabled: false, isHighest: false, xml: '' };
  }
}

function importScheduledTaskXml(taskName, xmlText) {
  const tmpFile = path.join(
    os.tmpdir(),
    `fishpet-task-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.xml`
  );
  try {
    const bom = Buffer.from([0xff, 0xfe]);
    const body = Buffer.from(String(xmlText || ''), 'utf16le');
    fs.writeFileSync(tmpFile, Buffer.concat([bom, body]));
    execFileSync('schtasks.exe', ['/create', '/tn', taskName, '/xml', tmpFile, '/f'], {
      stdio: 'ignore',
      windowsHide: true,
      timeout: 8000,
    });
    return true;
  } finally {
    try { fs.unlinkSync(tmpFile); } catch {}
  }
}

function deleteScheduledTask(taskName) {
  if (process.platform !== 'win32' || !taskName) return false;
  try {
    execFileSync('schtasks.exe', ['/delete', '/tn', taskName, '/f'], {
      stdio: 'ignore',
      windowsHide: true,
      timeout: 6000,
    });
    return true;
  } catch {
    return false;
  }
}

function buildLogonTaskXml({ userId, vbsPath, description }) {
  const safeUser = escapeXml(userId);
  const safeVbs = escapeXml(vbsPath);
  const safeDesc = escapeXml(description || 'FishPet elevated logon autostart');
  const userTag = safeUser ? `\r\n      <UserId>${safeUser}</UserId>` : '';
  return [
    '<?xml version="1.0" encoding="UTF-16"?>',
    '<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">',
    '  <RegistrationInfo>',
    `    <Description>${safeDesc}</Description>`,
    '  </RegistrationInfo>',
    '  <Triggers>',
    '    <LogonTrigger>',
    '      <Enabled>true</Enabled>' + userTag,
    '    </LogonTrigger>',
    '  </Triggers>',
    '  <Principals>',
    '    <Principal id="Author">' + userTag,
    '      <LogonType>InteractiveToken</LogonType>',
    '      <RunLevel>HighestAvailable</RunLevel>',
    '    </Principal>',
    '  </Principals>',
    '  <Settings>',
    '    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>',
    '    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>',
    '    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>',
    '    <AllowHardTerminate>false</AllowHardTerminate>',
    '    <StartWhenAvailable>true</StartWhenAvailable>',
    '    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>',
    '    <IdleSettings>',
    '      <StopOnIdleEnd>false</StopOnIdleEnd>',
    '      <RestartOnIdle>false</RestartOnIdle>',
    '    </IdleSettings>',
    '    <AllowStartOnDemand>true</AllowStartOnDemand>',
    '    <Enabled>true</Enabled>',
    '    <Hidden>false</Hidden>',
    '    <RunOnlyIfIdle>false</RunOnlyIfIdle>',
    '    <WakeToRun>false</WakeToRun>',
    '    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>',
    '    <Priority>7</Priority>',
    '  </Settings>',
    '  <Actions Context="Author">',
    '    <Exec>',
    '      <Command>wscript.exe</Command>',
    `      <Arguments>//B //Nologo "${safeVbs}"</Arguments>`,
    '    </Exec>',
    '  </Actions>',
    '</Task>',
    '',
  ].join('\r\n');
}

function upgradeExistingTaskXmlToHighest(xml) {
  let out = String(xml || '');
  if (!out) return '';
  if (/<RunLevel>[\s\S]*?<\/RunLevel>/i.test(out)) {
    out = out.replace(/<RunLevel>[\s\S]*?<\/RunLevel>/i, '<RunLevel>HighestAvailable</RunLevel>');
  } else if (/<\/Principal>/i.test(out)) {
    out = out.replace(/<\/Principal>/i, '  <RunLevel>HighestAvailable</RunLevel>\r\n    </Principal>');
  }
  out = out.replace(/<DisallowStartIfOnBatteries>\s*true\s*<\/DisallowStartIfOnBatteries>/i, '<DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>');
  out = out.replace(/<StopIfGoingOnBatteries>\s*true\s*<\/StopIfGoingOnBatteries>/i, '<StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>');
  return out;
}

function writeAutostartVbs(vbsPath, execPath, appPath, isPackaged) {
  fs.mkdirSync(path.dirname(vbsPath), { recursive: true });
  const exeEsc = escapeVbsString(execPath);
  const appEsc = escapeVbsString(appPath);
  const cmdExpr = isPackaged
    ? `"""" & exe & """"`
    : `"""" & exe & """ """ & appDir & """"`;
  const lines = [
    'Option Explicit',
    'Dim fso, shell, env, exe, appDir',
    'Set fso = CreateObject("Scripting.FileSystemObject")',
    'Set shell = CreateObject("WScript.Shell")',
    'Set env = shell.Environment("Process")',
    'On Error Resume Next',
    'env.Remove "ELECTRON_RUN_AS_NODE"',
    'env("ELECTRON_NO_ATTACH_CONSOLE") = "1"',
    'On Error GoTo 0',
    `exe = "${exeEsc}"`,
    `appDir = "${appEsc}"`,
    'If Not fso.FileExists(exe) Then WScript.Quit 0',
    `shell.Run ${cmdExpr}, 0, False`,
    '',
  ];
  fs.writeFileSync(vbsPath, lines.join('\r\n'), 'utf8');
}

function detectDefaultTaskName(app) {
  try {
    const base = path.basename(path.dirname(path.dirname(String(process.execPath || ''))));
    if (/^FishPet-Unified$/i.test(base)) return 'FishPet-Unified-AutoStart';
    if (/^FishPet-Fu$/i.test(base)) return 'FishPet-Fu-AutoStart';
    if (/^FishPet-GLM$/i.test(base)) return 'FishPet-GLM-AutoStart';
    if (/^FishPet$/i.test(base)) return 'FishPet-Pet';
  } catch {}
  try {
    const name = app && typeof app.getName === 'function' ? String(app.getName() || '').trim() : '';
    if (/unified/i.test(name)) return 'FishPet-Unified-AutoStart';
  } catch {}
  return 'FishPet-AutoStart';
}

function createAutoStartManager(options = {}) {
  const app = options.app;
  const log = typeof options.log === 'function' ? options.log : () => {};
  const taskName = String(options.taskName || detectDefaultTaskName(app)).trim();
  const companionTasks = Array.isArray(options.companionTasks)
    ? options.companionTasks.filter(Boolean)
    : ['FishPet-DSH'];

  let elevatedCache = null;
  let statusCache = { at: 0, value: false };
  const STATUS_CACHE_TTL_MS = 5000;

  function isDryRun() {
    return process.env.FISHPET_DRYRUN === '1' || process.env.FISHPET_NO_AUTOSTART_TASK === '1';
  }

  function isElevated() {
    if (elevatedCache === null) elevatedCache = isProcessElevatedWin32();
    return elevatedCache;
  }

  function startupIdentity() {
    return {
      path: process.execPath,
      args: app && app.isPackaged ? [] : [app.getAppPath()],
    };
  }

  function getVbsPath() {
    const userDataDir = app && typeof app.getPath === 'function'
      ? app.getPath('userData')
      : path.join(os.homedir(), 'AppData', 'Roaming', 'FishPet');
    return path.join(userDataDir, 'autostart-pet.vbs');
  }

  function getElectronLoginEnabled() {
    try {
      return !!app.getLoginItemSettings(startupIdentity()).openAtLogin;
    } catch {
      return false;
    }
  }

  function clearElectronLoginItem() {
    try {
      app.setLoginItemSettings({ ...startupIdentity(), openAtLogin: false });
    } catch {}
    // Also clean any HKCU\...\Run entry pointing to our exact executable path
    if (process.platform === 'win32') {
      try {
        const out = execFileSync('reg.exe', [
          'query',
          'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run',
        ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, timeout: 4000 });
        const normExec = String(process.execPath || '').toLowerCase();
        if (normExec && out) {
          for (const line of String(out).split(/\r?\n/)) {
            const m = line.match(/^\s+(.+?)\s+REG_(?:EXPAND_)?SZ\s+(.+)$/i);
            if (!m) continue;
            const valName = m[1].trim();
            const valData = m[2].trim().toLowerCase();
            if (valName && valData.includes(normExec)) {
              try {
                execFileSync('reg.exe', [
                  'delete',
                  'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run',
                  '/v', valName,
                  '/f',
                ], { stdio: 'ignore', windowsHide: true, timeout: 4000 });
              } catch {}
            }
          }
        }
      } catch {}
    }
  }

  function invalidateCache() {
    statusCache = { at: 0, value: false };
  }

  function registerElevatedTask() {
    if (process.platform !== 'win32' || isDryRun()) return { ok: false, reason: 'unsupported' };
    if (!isElevated()) return { ok: false, reason: 'not-admin' };
    const userId = getCurrentUserId();
    const vbsPath = getVbsPath();
    writeAutostartVbs(vbsPath, process.execPath, app.getAppPath(), !!(app && app.isPackaged));
    const xml = buildLogonTaskXml({
      userId,
      vbsPath,
      description: 'FishPet desktop companion elevated logon autostart (avoids boot UAC prompt)',
    });
    importScheduledTaskXml(taskName, xml);
    const verified = queryScheduledTaskXml(taskName);
    if (verified.exists && verified.enabled && verified.isHighest) {
      return { ok: true, taskName, vbsPath };
    }
    return { ok: false, reason: 'verify-failed' };
  }

  function getEnabled() {
    const now = Date.now();
    if (statusCache.at && (now - statusCache.at) < STATUS_CACHE_TTL_MS) {
      return statusCache.value;
    }
    let enabled = getElectronLoginEnabled();
    if (!enabled && process.platform === 'win32' && !isDryRun()) {
      const info = queryScheduledTaskXml(taskName);
      enabled = !!(info.exists && info.enabled);
    }
    statusCache = { at: now, value: enabled };
    return enabled;
  }

  function setEnabled(next) {
    const want = !!next;
    invalidateCache();
    if (process.platform !== 'win32' || isDryRun()) {
      try {
        app.setLoginItemSettings({ ...startupIdentity(), openAtLogin: want });
      } catch (e) {
        log('auto-start set failed: ' + ((e && e.message) || e));
      }
      return getEnabled();
    }

    if (want) {
      let elevatedOk = false;
      if (isElevated()) {
        try {
          const res = registerElevatedTask();
          elevatedOk = !!res.ok;
          if (elevatedOk) {
            clearElectronLoginItem();
            log(`auto-start enabled via Highest task (${taskName}), legacy Run cleared`);
          }
        } catch (e) {
          log(`auto-start Highest task failed, falling back to login item: ${(e && e.message) || e}`);
        }
      }
      if (!elevatedOk) {
        try {
          app.setLoginItemSettings({ ...startupIdentity(), openAtLogin: true });
          log('auto-start enabled via standard login item (not elevated)');
        } catch (e) {
          log('auto-start login item enable failed: ' + ((e && e.message) || e));
        }
      }
    } else {
      try {
        deleteScheduledTask(taskName);
      } catch {}
      clearElectronLoginItem();
      log(`auto-start disabled (${taskName} + login item removed)`);
    }
    invalidateCache();
    return getEnabled();
  }

  function upgradeCompanionTask(compName) {
    try {
      const info = queryScheduledTaskXml(compName);
      if (!info.exists || !info.enabled || info.isHighest) return false;
      const upgradedXml = upgradeExistingTaskXmlToHighest(info.xml);
      if (!upgradedXml || upgradedXml === info.xml) return false;
      importScheduledTaskXml(compName, upgradedXml);
      const check = queryScheduledTaskXml(compName);
      if (check.exists && check.isHighest) {
        log(`autostart-task: upgraded companion task ${compName} to HighestAvailable`);
        return true;
      }
    } catch (e) {
      log(`autostart-task: companion upgrade skipped (${compName}): ${(e && e.message) || e}`);
    }
    return false;
  }

  function migrateOnBoot() {
    if (process.platform !== 'win32' || isDryRun()) return { migrated: false, reason: 'skipped' };
    if (!isElevated()) {
      log('autostart-task: boot migration skipped (not elevated)');
      return { migrated: false, reason: 'not-admin' };
    }
    let migrated = false;
    try {
      const legacyOn = getElectronLoginEnabled();
      const taskInfo = queryScheduledTaskXml(taskName);
      const vbsPath = getVbsPath();
      const taskUsesOurVbs = taskInfo.exists
        && taskInfo.xml.toLowerCase().includes(vbsPath.toLowerCase());
      const needsUpgrade = legacyOn
        || (taskInfo.exists && taskInfo.enabled && (!taskInfo.isHighest || !taskUsesOurVbs));

      if (needsUpgrade) {
        const res = registerElevatedTask();
        if (res.ok) {
          clearElectronLoginItem();
          invalidateCache();
          migrated = true;
          log(`autostart-task: migrated logon autostart to HighestAvailable (${taskName})`);
        }
      }
    } catch (e) {
      log('autostart-task: pet migration error: ' + ((e && e.message) || e));
    }

    const upgradedCompanions = [];
    for (const comp of companionTasks) {
      if (comp && comp !== taskName && upgradeCompanionTask(comp)) {
        upgradedCompanions.push(comp);
      }
    }
    return { migrated, upgradedCompanions, taskName };
  }

  return {
    taskName,
    isElevated,
    getEnabled,
    setEnabled,
    migrateOnBoot,
  };
}

module.exports = {
  createAutoStartManager,
  isProcessElevatedWin32,
  queryScheduledTaskXml,
  buildLogonTaskXml,
  upgradeExistingTaskXmlToHighest,
};
