'use strict';

/**
 * Per-Server SLG Tracker for Desktop FishPet (《三国：谋定天下》 & 《率土之滨》)
 * ----------------------------------------------------------------------------
 * Independent multi-server profiles: each server keeps its own game, server ID,
 * season/scenario, opening date (Day N + 48h newbie countdown), hegemony status,
 * hero box notes, and server-scoped battle/siege/switch reminders.
 * Also fetches live official notices from NetEase STZB & Bilibili Sanmou APIs
 * and highlights announcements matching any bound server number.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const GAMES = {
  sanmou: {
    id: 'sanmou',
    name: '三国：谋定天下',
    short: '三谋',
    officialUrl: 'https://game.bilibili.com/nslg/',
  },
  stzb: {
    id: 'stzb',
    name: '率土之滨',
    short: '率土',
    officialUrl: 'https://stzb.163.com/news/',
  },
};

function readJsonSafe(file, fallback) {
  try {
    if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {}
  return fallback;
}

function writeJsonAtomic(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp.${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, file);
}

function detectGameId(text) {
  const t = String(text || '').toLowerCase();
  if (/三谋|三国[:：]?谋定天下|谋定天下|sanmou|nslg/i.test(t)) return 'sanmou';
  if (/率土(?:之滨)?|stzb/i.test(t)) return 'stzb';
  return '';
}

function parseDateYmd(raw, nowMs = Date.now()) {
  const s = String(raw || '').trim();
  if (!s) return '';
  const now = new Date(nowMs);
  const curY = now.getFullYear();
  let m = s.match(/(20\d{2})[-/.年](\d{1,2})[-/.月](\d{1,2})/);
  if (m) return `${m[1]}-${String(m[2]).padStart(2, '0')}-${String(m[3]).padStart(2, '0')}`;
  m = s.match(/(\d{1,2})[-/.月](\d{1,2})日?/);
  if (m) {
    const mo = Number(m[1]);
    const da = Number(m[2]);
    if (mo >= 1 && mo <= 12 && da >= 1 && da <= 31) {
      let yr = curY;
      const cand = new Date(curY, mo - 1, da).getTime();
      if (cand - nowMs > 180 * 86400000) yr = curY - 1;
      else if (nowMs - cand > 180 * 86400000) yr = curY + 1;
      return `${yr}-${String(mo).padStart(2, '0')}-${String(da).padStart(2, '0')}`;
    }
  }
  if (/今天|今日/.test(s)) return `${curY}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  if (/昨天|昨日/.test(s)) {
    const y = new Date(nowMs - 86400000);
    return `${y.getFullYear()}-${String(y.getMonth() + 1).padStart(2, '0')}-${String(y.getDate()).padStart(2, '0')}`;
  }
  if (/明天|明日/.test(s)) {
    const tm = new Date(nowMs + 86400000);
    return `${tm.getFullYear()}-${String(tm.getMonth() + 1).padStart(2, '0')}-${String(tm.getDate()).padStart(2, '0')}`;
  }
  return '';
}

function calcServerTimeline(openDateYmd, nowMs = Date.now()) {
  if (!openDateYmd) return { dayNum: null, newbieHoursLeft: null, label: '未设开服日' };
  const m = String(openDateYmd).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return { dayNum: null, newbieHoursLeft: null, label: '未设开服日' };
  const openMs = Date.parse(`${m[1]}-${m[2]}-${m[3]}T10:00:00+08:00`);
  if (!Number.isFinite(openMs)) return { dayNum: null, newbieHoursLeft: null, label: '未设开服日' };
  const diffMs = nowMs - openMs;
  if (diffMs < 0) {
    const hrs = Math.ceil(Math.abs(diffMs) / 3600000);
    return {
      dayNum: 0,
      newbieHoursLeft: 48,
      label: hrs <= 48 ? `距开服约 ${hrs} 小时` : `${openDateYmd} 开服`,
    };
  }
  const dayNum = Math.floor(diffMs / 86400000) + 1;
  const elapsedHours = diffMs / 3600000;
  const newbieHoursLeft = elapsedHours < 48 ? Math.max(1, Math.ceil(48 - elapsedHours)) : 0;
  return {
    dayNum,
    newbieHoursLeft,
    label: `开服第 ${dayNum} 天${newbieHoursLeft > 0 ? ` · 新手期剩 ~${newbieHoursLeft}h` : ''}`,
  };
}

function parseReminderTimeMs(text, nowMs = Date.now()) {
  const s = String(text || '').trim();
  const now = new Date(nowMs);
  const relM = s.match(/(\d+)\s*(?:分钟|分)\s*后/);
  if (relM) return nowMs + Number(relM[1]) * 60000;
  const relH = s.match(/(\d+(?:\.\d+)?)\s*(?:小时|钟头)\s*后/);
  if (relH) return nowMs + Math.round(Number(relH[1]) * 3600000);

  let dayOffset = 0;
  const explicitDate = parseDateYmd(s, nowMs);
  if (!explicitDate) {
    if (/后天/.test(s)) dayOffset = 2;
    else if (/明天|明早|明晚|明日/.test(s)) dayOffset = 1;
    else {
      const wkM = s.match(/(?:下)?(?:周|星期)([一二三四五六日天])/);
      if (wkM) {
        const wkMap = { 日: 0, 天: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6 };
        const curDow = now.getDay();
        let diff = (wkMap[wkM[1]] - curDow + 7) % 7;
        if (diff === 0 || /下(?:周|星期)/.test(wkM[0])) diff += 7;
        dayOffset = diff;
      }
    }
  }
  let hour = null;
  let minute = 0;
  const hmM = s.match(/(\d{1,2})\s*[:：]\s*(\d{2})/);
  if (hmM) {
    hour = Number(hmM[1]);
    minute = Number(hmM[2]);
  } else {
    const chM = s.match(/(早上|上午|中午|下午|傍晚|晚上|今晚|明晚|夜里|凌晨)?\s*(\d{1,2})\s*点\s*(?:(半)|(\d{1,2})\s*分?)?/);
    if (chM) {
      hour = Number(chM[2]);
      minute = chM[3] ? 30 : (chM[4] ? Number(chM[4]) : 0);
      if (/下午|傍晚|晚上|今晚|明晚|夜里/.test(chM[1] || '') && hour >= 1 && hour <= 11) hour += 12;
    }
  }
  if (hour == null || hour < 0 || hour > 23 || minute < 0 || minute > 59) return 0;
  let y = now.getFullYear();
  let mo = now.getMonth();
  let da = now.getDate() + dayOffset;
  if (explicitDate) {
    const dm = explicitDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (dm) { y = Number(dm[1]); mo = Number(dm[2]) - 1; da = Number(dm[3]); }
  }
  const target = new Date(y, mo, da, hour, minute, 0, 0).getTime();
  if (!explicitDate && dayOffset === 0 && target <= nowMs + 15000) return target + 86400000;
  return target;
}

async function fetchStzbOfficialNews() {
  try {
    const res = await fetch('https://stzb.163.com/news/index.html', {
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' },
      signal: AbortSignal.timeout(9000),
    });
    if (!res.ok) return [];
    const buf = Buffer.from(await res.arrayBuffer());
    let html = '';
    try { html = new TextDecoder('gb18030').decode(buf); } catch { html = buf.toString('utf8'); }
    const items = [];
    for (const m of html.matchAll(/<a[^>]+href="(https?:\/\/stbj\.163\.com\/timeline\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)) {
      const url = m[1];
      const rawText = m[2].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
      const dateM = url.match(/m(20\d{2})(\d{2})(\d{2})/);
      const date = dateM ? `${dateM[1]}-${dateM[2]}-${dateM[3]}` : '';
      const cleaned = rawText
        .replace(/^(?:新闻|公告|维护|活动)\s+\d{2}-\d{2}\s*/, '')
        .replace(/\s*各位主公.*$/, '')
        .trim();
      const title = (cleaned || rawText).slice(0, 72);
      if (title && !items.some((x) => x.url === url)) items.push({ game: 'stzb', date, title, url });
      if (items.length >= 10) break;
    }
    return items;
  } catch {
    return [];
  }
}

async function fetchSanmouOfficialNews() {
  const items = [];
  try {
    const res = await fetch('https://line1-h5-pc-api.biligame.com/game/detail/content?game_base_id=110267', {
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' },
      signal: AbortSignal.timeout(9000),
    });
    if (res.ok) {
      const j = await res.json();
      const d = (j && j.data) || {};
      const ver = d.android_version || d.ios_version || '';
      const upd = String(d.android_latest_update || d.ios_latest_update || '').replace(/\s+/g, ' ').trim();
      const updTime = String(d.android_latest_update_time || d.ios_latest_update_time || '').slice(0, 10);
      if (upd) {
        items.push({
          game: 'sanmou',
          date: updTime || '',
          title: `${ver ? `[v${ver}] ` : ''}${upd.slice(0, 78)}`,
          url: 'https://game.bilibili.com/nslg/',
        });
      }
    }
  } catch {}
  return items;
}

function createSlgTrackerService({ userDataDir, onReminderFired, onChanged, log } = {}) {
  const storeFile = path.join(userDataDir || __dirname, 'slg-tracker.json');
  const newsFile = path.join(userDataDir || __dirname, 'slg-news-cache.json');
  const logFn = typeof log === 'function' ? log : () => {};

  let state = readJsonSafe(storeFile, { activeServerId: '', servers: [], reminders: [] });
  if (!Array.isArray(state.servers)) state.servers = [];
  if (!Array.isArray(state.reminders)) state.reminders = [];
  let news = readJsonSafe(newsFile, { updatedAt: 0, stzb: [], sanmou: [] });

  function saveState() {
    writeJsonAtomic(storeFile, state);
    if (typeof onChanged === 'function') {
      try { onChanged(getSnapshot()); } catch {}
    }
  }

  function bindServer({ game, server, season = 'S1', openDate = '', hegemony = '' } = {}) {
    const gId = game === 'stzb' || game === 'sanmou' ? game : detectGameId(game);
    const srv = String(server || '').trim();
    if (!gId || !srv) return { ok: false, error: '请填写游戏（三谋/率土）和区服号' };
    const cleanDate = parseDateYmd(openDate) || String(openDate || '').trim();
    const existing = state.servers.find((s) => s.game === gId && s.server === srv);
    let item;
    if (existing) {
      if (season) existing.season = String(season).trim();
      if (cleanDate) existing.openDate = cleanDate;
      if (hegemony) existing.hegemony = String(hegemony).trim();
      existing.updatedAt = Date.now();
      item = existing;
    } else {
      item = {
        id: 'srv_' + crypto.randomBytes(4).toString('hex'),
        game: gId,
        server: srv,
        season: String(season || 'S1').trim(),
        openDate: cleanDate,
        hegemony: String(hegemony || '').trim(),
        boxSummary: '',
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      state.servers.push(item);
    }
    state.activeServerId = item.id;
    saveState();
    return { ok: true, item, snapshot: getSnapshot() };
  }

  function unbindServer(serverIdOrName) {
    const q = String(serverIdOrName || '').trim();
    const target = state.servers.find((s) => s.id === q || s.server === q || (q && s.server.includes(q)));
    if (!target) return { ok: false, error: '未找到对应区服' };
    state.servers = state.servers.filter((s) => s.id !== target.id);
    state.reminders = state.reminders.filter((r) => r.serverId !== target.id);
    if (state.activeServerId === target.id) {
      state.activeServerId = state.servers[0] ? state.servers[0].id : '';
    }
    saveState();
    return { ok: true, removed: target, snapshot: getSnapshot() };
  }

  function switchServer(serverIdOrName) {
    const q = String(serverIdOrName || '').trim();
    const gId = detectGameId(q);
    const target = state.servers.find((s) => s.id === q || s.server === q || (q && s.server.includes(q)))
      || (gId ? state.servers.find((s) => s.game === gId) : null);
    if (!target) return { ok: false, error: '未找到对应区服' };
    state.activeServerId = target.id;
    saveState();
    return { ok: true, active: target, snapshot: getSnapshot() };
  }

  function updateServer(serverId, patch = {}) {
    const target = state.servers.find((s) => s.id === serverId)
      || state.servers.find((s) => s.id === state.activeServerId)
      || state.servers[0];
    if (!target) return { ok: false, error: '请先绑定区服' };
    if (patch.season != null) target.season = String(patch.season).trim().slice(0, 40);
    if (patch.openDate != null) target.openDate = parseDateYmd(patch.openDate) || String(patch.openDate).trim();
    if (patch.hegemony != null) target.hegemony = String(patch.hegemony).trim().slice(0, 60);
    if (patch.boxSummary != null) target.boxSummary = String(patch.boxSummary).trim().slice(0, 260);
    target.updatedAt = Date.now();
    saveState();
    return { ok: true, item: target, snapshot: getSnapshot() };
  }

  function addReminder({ serverId, label, dueAt } = {}) {
    const ts = Number(dueAt) || 0;
    if (!ts || ts <= Date.now()) return { ok: false, error: '提醒时间需晚于当前时间' };
    const sv = state.servers.find((s) => s.id === serverId)
      || state.servers.find((s) => s.id === state.activeServerId)
      || state.servers[0];
    const rec = {
      id: 'slgrem_' + crypto.randomBytes(4).toString('hex'),
      serverId: sv ? sv.id : '',
      serverLabel: sv ? `【${GAMES[sv.game].short}】${sv.server}` : '【SLG】',
      label: String(label || '打城/开关集合').trim().slice(0, 80),
      dueAt: ts,
      fired: false,
      createdAt: Date.now(),
    };
    state.reminders.push(rec);
    saveState();
    return { ok: true, item: rec, snapshot: getSnapshot() };
  }

  function deleteReminder(remId) {
    state.reminders = state.reminders.filter((r) => r.id !== remId);
    saveState();
    return { ok: true, snapshot: getSnapshot() };
  }

  async function refreshNews({ force = false } = {}) {
    const now = Date.now();
    if (!force && news.updatedAt && (now - news.updatedAt) < 20 * 60 * 1000 && (news.stzb.length || news.sanmou.length)) {
      return { ok: true, news, snapshot: getSnapshot() };
    }
    const [stzb, sanmou] = await Promise.all([fetchStzbOfficialNews(), fetchSanmouOfficialNews()]);
    news = {
      updatedAt: now,
      stzb: stzb.length ? stzb : (news.stzb || []),
      sanmou: sanmou.length ? sanmou : (news.sanmou || []),
    };
    writeJsonAtomic(newsFile, news);
    logFn(`refreshed news stzb=${news.stzb.length} sanmou=${news.sanmou.length}`);
    if (typeof onChanged === 'function') {
      try { onChanged(getSnapshot()); } catch {}
    }
    return { ok: true, news, snapshot: getSnapshot() };
  }

  function getSnapshot() {
    const enrichedServers = state.servers.map((sv) => {
      const g = GAMES[sv.game] || { short: sv.game, name: sv.game };
      const tl = calcServerTimeline(sv.openDate);
      const bare = String(sv.server || '').replace(/[区服]/g, '').trim();
      const gNews = (sv.game === 'stzb' ? news.stzb : news.sanmou) || [];
      const matchedNotices = bare.length >= 2 ? gNews.filter((n) => n.title.includes(bare)) : [];
      return {
        ...sv,
        gameShort: g.short,
        gameName: g.name,
        timeline: tl,
        matchedNotices: matchedNotices.slice(0, 3),
      };
    });
    const active = enrichedServers.find((s) => s.id === state.activeServerId) || enrichedServers[0] || null;
    const activeReminders = state.reminders
      .filter((r) => !r.fired)
      .sort((a, b) => a.dueAt - b.dueAt)
      .slice(0, 12);
    return {
      ok: true,
      activeServerId: active ? active.id : '',
      activeServer: active,
      servers: enrichedServers,
      reminders: activeReminders,
      news: {
        updatedAt: news.updatedAt || 0,
        stzb: (news.stzb || []).slice(0, 5),
        sanmou: (news.sanmou || []).slice(0, 5),
      },
    };
  }

  function parseNaturalBind(text) {
    const s = String(text || '').trim();
    const gId = detectGameId(s);
    if (!gId) return null;
    let rest = s
      .replace(/^(?:帮我|请)?(?:绑定|登记|新增|添加|录入|建档|设置)\s*/i, '')
      .replace(/三国[:：]?谋定天下|谋定天下|三谋|率土之滨|率土|sanmou|stzb/gi, '')
      .trim();
    let openDate = '';
    const dateM = rest.match(/(?:开服(?:日|日期|时间)?[:：\s]*)?((?:20\d{2}[-/.年])?\d{1,2}[-/.月]\d{1,2}日?|今天|昨天|明天)/);
    if (dateM) {
      openDate = parseDateYmd(dateM[1]);
      rest = rest.replace(dateM[0], ' ').replace(/开服(?:日|日期|时间)?/g, ' ').trim();
    }
    let server = '';
    const srvM = rest.match(/([A-Za-z]?\d{1,5}\s*[区服]|[\u4e00-\u9fa5]{2,8}\d{0,4}[区服]|[XxSs]\d{2,5})/);
    if (srvM) {
      server = srvM[1].replace(/\s+/g, '');
      rest = rest.replace(srvM[0], ' ').trim();
    }
    let season = '';
    const seaM = rest.match(/(?:赛季|剧本)[:：\s]*([^\s,，]+)|([Ss]\d+(?:[-·\s]?[\u4e00-\u9fa5]{2,8})?|(?:征服|问鼎|备战|爽玩版|时代版|铁城雄兵|百家纵横|八阵图|烽火连城|群雄讨董|汉祚黄天)[^\s,，]{0,12})/);
    if (seaM) {
      season = (seaM[1] || seaM[2] || '').trim();
      rest = rest.replace(seaM[0], ' ').trim();
    }
    const tokens = rest.split(/[\s,，]+/).filter(Boolean);
    if (!server && tokens.length) server = tokens.shift();
    if (!season && tokens.length) season = tokens.join(' ');
    if (!server) return null;
    return { game: gId, server, season: season || 'S1', openDate };
  }

  async function tryHandleChatCommand(rawText) {
    const t = String(rawText || '').trim();
    if (!t) return null;

    if (/^(?:帮我|请)?(?:绑定|登记|添加|新增|录入|建档)/.test(t) && detectGameId(t)) {
      const parsed = parseNaturalBind(t);
      if (!parsed) {
        return '格式差一点点哦～试试发：`绑定三谋 888区 S3问鼎 开服12-20` 或 `绑定率土 X2345区 征服-百家纵横`！';
      }
      const r = bindServer(parsed);
      if (!r.ok) return r.error;
      refreshNews().catch(() => {});
      const tl = calcServerTimeline(r.item.openDate);
      return `⚔️ 已独立建档 **【${GAMES[r.item.game].short}】${r.item.server}**（${r.item.season} · ${tl.label}）！已同步显示在「今日」页的区服管家卡片里，不同区服完全独立互不串台～`;
    }

    if (/^(?:帮我|请)?(?:切换|切到)\s*(?:区服|三谋|率土)/.test(t)) {
      const arg = t.replace(/^(?:帮我|请)?(?:切换|切到)\s*(?:区服)?\s*/, '').trim();
      const r = switchServer(arg);
      if (!r.ok) return '没找到对应的已绑定区服哦～可以先发 `我的区服` 看看！';
      return `🔄 已切换当前活跃区服为 **【${GAMES[r.active.game].short}】${r.active.server}**（${r.active.season} · ${calcServerTimeline(r.active.openDate).label}）。`;
    }

    if (/^(?:帮我|请)?(?:解绑|删除)\s*(?:区服|三谋|率土)/.test(t)) {
      const arg = t.replace(/^(?:帮我|请)?(?:解绑|删除)\s*(?:区服|三谋|率土)?\s*/, '').trim();
      const r = unbindServer(arg || state.activeServerId);
      if (!r.ok) return r.error;
      return `🗑️ 已解绑 **【${GAMES[r.removed.game].short}】${r.removed.server}**。`;
    }

    if (/^(?:帮我|请)?(?:更新|修改)\s*(?:霸业|赛季|剧本|开服日)/.test(t)) {
      const gId = detectGameId(t);
      const sv = state.servers.find((s) => t.includes(s.server))
        || (gId ? state.servers.find((s) => s.game === gId) : null)
        || state.servers.find((s) => s.id === state.activeServerId);
      if (!sv) return '还没有绑定区服哦，先发 `绑定三谋 888区 S1` 建个档吧！';
      if (/开服日/.test(t)) {
        const ymd = parseDateYmd(t);
        if (!ymd) return '没识别到日期～例如 `更新开服日 三谋 12-20`。';
        updateServer(sv.id, { openDate: ymd });
        return `✅ 已更新 **【${GAMES[sv.game].short}】${sv.server}** 开服日为 ${ymd}（${calcServerTimeline(ymd).label}）。`;
      }
      const val = t.replace(/^(?:帮我|请)?(?:更新|修改)\s*(?:霸业|赛季|剧本)\s*/, '').replace(/三谋|率土之滨|率土/g, '').replace(sv.server, '').trim();
      if (!val) return '请写明要更新的内容哦，比如 `更新霸业 三谋 洛阳已开`。';
      updateServer(sv.id, /霸业/.test(t) ? { hegemony: val } : { season: val });
      return `✅ 已更新 **【${GAMES[sv.game].short}】${sv.server}** → ${val}`;
    }

    if (/(?:三谋|率土)/.test(t) && /(?:提醒|打城|开关|攻城|洛阳|集合|新手期)/.test(t) && /(?:\d{1,2}\s*[:：]\s*\d{2}|\d{1,2}\s*点|\d+\s*(?:分钟|小时)后)/.test(t)) {
      const dueAt = parseReminderTimeMs(t);
      if (!dueAt || dueAt <= Date.now()) return '没听清具体时间哦～比如 `三谋 明晚20:00 打洛阳提醒`。';
      const gId = detectGameId(t);
      const sv = state.servers.find((s) => t.includes(s.server))
        || (gId ? state.servers.find((s) => s.game === gId) : null)
        || state.servers.find((s) => s.id === state.activeServerId);
      const r = addReminder({ serverId: sv ? sv.id : '', label: t.replace(/提醒我?/g, '').trim(), dueAt });
      if (!r.ok) return r.error;
      const when = new Date(dueAt).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
      return `⏰ 已定好 **${r.item.serverLabel}** 本服排期提醒（${when}）：${r.item.label}，到点桌宠准时喊你！`;
    }

    if (/(?:查|看|刷新)?(?:三谋|率土)(?:官方)?(?:公告|维护|合服|更新)/.test(t)) {
      const gId = detectGameId(t);
      await refreshNews({ force: true });
      const snap = getSnapshot();
      const list = gId === 'stzb' ? snap.news.stzb : snap.news.sanmou;
      const g = GAMES[gId];
      if (!list.length) return `📢 **${g.name}** 官网暂未拉到新条目，可直看：${g.officialUrl}`;
      return [
        `📢 **${g.name} · 最新官方公告**`,
        ...list.slice(0, 5).map((n) => `• ${n.date ? `[${n.date}] ` : ''}${n.title}`),
      ].join('\n');
    }

    if (/^(?:我的区服|查区服|区服列表|查三谋|查率土)$/.test(t)) {
      const snap = getSnapshot();
      if (!snap.servers.length) {
        return '⚔️ 还没有绑定三谋或率土区服哦～可以直接发 `绑定三谋 888区 S3问鼎 开服12-20` 或去「今日」页点「＋ 绑区服」录入！';
      }
      return [
        `⚔️ **你的 SLG 独立区服档案（共 ${snap.servers.length} 个）**`,
        ...snap.servers.map((sv) => `${sv.id === snap.activeServerId ? '⭐ ' : '• '}【${sv.gameShort}】${sv.server} · ${sv.season}（${sv.timeline.label}${sv.hegemony ? ` · 霸业：${sv.hegemony}` : ''}）`),
      ].join('\n');
    }

    return null;
  }

  function getActivePromptContext() {
    if (!state.servers.length) return '';
    const lines = state.servers.map((sv) => {
      const g = GAMES[sv.game] || { name: sv.game };
      const tl = calcServerTimeline(sv.openDate);
      return `${sv.id === state.activeServerId ? '[当前]' : ''}《${g.name}》${sv.server}｜赛季/剧本:${sv.season}｜${tl.label}${sv.hegemony ? `｜霸业:${sv.hegemony}` : ''}`;
    });
    return `【用户已绑定的独立SLG区服档案（回答三谋/率土配队与策略时必须严格按对应区服的赛季/剧本过滤武将和战法）】${lines.join('；')}`;
  }

  const tickTimer = setInterval(() => {
    const now = Date.now();
    let changed = false;
    for (const r of state.reminders) {
      if (r.fired || !r.dueAt || r.dueAt > now) continue;
      r.fired = true;
      changed = true;
      if (typeof onReminderFired === 'function') {
        try { onReminderFired(r); } catch {}
      }
    }
    if (changed) {
      state.reminders = state.reminders.filter((r) => !r.fired || (now - r.dueAt) < 7 * 86400000);
      saveState();
    }
  }, 30_000);
  if (tickTimer && typeof tickTimer.unref === 'function') tickTimer.unref();
  setTimeout(() => { refreshNews().catch(() => {}); }, 8000);

  return {
    bindServer,
    unbindServer,
    switchServer,
    updateServer,
    addReminder,
    deleteReminder,
    refreshNews,
    getSnapshot,
    tryHandleChatCommand,
    getActivePromptContext,
    stop: () => clearInterval(tickTimer),
  };
}

module.exports = { createSlgTrackerService, calcServerTimeline, parseDateYmd, parseReminderTimeMs };
