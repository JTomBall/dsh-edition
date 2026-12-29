'use strict';

/**
 * 大肥鱼 · 二游更新 / 卡池 / 深渊日历 & 倒计时提醒模块
 * - 支持多款二游官方公告免登录直抓 + 锚点/周期推算（覆盖今日前后共 6 个月）
 * - 支持游戏多选、按需区服切换（三服同步游戏自动合并，国服限定游戏直抓国服）
 * - 预留未来新游标准 Adapter 接口（白银之城、无限大等）
 * - 内置独立语音播报提醒开关与自然口语播报文案生成
 */

const fs = require('fs');
const path = require('path');

const DAY_MS = 86400000;
const FETCH_TIMEOUT_MS = 9000;
const CACHE_TTL_MS = 2 * 60 * 60 * 1000; // 2 小时自动刷新间隔

// ── 用户本机时区自动检测 & 源服务器时区 → 本机时区统一换算 ──
function getUserTimeZoneInfo() {
  const offsetMin = -new Date().getTimezoneOffset(); // 日本 +540 (UTC+9), 中国 +480 (UTC+8)
  const tzName = (() => {
    try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch { return ''; }
  })();
  const sign = offsetMin >= 0 ? '+' : '-';
  const abs = Math.abs(offsetMin);
  const hh = Math.floor(abs / 60);
  const mm = abs % 60;
  const utcTag = mm ? `UTC${sign}${hh}:${String(mm).padStart(2, '0')}` : `UTC${sign}${hh}`;
  const shortTz = offsetMin === 540 ? 'JST' : (offsetMin === 480 ? 'UTC+8' : utcTag);
  let label = utcTag;
  if (/Tokyo|Osaka|Sapporo/i.test(tzName) || offsetMin === 540) label = '日本时间 JST (UTC+9)';
  else if (/Shanghai|Chongqing|Beijing|Hong_Kong|Taipei|Singapore/i.test(tzName) || offsetMin === 480) label = '北京时间 (UTC+8)';
  else if (tzName) label = `${tzName} (${utcTag})`;
  return { offsetMin, tzName, utcTag, shortTz, label };
}

function formatLocalHHMM(dt) {
  return `${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}`;
}

// 将源服务器时区（sourceOffsetHours，如 +8 国服/繁中、+9 日韩服）的日期时间转换为用户本机 Date
function parseZonedDateTime(y, mo, d, hh = 0, mi = 0, sourceOffsetHours = 8) {
  const utcMs = Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(hh) - Number(sourceOffsetHours), Number(mi), 0);
  return new Date(utcMs);
}

// 将源服务器时间段（如 2026-12-09 11:00–17:00 UTC+9）转换为用户本机的起止 Date 与本地时段文本
function convertServerWindow(y, mo, d, startHHMM, endHHMM, sourceOffsetHours = 8) {
  const [sh, sm] = String(startHHMM || '00:00').split(':').map(Number);
  const startDt = parseZonedDateTime(y, mo, d, sh || 0, sm || 0, sourceOffsetHours);
  let endDt = null;
  if (endHHMM) {
    const [eh, em] = String(endHHMM).split(':').map(Number);
    const cross = (eh * 60 + (em || 0)) < ((sh || 0) * 60 + (sm || 0));
    endDt = parseZonedDateTime(Number(y), Number(mo), Number(d) + (cross ? 1 : 0), eh || 0, em || 0, sourceOffsetHours);
  }
  const { shortTz } = getUserTimeZoneInfo();
  const sameLocalDay = endDt && formatDate(startDt) === formatDate(endDt);
  const localRange = endDt
    ? `${formatLocalHHMM(startDt)}–${sameLocalDay ? '' : '次日'}${formatLocalHHMM(endDt)} ${shortTz}`
    : `${formatLocalHHMM(startDt)} ${shortTz}`;
  return { startDt, endDt, localRange };
}

// ── 日期辅助（统一本地自然日 YYYY-MM-DD） ──
function toLocalMidnight(d) {
  const dt = d ? new Date(d) : new Date();
  return new Date(dt.getFullYear(), dt.getMonth(), dt.getDate());
}

function formatDate(d) {
  const dt = toLocalMidnight(d);
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, '0');
  const day = String(dt.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function parseDateStr(str) {
  if (!str) return null;
  const m = String(str).match(/(\d{4})[-/年](\d{1,2})[-/月](\d{1,2})/);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (!Number.isFinite(y) || mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  const dt = new Date(y, mo - 1, d);
  if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d) return null;
  return dt;
}

function addDays(d, days) {
  const dt = toLocalMidnight(d);
  dt.setDate(dt.getDate() + days);
  return dt;
}

function diffDays(a, b) {
  const da = toLocalMidnight(a).getTime();
  const db = toLocalMidnight(b).getTime();
  return Math.round((da - db) / DAY_MS);
}

function getWindowBounds(today) {
  const base = toLocalMidnight(today);
  // 今日前后共 6 个月：往前 3 个月初 ~ 往后 3 个月末
  const minDate = new Date(base.getFullYear(), base.getMonth() - 3, 1);
  const maxDate = new Date(base.getFullYear(), base.getMonth() + 4, 0);
  return {
    today: base,
    minDate,
    maxDate,
    minStr: formatDate(minDate),
    maxStr: formatDate(maxDate),
    minMonth: `${minDate.getFullYear()}-${String(minDate.getMonth() + 1).padStart(2, '0')}`,
    maxMonth: `${maxDate.getFullYear()}-${String(maxDate.getMonth() + 1).padStart(2, '0')}`,
  };
}

function stripHtml(html) {
  return String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{2,}/g, '\n')
    .trim();
}

async function fetchText(url, opts = {}) {
  const headers = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36',
    ...(opts.headers || {}),
  };
  const res = await fetch(url, {
    method: opts.method || 'GET',
    headers,
    body: opts.body,
    signal: AbortSignal.timeout(opts.timeout || FETCH_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.text();
}

async function fetchJson(url, opts = {}) {
  const text = await fetchText(url, opts);
  return JSON.parse(text);
}

// ── 事件标准化构造 ──
// category: 'version' | 'banner' | 'preview' | 'endgame' | 'maint' | 'event'
function makeEvent(gameId, region, { title, date, endDate = null, category = 'event', estimated = false, source = 'live', url = '' }) {
  const dt = date instanceof Date ? date : parseDateStr(date);
  if (!dt) return null;
  const dateStr = formatDate(dt);
  const endStr = endDate ? formatDate(endDate instanceof Date ? endDate : parseDateStr(endDate)) : null;
  return {
    id: `${gameId}:${region}:${dateStr}:${category}:${String(title).slice(0, 24)}`,
    gameId,
    region,
    title: String(title || '').trim(),
    date: dateStr,
    endDate: endStr && endStr !== dateStr ? endStr : null,
    category,
    estimated: !!estimated,
    source,
    url: url || '',
  };
}

// 周期滚动生成器（覆盖整个 6 个月窗口）
function generatePeriodicSeries(gameId, region, { title, baseDate, intervalDays, category = 'endgame', bounds }) {
  const out = [];
  const start = parseDateStr(baseDate);
  if (!start) return out;
  const minT = bounds.minDate.getTime();
  const maxT = bounds.maxDate.getTime();
  let cur = start;
  // 若锚点在窗口左侧，跳到窗口起点附近
  if (cur.getTime() < minT) {
    const steps = Math.floor((minT - cur.getTime()) / (intervalDays * DAY_MS));
    cur = addDays(cur, steps * intervalDays);
  }
  // 若锚点在窗口右侧，往回推
  while (cur.getTime() - intervalDays * DAY_MS >= minT) {
    cur = addDays(cur, -intervalDays);
  }
  while (cur.getTime() <= maxT) {
    if (cur.getTime() >= minT) {
      const ev = makeEvent(gameId, region, { title, date: cur, category, estimated: false, source: 'periodic' });
      if (ev) out.push(ev);
    }
    cur = addDays(cur, intervalDays);
  }
  return out;
}

// 每月固定日期生成器（如每月 1 日 / 16 日深眠域）
function generateMonthlySeries(gameId, region, { title, daysOfMonth, category = 'endgame', bounds }) {
  const out = [];
  const cur = new Date(bounds.minDate.getFullYear(), bounds.minDate.getMonth(), 1);
  while (cur <= bounds.maxDate) {
    for (const day of daysOfMonth) {
      const dt = new Date(cur.getFullYear(), cur.getMonth(), day);
      if (dt >= bounds.minDate && dt <= bounds.maxDate) {
        const ev = makeEvent(gameId, region, { title, date: dt, category, estimated: false, source: 'periodic' });
        if (ev) out.push(ev);
      }
    }
    cur.setMonth(cur.getMonth() + 1);
  }
  return out;
}

// 统一版本推算器（借鉴 hoyo-calendar predict.py，但支持往后推满整个 6 个月窗口！）
function predictVersionsForGame(gameId, region, events, bounds, opts = {}) {
  const cycleDays = opts.cycleDays || 42;
  const previewBefore = opts.previewBefore != null ? opts.previewBefore : 12;
  const secondHalfOffset = opts.secondHalfOffset != null ? opts.secondHalfOffset : 21;
  const addSecondHalf = opts.addSecondHalf !== false;
  const addPreview = opts.addPreview !== false;

  const versions = events.filter((e) => e.category === 'version' && !e.estimated);
  if (!versions.length) return [];

  // 找到最新的真实版本作为锚点
  versions.sort((a, b) => (a.date < b.date ? 1 : -1));
  const latest = versions[0];
  let anchorDate = parseDateStr(latest.date);
  if (!anchorDate) return [];

  const verMatch = latest.title.match(/(\d+)\.(\d+)/);
  let curMaj = verMatch ? Number(verMatch[1]) : null;
  let curMin = verMatch ? Number(verMatch[2]) : null;

  const realPreviews = events.filter((e) => e.category === 'preview' && !e.estimated);
  const realBanners = events.filter((e) => e.category === 'banner' && !e.estimated);
  const hasNear = (list, dt, tol = 8) => list.some((x) => Math.abs(diffDays(x.date, dt)) <= tol);

  const predicted = [];
  // 先补当前最新已知版本若还在未来时的前瞻
  if (addPreview && anchorDate >= bounds.today) {
    const pDt = addDays(anchorDate, -previewBefore);
    if (pDt >= bounds.minDate && pDt <= bounds.maxDate && !hasNear(realPreviews, pDt, 10)) {
      const lbl = curMaj != null ? `${curMaj}.${curMin}版本前瞻` : '版本前瞻';
      predicted.push(makeEvent(gameId, region, { title: `${lbl}（预估）`, date: pDt, category: 'preview', estimated: true, source: 'predict' }));
    }
  }

  // 连续往后推直到覆盖 maxDate（3个月后，通常推 2~3 个版本）
  let step = 0;
  let nextDate = addDays(anchorDate, cycleDays);
  while (nextDate <= bounds.maxDate && step < 5) {
    step += 1;
    let verLabel = '下个版本';
    if (curMaj != null && curMin != null) {
      if (curMin + step <= 7) {
        verLabel = `${curMaj}.${curMin + step}版本`;
      } else {
        verLabel = step === 1 ? '新大版本' : `后续版本`;
      }
    }
    if (addPreview) {
      const pDt = addDays(nextDate, -previewBefore);
      if (pDt >= bounds.minDate && pDt <= bounds.maxDate && !hasNear(realPreviews, pDt, 10)) {
        predicted.push(makeEvent(gameId, region, { title: `${verLabel}前瞻（预估）`, date: pDt, category: 'preview', estimated: true, source: 'predict' }));
      }
    }
    predicted.push(makeEvent(gameId, region, { title: `${verLabel}更新（预估）`, date: nextDate, category: 'version', estimated: true, source: 'predict' }));

    if (addSecondHalf && secondHalfOffset > 0) {
      const shDt = addDays(nextDate, secondHalfOffset);
      if (shDt <= bounds.maxDate && !hasNear(realBanners, shDt, 4)) {
        predicted.push(makeEvent(gameId, region, { title: `${verLabel} 下半卡池（预估）`, date: shDt, category: 'banner', estimated: true, source: 'predict' }));
      }
    }
    nextDate = addDays(nextDate, cycleDays);
  }
  return predicted.filter(Boolean);
}

// ── 各游戏官方适配器 ──

// 1. 原神（全球同步）
async function fetchGenshin(region, bounds) {
  const url = 'https://sg-public-api-static.hoyoverse.com/content_v2_user/app/a1b1f9d3315447cc/getContentList';
  const out = [];
  const [annRes, newsRes] = await Promise.allSettled([
    fetchJson(`${url}?iAppId=32&iChanId=397&iPageSize=8&iPage=1&sLangKey=zh-tw`),
    fetchJson(`${url}?iAppId=32&iChanId=396&iPageSize=18&iPage=1&sLangKey=zh-tw`),
  ]);

  if (annRes.status === 'fulfilled') {
    const posts = (annRes.value && annRes.value.data && annRes.value.data.list) || [];
    for (const post of posts) {
      const rawTitle = post.sTitle || '';
      const rawContent = post.sContent || '';
      if (!rawTitle || !rawContent) continue;
      const text = stripHtml(rawContent);
      const cleanTitle = rawTitle.split('更')[0].trim();
      let verDate = null;

      const verMatch = text.match(/〓更新時間〓\s*(\d{4})\/(\d{1,2})\/(\d{1,2})(?:\s*(\d{1,2}:\d{2}))?/);
      if (verMatch) {
        const startHHMM = verMatch[4] || '06:00';
        const [sh, sm] = startHHMM.split(':').map(Number);
        const endHHMM = `${String((sh + 5) % 24).padStart(2, '0')}:${String(sm || 0).padStart(2, '0')}`;
        const conv = convertServerWindow(verMatch[1], verMatch[2], verMatch[3], startHHMM, endHHMM, 8);
        verDate = conv.startDt;
        if (verDate) {
          out.push(makeEvent('genshin', region, { title: `${cleanTitle} 更新（${conv.localRange}）`, date: verDate, category: 'version', source: 'live' }));
          out.push(makeEvent('genshin', region, { title: `${cleanTitle} 下半卡池`, date: addDays(verDate, 20), category: 'banner', source: 'live' }));
        }
      }
      const scheds = [
        ['幻想真境剧诗 更新', /幻想真境劇詩將於(?:(\d{4})年)?(\d{1,2})月(\d{1,2})日/g],
        ['深境螺旋 更新', /深境螺旋將於(?:(\d{4})年)?(\d{1,2})月(\d{1,2})日/g],
      ];
      for (const [label, re] of scheds) {
        for (const m of text.matchAll(re)) {
          const mo = Number(m[2]);
          const dy = Number(m[3]);
          let yr = m[1] ? Number(m[1]) : (verDate ? verDate.getFullYear() + (mo < verDate.getMonth() + 1 ? 1 : 0) : null);
          if (!yr) continue;
          out.push(makeEvent('genshin', region, { title: label, date: new Date(yr, mo - 1, dy), category: 'endgame', source: 'live' }));
        }
      }
    }
  }

  if (newsRes.status === 'fulfilled') {
    const posts = (newsRes.value && newsRes.value.data && newsRes.value.data.list) || [];
    for (const post of posts) {
      const tm = (post.sTitle || '').match(/(.+?)版本特別節目預告/);
      if (!tm) continue;
      const dm = stripHtml(post.sContent || '').match(/將於(\d{4})\/(\d{1,2})\/(\d{1,2})(?:\s*(\d{1,2}:\d{2}))?/);
      if (!dm) continue;
      const conv = dm[4]
        ? convertServerWindow(dm[1], dm[2], dm[3], dm[4], null, 8)
        : { startDt: parseZonedDateTime(dm[1], dm[2], dm[3], 20, 0, 8), localRange: '' };
      out.push(makeEvent('genshin', region, {
        title: `${tm[1].trim()}版本前瞻${conv.localRange ? `（${conv.localRange}）` : ''}`,
        date: conv.startDt,
        category: 'preview',
        source: 'live',
      }));
    }
  }

  // 补齐 6 个月内每月 1 日幻想真境剧诗 & 每月 16 日深境螺旋（去重已有真实公告）
  const existingKeys = new Set(out.filter(Boolean).map((e) => `${e.date}:${e.title}`));
  for (const extra of [
    ...generateMonthlySeries('genshin', region, { title: '幻想真境剧诗 更新', daysOfMonth: [1], category: 'endgame', bounds }),
    ...generateMonthlySeries('genshin', region, { title: '深境螺旋 更新', daysOfMonth: [16], category: 'endgame', bounds }),
  ]) {
    if (!existingKeys.has(`${extra.date}:${extra.title}`)) out.push(extra);
  }

  out.push(...predictVersionsForGame('genshin', region, out.filter(Boolean), bounds, { cycleDays: 42, secondHalfOffset: 20, previewBefore: 12 }));
  return out.filter(Boolean);
}

// 2. 崩坏：星穹铁道（全球同步）
async function fetchStarRail(region, bounds) {
  const url = 'https://sg-public-api-static.hoyoverse.com/content_v2_user/app/113fe6d3b4514cdd/getContentList';
  const out = [];
  const [annRes, newsRes] = await Promise.allSettled([
    fetchJson(`${url}?iPageSize=20&sLangKey=zh-tw&isPreview=0&iChanId=250&iPage=1`),
    fetchJson(`${url}?iPageSize=30&sLangKey=zh-tw&isPreview=0&iChanId=248&iPage=1`),
  ]);

  if (annRes.status === 'fulfilled') {
    const posts = (annRes.value && annRes.value.data && annRes.value.data.list) || [];
    let count = 0;
    for (const post of posts) {
      const rawTitle = post.sTitle || '';
      if (!rawTitle.includes('版本更新說明')) continue;
      if (++count > 4) break;
      const text = stripHtml(post.sContent || '');
      const cleanTitle = rawTitle.replace(/說明/g, '').trim();
      const vm = text.match(/■更新時間\s*(\d{4})\/(\d{1,2})\/(\d{1,2})(?:\s*(\d{1,2}:\d{2}))?/);
      let verDate = null;
      if (vm) {
        const sH = vm[4] || '06:00';
        const [sh, sm] = sH.split(':').map(Number);
        const eH = `${String((sh + 5) % 24).padStart(2, '0')}:${String(sm || 0).padStart(2, '0')}`;
        const conv = convertServerWindow(vm[1], vm[2], vm[3], sH, eH, 8);
        verDate = conv.startDt;
        out.push(makeEvent('starrail', region, { title: `${cleanTitle}（${conv.localRange}）`, date: verDate, category: 'version', source: 'live' }));
        out.push(makeEvent('starrail', region, { title: `${cleanTitle.replace(/更新/g, '').trim()} 下半卡池`, date: addDays(verDate, 20), category: 'banner', source: 'live' }));
      }
      const lines = text.split('\n').map((s) => s.trim()).filter(Boolean);
      const seen = new Set();
      for (let i = 0; i < lines.length - 1; i++) {
        const name = lines[i];
        const period = lines[i + 1];
        if (!/^(?:虛構敘事|混沌回憶|末日幻影)[•·][^\s」』，。、]+$/.test(name) || seen.has(name)) continue;
        const sm = period.match(/^(\d{4}\/\d{1,2}\/\d{1,2})/);
        const dt = sm ? parseDateStr(sm[1]) : (period.includes('版本更新後') ? verDate : null);
        if (!dt) continue;
        seen.add(name);
        out.push(makeEvent('starrail', region, { title: name.replace('虛構敘事', '虚构叙事').replace('混沌回憶', '混沌回忆'), date: dt, category: 'endgame', source: 'live' }));
      }
    }
  }

  if (newsRes.status === 'fulfilled') {
    const posts = (newsRes.value && newsRes.value.data && newsRes.value.data.list) || [];
    for (const post of posts) {
      const m = (post.sTitle || '').match(/(\d+\.\d+)版本預告/);
      if (!m) continue;
      const dt = parseDateStr((post.dtStartTime || '').slice(0, 10));
      if (!dt) continue;
      out.push(makeEvent('starrail', region, { title: `${m[1]}版本前瞻`, date: dt, category: 'preview', source: 'live' }));
    }
  }

  out.push(...predictVersionsForGame('starrail', region, out.filter(Boolean), bounds, { cycleDays: 42, secondHalfOffset: 20, previewBefore: 12 }));
  return out.filter(Boolean);
}

// 3. 绝区零（全球同步）
async function fetchZZZ(region, bounds) {
  const url = 'https://sg-public-api-static.hoyoverse.com/content_v2_user/app/3e9196a4b9274bd7/getContentList?iPageSize=50&iPage=1&sLangKey=zh-tw&iChanId=288';
  const out = [];
  let foundVersion = false;
  try {
    const data = await fetchJson(url);
    const posts = (data && data.data && data.data.list) || [];
    for (const post of posts) {
      const title = post.sTitle || '';
      const dtStr = (post.dtStartTime || '').slice(0, 10);
      const dt = parseDateStr(dtStr);
      if (!dt) continue;
      const prevM = title.match(/(\d+\.\d+)版本[^|｜]*前瞻特別節目/);
      if (prevM) {
        const zzzMaintRange = convertServerWindow(dt.getFullYear(), dt.getMonth() + 1, dt.getDate(), '06:00', '11:00', 8).localRange;
        out.push(makeEvent('zzz', region, { title: `${prevM[1]}版本前瞻`, date: dt, category: 'preview', source: 'live' }));
        // 绝区零前瞻直播在周五，版本固定在 12 天后周三 06:00–11:00 UTC+8 更新
        const estVerDt = addDays(dt, 12);
        out.push(makeEvent('zzz', region, { title: `${prevM[1]}版本更新（${zzzMaintRange}）`, date: estVerDt, category: 'version', source: 'live' }));
        out.push(makeEvent('zzz', region, { title: `${prevM[1]}版本 下半卡池`, date: addDays(estVerDt, 21), category: 'banner', source: 'live' }));
        foundVersion = true;
      }
    }
  } catch {}

  if (!foundVersion) {
    // 兜底锚点：3.4 版本 2026-12-02
    const vDt = parseDateStr('2026-12-02');
    out.push(makeEvent('zzz', region, { title: '3.4版本更新', date: vDt, category: 'version', source: 'anchor' }));
    out.push(makeEvent('zzz', region, { title: '3.4版本 下半卡池', date: addDays(vDt, 21), category: 'banner', source: 'anchor' }));
  }

  // 式舆防卫战（每14天周五更新）& 危局强袭战（交替每14天）
  out.push(...generatePeriodicSeries('zzz', region, { title: '式舆防卫战 更新', baseDate: '2026-11-20', intervalDays: 14, category: 'endgame', bounds }));
  out.push(...generatePeriodicSeries('zzz', region, { title: '危局强袭战 更新', baseDate: '2026-11-27', intervalDays: 14, category: 'endgame', bounds }));
  out.push(...predictVersionsForGame('zzz', region, out.filter(Boolean), bounds, { cycleDays: 42, secondHalfOffset: 21, previewBefore: 12 }));
  return out.filter(Boolean);
}

// 4. 鸣潮（全球同步 — 库洛海外繁中 CDN 极快且与国服精确到小时完全一致）
async function fetchWuWa(region, bounds) {
  const base = 'https://hw-media-cdn-mingchao.kurogame.com/akiwebsite/website2.0/json/G152/zh-tw';
  const out = [];
  try {
    const posts = await fetchJson(`${base}/ArticleMenu.json`, { headers: { Referer: 'https://mingchao.kurogame.com/' } });
    if (Array.isArray(posts)) {
      const verPosts = posts
        .filter((p) => /\d+\.\d+/.test(p.articleTitle || '') && /更新(?:維護|维护)(?:預告|预告)/.test(p.articleTitle || ''))
        .sort((a, b) => {
          const ma = (a.articleTitle || '').match(/(\d+)\.(\d+)/);
          const mb = (b.articleTitle || '').match(/(\d+)\.(\d+)/);
          const va = ma ? Number(ma[1]) * 100 + Number(ma[2]) : 0;
          const vb = mb ? Number(mb[1]) * 100 + Number(mb[2]) : 0;
          return vb - va;
        })
        .slice(0, 5);

      const details = await Promise.allSettled(
        verPosts.map((p) => fetchJson(`${base}/article/${p.articleId}.json`, { headers: { Referer: 'https://mingchao.kurogame.com/' } }))
      );
      for (let i = 0; i < verPosts.length; i++) {
        if (details[i].status !== 'fulfilled') continue;
        const p = verPosts[i];
        const text = stripHtml(details[i].value && details[i].value.articleContent);
        const m = text.match(/✦?更新(?:維護|维护)(?:時間|时间)：?\s*(\d{4})年(\d{1,2})月(\d{1,2})日(?:\s*(\d{1,2}:\d{2})\s*[~～-]\s*(?:\d{4}年\d{1,2}月\d{1,2}日\s*)?(\d{1,2}:\d{2}))?/);
        if (!m) continue;
        const conv = m[4]
          ? convertServerWindow(m[1], m[2], m[3], m[4], m[5] || null, 8)
          : { startDt: parseZonedDateTime(m[1], m[2], m[3], 4, 0, 8), localRange: '' };
        const dt = conv.startDt;
        if (!dt) continue;
        const cleanTitle = (p.articleTitle || '').split('更')[0].split('》').pop().trim();
        out.push(makeEvent('wuwa', region, { title: `${cleanTitle} 更新${conv.localRange ? `（${conv.localRange}）` : ''}`, date: dt, category: 'version', source: 'live' }));
        out.push(makeEvent('wuwa', region, { title: `${cleanTitle.replace(/版本/g, '').trim()}版本 下半卡池`, date: addDays(dt, 21), category: 'banner', source: 'live' }));
      }

      // 前瞻直播
      const prevPosts = posts
        .filter((p) => /版本前瞻\s*\|\s*(\d+\.\d+)版本/.test(p.articleTitle || ''))
        .sort((a, b) => String(b.startTime || '').localeCompare(String(a.startTime || '')))
        .slice(0, 3);
      for (const p of prevPosts) {
        const pm = (p.articleTitle || '').match(/(\d+\.\d+)版本/);
        const dt = parseDateStr((p.startTime || '').slice(0, 10));
        if (pm && dt) {
          out.push(makeEvent('wuwa', region, { title: `${pm[1]}版本前瞻`, date: dt, category: 'preview', source: 'live' }));
        }
      }
    }
  } catch {}

  out.push(...generatePeriodicSeries('wuwa', region, { title: '逆境深塔 更新', baseDate: '2025-02-03', intervalDays: 28, category: 'endgame', bounds }));
  out.push(...generatePeriodicSeries('wuwa', region, { title: '冥歌海墟 更新', baseDate: '2025-02-17', intervalDays: 28, category: 'endgame', bounds }));
  out.push(...predictVersionsForGame('wuwa', region, out.filter(Boolean), bounds, { cycleDays: 42, secondHalfOffset: 21, previewBefore: 12 }));
  return out.filter(Boolean);
}

// 5. 星布谷地 Petit Planet（全球同步，2026-12-04 刚 1.0 公测）
async function fetchPetitPlanet(region, bounds) {
  const out = [];
  const launch = parseDateStr('2026-12-04');
  out.push(makeEvent('petitplanet', region, { title: '1.0版本 全球公测 & S1沐雪季开启', date: launch, category: 'version', source: 'anchor' }));
  out.push(...predictVersionsForGame('petitplanet', region, out, bounds, { cycleDays: 42, addSecondHalf: false, previewBefore: 10 }));
  return out.filter(Boolean);
}

// 6. 崩坏3（仅国服！国服快 1 个版本，锚定国服 9.2 版本）
async function fetchHI3CN(region, bounds) {
  const out = [];
  // 国服 9.2「天外孑行」2026-11-26 锚点（崩3大版本通常 6 周 / 42 天，周四更新）
  const anchor = parseDateStr('2026-11-26');
  out.push(makeEvent('hi3', region, { title: '9.2版本「天外孑行」更新', date: anchor, category: 'version', source: 'anchor' }));
  out.push(...predictVersionsForGame('hi3', region, out, bounds, { cycleDays: 42, addSecondHalf: false, previewBefore: 12 }));
  return out.filter(Boolean);
}

// 7. 异环 NTE（仅国服！直抓完美世界国服 yh.wanmei.com 公告 + 国服 1.5 锚点 2026-11-05）
async function fetchNteCN(region, bounds) {
  const out = [];
  try {
    const html = await fetchText('https://yh.wanmei.com/news/gamebroad/index.html');
    const links = [...html.matchAll(/<a[^>]+href="([^"]*\/202\d\d+\/\d+\.html)"[^>]*>([\s\S]*?)<\/a>/gi)].slice(0, 12);
    for (const m of links) {
      const text = stripHtml(m[2]);
      if (!/维护|更新|版本|卡池|前瞻/.test(text)) continue;
      const dm = text.match(/(202\d-\d{2}-\d{2})/);
      const firstLine = text.split(/[\r\n]+/).map((s) => s.trim()).filter(Boolean)[0] || text;
      const titleClean = firstLine.replace(/202\d-\d{2}-\d{2}.*$/, '').trim().slice(0, 48);
      // 优先解析标题里具体的「X月X日」维护日
      const md = titleClean.match(/(\d{1,2})月(\d{1,2})日/);
      let dt = dm ? parseDateStr(dm[1]) : null;
      if (md && dt) {
        const mo = Number(md[1]);
        const dy = Number(md[2]);
        const yr = dt.getFullYear() + (mo < dt.getMonth() + 1 - 6 ? 1 : 0);
        dt = new Date(yr, mo - 1, dy);
      }
      if (!dt) continue;
      const isVer = /\d+\.\d+版本/.test(titleClean);
      const isMaint = /停服维护|更新公告/.test(titleClean);
      out.push(makeEvent('nte', region, {
        title: titleClean.replace(/^《异环》/, '').trim(),
        date: dt,
        category: isVer ? 'version' : (isMaint ? 'maint' : 'event'),
        source: 'live',
        url: m[1].startsWith('http') ? m[1] : `https://yh.wanmei.com${m[1]}`,
      }));
    }
  } catch {}

  // 国服 1.5「致电，空想迷数」上线锚点：2026-11-05（比台服 11-11 早 6 天）
  if (!out.some((e) => e.category === 'version')) {
    const v15 = parseDateStr('2026-11-05');
    out.push(makeEvent('nte', region, { title: '1.5版本「致电，空想迷数」更新', date: v15, category: 'version', source: 'anchor' }));
    out.push(makeEvent('nte', region, { title: '1.5版本 下半卡池「EXE」', date: addDays(v15, 21), category: 'banner', source: 'anchor' }));
  }

  out.push(...generatePeriodicSeries('nte', region, { title: '轨外之境 更新', baseDate: '2026-05-07', intervalDays: 14, category: 'endgame', bounds }));
  out.push(...predictVersionsForGame('nte', region, out.filter(Boolean), bounds, { cycleDays: 42, secondHalfOffset: 21, previewBefore: 12 }));
  return out.filter(Boolean);
}

// 8. 明日方舟（仅国服！鹰角官方游戏内公告 JSON）
async function fetchArknightsCN(region, bounds) {
  const out = [];
  try {
    const data = await fetchJson('https://ak-webview.hypergryph.com/api/game/bulletinList?target=Android');
    const list = (data && data.data && data.data.list) || [];
    for (const item of list) {
      const title = String(item.title || '').replace(/\\n|\n/g, ' ').replace(/\s+/g, ' ').trim();
      if (!title) continue;
      // 过滤衍生品/周边/封号/纯网页应援/购物车等非游戏内排期杂项
      if (/衍生品|周边|外挂|封禁|账号安全|概率公示|支付中心|购物车|战绩查询|创作征集|创作者应援/.test(title)) continue;
      let dt = parseDateStr(item.displayTime);
      if (!dt) continue;
      // 若标题自带明确「M月D日 HH:MM」日期（国服 UTC+8），换算为用户本机时区
      const md = title.match(/(\d{1,2})月(\d{1,2})日(?:\s*(\d{1,2}:\d{2})(?:\s*[~～-]\s*(\d{1,2}:\d{2}))?)?/);
      let timeTag = '';
      if (md) {
        const mo = Number(md[1]);
        const dy = Number(md[2]);
        const yr = dt.getFullYear() + (mo < dt.getMonth() + 1 - 6 ? 1 : 0);
        if (md[3]) {
          const conv = convertServerWindow(yr, mo, dy, md[3], md[4] || null, 8);
          dt = conv.startDt;
          timeTag = `（${conv.localRange}）`;
        } else {
          dt = new Date(yr, mo - 1, dy);
        }
      }
      let category = 'event';
      if (/闪断更新|停机维护|版本更新|客户端更新/.test(title)) category = 'maint';
      else if (/寻访|卡池|中坚甄选|定向甄选|联合行动/.test(title)) category = 'banner';
      else if (/SideStory|故事集|主线|主题曲|复刻|肉鸽|集成战略|生息演算|引航者试炼|危机合约/.test(title)) category = 'version';
      else if (/剿灭|保全派驻/.test(title)) category = 'endgame';
      out.push(makeEvent('arknights', region, { title: `${title}${timeTag}`, date: dt, category, source: 'live' }));
    }
  } catch {}
  return out.filter(Boolean);
}

// 9. 明日方舟：终末地（接入 BannerHistory 实时结构化特许寻访历史 + 下期结期轮换提醒）
async function fetchEndfieldCN(region, bounds) {
  const out = [];
  try {
    const html = await fetchText('https://bannerhistory.app/zh/endfield-pickup-history', { timeout: 10000 });
    const chunks = [...html.matchAll(/self\.__next_f\.push\(\[1,"([\s\S]*?)"\]\)/g)].map((m) => {
      try { return JSON.parse('"' + m[1] + '"'); } catch { return m[1]; }
    });
    let rows = null;
    for (const ch of chunks) {
      if (!ch.includes('"game":"endfield"') || !ch.includes('"rows":[')) continue;
      const anchor = ch.indexOf('"rows":[');
      const pos = ch.indexOf('[', anchor);
      if (pos < 0) continue;
      let depth = 0, end = -1, inStr = false, esc = false;
      for (let i = pos; i < ch.length; i++) {
        const c = ch[i];
        if (inStr) {
          if (esc) esc = false;
          else if (c === '\\') esc = true;
          else if (c === '"') inStr = false;
        } else {
          if (c === '"') inStr = true;
          else if (c === '[') depth++;
          else if (c === ']') { depth--; if (depth === 0) { end = i + 1; break; } }
        }
      }
      if (end > pos) {
        rows = JSON.parse(ch.slice(pos, end));
        break;
      }
    }

    if (Array.isArray(rows) && rows.length) {
      let latestNewEnd = null;
      let latestNewName = '';
      for (const row of rows.slice(0, 12)) {
        const rowTitle = (row.title && (row.title.zh || row.title.en)) || '';
        const groups = Array.isArray(row.groups) ? row.groups : [];
        for (const grp of groups) {
          // 优先使用精确 UTC 毫秒时间戳（自动转为本机用户时区自然日与 HH:MM）
          const sDt = grp.startAt ? new Date(Number(grp.startAt)) : parseDateStr(grp.start);
          const eDt = grp.endAt ? new Date(Number(grp.endAt)) : parseDateStr(grp.end);
          if (!sDt || Number.isNaN(sDt.getTime())) continue;
          const isRerun = Array.isArray(grp.kinds) && grp.kinds.includes('rerun');
          const chars = (grp.members || []).map((m) => (m.name && (m.name.zh || m.name.en)) || '').filter(Boolean).join(' / ');
          const tag = isRerun ? '复刻寻访' : '新品特许寻访';
          const { shortTz } = getUserTimeZoneInfo();
          const startTimeTag = grp.startAt ? `（${formatLocalHHMM(sDt)} ${shortTz}起）` : '';
          const title = chars
            ? `${tag}「${chars}」${!isRerun && rowTitle ? `（${rowTitle.split('·')[0].trim()}）` : ''}${startTimeTag}`
            : `${tag}：${rowTitle}${startTimeTag}`;
          out.push(makeEvent('endfield', region, {
            title,
            date: sDt,
            endDate: eDt && !Number.isNaN(eDt.getTime()) && diffDays(eDt, sDt) <= 45 ? eDt : null,
            category: 'banner',
            source: 'live',
            url: (Array.isArray(grp.sources) && grp.sources[0]) || 'https://bannerhistory.app/zh/endfield-pickup-history',
          }));
          if (!isRerun && eDt && !Number.isNaN(eDt.getTime()) && (!latestNewEnd || eDt > latestNewEnd)) {
            latestNewEnd = eDt;
            latestNewName = chars || rowTitle;
          }
        }
      }
      // 补上下期卡池结期 / 轮换节点（按用户本机时区标注精确结束时刻）
      if (latestNewEnd && latestNewEnd >= bounds.today && latestNewEnd <= bounds.maxDate) {
        const { shortTz } = getUserTimeZoneInfo();
        out.push(makeEvent('endfield', region, {
          title: `「${latestNewName}」卡池结期（${formatLocalHHMM(latestNewEnd)} ${shortTz}）/ 下期寻访轮换`,
          date: latestNewEnd,
          category: 'version',
          estimated: true,
          source: 'predict',
          url: 'https://bannerhistory.app/zh/endfield-pickup-history',
        }));
      }
    }
  } catch {}
  return out.filter(Boolean);
}

// 10. 少女前线2：追放（仅国服！散爆官方新闻 JSON API + 正文精确日期解析）
async function fetchGF2CN(region, bounds) {
  const out = [];
  try {
    const data = await fetchJson('https://gf2-web-preregister-api.sunborngame.com/website/news_list/0?page=1&limit=30');
    const list = (data && data.data && data.data.list) || [];
    const relevant = [];
    let maintHintPost = null;
    for (const item of list) {
      const title = String(item.Title || '').trim();
      if (!title) continue;
      if (/表情包|壁纸|同人|手办|周边|漫画|COS|音乐|回顾/.test(title)) continue;
      const pubDt = parseDateStr((item.Date || '').slice(0, 10));
      if (!pubDt) continue;
      if (/涂装上新|外观上新/.test(title)) {
        if (!maintHintPost) maintHintPost = { item, pubDt };
        continue;
      }
      let category = null;
      if (/版本更新|停机维护|维护公告|更新公告|大型活动/.test(title)) category = 'version';
      else if (/前瞻|特别节目|直播/.test(title)) category = 'preview';
      else if (/访问|卡池|定向采购|军备提升/.test(title)) category = 'banner';
      else if (/活动|尘烟前线|峰值推定|实兵演习/.test(title)) category = 'event';
      if (!category) continue;
      relevant.push({ item, title, pubDt, category });
    }

    const toFetch = relevant.slice(0, 12);
    if (maintHintPost) toFetch.push({ ...maintHintPost, title: maintHintPost.item.Title, category: '_maintHint' });

    const details = await Promise.allSettled(
      toFetch.map((x) => fetchJson(`https://gf2-web-preregister-api.sunborngame.com/website/news/${x.item.Id}`, { timeout: 7000 }))
    );

    const resolveMD = (pubDt, mo, dy) => {
      const yr = pubDt.getFullYear() + (mo < pubDt.getMonth() + 1 - 6 ? 1 : 0);
      return new Date(yr, mo - 1, dy);
    };

    const seenPreviewDate = new Set();
    let inferredMaintDt = null;
    for (let i = 0; i < toFetch.length; i++) {
      const { title, pubDt, category } = toFetch[i];
      const content = details[i].status === 'fulfilled'
        ? stripHtml((details[i].value && details[i].value.data && details[i].value.data.Content) || '')
        : '';

      // 捕获正文中明确写出的「M月D日维护后」版本维护日期
      const mh = content.match(/(\d{1,2})月(\d{1,2})日\s*维护/);
      if (mh) {
        const md = resolveMD(pubDt, Number(mh[1]), Number(mh[2]));
        if (!inferredMaintDt || md > inferredMaintDt) inferredMaintDt = md;
      }
      if (category === '_maintHint') continue;

      let evStart = pubDt;
      let evEnd = null;
      let extraTime = '';
      // 1) 精确区间（国服 UTC+8 → 自动换算为用户本机时区）：M月D日 HH:MM ~ M月D日 HH:MM
      const rm = content.match(/(\d{1,2})月(\d{1,2})日\s*(\d{1,2}:\d{2})\s*[~～-]\s*(\d{1,2})月(\d{1,2})日(?:\s*(\d{1,2}:\d{2}))?/);
      if (rm) {
        const sBase = resolveMD(pubDt, Number(rm[1]), Number(rm[2]));
        const convS = convertServerWindow(sBase.getFullYear(), sBase.getMonth() + 1, sBase.getDate(), rm[3], null, 8);
        evStart = convS.startDt;
        const eBase = resolveMD(evStart, Number(rm[4]), Number(rm[5]));
        evEnd = rm[6]
          ? convertServerWindow(eBase.getFullYear(), eBase.getMonth() + 1, eBase.getDate(), rm[6], null, 8).startDt
          : eBase;
        extraTime = `（${convS.localRange}起）`;
      } else {
        // 2) 直播 / 维护具体日时（国服 UTC+8 → 自动换算为用户本机时区）
        const tm = content.match(/(?:节目时间|直播时间|维护时间|将于)[：:\s]*(\d{1,2})月(\d{1,2})日(?:\s*(\d{1,2}:\d{2}))?/);
        if (tm) {
          const base = resolveMD(pubDt, Number(tm[1]), Number(tm[2]));
          if (tm[3]) {
            const conv = convertServerWindow(base.getFullYear(), base.getMonth() + 1, base.getDate(), tm[3], null, 8);
            evStart = conv.startDt;
            extraTime = `（${conv.localRange}）`;
          } else {
            evStart = base;
          }
        }
      }

      if (category === 'preview') {
        const dk = formatDate(evStart);
        if (seenPreviewDate.has(dk)) continue;
        seenPreviewDate.add(dk);
      }

      out.push(makeEvent('gf2', region, {
        title: `${title}${extraTime && !title.includes(extraTime) ? extraTime : ''}`,
        date: evStart,
        endDate: evEnd && diffDays(evEnd, evStart) <= 45 ? evEnd : null,
        category,
        source: 'live',
      }));
    }

    if (inferredMaintDt && !out.some((e) => e.category === 'version' && Math.abs(diffDays(e.date, inferredMaintDt)) <= 2)) {
      out.push(makeEvent('gf2', region, {
        title: '版本停服维护 & 更新（官方公告提及）',
        date: inferredMaintDt,
        category: 'maint',
        source: 'live',
      }));
    }
  } catch {}
  // 若有版本或维护节点则按 42 天大版本 / 21 天下半卡池预估
  if (out.some((e) => e.category === 'version' || e.category === 'maint')) {
    out.push(...predictVersionsForGame('gf2', region, out, bounds, { cycleDays: 42, secondHalfOffset: 21, previewBefore: 7 }));
  }
  return out.filter(Boolean);
}

// 11. 重返未来：1999（仅国服！深蓝互动官方 POST JSON API + 每月1/16日深眠域）
async function fetchReverse1999CN(region, bounds) {
  const out = [];
  try {
    const data = await fetchJson('https://re.bluepoch.com/activity/official/websites/information/query', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ current: 1, pageSize: 25, gameId: 50001 }),
    });
    const list = (data && data.data && data.data.pageData) || [];
    for (const item of list) {
      const title = String(item.title || '').trim();
      if (!title) continue;
      if (/壁纸|周边|表情包|音乐|同人/.test(title)) continue;
      const dt = parseDateStr((item.onlineTime || '').slice(0, 10));
      if (!dt) continue;
      const text = stripHtml(item.content || '');
      let category = null;
      let evDate = dt;
      if (/版本更新|版本前瞻|特别节目/.test(title)) {
        category = /前瞻|特别节目/.test(title) ? 'preview' : 'version';
      } else if (/制作组播报|更新公告|维护公告/.test(title)) {
        // 制作组播报里常写明新版本开启时间
        const vm = text.match(/(\d+\.\d+)版本[^。]{0,30}?(\d{1,2})月(\d{1,2})日/);
        if (vm) {
          const mo = Number(vm[2]);
          const dy = Number(vm[3]);
          const yr = dt.getFullYear() + (mo < dt.getMonth() + 1 - 6 ? 1 : 0);
          out.push(makeEvent('reverse1999', region, { title: `${vm[1]}版本更新`, date: new Date(yr, mo - 1, dy), category: 'version', source: 'live' }));
          out.push(makeEvent('reverse1999', region, { title: `${vm[1]}版本 下半卡池`, date: addDays(new Date(yr, mo - 1, dy), 21), category: 'banner', source: 'live' }));
        }
        category = 'event';
      } else if (/征集|卡池|活动/.test(title)) {
        category = /征集|卡池/.test(title) ? 'banner' : 'event';
      }
      if (category) {
        out.push(makeEvent('reverse1999', region, { title, date: evDate, category, source: 'live' }));
      }
    }
  } catch {}

  // 人工梦游 · 深眠域：固定每月 1 日 & 16 日刷新
  out.push(...generateMonthlySeries('reverse1999', region, { title: '人工梦游 · 深眠域刷新', daysOfMonth: [1, 16], category: 'endgame', bounds }));
  out.push(...predictVersionsForGame('reverse1999', region, out.filter(Boolean), bounds, { cycleDays: 42, secondHalfOffset: 21, previewBefore: 12 }));
  return out.filter(Boolean);
}

// 12. 蔚蓝档案（三区服可选：日服 jp [默认] / 亚服(国际服) asia / 国服 cn）
async function fetchBlueArchive(region, bounds) {
  const out = [];
  if (region === 'jp') {
    try {
      const data = await fetchJson('https://prod-noticeindex.bluearchiveyostar.com/prod/index.json');
      const notices = (data && data.Notices) || [];
      const maintNotice = notices.find((n) => /メンテナンス/.test(String((n && n.Title) || '')));
      const maintUrl = (maintNotice && maintNotice.Url) || '';

      // 1) 优先读取官方精确停服维护窗口 data.Maintenance（日服 UTC+9 → 自动换算为用户本机时区）
      const mInfo = data && data.Maintenance;
      let maintStartDt = null;
      if (mInfo && mInfo.StartDate) {
        const sd = String(mInfo.StartDate);
        const ed = String(mInfo.EndDate || '');
        const sdm = sd.match(/(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}:\d{2}))?/);
        const edm = ed.match(/(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}:\d{2}))?/);
        if (sdm) {
          const conv = convertServerWindow(sdm[1], sdm[2], sdm[3], sdm[4] || '11:00', (edm && edm[4]) || '17:00', 9);
          maintStartDt = conv.startDt;
          const maintEndDt = conv.endDt;
          out.push(makeEvent('bluearchive', 'jp', {
            title: `定期维护（${conv.localRange}）`,
            date: maintStartDt,
            endDate: maintEndDt && diffDays(maintEndDt, maintStartDt) >= 1 && diffDays(maintEndDt, maintStartDt) <= 3 ? maintEndDt : null,
            category: 'maint',
            source: 'live',
            url: maintUrl,
          }));
        }
      }

      // 2) 拉取维护公告正文 HTML，提取精准活动 / 总力战 / 大决战 / 合同火力演习排期
      if (maintUrl) {
        try {
          const html = await fetchText(maintUrl, { timeout: 9000 });
          const plain = html
            .replace(/<style[\s\S]*?<\/style>/gi, ' ')
            .replace(/<script[\s\S]*?<\/script>/gi, ' ')
            .replace(/<br\s*\/?>/gi, '\n')
            .replace(/<\/(p|div|li|tr|h[1-6])>/gi, '\n')
            .replace(/<[^>]+>/g, ' ')
            .replace(/&nbsp;/gi, ' ')
            .replace(/[ \t]+/g, ' ')
            .replace(/\n{2,}/g, '\n');

          if (!maintStartDt) {
            const tm = plain.match(/(\d{4})年(\d{1,2})月(\d{1,2})日[^\n]*?(\d{1,2}:\d{2})\s*[～~-]\s*(?:\d{4}年\d{1,2}月\d{1,2}日[^\d]*?)?(\d{1,2}:\d{2})/);
            if (tm) {
              const conv = convertServerWindow(tm[1], tm[2], tm[3], tm[4], tm[5], 9);
              maintStartDt = conv.startDt;
              out.push(makeEvent('bluearchive', 'jp', {
                title: `定期维护（${conv.localRange}）`,
                date: maintStartDt,
                category: 'maint',
                source: 'live',
                url: maintUrl,
              }));
            }
          }

          const secRe = /(?:^|\n)\s*[（(](\d+)[）)]\s*([^\n]{4,120})([\s\S]*?)(?=(?:\n\s*[（(]\d+[）)])|$)/g;
          let sm;
          while ((sm = secRe.exec(plain)) !== null) {
            const heading = sm[2].replace(/\s+/g, ' ').replace(/「\s+/g, '「').replace(/\s+」/g, '」').trim();
            const body = sm[3] || '';
            if (/パッケージ|ショップ|家具|修正|調整|改善|不具合/.test(heading) && !/イベント|総力戦|大決戦|合同火力演習|制約解除決戦|ピックアップ/.test(heading)) continue;
            const pm = body.match(/開催期間[\s\S]{0,48}?(\d{4})年(\d{1,2})月(\d{1,2})日[^\n~～]*?[~～]\s*(\d{4})年(\d{1,2})月(\d{1,2})日/);
            if (!pm) continue;
            const sDt = new Date(Number(pm[1]), Number(pm[2]) - 1, Number(pm[3]));
            const eDt = new Date(Number(pm[4]), Number(pm[5]) - 1, Number(pm[6]));
            let category = 'event';
            if (/総力戦|大決戦|合同火力演習|制約解除決戦/.test(heading)) category = 'endgame';
            else if (/ピックアップ|募集/.test(heading)) category = 'banner';
            else if (/イベント/.test(heading)) category = 'version';
            else continue;
            out.push(makeEvent('bluearchive', 'jp', {
              title: heading.replace(/\s*開催\s*$/, '').trim(),
              date: sDt,
              endDate: eDt && diffDays(eDt, sDt) <= 35 ? eDt : null,
              category,
              source: 'live',
              url: maintUrl,
            }));
          }
        } catch {}
      }

      // 3) 其余非维护类实时公告（如生放送）；跳过 メンテナンス 避免弹窗期污染维护日期
      for (const n of notices) {
        const title = String(n.Title || '').trim();
        if (!title) continue;
        if (/メンテナンス|アップデート|引き継ぎ|不具合|重要なお知らせ|規約|アンケート|グッズ|誕生日カレンダー/.test(title)) continue;
        const startDt = parseDateStr((n.StartDate || '').slice(0, 10));
        const endDt = parseDateStr((n.EndDate || '').slice(0, 10));
        if (!startDt) continue;
        let category = 'event';
        if (/ピックアップ募集|募集/.test(title)) category = 'banner';
        else if (/総力戦|大決戦|制約解除決戦|合同火力演習/.test(title)) category = 'endgame';
        else if (/生放送|ブルアカらいぶ/.test(title)) category = 'preview';
        else if (/イベント/.test(title)) category = 'version';
        out.push(makeEvent('bluearchive', 'jp', {
          title,
          date: startDt,
          endDate: endDt && diffDays(endDt, startDt) <= 35 ? endDt : null,
          category,
          source: 'live',
          url: n.Url || '',
        }));
      }
    } catch {}
    // 日服常规双周周三维护参考（源 11:00–17:00 UTC+9 自动换算为用户本机时区）
    if (!out.some((e) => e.category === 'maint')) {
      const jpConv = convertServerWindow(2026, 12, 9, '11:00', '17:00', 9);
      out.push(...generatePeriodicSeries('bluearchive', 'jp', { title: `例行维护 / 卡池轮换（常规 ${jpConv.localRange}）`, baseDate: formatDate(jpConv.startDt), intervalDays: 14, category: 'maint', bounds }));
    }
  } else if (region === 'asia') {
    // 亚服 / 国际服：固定每周二轮换（源 11:00–17:00 UTC+9 自动换算为用户本机时区）
    const asiaConv = convertServerWindow(2026, 11, 17, '11:00', '17:00', 9);
    out.push(...generatePeriodicSeries('bluearchive', 'asia', { title: `亚服维护 & 卡池轮换（常规 ${asiaConv.localRange}）`, baseDate: formatDate(asiaConv.startDt), intervalDays: 14, category: 'maint', bounds }));
    out.push(...generatePeriodicSeries('bluearchive', 'asia', { title: '亚服 总力战 / 大决战（常规周期）', baseDate: '2026-11-24', intervalDays: 14, category: 'endgame', bounds }));
  } else {
    // 国服：固定双周周四更新维护（源 14:00–18:00 UTC+8 自动换算为用户本机时区）
    const cnConv = convertServerWindow(2026, 11, 19, '14:00', '18:00', 8);
    out.push(...generatePeriodicSeries('bluearchive', 'cn', { title: `国服维护 & 卡池轮换（常规 ${cnConv.localRange}）`, baseDate: formatDate(cnConv.startDt), intervalDays: 14, category: 'maint', bounds }));
    out.push(...generatePeriodicSeries('bluearchive', 'cn', { title: '国服 总力战 / 战术大赛周期参考', baseDate: '2026-11-26', intervalDays: 14, category: 'endgame', bounds }));
  }
  return out.filter(Boolean);
}

// 13. 蓝色星原：旅谣 Azur Promilia（国服 cn / 亚服 asia / 台服 tw 可选，2026-11-26 公测，1.1「镜花洲」2027-01-05 上线）
async function fetchAzurPromilia(region, bounds) {
  const out = [];
  const launch = parseDateStr('2026-11-26');
  const v11 = parseDateStr('2027-01-05');
  const regLabel = region === 'asia' ? '亚服' : (region === 'tw' ? '台服' : '国服');
  out.push(makeEvent('azurpromilia', region, {
    title: `1.0版本（${regLabel}）公测开启`,
    date: launch,
    category: 'version',
    source: 'anchor',
  }));
  out.push(makeEvent('azurpromilia', region, {
    title: `1.1版本「镜花洲」（${regLabel}）大更新 · 丁香登场 + 送常驻5★自选`,
    date: v11,
    category: 'version',
    source: 'anchor',
  }));
  out.push(makeEvent('azurpromilia', region, {
    title: `1.1版本 下半卡池（${regLabel}预估）`,
    date: addDays(v11, 21),
    category: 'banner',
    estimated: true,
    source: 'predict',
  }));
  out.push(...predictVersionsForGame('azurpromilia', region, out, bounds, { cycleDays: 42, secondHalfOffset: 21, previewBefore: 12 }));
  return out.filter(Boolean);
}

// 14. NIKKE：胜利女神（全球同步，双周四 00:00–07:00 KST/UTC+9 维护 → 自动换算为用户本机时区与日期）
async function fetchNikke(region, bounds) {
  const out = [];
  const nkConv = convertServerWindow(2026, 11, 19, '00:00', '07:00', 9);
  out.push(...generatePeriodicSeries('nikke', region, { title: `版本维护 & 新妮姬卡池轮换（常规 ${nkConv.localRange}）`, baseDate: formatDate(nkConv.startDt), intervalDays: 14, category: 'maint', bounds }));
  out.push(...generatePeriodicSeries('nikke', region, { title: '个人突袭 / 联盟突袭（常规周期）', baseDate: '2026-11-26', intervalDays: 28, category: 'endgame', bounds }));
  return out.filter(Boolean);
}

// 15. 白银之城 Silver Palace（2026-12-14 全球同步公测；官方免登录 JSON 接口：国服 silverpalace.cn / 国际服 elementagames.com）
async function fetchSilverPalace(region, bounds) {
  const out = [];
  const isGlobal = region === 'sync' || region === 'global';
  const host = isGlobal ? 'https://silverpalace.elementagames.com' : 'https://www.silverpalace.cn';
  const apiBase = `${host}/server/index.php/home`;
  const regLabel = isGlobal ? '国际服' : '国服';
  const srcTz = 8;

  try {
    const data = await fetchJson(`${apiBase}/news_list?lang=zh-cn&page=1&size=20`);
    const list = (data && data.data && Array.isArray(data.data.list)) ? data.data.list : [];
    let detailFetched = 0;

    for (const item of list) {
      const id = String((item && item.id) || '').trim();
      const title = String((item && item.title) || '').trim();
      if (!title) continue;
      // 跳过纯违规封禁公示与合规说明
      if (/违规账号|处罚公示|惩处公告|封禁名单|防沉迷|实名认证|用户协议|隐私政策/.test(title)) continue;

      const pubDate = parseDateStr(item.publish_date || '') || (item.show_time ? new Date(Number(item.show_time) * 1000) : null);
      let category = 'event';
      if (/维护|停服|停机|热更|修复与优化|更新说明/.test(title)) category = 'maint';
      else if (/卡池|UP|概率提升|调频|寻访|招募|池|角色介绍|限定/.test(title)) category = 'banner';
      else if (/前瞻|特别节目|直播|发布会/.test(title)) category = 'preview';
      else if (/版本|公测|定档|开服|信笺|制作人/.test(title)) category = 'version';

      let evDate = pubDate;
      let evEndDate = null;
      let finalTitle = title;
      const webUrl = id ? `${host}/zh-cn/newsDetail?id=${encodeURIComponent(id)}` : `${host}/zh-cn/news`;

      // 对重点公告（维护/版本/卡池/前瞻/活动）拉取前 4 条详情，尝试提取精确维护窗口或活动起止日期
      if (id && detailFetched < 4 && (category === 'maint' || category === 'banner' || category === 'version' || category === 'preview')) {
        detailFetched += 1;
        try {
          const detail = await fetchJson(`${apiBase}/news_detail?id=${encodeURIComponent(id)}`);
          const html = String((detail && detail.data && detail.data.content) || '');
          const plain = stripHtml(html);
          if (plain) {
            const winM = plain.match(/(\d{4})[年/-](\d{1,2})[月/-](\d{1,2})日?\s*(\d{1,2}:\d{2})\s*[~～—–-]\s*(?:\d{4}[年/-]\d{1,2}[月/-]\d{1,2}日?\s*)?(\d{1,2}:\d{2})/);
            if (winM && category === 'maint') {
              const conv = convertServerWindow(winM[1], winM[2], winM[3], winM[4], winM[5], srcTz);
              evDate = conv.startDt;
              finalTitle = `${title}（${conv.localRange}）`;
            } else {
              const rangeM = plain.match(/(\d{4})[年/-](\d{1,2})[月/-](\d{1,2})日?[^\n~～-]{0,18}[~～—–-]\s*(\d{4})[年/-](\d{1,2})[月/-](\d{1,2})日?/);
              if (rangeM) {
                const sDt = new Date(Number(rangeM[1]), Number(rangeM[2]) - 1, Number(rangeM[3]));
                const eDt = new Date(Number(rangeM[4]), Number(rangeM[5]) - 1, Number(rangeM[6]));
                if (Number.isFinite(sDt.getTime())) evDate = sDt;
                if (Number.isFinite(eDt.getTime()) && diffDays(eDt, sDt) >= 0 && diffDays(eDt, sDt) <= 60) evEndDate = eDt;
              }
            }
          }
        } catch {}
      }

      if (evDate) {
        out.push(makeEvent('silverpalace', region, {
          title: finalTitle,
          date: evDate,
          endDate: evEndDate,
          category,
          source: 'live',
          url: webUrl,
        }));
      }
    }
  } catch {}

  // 兜底锚点：2026-12-14 全球公测 + 2027-01-04 1.0 下半卡池「红蔷薇」+ 后续42天大更/21天下半卡池周期推算
  const launch = parseDateStr('2026-12-14');
  if (launch && !out.some((e) => e.date === '2026-12-14' && /公测/.test(e.title))) {
    out.push(makeEvent('silverpalace', region, {
      title: `1.0版本 全球公测开启（${regLabel}）`,
      date: launch,
      category: 'version',
      source: 'anchor',
      url: `${host}/zh-cn/news`,
    }));
  }
  const v10b2 = parseDateStr('2027-01-04');
  if (v10b2 && !out.some((e) => e.date === '2027-01-04' && /红蔷薇|下半/.test(e.title))) {
    out.push(makeEvent('silverpalace', region, {
      title: `1.0版本 下半卡池「红蔷薇」开启（${regLabel}）`,
      date: v10b2,
      category: 'banner',
      source: 'anchor',
      url: `${host}/zh-cn/news`,
    }));
  }
  out.push(...predictVersionsForGame('silverpalace', region, out.filter(Boolean), bounds, { cycleDays: 42, secondHalfOffset: 21, previewBefore: 12 }));

  return out.filter(Boolean);
}

// 16. 未来预留游戏标准占位 Adapter（公测后直接替换 fetch 即可上线）
async function fetchUpcomingStub() {
  return [];
}

// ── 游戏注册表（米家 5 游居首占满第 1 行，其余按首字母排序） ──
const GAME_CATALOG = [
  // 一、米家 5 游（正好铺满第 1 行 5 列）
  { id: 'genshin', name: '原神', shortName: '原神', color: '#4CAF50', regionMode: 'sync', regions: [{ id: 'sync', label: '全服同步' }], defaultRegion: 'sync', defaultEnabled: true, hasPeriodic: true, periodicLabel: '深境螺旋 / 幻想真境剧诗', status: 'live', fetch: fetchGenshin },
  { id: 'starrail', name: '崩坏：星穹铁道', shortName: '崩铁', color: '#3F51B5', regionMode: 'sync', regions: [{ id: 'sync', label: '全服同步' }], defaultRegion: 'sync', defaultEnabled: true, hasPeriodic: true, periodicLabel: '混沌回忆 / 虚构叙事 / 末日幻影', status: 'live', fetch: fetchStarRail },
  { id: 'zzz', name: '绝区零', shortName: '绝区零', color: '#FF9800', regionMode: 'sync', regions: [{ id: 'sync', label: '全服同步' }], defaultRegion: 'sync', defaultEnabled: true, hasPeriodic: true, periodicLabel: '式舆防卫战 / 危局强袭战', status: 'live', fetch: fetchZZZ },
  { id: 'hi3', name: '崩坏3', shortName: '崩坏3', color: '#0288D1', regionMode: 'cn_only', regions: [{ id: 'cn', label: '国服' }], defaultRegion: 'cn', defaultEnabled: true, hasPeriodic: false, status: 'anchored', fetch: fetchHI3CN },
  { id: 'petitplanet', name: '星布谷地', shortName: '星布谷地', color: '#26A69A', regionMode: 'sync', regions: [{ id: 'sync', label: '全服同步' }], defaultRegion: 'sync', defaultEnabled: true, hasPeriodic: false, status: 'anchored', fetch: fetchPetitPlanet },

  // 二、其余单区服游戏（按首字母：1999 → F 方舟 → M 鸣潮 → N NIKKE → S 少前2 → Y 异环 → Z 终末地）
  { id: 'reverse1999', name: '重返未来：1999', shortName: '1999', color: '#8D6E63', regionMode: 'cn_only', regions: [{ id: 'cn', label: '国服' }], defaultRegion: 'cn', defaultEnabled: true, hasPeriodic: true, periodicLabel: '人工梦游 · 深眠域', status: 'live', fetch: fetchReverse1999CN },
  { id: 'arknights', name: '明日方舟', shortName: '方舟', color: '#455A64', regionMode: 'cn_only', regions: [{ id: 'cn', label: '国服' }], defaultRegion: 'cn', defaultEnabled: true, hasPeriodic: true, periodicLabel: '剿灭作战 / 保全派驻', status: 'live', fetch: fetchArknightsCN },
  { id: 'wuwa', name: '鸣潮', shortName: '鸣潮', color: '#E91E63', regionMode: 'sync', regions: [{ id: 'sync', label: '全服同步' }], defaultRegion: 'sync', defaultEnabled: true, hasPeriodic: true, periodicLabel: '逆境深塔 / 冥歌海墟', status: 'live', fetch: fetchWuWa },
  { id: 'nikke', name: 'NIKKE：胜利女神', shortName: 'NIKKE', color: '#E53935', regionMode: 'sync', regions: [{ id: 'sync', label: '全服同步' }], defaultRegion: 'sync', defaultEnabled: false, hasPeriodic: true, periodicLabel: '个人突袭 / 联盟突袭', status: 'anchored', fetch: fetchNikke },
  { id: 'gf2', name: '少女前线2：追放', shortName: '少前2', color: '#DB2777', regionMode: 'cn_only', regions: [{ id: 'cn', label: '国服' }], defaultRegion: 'cn', defaultEnabled: true, hasPeriodic: false, status: 'live', fetch: fetchGF2CN },
  { id: 'nte', name: '异环', shortName: '异环', color: '#7B1FA2', regionMode: 'cn_only', regions: [{ id: 'cn', label: '国服' }], defaultRegion: 'cn', defaultEnabled: true, hasPeriodic: true, periodicLabel: '轨外之境', status: 'live', fetch: fetchNteCN },
  { id: 'endfield', name: '明日方舟：终末地', shortName: '终末地', color: '#D97706', regionMode: 'cn_only', regions: [{ id: 'cn', label: '国服' }], defaultRegion: 'cn', defaultEnabled: true, hasPeriodic: false, status: 'live', fetch: fetchEndfieldCN },

  // 三、多区服可选游戏（按首字母：L 蓝色旅谣 → W 蔚蓝档案）
  {
    id: 'azurpromilia', name: '蓝色星原：旅谣', shortName: '蓝色旅谣', color: '#0EA5E9', regionMode: 'selectable',
    regions: [
      { id: 'cn', label: '国服' },
      { id: 'asia', label: '亚服' },
      { id: 'tw', label: '台服' },
    ],
    defaultRegion: 'asia', defaultEnabled: true, hasPeriodic: false, status: 'anchored', fetch: fetchAzurPromilia,
  },
  {
    id: 'bluearchive', name: '蔚蓝档案', shortName: '蔚蓝档案', color: '#0091EA', regionMode: 'selectable',
    regions: [
      { id: 'jp', label: '日服' },
      { id: 'asia', label: '亚服/国际服' },
      { id: 'cn', label: '国服' },
    ],
    defaultRegion: 'jp', defaultEnabled: false, hasPeriodic: true, periodicLabel: '总力战 / 大决战', status: 'live', fetch: fetchBlueArchive,
  },

  // 四、新游 & 即将上线（按首字母：B 白银之城 → W 无限大）
  {
    id: 'silverpalace', name: '白银之城', shortName: '白银之城', color: '#64748B', regionMode: 'selectable',
    regions: [{ id: 'cn', label: '国服' }, { id: 'sync', label: '国际服' }],
    defaultRegion: 'cn', defaultEnabled: false, hasPeriodic: false, status: 'live', note: '已接入官网免登录公告接口（国服 / 国际服）', fetch: fetchSilverPalace,
  },
  {
    id: 'ananta', name: '无限大', shortName: '无限大', color: '#6366F1', regionMode: 'selectable',
    regions: [{ id: 'cn', label: '国服' }, { id: 'sync', label: '同步服' }],
    defaultRegion: 'cn', defaultEnabled: false, hasPeriodic: false, status: 'upcoming', note: '已预留适配器接口，公测后接入', fetch: fetchUpcomingStub,
  },
];

const GAME_MAP = new Map(GAME_CATALOG.map((g) => [g.id, g]));

function defaultConfig() {
  const enabledGames = {};
  const regions = {};
  const periodicGames = {};
  for (const g of GAME_CATALOG) {
    enabledGames[g.id] = !!g.defaultEnabled;
    regions[g.id] = [g.defaultRegion];
    periodicGames[g.id] = !!g.hasPeriodic;
  }
  return {
    enabledGames,
    regions,
    periodicGames,          // 每个游戏独立控制是否展示周期副本（深渊/深塔/深眠域等）
    voiceEnabled: true,     // 独立语音提醒开关
    autoRemind: true,       // 每日自动检查今天/明天重要日程提醒
    remindDaysAhead: 1,     // 提前几天提醒（默认 1 = 今天+明天）
    remindedDate: '',       // 上次自动播报日期 YYYY-MM-DD（避免重复念）
  };
}

function normalizeRegionList(game, rawVal) {
  const validIds = new Set((game.regions || []).map((r) => r.id));
  const arr = Array.isArray(rawVal)
    ? rawVal
    : (typeof rawVal === 'string' && rawVal ? [rawVal] : [game.defaultRegion]);
  const out = [];
  for (const r of arr) {
    if (validIds.has(r) && !out.includes(r)) out.push(r);
  }
  return out.length ? out : [game.defaultRegion];
}

function normalizeConfig(raw) {
  const def = defaultConfig();
  const src = raw && typeof raw === 'object' ? raw : {};
  const enabledGames = { ...def.enabledGames };
  if (src.enabledGames && typeof src.enabledGames === 'object') {
    for (const g of GAME_CATALOG) {
      if (typeof src.enabledGames[g.id] === 'boolean') {
        enabledGames[g.id] = src.enabledGames[g.id];
      }
    }
  }
  const regions = { ...def.regions };
  if (src.regions && typeof src.regions === 'object') {
    for (const g of GAME_CATALOG) {
      if (src.regions[g.id] != null) {
        regions[g.id] = normalizeRegionList(g, src.regions[g.id]);
      }
    }
  }
  const periodicGames = { ...def.periodicGames };
  if (src.periodicGames && typeof src.periodicGames === 'object') {
    for (const g of GAME_CATALOG) {
      if (typeof src.periodicGames[g.id] === 'boolean') {
        periodicGames[g.id] = src.periodicGames[g.id];
      }
    }
  } else if (typeof src.showPeriodic === 'boolean') {
    // 兼容迁移旧版全局 showPeriodic 开关
    for (const g of GAME_CATALOG) {
      periodicGames[g.id] = g.hasPeriodic ? src.showPeriodic : false;
    }
  }
  const ahead = Number(src.remindDaysAhead);
  return {
    enabledGames,
    regions,
    periodicGames,
    voiceEnabled: typeof src.voiceEnabled === 'boolean' ? src.voiceEnabled : def.voiceEnabled,
    autoRemind: typeof src.autoRemind === 'boolean' ? src.autoRemind : def.autoRemind,
    remindDaysAhead: Number.isFinite(ahead) ? Math.max(0, Math.min(7, Math.round(ahead))) : def.remindDaysAhead,
    remindedDate: typeof src.remindedDate === 'string' ? src.remindedDate : '',
  };
}

function dedupeEvents(events) {
  const seen = new Set();
  const out = [];
  for (const ev of events) {
    if (!ev || !ev.date || !ev.title) continue;
    const key = `${ev.gameId}|${ev.region}|${ev.date}|${ev.title}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(ev);
  }
  out.sort((a, b) => {
    if (a.date !== b.date) return a.date < b.date ? -1 : 1;
    if (a.estimated !== b.estimated) return a.estimated ? 1 : -1;
    return a.gameId.localeCompare(b.gameId);
  });
  return out;
}

function catalogMeta() {
  return GAME_CATALOG.map((g) => ({
    id: g.id,
    name: g.name,
    shortName: g.shortName,
    color: g.color,
    regionMode: g.regionMode,
    regions: g.regions,
    defaultRegion: g.defaultRegion,
    hasPeriodic: !!g.hasPeriodic,
    periodicLabel: g.periodicLabel || '',
    status: g.status,
    note: g.note || '',
  }));
}

function gameVoiceName(game, regionId) {
  if (!game) return String(regionId || '');
  if (game.regionMode === 'selectable') {
    const r = (game.regions || []).find((x) => x.id === regionId);
    const rLabel = r ? r.label.replace(/\/国际服/, '') : regionId;
    return `${game.shortName}${rLabel}`;
  }
  return game.shortName;
}

function cleanEventSpeechTitle(title, regionPrefix = '') {
  let s = String(title || '')
    .replace(/（预估）|（参考）|（常规周期）|（双周常规）|（国服预估）|（台服预估）/g, '')
    .replace(/\s*&\s*/g, '和')
    .replace(/\s*\/\s*/g, '与')
    .replace(/[·•]/g, '')
    .replace(/\s+/g, '')
    .trim();
  if (regionPrefix && s.startsWith(regionPrefix)) {
    s = s.slice(regionPrefix.length).trim();
  }
  return s;
}

function filterVisibleEvents(allEvents, config, bounds) {
  const b = bounds || getWindowBounds();
  return (allEvents || []).filter((ev) => {
    if (!ev || ev.date < b.minStr || ev.date > b.maxStr) return false;
    if (!config.enabledGames[ev.gameId]) return false;
    const g = GAME_MAP.get(ev.gameId);
    const allowedRegions = (config.regions && config.regions[ev.gameId]) || (g ? [g.defaultRegion] : []);
    if (allowedRegions.length && !allowedRegions.includes(ev.region)) return false;
    if (ev.category === 'endgame' && !(config.periodicGames && config.periodicGames[ev.gameId])) return false;
    return true;
  });
}

function buildVoiceBrief(events, config, opts = {}) {
  const bounds = getWindowBounds();
  const todayStr = formatDate(bounds.today);
  const visible = filterVisibleEvents(events, config, bounds);

  // 自动提醒模式：仅在今明（或配置提前天数内）有日程时播报，不打扰
  if (!opts.manual) {
    const maxDays = opts.daysAhead != null ? opts.daysAhead : Math.max(1, config.remindDaysAhead || 1);
    const urgent = visible.filter((ev) => {
      const d = diffDays(ev.date, todayStr);
      return d >= 0 && d <= maxDays;
    });
    if (!urgent.length) return '';
    const todayItems = [];
    const soonItems = [];
    for (const ev of urgent) {
      const g = GAME_MAP.get(ev.gameId);
      const label = `${gameVoiceName(g, ev.region)}的${cleanEventSpeechTitle(ev.title)}`;
      const d = diffDays(ev.date, todayStr);
      if (d === 0) todayItems.push(label);
      else if (d === 1) soonItems.push(`明天有${label}`);
      else soonItems.push(`${d}天后有${label}`);
    }
    const parts = [];
    if (todayItems.length) parts.push(`今天有${todayItems.slice(0, 4).join('、')}`);
    if (soonItems.length) parts.push(soonItems.slice(0, 4).join('，'));
    return `二游日程提醒来啦：${parts.join('；')}，别忘了清体力或准备抽卡哦。`;
  }

  // 手动点击「▶ 播报近期」：按「已选游戏 + 已选区服」逐个提取最近的一条，按时间从近到远合并播报
  const upcoming = visible.filter((ev) => ev.date >= todayStr);
  if (!upcoming.length) {
    return '目前所选游戏和区服近期暂无更新或卡池安排哦。';
  }

  // 每个 (gameId, region) 只取最近的一条（同天优先版本/卡池/前瞻/维护）
  const catRank = { version: 0, banner: 1, preview: 2, maint: 3, event: 4, endgame: 5 };
  const nearestBySlot = new Map();
  for (const ev of upcoming) {
    const key = `${ev.gameId}:${ev.region}`;
    const prev = nearestBySlot.get(key);
    if (!prev) {
      nearestBySlot.set(key, ev);
    } else if (ev.date < prev.date || (ev.date === prev.date && (catRank[ev.category] ?? 9) < (catRank[prev.category] ?? 9))) {
      nearestBySlot.set(key, ev);
    }
  }

  const picked = [...nearestBySlot.values()].sort((a, b) => (a.date !== b.date ? (a.date < b.date ? -1 : 1) : a.gameId.localeCompare(b.gameId)));

  // 同一天的合并在一起念，语流更自然；游戏名与标题间加「的」避免数字粘连（如 1999+4.2 / 崩坏3+9.3）
  const byDays = new Map();
  for (const ev of picked) {
    const d = diffDays(ev.date, todayStr);
    const g = GAME_MAP.get(ev.gameId);
    const rObj = g && (g.regions || []).find((x) => x.id === ev.region);
    const regShort = (g && g.regionMode === 'selectable' && rObj) ? rObj.label.replace(/\/国际服/, '') : '';
    const gLabel = gameVoiceName(g, ev.region);
    const tClean = cleanEventSpeechTitle(ev.title, regShort);
    const phrase = `${gLabel}的${tClean}`;
    if (!byDays.has(d)) byDays.set(d, []);
    byDays.get(d).push(phrase);
  }

  const segments = [];
  for (const [d, items] of byDays.entries()) {
    const prefix = d === 0 ? '今天' : (d === 1 ? '明天' : `${d}天后`);
    segments.push(`${prefix}${items.join('、')}`);
  }
  return `各已选游戏最近一条日程：${segments.join('；')}。`;
}

function createGameCalendarService({ userDataDir, log = () => {}, onUpdate = () => {}, onVoiceAlert = () => {}, polishVoiceText = null }) {
  const configFile = path.join(userDataDir, 'game-calendar-config.json');
  const cacheFile = path.join(userDataDir, 'game-calendar-cache.json');

  let config = loadConfig();
  let cache = loadCache();
  let refreshing = false;
  let timer = null;
  let lastPolishedRaw = '';
  let lastPolishedOut = '';
  let lastPolishedAt = 0;

  async function renderPersonaSpeech(rawText, opts = {}) {
    const base = String(rawText || '').trim();
    if (!base) return '';
    if (typeof polishVoiceText !== 'function') return base;
    // 同文案 10 分钟内复用已润色的大肥鱼口癖台词，避免连点重复请求大模型
    if (base === lastPolishedRaw && lastPolishedOut && Date.now() - lastPolishedAt < 10 * 60 * 1000) {
      return lastPolishedOut;
    }
    try {
      const res = await polishVoiceText(base, opts);
      const cleaned = String(res || '').replace(/[\r\n*#`~_>]/g, ' ').replace(/\s+/g, ' ').trim();
      if (cleaned && cleaned.length >= 8 && cleaned.length <= 360) {
        lastPolishedRaw = base;
        lastPolishedOut = cleaned;
        lastPolishedAt = Date.now();
        return cleaned;
      }
    } catch (e) {
      log('polishVoiceText fallback: ' + ((e && e.message) || e));
    }
    return base;
  }

  function loadConfig() {
    try {
      if (fs.existsSync(configFile)) {
        return normalizeConfig(JSON.parse(fs.readFileSync(configFile, 'utf8')));
      }
    } catch {}
    return defaultConfig();
  }

  function saveConfig(next) {
    config = normalizeConfig(next);
    try {
      fs.mkdirSync(path.dirname(configFile), { recursive: true });
      fs.writeFileSync(configFile, JSON.stringify(config, null, 2), 'utf8');
    } catch (e) {
      log('saveConfig failed: ' + (e && e.message));
    }
    return config;
  }

  // v2 分槽缓存：{ version: 2, updatedAt, slots: { "<gameId>:<region>": { fetchedAt, events, timing } } }
  function loadCache() {
    try {
      if (fs.existsSync(cacheFile)) {
        const raw = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
        if (raw && raw.version === 2 && raw.slots && typeof raw.slots === 'object') {
          const curTz = -new Date().getTimezoneOffset();
          // 若用户切换了系统时区（如往返中日/海外），自动作废旧时区缓存以便重算本地时间
          if (raw.tzOffsetMin != null && Number(raw.tzOffsetMin) !== curTz) {
            return { version: 2, tzOffsetMin: curTz, updatedAt: 0, slots: {} };
          }
          return {
            version: 2,
            tzOffsetMin: curTz,
            updatedAt: Number(raw.updatedAt) || 0,
            slots: raw.slots,
          };
        }
        // 兼容迁移旧版平铺缓存
        if (raw && Array.isArray(raw.events)) {
          const slots = {};
          const ts = Number(raw.updatedAt) || Date.now();
          for (const ev of raw.events) {
            if (!ev || !ev.gameId || !ev.region) continue;
            const k = `${ev.gameId}:${ev.region}`;
            if (!slots[k]) slots[k] = { fetchedAt: ts, events: [], timing: (raw.timing && raw.timing[ev.gameId]) || '' };
            slots[k].events.push(ev);
          }
          return { version: 2, updatedAt: ts, slots };
        }
      }
    } catch {}
    return { version: 2, updatedAt: 0, slots: {} };
  }

  function saveCache() {
    try {
      cache.tzOffsetMin = -new Date().getTimezoneOffset();
      fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
      fs.writeFileSync(cacheFile, JSON.stringify(cache, null, 2), 'utf8');
    } catch (e) {
      log('saveCache failed: ' + (e && e.message));
    }
  }

  function getEnabledPairs() {
    const pairs = [];
    for (const g of GAME_CATALOG) {
      if (g.status === 'upcoming' || !config.enabledGames[g.id]) continue;
      const regs = config.regions[g.id] || [g.defaultRegion];
      for (const r of regs) pairs.push({ game: g, region: r, key: `${g.id}:${r}` });
    }
    return pairs;
  }

  function collectAllCachedEvents(bounds) {
    const b = bounds || getWindowBounds();
    const collected = [];
    for (const slot of Object.values(cache.slots || {})) {
      if (slot && Array.isArray(slot.events)) collected.push(...slot.events);
    }
    return dedupeEvents(collected).filter((ev) => ev.date >= b.minStr && ev.date <= b.maxStr);
  }

  function snapshot() {
    const bounds = getWindowBounds();
    const allEvents = collectAllCachedEvents(bounds);
    const visibleEvents = filterVisibleEvents(allEvents, config, bounds);
    const timing = {};
    for (const [k, slot] of Object.entries(cache.slots || {})) {
      if (slot && slot.timing) timing[k] = slot.timing;
    }
    return {
      config,
      catalog: catalogMeta(),
      window: {
        today: formatDate(bounds.today),
        minDate: bounds.minStr,
        maxDate: bounds.maxStr,
        minMonth: bounds.minMonth,
        maxMonth: bounds.maxMonth,
      },
      updatedAt: cache.updatedAt,
      refreshing,
      timing,
      events: visibleEvents,
      allCachedCount: allEvents.length,
    };
  }

  async function fetchPairs(pairs) {
    if (!pairs.length) return snapshot();
    refreshing = true;
    const bounds = getWindowBounds();
    try {
      await Promise.allSettled(
        pairs.map(async ({ game, region, key }) => {
          const t0 = Date.now();
          try {
            const list = await game.fetch(region, bounds);
            const clean = dedupeEvents(Array.isArray(list) ? list : []).filter(
              (ev) => ev.date >= bounds.minStr && ev.date <= bounds.maxStr
            );
            cache.slots[key] = {
              fetchedAt: Date.now(),
              events: clean,
              timing: `${((Date.now() - t0) / 1000).toFixed(1)}s(${clean.length})`,
            };
          } catch (err) {
            // 即使偶发失败也写入 fetchedAt（保留旧事件若存在），避免每次点击 UI 死循环重试
            const prevEvents = (cache.slots[key] && Array.isArray(cache.slots[key].events)) ? cache.slots[key].events : [];
            cache.slots[key] = {
              fetchedAt: Date.now(),
              events: prevEvents,
              timing: `err:${(err && err.message) || 'fail'}`,
            };
            log(`fetch ${key} failed: ${(err && err.message) || err}`);
          }
        })
      );
      cache.updatedAt = Date.now();
      saveCache();
      log(`refreshed ${pairs.length} slot(s) -> ${Object.keys(cache.slots).length} cached slots`);
      checkAutoVoiceRemind();
    } finally {
      refreshing = false;
      const snap = snapshot();
      try { onUpdate(snap); } catch {}
    }
    return snapshot();
  }

  async function refresh(force = false) {
    if (refreshing) return snapshot();
    const now = Date.now();
    const pairs = getEnabledPairs();
    const targets = force
      ? pairs
      : pairs.filter(({ key }) => {
          const slot = cache.slots[key];
          return !slot || !slot.fetchedAt || (now - slot.fetchedAt >= CACHE_TTL_MS);
        });
    if (!targets.length) return snapshot();
    return fetchPairs(targets);
  }

  async function checkAutoVoiceRemind() {
    if (!config.autoRemind) return false;
    const todayStr = formatDate(new Date());
    if (config.remindedDate === todayStr) return false;
    const raw = buildVoiceBrief(collectAllCachedEvents(), config, { manual: false });
    if (!raw) return false;
    saveConfig({ ...config, remindedDate: todayStr });
    const text = await renderPersonaSpeech(raw, { auto: true });
    try {
      onVoiceAlert({
        text,
        speak: config.voiceEnabled === true,
        auto: true,
      });
    } catch {}
    return true;
  }

  async function speakSummaryNow() {
    const raw = buildVoiceBrief(collectAllCachedEvents(), config, { manual: true });
    const text = await renderPersonaSpeech(raw, { auto: false });
    try {
      onVoiceAlert({
        text,
        speak: config.voiceEnabled === true,
        auto: false,
      });
    } catch {}
    return { ok: true, text, spoken: config.voiceEnabled === true };
  }

  async function updateConfig(patch) {
    const prev = config;
    const merged = {
      ...prev,
      ...(patch || {}),
      enabledGames: { ...prev.enabledGames, ...((patch && patch.enabledGames) || {}) },
      regions: { ...prev.regions, ...((patch && patch.regions) || {}) },
      periodicGames: { ...prev.periodicGames, ...((patch && patch.periodicGames) || {}) },
    };
    saveConfig(merged);

    // 仅对「刚启用的、本地尚无缓存槽位」的单个 (gameId, region) 按需拉取；
    // 切换含周期副本、语音开关、勾选/取消已缓存游戏或已缓存区服 → 0 网络请求秒切！
    const missingPairs = getEnabledPairs().filter(({ key }) => {
      const slot = cache.slots[key];
      return !slot || !slot.fetchedAt;
    });
    if (missingPairs.length) {
      await fetchPairs(missingPairs);
    } else {
      const snap = snapshot();
      try { onUpdate(snap); } catch {}
    }
    return snapshot();
  }

  function start() {
    if (timer) return;
    setTimeout(() => {
      refresh(false).catch(() => {});
    }, 12000);
    timer = setInterval(() => {
      refresh(false).catch(() => {});
    }, CACHE_TTL_MS);
  }

  function stop() {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
  }

  const GAME_ALIAS_MAP = [
    { id: 'genshin', re: /原神|genshin/i },
    { id: 'starrail', re: /崩铁|星铁|星穹铁道|スターレイル|hsr|star\s*rail/i },
    { id: 'zzz', re: /绝区零|ゼンゼロ|zzz/i },
    { id: 'hi3', re: /崩坏3|崩3|崩壊3rd|hi3/i },
    { id: 'petitplanet', re: /星布谷地|petit\s*planet/i },
    { id: 'wuwa', re: /鸣潮|鳴潮|wuthering|wuwa/i },
    { id: 'arknights', re: /明日方舟(?!.*终末地)|方舟|アークナイツ|arknights/i },
    { id: 'endfield', re: /终末地|エンドフィールド|endfield/i },
    { id: 'nikke', re: /nikke|妮姬|ニケ/i },
    { id: 'gf2', re: /少前2|少女前线|ドルフロ|gf2/i },
    { id: 'reverse1999', re: /重返未来|1999|リバース/i },
    { id: 'nte', re: /异环|nte/i },
    { id: 'azurpromilia', re: /蓝色星原|旅谣|蓝色旅谣|azur\s*promilia/i },
    { id: 'bluearchive', re: /蔚蓝档案|ブルーアーカイブ|ブルアカ|blue\s*archive|\bba\b/i },
    { id: 'silverpalace', re: /白银之城|白銀の城|silver\s*palace|silverpalace/i },
    { id: 'ananta', re: /无限大|ananta/i },
  ];

  function resolveGameId(raw) {
    const s = String(raw || '').trim();
    if (!s) return '';
    const lower = s.toLowerCase();
    const direct = GAME_CATALOG.find((g) => g.id === lower || g.name.toLowerCase() === lower || g.shortName.toLowerCase() === lower);
    if (direct) return direct.id;
    const matched = GAME_ALIAS_MAP.find((a) => a.re.test(s));
    return matched ? matched.id : '';
  }

  async function setGameSubscription({ game, enabled, region } = {}) {
    const gid = resolveGameId(game);
    const meta = GAME_CATALOG.find((g) => g.id === gid);
    if (!meta) {
      return { ok: false, error: `未找到游戏「${String(game || '').trim()}」` };
    }
    const patch = {};
    if (typeof enabled === 'boolean') {
      patch.enabledGames = { [gid]: enabled };
    }
    if (region) {
      const rStr = String(region).trim().toLowerCase();
      let mapped = rStr;
      if (/^(?:global|intl|国际服|海外服|同步服)$/.test(rStr)) {
        mapped = meta.regions.some((r) => r.id === 'sync') ? 'sync' : (meta.regions.some((r) => r.id === 'asia') ? 'asia' : meta.defaultRegion);
      } else if (/^(?:国服|大陆服|cn)$/.test(rStr)) {
        mapped = meta.regions.some((r) => r.id === 'cn') ? 'cn' : meta.defaultRegion;
      } else if (/^(?:日服|jp)$/.test(rStr)) {
        mapped = meta.regions.some((r) => r.id === 'jp') ? 'jp' : meta.defaultRegion;
      } else if (/^(?:亚服|asia)$/.test(rStr)) {
        mapped = meta.regions.some((r) => r.id === 'asia') ? 'asia' : meta.defaultRegion;
      } else if (/^(?:台服|tw)$/.test(rStr)) {
        mapped = meta.regions.some((r) => r.id === 'tw') ? 'tw' : meta.defaultRegion;
      }
      if (meta.regions.some((r) => r.id === mapped)) {
        patch.regions = { [gid]: [mapped] };
      }
    }
    const snap = await updateConfig(patch);
    return {
      ok: true,
      gameId: gid,
      gameName: meta.name,
      enabled: Boolean(snap && snap.config && snap.config.enabledGames && snap.config.enabledGames[gid]),
      regions: (snap && snap.config && snap.config.regions && snap.config.regions[gid]) || [meta.defaultRegion],
      configFile,
    };
  }

  async function formatBriefForChat(queryText = '') {
    const q = String(queryText || '');
    const matchedIds = GAME_ALIAS_MAP.filter((a) => a.re.test(q)).map((a) => a.id);
    const wantRegion = /日服|jp|日本|ブルーアーカイブ|ブルアカ/i.test(q)
      ? 'jp'
      : (/国际服|全球服|海外服|global|sync/i.test(q)
        ? (matchedIds.includes('silverpalace') ? 'sync' : 'asia')
        : (/亚服|asia/i.test(q) ? 'asia' : (/国服|cn/i.test(q) ? 'cn' : (/台服|tw/i.test(q) ? 'tw' : ''))));

    // 若缓存过期超过 30 分钟或所问游戏尚无槽位，按需实时刷新
    const targetPairs = [];
    const nowMs = Date.now();
    const targetIds = matchedIds.length ? matchedIds : GAME_CATALOG.filter((g) => g.status !== 'upcoming' && config.enabledGames[g.id]).map((g) => g.id);
    for (const gid of targetIds) {
      const g = GAME_CATALOG.find((x) => x.id === gid);
      if (!g || g.status === 'upcoming') continue;
      const regs = wantRegion && g.regions.some((r) => r.id === wantRegion)
        ? [wantRegion]
        : (g.regionMode === 'selectable' ? (Array.isArray(config.regions[gid]) ? config.regions[gid] : [g.defaultRegion]) : [g.defaultRegion]);
      for (const r of regs) {
        const key = `${gid}:${r}`;
        const slot = cache.slots[key];
        if (!slot || !slot.fetchedAt || (nowMs - slot.fetchedAt) > 30 * 60 * 1000) {
          targetPairs.push({ game: g, region: r, key });
        }
      }
    }
    if (targetPairs.length) {
      try { await fetchPairs(targetPairs); } catch {}
    }

    const nowDt = new Date();
    const today = new Date(nowDt.getFullYear(), nowDt.getMonth(), nowDt.getDate());
    const todayStr = formatDate(today);
    const tzInfo = getUserTimeZoneInfo();
    const lines = [`当前日期：${todayStr}｜用户本机时区：${tzInfo.label}（以下全部时间均已自动换算为用户当地时间）`];
    for (const gid of targetIds) {
      const g = GAME_CATALOG.find((x) => x.id === gid);
      if (!g || g.status === 'upcoming') continue;
      const regs = wantRegion && g.regions.some((r) => r.id === wantRegion)
        ? [wantRegion]
        : (g.regionMode === 'selectable' ? (Array.isArray(config.regions[gid]) ? config.regions[gid] : [g.defaultRegion]) : [g.defaultRegion]);
      for (const r of regs) {
        const slot = cache.slots[`${gid}:${r}`];
        const regObj = g.regions.find((x) => x.id === r);
        const regLbl = g.regionMode === 'selectable' && regObj ? `（${regObj.label}）` : '';
        const evs = ((slot && slot.events) || []).filter((e) => {
          const d = parseDateStr(e.date);
          if (!d) return false;
          const dd = diffDays(d, today);
          if (dd >= -1 && dd <= 21) return true;
          const ed = e.endDate ? parseDateStr(e.endDate) : null;
          return !!(ed && diffDays(ed, today) >= 0 && dd < 0);
        }).sort((a, b) => String(a.date).localeCompare(String(b.date)));
        if (!evs.length) continue;
        const items = evs.slice(0, 6).map((e) => {
          const dd = diffDays(parseDateStr(e.date), today);
          const ed = e.endDate ? parseDateStr(e.endDate) : null;
          const isOngoing = dd < 0 && ed && diffDays(ed, today) >= 0;
          const rel = isOngoing ? '进行中' : (dd === 0 ? '今天' : (dd === 1 ? '明天' : (dd === 2 ? '后天' : (dd < 0 ? '昨天' : `${dd}天后`))));
          const range = e.endDate ? `${e.date}~${e.endDate}` : e.date;
          return `${range}(${rel}) ${e.title}`;
        });
        lines.push(`- ${g.name}${regLbl}：${items.join('；')}`);
      }
    }
    return lines.length > 1 ? lines.join('\n') : '';
  }

  return {
    start,
    stop,
    getSnapshot: snapshot,
    refresh,
    updateConfig,
    resolveGameId,
    setGameSubscription,
    speakSummaryNow,
    formatBriefForChat,
    buildVoiceBrief: (opts) => buildVoiceBrief(collectAllCachedEvents(), config, opts),
  };
}

module.exports = {
  GAME_CATALOG,
  createGameCalendarService,
  getWindowBounds,
  buildVoiceBrief,
};
