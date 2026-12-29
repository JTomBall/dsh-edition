'use strict';

/**
 * Per-User Sandboxed Gacha Daily Checklist Tracker for QQ Bot (Section 二 · Item 7)
 * ---------------------------------------------------------------------------------
 * Isolated per QQ user inside `~/qq-bot-stack/data/game-daily/user-<qq>.json`.
 * Auto-resets daily at 04:00 JST (matching standard gacha server daily reset).
 */

const fs = require('node:fs');
const path = require('node:path');

const KNOWN_GAMES = [
  { id: 'genshin', name: '原神', re: /原神|genshin/i },
  { id: 'starrail', name: '崩坏：星穹铁道', re: /崩铁|星铁|星穹铁道|hsr/i },
  { id: 'zzz', name: '绝区零', re: /绝区零|zzz/i },
  { id: 'wuwa', name: '鸣潮', re: /鸣潮|wuwa/i },
  { id: 'azurpromilia', name: '蓝色星原：旅谣', re: /蓝色星原|旅谣/i },
  { id: 'silverpalace', name: '白银之城', re: /白银之城|白银/i },
  { id: 'endfield', name: '明日方舟：终末地', re: /终末地|endfield/i },
  { id: 'arknights', name: '明日方舟', re: /明日方舟(?!.*终末地)|方舟(?!.*终末地)/i },
  { id: 'reverse1999', name: '重返未来：1999', re: /重返未来|1999/i },
  { id: 'hi3', name: '崩坏3', re: /崩坏\s*3|崩\s*3|hi3/i },
  { id: 'gf2', name: '少女前线2：追放', re: /少前\s*2|少女前线\s*2|追放|gf2/i },
  { id: 'bluearchive', name: '蔚蓝档案', re: /蔚蓝档案|碧蓝档案/i },
  { id: 'nikke', name: 'NIKKE', re: /nikke|妮姬/i },
];

function getDailyResetKey(nowMs = Date.now()) {
  // 04:00 JST daily reset => shift +5h instead of +9h so 00:00-03:59 JST belongs to previous day
  return new Date(nowMs + 5 * 3600 * 1000).toISOString().slice(0, 10);
}

function readJsonSafe(p, fallback) {
  try { if (fs.existsSync(p)) return JSON.parse(fs.readFileSync(p, 'utf8')); } catch {}
  return fallback;
}

function writeJsonAtomic(p, obj) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = `${p}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, p);
}

function matchGames(text) {
  const found = [];
  for (const g of KNOWN_GAMES) {
    if (g.re.test(String(text || '')) && !found.some((x) => x.id === g.id)) {
      found.push(g);
    }
  }
  return found;
}

function createGameDailyModule({ dataDir, log = () => {} } = {}) {
  const dir = path.join(dataDir, 'game-daily');
  fs.mkdirSync(dir, { recursive: true });

  function profileFile(qq) {
    return path.join(dir, `user-${String(qq).replace(/[^0-9a-zA-Z_-]/g, '')}.json`);
  }

  function loadUser(qq) {
    const today = getDailyResetKey();
    const saved = readJsonSafe(profileFile(qq), null);
    const prof = (saved && typeof saved === 'object')
      ? saved
      : { games: [], doneDate: today, doneIds: [] };
    if (!Array.isArray(prof.games)) prof.games = [];
    if (prof.doneDate !== today) {
      prof.doneDate = today;
      prof.doneIds = [];
    }
    if (!Array.isArray(prof.doneIds)) prof.doneIds = [];
    return prof;
  }

  function saveUser(qq, prof) {
    writeJsonAtomic(profileFile(qq), prof);
  }

  function formatDailyText(prof) {
    if (!prof.games.length) {
      return '📋 你的二游日课清单还是空的哦～\n直接发「加日课 原神 崩铁 鸣潮」建好清单，之后一句「原神做完了」「全部做完」就能秒打卡！（每天 04:00 JST 自动重置）';
    }
    const doneSet = new Set(prof.doneIds);
    const doneCount = prof.games.filter((g) => doneSet.has(g.id)).length;
    const lines = [`📋 今日二游日课打卡（${prof.doneDate} · 已完成 ${doneCount}/${prof.games.length}）`];
    for (const g of prof.games) {
      lines.push(`${doneSet.has(g.id) ? '✅' : '⬜'} ${g.name}`);
    }
    if (doneCount === prof.games.length) {
      lines.push('\n🎉 今日份体力与委托全部清完啦，安心摸鱼！');
    } else {
      lines.push('\n💡 口语打卡：「原神清完了」 / 「全部做完」 / 「加日课 绝区零」 / 「删日课 崩铁」');
    }
    return lines.join('\n');
  }

  return {
    id: 'game_daily',
    name: '二游每日日课一键打卡',
    scope: ['group', 'owner_dm', 'fu_dm'],
    match: ({ cleanText }) => {
      const t = String(cleanText || '').trim();
      if (!t || t.length > 60) return false;
      if (/^(?:帮我|请)?(?:查一?下|看看|我的|今日)?(?:二游)?(?:日课|日常打卡|清体力)(?:清单|列表)?[吗呢呀？?]*$/i.test(t)) return true;
      if (/^(?:帮我)?(?:加日课|添加日课|删日课|删除日课|去掉日课|重置日课)/i.test(t)) return true;
      if (/^(?:日课)?(?:全部做完了?|全都做完了?|都清完了?|全部清完了?|日课全清)$/i.test(t)) return true;
      if (matchGames(t).length > 0 && /(?:做完了?|清完了?|清好体力了?|打卡|日课完成|日常做完了?|日常清完了?)/.test(t)) return true;
      return false;
    },
    run: async ({ cleanText, senderQq }) => {
      const uid = String(senderQq || 'anon');
      const prof = loadUser(uid);
      const t = String(cleanText || '').trim();

      if (/^(?:帮我)?重置日课$/i.test(t)) {
        prof.doneIds = [];
        saveUser(uid, prof);
        return { text: '🔄 已重置今日日课勾选状态！\n\n' + formatDailyText(prof) };
      }

      if (/^(?:帮我)?(?:加日课|添加日课)\s*(.+)$/i.test(t)) {
        const picked = matchGames(t);
        const body = t.replace(/^(?:帮我)?(?:加日课|添加日课)\s*/i, '').trim();
        if (picked.length) {
          for (const g of picked) {
            if (!prof.games.some((x) => x.id === g.id)) prof.games.push({ id: g.id, name: g.name });
          }
        } else if (body) {
          const customId = 'custom_' + body.slice(0, 12);
          if (!prof.games.some((x) => x.id === customId)) prof.games.push({ id: customId, name: body.slice(0, 20) });
        }
        saveUser(uid, prof);
        return { text: '✅ 已加入每日日课清单！\n\n' + formatDailyText(prof) };
      }

      if (/^(?:帮我)?(?:删日课|删除日课|去掉日课)\s*(.+)$/i.test(t)) {
        const picked = matchGames(t);
        const body = t.replace(/^(?:帮我)?(?:删日课|删除日课|去掉日课)\s*/i, '').trim();
        if (picked.length) {
          const rmIds = new Set(picked.map((x) => x.id));
          prof.games = prof.games.filter((g) => !rmIds.has(g.id));
          prof.doneIds = prof.doneIds.filter((id) => !rmIds.has(id));
        } else if (body) {
          prof.games = prof.games.filter((g) => !g.name.includes(body));
        }
        saveUser(uid, prof);
        return { text: '👌 已从日课清单移除！\n\n' + formatDailyText(prof) };
      }

      if (/^(?:日课)?(?:全部做完了?|全都做完了?|都清完了?|全部清完了?|日课全清)$/i.test(t)) {
        if (!prof.games.length) return { text: formatDailyText(prof) };
        prof.doneIds = prof.games.map((g) => g.id);
        saveUser(uid, prof);
        return { text: formatDailyText(prof) };
      }

      const picked = matchGames(t);
      if (picked.length && /(?:做完了?|清完了?|清好体力了?|打卡|日课完成|日常做完了?|日常清完了?)/.test(t)) {
        for (const g of picked) {
          if (!prof.games.some((x) => x.id === g.id)) prof.games.push({ id: g.id, name: g.name });
          if (!prof.doneIds.includes(g.id)) prof.doneIds.push(g.id);
        }
        saveUser(uid, prof);
        return { text: `✅ 已打卡：${picked.map((g) => g.name).join('、')}！\n\n` + formatDailyText(prof) };
      }

      return { text: formatDailyText(prof) };
    },
  };
}

module.exports = { createGameDailyModule };
