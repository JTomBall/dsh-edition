/* ===========================================================================
 * Apple iCloud CalDAV 双向日历读写模块（零外部依赖）
 * ---------------------------------------------------------------------------
 * 仅使用 Apple ID 邮箱 + 官方 16 位 App 专用密码（经 Electron safeStorage
 * 加密存放在用户独立隔离区 %APPDATA%\<profile>\user-accounts\apple-ics.json）。
 * 支持：
 *   1. 自动发现 iCloud 主机、Calendar Home 与所有可写 VEVENT 日历；
 *   2. 私有日历读取（REPORT calendar-query → 复用 calendar-ics.js 解析）；
 *   3. 双向写入带 VALARM 系统闹钟的日程（PUT .ics），几秒同步到 iPhone 原生日历；
 *   4. 按 UID 删除已同步的日程（DELETE .ics）。
 * =========================================================================== */
'use strict';

const ics = require('./calendar-ics');

const ICLOUD_ROOT = 'https://caldav.icloud.com/';
const ICLOUD_ROOTS = ['https://caldav.icloud.com/', 'https://caldav.icloud.com.cn/'];
const TIMEOUT_MS = 18000;
const CACHE_TTL_MS = 3 * 60 * 1000;

function basicAuthHeader(appleId, appPassword) {
  const token = Buffer.from(
    String(appleId || '').trim() + ':' + String(appPassword || '').trim(),
    'utf8'
  ).toString('base64');
  return 'Basic ' + token;
}

function xmlUnescape(str) {
  let s = String(str || '').trim();
  if (/^<!\[CDATA\[[\s\S]*\]\]>$/.test(s)) {
    s = s.slice(9, -3);
  }
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function icsEscape(str) {
  return String(str || '')
    .replace(/\\/g, '\\\\')
    .replace(/\r?\n/g, '\\n')
    .replace(/,/g, '\\,')
    .replace(/;/g, '\\;');
}

function formatUtcIcs(dateInput) {
  const d = dateInput instanceof Date ? dateInput : new Date(dateInput);
  const pad = (n) => String(n).padStart(2, '0');
  return (
    d.getUTCFullYear()
    + pad(d.getUTCMonth() + 1)
    + pad(d.getUTCDate())
    + 'T'
    + pad(d.getUTCHours())
    + pad(d.getUTCMinutes())
    + pad(d.getUTCSeconds())
    + 'Z'
  );
}

function resolveHref(baseUrl, href) {
  const raw = xmlUnescape(String(href || '').trim());
  if (!raw) return '';
  try {
    return new URL(raw, baseUrl).toString();
  } catch {
    return '';
  }
}

function extractFirstTag(xml, localName) {
  const re = new RegExp(`<(?:[a-z0-9_-]+:)?${localName}\\b[^>]*>([\\s\\S]*?)<\\/(?:[a-z0-9_-]+:)?${localName}>`, 'i');
  const m = String(xml || '').match(re);
  return m ? m[1] : '';
}

function extractAllTags(xml, localName) {
  const re = new RegExp(`<(?:[a-z0-9_-]+:)?${localName}\\b[^>]*>([\\s\\S]*?)<\\/(?:[a-z0-9_-]+:)?${localName}>`, 'gi');
  const out = [];
  let m;
  while ((m = re.exec(String(xml || ''))) !== null) {
    out.push(m[1]);
  }
  return out;
}

async function davRequest(url, { method = 'PROPFIND', auth, depth, body = '', contentType = 'application/xml; charset=utf-8', extraHeaders = {} }) {
  const headers = {
    Authorization: auth,
    'User-Agent': 'FishPet-CalDAV/1.0',
    ...extraHeaders,
  };
  if (depth != null) headers.Depth = String(depth);
  if (body) headers['Content-Type'] = contentType;
  const res = await fetch(url, {
    method,
    headers,
    body: body || undefined,
    redirect: 'follow',
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const text = await res.text().catch(() => '');
  return { ok: res.ok, status: res.status, text, url: res.url || url };
}

function parseCalendarListXml(xml, baseUrl) {
  const responses = extractAllTags(xml, 'response');
  const calendars = [];
  const seen = new Set();

  for (const resp of responses) {
    const href = extractFirstTag(resp, 'href');
    const fullUrl = resolveHref(baseUrl, href);
    if (!fullUrl || seen.has(fullUrl)) continue;

    // 只要真正的日历集合，跳过目录本身、inbox/outbox/notification
    const resType = extractFirstTag(resp, 'resourcetype');
    if (!/<(?:[a-z0-9_-]+:)?calendar\b/i.test(resType)) continue;
    if (/schedule-(?:inbox|outbox)|notification/i.test(resType)) continue;

    // 检查是否支持 VEVENT（过滤纯 VTODO 提醒列表）
    const compSet = extractFirstTag(resp, 'supported-calendar-component-set');
    if (compSet && !/name=["']VEVENT["']/i.test(compSet)) continue;

    const rawName = xmlUnescape(extractFirstTag(resp, 'displayname')).trim();
    if (!rawName) continue;

    seen.add(fullUrl);
    calendars.push({
      name: rawName,
      url: fullUrl.endsWith('/') ? fullUrl : (fullUrl + '/'),
    });
  }
  return calendars;
}

function buildVEventIcs({ uid, subject, start, end, notes = '', url = '', location = '', alarmMinutes = 0, sequence = 0, rrule = '' }) {
  const startDate = start instanceof Date ? start : new Date(start);
  const endDate = end instanceof Date
    ? end
    : new Date(startDate.getTime() + 30 * 60 * 1000);
  const safeUid = String(uid || ('fishpet-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8) + '@fishpet.local'));
  const seqNum = Math.max(0, Math.round(Number(sequence) || 0));
  const cleanUrl = String(url || '').replace(/[\r\n]+/g, '').trim();
  const validUrl = /^https?:\/\/\S+$/i.test(cleanUrl) ? cleanUrl : '';
  let finalNotes = String(notes || '').trim();
  if (validUrl && !finalNotes.includes(validUrl)) {
    finalNotes = finalNotes ? (finalNotes + '\n' + validUrl) : validUrl;
  }
  const cleanLoc = String(location || '').trim();
  const cleanRrule = String(rrule || '').replace(/[\r\n]+/g, '').replace(/^RRULE:/i, '').trim();
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//FishPet//iCloud CalDAV//ZH',
    'CALSCALE:GREGORIAN',
    'BEGIN:VEVENT',
    'UID:' + safeUid,
    'SEQUENCE:' + seqNum,
    'DTSTAMP:' + formatUtcIcs(new Date()),
    'LAST-MODIFIED:' + formatUtcIcs(new Date()),
    'DTSTART:' + formatUtcIcs(startDate),
    'DTEND:' + formatUtcIcs(endDate),
    'SUMMARY:' + icsEscape(subject || '大肥鱼的提醒'),
  ];
  if (cleanRrule) lines.push('RRULE:' + cleanRrule);
  if (cleanLoc) lines.push('LOCATION:' + icsEscape(cleanLoc));
  if (validUrl) lines.push('URL;VALUE=URI:' + validUrl);
  if (finalNotes) lines.push('DESCRIPTION:' + icsEscape(finalNotes));
  // 附带 iOS 原生系统闹钟提醒（到点响铃）
  const lead = Math.max(0, Math.min(120, Math.round(Number(alarmMinutes) || 0)));
  lines.push(
    'BEGIN:VALARM',
    'ACTION:DISPLAY',
    'DESCRIPTION:' + icsEscape(subject || '大肥鱼的提醒'),
    'TRIGGER:' + (lead > 0 ? `-PT${lead}M` : 'PT0S'),
    'END:VALARM'
  );
  lines.push('END:VEVENT', 'END:VCALENDAR', '');
  return { uid: safeUid, icsText: lines.join('\r\n') };
}

class AppleCalDavClient {
  constructor() {
    this.config = {
      enabled: false,
      appleId: '',
      appPassword: '',
      calendarHomeUrl: '',
      writeCalendarUrl: '',
      writeCalendarName: '',
      calendars: [],
    };
    this.cache = { at: 0, key: '', events: [] };
  }

  configure(next = {}) {
    const v = next && typeof next === 'object' ? next : {};
    this.config = {
      enabled: v.enabled === true,
      appleId: String(v.appleId || '').trim(),
      appPassword: String(v.appPassword || '').trim(),
      calendarHomeUrl: String(v.calendarHomeUrl || '').trim(),
      writeCalendarUrl: String(v.writeCalendarUrl || '').trim(),
      writeCalendarName: String(v.writeCalendarName || '').trim(),
      calendars: Array.isArray(v.calendars)
        ? v.calendars
          .filter((c) => c && c.url)
          .map((c) => ({ name: String(c.name || 'iCloud 日历').trim(), url: String(c.url).trim() }))
        : [],
    };
    this.clearCache();
  }

  isConfigured() {
    return Boolean(this.config.enabled && this.config.appleId && this.config.appPassword);
  }

  canWrite() {
    return Boolean(this.isConfigured() && this.config.writeCalendarUrl);
  }

  clearCache() {
    this.cache = { at: 0, key: '', events: [] };
  }

  async discover(appleIdOverride, appPasswordOverride) {
    const appleId = String(appleIdOverride !== undefined ? appleIdOverride : (this.config.appleId || '')).trim();
    const appPassword = String(appPasswordOverride !== undefined ? appPasswordOverride : (this.config.appPassword || '')).trim();
    if (!appleId || !appPassword) {
      return {
        ok: false,
        errorCode: 'ERR_FIELD_EMPTY',
        error: 'Apple ID 邮箱与 App 专用密码均不能为空',
        detail: 'appleId or appPassword is empty',
      };
    }
    const auth = basicAuthHeader(appleId, appPassword);
    const classifyHttp = (status, stage) => {
      if (status === 401 || status === 403) {
        return {
          ok: false,
          errorCode: 'ERR_AUTH_MISMATCH',
          error: 'Apple ID 与 App 专用密码不匹配（HTTP ' + status + '），请确认填写的是 16 位 App 专用密码',
          detail: stage + ' HTTP ' + status,
        };
      }
      if (!status || status >= 500 || status === 408 || status === 429) {
        return {
          ok: false,
          errorCode: 'ERR_NETWORK',
          error: 'iCloud 服务器连接异常或超时（HTTP ' + (status || 'ERR') + '）',
          detail: stage + ' HTTP ' + status,
        };
      }
      return {
        ok: false,
        errorCode: 'ERR_UNKNOWN',
        error: stage + '失败（HTTP ' + status + '）',
        detail: stage + ' HTTP ' + status,
      };
    };

    try {
      // 1. 查当前用户 principal（自动兼容全球区 .com 与中国大陆云上贵州 .com.cn）
      let r1 = null;
      let activeRoot = ICLOUD_ROOT;
      let lastNetErr = null;
      const principalBody = '<?xml version="1.0" encoding="utf-8"?>'
        + '<d:propfind xmlns:d="DAV:"><d:prop><d:current-user-principal/></d:prop></d:propfind>';
      for (const rootCandidate of ICLOUD_ROOTS) {
        try {
          const resp = await davRequest(rootCandidate, {
            method: 'PROPFIND',
            auth,
            depth: 0,
            body: principalBody,
          });
          r1 = resp;
          activeRoot = rootCandidate;
          if (resp.ok || resp.status === 207) {
            lastNetErr = null;
            break;
          }
          // 若全球区遇到 401/403/5xx，继续尝试中国大陆区 .com.cn 兜底
        } catch (err) {
          lastNetErr = err;
        }
      }
      if (!r1 && lastNetErr) throw lastNetErr;
      if (!r1 || (!r1.ok && r1.status !== 207)) {
        return classifyHttp(r1 ? r1.status : 0, 'iCloud CalDAV 连接');
      }
      const principalBlock = extractFirstTag(r1.text, 'current-user-principal');
      const principalUrl = resolveHref(r1.url || activeRoot, extractFirstTag(principalBlock, 'href'));
      if (!principalUrl) {
        return {
          ok: false,
          errorCode: 'ERR_UNKNOWN',
          error: '未解析到 iCloud Principal 地址',
          detail: 'principalUrl missing in PROPFIND response',
        };
      }

      // 2. 查 calendar-home-set
      const r2 = await davRequest(principalUrl, {
        method: 'PROPFIND',
        auth,
        depth: 0,
        body: '<?xml version="1.0" encoding="utf-8"?>'
          + '<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">'
          + '<d:prop><c:calendar-home-set/></d:prop></d:propfind>',
      });
      if (!r2.ok && r2.status !== 207) {
        return classifyHttp(r2.status, '读取 iCloud 日历目录');
      }
      const homeBlock = extractFirstTag(r2.text, 'calendar-home-set');
      const homeUrl = resolveHref(r2.url || principalUrl, extractFirstTag(homeBlock, 'href'));
      if (!homeUrl) {
        return {
          ok: false,
          errorCode: 'ERR_UNKNOWN',
          error: '未解析到 iCloud Calendar Home 地址',
          detail: 'calendar-home-set missing in PROPFIND response',
        };
      }

      // 3. 列出所有 VEVENT 日历
      const r3 = await davRequest(homeUrl, {
        method: 'PROPFIND',
        auth,
        depth: 1,
        body: '<?xml version="1.0" encoding="utf-8"?>'
          + '<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">'
          + '<d:prop><d:displayname/><d:resourcetype/><c:supported-calendar-component-set/></d:prop>'
          + '</d:propfind>',
      });
      if (!r3.ok && r3.status !== 207) {
        return classifyHttp(r3.status, '列举 iCloud 日历列表');
      }
      const calendars = parseCalendarListXml(r3.text, r3.url || homeUrl);
      if (!calendars.length) {
        return {
          ok: false,
          errorCode: 'ERR_UNKNOWN',
          error: '已连上 iCloud，但未找到可读写日程的日历',
          detail: '0 VEVENT calendars returned',
        };
      }
      return {
        ok: true,
        calendarHomeUrl: homeUrl,
        calendars,
      };
    } catch (error) {
      const rawMsg = String((error && error.message) || error || '连接异常');
      const isNet = /abort|timeout|ETIMEDOUT|ENOTFOUND|ECONN|EAI_AGAIN|fetch failed|network|socket|TLS|CERT|EHOSTUNREACH/i.test(rawMsg)
        || (error && error.name === 'AbortError');
      return {
        ok: false,
        errorCode: isNet ? 'ERR_NETWORK' : 'ERR_UNKNOWN',
        error: isNet ? '无法连接到 iCloud 服务器或请求超时' : ('iCloud 连接异常：' + rawMsg),
        detail: rawMsg,
      };
    }
  }

  async readRange(from, to) {
    if (!this.isConfigured()) return [];
    const list = this.config.calendars.length
      ? this.config.calendars
      : (this.config.writeCalendarUrl ? [{ name: this.config.writeCalendarName || 'iCloud', url: this.config.writeCalendarUrl }] : []);
    if (!list.length) return [];

    const key = `${from.getTime()}|${to.getTime()}|${list.map((c) => c.url).join(',')}`;
    if (this.cache.key === key && Date.now() - this.cache.at < CACHE_TTL_MS) {
      return this.cache.events;
    }

    const auth = basicAuthHeader(this.config.appleId, this.config.appPassword);
    // 稍微放宽前后 12 小时窗口，再按精确区间过滤，避免时区边界漏事件
    const queryStart = formatUtcIcs(new Date(from.getTime() - 12 * 3600000));
    const queryEnd = formatUtcIcs(new Date(to.getTime() + 12 * 3600000));
    const reportBody = '<?xml version="1.0" encoding="utf-8"?>'
      + '<c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">'
      + '<d:prop><d:getetag/><c:calendar-data/></d:prop>'
      + '<c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="VEVENT">'
      + `<c:time-range start="${queryStart}" end="${queryEnd}"/>`
      + '</c:comp-filter></c:comp-filter></c:filter>'
      + '</c:calendar-query>';

    const collected = [];
    const diag = [];
    for (const cal of list) {
      try {
        const res = await davRequest(cal.url, {
          method: 'REPORT',
          auth,
          depth: 1,
          body: reportBody,
        });
        if (!res.ok && res.status !== 207) {
          diag.push(`${cal.name}:HTTP${res.status}`);
          continue;
        }
        const responses = extractAllTags(res.text, 'response');
        let matched = 0;
        let blockCount = 0;
        const processBlock = (block, eventUrl, etag) => {
          blockCount += 1;
          const rawIcs = xmlUnescape(block);
          const uidMatch = rawIcs.match(/^UID:(.+)$/im);
          const uid = uidMatch ? uidMatch[1].trim() : '';
          const seqMatch = rawIcs.match(/^SEQUENCE:(\d+)$/im);
          const sequence = seqMatch ? Number(seqMatch[1]) || 0 : 0;
          const parsed = ics.parseIcs(rawIcs, { name: cal.name });
          for (const ev of parsed) {
            const meta = { eventUrl, etag, uid, sequence, calendarUrl: cal.url, calendarName: cal.name, rawIcs };
            if (ev.recurring && typeof ics.expandRecurring === 'function') {
              const expanded = ics.expandRecurring(ev, ev.recurring, from, to);
              for (const item of expanded) {
                collected.push({ ...item, ...meta, isRecurring: true });
                matched += 1;
              }
            } else if (ev.start <= to && (ev.end > from || ev.start >= from)) {
              collected.push({ ...ev, ...meta, isRecurring: false });
              matched += 1;
            }
          }
        };
        if (responses.length > 0) {
          for (const resp of responses) {
            const href = extractFirstTag(resp, 'href');
            const eventUrl = resolveHref(res.url || cal.url, href);
            const etag = xmlUnescape(extractFirstTag(resp, 'getetag'));
            const blocks = extractAllTags(resp, 'calendar-data');
            for (const block of blocks) processBlock(block, eventUrl, etag);
          }
        } else {
          const dataBlocks = extractAllTags(res.text, 'calendar-data');
          for (const block of dataBlocks) processBlock(block, '', '');
        }
        diag.push(`${cal.name}:${matched}/${blockCount}`);
      } catch (err) {
        diag.push(`${cal.name}:ERR(${(err && err.message) ? String(err.message).slice(0, 32) : 'net'})`);
      }
    }
    if (typeof this.log === 'function') {
      try { this.log('apple caldav readRange ' + diag.join(', ') + ' total=' + collected.length); } catch {}
    }

    collected.sort((a, b) => a.start - b.start);
    this.cache = { at: Date.now(), key, events: collected };
    return collected;
  }

  async createEvent({ subject, start, end, notes = '由大肥鱼同步写入', url = '', location = '', alarmMinutes = 0, rrule = '' }) {
    if (!this.canWrite()) {
      return { ok: false, error: 'iCloud CalDAV 未启用或未选择写入日历' };
    }
    const auth = basicAuthHeader(this.config.appleId, this.config.appPassword);
    const { uid, icsText } = buildVEventIcs({ subject, start, end, notes, url, location, alarmMinutes, rrule });
    const base = this.config.writeCalendarUrl.endsWith('/')
      ? this.config.writeCalendarUrl
      : (this.config.writeCalendarUrl + '/');
    const eventUrl = base + encodeURIComponent(uid) + '.ics';

    const res = await davRequest(eventUrl, {
      method: 'PUT',
      auth,
      body: icsText,
      contentType: 'text/calendar; charset=utf-8',
      extraHeaders: { 'If-None-Match': '*' },
    });
    if (!res.ok && res.status !== 201 && res.status !== 204) {
      return { ok: false, error: '写入 iCloud 日历失败（HTTP ' + res.status + '）' };
    }
    this.clearCache();
    return {
      ok: true,
      uid,
      eventUrl,
      calendarName: this.config.writeCalendarName || 'iCloud 日历',
    };
  }

  async updateEvent(eventUrl, { uid, subject, start, end, notes = '', url = '', location = '', alarmMinutes = 0, etag = '', sequence = 0, rrule = '' }) {
    if (!this.isConfigured() || !eventUrl) {
      return { ok: false, error: 'iCloud CalDAV 未启用或缺少日程地址' };
    }
    const auth = basicAuthHeader(this.config.appleId, this.config.appPassword);
    const nextSeq = Math.max(1, Math.round(Number(sequence) || 0) + 1);
    const { uid: finalUid, icsText } = buildVEventIcs({ uid, subject, start, end, notes, url, location, alarmMinutes, sequence: nextSeq, rrule });
    const headers = {};
    if (etag) headers['If-Match'] = etag;
    let res = await davRequest(eventUrl, {
      method: 'PUT',
      auth,
      body: icsText,
      contentType: 'text/calendar; charset=utf-8',
      extraHeaders: headers,
    });
    if (res.status === 412 && etag) {
      res = await davRequest(eventUrl, {
        method: 'PUT',
        auth,
        body: icsText,
        contentType: 'text/calendar; charset=utf-8',
      });
    }
    if (!res.ok && res.status !== 200 && res.status !== 201 && res.status !== 204) {
      if (typeof this.log === 'function') {
        try { this.log('apple caldav updateEvent failed HTTP ' + res.status); } catch {}
      }
      return { ok: false, status: res.status, error: '修改 iCloud 日程失败（HTTP ' + res.status + '）' };
    }
    this.clearCache();
    if (typeof this.log === 'function') {
      try { this.log('apple caldav updateEvent ok HTTP ' + res.status + ' subject=' + subject); } catch {}
    }
    return { ok: true, uid: finalUid, eventUrl, subject, start, end };
  }

  async deleteEvent(eventUrl) {
    if (!this.isConfigured() || !eventUrl) return { ok: false };
    const auth = basicAuthHeader(this.config.appleId, this.config.appPassword);
    const res = await davRequest(eventUrl, { method: 'DELETE', auth });
    if (res.ok || res.status === 204 || res.status === 404) {
      this.clearCache();
      if (typeof this.log === 'function') {
        try { this.log('apple caldav deleteEvent ok HTTP ' + res.status); } catch {}
      }
      return { ok: true };
    }
    if (typeof this.log === 'function') {
      try { this.log('apple caldav deleteEvent failed HTTP ' + res.status); } catch {}
    }
    return { ok: false, status: res.status };
  }
}

const singleton = new AppleCalDavClient();

module.exports = {
  client: singleton,
  AppleCalDavClient,
  buildVEventIcs,
  parseCalendarListXml,
  formatUtcIcs,
};
