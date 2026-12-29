'use strict';

/**
 * Sandboxed QQ Bot Game Calendar & Effortless Monthly/Battle Pass Tracker
 * -----------------------------------------------------------------------
 * Strictly isolated inside `~/qq-bot-stack/data/game-calendar/` (ZERO reads/writes
 * to owner's private `fishpet-hub-data`).
 *
 * Features:
 *   1. Public Gacha Calendar queries (group + DMs): live official schedules & anchors
 *      for 15+ games (Genshin, HSR, ZZZ, WuWa, Azur Promilia, Silver Palace, Endfield,
 *      Reverse:1999, Arknights, HI3, GF2, NTE, Blue Archive, NIKKE, Petit Planet).
 *   2. Effortless Monthly Pass & Battle Pass entry (per-QQ isolated store):
 *      - Single-line or multi-line bulk natural Chinese text parsing (including
 *        "已买 / 未买 / 不记 / 不考虑 / 续费了 +30天").
 *      - Multimodal Gemini screenshot recognition ("记月卡" + 1..N screenshots).
 *   3. Personal game subscriptions ("订阅/退订/我的二游订阅") & gentle daily 10:30 JST
 *      consolidated reminder for Fu (max 1 msg/day, only when expiring or major update).
 */

const fs = require('node:fs');
const path = require('node:path');

function loadGameCalendarEngine() {
  const candidates = [
    path.join(__dirname, '..', 'lib', 'game_calendar.js'),
    path.join(__dirname, '..', '..', 'app', 'game_calendar.js'),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return require(p);
  }
  throw new Error('game_calendar.js not found in qq-bot/lib or app/');
}

const { GAME_CATALOG, createGameCalendarService } = loadGameCalendarEngine();

const EXTRA_ALIASES = [
  { id: 'genshin', re: /原神|genshin/i },
  { id: 'starrail', re: /崩坏[：:\s]*星穹铁道|星穹铁道|崩铁|星铁|hsr/i },
  { id: 'zzz', re: /绝区零|zzz/i },
  { id: 'hi3', re: /崩坏\s*3|崩\s*3|hi3|bh3/i },
  { id: 'petitplanet', re: /星布谷地|petitplanet/i },
  { id: 'reverse1999', re: /重返未来|1999/i },
  { id: 'arknights', re: /明日方舟(?!.*终末地)|方舟(?!.*终末地)|arknights/i },
  { id: 'endfield', re: /终末地|endfield/i },
  { id: 'wuwa', re: /鸣潮|wuwa/i },
  { id: 'gf2', re: /少女前线\s*2|少前\s*2|追放|gf2/i },
  { id: 'nte', re: /异环|nte/i },
  { id: 'azurpromilia', re: /蓝色星原|旅谣|蓝色旅谣|azur\s*promilia/i },
  { id: 'silverpalace', re: /白银之城|白银|silver\s*palace/i },
  { id: 'bluearchive', re: /蔚蓝档案|碧蓝档案|blue\s*archive/i },
  { id: 'nikke', re: /nikke|妮姬|胜利女神/i },
];

// Official launch / anniversary MM-DD anchors for annual first-charge double-bonus reset reminders
const GAME_ANNIV_MMDD = {
  wuwa: '05-23',
  genshin: '09-28',
  starrail: '04-26',
  zzz: '07-04',
  hi3: '09-28',
  reverse1999: '05-31',
  arknights: '05-01',
  endfield: '01-22',
  gf2: '12-21',
  bluearchive: '08-03',
  nikke: '11-04',
  azurpromilia: '06-01',
  silverpalace: '11-01',
};

function computeNextAnnivDate(mmdd, todayYmd) {
  const m = String(mmdd || '').match(/^(\d{2})-(\d{2})$/);
  if (!m) return '';
  const year = Number(String(todayYmd).slice(0, 4));
  const candThisYear = `${year}-${m[1]}-${m[2]}`;
  if (candThisYear >= todayYmd) return candThisYear;
  return `${year + 1}-${m[1]}-${m[2]}`;
}

const CN_NUM_MAP = {
  '零': 0, '一': 1, '二': 2, '两': 2, '三': 3, '四': 4, '五': 5,
  '六': 6, '七': 7, '八': 8, '九': 9, '十': 10,
};

function parseCnOrArabicInt(raw) {
  const s = String(raw || '').trim();
  if (/^\d+$/.test(s)) return Number(s);
  if (s in CN_NUM_MAP) return CN_NUM_MAP[s];
  const m = s.match(/^([一二三四五六七八九])?十([一二三四五六七八九])?$/);
  if (m) {
    const tens = m[1] ? CN_NUM_MAP[m[1]] : 1;
    const ones = m[2] ? CN_NUM_MAP[m[2]] : 0;
    return tens * 10 + ones;
  }
  return null;
}

function getJstTodayYmd(nowMs = Date.now()) {
  return new Date(nowMs + 9 * 3600 * 1000).toISOString().slice(0, 10);
}

function addDaysYmd(ymd, delta) {
  const m = String(ymd || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return '';
  const dt = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + Number(delta || 0)));
  return dt.toISOString().slice(0, 10);
}

function diffDaysYmd(targetYmd, baseYmd) {
  const a = Date.parse(`${targetYmd}T00:00:00Z`);
  const b = Date.parse(`${baseYmd}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.round((a - b) / 86400000);
}

function readJson(p, fallback) {
  try {
    if (!fs.existsSync(p)) return fallback;
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(p, obj) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = `${p}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, p);
}

function matchGamesInText(text) {
  const s = String(text || '');
  const found = [];
  for (const a of EXTRA_ALIASES) {
    if (a.re.test(s) && !found.includes(a.id)) found.push(a.id);
  }
  return found;
}

function getGameName(gid) {
  const meta = GAME_CATALOG.find((g) => g.id === gid);
  return meta ? meta.name : gid;
}

function createGameCalendarModule({
  stackDir,
  llm,
  sendQqPrivate,
  sendQqGroup,
  log = () => {},
} = {}) {
  const dataDir = path.join(stackDir, 'data', 'game-calendar');
  fs.mkdirSync(dataDir, { recursive: true });

  const calService = createGameCalendarService({
    userDataDir: dataDir,
    log: (line) => log('[game-cal] ' + line),
  });

  // Enable all released public games in the sandboxed calendar cache for universal lookup
  try {
    const snap = calService.getSnapshot();
    const enabledPatch = {};
    for (const g of GAME_CATALOG) {
      if (g.status !== 'upcoming') enabledPatch[g.id] = true;
    }
    const curEnabled = (snap && snap.config && snap.config.enabledGames) || {};
    const needInit = Object.keys(enabledPatch).some((k) => !curEnabled[k]);
    if (needInit) {
      calService.updateConfig({ enabledGames: enabledPatch, autoRemind: false, voiceEnabled: false }).catch(() => {});
    }
  } catch (e) {
    log('game-cal init err: ' + ((e && e.message) || e));
  }

  function userProfilePath(qq) {
    return path.join(dataDir, `user-${String(qq).replace(/[^0-9a-zA-Z_-]/g, '')}.json`);
  }

  function loadUserProfile(qq) {
    const p = userProfilePath(qq);
    const def = {
      qq: String(qq),
      subscribedGames: [],
      monthlyPasses: {},
      battlePasses: {},
      doubleTopups: {},
      mpNeverBuy: [],
      bpNeverBuy: [],
      lastDailyRemindDate: '',
      updatedAt: 0,
    };
    const saved = readJson(p, null);
    if (!saved || typeof saved !== 'object') return def;
    return {
      ...def,
      ...saved,
      subscribedGames: Array.isArray(saved.subscribedGames) ? saved.subscribedGames : [],
      monthlyPasses: saved.monthlyPasses && typeof saved.monthlyPasses === 'object' ? saved.monthlyPasses : {},
      battlePasses: saved.battlePasses && typeof saved.battlePasses === 'object' ? saved.battlePasses : {},
      doubleTopups: saved.doubleTopups && typeof saved.doubleTopups === 'object' ? saved.doubleTopups : {},
      mpNeverBuy: Array.isArray(saved.mpNeverBuy) ? saved.mpNeverBuy : [],
      bpNeverBuy: Array.isArray(saved.bpNeverBuy) ? saved.bpNeverBuy : [],
    };
  }

  function saveUserProfile(qq, prof) {
    prof.updatedAt = Date.now();
    writeJsonAtomic(userProfilePath(qq), prof);
  }

  function ensureSubscribed(prof, gid) {
    if (gid && !prof.subscribedGames.includes(gid)) prof.subscribedGames.push(gid);
  }

  // Parse a single line for monthly pass / battle pass updates
  function parsePassLine(line, todayYmd) {
    const raw = String(line || '').trim();
    if (!raw) return null;
    const gids = matchGamesInText(raw);
    if (!gids.length) return null;
    const gid = gids[0];
    const res = {
      gameId: gid,
      gameName: getGameName(gid),
      mpDays: null,
      mpRenew: false,
      mpNever: false,
      bpDays: null,
      bpPurchased: null,
      bpNever: false,
    };

    // Quick renew: "原神月卡续费了" / "原神买月卡了"
    if (/(?:续了?小?月卡|小?月卡续费|买了?小?月卡|补了?小?月卡)/.test(raw) && !/(\d+|[一二两三四五六七八九十]+)\s*天/.test(raw)) {
      res.mpRenew = true;
      return res;
    }

    // Whole game has no pass at all ("星布谷地没有月卡大月卡 不记录")
    if (/(?:没有|无).{0,6}(?:月卡|大月卡)/.test(raw) && /不记|不录|不需要|不考/.test(raw)) {
      res.mpNever = true;
      res.bpNever = true;
      return res;
    }

    // Split around 大月卡 / 战令 / 通行证 / 纪行 / 荣勋 / 城募 / 凭证 / 电台 / 巡录
    const bpSplit = raw.match(/([\s\S]*?)(大月卡|战令|通行证|纪行|荣勋|城募|凭证|先约电台|远航巡录|吼吼点唱机)([\s\S]*)/i);
    const mpPart = bpSplit ? bpSplit[1] : raw;
    const bpPart = bpSplit ? (bpSplit[2] + bpSplit[3]) : '';

    // Monthly pass parsing from mpPart
    if (/小?月卡.{0,6}(?:不记|不录|不买|不考虑|无)/.test(mpPart)) {
      res.mpNever = true;
    } else {
      const mpMatch = mpPart.match(/(?:小?月卡)?(?:还?剩余?|还有|剩|余)?\s*(\d{1,3}|[一二两三四五六七八九十]{1,3})\s*天/);
      if (mpMatch) {
        const d = parseCnOrArabicInt(mpMatch[1]);
        if (d !== null && d >= 0 && d <= 365) res.mpDays = d;
      }
    }

    // Battle pass parsing from bpPart
    if (bpPart) {
      if (/(?:无大月卡|没有大月卡|大月卡.{0,8}(?:不记|不录|不买|不考虑|不需要))/.test(bpPart) || /(?:不记|不录|不考虑|不买)/.test(bpPart) && !/(\d+|[一二两三四五六七八九十]+)\s*天/.test(bpPart)) {
        res.bpNever = true;
      } else {
        const bpMatch = bpPart.match(/(?:结束)?(?:还?剩余?|还有|剩|余)?\s*(\d{1,3}|[一二两三四五六七八九十]{1,3})\s*天/);
        if (bpMatch) {
          const d = parseCnOrArabicInt(bpMatch[1]);
          if (d !== null && d >= 0 && d <= 180) res.bpDays = d;
        }
        if (/未买|没买|未购|没购|暂未/.test(bpPart)) res.bpPurchased = false;
        else if (/已买|买了|已购|已开|已解锁/.test(bpPart)) res.bpPurchased = true;
      }
    }

    const hasAny = res.mpDays !== null || res.mpRenew || res.mpNever || res.bpDays !== null || res.bpNever;
    return hasAny ? res : null;
  }

  function applyParsedPassItem(prof, item, todayYmd) {
    const gid = item.gameId;
    const notes = [];
    ensureSubscribed(prof, gid);

    if (item.mpNever) {
      if (!prof.mpNeverBuy.includes(gid)) prof.mpNeverBuy.push(gid);
      delete prof.monthlyPasses[gid];
      notes.push('小月卡永久不记');
    } else if (item.mpRenew) {
      const cur = prof.monthlyPasses[gid];
      const base = (cur && cur.expiresOn && cur.expiresOn > todayYmd) ? cur.expiresOn : todayYmd;
      const nextExp = addDaysYmd(base, 30);
      const rem = diffDaysYmd(nextExp, todayYmd);
      prof.monthlyPasses[gid] = { gameId: gid, gameName: item.gameName, expiresOn: nextExp, updatedAt: Date.now() };
      prof.mpNeverBuy = prof.mpNeverBuy.filter((x) => x !== gid);
      notes.push(`小月卡+30天（剩${rem}天，至${nextExp}）`);
    } else if (item.mpDays !== null) {
      const exp = addDaysYmd(todayYmd, item.mpDays);
      prof.monthlyPasses[gid] = { gameId: gid, gameName: item.gameName, expiresOn: exp, updatedAt: Date.now() };
      prof.mpNeverBuy = prof.mpNeverBuy.filter((x) => x !== gid);
      notes.push(`小月卡剩${item.mpDays}天（至${exp}）`);
    }

    if (item.bpNever) {
      if (!prof.bpNeverBuy.includes(gid)) prof.bpNeverBuy.push(gid);
      delete prof.battlePasses[gid];
      notes.push('大月卡永久不记');
    } else if (item.bpDays !== null) {
      const end = addDaysYmd(todayYmd, item.bpDays);
      const purchased = item.bpPurchased !== null ? item.bpPurchased : true;
      prof.battlePasses[gid] = { gameId: gid, gameName: item.gameName, endsOn: end, purchased, updatedAt: Date.now() };
      prof.bpNeverBuy = prof.bpNeverBuy.filter((x) => x !== gid);
      notes.push(`大月卡剩${item.bpDays}天（至${end} · ${purchased ? '已买' : '未买'}）`);
    }

    return `• ${item.gameName}：${notes.join('｜')}`;
  }

  function formatUserPassesText(qq) {
    const prof = loadUserProfile(qq);
    const today = getJstTodayYmd();
    const mps = Object.values(prof.monthlyPasses || {})
      .filter((r) => r && r.expiresOn && !prof.mpNeverBuy.includes(r.gameId))
      .map((r) => ({ ...r, rem: diffDaysYmd(r.expiresOn, today) }))
      .sort((a, b) => (a.rem ?? 999) - (b.rem ?? 999));
    const bps = Object.values(prof.battlePasses || {})
      .filter((r) => r && r.endsOn && !prof.bpNeverBuy.includes(r.gameId))
      .map((r) => ({ ...r, rem: diffDaysYmd(r.endsOn, today) }))
      .sort((a, b) => (a.rem ?? 999) - (b.rem ?? 999));

    if (!mps.length && !bps.length) {
      return [
        '💳 你还没录入任何小月卡或大月卡哦～',
        '超省事的两种录入法：',
        '1️⃣ 直接打一句或多行发我，例如：\n原神 35天 大月卡不记\n崩铁 45天 大月卡20天 未买',
        '2️⃣ 直接截一张游戏里的月卡/战令界面发我，附一句「记月卡」我就帮你自动识图录好！',
      ].join('\n');
    }

    const lines = [`💳 你的专属月卡 / 大月卡账本（${today}）`];
    if (mps.length) {
      lines.push('\n【小月卡倒计时】');
      for (const m of mps) {
        const flag = m.rem <= 0 ? '🔴已到期' : (m.rem <= 3 ? `🟠剩${m.rem}天` : `🟢剩${m.rem}天`);
        lines.push(`• ${m.gameName}：${flag}（至 ${m.expiresOn}）`);
      }
    }
    if (bps.length) {
      lines.push('\n【大月卡 / 战令倒计时】');
      for (const b of bps) {
        const flag = b.rem <= 0 ? '🔴已结束' : (b.rem <= 5 ? `🟠剩${b.rem}天` : `🟢剩${b.rem}天`);
        lines.push(`• ${b.gameName}：${flag}（至 ${b.endsOn} · ${b.purchased ? '已买' : '未买'}）`);
      }
    }
    lines.push('\n💡 续费时直接说「XX月卡续费了」自动+30天，或者发新截图附「记月卡」随时更新～');
    return lines.join('\n');
  }

  async function handlePassScreenshots({ senderQq, imageUrls, cleanText }) {
    if (!llm || typeof llm.describeImage !== 'function') {
      return '当前识图通道暂不可用，你可以先直接发文字如「原神 30天 大月卡不记」给我录入～';
    }
    const today = getJstTodayYmd();
    const prof = loadUserProfile(senderQq);
    const results = [];
    const prompt = [
      '请仔细识别这张二次元手游界面截图中的月卡（小月卡）或大月卡/战令/通行证/纪行信息。',
      '请严格只输出一个 JSON 对象，不要 markdown 代码块，不要其他解释文字：',
      '{"game":"游戏中文名(如原神/崩坏：星穹铁道/绝区零/鸣潮/蓝色星原：旅谣/白银之城/重返未来：1999/明日方舟/明日方舟：终末地/崩坏3/少女前线2：追放/异环/蔚蓝档案/NIKKE)","monthlyPassDays":数字或null,"battlePassDays":数字或null,"battlePassPurchased":true或false或null,"summary":"简短说明看到的文字"}',
      '注意：如果截图里只显示剩余小时（如23小时），按1天算；看不到某项就填 null。',
      cleanText ? `用户附言：${cleanText}` : '',
    ].filter(Boolean).join('\n');

    for (const url of imageUrls.slice(0, 6)) {
      const vr = await llm.describeImage(url, prompt).catch(() => null);
      if (!vr || !vr.ok || !vr.text) continue;
      const rawJson = String(vr.text).replace(/```json|```/gi, '').trim();
      const m = rawJson.match(/\{[\s\S]*\}/);
      if (!m) continue;
      try {
        const obj = JSON.parse(m[0]);
        const gids = matchGamesInText(`${obj.game || ''} ${cleanText || ''}`);
        if (!gids.length) {
          results.push(`• 识别到「${obj.game || '未知游戏'}」（${obj.summary || '未能匹配内置游戏名'}），可补发一句「游戏名 XX天」给我～`);
          continue;
        }
        const item = {
          gameId: gids[0],
          gameName: getGameName(gids[0]),
          mpDays: Number.isFinite(Number(obj.monthlyPassDays)) && obj.monthlyPassDays !== null ? Math.max(0, Math.round(Number(obj.monthlyPassDays))) : null,
          mpRenew: false,
          mpNever: false,
          bpDays: Number.isFinite(Number(obj.battlePassDays)) && obj.battlePassDays !== null ? Math.max(0, Math.round(Number(obj.battlePassDays))) : null,
          bpPurchased: typeof obj.battlePassPurchased === 'boolean' ? obj.battlePassPurchased : null,
          bpNever: false,
        };
        if (item.mpDays === null && item.bpDays === null) {
          results.push(`• 认出了「${item.gameName}」，但截图里没看清剩余天数（${obj.summary || ''}），直接回我天数就行～`);
          continue;
        }
        results.push(applyParsedPassItem(prof, item, today));
      } catch {}
    }

    if (!results.length) {
      return '这张图里没能看清具体游戏和月卡剩余天数，你可以换一张带剩余天数的截图，或者直接打字发我「游戏名 剩余XX天」秒录～';
    }
    saveUserProfile(senderQq, prof);
    return `📸 识图录入完成（已自动加入你的二游日历订阅）：\n${results.join('\n')}\n\n随时发「我的月卡」可查看全部倒计时～`;
  }

  function isPassRecordIntent(cleanText, imageUrls = [], scope = 'group') {
    const t = String(cleanText || '').trim();
    // Screenshot pass entry (in DMs or when explicitly mentioning 月卡/战令)
    if (imageUrls.length > 0 && /(?:记|录|扫|存|看看|帮记|帮录)?.*(?:小?月卡|大月卡|战令|通行证|纪行|荣勋|城募|凭证)/.test(t)) {
      return { kind: 'screenshot_pass' };
    }
    if (/^(?:帮我|请)?(?:看看|查一?下|查看|我的)?(?:二游)?(?:小?月卡|大月卡|战令)(?:状态|倒计时|到期|快到期了吗|还剩几天|账本|清单|列表|剩余)?[吗呢呀？?]*$/i.test(t)
      && /(?:我的|查|看|状态|倒计时|到期|剩余|清单|列表|账本|还剩几天)/.test(t)) {
      return { kind: 'query_pass' };
    }
    // Text pass logging (single or multi-line)
    if (scope !== 'group' || /(?:小?月卡|大月卡|战令|记录如下|记月卡|录月卡|续月卡|续费)/.test(t)) {
      const lines = t.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      const today = getJstTodayYmd();
      const parsed = lines.map((l) => parsePassLine(l, today)).filter(Boolean);
      if (parsed.length > 0) {
        return { kind: 'text_pass', parsed };
      }
    }
    return null;
  }

  function isSubscriptionIntent(cleanText) {
    const t = String(cleanText || '').trim();
    if (/^(?:帮我|请)?(?:我的|查看?|看看|查一?下)?(?:二游|游戏)(?:日历)?订阅(?:列表)?[吗呢呀？?]*$/i.test(t)) {
      return { kind: 'list_sub' };
    }
    if (/^(?:帮我)?(?:取消订阅|退订|别提醒|别盯|取消关注)\s*(.+)$/.test(t)) {
      const gids = matchGamesInText(t);
      if (gids.length) return { kind: 'unsub', gids };
    }
    if (/^(?:帮我)?(?:订阅|关注|盯着?|盯梢)(?:二游|游戏)?(?:日历)?\s*(.+)$/.test(t)) {
      const gids = matchGamesInText(t);
      if (gids.length) return { kind: 'sub', gids };
    }
    return null;
  }

  // Universal Anniversary First-Charge Double-Bonus ("648双倍 / 首充双倍") Reminder Intent
  function isDoubleTopupIntent(cleanText) {
    const t = String(cleanText || '').trim();
    if (!t || t.length > 100) return null;
    const hasDoubleKw = /(?:首充双倍|648\s*双倍|328\s*双倍|198\s*双倍|双倍重置|双倍提醒|买.*双倍|双倍.*买|双倍.*已买|双倍.*买了)/i.test(t);
    if (!hasDoubleKw) return null;

    const gids = matchGamesInText(t);
    // 1. Query list
    if (/^(?:帮我|请)?(?:查一?下?|看看|查看|我的)?(?:首充|648)?双倍(?:提醒|订阅|列表|状态)?[吗呢呀？?]*$/i.test(t)) {
      return { kind: 'list_double' };
    }
    // 2. Confirm purchased OR cancel -> permanently terminate this cycle's reminders!
    if (/(?:已经|已)?买(?:了|完|好|过)|(?:已购|买了|买完了|买好了)|(?:取消|关闭|停掉|别提醒|不用提醒|终止)/.test(t)
      && !/提醒我.*买|实装前.*买|前瞻.*买/.test(t)) {
      return { kind: 'done_double', gids };
    }
    // 3. Subscribe / add watch
    if (gids.length) {
      const tierMatch = t.match(/(648|328|198|98|30|6|全档|全套|首充)\s*双倍/);
      const tierLabel = tierMatch ? `${tierMatch[1]}双倍` : '648/首充双倍';
      return { kind: 'add_double', gids, tierLabel };
    }
    return { kind: 'help_double' };
  }

  function formatDoubleTopupList(qq) {
    const prof = loadUserProfile(qq);
    const items = Object.values(prof.doubleTopups || {});
    if (!items.length) {
      return [
        '💎 你还没有开启任何「二游周年庆首充双倍」防错过提醒哦～',
        '直接说一句就能设好（全群成员独立隔离）：',
        '• `提醒我鸣潮周年庆前买648双倍`',
        '• `订阅原神首充双倍提醒` / `提醒我崩铁周年庆买双倍`',
        '👉 周年庆前瞻与版本实装前会自动提醒你；确认说一句「鸣潮648双倍买了」即永久终止！',
      ].join('\n');
    }
    const lines = ['💎 你的二游周年庆首充双倍防错过提醒：'];
    for (const it of items) {
      const st = it.purchased
        ? '✅ 已确认购买（本周期提醒已永久终止）'
        : `🔔 守护中（目标周年节点约 ${it.nextAnnivDate || '待定'} · 前瞻 + 实装前提醒）`;
      lines.push(`• ${it.gameName}【${it.tierLabel || '648双倍'}】：${st}`);
    }
    lines.push('\n💡 买完后直接回一句「XX双倍买了」就会永久终止该游戏本轮提醒～');
    return lines.join('\n');
  }

  function startDoubleTopupScheduler() {
    const tick = async () => {
      try {
        const now = Date.now();
        const jst = new Date(now + 9 * 3600 * 1000);
        const hr = jst.getUTCHours();
        if (hr < 10 || hr > 21) return;
        const today = getJstTodayYmd(now);
        const snap = calService.getSnapshot();
        const allEvs = Array.isArray(snap && snap.events) ? snap.events : [];

        const files = fs.readdirSync(dataDir).filter((f) => /^user-.+\.json$/.test(f));
        for (const fn of files) {
          const qq = fn.replace(/^user-/, '').replace(/\.json$/, '');
          const prof = loadUserProfile(qq);
          const watches = prof.doubleTopups || {};
          let dirty = false;

          for (const gid of Object.keys(watches)) {
            const w = watches[gid];
            if (!w || !w.active || w.purchased) continue;
            if (!w.triggered || typeof w.triggered !== 'object') w.triggered = {};

            const due = [];
            // Layer 1: Dynamic gameCalendar anniversary livestream / version events
            const annivTarget = w.nextAnnivDate || computeNextAnnivDate(GAME_ANNIV_MMDD[gid], today);
            const windowStart = annivTarget ? addDaysYmd(annivTarget, -45) : '';
            const windowEnd = annivTarget ? addDaysYmd(annivTarget, 20) : '';
            const gameEvs = allEvs.filter((e) => {
              if (!e || e.gameId !== gid || !e.date) return false;
              const title = String(e.title || '');
              const inSeason = windowStart && windowEnd && e.date >= windowStart && e.date <= windowEnd;
              return inSeason || /周年|anniversary|首充|双倍/i.test(title);
            });
            for (const ev of gameEvs) {
              const title = String(ev.title || '');
              const isLive = ev.category === 'preview' || ev.category === 'livestream' || /前瞻|直播|特别节目/i.test(title);
              const isVer = ev.category === 'version' || /版本|更新|上线|实装|周年/i.test(title);
              if (isLive) {
                for (const off of [-1, 0]) {
                  if (addDaysYmd(ev.date, off) === today) {
                    due.push({ key: `dyn:live:${ev.date}:${off}`, stage: off === 0 ? '周年庆前瞻当天' : '周年庆前瞻前1天', detail: `「${title}」（${ev.date}）` });
                  }
                }
              } else if (isVer) {
                for (const off of [-3, -1, 0]) {
                  if (addDaysYmd(ev.date, off) === today) {
                    due.push({ key: `dyn:ver:${ev.date}:${off}`, stage: off === 0 ? '周年庆版本实装当天（最后机会！）' : `周年庆版本实装前 ${Math.abs(off)} 天`, detail: `「${title}」（${ev.date}）` });
                  }
                }
              }
            }

            // Layer 2: Fallback dates relative to official anniversary date
            if (!due.length && annivTarget) {
              const fbOffsets = [
                { off: -28, tag: '前瞻窗口预告' },
                { off: -18, tag: '周年庆前瞻期提醒' },
                { off: -8, tag: '实装前1周提醒' },
                { off: -3, tag: '实装前3天提醒' },
                { off: -1, tag: '实装前最后1天冲刺' },
              ];
              for (const fb of fbOffsets) {
                if (addDaysYmd(annivTarget, fb.off) === today) {
                  due.push({ key: `fb:${annivTarget}:${fb.off}`, stage: fb.tag, detail: `预计周年节点 ${annivTarget}` });
                }
              }
            }

            const fresh = due.find((x) => !w.triggered[x.key]);
            if (!fresh) continue;

            w.triggered[fresh.key] = now;
            dirty = true;
            const msg = [
              `💎 【${w.gameName} ${w.tierLabel || '648双倍'} 防错过提醒 · ${fresh.stage}】`,
              `周年庆节点临近（${fresh.detail}），首充双倍即将重置！记得赶在版本实装前把「${w.tierLabel || '648双倍'}」买掉哦～`,
              `👉 买完后直接回我一句「${w.gameName}双倍买了」，本周期提醒就会立刻永久终止，绝不重复打扰！`,
            ].join('\n');

            if (w.isGroup && w.groupId && typeof sendQqGroup === 'function') {
              await sendQqGroup(String(w.groupId), msg, { atUserId: qq }).catch(() => {});
            } else if (typeof sendQqPrivate === 'function') {
              await sendQqPrivate(String(qq), msg).catch(() => {});
            }
            log(`double-topup reminder sent qq=${qq} game=${gid} key=${fresh.key}`);
          }

          if (dirty) saveUserProfile(qq, prof);
        }
      } catch (e) {
        log('double-topup scheduler err: ' + ((e && e.message) || e));
      }
    };
    const t = setInterval(tick, 30 * 60 * 1000);
    if (t.unref) t.unref();
  }

  function isCalendarQueryIntent(cleanText) {
    const t = String(cleanText || '').trim();
    if (!t || t.length > 56) return false;
    if (/^(?:帮我|请)?(?:查一?下|看看)?(?:二游|二游日历|游戏日历|查二游|查二游日历|最近二游|二游更新|卡池日历|最近卡池|游戏更新日历|最近有啥二游更新|啥时候有新池子)[吗呢呀？?]*$/i.test(t)) {
      return true;
    }
    const gids = matchGamesInText(t);
    if (gids.length && /(?:日历|大更|版本|更新|卡池|下个?池子|新池子|下半|上半|前瞻|维护|什么时候|啥时候|还有几天|几号|哪天|总力战|深渊)/.test(t)) {
      return true;
    }
    return false;
  }

  function startFuDailyScheduler(fuQq) {
    if (!fuQq || typeof sendQqPrivate !== 'function') return;
    const tick = async () => {
      try {
        const now = Date.now();
        const jst = new Date(now + 9 * 3600 * 1000);
        const hr = jst.getUTCHours();
        const min = jst.getUTCMinutes();
        if (hr !== 10 || min < 25 || min > 45) return; // 10:25-10:45 JST gentle window
        const today = getJstTodayYmd(now);
        const prof = loadUserProfile(fuQq);
        if (prof.lastDailyRemindDate === today) return;

        const alerts = [];
        // 1) Expiring monthly passes (<= 3 days)
        for (const r of Object.values(prof.monthlyPasses || {})) {
          if (!r || !r.expiresOn || prof.mpNeverBuy.includes(r.gameId)) continue;
          const rem = diffDaysYmd(r.expiresOn, today);
          if (rem !== null && rem <= 3 && rem >= 0) {
            alerts.push(rem === 0
              ? `💳 ${r.gameName}小月卡今天到期啦（${r.expiresOn}），记得续费哦`
              : `💳 ${r.gameName}小月卡仅剩 ${rem} 天到期（${r.expiresOn}）`);
          }
        }
        // 2) Expiring battle passes (<= 5 days)
        for (const r of Object.values(prof.battlePasses || {})) {
          if (!r || !r.endsOn || prof.bpNeverBuy.includes(r.gameId)) continue;
          const rem = diffDaysYmd(r.endsOn, today);
          if (rem !== null && rem <= 5 && rem >= 0) {
            alerts.push(`🎫 ${r.gameName}大月卡剩 ${rem} 天结束（${r.endsOn} · ${r.purchased ? '已买，记得领完奖励' : '未买，看需不需要补票'}）`);
          }
        }
        // 3) Subscribed games with major version/banner/preview today or tomorrow
        if (prof.subscribedGames.length) {
          const snap = calService.getSnapshot();
          const tomorrow = addDaysYmd(today, 1);
          const evs = (Array.isArray(snap && snap.events) ? snap.events : [])
            .filter((e) => e && prof.subscribedGames.includes(e.gameId)
              && ['version', 'banner', 'preview'].includes(e.category)
              && (e.date === today || e.date === tomorrow));
          const seen = new Set();
          for (const e of evs) {
            const k = `${e.gameId}:${e.date}:${e.title}`;
            if (seen.has(k)) continue;
            seen.add(k);
            const gName = getGameName(e.gameId);
            alerts.push(`🎮 ${e.date === today ? '今天' : '明天'} · ${gName}：${e.title}`);
          }
        }

        if (!alerts.length) return;
        prof.lastDailyRemindDate = today;
        saveUserProfile(fuQq, prof);
        const msg = `☀️ 哈喽 Fu，今日份二游小提醒（${today}）：\n${alerts.slice(0, 8).join('\n')}`;
        await sendQqPrivate(String(fuQq), msg);
        log(`fu game-cal daily reminder sent count=${alerts.length}`);
      } catch (e) {
        log('fu game-cal scheduler err: ' + ((e && e.message) || e));
      }
    };
    const t = setInterval(tick, 5 * 60 * 1000);
    if (t.unref) t.unref();
  }

  function start() {
    try { calService.start(); } catch (e) { log('calService start err: ' + ((e && e.message) || e)); }
    startDoubleTopupScheduler();
  }

  const pluginModule = {
    id: 'game_calendar_pass',
    name: '二游日历、月卡战令与周年双倍管家',
    scope: ['group', 'owner_dm', 'fu_dm'],
    match: ({ cleanText, imageUrls = [], scope }) => {
      if (isDoubleTopupIntent(cleanText)) return true;
      if (isPassRecordIntent(cleanText, imageUrls, scope)) return true;
      if (isSubscriptionIntent(cleanText)) return true;
      if (isCalendarQueryIntent(cleanText)) return true;
      return false;
    },
    run: async ({ cleanText, imageUrls = [], scope, senderQq, groupId }) => {
      const uid = String(senderQq || 'anon');
      // 0) Universal Anniversary First-Charge Double-Bonus ("648双倍 / 首充双倍") Watch
      const dtIntent = isDoubleTopupIntent(cleanText);
      if (dtIntent) {
        if (dtIntent.kind === 'list_double') {
          return { text: formatDoubleTopupList(uid) };
        }
        if (dtIntent.kind === 'help_double') {
          return {
            text: [
              '💎 「二游周年庆首充双倍」防错过提醒用法（支持全主流二游）：',
              '• 开启提醒：`提醒我鸣潮周年庆前买648双倍` / `订阅原神首充双倍提醒`',
              '• 确认终止：`鸣潮648双倍买了`（确认一次立刻永久终止本轮全部提醒）',
              '• 查看状态：`查双倍提醒`',
            ].join('\n'),
          };
        }
        const prof = loadUserProfile(uid);
        const today = getJstTodayYmd();
        if (dtIntent.kind === 'done_double') {
          const targetGids = dtIntent.gids.length
            ? dtIntent.gids
            : Object.keys(prof.doubleTopups || {}).filter((k) => prof.doubleTopups[k] && !prof.doubleTopups[k].purchased);
          if (!targetGids.length) {
            return { text: '💎 你当前没有进行中的首充双倍提醒哦～' };
          }
          const closedNames = [];
          for (const gid of targetGids) {
            if (!prof.doubleTopups[gid]) {
              prof.doubleTopups[gid] = {
                gameId: gid,
                gameName: getGameName(gid),
                tierLabel: '648/首充双倍',
                nextAnnivDate: computeNextAnnivDate(GAME_ANNIV_MMDD[gid], today),
                active: false,
                purchased: true,
                purchasedAt: Date.now(),
                triggered: {},
              };
            } else {
              prof.doubleTopups[gid].active = false;
              prof.doubleTopups[gid].purchased = true;
              prof.doubleTopups[gid].purchasedAt = Date.now();
            }
            closedNames.push(getGameName(gid));
          }
          saveUserProfile(uid, prof);
          return {
            text: `✅ 收到！已确认你买完【${closedNames.join('、')}】首充双倍，本周期周年庆前瞻与实装前提醒已全部永久终止，绝不再打扰～`,
          };
        }
        if (dtIntent.kind === 'add_double') {
          const lines = [];
          for (const gid of dtIntent.gids) {
            const gName = getGameName(gid);
            const nextAnniv = computeNextAnnivDate(GAME_ANNIV_MMDD[gid], today);
            ensureSubscribed(prof, gid);
            prof.doubleTopups[gid] = {
              gameId: gid,
              gameName: gName,
              tierLabel: dtIntent.tierLabel || '648双倍',
              nextAnnivDate: nextAnniv,
              isGroup: scope === 'group',
              groupId: scope === 'group' ? String(groupId || '') : '',
              active: true,
              purchased: false,
              purchasedAt: 0,
              createdAt: Date.now(),
              triggered: {},
            };
            lines.push(`• ${gName}【${dtIntent.tierLabel || '648双倍'}】：已绑定周年庆前瞻 + 实装前双层提醒（预计周年节点 ${nextAnniv || '随官方动态追踪'}）`);
          }
          saveUserProfile(uid, prof);
          return {
            text: `💎 已帮你开启周年庆首充双倍防错过提醒：\n${lines.join('\n')}\n\n👉 以后只要买完回我一句「${getGameName(dtIntent.gids[0])}双倍买了」，我就立刻永久终止本轮提醒～`,
          };
        }
      }

      // 1) Pass logging or querying (isolated per QQ user)
      const passIntent = isPassRecordIntent(cleanText, imageUrls, scope);
      if (passIntent) {
        if (passIntent.kind === 'query_pass') {
          return { text: formatUserPassesText(uid) };
        }
        if (passIntent.kind === 'screenshot_pass') {
          const reply = await handlePassScreenshots({ senderQq: uid, imageUrls, cleanText });
          return { text: reply };
        }
        if (passIntent.kind === 'text_pass') {
          const today = getJstTodayYmd();
          const prof = loadUserProfile(uid);
          const lines = passIntent.parsed.map((it) => applyParsedPassItem(prof, it, today));
          saveUserProfile(uid, prof);
          return {
            text: `✅ 已记进你的专属月卡账本（并自动订阅对应二游日历）：\n${lines.join('\n')}\n\n随时发「我的月卡」查倒计时，临期前我会温柔提醒你～`,
          };
        }
      }

      // 2) Subscriptions
      const subIntent = isSubscriptionIntent(cleanText);
      if (subIntent) {
        const prof = loadUserProfile(uid);
        if (subIntent.kind === 'list_sub') {
          if (!prof.subscribedGames.length) {
            return { text: '📅 你目前还没订阅特定二游哦～直接说「订阅 原神 崩铁 蓝色星原 白银之城」就能选你想盯的游戏，或者直接发「二游日历」看全游排期！' };
          }
          const names = prof.subscribedGames.map(getGameName).join('、');
          const brief = await calService.formatBriefForChat(names).catch(() => '');
          return { text: `📅 你的二游订阅列表（${prof.subscribedGames.length} 款）：${names}\n\n${brief || '近期暂无重大版本更新记录～'}` };
        }
        if (subIntent.kind === 'sub') {
          for (const g of subIntent.gids) ensureSubscribed(prof, g);
          saveUserProfile(uid, prof);
          return { text: `✅ 已帮你订阅：${subIntent.gids.map(getGameName).join('、')}\n当前共盯梢 ${prof.subscribedGames.length} 款游戏，大更/卡池/前瞻临近时会自动提醒你～` };
        }
        if (subIntent.kind === 'unsub') {
          prof.subscribedGames = prof.subscribedGames.filter((x) => !subIntent.gids.includes(x));
          saveUserProfile(uid, prof);
          return { text: `👌 已取消订阅：${subIntent.gids.map(getGameName).join('、')}` };
        }
      }

      // 3) Calendar lookup
      const gids = matchGamesInText(cleanText);
      let queryForBrief = cleanText;
      if (!gids.length && scope !== 'group') {
        const prof = loadUserProfile(uid);
        if (prof.subscribedGames.length) {
          queryForBrief = prof.subscribedGames.map(getGameName).join(' ');
        }
      }
      const brief = await calService.formatBriefForChat(queryForBrief).catch(() => '');
      if (!brief) {
        return { text: '📅 近期暂未拉到该游戏的公开版本排期，稍后再试试或换个游戏名问我（支持原神/崩铁/绝区零/鸣潮/蓝色星原/白银之城/终末地/1999/明日方舟/少前2/崩坏3/蔚蓝档案/NIKKE）～' };
      }
      return {
        text: `📅 二游日历速查：\n${brief}\n\n💡 私聊发「订阅 游戏名」可自选提醒，发「原神 30天 大月卡不记」或发月卡截图附「记月卡」还能帮你记月卡倒计时！`,
      };
    },
  };

  return {
    pluginModule,
    start,
    startFuDailyScheduler,
    parsePassLine,
    formatUserPassesText,
    calService,
  };
}

module.exports = { createGameCalendarModule };
