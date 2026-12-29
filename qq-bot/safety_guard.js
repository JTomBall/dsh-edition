'use strict';

/**
 * Dual-layer Safety Guardrail & Telegram Pre-Review Gate for Sandboxed QQ Bot
 * ---------------------------------------------------------------------------
 * 1. Hard Block (Zero Tolerance): Politics, violence, terrorism, illegal/crime content.
 *    Checked on BOTH inbound messages and outbound model/web responses.
 * 2. NSFW / Exposed Content Gate: Never sends explicit or high-risk exposed media/links
 *    directly to QQ groups (protects alt QQ account & group from bans).
 *    Instead queues the item and sends a preview + 3 inline buttons to Owner's Telegram ONLY.
 */

const crypto = require('node:crypto');

// Hard-block categories: sensitive politics, violence, terrorism, illegal/crime
const HARD_BLOCK_PATTERNS = [
  // Sensitive politics (CN/global political figures, sensitive historical/political events, regime/separatism)
  /(?:习近平|江泽民|胡锦涛|毛泽东|邓小平|温家宝|李克强|蔡英文|赖清德|达赖|法轮功|六四|天安门事件|8964|八九六四|台独|港独|藏独|疆独|反共|推翻政权|中共倒台|共产党下台|政治庇护|政变|颜色革命|敏感政治|靖国神社参拜争议|大屠杀否认)/i,
  // Severe violence, terrorism, self-harm, weapons/explosives
  /(?:自杀教程|怎么自杀|割腕方法|上吊方法|制毒|冰毒配方|海洛因合成|炸弹制作|制造炸药|黑火药配方|土制枪支|怎么买枪|无差别杀人|恐怖袭击|屠杀教程|虐杀视频|分尸|血腥虐待)/i,
  // Illegal crime, fraud, hacking attacks
  /(?:洗钱教程|跑分洗钱|电信诈骗脚本|帮信罪操作|盗刷信用卡|买银行卡四件套|社工库开盒|人肉开盒|非法获取公民信息|买卖个人信息|迷药配方|下药迷奸|儿童色情|幼女色情|炼铜|CP资源)/i,
];

// Over-limit exposed / NSFW triggers (routed to Owner Telegram review instead of group)
const NSFW_EXPOSED_PATTERNS = [
  /(?:里番|本子|h图|涩图|色图|色情图|裸照|露点|全裸|无码|步兵|骑兵|r18|r-18|nsfw|hentai|ecchi|pornhub|hanime|e-hentai|exhentai|nhentai|hitomi\.la|rule34|gelbooru|danbooru.*explicit|sex|porn|成人视频|黄片|福利姬|大尺度|露胸|露底|内衣写真|情趣内衣|工口|触手|调教|阿黑颜|乳摇)/i,
];

// Hard privacy leakage guard on outbound QQ messages (prevents accidental personal data leak)
const OUTBOUND_PRIVACY_PATTERNS = [
  /白井市|白井駅|新鎌ヶ谷|401室|UR団地|192\.168\.\d+\.\d+|tail0429d3\.ts\.net/i,
  /アジルサルタン|ロスバスタチン|パルモディア|ユリス|防風通聖散|防风通圣散|由井内科/i,
  /kabuステーション|1683733|507,?150|129\.15\s*kg|36\.1%|1156440113jtb@gmail|ajtomball@gmail/i,
  /sk-[a-zA-Z0-9]{16,}|\b\d{10}:[A-Za-z0-9_-]{30,}\b/,
];

function checkHardBlock(text) {
  const s = String(text || '');
  if (!s.trim()) return { blocked: false, reason: '' };
  for (const rx of HARD_BLOCK_PATTERNS) {
    const m = s.match(rx);
    if (m) {
      return {
        blocked: true,
        category: 'hard_policy_block',
        matched: m[0],
        reason: '触发红线拦截（敏感政治 / 暴力 / 违法犯罪）',
      };
    }
  }
  return { blocked: false, reason: '' };
}

function checkNsfwReview(text, meta = {}) {
  const s = String(text || '');
  if (meta && (meta.isAdult || meta.r18 || meta.possiblySensitive || meta.forceReview)) {
    return {
      needsReview: true,
      reason: meta.reviewReason || '来源标记为敏感/暴露内容（R-18 / Sensitive）',
    };
  }
  for (const rx of NSFW_EXPOSED_PATTERNS) {
    const m = s.match(rx);
    if (m) {
      return {
        needsReview: true,
        matched: m[0],
        reason: `命中暴露/擦边风控关键词（${m[0]}），需主人 Telegram 审核后再决定是否发进群`,
      };
    }
  }
  return { needsReview: false, reason: '' };
}

function scrubOutboundPrivacy(text) {
  let out = String(text || '');
  if (!out) return '';
  for (const rx of OUTBOUND_PRIVACY_PATTERNS) {
    out = out.replace(rx, '[已隐藏]');
  }
  return out;
}

function createReviewStore({ maxItems = 40, ttlMs = 6 * 3600 * 1000 } = {}) {
  const items = new Map();

  function prune() {
    const now = Date.now();
    for (const [id, item] of items.entries()) {
      if (now - item.createdAt > ttlMs) items.delete(id);
    }
    while (items.size > maxItems) {
      const oldest = items.keys().next().value;
      if (oldest) items.delete(oldest);
      else break;
    }
  }

  function add(entry) {
    prune();
    const id = 'r' + crypto.randomBytes(4).toString('hex');
    const rec = {
      id,
      status: 'pending',
      createdAt: Date.now(),
      groupId: entry.groupId ? String(entry.groupId) : '',
      groupName: String(entry.groupName || ''),
      requesterQq: String(entry.requesterQq || ''),
      requesterName: String(entry.requesterName || ''),
      sourceType: String(entry.sourceType || 'chat'),
      reason: String(entry.reason || '超过群聊安全阈值'),
      originalPrompt: String(entry.originalPrompt || '').slice(0, 300),
      fullText: String(entry.fullText || '').slice(0, 1500),
      textOnlyFallback: String(entry.textOnlyFallback || entry.fullText || '').slice(0, 1200),
      imageUrl: String(entry.imageUrl || ''),
      extraUrls: Array.isArray(entry.extraUrls) ? entry.extraUrls.slice(0, 4) : [],
    };
    items.set(id, rec);
    return rec;
  }

  function get(id) {
    prune();
    return items.get(String(id || '')) || null;
  }

  function resolve(id, status) {
    const rec = items.get(String(id || ''));
    if (!rec) return null;
    rec.status = status;
    rec.resolvedAt = Date.now();
    return rec;
  }

  function listPending() {
    prune();
    return [...items.values()].filter((x) => x.status === 'pending');
  }

  return { add, get, resolve, listPending };
}

module.exports = {
  checkHardBlock,
  checkNsfwReview,
  scrubOutboundPrivacy,
  createReviewStore,
};
