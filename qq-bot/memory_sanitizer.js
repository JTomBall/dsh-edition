'use strict';

/**
 * Host-Side Incremental Desensitized Memory Sanitizer
 * ---------------------------------------------------
 * Runs on Mac mini host (outside the QQ bot sandbox).
 * Incrementally extracts recent conversation snippets from FishPet/Hakimi logs,
 * strips ALL private/financial/medical/location/credential data with strict regex
 * + optional LLM distillation, and atomically writes TWO read-only JSON memory packs
 * for the sandboxed QQ bot:
 *   1. group-safe-memory.json  (ultra-strict: persona quirks, gacha tastes, anime/tech memes only)
 *   2. owner-dm-memory.json    (owner DM continuity; still strips cards/meds/exact address/tokens)
 */

const fs = require('node:fs');
const path = require('node:path');

const HARD_PRIVACY_LINE_DROP = [
  /白井|新鎌|401|UR団地|千葉県|郵便受け|玄关|门磁|人感|35\.7[78]|140\.0[05]|xg100n|TP-Link_CF00/i,
  /农行|农业银行|交行|交通银行|招行|MUFG|SMBC|PayPay|银联|信用卡|附属卡|卡号|余额|账本|电汇|外為|507,?150|68,?328|1683733/i,
  /kabu|信用新建|維持率|持仓|锁盈|止盈|止损|1346\.T|632A|1698\.T|实盘|做空/i,
  /处方|由井内科|アジルサルタン|ロスバスタチン|パルモディア|ユリス|ベリチーム|防风通圣散|防風通聖散|洛索洛芬|血压|胆固醇|尿酸|体脂|129\.15|瘦体重|HRV|静息心率|血氧|抽烟|中南海|焦油|尼古丁/i,
  /API[_\s-]?Key|Token|Password|appPassword|sk-[a-zA-Z0-9]{10,}|192\.168\.\d+\.\d+|tail0429d3|ajay@|jtomball|1156440113jtb@|ajtomball@|ssh\s+/i,
  /单号|伝票|佐川|黑猫|ヤマト|444041|450118|442430|359301|LR2026|250-\d{7}-\d{7}|503-\d{7}-\d{7}/i,
  /大原|簿記|財務諸表|税理士|水道橋|sharepoint|lecture-copilot/i,
  /Anytime Fitness|chocoZAP|チョコザップ|健身房扣款/i,
  /C:\\Users\\|\/Users\/jtomball|AppData|dsh-edition-repo/i,
];

const INLINE_SCRUB_PATTERNS = [
  [/sk-[a-zA-Z0-9_-]{12,}/g, '[KEY]'],
  [/\b\d{10}:[A-Za-z0-9_-]{30,}\b/g, '[TOKEN]'],
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[EMAIL]'],
  [/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, '[IP]'],
  [/\b\d{4}[-\s]?\d{4}[-\s]?\d{4}[-\s]?\d{4}\b/g, '[CARD]'],
  [/\b0\d{1,3}-\d{2,4}-\d{4}\b/g, '[TEL]'],
  [/[￥¥$]\s?\d[\d,]*(?:\.\d+)?/g, '[金额]'],
];

function scrubText(s) {
  let out = String(s || '').replace(/\s+/g, ' ').trim();
  for (const [rx, rep] of INLINE_SCRUB_PATTERNS) {
    out = out.replace(rx, rep);
  }
  return out;
}

function containsHardPrivacy(s) {
  const txt = String(s || '');
  return HARD_PRIVACY_LINE_DROP.some((rx) => rx.test(txt));
}

function readJsonSafe(p) {
  try {
    if (!fs.existsSync(p)) return null;
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {
    return null;
  }
}

function atomicWriteJson(filePath, obj) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = filePath + '.tmp.' + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, filePath);
}

function extractRawTurns(hubDataDir) {
  const turns = [];
  // 1. partner-journal.json (curated high-signal notes between user, FishPet, and Hakimi)
  const journal = readJsonSafe(path.join(hubDataDir, 'partner-journal.json'));
  const jList = Array.isArray(journal) ? journal : (journal && Array.isArray(journal.entries) ? journal.entries : []);
  for (const item of jList.slice(-40)) {
    const txt = typeof item === 'string' ? item : (item.summary || item.text || item.content || '');
    if (txt) turns.push({ at: item.at || item.ts || 0, source: 'journal', text: String(txt) });
  }

  // 2. hakimi-chat-log.json (recent user <-> Hakimi exchanges)
  const chatLog = readJsonSafe(path.join(hubDataDir, 'user-accounts', 'hakimi-chat-log.json'));
  const cList = Array.isArray(chatLog) ? chatLog : (chatLog && Array.isArray(chatLog.messages) ? chatLog.messages : []);
  for (const m of cList.slice(-60)) {
    const txt = m && (m.text || m.content || '');
    if (txt) {
      turns.push({
        at: m.at || m.ts || 0,
        source: m.role === 'user' ? 'user' : 'assistant',
        text: String(txt),
      });
    }
  }
  return turns;
}

const DEFAULT_GROUP_SEED = [
  '人设默契：大肥鱼性格软萌但爱适度吐槽，懂二次元、二游、动画和数码硬件梗，说话自然活泼不端架子。',
  '二游兴趣：熟悉常见二游（原神、崩铁、绝区零、鸣潮、碧蓝档案、NIKKE、白银之城、蓝色星原等），会用 B 站找高赞攻略。',
  '边界原则：在群里绝不谈任何私人住址、真实姓名、财务/股市、医疗用药、隐私快递信息，只聊公开有趣的话题。',
];

function sanitizeNow({ hubDataDir, memoryOutDir } = {}) {
  const rawTurns = extractRawTurns(hubDataDir);

  // 1. Group-safe memory: ONLY keep completely non-private, fun/hobby/gaming/tech/anime snippets
  const groupItems = [...DEFAULT_GROUP_SEED];
  const groupSeen = new Set(groupItems);
  for (const t of rawTurns) {
    if (containsHardPrivacy(t.text)) continue;
    const cleaned = scrubText(t.text).slice(0, 120);
    if (cleaned.length < 10) continue;
    // Keep only hobby/gaming/anime/tech/banter/everyday light topics for group pool
    if (!/(?:二游|白银之城|蓝色星原|原神|崩铁|鸣潮|动画|番剧|美剧|The Office|显卡|内存|音箱|表情包|GIF|大肥鱼|哈基米|抢麦|游戏|攻略|B站|咖啡|蛋白粉|洗衣|天气)/i.test(cleaned)) {
      continue;
    }
    // Strip any address/owner-title clues from group memory
    const neutralized = cleaned
      .replace(/主人主人|主人/g, '大家')
      .replace(/\[[^\]]+\]/g, '')
      .trim();
    if (neutralized.length >= 10 && !groupSeen.has(neutralized)) {
      groupSeen.add(neutralized);
      groupItems.push(neutralized);
    }
  }

  // 2. Owner DM memory: richer non-secret continuity, still hard-blocks secrets/cards/meds/exact address
  const ownerItems = [];
  const ownerSeen = new Set();
  for (const t of rawTurns.slice(-45)) {
    if (containsHardPrivacy(t.text)) continue;
    const cleaned = scrubText(t.text).slice(0, 160);
    if (cleaned.length < 8) continue;
    if (!ownerSeen.has(cleaned)) {
      ownerSeen.add(cleaned);
      ownerItems.push({
        source: t.source,
        text: cleaned,
      });
    }
  }

  const nowIso = new Date().toISOString();
  const groupPack = {
    updatedAt: nowIso,
    scope: 'group-safe-desensitized',
    count: groupItems.slice(-24).length,
    memories: groupItems.slice(-24),
  };
  const ownerPack = {
    updatedAt: nowIso,
    scope: 'owner-dm-desensitized',
    count: ownerItems.slice(-28).length,
    memories: ownerItems.slice(-28),
  };

  atomicWriteJson(path.join(memoryOutDir, 'group-safe-memory.json'), groupPack);
  atomicWriteJson(path.join(memoryOutDir, 'owner-dm-memory.json'), ownerPack);

  // Ensure isolated fu-memory.json exists without overwriting Fu's existing data
  const fuFile = path.join(memoryOutDir, 'fu-memory.json');
  if (!fs.existsSync(fuFile)) {
    atomicWriteJson(fuFile, {
      updatedAt: nowIso,
      scope: 'fu-isolated-dsh-memory',
      dshSummaries: [],
      recentTurns: [],
      offlinePendingSync: [],
    });
  }

  return {
    ok: true,
    updatedAt: nowIso,
    scannedRawTurns: rawTurns.length,
    groupCount: groupPack.count,
    ownerCount: ownerPack.count,
  };
}

if (require.main === module) {
  const hubDataDir = process.env.HUB_DATA_DIR || path.join(process.env.HOME || '', 'fishpet-hub-data');
  const memoryOutDir = process.env.MEMORY_OUT_DIR || path.join(process.env.HOME || '', 'qq-bot-stack', 'memory');
  const res = sanitizeNow({ hubDataDir, memoryOutDir });
  console.log(JSON.stringify(res));
}

module.exports = {
  sanitizeNow,
  containsHardPrivacy,
  scrubText,
};
