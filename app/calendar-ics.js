/* ===========================================================================
 * ICS 订阅解析（Google / iCloud / 小米 / OPPO / 任意 .ics 地址）
 *
 * 目标：不再依赖 Outlook COM，任何一个平台导出的 iCalendar 都能读。
 * 只实现桌宠需要的子集：VEVENT + 时间 + 简化的 RRULE 展开。
 * 支持 http(s) URL，也支持本地 .ics 文件路径（file:// 或直接路径）。
 * =========================================================================== */

'use strict';

const fs = require('fs');
const https = require('https');
const http = require('http');

const CACHE_TTL_MS = 10 * 60 * 1000;
const FETCH_TIMEOUT_MS = 15000;
const MAX_BYTES = 4 * 1024 * 1024;
const cache = new Map(); // url -> { at, events }

function unescapeText(value) {
  return String(value || '')
    .replace(/\\n/gi, '\n')
    .replace(/\\N/g, '\n')
    .replace(/\\,/g, ',')
    .replace(/\\;/g, ';')
    .replace(/\\\\/g, '\\');
}

// 去掉折行：RFC 5545 用 CRLF + 空格/制表符续行
function unfold(text) {
  return String(text || '').replace(/\r?\n[ \t]/g, '');
}

function parseIcsDate(value, tzid) {
  const raw = String(value || '').trim();
  if (!raw) return null;
  const m = raw.match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/);
  if (!m) return null;
  const [, y, mo, d, h, mi, s, z] = m;
  const year = Number(y);
  const month = Number(mo) - 1;
  const day = Number(d);
  const hour = Number(h || 0);
  const minute = Number(mi || 0);
  const second = Number(s || 0);

  if (z) return new Date(Date.UTC(year, month, day, hour, minute, second));
  // 只有日期或带 TZID 的浮点时间：按本地时间解析（桌宠只显示，不做跨时区换算）
  return new Date(year, month, day, hour, minute, second, 0);
}

function parseDuration(value) {
  const m = String(value || '').match(/^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/);
  if (!m) return 0;
  const [, d, h, mi, s] = m;
  return ((Number(d || 0) * 24 + Number(h || 0)) * 60 + Number(mi || 0)) * 60000
    + Number(s || 0) * 1000;
}

function parseRRule(value) {
  const parts = {};
  for (const piece of String(value || '').split(';')) {
    const idx = piece.indexOf('=');
    if (idx <= 0) continue;
    parts[piece.slice(0, idx).toUpperCase()] = piece.slice(idx + 1);
  }
  if (!parts.FREQ) return null;
  const dayMap = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };
  const byDay = parts.BYDAY
    ? parts.BYDAY.split(',')
        .map((token) => {
          const m = token.trim().toUpperCase().match(/^([+-]?\d+)?(SU|MO|TU|WE|TH|FR|SA)$/);
          return m ? { nth: m[1] ? Number(m[1]) : 0, dow: dayMap[m[2]] } : null;
        })
        .filter(Boolean)
    : [];
  return {
    freq: parts.FREQ.toUpperCase(),
    interval: Math.max(1, Number(parts.INTERVAL || 1) || 1),
    count: parts.COUNT ? Math.max(1, Number(parts.COUNT)) : 0,
    until: parts.UNTIL ? parseIcsDate(parts.UNTIL) : null,
    byDay,
  };
}

function addDays(date, days) {
  const next = new Date(date.getTime());
  next.setDate(next.getDate() + days);
  return next;
}

function sameLocalDayKey(d) {
  return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate();
}

// 展开重复事件到 [from, to] 区间；支持日/周(含 BYDAY)/月/年、EXDATE 排除与老事件快进
function expandRecurring(event, rule, from, to, limit = 300) {
  const out = [];
  const duration = Math.max(0, (event.end - event.start));
  const exSet = new Set(Array.isArray(event.exdates) ? event.exdates.map(sameLocalDayKey) : []);
  let cursor = new Date(event.start.getTime());
  let totalSeen = 0;

  // 若无 COUNT 限制且原始开始时间远早于查询起点，先安全快进到 from 附近，避免几年前的每日/每周日程提前撞上限
  if (!rule.count && cursor.getTime() + duration < from.getTime()) {
    const gapMs = from.getTime() - cursor.getTime();
    const dayMs = 86400000;
    if (rule.freq === 'DAILY') {
      const stepDays = rule.interval;
      const jumps = Math.max(0, Math.floor((gapMs / dayMs - 2) / stepDays));
      if (jumps > 0) cursor = addDays(cursor, jumps * stepDays);
    } else if (rule.freq === 'WEEKLY') {
      const stepDays = 7 * rule.interval;
      const jumps = Math.max(0, Math.floor((gapMs / dayMs - 8) / stepDays));
      if (jumps > 0) cursor = addDays(cursor, jumps * stepDays);
    } else if (rule.freq === 'MONTHLY') {
      const approxMonths = Math.max(0, Math.floor((gapMs / (31 * dayMs) - 2) / rule.interval));
      if (approxMonths > 0) {
        const next = new Date(cursor.getTime());
        next.setMonth(next.getMonth() + approxMonths * rule.interval);
        cursor = next;
      }
    } else if (rule.freq === 'YEARLY') {
      const approxYears = Math.max(0, Math.floor((gapMs / (366 * dayMs) - 1) / rule.interval));
      if (approxYears > 0) {
        const next = new Date(cursor.getTime());
        next.setFullYear(next.getFullYear() + approxYears * rule.interval);
        cursor = next;
      }
    }
  }

  const pushIfMatch = (candStart) => {
    if (candStart < event.start) return false;
    if (rule.until && candStart > rule.until) return false;
    if (rule.count && totalSeen >= rule.count) return false;
    totalSeen += 1;
    if (exSet.has(sameLocalDayKey(candStart))) return true;
    const candEnd = new Date(candStart.getTime() + duration);
    const overlaps = duration === 0
      ? (candStart >= from && candStart <= to)
      : (candStart <= to && candEnd > from);
    if (overlaps) {
      out.push({
        subject: event.subject,
        start: new Date(candStart.getTime()),
        end: candEnd,
        allDay: Boolean(event.allDay),
        feed: event.feed,
        feedName: event.feedName,
      });
    }
    return true;
  };

  let guard = 0;
  const maxGuard = Math.max(limit * 8, 4000);
  while (cursor <= to && guard < maxGuard) {
    guard += 1;
    if (rule.until && cursor > rule.until) break;
    if (rule.count && totalSeen >= rule.count) break;

    if (rule.freq === 'WEEKLY' && Array.isArray(rule.byDay) && rule.byDay.length > 0) {
      // 按所在周的周日为起点遍历所有 BYDAY 星期
      const weekSun = addDays(cursor, -cursor.getDay());
      const dows = [...new Set(rule.byDay.map((b) => b.dow))].sort((a, b) => a - b);
      for (const dow of dows) {
        const cand = addDays(weekSun, dow);
        cand.setHours(event.start.getHours(), event.start.getMinutes(), event.start.getSeconds(), 0);
        if (cand < event.start) continue;
        if (cand > to) break;
        if (!pushIfMatch(cand)) break;
        if (out.length >= limit) break;
      }
      cursor = addDays(weekSun, 7 * rule.interval);
    } else {
      pushIfMatch(cursor);
      if (rule.freq === 'DAILY') {
        cursor = addDays(cursor, rule.interval);
      } else if (rule.freq === 'WEEKLY') {
        cursor = addDays(cursor, 7 * rule.interval);
      } else if (rule.freq === 'MONTHLY') {
        const next = new Date(cursor.getTime());
        next.setMonth(next.getMonth() + rule.interval);
        cursor = next;
      } else if (rule.freq === 'YEARLY') {
        const next = new Date(cursor.getTime());
        next.setFullYear(next.getFullYear() + rule.interval);
        cursor = next;
      } else {
        break;
      }
    }
    if (out.length >= limit) break;
  }
  return out;
}

function parseIcs(text, feed) {
  const lines = unfold(text).split(/\r?\n/);
  const events = [];
  let current = null;
  let inEvent = false;
  let inAlarm = false;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line === 'BEGIN:VEVENT') {
      inEvent = true;
      inAlarm = false;
      current = {
        subject: '',
        start: null,
        end: null,
        allDay: false,
        rrule: null,
        exdates: [],
        feed: feed && feed.url,
        feedName: feed && feed.name,
      };
      continue;
    }
    if (line === 'END:VEVENT') {
      if (current && current.start) {
        const start = current.start;
        const end = current.end || new Date(start.getTime() + (current.allDay ? 86400000 : 30 * 60000));
        if (current.rrule) {
          events.push({ ...current, start, end, recurring: current.rrule });
        } else {
          events.push({
            subject: current.subject,
            start,
            end,
            allDay: current.allDay,
            feed: current.feed,
            feedName: current.feedName,
            notes: current.notes || '',
            url: current.url || '',
            location: current.location || '',
          });
        }
      }
      inEvent = false;
      inAlarm = false;
      current = null;
      continue;
    }
    if (!inEvent || !current) continue;
    if (line === 'BEGIN:VALARM') { inAlarm = true; continue; }
    if (line === 'END:VALARM') { inAlarm = false; continue; }
    if (inAlarm) continue;

    const idx = line.indexOf(':');
    if (idx <= 0) continue;
    const left = line.slice(0, idx);
    const value = line.slice(idx + 1);
    const key = left.split(';')[0].toUpperCase();

    if (key === 'SUMMARY') {
      current.subject = unescapeText(value);
    } else if (key === 'DESCRIPTION') {
      current.notes = unescapeText(value);
    } else if (key === 'URL') {
      current.url = value.trim();
    } else if (key === 'LOCATION') {
      current.location = unescapeText(value);
    } else if (key === 'DTSTART') {
      const tz = (left.match(/TZID=([^;]+)/) || [])[1];
      if (/VALUE=DATE\b/i.test(left) || /^\d{8}$/.test(value.trim())) current.allDay = true;
      current.start = parseIcsDate(value, tz);
    } else if (key === 'DTEND') {
      const tz = (left.match(/TZID=([^;]+)/) || [])[1];
      current.end = parseIcsDate(value, tz);
    } else if (key === 'DURATION') {
      if (current.start) current.end = new Date(current.start.getTime() + parseDuration(value));
    } else if (key === 'RRULE') {
      current.rrule = parseRRule(value);
    } else if (key === 'EXDATE') {
      const tz = (left.match(/TZID=([^;]+)/) || [])[1];
      for (const piece of value.split(',')) {
        const dt = parseIcsDate(piece, tz);
        if (dt) current.exdates.push(dt);
      }
    }
  }

  return events;
}

function httpGet(url) {
  return new Promise((resolve, reject) => {
    const lib = url.startsWith('https:') ? https : http;
    const req = lib.get(url, { timeout: FETCH_TIMEOUT_MS, headers: { 'User-Agent': 'FishPet-Calendar/1.0' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        httpGet(new URL(res.headers.location, url).toString()).then(resolve, reject);
        return;
      }
      if (res.statusCode !== 200) {
        res.resume();
        reject(new Error('ics http ' + res.statusCode));
        return;
      }
      let size = 0;
      const chunks = [];
      res.on('data', (chunk) => {
        size += chunk.length;
        if (size > MAX_BYTES) {
          req.destroy(new Error('ics too large'));
          return;
        }
        chunks.push(chunk);
      });
      res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('ics timeout')));
    req.on('error', reject);
  });
}

// 兼容 Apple iCloud 公共日历复制出来的 webcal:// / webcals:// 协议
function normalizeFeedUrl(raw) {
  const s = String(raw || '').trim();
  if (/^webcals?:\/\//i.test(s)) return s.replace(/^webcals?:\/\//i, 'https://');
  return s;
}

async function readIcsText(url) {
  const target = normalizeFeedUrl(url);
  if (/^https?:/i.test(target)) return httpGet(target);
  const filePath = target.startsWith('file://') ? decodeURIComponent(target.slice(7)) : target;
  return fs.readFileSync(filePath, 'utf8');
}

async function fetchFeed(feed) {
  const url = String((feed && feed.url) || '').trim();
  if (!url) return [];
  const cached = cache.get(url);
  const now = Date.now();
  if (cached && now - cached.at < CACHE_TTL_MS) {
    return cached.events;
  }
  try {
    const text = await readIcsText(url);
    const events = parseIcs(text, feed);
    cache.set(url, { at: now, events });
    return events;
  } catch (error) {
    if (cached) return cached.events;
    cache.set(url, { at: now, events: [] });
    throw error;
  }
}

// 汇总所有订阅源在 [from, to] 内的事件（含重复展开），按时间排序
async function readRange(feeds, from, to) {
  const list = Array.isArray(feeds)
    ? feeds.filter((f) => f && f.enabled !== false && f.url)
    : [];
  const collected = [];
  for (const feed of list) {
    try {
      const events = await fetchFeed(feed);
      for (const event of events) {
        if (event.recurring) {
          collected.push(...expandRecurring(event, event.recurring, from, to));
        } else if (event.start <= to && (event.end > from || event.start >= from)) {
          collected.push(event);
        }
      }
    } catch (error) {
      // 单个源失败不影响其他源
    }
  }
  collected.sort((a, b) => a.start - b.start);
  return collected;
}

function clearCache() {
  cache.clear();
}

module.exports = {
  readRange,
  parseIcs,
  expandRecurring,
  clearCache,
};
