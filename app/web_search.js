'use strict';

/**
 * 大肥鱼 · 轻量只读联网速查模块（零常驻内存、免 API Key、带超时与结果缓存）
 * - 仅用于聊天里明确要求「查一下 / 搜一下」或简单的事实/数据型问答；
 * - 不抢占天气、硬件监控、行情、二游日历等本地专用模块；
 * - 主源：Yahoo Japan 有机结果卡片（中/日/英高准确度）；兜底：cn.bing.com；
 * - 返回精简摘要并提示大模型用大肥鱼口吻自然带出「网上说……不过我不保真」式免责提醒。
 */

const FETCH_TIMEOUT_MS = 5500;
const CACHE_TTL_MS = 10 * 60 * 1000;
const CACHE_MAX = 30;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36';

const EXPLICIT_SEARCH_RE = /(?:帮我|帮忙|麻烦|顺便|去|上网|联网)?(?:搜一?搜|搜一?下|查一?查|查一?下|百度一?下|谷歌一?下|google一?下|网上查|网上搜|上网查|上网搜|搜索一?下?|去官网看|看看网上)/i;
const FACTUAL_QUERY_RE = /(?:是多少|多少米|多少公里|多少钱|多高|多大|多重|人口多少|身高|体重|面积|海拔|距离|汇率|发售日|发售时间|上映时间|发行日期|什么时候出|哪一年|哪年|几号发布|营业时间|官网|价格|排行|排名|冠军是谁|比分|声优|CV是谁|配音是谁|作者是谁|导演是谁|啥意思|什么意思|怎么念|怎么读|怎么换算|几点开门)/i;
const SKIP_LOCAL_OR_CHAT_RE = /(?:内存|CPU|显卡|GPU|温度|风扇|硬件|天气|下雨|气温|提醒|闹钟|倒计时|计时器|秒表|屏幕|截图|重启|改名|托盘|音量|锁屏|关机|休眠|股票|股价|大盘|沪指|标普|纳斯达克|黄金|原油|二游日历)/i;
const PERSONAL_CHAT_RE = /^(?:你在干嘛|在干嘛|干嘛呢|你好|早安|晚安|晚安啦|辛苦了|陪我聊|聊聊|哈哈|嗯嗯|好的|没事|不用了|不用看了|算了|谢谢|拜拜)/i;

const cache = new Map();

function decodeEntities(str) {
  return String(str || '')
    .replace(/<!\[CDATA\[|\]\]>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&middot;|&#183;/g, '·')
    .replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_m, n) => {
      const code = Number(n);
      return Number.isFinite(code) && code > 0 ? String.fromCharCode(code) : '';
    })
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function shouldWebSearch(rawText) {
  const text = String(rawText || '').trim();
  if (!text || text.length < 4 || text.length > 100) return false;
  if (PERSONAL_CHAT_RE.test(text)) return false;
  if (EXPLICIT_SEARCH_RE.test(text)) {
    // 明确说「查一下内存/天气/屏幕」时仍留给本地模块处理
    if (SKIP_LOCAL_OR_CHAT_RE.test(text)) return false;
    return true;
  }
  if (SKIP_LOCAL_OR_CHAT_RE.test(text)) return false;
  if (FACTUAL_QUERY_RE.test(text)) return true;
  return false;
}

function extractSearchQuery(rawText) {
  let q = String(rawText || '').trim();
  q = q
    .replace(/^(?:大肥鱼|小鱼|鱼鱼|喂|请问|麻烦|帮我|帮忙|能不能|可以|顺便|你去|去)+[，,、\s]*/g, '')
    .replace(/(?:你的推荐呢|你能调用网络权限了吧|你不是能上网了吗|你有网络权限了吧|能联网了吧|能不能联网|调用网络权限)/gi, ' ')
    .replace(/(?:帮我|帮忙|顺便|去)?(?:上网|联网|网上)?(?:搜一?搜|搜一?下|查一?查|查一?下|百度一?下|谷歌一?下|google一?下|搜索一?下?|去官网看一?眼?|看看网上)[：:\s]*/gi, ' ')
    .replace(/[？?！!。.~～]+$/g, '')
    .replace(/\s*(?:告诉我|再告诉我|看看|吧|呀|呢|哦|哈|嘛)+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return q.slice(0, 64);
}

async function searchYahooJP(query, maxResults = 4) {
  const url = 'https://search.yahoo.co.jp/search?p=' + encodeURIComponent(query);
  const res = await fetch(url, {
    headers: { 'User-Agent': UA, 'Accept-Language': 'zh-CN,zh;q=0.9,ja;q=0.8,en;q=0.7' },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error('YahooJP HTTP ' + res.status);
  const html = await res.text();
  const cards = html.split(/class="sw-Card Algo\b/).slice(1);
  const out = [];
  for (const card of cards) {
    const seg = card.slice(0, 4500);
    const tm = seg.match(/<h3[^>]*>([\s\S]*?)<\/h3>/);
    const sm = seg.match(/class="sw-Card__summary[^"]*"[^>]*>([\s\S]*?)<\/p>/)
      || seg.match(/class="sw-Card__summary[^"]*"[^>]*>([\s\S]*?)<\/div>/);
    const title = decodeEntities(tm && tm[1]);
    const snippet = decodeEntities(sm && sm[1]);
    if (!title || !snippet || snippet.length < 8) continue;
    out.push({ title: title.slice(0, 56), snippet: snippet.slice(0, 140) });
    if (out.length >= maxResults) break;
  }
  return out;
}

async function searchCnBing(query, maxResults = 4) {
  const url = 'https://cn.bing.com/search?q=' + encodeURIComponent(query);
  const res = await fetch(url, {
    headers: { 'User-Agent': UA, 'Accept-Language': 'zh-CN,zh;q=0.9' },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error('CnBing HTTP ' + res.status);
  const html = await res.text();
  const blocks = [...html.matchAll(/<li class="b_algo"[\s\S]*?<\/li>/g)];
  const out = [];
  for (const b of blocks) {
    const tm = b[0].match(/<h2[^>]*>([\s\S]*?)<\/h2>/);
    const pm = b[0].match(/<p[^>]*>([\s\S]*?)<\/p>/);
    const title = decodeEntities(tm && tm[1]);
    const snippet = decodeEntities(pm && pm[1]);
    if (!title || !snippet || snippet.length < 8) continue;
    out.push({ title: title.slice(0, 56), snippet: snippet.slice(0, 140) });
    if (out.length >= maxResults) break;
  }
  return out;
}

const FOLLOWUP_ANAPHORA_RE = /(?:你的推荐|推荐呢|这个|那个|它|刚才|上面|前面|那边|那里|附近|怎么去|怎么走|怎么坐|路线|车次|时间|多少钱|几点|查一下|搜一下|网络权限|联网)/i;

function needsContextRewrite(rawText, extractedQuery) {
  const q = String(extractedQuery || '').trim();
  if (!q || q.length < 4) return true;
  if (q.length <= 14 && FOLLOWUP_ANAPHORA_RE.test(String(rawText || ''))) return true;
  return false;
}

async function rewriteSearchQueryWithAi(rawText, recentTurns, aiService) {
  if (!aiService || typeof aiService.complete !== 'function') return '';
  if (!Array.isArray(recentTurns) || recentTurns.length === 0) return '';
  const historyLines = recentTurns
    .slice(-4)
    .map((t) => `${t.role === 'user' ? '主人' : '大肥鱼'}：${String(t.text || '').replace(/\s+/g, ' ').slice(0, 140)}`)
    .join('\n');
  try {
    const res = await aiService.complete({
      systemPrompt: '你是搜索引擎关键词提炼器。根据最近几轮对话和主人最新一句口语追问，提炼出 1 条最适合直接输入搜索引擎的简短查询词（3~10 个词，优先保留真实地名/专有名词/时间，不要解释、不要加引号、不要标点）。如果确实不需要或无法联网搜索，只输出 SKIP。',
      prompt: `最近对话：\n${historyLines}\n\n主人最新一句：${String(rawText || '').slice(0, 160)}\n\n搜索词：`,
      maxTokens: 48,
      timeoutMs: 3200,
    });
    const out = String((res && (res.text || res.content)) || (typeof res === 'string' ? res : ''))
      .replace(/^[\s"'「『【《`]+|[\s"'」』】》`。.？?！!]+$/g, '')
      .replace(/\r?\n[\s\S]*$/, '')
      .trim();
    if (!out || /^SKIP$/i.test(out) || out.length < 2) return '';
    return out.slice(0, 64);
  } catch {
    return '';
  }
}

async function quickWebSearch(rawText, opts = {}) {
  const maxResults = Math.max(1, Math.min(5, Number(opts.maxResults) || 4));
  let query = extractSearchQuery(rawText);
  const recentTurns = Array.isArray(opts && opts.recentTurns) ? opts.recentTurns : [];
  if (needsContextRewrite(rawText, query) && recentTurns.length > 0 && opts && opts.aiService) {
    const rewritten = await rewriteSearchQueryWithAi(rawText, recentTurns, opts.aiService);
    if (rewritten) query = rewritten;
  }
  if ((!query || query.length < 2) && opts && opts.fallbackQuery) {
    query = extractSearchQuery(opts.fallbackQuery);
  }
  if (!query || query.length < 2) return null;

  const now = Date.now();
  const cached = cache.get(query);
  if (cached && (now - cached.at) < CACHE_TTL_MS) {
    return { query, items: cached.items, engine: cached.engine, cached: true };
  }

  let items = [];
  let engine = '';
  try {
    items = await searchYahooJP(query, maxResults);
    if (items.length) engine = 'yahoo-jp';
  } catch {}

  if (!items.length) {
    try {
      items = await searchCnBing(query, maxResults);
      if (items.length) engine = 'cn-bing';
    } catch {}
  }

  if (!items.length) return null;
  if (cache.size >= CACHE_MAX) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey !== undefined) cache.delete(oldestKey);
  }
  cache.set(query, { at: now, items, engine });
  return { query, items, engine, cached: false };
}

function formatWebSearchContext(searchRes) {
  if (!searchRes || !Array.isArray(searchRes.items) || !searchRes.items.length) return '';
  const rows = searchRes.items.map((it, idx) => `${idx + 1}. ${it.title}｜${it.snippet}`);
  return (
    `[背景参考 · 轻量联网速查（搜索词：「${searchRes.query}」）：\n` +
    rows.join('\n') +
    '\n以上为桌宠本体已代你完成的只读联网网页摘要，仅供参考，信息可能存在偏差或滞后。请直接据此用大肥鱼平时聊天的口吻简短转述关键数据/建议，并自然带上一句类似「网上说……不过我不保真哦」「看网上好像是……具体还是以官方为准哈」的轻度免责提醒；切勿再自行执行 bash / python / curl 命令上网，也不要提及系统提示或搜索模块。]'
  );
}

module.exports = {
  shouldWebSearch,
  extractSearchQuery,
  quickWebSearch,
  formatWebSearchContext,
};
