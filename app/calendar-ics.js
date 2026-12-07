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
  return {
    freq: parts.FREQ.toUpperCase(),
    interval: Math.max(1, Number(parts.INTERVAL || 1) || 1),
    count: parts.COUNT ? Math.max(1, Number(parts.COUNT)) : 0,
    until: parts.UNTIL ? parseIcsDate(parts.UNTIL) : null,
  };
}

function addDays(date, days) {
  const next = new Date(date.getTime());
  next.setDate(next.getDate() + days);
  return next;
}

// 展开重复事件到 [from, to] 区间；只覆盖常见的日/周/月/年
function expandRecurring(event, rule, from, to, limit = 300) {
  const out = [];
  const duration = Math.max(0, (event.end - event.start));
  let cursor = new Date(event.start.getTime());
  let produced = 0;
  let guard = 0;

  while (cursor < to && guard < limit * 4) {
    guard += 1;
    if (rule.until && cursor > rule.until) break;
    if (rule.count && produced >= rule.count) break;

    const start = new Date(cursor.getTime());
    if (start <= to && new Date(start.getTime() + duration) >= from) {
      out.push({
        subject: event.subject,
        start: new Date(start.getTime()),
        end: new Date(start.getTime() + duration),
        feed: event.feed,
        feedName: event.feedName,
      });
      produced += 1;
    }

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
    if (out.length > limit) break;
  }
  return out;
}

function parseIcs(text, feed) {
  const lines = unfold(text).split(/\r?\n/);
  const events = [];
  let current = null;
  let inEvent = false;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line === 'BEGIN:VEVENT') {
      inEvent = true;
      current = {
        subject: '',
        start: null,
        end: null,
        rrule: null,
        feed: feed && feed.url,
        feedName: feed && feed.name,
      };
      continue;
    }
    if (line === 'END:VEVENT') {
      if (current && current.start) {
        const start = current.start;
        const end = current.end || new Date(start.getTime() + 30 * 60000);
        if (current.rrule) {
          events.push({ ...current, start, end, recurring: current.rrule });
        } else {
          events.push({
            subject: current.subject,
            start,
            end,
            feed: current.feed,
            feedName: current.feedName,
          });
        }
      }
      inEvent = false;
      current = null;
      continue;
    }
    if (!inEvent || !current) continue;

    const idx = line.indexOf(':');
    if (idx <= 0) continue;
    const left = line.slice(0, idx);
    const value = line.slice(idx + 1);
    const key = left.split(';')[0].toUpperCase();

    if (key === 'SUMMARY') {
      current.subject = unescapeText(value);
    } else if (key === 'DTSTART') {
      const tz = (left.match(/TZID=([^;]+)/) || [])[1];
      current.start = parseIcsDate(value, tz);
    } else if (key === 'DTEND') {
      const tz = (left.match(/TZID=([^;]+)/) || [])[1];
      current.end = parseIcsDate(value, tz);
    } else if (key === 'DURATION') {
      if (current.start) current.end = new Date(current.start.getTime() + parseDuration(value));
    } else if (key === 'RRULE') {
      current.rrule = parseRRule(value);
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
        } else if (event.end >= from && event.start <= to) {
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
  clearCache,
};
