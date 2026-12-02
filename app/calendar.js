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
// JTomBall和她刚出生的肥鱼仔

'use strict';

// Calendar helper backed by Outlook COM (Windows PowerShell 5.1).
// Read/create appointments so the pet can report the day's schedule
// and add new entries the owner dictates.

const { execFile } = require('child_process');
const path = require('path');

const PS51 = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';

function runCalendar(action, params = {}) {
  const script = path.join(__dirname, 'calendar.ps1');
  const args = [
    '-NoProfile',
    '-ExecutionPolicy', 'Bypass',
    '-File', script,
    '-Action', action,
  ];
  if (params.start) args.push('-Start', String(params.start));
  if (params.end) args.push('-End', String(params.end));
  if (params.subject) args.push('-Subject', String(params.subject));
  if (params.body) args.push('-Body', String(params.body));
  if (Number.isFinite(Number(params.reminderMinutes))) {
    args.push('-ReminderMinutes', String(Math.round(Number(params.reminderMinutes))));
  }
  return new Promise((resolve, reject) => {
    execFile(PS51, args, { timeout: 30000, windowsHide: true }, (error, stdout) => {
      if (error) {
        reject(error);
        return;
      }
      const text = String(stdout || '').trim();
      try {
        resolve(JSON.parse(text));
      } catch (parseError) {
        reject(new Error('calendar output invalid: ' + text.slice(0, 120)));
      }
    });
  });
}

function formatDate(d) {
  const pad = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
}

function formatTime(d) {
  const pad = (n) => String(n).padStart(2, '0');
  return pad(d.getHours()) + ':' + pad(d.getMinutes());
}

async function readDay(date = new Date()) {
  const day = formatDate(date);
  const result = await runCalendar('read', {
    start: day + ' 00:00',
    end: day + ' 23:59',
  });
  return Array.isArray(result.events) ? result.events : [];
}

async function readRange(startDate, endDate) {
  const result = await runCalendar('read', {
    start: formatDate(startDate) + ' 00:00',
    end: formatDate(endDate) + ' 23:59',
  });
  return Array.isArray(result.events) ? result.events : [];
}

async function createEvent(subject, start, end, body, reminderMinutes) {
  return runCalendar('create', {
    subject: String(subject || '').trim(),
    start: start instanceof Date ? formatDate(start) + ' ' + formatTime(start) : String(start || ''),
    end: end instanceof Date ? formatDate(end) + ' ' + formatTime(end) : String(end || ''),
    body: body ? String(body) : '',
    reminderMinutes: Number.isFinite(Number(reminderMinutes)) ? Number(reminderMinutes) : 15,
  });
}

function formatEvents(events) {
  if (!Array.isArray(events) || events.length === 0) return '';
  return events
    .map((e) => {
      const time = String(e.start || '').slice(11, 16);
      const tail = e.location ? ' @' + e.location : '';
      return time + ' ' + e.subject + tail;
    })
    .join('；');
}

module.exports = {
  readDay,
  readRange,
  createEvent,
  formatEvents,
  formatDate,
  formatTime,
};
