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

// 日程数据源：
//   1) ICS 订阅（Google / iCloud / 小米 / OPPO 任意 .ics 地址）—— 默认走这条
//   2) Outlook COM（calendar.ps1）—— 只有显式打开时才读，用来和订阅并存
// 写入（新建日程）仍然只支持 Outlook；纯订阅源是只读的。

const { execFile } = require('child_process');
const path = require('path');
const ics = require('./calendar-ics');
const appleCaldav = require('./apple_caldav');

const PS51 = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';

let config = { feeds: [], outlookEnabled: false };

function configure(next) {
  const value = next && typeof next === 'object' ? next : {};
  config = {
    feeds: Array.isArray(value.feeds)
      ? value.feeds.filter((item) => item && String(item.url || '').trim())
        .map((item) => ({
          name: String(item.name || '').trim() || '日历',
          url: String(item.url || '').trim(),
          enabled: item.enabled !== false,
        }))
      : [],
    outlookEnabled: value.outlookEnabled === true,
  };
  if (value.appleCaldav && typeof value.appleCaldav === 'object') {
    appleCaldav.client.configure(value.appleCaldav);
  }
  return config;
}

function configSnapshot() {
  return {
    feeds: config.feeds.map((f) => ({ ...f })),
    outlookEnabled: config.outlookEnabled,
  };
}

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

function formatDateTime(d) {
  return formatDate(d) + ' ' + formatTime(d);
}

function icsEventToShape(event) {
  const out = {
    subject: event.subject || '(无标题)',
    start: formatDateTime(event.start),
    end: formatDateTime(event.end),
    allDay: Boolean(event.allDay),
    feedName: event.feedName || '',
    source: 'ics',
  };
  if (event.eventUrl) out.eventUrl = event.eventUrl;
  if (event.uid) out.uid = event.uid;
  if (event.etag) out.etag = event.etag;
  if (event.notes) out.notes = event.notes;
  if (event.url) out.url = event.url;
  if (event.location) out.location = event.location;
  if (Number.isFinite(Number(event.sequence))) out.sequence = Number(event.sequence);
  if (event.calendarUrl) out.calendarUrl = event.calendarUrl;
  if (event.isRecurring) out.isRecurring = true;
  if (event.start instanceof Date) out.startMs = event.start.getTime();
  if (event.end instanceof Date) out.endMs = event.end.getTime();
  return out;
}

async function readRangeInternal(startDate, endDate) {
  const startOf = new Date(startDate.getTime());
  startOf.setHours(0, 0, 0, 0);
  const endOf = new Date(endDate.getTime());
  endOf.setHours(23, 59, 59, 999);

  const collected = [];

  if (config.feeds.length > 0) {
    try {
      const events = await ics.readRange(config.feeds, startOf, endOf);
      for (const event of events) collected.push(icsEventToShape(event));
    } catch (error) {
      // 单个源失败已经在 calendar-ics 内部吞掉；这里兜底
    }
  }

  if (appleCaldav.client.isConfigured()) {
    try {
      const icEvents = await appleCaldav.client.readRange(startOf, endOf);
      for (const event of icEvents) {
        collected.push({ ...icsEventToShape(event), source: 'icloud' });
      }
    } catch (error) {
      // iCloud 暂时不可用时静默跳过
    }
  }
  if (config.outlookEnabled) {
    try {
      const result = await runCalendar('read', {
        start: formatDateTime(startOf),
        end: formatDateTime(endOf),
      });
      if (Array.isArray(result.events)) {
        for (const event of result.events) {
          collected.push({ ...event, feedName: 'Outlook', source: 'outlook' });
        }
      }
    } catch (error) {
      // Outlook 不可用时静默跳过
    }
  }

  collected.sort((a, b) => String(a.start).localeCompare(String(b.start)));
  return collected;
}

async function readDay(date = new Date()) {
  return readRangeInternal(date, date);
}

async function readRange(startDate, endDate) {
  return readRangeInternal(startDate, endDate);
}

async function createEvent(subject, start, end, body, reminderMinutes) {
  if (appleCaldav.client.canWrite()) {
    const startDate = start instanceof Date ? start : new Date(start);
    const endDate = end instanceof Date ? end : new Date(startDate.getTime() + 30 * 60000);
    const res = await appleCaldav.client.createEvent({
      subject: String(subject || '').trim(),
      start: startDate,
      end: endDate,
      notes: body ? String(body) : '由大肥鱼同步写入',
      alarmMinutes: Number.isFinite(Number(reminderMinutes)) ? Number(reminderMinutes) : 0,
    });
    if (res && res.ok) {
      return {
        ok: true,
        source: 'icloud',
        subject: String(subject || '').trim(),
        start: formatDateTime(startDate),
        uid: res.uid,
        eventUrl: res.eventUrl,
        calendarName: res.calendarName,
      };
    }
  }
  if (!config.outlookEnabled) {
    const error = new Error('calendar is read-only (no Outlook enabled)');
    error.code = 'CALENDAR_READ_ONLY';
    throw error;
  }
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
  const todayStr = formatDate(new Date());
  const distinctDays = new Set(events.map((e) => String((e && e.start) || '').slice(0, 10)).filter(Boolean));
  const showDate = distinctDays.size > 1 || (distinctDays.size === 1 && !distinctDays.has(todayStr));
  const formatWhen = (e) => {
    const raw = String((e && e.start) || '');
    const md = raw.slice(5, 10);
    const hm = e && e.allDay ? '全天' : raw.slice(11, 16);
    return showDate && md ? (md + ' ' + hm) : hm;
  };
  // 多源时按来源分组：同名源合并成一段，方便一眼看出是谁的日程
  const withFeed = events.filter((e) => e && e.feedName);
  if (withFeed.length > 0) {
    const groups = new Map();
    for (const event of events) {
      const key = event.feedName || '其他';
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(event);
    }
    const chunks = [];
    for (const [name, list] of groups) {
      const line = list
        .map((e) => {
          const when = formatWhen(e);
          const tail = e.location ? ' @' + e.location : '';
          return when + ' ' + e.subject + tail;
        })
        .join('、');
      chunks.push('[' + name + '] ' + line);
    }
    return chunks.join('；');
  }
  return events
    .map((e) => {
      const when = formatWhen(e);
      const tail = e.location ? ' @' + e.location : '';
      return when + ' ' + e.subject + tail;
    })
    .join('；');
}

module.exports = {
  configure,
  configSnapshot,
  appleCaldav: appleCaldav.client,
  readDay,
  readRange,
  createEvent,
  formatEvents,
  formatDate,
  formatTime,
};
