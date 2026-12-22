/* ===========================================================================
 * 大肥鱼 Mac mini 永续中枢 —— Epson EW-056A 远程打印 & 墨盒监控与防堵头养护 (printer.js)
 * ---------------------------------------------------------------------------
 * 1) 远程打印：支持 PDF / 图片 / 纯文本经 macOS CUPS (`lp`) 自动送打
 * 2) 墨盒监控：通过 Home Assistant 原生 IPP 集成读取黑/青/品红/黄四色余量，
 *    自动缓存最后一次有效在线读数（解决 EW-056A 深度省电时 IPP 短暂 unavailable）
 * 3) 低墨预警：任意颜色 <= 15% 时每日最多主动提醒一次
 * 4) 喷墨防堵头养护：连续 10 天无打印记录时，在周末白天静默打印一张极简 4 色养护单
 * =========================================================================== */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

function execFileAsync(cmd, args, timeoutMs = 15000) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: timeoutMs, maxBuffer: 2 * 1024 * 1024 }, (err, stdout, stderr) => {
      resolve({
        ok: !err,
        stdout: String(stdout || ''),
        stderr: String(stderr || ''),
        error: err ? (err.message || String(err)) : '',
      });
    });
  });
}

function localDayKey(ts = Date.now()) {
  const d = new Date(ts);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function createPrinterController(options = {}) {
  const storageFile = options.storageFile || '';
  const smartHome = options.smartHome || null;
  const getPrinterName = typeof options.getPrinterName === 'function' ? options.getPrinterName : () => '';
  const onLowInkAlert = typeof options.onLowInkAlert === 'function' ? options.onLowInkAlert : () => {};
  const onMaintenanceDone = typeof options.onMaintenanceDone === 'function' ? options.onMaintenanceDone : () => {};
  const log = typeof options.log === 'function' ? options.log : () => {};

  const defState = {
    lastPrintAt: 0,
    lastLowInkAlertDay: '',
    lastMaintenanceAt: 0,
    autoNozzleClean: true,
    nozzleCleanDays: 10,
    lowInkThresholdPct: 15,
    cachedInk: {}, // colorKey -> { name, level, updatedAt }
    cachedPrinterStatus: { state: 'unknown', updatedAt: 0 },
  };

  let state = (() => {
    try {
      if (storageFile && fs.existsSync(storageFile)) {
        const raw = JSON.parse(fs.readFileSync(storageFile, 'utf8'));
        if (raw && typeof raw === 'object') return { ...defState, ...raw };
      }
    } catch {}
    return { ...defState };
  })();

  function saveState() {
    if (!storageFile) return;
    try {
      fs.mkdirSync(path.dirname(storageFile), { recursive: true });
      fs.writeFileSync(storageFile, JSON.stringify(state, null, 2), 'utf8');
    } catch {}
  }

  async function detectCupsPrinters() {
    if (process.platform === 'win32') return { ok: true, printers: [], defaultPrinter: getPrinterName() };
    const r = await execFileAsync('lpstat', ['-p', '-d'], 6000);
    const printers = [];
    let defaultPrinter = '';
    for (const line of String(r.stdout || '').split(/\r?\n/)) {
      const pm = line.match(/^printer\s+(\S+)\s+(.*)$/i);
      if (pm) printers.push({ name: pm[1], status: pm[2].trim() });
      const dm = line.match(/system default destination:\s*(\S+)/i);
      if (dm) defaultPrinter = dm[1];
    }
    return { ok: r.ok, printers, defaultPrinter };
  }

  async function resolveTargetPrinter() {
    const preferred = String(getPrinterName() || '').trim();
    if (preferred) return preferred;
    const info = await detectCupsPrinters();
    const epson = info.printers.find((p) => /epson|ew[-_]?056/i.test(p.name));
    if (epson) return epson.name;
    return info.defaultPrinter || (info.printers[0] ? info.printers[0].name : '');
  }

  async function printFile(filePath, { copies = 1, title = 'FishPet-Print' } = {}) {
    if (!filePath || !fs.existsSync(filePath)) {
      return { ok: false, error: '待打印文件不存在' };
    }
    if (process.platform === 'win32') {
      return { ok: false, error: '当前运行在 Windows，mac-hub 打印机模块将在 Mac mini 上通过 CUPS 自动接管 EW-056A' };
    }
    const target = await resolveTargetPrinter();
    const args = [];
    if (target) args.push('-d', target);
    args.push('-n', String(Math.max(1, Math.min(10, Number(copies) || 1))));
    args.push('-t', String(title || 'FishPet-Print').slice(0, 48));
    args.push(filePath);
    const res = await execFileAsync('lp', args, 20000);
    if (!res.ok) {
      return { ok: false, error: `CUPS 打印提交失败：${res.stderr || res.error}` };
    }
    state.lastPrintAt = Date.now();
    saveState();
    log(`printer queued target=${target || 'default'} file=${path.basename(filePath)} out=${res.stdout.trim()}`);
    return {
      ok: true,
      printer: target || '系统默认打印机',
      jobInfo: res.stdout.trim(),
    };
  }

  async function printBuffer(buffer, ext = '.pdf', opts = {}) {
    if (!buffer || !buffer.length) return { ok: false, error: '待打印内容为空' };
    const cleanExt = String(ext || '.pdf').startsWith('.') ? String(ext) : ('.' + ext);
    const tmpDir = path.join(os.tmpdir(), 'fishpet-print-queue');
    fs.mkdirSync(tmpDir, { recursive: true });
    const filePath = path.join(tmpDir, `job-${Date.now()}${cleanExt}`);
    fs.writeFileSync(filePath, buffer);
    const res = await printFile(filePath, opts);
    setTimeout(() => { try { fs.unlinkSync(filePath); } catch {} }, 5 * 60 * 1000).unref?.();
    return res;
  }

  async function printTextNote(text, title = '大肥鱼速打便签') {
    const body = String(text || '').trim();
    if (!body) return { ok: false, error: '打印文本不能为空' };
    const nowStr = new Date().toLocaleString('zh-CN', { hour12: false });
    const content = `==============================\n${title}\n时间：${nowStr}\n==============================\n\n${body}\n`;
    return await printBuffer(Buffer.from(content, 'utf8'), '.txt', { title });
  }

  /**
   * 打印一张极简 4 色防堵头养护单（PostScript 四色块 + 日期，极省墨又能保活 4 个喷头）
   */
  async function printNozzleMaintenancePage() {
    const today = localDayKey();
    const ps = [
      '%!PS-Adobe-3.0',
      '/Helvetica findfont 14 scalefont setfont',
      '72 740 moveto (FishPet Inkjet Nozzle Care - ' + today + ') show',
      '0 0 0 1 setcmykcolor 72 690 100 18 rectfill',
      '1 0 0 0 setcmykcolor 188 690 100 18 rectfill',
      '0 1 0 0 setcmykcolor 304 690 100 18 rectfill',
      '0 0 1 0 setcmykcolor 420 690 100 18 rectfill',
      'showpage',
    ].join('\n');
    const res = await printBuffer(Buffer.from(ps, 'ascii'), '.ps', { title: 'EW-056A-Nozzle-Care' });
    if (res.ok) {
      state.lastMaintenanceAt = Date.now();
      saveState();
    }
    return res;
  }

  /**
   * 从 Home Assistant IPP 集成读取四色墨盒与状态（离线休眠时保留最后一次有效缓存）
   */
  async function refreshInkLevels() {
    const now = Date.now();
    let liveFound = false;
    if (smartHome && typeof smartHome.readPrinterInkFromHa === 'function' && smartHome.isConfigured()) {
      try {
        const res = await smartHome.readPrinterInkFromHa();
        if (res && res.ok) {
          if (res.status && res.status !== 'unavailable' && res.status !== 'unknown') {
            state.cachedPrinterStatus = { state: res.status, updatedAt: now };
          }
          if (Array.isArray(res.inks) && res.inks.length) {
            for (const ink of res.inks) {
              if (Number.isFinite(ink.level)) {
                state.cachedInk[ink.key] = { name: ink.name, level: ink.level, updatedAt: now };
                liveFound = true;
              }
            }
          }
          saveState();
        }
      } catch (e) {
        log('printer ink read err: ' + ((e && e.message) || e));
      }
    }
    const inks = Object.values(state.cachedInk);
    const lowInks = inks.filter((x) => Number.isFinite(x.level) && x.level <= (state.lowInkThresholdPct || 15));
    return {
      liveFound,
      printerStatus: state.cachedPrinterStatus,
      inks,
      lowInks,
    };
  }

  async function formatStatusText() {
    const cups = await detectCupsPrinters();
    const inkInfo = await refreshInkLevels();
    const target = await resolveTargetPrinter();
    const lastDays = state.lastPrintAt
      ? `${((Date.now() - state.lastPrintAt) / 86400000).toFixed(1)} 天前`
      : '暂无记录';
    const lines = [
      '🖨️ Epson EW-056A 远程打印中枢',
      `• 目标打印机：${target || '尚未检测到（Mac mini 装好 Epson 驱动后自动识别）'}`,
      `• HA IPP 状态：${inkInfo.printerStatus.state || '未连接'}`,
      `• 上次打印：${lastDays} ｜ 10 天防堵头养护：${state.autoNozzleClean ? '✅ 已开启' : '⛔ 已关闭'}`,
    ];
    if (inkInfo.inks.length) {
      lines.push('• 四色墨盒余量（休眠时保留最近有效值）：');
      for (const ink of inkInfo.inks) {
        const warn = ink.level <= (state.lowInkThresholdPct || 15) ? ' ⚠️ 偏低' : '';
        const barLen = Math.max(1, Math.round(ink.level / 10));
        const bar = '█'.repeat(barLen) + '░'.repeat(Math.max(0, 10 - barLen));
        lines.push(`  - ${ink.name}：${bar} ${ink.level}%${warn}`);
      }
    } else {
      lines.push('• 墨盒余量：等待接入 Home Assistant 原生 IPP 集成（固定 EW-056A 局域网 IP 后自动拉取）');
    }
    lines.push('');
    lines.push('用法：直接发 PDF/图片附言「打印」，或发 /print 文字 ｜ /print_ink 查墨盒 ｜ /print_clean 4色防堵头养护');
    return lines.join('\n');
  }

  let watchTimer = null;
  async function runPeriodicCheck() {
    // 1. 墨盒低余量巡检（每天至多提醒 1 次）
    const inkInfo = await refreshInkLevels();
    const today = localDayKey();
    if (inkInfo.lowInks.length && state.lastLowInkAlertDay !== today) {
      state.lastLowInkAlertDay = today;
      saveState();
      const summary = inkInfo.lowInks.map((x) => `${x.name} ${x.level}%`).join('、');
      try { onLowInkAlert({ summary, lowInks: inkInfo.lowInks }); } catch {}
    }

    // 2. 10 天喷墨防堵头自动养护（仅在周末 11:00-15:00 本地时间静默执行）
    if (state.autoNozzleClean && process.platform !== 'win32') {
      const now = new Date();
      const isWeekend = now.getDay() === 0 || now.getDay() === 6;
      const hr = now.getHours();
      const idleMs = Date.now() - Math.max(state.lastPrintAt || 0, state.lastMaintenanceAt || 0);
      if (isWeekend && hr >= 11 && hr <= 15 && state.lastPrintAt > 0 && idleMs >= (state.nozzleCleanDays || 10) * 86400000) {
        const r = await printNozzleMaintenancePage();
        if (r.ok) {
          try { onMaintenanceDone(r); } catch {}
        }
      }
    }
  }

  function start() {
    if (watchTimer) return;
    watchTimer = setInterval(() => { runPeriodicCheck().catch(() => {}); }, 60 * 60 * 1000);
    if (watchTimer.unref) watchTimer.unref();
  }

  function stop() {
    if (watchTimer) { clearInterval(watchTimer); watchTimer = null; }
  }

  return {
    detectCupsPrinters,
    printFile,
    printBuffer,
    printTextNote,
    printNozzleMaintenancePage,
    refreshInkLevels,
    formatStatusText,
    start,
    stop,
  };
}

module.exports = { createPrinterController };
