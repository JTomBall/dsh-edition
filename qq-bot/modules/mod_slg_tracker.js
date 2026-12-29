'use strict';

/**
 * Per-Server SLG Assistant for Sandboxed QQ Bot (《三国：谋定天下》 & 《率土之滨》)
 * -------------------------------------------------------------------------------
 * - Strictly isolated per user/group inside `~/qq-bot-stack/data/slg-tracker/`
 * - Independent profiles per server (`game` + `server` + `season` + `openDate` + `hegemony` + `boxSummary` + `reminders`)
 * - Live official announcements:
 *     * 率土之滨: https://stzb.163.com/news/index.html (stbj.163.com/timeline/*)
 *     * 三国：谋定天下: https://line1-h5-pc-api.biligame.com/game/detail/content?game_base_id=110267
 * - Server-number keyword matching on announcements (merge / settlement / maintenance)
 * - Season-locked AI team building & screenshot OCR box/battle analysis
 * - Server-scoped siege/switch/opening reminders with background push ticker
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const GAMES = {
  sanmou: {
    id: 'sanmou',
    name: '三国：谋定天下',
    short: '三谋',
    aliases: ['三谋', '三国谋定天下', '三国：谋定天下', '谋定天下', 'sanmou', 'nslg'],
    officialUrl: 'https://game.bilibili.com/nslg/',
  },
  stzb: {
    id: 'stzb',
    name: '率土之滨',
    short: '率土',
    aliases: ['率土', '率土之滨', 'stzb'],
    officialUrl: 'https://stzb.163.com/news/',
  },
};

function readJsonSafe(file, fallback) {
  try {
    if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {}
  return fallback;
}

function writeJsonAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp.${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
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
  if (m) {
    return `${m[1]}-${String(m[2]).padStart(2, '0')}-${String(m[3]).padStart(2, '0')}`;
  }
  m = s.match(/(\d{1,2})[-/.月](\d{1,2})日?/);
  if (m) {
    const mo = Number(m[1]);
    const da = Number(m[2]);
    if (mo >= 1 && mo <= 12 && da >= 1 && da <= 31) {
      // Pick closest year within +-6 months
      let yr = curY;
      const cand = new Date(curY, mo - 1, da).getTime();
      if (cand - nowMs > 180 * 86400000) yr = curY - 1;
      else if (nowMs - cand > 180 * 86400000) yr = curY + 1;
      return `${yr}-${String(mo).padStart(2, '0')}-${String(da).padStart(2, '0')}`;
    }
  }
  if (/今天|今日/.test(s)) {
    return `${curY}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  }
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
  // Standard CN SLG opening time is 10:00 CST (+08:00)
  const openMs = Date.parse(`${m[1]}-${m[2]}-${m[3]}T10:00:00+08:00`);
  if (!Number.isFinite(openMs)) return { dayNum: null, newbieHoursLeft: null, label: '未设开服日' };
  const diffMs = nowMs - openMs;
  if (diffMs < 0) {
    const hrs = Math.ceil(Math.abs(diffMs) / 3600000);
    return {
      dayNum: 0,
      newbieHoursLeft: 48,
      label: hrs <= 48 ? `距开服还有约 ${hrs} 小时` : `将于 ${openDateYmd} 开服`,
    };
  }
  const dayNum = Math.floor(diffMs / 86400000) + 1;
  const elapsedHours = diffMs / 3600000;
  const newbieHoursLeft = elapsedHours < 48 ? Math.max(1, Math.ceil(48 - elapsedHours)) : 0;
  const newbieTag = newbieHoursLeft > 0 ? ` · 新手期剩 ~${newbieHoursLeft}h` : '';
  return {
    dayNum,
    newbieHoursLeft,
    label: `开服第 ${dayNum} 天${newbieTag}`,
  };
}

function parseReminderTimeMs(text, nowMs = Date.now()) {
  const s = String(text || '').trim();
  const now = new Date(nowMs);
  // Relative: "30分钟后" / "2小时后"
  const relM = s.match(/(\d+)\s*(?:分钟|分)\s*后/);
  if (relM) return nowMs + Number(relM[1]) * 60000;
  const relH = s.match(/(\d+(?:\.\d+)?)\s*(?:小时|钟头)\s*后/);
  if (relH) return nowMs + Math.round(Number(relH[1]) * 3600000);

  // Absolute date + HH:MM or X点Y分
  let dayOffset = 0;
  let explicitDate = parseDateYmd(s, nowMs);
  if (!explicitDate) {
    if (/后天/.test(s)) dayOffset = 2;
    else if (/明天|明早|明晚|明日/.test(s)) dayOffset = 1;
    else {
      const wkM = s.match(/(?:下)?(?:周|星期)([一二三四五六日天])/);
      if (wkM) {
        const wkMap = { 日: 0, 天: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6 };
        const targetDow = wkMap[wkM[1]];
        const curDow = now.getDay();
        let diff = (targetDow - curDow + 7) % 7;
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
      const period = chM[1] || '';
      if (/下午|傍晚|晚上|今晚|明晚|夜里/.test(period) && hour >= 1 && hour <= 11) hour += 12;
    }
  }
  if (hour == null || hour < 0 || hour > 23 || minute < 0 || minute > 59) return 0;

  let baseY = now.getFullYear();
  let baseM = now.getMonth();
  let baseD = now.getDate() + dayOffset;
  if (explicitDate) {
    const dm = explicitDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (dm) {
      baseY = Number(dm[1]);
      baseM = Number(dm[2]) - 1;
      baseD = Number(dm[3]);
    }
  }
  const target = new Date(baseY, baseM, baseD, hour, minute, 0, 0).getTime();
  if (!explicitDate && dayOffset === 0 && target <= nowMs + 15000) {
    return target + 86400000;
  }
  return target;
}

async function fetchStzbOfficialNews() {
  try {
    const res = await fetch('https://stzb.163.com/news/index.html', {
      headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)' },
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
      // Extract clean title without leading "新闻 12-28 " and body snippet
      const cleaned = rawText
        .replace(/^(?:新闻|公告|维护|活动)\s+\d{2}-\d{2}\s*/, '')
        .replace(/\s*各位主公.*$/, '')
        .trim();
      const title = (cleaned || rawText).slice(0, 72);
      if (title && !items.some((x) => x.url === url)) {
        items.push({ game: 'stzb', date, title, url });
      }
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
      headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)' },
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

function createSlgTrackerModule({ dataDir, sendQqPrivate, sendQqGroup, log }) {
  const slgDir = path.join(dataDir, 'slg-tracker');
  const storeFile = path.join(slgDir, 'slg-profiles.json');
  const newsCacheFile = path.join(slgDir, 'slg-news-cache.json');
  try { fs.mkdirSync(slgDir, { recursive: true }); } catch {}

  let store = readJsonSafe(storeFile, { users: {}, reminders: [] });
  if (!store.users || typeof store.users !== 'object') store.users = {};
  if (!Array.isArray(store.reminders)) store.reminders = [];

  let newsCache = readJsonSafe(newsCacheFile, { updatedAt: 0, stzb: [], sanmou: [] });

  function saveStore() {
    writeJsonAtomic(storeFile, store);
  }

  function getUserBucket(userKey) {
    if (!store.users[userKey]) {
      store.users[userKey] = { activeServerId: '', servers: [] };
    }
    return store.users[userKey];
  }

  async function refreshNews({ force = false } = {}) {
    const now = Date.now();
    if (!force && newsCache.updatedAt && (now - newsCache.updatedAt) < 20 * 60 * 1000 && (newsCache.stzb.length || newsCache.sanmou.length)) {
      return newsCache;
    }
    const [stzb, sanmou] = await Promise.all([fetchStzbOfficialNews(), fetchSanmouOfficialNews()]);
    newsCache = {
      updatedAt: now,
      stzb: stzb.length ? stzb : (newsCache.stzb || []),
      sanmou: sanmou.length ? sanmou : (newsCache.sanmou || []),
    };
    writeJsonAtomic(newsCacheFile, newsCache);
    if (log) log(`[slg] refreshed official news: stzb=${newsCache.stzb.length}, sanmou=${newsCache.sanmou.length}`);
    return newsCache;
  }

  function findMatchingNotices(gameId, serverName) {
    const list = (gameId === 'stzb' ? newsCache.stzb : newsCache.sanmou) || [];
    const srvDigits = String(serverName || '').match(/[A-Za-z]?\d{2,5}/);
    const key = srvDigits ? srvDigits[0] : String(serverName || '').replace(/区|服/g, '').trim();
    const matched = key
      ? list.filter((x) => x.title.includes(key))
      : [];
    return { all: list, matched };
  }

  function parseBindCommand(text) {
    const s = String(text || '').trim();
    const gameId = detectGameId(s);
    if (!gameId) return null;
    // Strip command verbs and game name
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

    // Extract server identifier (e.g. "888区", "X2345区", "S1-120区", "桃园结义1区", "105服")
    let serverName = '';
    const srvM = rest.match(/([A-Za-z]?\d{1,5}\s*[区服]|[\u4e00-\u9fa5]{2,8}\d{0,4}[区服]|[XxSs]\d{2,5})/);
    if (srvM) {
      serverName = srvM[1].replace(/\s+/g, '');
      rest = rest.replace(srvM[0], ' ').trim();
    }

    // Extract season/scenario (e.g. "S1", "S3问鼎", "征服-百家纵横", "铁城雄兵", "爽玩版")
    let season = '';
    const seaM = rest.match(/(?:赛季|剧本)[:：\s]*([^\s,，]+)|([Ss]\d+(?:[-·\s]?[\u4e00-\u9fa5]{2,8})?|(?:征服|问鼎|备战|爽玩版|时代版|铁城雄兵|百家纵横|八阵图|烽火连城|群雄讨董|汉祚黄天|决胜中原|甲子狼烟|太师乱汉|兴平烽烟)[^\s,，]{0,12})/);
    if (seaM) {
      season = (seaM[1] || seaM[2] || '').trim();
      rest = rest.replace(seaM[0], ' ').trim();
    }

    // If serverName still empty, take first remaining token
    const tokens = rest.split(/[\s,，]+/).filter(Boolean);
    if (!serverName && tokens.length) serverName = tokens.shift();
    if (!season && tokens.length) season = tokens.join(' ');
    if (!serverName) return null;

    return {
      game: gameId,
      server: serverName,
      season: season || 'S1',
      openDate,
    };
  }

  function resolveServer(bucket, text) {
    const list = bucket.servers || [];
    if (!list.length) return null;
    const gameId = detectGameId(text);
    // Match by explicit server name substring
    for (const sv of list) {
      const bare = String(sv.server || '').replace(/[区服]/g, '');
      if (sv.server && text.includes(sv.server)) return sv;
      if (bare && bare.length >= 2 && text.includes(bare)) return sv;
    }
    if (gameId) {
      const byGame = list.find((s) => s.id === bucket.activeServerId && s.game === gameId)
        || list.find((s) => s.game === gameId);
      if (byGame) return byGame;
    }
    return list.find((s) => s.id === bucket.activeServerId) || list[0];
  }

  function formatOverview(userKey, filterGame = '') {
    const bucket = getUserBucket(userKey);
    const list = filterGame
      ? bucket.servers.filter((s) => s.game === filterGame)
      : bucket.servers;
    if (!list.length) {
      const gLabel = filterGame ? GAMES[filterGame].name : '三谋 / 率土';
      return [
        `⚔️ 你还没有绑定任何 **${gLabel}** 区服哦～`,
        '直接这样发给我就能一服一档独立管理（互不串台）：',
        '• `绑定三谋 888区 S3问鼎 开服12-20`',
        '• `绑定率土 X2345区 征服-百家纵横 开服12-15`',
        '',
        '绑完之后还能直接用：',
        '• `查率土公告` / `查三谋公告`（自动盯合服/维护并匹配你的区服号）',
        '• `三谋配队 姜维` / 发武将仓库或战报截图 + `配队复盘`（严格按本服赛季配将！）',
        '• `三谋 明晚20:00 打洛阳提醒`（按本服独立定时私聊提醒）',
      ].join('\n');
    }

    const lines = [`⚔️ **SLG 独立区服档案**（共 ${list.length} 个区服）`];
    for (const sv of list) {
      const g = GAMES[sv.game] || { short: sv.game, name: sv.game };
      const tl = calcServerTimeline(sv.openDate);
      const isAct = sv.id === bucket.activeServerId;
      const rems = store.reminders.filter((r) => !r.fired && r.userKey === userKey && r.serverId === sv.id);
      const { matched } = findMatchingNotices(sv.game, sv.server);
      lines.push(
        `\n${isAct ? '⭐ ' : '• '}**【${g.short}】${sv.server}** · ${sv.season || 'S1'}`
        + `\n  └ 进度：${tl.label}${sv.hegemony ? `｜霸业：${sv.hegemony}` : ''}`
        + (sv.boxSummary ? `\n  └ 武将库：${sv.boxSummary.slice(0, 70)}` : '')
        + (rems.length ? `\n  └ 待触发排期：${rems.length} 条（最近：${rems[0].label}）` : '')
        + (matched.length ? `\n  └ 🔔 命中本服公告：${matched[0].title}` : ''),
      );
    }
    lines.push('\n💡 快捷指令：`切换区服 区名` · `更新霸业 内容` · `查率土公告` · `三谋 明晚20:00 打城提醒`');
    return lines.join('\n');
  }

  function buildHelpText() {
    return [
      '⚔️ **三谋 & 率土独立区服管家使用指南**',
      '每个区服单独建档，互不串台！直接发自然语言就行：',
      '1️⃣ **绑定区服**：`绑定三谋 888区 S3问鼎 开服12-20` 或 `绑定率土 X2345区 征服-百家纵横`',
      '2️⃣ **多区切换 / 查看**：`我的区服`、`切换区服 888区`、`解绑区服 888区`',
      '3️⃣ **更新霸业 / 开服日**：`更新霸业 三谋 洛阳已开`、`更新开服日 率土 12-18`',
      '4️⃣ **官网公告盯梢**：`查率土公告` / `查三谋公告`（自动高亮命中你区服号的合服/结算/维护公告）',
      '5️⃣ **本服赛季专属配将**：`三谋配队 姜维`、`率土查战法 垒实迎击`，或发 **武将库/战报截图 + 说「配队/复盘/存武将库」**',
      '6️⃣ **本服攻城/开关定时提醒**：`三谋 明晚20:00 打洛阳提醒`、`率土 明天10:00 新手期结束提醒`',
    ].join('\n');
  }

  function match({ cleanText, imageUrls }) {
    const t = String(cleanText || '').trim();
    if (!t) return false;
    if (/^(?:slg|三谋|率土|三谋帮助|率土帮助|slg帮助|(?:帮我)?(?:看看|查一?下)?(?:我的)?区服(?:列表)?|查区服)$/i.test(t)) return true;
    if (/(?:绑定|登记|添加|新增|录入|解绑|删除|切换|修改|更新|我在).{0,8}(?:三谋|率土|区服|霸业|开服日)/i.test(t)) return true;
    if (/(?:三谋|三国[:：]?谋定天下|率土(?:之滨)?)/.test(t)) {
      if (/(?:公告|维护|合服|更新|区服|赛季|霸业|开服|提醒|喊我|叫我|打城|开关|攻城|洛阳|配队|配将|阵容|战法|开荒|复盘|战报|武将|仓库|存武将|查|怎么配|咋配|怎么打|推荐|帮助|新公告|合服了吗)/i.test(t)) {
        return true;
      }
      if (imageUrls && imageUrls.length > 0) return true;
    }
    if (imageUrls && imageUrls.length > 0 && /(?:配将|存武将库|战报复盘|三谋|率土)/.test(t)) return true;
    return false;
  }

  async function run({ scope, senderQq, groupId, cleanText, imageUrls, llm }) {
    const t = String(cleanText || '').trim();
    const userKey = scope === 'group' ? `g:${groupId}:u:${senderQq}` : `u:${senderQq}`;
    const bucket = getUserBucket(userKey);

    // 1. Help
    if (/^(?:slg帮助|三谋帮助|率土帮助|怎么用三谋|怎么用率土|slg)$/i.test(t)) {
      return { text: buildHelpText() };
    }

    // 2. Bind new or update existing server
    if (/^(?:帮我|请)?(?:绑定|登记|添加|新增|录入|建档)/.test(t) && (detectGameId(t) || /区服/.test(t))) {
      const parsed = parseBindCommand(t);
      if (!parsed) {
        return {
          text: '格式还差一点点哦～请带上游戏名和区服号，例如：\n• `绑定三谋 888区 S3问鼎 开服12-20`\n• `绑定率土 X2345区 征服-百家纵横 开服12-15`',
        };
      }
      const existing = bucket.servers.find((s) => s.game === parsed.game && s.server === parsed.server);
      let sv;
      if (existing) {
        if (parsed.season) existing.season = parsed.season;
        if (parsed.openDate) existing.openDate = parsed.openDate;
        existing.updatedAt = Date.now();
        sv = existing;
      } else {
        sv = {
          id: 'srv_' + crypto.randomBytes(4).toString('hex'),
          game: parsed.game,
          server: parsed.server,
          season: parsed.season,
          openDate: parsed.openDate,
          hegemony: '',
          boxSummary: '',
          createdAt: Date.now(),
          updatedAt: Date.now(),
        };
        bucket.servers.push(sv);
      }
      bucket.activeServerId = sv.id;
      saveStore();
      await refreshNews().catch(() => {});
      const tl = calcServerTimeline(sv.openDate);
      const g = GAMES[sv.game];
      return {
        text: [
          `✅ 已为你的 **【${g.short}】${sv.server}** 独立建档并设为当前活跃区服！`,
          `• 游戏：${g.name}`,
          `• 赛季/剧本：${sv.season}`,
          `• 开服进度：${tl.label}${sv.openDate ? `（开服日 ${sv.openDate}）` : ''}`,
          '以后直接问配队、查公告、设打城提醒，我都会严格按这个区服的赛季和进度来算，和其他区互不串台～',
        ].join('\n'),
      };
    }

    // 3. Unbind / remove server
    if (/^(?:帮我|请)?(?:解绑|删除|移除)\s*(?:区服|三谋|率土)/.test(t)) {
      const sv = resolveServer(bucket, t);
      if (!sv) return { text: '你当前还没有绑定的区服可以解绑哦～' };
      bucket.servers = bucket.servers.filter((s) => s.id !== sv.id);
      if (bucket.activeServerId === sv.id) {
        bucket.activeServerId = bucket.servers[0] ? bucket.servers[0].id : '';
      }
      store.reminders = store.reminders.filter((r) => !(r.userKey === userKey && r.serverId === sv.id));
      saveStore();
      return { text: `🗑️ 已解绑 **【${GAMES[sv.game].short}】${sv.server}**（其专属排期已一并清理）。` };
    }

    // 4. Switch active server
    if (/^(?:帮我|请)?(?:切换|切到)\s*(?:区服|三谋|率土)/.test(t)) {
      const sv = resolveServer(bucket, t);
      if (!sv) return { text: '没找到对应的已绑定区服，先发「我的区服」看看已绑列表吧～' };
      bucket.activeServerId = sv.id;
      saveStore();
      const tl = calcServerTimeline(sv.openDate);
      return { text: `🔄 已切换到 **【${GAMES[sv.game].short}】${sv.server}**（${sv.season} · ${tl.label}）。` };
    }

    // 5. Update hegemony / season / openDate
    if (/^(?:帮我|请)?(?:更新|修改|设置)\s*(?:霸业|赛季|剧本|开服日)/.test(t)) {
      const sv = resolveServer(bucket, t);
      if (!sv) return { text: '你还没绑定区服哦，先发 `绑定三谋 888区 S1` 建个档吧！' };
      if (/开服日/.test(t)) {
        const ymd = parseDateYmd(t);
        if (!ymd) return { text: '没识别到日期～比如发 `更新开服日 三谋 12-20`。' };
        sv.openDate = ymd;
        sv.updatedAt = Date.now();
        saveStore();
        return { text: `✅ 已更新 **【${GAMES[sv.game].short}】${sv.server}** 开服日为 ${ymd}（${calcServerTimeline(ymd).label}）。` };
      }
      const val = t
        .replace(/^(?:帮我|请)?(?:更新|修改|设置)\s*(?:霸业|赛季|剧本)\s*/i, '')
        .replace(/三国[:：]?谋定天下|谋定天下|三谋|率土之滨|率土/gi, '')
        .replace(sv.server, '')
        .trim();
      if (!val) return { text: '告诉我具体进度或赛季名呀～比如 `更新霸业 三谋 洛阳已开` 或 `更新赛季 率土 征服-百家纵横`。' };
      if (/霸业/.test(t)) sv.hegemony = val.slice(0, 60);
      else sv.season = val.slice(0, 40);
      sv.updatedAt = Date.now();
      saveStore();
      return { text: `✅ 已更新 **【${GAMES[sv.game].short}】${sv.server}** → ${/霸业/.test(t) ? `霸业进度：${sv.hegemony}` : `赛季/剧本：${sv.season}`}！` };
    }

    // 6. Server-scoped battle / siege / opening reminder
    if (/(?:提醒|打城|开关|攻城|洛阳|集合|新手期)/.test(t) && /(?:\d{1,2}\s*[:：]\s*\d{2}|\d{1,2}\s*点|\d+\s*(?:分钟|小时)后)/.test(t)) {
      const dueAt = parseReminderTimeMs(t);
      if (!dueAt || dueAt <= Date.now()) {
        return { text: '没识别到有效的未来时间哦～试试这样说：`三谋 明晚20:00 打洛阳提醒` 或 `率土 30分钟后 开关提醒`。' };
      }
      const sv = resolveServer(bucket, t);
      const gId = detectGameId(t) || (sv && sv.game) || 'sanmou';
      const label = t
        .replace(/^(?:帮我|请)?(?:定个?|设个?|建个?)?/i, '')
        .replace(/(?:提醒我?|闹钟)/g, '')
        .trim()
        .slice(0, 80);
      const rec = {
        id: 'slgrem_' + crypto.randomBytes(4).toString('hex'),
        userKey,
        scope,
        senderQq,
        groupId: groupId || '',
        serverId: sv ? sv.id : '',
        serverLabel: sv ? `【${GAMES[sv.game].short}】${sv.server}` : `【${GAMES[gId].short}】`,
        label: label || '打城/开关集合',
        dueAt,
        fired: false,
        createdAt: Date.now(),
      };
      store.reminders.push(rec);
      saveStore();
      const whenStr = new Date(dueAt).toLocaleString('zh-CN', { timeZone: 'Asia/Tokyo', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
      return {
        text: `⏰ 已定好本服专属提醒！\n• 区服：${rec.serverLabel}\n• 时间：${whenStr}（JST）\n• 事项：${rec.label}\n到点我准时戳你～`,
      };
    }

    // 7. Official announcements & server-number match
    if (/(?:公告|维护|合服|更新|新赛季|资讯)/.test(t)) {
      const gId = detectGameId(t) || (resolveServer(bucket, t) || {}).game || '';
      await refreshNews({ force: /刷新|最新/.test(t) });
      const targets = gId ? [gId] : ['stzb', 'sanmou'];
      const sections = [];
      for (const gid of targets) {
        const g = GAMES[gid];
        const myServers = bucket.servers.filter((s) => s.game === gid);
        const list = (gid === 'stzb' ? newsCache.stzb : newsCache.sanmou) || [];
        const lines = [`📢 **${g.name} · 官方最新公告**`];
        if (!list.length) {
          lines.push(`• 官网暂未拉到新条目，可直看：${g.officialUrl}`);
        } else {
          for (const item of list.slice(0, 5)) {
            const hitSrv = myServers.find((sv) => {
              const bare = sv.server.replace(/[区服]/g, '');
              return bare.length >= 2 && item.title.includes(bare);
            });
            lines.push(`• ${hitSrv ? `🔔【命中 ${hitSrv.server}】` : ''}${item.date ? `[${item.date}] ` : ''}${item.title}`);
          }
          if (myServers.length) {
            lines.push(`  └ 已自动对照你的区服（${myServers.map((x) => x.server).join(' / ')}）排查合服与结算公告`);
          }
        }
        sections.push(lines.join('\n'));
      }
      return { text: sections.join('\n\n') };
    }

    // 8. Overview / server list
    if (/^(?:我的区服|区服列表|查区服|查三谋|查率土|三谋|率土|三谋区服|率土区服)$/i.test(t)) {
      await refreshNews().catch(() => {});
      return { text: formatOverview(userKey, detectGameId(t)) };
    }

    // 9. Screenshot OCR (Hero Box / Battle Report) + Season-Locked AI Team Builder
    const sv = resolveServer(bucket, t);
    const gId = detectGameId(t) || (sv && sv.game) || 'sanmou';
    const gName = GAMES[gId].name;
    const serverCtx = sv
      ? `用户当前绑定区服：【${GAMES[sv.game].name}】${sv.server}｜当前赛季/剧本：${sv.season}｜${calcServerTimeline(sv.openDate).label}${sv.hegemony ? `｜霸业：${sv.hegemony}` : ''}${sv.boxSummary ? `｜已存武将库：${sv.boxSummary}` : ''}`
      : `用户尚未绑定具体区服（游戏：${gName}），回答末尾可顺口提示一句“发「绑定${GAMES[gId].short} 区服 赛季」以后我能按你所在赛季精准配将”。`;

    let visionText = '';
    if (imageUrls && imageUrls.length > 0 && llm && typeof llm.describeImage === 'function') {
      const vr = await llm.describeImage(
        imageUrls[0],
        `这是《${gName}》的游戏截图（可能是武将库/红度、战法列表、配队界面或战报）。请精准列出图里出现的所有武将名、星级/红度、等级、战法名称与关键战报数值，不要编造图里没有的武将。`,
      );
      if (vr && vr.ok && vr.text) {
        visionText = vr.text.replace(/\[NSFW_FLAG\]/gi, '').trim();
        if (sv && /存武将|记录武将|录入武将|武将库/.test(t)) {
          sv.boxSummary = visionText.replace(/\s+/g, ' ').slice(0, 260);
          sv.updatedAt = Date.now();
          saveStore();
        }
      }
    }

    if (llm && typeof llm.complete === 'function') {
      const sysPrompt = [
        `你是精通《三国：谋定天下》与《率土之滨》的资深 SLG 军师（大肥鱼三核体）。`,
        `【区服隔离铁律】`,
        serverCtx,
        `1. 严格按用户所在区服的「赛季/剧本」配将与推荐战法，绝不推荐该赛季尚未登场的未来限定武将或剧本专属战法。`,
        `2. 回答简洁实用、分点清晰（不超过 260 字），直接给「主将/副将 + 战法搭配 + 兵书/加点 + 克制要点」，适合 QQ 手机阅读，不用 Markdown 竖线表格。`,
        `3. 严禁虚构不存在的战法效果，不确定某冷门细节就直说。`,
      ].join('\n');
      const userPrompt = visionText
        ? `【截图识别内容】\n${visionText.slice(0, 900)}\n\n【用户问题】${t}`
        : t;
      const aiRes = await llm.complete(sysPrompt, [{ role: 'user', content: userPrompt }], { maxTokens: 450 });
      if (aiRes && aiRes.ok && aiRes.text) {
        const savedHint = (sv && visionText && /存武将|记录武将|录入武将|武将库/.test(t))
          ? `\n\n💾 已将识别到的武将信息同步存进 **${sv.server}** 独立档案！`
          : '';
        return { text: aiRes.text.trim() + savedHint };
      }
    }

    return { text: formatOverview(userKey, gId) };
  }

  // Background 30s ticker for server-scoped siege/switch reminders
  async function tickReminders() {
    const now = Date.now();
    let changed = false;
    for (const r of store.reminders) {
      if (r.fired || !r.dueAt || r.dueAt > now) continue;
      r.fired = true;
      changed = true;
      const msg = `⚔️ **SLG 本服排期提醒**\n• 区服：${r.serverLabel}\n• 事项：${r.label}\n到点啦，准备上线集合！`;
      try {
        if (r.scope === 'group' && r.groupId && typeof sendQqGroup === 'function') {
          await sendQqGroup(r.groupId, msg, { atUserId: r.senderQq });
        } else if (r.senderQq && typeof sendQqPrivate === 'function') {
          await sendQqPrivate(r.senderQq, msg);
        }
        if (log) log(`[slg] fired reminder ${r.id} -> ${r.serverLabel} (${r.label})`);
      } catch (e) {
        if (log) log(`[slg] reminder send err: ${(e && e.message) || e}`);
      }
    }
    if (changed) {
      store.reminders = store.reminders.filter((r) => !r.fired || (now - r.dueAt) < 7 * 86400000);
      saveStore();
    }
  }

  const ticker = setInterval(() => { tickReminders().catch(() => {}); }, 30_000);
  if (ticker && typeof ticker.unref === 'function') ticker.unref();
  setTimeout(() => { refreshNews().catch(() => {}); }, 6000);

  return {
    id: 'slg_tracker',
    name: '三谋与率土独立区服管家',
    scope: ['group', 'owner_dm', 'fu_dm'],
    match,
    run,
    refreshNews,
    parseBindCommand,
    calcServerTimeline,
    parseReminderTimeMs,
    getSnapshot: () => ({ users: Object.keys(store.users).length, reminders: store.reminders.filter((r) => !r.fired).length, newsUpdatedAt: newsCache.updatedAt }),
  };
}

module.exports = { createSlgTrackerModule, detectGameId, calcServerTimeline, parseDateYmd, parseReminderTimeMs };
