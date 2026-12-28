/* ===========================================================================
 * 大肥鱼桌宠 —— 低开销硬件状态读取模块 + 最吃内存应用排查与智能推测
 * ---------------------------------------------------------------------------
 * 1. CPU/内存占比：纯 Node.js os 模块（0 ms、0 MB、不拉起 PowerShell）；
 * 2. 显卡温度/功耗/显存：支持无管理员权限的 nvidia-smi 轻量直读（0 MB 常驻）；
 * 3. CPU 真实温度/主板风扇：按需调用 .NET 4.8 无头传感桥 fishpet-sensor.exe
 *    （或复用已运行的 127.0.0.1:8085），5 分钟空闲自动退出回 0 MB；
 * 4. 后台 60s 过载警报仅走 readLightSnapshot()，绝不唤醒传感器进程或 PowerShell；
 * 5. 谁在吃内存排行：基于 tasklist.exe 快速按进程名聚合内存，并结合内置应用词典与
 *    进程描述/窗口标题智能推测具体是什么软件或游戏。
 * =========================================================================== */
'use strict';

const os = require('os');
const { execFile } = require('child_process');
const lhm = require('./lhm');

const PS51 = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';

// Pure Node.js CPU load delta tracker (0 child processes, 0 MB overhead)
let prevCpuTimes = null;

function sampleCpuTotals() {
  const cpus = os.cpus() || [];
  let idle = 0;
  let total = 0;
  for (const cpu of cpus) {
    const t = cpu.times || {};
    idle += t.idle || 0;
    total += (t.user || 0) + (t.nice || 0) + (t.sys || 0) + (t.irq || 0) + (t.idle || 0);
  }
  return { idle, total };
}

function readNodeCpuLoad() {
  const cur = sampleCpuTotals();
  if (!prevCpuTimes) {
    prevCpuTimes = cur;
    return null;
  }
  const dTotal = cur.total - prevCpuTimes.total;
  const dIdle = cur.idle - prevCpuTimes.idle;
  prevCpuTimes = cur;
  if (dTotal <= 0) return null;
  return Math.max(0, Math.min(100, Math.round(((dTotal - dIdle) / dTotal) * 100)));
}

function readNodeMemory() {
  const totalBytes = os.totalmem();
  const freeBytes = os.freemem();
  const usedBytes = Math.max(0, totalBytes - freeBytes);
  const toGB = (b) => Number((b / (1024 * 1024 * 1024)).toFixed(1));
  return {
    memUsedGB: toGB(usedBytes),
    memTotalGB: toGB(totalBytes),
  };
}

/**
 * Zero-overhead CPU% + RAM GB snapshot for background 60s alert polling.
 * Never spawns PowerShell, LHM, or fishpet-sensor.exe.
 */
async function readLightSnapshot() {
  let cpuLoad = readNodeCpuLoad();
  if (cpuLoad === null) {
    await new Promise((r) => setTimeout(r, 120));
    cpuLoad = readNodeCpuLoad();
  }
  const mem = readNodeMemory();
  const parts = [];
  if (cpuLoad != null) parts.push('CPU 使用率 ' + cpuLoad + '%');
  if (mem.memUsedGB != null) parts.push('内存 ' + mem.memUsedGB + '/' + mem.memTotalGB + ' GB');
  return {
    ok: true,
    source: 'node-os',
    maxTemp: null,
    cpuLoad,
    memUsedGB: mem.memUsedGB,
    memTotalGB: mem.memTotalGB,
    fans: [],
    line: parts.join('，'),
  };
}

let nvidiaSmiAvailable = null;

function readNvidiaSmi() {
  if (nvidiaSmiAvailable === false) return Promise.resolve(null);
  return new Promise((resolve) => {
    execFile(
      'nvidia-smi',
      [
        '--query-gpu=temperature.gpu,power.draw,utilization.gpu,memory.used,memory.total',
        '--format=csv,noheader,nounits',
      ],
      { timeout: 3000, windowsHide: true },
      (err, stdout) => {
        if (err) {
          if (err.code === 'ENOENT') nvidiaSmiAvailable = false;
          resolve(null);
          return;
        }
        nvidiaSmiAvailable = true;
        const firstLine = String(stdout || '').trim().split(/\r?\n/)[0] || '';
        const cols = firstLine.split(',').map((s) => parseFloat(s.trim()));
        if (cols.length < 5) {
          resolve(null);
          return;
        }
        const num = (v) => (Number.isFinite(v) ? v : null);
        resolve({
          gpuTemp: num(cols[0]),
          gpuPower: num(cols[1]),
          gpuLoad: num(cols[2]),
          gpuMemUsedMB: num(cols[3]),
          gpuMemTotalMB: num(cols[4]),
        });
      },
    );
  });
}

let lastDetectedPumpChannel = '';

function detectWaterPump(fans, preferredChannel = 'auto') {
  const list = Array.isArray(fans) ? fans : [];
  if (!list.length) return null;
  const pref = String(preferredChannel || '').trim();
  const findByName = (target) => list.find((f) => f && String(f.name || '').toLowerCase() === String(target || '').toLowerCase());

  // 1. 显式指定的水泵通道（即便转速跌到 0 也能持续监控停转）
  if (pref && pref.toLowerCase() !== 'auto') {
    const exact = findByName(pref);
    if (exact) {
      lastDetectedPumpChannel = exact.name;
      return { name: exact.name, rpm: Number(exact.value), controlPct: exact.controlPct != null ? Number(exact.controlPct) : null };
    }
  }
  // 2. 传感器名直接含 Pump / AIO / Water / Liquid
  const named = list.find((f) => f && /\b(?:aio|water|liquid|w_?pump|pump)\b/i.test(String(f.name || '')));
  if (named) {
    lastDetectedPumpChannel = named.name;
    return { name: named.name, rpm: Number(named.value), controlPct: named.controlPct != null ? Number(named.controlPct) : null };
  }
  // 3. 已锁定的历史水泵通道（防止水泵突然掉到 0 RPM 时自动识别丢失目标）
  if (lastDetectedPumpChannel) {
    const locked = findByName(lastDetectedPumpChannel);
    if (locked) {
      return { name: locked.name, rpm: Number(locked.value), controlPct: locked.controlPct != null ? Number(locked.controlPct) : null };
    }
  }
  // 4. 自动识别 AIO_PUMP 特征：控制占空比 >= 95% 且转速 >= 2000 RPM（如华硕 B760M 的 Fan #6 @ 100% ~2800 RPM）
  const fullSpeedPump = list
    .filter((f) => f && Number(f.value) >= 2000 && f.controlPct != null && Number(f.controlPct) >= 95)
    .sort((a, b) => Number(b.value) - Number(a.value))[0];
  if (fullSpeedPump) {
    lastDetectedPumpChannel = fullSpeedPump.name;
    return { name: fullSpeedPump.name, rpm: Number(fullSpeedPump.value), controlPct: Number(fullSpeedPump.controlPct) };
  }
  // 5. 兜底：存在 >= 2200 RPM 的高速通道（常见一体水冷泵速 2200–3600 RPM）
  const highRpm = list
    .filter((f) => f && Number(f.value) >= 2200)
    .sort((a, b) => Number(b.value) - Number(a.value))[0];
  if (highRpm) {
    lastDetectedPumpChannel = highRpm.name;
    return { name: highRpm.name, rpm: Number(highRpm.value), controlPct: highRpm.controlPct != null ? Number(highRpm.controlPct) : null };
  }
  return null;
}

async function readSnapshot(options = {}) {
  const mem = readNodeMemory();
  let sensors = null;
  try {
    sensors = await lhm.readSensors();
  } catch {
    sensors = null;
  }

  let gpuTemp = sensors && sensors.gpuTemp != null ? sensors.gpuTemp : null;
  let gpuPower = sensors && sensors.gpuPower != null ? sensors.gpuPower : null;
  let gpuLoad = sensors && sensors.gpuLoad != null ? sensors.gpuLoad : null;
  let gpuMemUsedMB = sensors && sensors.gpuMemUsedMB != null ? sensors.gpuMemUsedMB : null;
  let gpuMemTotalMB = sensors && sensors.gpuMemTotalMB != null ? sensors.gpuMemTotalMB : null;

  if (gpuTemp === null || gpuPower === null || gpuMemUsedMB === null) {
    const nv = await readNvidiaSmi();
    if (nv) {
      if (gpuTemp === null) gpuTemp = nv.gpuTemp;
      if (gpuPower === null) gpuPower = nv.gpuPower;
      if (gpuLoad === null) gpuLoad = nv.gpuLoad;
      if (gpuMemUsedMB === null) gpuMemUsedMB = nv.gpuMemUsedMB;
      if (gpuMemTotalMB === null) gpuMemTotalMB = nv.gpuMemTotalMB;
    }
  }

  let cpuLoad = (sensors && sensors.cpuLoad != null) ? Math.round(Number(sensors.cpuLoad)) : readNodeCpuLoad();
  if (cpuLoad === null) {
    await new Promise((r) => setTimeout(r, 120));
    cpuLoad = readNodeCpuLoad();
  }

  const maxTemp = (sensors && sensors.maxTemp != null) ? Number(sensors.maxTemp) : null;
  const cpuPower = (sensors && sensors.cpuPower != null && Number(sensors.cpuPower) > 0) ? Number(sensors.cpuPower) : null;
  const fans = (sensors && Array.isArray(sensors.fans)) ? sensors.fans : [];
  const pump = detectWaterPump(fans, options && options.pumpChannel);
  const pumpKey = pump ? String(pump.name || '').toLowerCase() : '';
  const activeFan = fans.find((f) => f && Number(f.value) > 0 && String(f.name || '').toLowerCase() !== pumpKey)
    || fans.find((f) => f && Number(f.value) > 0)
    || null;

  const merged = {
    ok: true,
    source: (sensors && sensors.source) || (gpuTemp != null ? 'nvidia-smi' : 'node-os'),
    maxTemp,
    cpuLoad,
    cpuPower,
    gpuPower,
    gpuTemp,
    gpuLoad,
    gpuMemUsedMB,
    gpuMemTotalMB,
    fans,
    pump,
    pumpRpm: pump ? pump.rpm : null,
    fanRpm: activeFan ? Number(activeFan.value) : null,
    memUsedGB: mem.memUsedGB,
    memTotalGB: mem.memTotalGB,
  };

  const parts = [];
  if (merged.maxTemp != null) parts.push('CPU 温度 ' + merged.maxTemp.toFixed(1) + '°C');
  if (merged.cpuLoad != null) parts.push('CPU 使用率 ' + merged.cpuLoad + '%');
  if (merged.cpuPower != null) parts.push('CPU 功耗 ' + merged.cpuPower.toFixed(0) + 'W');
  if (merged.gpuTemp != null) parts.push('显卡温度 ' + merged.gpuTemp.toFixed(1) + '°C');
  if (merged.gpuPower != null) parts.push('显卡功耗 ' + merged.gpuPower.toFixed(0) + 'W');
  if (merged.pump && Number.isFinite(merged.pump.rpm)) parts.push('水泵 ' + Math.round(merged.pump.rpm) + ' RPM');
  if (merged.fanRpm != null) parts.push('风扇 ' + Math.round(merged.fanRpm) + ' RPM');
  if (merged.memUsedGB != null) parts.push('内存 ' + merged.memUsedGB + '/' + merged.memTotalGB + ' GB');
  merged.line = parts.join('，');
  return merged;
}

function formatSnapshot(hw) {
  if (!hw || hw.ok !== true) return '';
  if (hw.line) return hw.line;
  const parts = [];
  if (hw.maxTemp != null) parts.push('CPU 温度 ' + Number(hw.maxTemp).toFixed(1) + '°C');
  if (hw.cpuLoad != null) parts.push('CPU 使用率 ' + hw.cpuLoad + '%');
  if (hw.memUsedGB != null) parts.push('内存 ' + hw.memUsedGB + '/' + hw.memTotalGB + ' GB');
  return parts.join('，');
}

// ---------------------------------------------------------------------------
// Top Memory Consumers Discovery & Smart App Name Inference
// ---------------------------------------------------------------------------
const KNOWN_APP_MAP = Object.freeze({
  // Browsers
  'chrome.exe': 'Google Chrome 浏览器',
  'msedge.exe': 'Microsoft Edge 浏览器',
  'firefox.exe': 'Firefox 浏览器',
  'brave.exe': 'Brave 浏览器',
  'opera.exe': 'Opera 浏览器',
  'arc.exe': 'Arc 浏览器',
  'vivaldi.exe': 'Vivaldi 浏览器',
  '360chrome.exe': '360 极速浏览器',
  'qqbrowser.exe': 'QQ 浏览器',
  'quark.exe': '夸克浏览器',
  // Emulators & VMs
  'mumuvmmheadless.exe': 'MuMu 安卓模拟器',
  'mumuplayer.exe': 'MuMu 安卓模拟器',
  'mumunxdevice.exe': 'MuMu 安卓模拟器',
  'mumunxmain.exe': 'MuMu 安卓模拟器',
  'ld9boxheadless.exe': '雷电安卓模拟器',
  'dnplayer.exe': '雷电安卓模拟器',
  'hd-player.exe': 'BlueStacks 蓝叠模拟器',
  'noxvmhandle.exe': '夜神模拟器',
  'vmmem': 'WSL / Docker 虚拟机',
  'vmmemwsl': 'WSL2 / Docker 虚拟机',
  'vmware-vmx.exe': 'VMware 虚拟机',
  'virtualboxvm.exe': 'VirtualBox 虚拟机',
  // Games & Launchers
  'bluearchive.exe': '蔚蓝档案 (Blue Archive)',
  'starrail.exe': '崩坏：星穹铁道',
  'gf2_exilium.exe': '少女前线2：追放',
  'arknights.exe': '明日方舟',
  'endfield.exe': '明日方舟：终末地',
  'yuanshen.exe': '原神',
  'genshinimpact.exe': '原神',
  'zenlesszonezero.exe': '绝区零',
  'bh3.exe': '崩坏3',
  'nikke.exe': '胜利女神：妮姬',
  'client-win64-shipping.exe': '虚幻引擎游戏（常见为鸣潮等）',
  'deltaforceclient-win64-shipping.exe': '三角洲行动',
  'valorant-win64-shipping.exe': '无畏契约 (VALORANT)',
  'league of legends.exe': '英雄联盟',
  'leagueclientux.exe': '英雄联盟客户端',
  'cs2.exe': 'Counter-Strike 2',
  'dota2.exe': 'Dota 2',
  'r5apex.exe': 'Apex Legends',
  'overwatch.exe': '守望先锋',
  'eldenring.exe': '艾尔登法环',
  'cyberpunk2077.exe': '赛博朋克 2077',
  'b1-win64-shipping.exe': '黑神话：悟空',
  'steam.exe': 'Steam 客户端',
  'steamwebhelper.exe': 'Steam 界面/商店进程',
  'hyphelper.exe': '米哈游启动器后台 (HoYoPlay)',
  'hyp.exe': '米哈游启动器 (HoYoPlay)',
  'epicgameslauncher.exe': 'Epic 游戏启动器',
  'wegame.exe': 'WeGame 平台',
  'battle.net.exe': '暴雪战网',
  'robloxplayerbeta.exe': 'Roblox',
  // AI / Dev
  'antigravity.exe': 'Antigravity AI',
  'language_server_windows_x64.exe': 'Antigravity 后台语言服务',
  'deepseek harness.exe': 'DeepSeek Harness (DSH)',
  'code.exe': 'VS Code',
  'cursor.exe': 'Cursor 编辑器',
  'idea64.exe': 'IntelliJ IDEA',
  'pycharm64.exe': 'PyCharm',
  'devenv.exe': 'Visual Studio',
  'electron.exe': 'Electron 桌面应用（含大肥鱼桌宠等）',
  'node.exe': 'Node.js 后台服务',
  'python.exe': 'Python 程序',
  'pythonw.exe': 'Python 后台程序',
  'java.exe': 'Java 程序',
  'javaw.exe': 'Java 桌面应用（常见为 Minecraft 等）',
  'ollama.exe': 'Ollama 本地大模型',
  'llama-server.exe': '本地大模型推理服务',
  'docker desktop.exe': 'Docker Desktop',
  'windowsterminal.exe': 'Windows 终端',
  'powershell.exe': 'PowerShell',
  // Social / Media / Office / Creative
  'wechat.exe': '微信',
  'weixin.exe': '微信',
  'wechatappex.exe': '微信小程序',
  'qq.exe': 'QQ',
  'discord.exe': 'Discord',
  'telegram.exe': 'Telegram',
  'lark.exe': '飞书',
  'feishu.exe': '飞书',
  'dingtalk.exe': '钉钉',
  'wxwork.exe': '企业微信',
  'cloudmusic.exe': '网易云音乐',
  'qqmusic.exe': 'QQ 音乐',
  'spotify.exe': 'Spotify',
  'bilibili.exe': '哔哩哔哩客户端',
  'obs64.exe': 'OBS 录屏/推流',
  'potplayermini64.exe': 'PotPlayer 播放器',
  'photoshop.exe': 'Adobe Photoshop',
  'afterfx.exe': 'Adobe After Effects',
  'adobe premiere pro.exe': 'Adobe Premiere Pro',
  'blender.exe': 'Blender 3D',
  'jianyingpro.exe': '剪映专业版',
  'davinci resolve.exe': 'DaVinci Resolve',
  'wps.exe': 'WPS Office',
  'winword.exe': 'Microsoft Word',
  'excel.exe': 'Microsoft Excel',
  'powerpnt.exe': 'Microsoft PowerPoint',
  'notion.exe': 'Notion',
  'obsidian.exe': 'Obsidian',
  // System / Hardware
  'svchost.exe': 'Windows 系统后台服务',
  'explorer.exe': 'Windows 资源管理器',
  'dwm.exe': 'Windows 桌面窗口合成器',
  'msmpeng.exe': 'Windows Defender 安全防护',
  'searchhost.exe': 'Windows 搜索服务',
  'memory compression': 'Windows 内存压缩机制',
  'librehardwaremonitor.exe': '硬件监控 (LHM)',
  'wallpaper64.exe': 'Wallpaper Engine 动态壁纸',
  'wallpaper32.exe': 'Wallpaper Engine 动态壁纸',
  'armourycrate.exe': '华硕奥创中心',
});

const IGNORE_SYSTEM_PROCS = new Set(['system idle process', 'idle', 'system', 'registry']);

function guessAppNameHeuristic(exeName, meta) {
  const lower = String(exeName || '').toLowerCase();
  if (KNOWN_APP_MAP[lower]) return KNOWN_APP_MAP[lower];
  if (meta) {
    if (meta.title) return meta.title;
    if (meta.product && !/^microsoft®?\s+windows/i.test(meta.product)) return meta.product;
    if (meta.desc && !/^windows/i.test(meta.desc)) return meta.desc;
  }
  const stem = String(exeName || '').replace(/\.exe$/i, '');
  if (/-win64-shipping$/i.test(stem)) {
    const clean = stem.replace(/-win64-shipping$/i, '').replace(/client$/i, '');
    return clean ? `疑似虚幻引擎游戏（${clean}）` : '疑似虚幻引擎游戏';
  }
  if (/unity|game|launcher/i.test(stem)) return `疑似游戏/启动器（${stem}）`;
  if (/headless|vmm|emulator|player/i.test(stem)) return `疑似模拟器/虚拟机（${stem}）`;
  if (/helper|service|daemon|updater|agent/i.test(stem)) return `疑似后台辅助进程（${stem}）`;
  return stem;
}

function probeProcessMetadata(exeNames) {
  const stems = [...new Set(exeNames.map((n) => String(n || '').replace(/\.exe$/i, '')).filter(Boolean))].slice(0, 4);
  if (!stems.length) return Promise.resolve({});
  const safeList = stems.map((s) => "'" + s.replace(/'/g, "''") + "'").join(',');
  const psCmd = `[Console]::OutputEncoding=[Text.Encoding]::UTF8; $names=@(${safeList}); $res=@{}; `
    + `foreach($n in $names){ $ps=Get-Process -Name $n -ErrorAction SilentlyContinue; if($ps){ `
    + `$title=($ps|Where-Object{$_.MainWindowTitle}|Select-Object -First 1 -ExpandProperty MainWindowTitle); `
    + `$fv=($ps|Select-Object -First 1).MainModule.FileVersionInfo; `
    + `$res[$n.ToLower()]=[PSCustomObject]@{title=[string]$title;product=[string]$fv.ProductName;desc=[string]$fv.FileDescription} } }; `
    + `$res | ConvertTo-Json -Compress`;
  return new Promise((resolve) => {
    execFile(PS51, ['-NoProfile', '-NonInteractive', '-Command', psCmd], { timeout: 2500, windowsHide: true }, (err, stdout) => {
      if (err || !stdout) { resolve({}); return; }
      try {
        const parsed = JSON.parse(String(stdout).trim());
        resolve(parsed && typeof parsed === 'object' ? parsed : {});
      } catch {
        resolve({});
      }
    });
  });
}

function formatMemMB(mb) {
  if (!Number.isFinite(mb)) return '—';
  if (mb >= 1024) return (mb / 1024).toFixed(1) + ' GB';
  return Math.round(mb) + ' MB';
}

async function readTopMemoryProcesses(limit = 5) {
  const mem = readNodeMemory();
  const out = await new Promise((resolve, reject) => {
    execFile('tasklist.exe', ['/FO', 'CSV', '/NH'], { timeout: 4000, windowsHide: true, maxBuffer: 16 * 1024 * 1024 }, (err, stdout) => {
      if (err) reject(err);
      else resolve(String(stdout || ''));
    });
  });

  const byName = new Map();
  for (const line of out.split(/\r?\n/)) {
    const m = line.match(/^"([^"]+)","(\d+)","[^"]*","[^"]*","([^"]+)"/);
    if (!m) continue;
    const name = m[1].trim();
    const lower = name.toLowerCase();
    if (!name || IGNORE_SYSTEM_PROCS.has(lower)) continue;
    const kb = Number(m[3].replace(/[^\d]/g, '')) || 0;
    if (!kb) continue;
    const prev = byName.get(lower) || { name, kb: 0, count: 0 };
    prev.kb += kb;
    prev.count += 1;
    byName.set(lower, prev);
  }

  const sorted = [...byName.values()].sort((a, b) => b.kb - a.kb).slice(0, Math.max(1, Math.min(10, limit)));
  const unknownNames = sorted.filter((p) => !KNOWN_APP_MAP[p.name.toLowerCase()]).map((p) => p.name);
  const metaMap = unknownNames.length ? await probeProcessMetadata(unknownNames).catch(() => ({})) : {};

  const items = sorted.map((p) => {
    const stemKey = p.name.replace(/\.exe$/i, '').toLowerCase();
    const meta = metaMap[stemKey] || null;
    const mb = Math.round(p.kb / 1024);
    const appGuess = guessAppNameHeuristic(p.name, meta);
    return {
      name: p.name,
      appGuess,
      mb,
      memText: formatMemMB(mb),
      count: p.count,
      known: Boolean(KNOWN_APP_MAP[p.name.toLowerCase()]),
      windowTitle: (meta && meta.title) || '',
    };
  });

  return {
    ok: true,
    memUsedGB: mem.memUsedGB,
    memTotalGB: mem.memTotalGB,
    items,
    summary: formatTopMemorySummary(items),
  };
}

function formatTopMemorySummary(items) {
  if (!Array.isArray(items) || !items.length) return '';
  return items.map((it, idx) => {
    const multi = it.count > 1 ? `，共${it.count}个进程` : '';
    const sameName = it.appGuess.toLowerCase() === it.name.replace(/\.exe$/i, '').toLowerCase();
    const label = sameName ? it.name : `${it.appGuess}（${it.name}${multi}）`;
    return `${idx + 1}. ${label} 约 ${it.memText}`;
  }).join('；');
}

function formatTopCpuSummary(items) {
  if (!Array.isArray(items) || !items.length) return '';
  return items.map((it, idx) => {
    const multi = it.count > 1 ? `，共${it.count}个进程` : '';
    const sameName = it.appGuess.toLowerCase() === it.name.replace(/\.exe$/i, '').toLowerCase();
    const label = sameName ? it.name : `${it.appGuess}（${it.name}${multi}）`;
    return `${idx + 1}. ${label} 约 ${it.cpuText}`;
  }).join('；');
}

async function readTopCpuProcesses(limit = 5) {
  const light = await readLightSnapshot();
  const psCmd = "[Console]::OutputEncoding=[Text.Encoding]::UTF8; "
    + "$cores=[Math]::Max(1,[Environment]::ProcessorCount); "
    + "$raw=Get-CimInstance Win32_PerfFormattedData_PerfProc_Process -Property Name,PercentProcessorTime -ErrorAction SilentlyContinue | "
    + "Where-Object { $_.Name -notin @('_Total','Idle') -and $_.PercentProcessorTime -gt 0 }; "
    + "$g=@{}; foreach($p in $raw){ $b=($p.Name -replace '#\\d+$','')+'.exe'; $k=$b.ToLower(); "
    + "if(-not $g.ContainsKey($k)){ $g[$k]=@{name=$b;cpu=0.0;count=0} } "
    + "$g[$k].cpu+=([double]$p.PercentProcessorTime/$cores); $g[$k].count+=1 }; "
    + "$top=@($g.Values | Sort-Object { $_.cpu } -Descending | Select-Object -First " + Math.max(1, Math.min(10, limit)) + " | "
    + "ForEach-Object { [PSCustomObject]@{name=$_.name;cpu=[Math]::Round($_.cpu,1);count=$_.count} }); "
    + "ConvertTo-Json -InputObject $top -Compress";

  const stdout = await new Promise((resolve, reject) => {
    execFile(PS51, ['-NoProfile', '-NonInteractive', '-Command', psCmd], { timeout: 6000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (err, out) => {
      if (err) reject(err);
      else resolve(String(out || '').trim());
    });
  });

  let rows = [];
  if (stdout) {
    const parsed = JSON.parse(stdout);
    rows = Array.isArray(parsed) ? parsed : (parsed && parsed.name ? [parsed] : []);
  }
  rows = rows.filter((r) => r && r.name && !IGNORE_SYSTEM_PROCS.has(String(r.name).toLowerCase()));

  const unknownNames = rows.filter((p) => !KNOWN_APP_MAP[String(p.name).toLowerCase()]).map((p) => p.name);
  const metaMap = unknownNames.length ? await probeProcessMetadata(unknownNames).catch(() => ({})) : {};

  const items = rows.map((p) => {
    const stemKey = String(p.name).replace(/\.exe$/i, '').toLowerCase();
    const meta = metaMap[stemKey] || null;
    const cpu = Number(p.cpu) || 0;
    const appGuess = guessAppNameHeuristic(p.name, meta);
    return {
      name: p.name,
      appGuess,
      cpu,
      cpuText: cpu.toFixed(1) + '%',
      count: Number(p.count) || 1,
      known: Boolean(KNOWN_APP_MAP[String(p.name).toLowerCase()]),
      windowTitle: (meta && meta.title) || '',
    };
  });

  return {
    ok: true,
    totalCpuLoad: light.cpuLoad,
    items,
    summary: formatTopCpuSummary(items),
  };
}

function stop() {
  try { lhm.stopSensor(); } catch { /* ignore */ }
}

module.exports = {
  readSnapshot,
  readLightSnapshot,
  readTopMemoryProcesses,
  formatTopMemorySummary,
  readTopCpuProcesses,
  formatTopCpuSummary,
  formatSnapshot,
  stop,
};
