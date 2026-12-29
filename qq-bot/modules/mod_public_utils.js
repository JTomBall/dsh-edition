'use strict';

/**
 * Public Utility Suite for Sandboxed QQ Bot (Section 一 · Items 1–5)
 * -------------------------------------------------------------------
 * Zero private-data dependencies; safe for Groups, Owner DM, and Fu DM:
 *   1. Live Web Search (`web_search.js`) + Gemini concise synthesis
 *   2. Public FX Rate & Cross-Border Price Converter (Frankfurter / open.er-api.com)
 *   3. Multi-Provider Route Planner (`route_planner.js`, default Google Maps + arrive-by!)
 *   4. Event Poster / Timetable / Announcement Image -> Schedule Extraction + `.ics` file
 *   5. BreezeBlue Cloud Voice Easter Egg (`用语音说 ...`, 60s per-bucket cooldown)
 */

const fs = require('node:fs');
const path = require('node:path');

function loadLib(name) {
  const candidates = [
    path.join(__dirname, '..', 'lib', name),
    path.join(__dirname, '..', '..', 'app', name),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return require(p);
  }
  return null;
}

const webSearch = loadLib('web_search.js');
const routePlanner = loadLib('route_planner.js');

const CURRENCY_ALIASES = [
  { code: 'JPY', name: '日元', re: /(?:日元|日币|円|jpy|yen)/i },
  { code: 'CNY', name: '人民币', re: /(?:人民币|元|块|rmb|cny)/i },
  { code: 'USD', name: '美元', re: /(?:美元|美金|美刀|刀|usd|\$)/i },
  { code: 'HKD', name: '港币', re: /(?:港币|港元|hkd)/i },
  { code: 'EUR', name: '欧元', re: /(?:欧元|欧|eur|€)/i },
  { code: 'GBP', name: '英镑', re: /(?:英镑|镑|gbp|£)/i },
  { code: 'KRW', name: '韩元', re: /(?:韩元|韩币|krw)/i },
  { code: 'TWD', name: '新台币', re: /(?:台币|新台币|twd)/i },
];

function detectCurrencyCode(s) {
  const t = String(s || '');
  for (const c of CURRENCY_ALIASES) {
    if (c.re.test(t)) return c.code;
  }
  return '';
}

function currencyName(code) {
  const hit = CURRENCY_ALIASES.find((c) => c.code === code);
  return hit ? hit.name : code;
}

function createPublicUtilsModules({
  stackDir,
  llm,
  callOneBot,
  sendQqGroup,
  sendQqPrivate,
  checkHardBlock,
  hubVoiceEggUrl = 'http://127.0.0.1:18790/api/qq/tts-egg',
  getHubVoiceToken = () => '',
  log = () => {},
} = {}) {
  const sharedHostDir = path.join(stackDir, 'llbot_config', 'shared_media');
  const sharedContainerDir = '/app/llbot/data/shared_media';
  try { fs.mkdirSync(sharedHostDir, { recursive: true }); } catch {}

  // Cached public FX table (USD base, 30m TTL)
  let fxCache = { at: 0, rates: null, source: '' };
  const routeProviderByBucket = new Map();
  const voiceEggCooldown = new Map(); // bucketKey -> lastAt

  async function getFxRates() {
    if (fxCache.rates && Date.now() - fxCache.at < 30 * 60 * 1000) {
      return fxCache;
    }
    try {
      const r = await fetch('https://open.er-api.com/v6/latest/USD', { signal: AbortSignal.timeout(10000) });
      if (r.ok) {
        const j = await r.json();
        if (j && j.rates && j.rates.JPY && j.rates.CNY) {
          fxCache = { at: Date.now(), rates: j.rates, source: 'open.er-api.com' };
          return fxCache;
        }
      }
    } catch {}
    try {
      const r = await fetch('https://api.frankfurter.dev/v1/latest?base=USD', { signal: AbortSignal.timeout(10000) });
      if (r.ok) {
        const j = await r.json();
        if (j && j.rates) {
          fxCache = { at: Date.now(), rates: { USD: 1, ...j.rates }, source: 'ECB/Frankfurter' };
          return fxCache;
        }
      }
    } catch {}
    return fxCache.rates ? fxCache : null;
  }

  function convertAmount(amount, fromCode, toCode, rates) {
    const rFrom = Number(rates[fromCode]);
    const rTo = Number(rates[toCode]);
    if (!rFrom || !rTo) return null;
    return (Number(amount) / rFrom) * rTo;
  }

  // -----------------------------------------------------------------------
  // 1. Live Web Search Module
  // -----------------------------------------------------------------------
  const webSearchMod = {
    id: 'web_search',
    name: '联网实时速查',
    scope: ['group', 'owner_dm', 'fu_dm'],
    match: ({ cleanText }) => {
      const t = String(cleanText || '').trim();
      if (!t || t.length > 100 || /https?:\/\//i.test(t)) return false;
      if (/^(?:帮我|请)?(?:联网|上网)?(?:搜一?下|查一?下|搜索|谷歌一?下|google|百度一?下|查查|搜搜)\s*\S+/i.test(t)) {
        if (/(?:天气|气温|汇率|三谋|率土|公告|区服|月卡|日历|日课|提醒|快递|账单|盯梢|路线)/i.test(t)) return false;
        return true;
      }
      return false;
    },
    run: async ({ cleanText, visionContext = null }) => {
      if (!webSearch || typeof webSearch.quickWebSearch !== 'function') {
        return { text: '联网搜索库暂未加载，稍后再试试～' };
      }
      let q = cleanText
        .replace(/^(?:帮我|请)?(?:联网|上网)?(?:搜一?下|查一?下|搜索|谷歌一?下|google|百度一?下|查查|搜搜)\s*/i, '')
        .trim();
      if (visionContext && visionContext.ok) {
        const g = String(visionContext.detectedGame || '').trim();
        const kw = String(visionContext.detectedKeywords || '').split(/[，,、]/).map((s) => s.trim()).filter(Boolean).slice(0, 3).join(' ');
        if (/^(?:这个|这张图|这图|这角色|这个游戏|她|他|它|这是啥|这是什么)/.test(q) || (g && !q.includes(g))) {
          q = [g, kw, q.replace(/^(?:这个|这张图|这图|这角色|这个游戏|她|他|它)/, '').trim()].filter(Boolean).join(' ').trim();
        }
      }
      if (!q) return { text: '🔍 想搜什么呀？直接说「搜一下 关键词」就行～' };
      const res = await webSearch.quickWebSearch(q, { maxResults: 5 });
      if (!res || !res.ok || !Array.isArray(res.results) || !res.results.length) {
        return { text: `🔍 刚才联网没搜到「${q}」的有效结果，换个关键词试试？` };
      }
      const snippets = res.results.slice(0, 4).map((r, i) => `${i + 1}. ${r.title}\n${r.snippet || ''}\n${r.url || ''}`).join('\n\n');
      if (llm && typeof llm.complete === 'function') {
        const ai = await llm.complete(
          '你是精准简洁的联网速查助手。请严格依据下方搜索结果回答用户问题，控制在 180 字内、分点清晰、不编造信息；若涉及敏感政治暴力违法只回 [BLOCK]。',
          [{ role: 'user', content: `问题：${q}\n\n【搜索结果】\n${snippets}` }],
          { maxTokens: 320 },
        );
        if (ai && ai.ok && !/\[BLOCK\]/i.test(ai.text)) {
          const topUrl = res.results[0].url || '';
          return { text: `🌐 联网速查「${q}」：\n${ai.text.trim()}${topUrl ? `\n\n参考：${topUrl}` : ''}` };
        }
      }
      return { text: `🌐 联网速查「${q}」：\n` + res.results.slice(0, 3).map((r, i) => `${i + 1}. ${r.title}\n${r.url}`).join('\n') };
    },
  };

  // -----------------------------------------------------------------------
  // 2. Public FX Rate & Cross-Border Price Converter
  // -----------------------------------------------------------------------
  const fxCalcMod = {
    id: 'fx_calc',
    name: '公共实时汇率速算',
    scope: ['group', 'owner_dm', 'fu_dm'],
    match: ({ cleanText }) => {
      const t = String(cleanText || '').trim();
      if (!t || t.length > 60) return false;
      if (/(?:汇率|换算|折合|合多少|值多少|等于多少)/.test(t) && CURRENCY_ALIASES.some((c) => c.re.test(t))) return true;
      if (/\d+(?:\.\d+)?\s*(?:日元|日币|円|jpy|美元|美金|美刀|刀|usd|港币|港元|hkd|欧元|eur|英镑|gbp|韩元|krw|台币|twd|人民币|rmb|cny)\s*(?:多少|合|等于|换|折|是)/i.test(t)) return true;
      if (/^(?:查一?下?|看看|今天|现在|最新)?(?:的)?(?:日元|美元|港币|欧元|英镑|韩元)?汇率[吗呢呀？?]*$/i.test(t)) return true;
      return false;
    },
    run: async ({ cleanText }) => {
      const fx = await getFxRates();
      if (!fx || !fx.rates) return { text: '💱 公开汇率接口暂时没响应，稍后再试一次～' };
      const t = String(cleanText || '').trim();
      const numM = t.match(/(\d+(?:\.\d+)?)\s*(万|千|k|K)?\s*(日元|日币|円|jpy|yen|美元|美金|美刀|刀|usd|\$|港币|港元|hkd|欧元|欧|eur|€|英镑|镑|gbp|£|韩元|韩币|krw|台币|新台币|twd|人民币|元|块|rmb|cny)/i);
      if (numM) {
        let amt = Number(numM[1]);
        if (numM[2] === '万') amt *= 10000;
        else if (/千|k/i.test(numM[2] || '')) amt *= 1000;
        const fromCode = detectCurrencyCode(numM[3]);
        const rest = t.slice((numM.index || 0) + numM[0].length);
        let toCode = detectCurrencyCode(rest);
        if (!toCode || toCode === fromCode) {
          toCode = fromCode === 'CNY' ? 'JPY' : 'CNY';
        }
        const out = convertAmount(amt, fromCode, toCode, fx.rates);
        if (out == null) return { text: `💱 暂不支持 ${fromCode} → ${toCode} 换算。` };
        const extraTo = (fromCode !== 'USD' && toCode !== 'USD') ? 'USD' : (fromCode !== 'JPY' && toCode !== 'JPY' ? 'JPY' : '');
        const extraVal = extraTo ? convertAmount(amt, fromCode, extraTo, fx.rates) : null;
        const fmt = (v) => (v >= 100 ? v.toFixed(2) : v.toFixed(3));
        return {
          text: `💱 实时汇率速算（${fx.source}）\n• ${amt.toLocaleString()} ${currencyName(fromCode)}(${fromCode}) ≈ **${fmt(out)} ${currencyName(toCode)}(${toCode})**`
            + (extraVal != null ? `\n• 顺带折合：≈ ${fmt(extraVal)} ${currencyName(extraTo)}(${extraTo})` : ''),
        };
      }
      // Summary board for JPY/USD/HKD/EUR -> CNY
      const jpy100 = convertAmount(100, 'JPY', 'CNY', fx.rates);
      const usd1 = convertAmount(1, 'USD', 'CNY', fx.rates);
      const usdJpy = convertAmount(1, 'USD', 'JPY', fx.rates);
      const hkd100 = convertAmount(100, 'HKD', 'CNY', fx.rates);
      const eur1 = convertAmount(1, 'EUR', 'CNY', fx.rates);
      return {
        text: [
          `💱 今日公开实时参考汇率（${fx.source}）`,
          `• 100 日元(JPY) ≈ ${jpy100 ? jpy100.toFixed(3) : '--'} 人民币（1 人民币 ≈ ${jpy100 ? (100 / jpy100).toFixed(2) : '--'} 日元）`,
          `• 1 美元(USD) ≈ ${usd1 ? usd1.toFixed(4) : '--'} 人民币 ｜ ≈ ${usdJpy ? usdJpy.toFixed(2) : '--'} 日元`,
          `• 100 港币(HKD) ≈ ${hkd100 ? hkd100.toFixed(2) : '--'} 人民币 ｜ 1 欧元 ≈ ${eur1 ? eur1.toFixed(3) : '--'} 人民币`,
          '💡 直接发「3800日元多少人民币」或「60刀折合日元」就能秒算！',
        ].join('\n'),
      };
    },
  };

  // -----------------------------------------------------------------------
  // 3. Multi-Provider Route Planner (`route_planner.js`, Google Maps default)
  // -----------------------------------------------------------------------
  const routePlanMod = {
    id: 'route_plan',
    name: '出行路线规划与地图直链',
    scope: ['group', 'owner_dm', 'fu_dm'],
    match: ({ cleanText }) => {
      const t = String(cleanText || '').trim();
      if (!t || t.length > 90) return false;
      if (/^(?:切换地图|默认地图|换地图)\s*(google|谷歌|高德|amap|百度|baidu|yahoo|雅虎|apple|苹果)/i.test(t)) return true;
      if (/(?:从\s*\S+\s*(?:到|去)\s*\S+|路线\s*\S+\s*(?:到|去)\s*\S+)/i.test(t)) return true;
      if (/(?:怎么去|怎么坐车去|乘车路线|导航去|几点出发去)/.test(t) && t.length <= 50) return true;
      return false;
    },
    run: async ({ cleanText, scope, groupId, senderQq }) => {
      if (!routePlanner) return { text: '🗺️ 路线规划库暂未加载～' };
      const bucketKey = scope === 'group' ? `g:${groupId}` : `u:${senderQq}`;
      const t = String(cleanText || '').trim();
      const swM = t.match(/^(?:切换地图|默认地图|换地图)\s*(google|谷歌|高德|amap|百度|baidu|yahoo|雅虎|apple|苹果)/i);
      if (swM) {
        const mapAlias = { 谷歌: 'google', google: 'google', 高德: 'amap', amap: 'amap', 百度: 'baidu', baidu: 'baidu', 雅虎: 'yahoo_jp', yahoo: 'yahoo_jp', 苹果: 'apple', apple: 'apple' };
        const pid = routePlanner.normalizeProviderId(mapAlias[swM[1].toLowerCase()] || 'google');
        routeProviderByBucket.set(bucketKey, pid);
        const p = routePlanner.getProvider(pid);
        return { text: `🗺️ 已切换当前聊天默认地图为：**${p.name}**（之后规划路线自动生成对应直链）～` };
      }

      const m = t.match(/(?:从|路线)?\s*([^\s到去，,]+)\s*(?:到|去)\s*([^\s，,]+)/);
      if (!m) {
        return { text: '🗺️ 告诉我起点和终点就行，比如：\n• `从 东京站 到 秋叶原 明天10点前到`\n• `从 虹桥火车站 到 外滩 14:30出发`\n• `切换地图 高德`（支持 Google / 高德 / 百度 / Yahoo 乗換 / Apple）' };
      }
      let origin = m[1].replace(/^(?:帮我|请|查一?下|规划一?下|看看|怎么去|怎么坐车去|导航去)+/g, '').trim();
      let destination = m[2].replace(/(?:怎么走|怎么去|路线|的路线|几点出发|明天|今天|后天|\d+点.*|\d+:\d+.*)$/g, '').trim();
      if (!origin || !destination) {
        return { text: '🗺️ 没看清起点和终点哦～试试：`从 起点 到 终点 [明天10点前到]`' };
      }

      const timeMode = routePlanner.detectTimeModeFromText(t);
      const now = new Date();
      let dateStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
      if (/后天/.test(t)) {
        const d = new Date(now.getTime() + 2 * 86400000);
        dateStr = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      } else if (/明天|明早|明晚/.test(t)) {
        const d = new Date(now.getTime() + 86400000);
        dateStr = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      }
      let timeStr = '';
      const hm = t.match(/(\d{1,2})\s*[:：]\s*(\d{2})/);
      if (hm) {
        timeStr = `${String(Number(hm[1])).padStart(2, '0')}:${hm[2]}`;
      } else {
        const ch = t.match(/(早上|上午|中午|下午|晚上|今晚|明晚)?\s*(\d{1,2})\s*点\s*(?:(半)|(\d{1,2})\s*分?)?/);
        if (ch) {
          let hh = Number(ch[2]);
          const mm = ch[3] ? 30 : (ch[4] ? Number(ch[4]) : 0);
          if (/下午|晚上|今晚|明晚/.test(ch[1] || '') && hh >= 1 && hh <= 11) hh += 12;
          timeStr = `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
        }
      }
      const mode = /步行|走路/.test(t) ? 'walking' : (/开车|自驾|打车/.test(t) ? 'driving' : (/骑车|骑行/.test(t) ? 'bicycling' : 'transit'));
      const providerId = routeProviderByBucket.get(bucketKey) || 'google';
      const built = routePlanner.buildRoutePlanUrl({
        provider: providerId,
        origin,
        destination,
        mode,
        timeMode,
        date: dateStr,
        time: timeStr,
      });
      const modeNote = timeStr
        ? (timeMode === 'arrive' ? `🎯 目标 ${dateStr} ${timeStr} 前到达（已自动反推出发时间）` : `🕒 按 ${dateStr} ${timeStr} 出发规划`)
        : '🕒 按当前时间实时规划';
      return {
        text: `🗺️ ${origin} → ${destination}（${built.providerName}）\n${modeNote}\n\n${built.url}\n\n💡 发「切换地图 高德/百度/Google/Yahoo/Apple」可随时换地图`,
      };
    },
  };

  // -----------------------------------------------------------------------
  // 4. Event Poster / Timetable Image -> Schedule Extraction + .ics File
  // -----------------------------------------------------------------------
  function buildIcsContent(events) {
    const pad = (n) => String(n).padStart(2, '0');
    const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//FishPet QQBot//Schedule//CN'];
    const nowStamp = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15) + 'Z';
    for (let i = 0; i < events.length; i++) {
      const ev = events[i];
      const dm = String(ev.date || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
      if (!dm) continue;
      const ymd = `${dm[1]}${dm[2]}${dm[3]}`;
      const tm = String(ev.startTime || '').match(/^(\d{1,2}):(\d{2})$/);
      const em = String(ev.endTime || '').match(/^(\d{1,2}):(\d{2})$/);
      lines.push('BEGIN:VEVENT');
      lines.push(`UID:fishpet-qq-${Date.now()}-${i}@sandbox`);
      lines.push(`DTSTAMP:${nowStamp}`);
      if (tm) {
        const sh = pad(Number(tm[1]));
        const sm = tm[2];
        const eh = em ? pad(Number(em[1])) : pad(Math.min(23, Number(tm[1]) + 1));
        const emin = em ? em[2] : sm;
        lines.push(`DTSTART:${ymd}T${sh}${sm}00`);
        lines.push(`DTEND:${ymd}T${eh}${emin}00`);
      } else {
        lines.push(`DTSTART;VALUE=DATE:${ymd}`);
      }
      lines.push(`SUMMARY:${String(ev.title || '日程事件').replace(/[\r\n]+/g, ' ')}`);
      if (ev.location) lines.push(`LOCATION:${String(ev.location).replace(/[\r\n]+/g, ' ')}`);
      if (ev.notes) lines.push(`DESCRIPTION:${String(ev.notes).replace(/[\r\n]+/g, ' ')}`);
      lines.push('END:VEVENT');
    }
    lines.push('END:VCALENDAR');
    return lines.join('\r\n') + '\r\n';
  }

  const posterScheduleMod = {
    id: 'poster_schedule',
    name: '活动海报与长图提取日程',
    scope: ['group', 'owner_dm', 'fu_dm'],
    match: ({ cleanText, imageUrls = [] }) => {
      if (!imageUrls.length) return false;
      return /(?:提取日程|识别海报|识别课表|识别日程|活动排期|生成日历|做成ics|转ics|提取时间|单据识别)/i.test(String(cleanText || ''));
    },
    run: async ({ cleanText, imageUrls, scope, groupId, senderQq }) => {
      if (!llm || typeof llm.describeImage !== 'function') {
        return { text: '📅 多模态视觉引擎暂未就绪，稍后再试～' };
      }
      const prompt = [
        '请识别这张活动海报/课表/公告长图中的所有日程事件，严格输出纯 JSON 数组（不要 Markdown 代码块）：',
        '[{"title":"活动/事项标题","date":"YYYY-MM-DD","startTime":"HH:MM或空","endTime":"HH:MM或空","location":"地点或空","notes":"要点补充"}]',
        `当前年份参考：${new Date().getFullYear()}。如果图中确实没有任何日期或日程，返回 []。`,
        cleanText ? `用户补充：${cleanText}` : '',
      ].filter(Boolean).join('\n');
      const vr = await llm.describeImage(imageUrls[0], prompt);
      if (!vr || !vr.ok || !vr.text) return { text: '📅 识别这张图失败了，换张清晰一点的图再试试～' };
      if (/\[NSFW_FLAG\]/i.test(vr.text)) return { text: '这张图触发安全拦截，不能解析哦～' };
      const raw = String(vr.text).replace(/```(?:json)?/gi, '').replace(/```/g, '').trim();
      const m = raw.match(/\[[\s\S]*\]/);
      let events = [];
      if (m) {
        try { events = JSON.parse(m[0]); } catch {}
      }
      if (!Array.isArray(events) || !events.length) {
        return { text: `📅 没在图里提取到明确日期日程，文字摘要：\n${raw.slice(0, 260)}` };
      }
      const lines = [`📅 从图片提取到 ${events.length} 条日程：`];
      events.slice(0, 10).forEach((e, i) => {
        lines.push(`${i + 1}. **${e.title || '未命名事件'}** — ${e.date || '日期待定'}${e.startTime ? ` ${e.startTime}${e.endTime ? `~${e.endTime}` : ''}` : ''}${e.location ? `｜📍${e.location}` : ''}${e.notes ? `\n   └ ${e.notes}` : ''}`);
      });

      const validWithDate = events.filter((e) => /^\d{4}-\d{2}-\d{2}$/.test(String(e.date || '')));
      if (validWithDate.length && typeof callOneBot === 'function') {
        const icsName = `schedule_${Date.now()}.ics`;
        const icsHost = path.join(sharedHostDir, icsName);
        fs.writeFileSync(icsHost, buildIcsContent(validWithDate), 'utf8');
        const up = await callOneBot(scope === 'group' ? 'upload_group_file' : 'upload_private_file', {
          ...(scope === 'group' ? { group_id: Number(groupId) } : { user_id: Number(senderQq) }),
          file: `${sharedContainerDir}/${icsName}`,
          name: icsName,
        });
        if (up && up.retcode === 0) {
          lines.push('\n📎 已同步上传 `.ics` 日历文件，点开即可一键导入 iPhone / 安卓日历！');
        }
      }
      return { text: lines.join('\n') };
    },
  };

  // -----------------------------------------------------------------------
  // 5. BreezeBlue Voice Easter Egg (Rate-Limited QQ Voice Bubble)
  // -----------------------------------------------------------------------
  const voiceEggMod = {
    id: 'voice_egg',
    name: '大肥鱼语音条彩蛋',
    scope: ['group', 'owner_dm', 'fu_dm'],
    match: ({ cleanText }) => {
      const t = String(cleanText || '').trim();
      return /^(?:帮我|请)?(?:用语音说|语音念一?下|发条?语音说|语音说|语音祝福|大肥鱼用语音说)\s*[:：]?\s*\S+/i.test(t);
    },
    run: async ({ cleanText, scope, groupId, senderQq }) => {
      const bucketKey = scope === 'group' ? `g:${groupId}` : `u:${senderQq}`;
      const lastAt = voiceEggCooldown.get(bucketKey) || 0;
      const remainSec = Math.ceil((60_000 - (Date.now() - lastAt)) / 1000);
      if (remainSec > 0) {
        return { text: `🎙️ 嗓子稍微歇一下～还有 ${remainSec} 秒冷却，马上就能再发语音条彩蛋啦！` };
      }
      const line = String(cleanText || '')
        .replace(/^(?:帮我|请)?(?:用语音说|语音念一?下|发条?语音说|语音说|语音祝福|大肥鱼用语音说)\s*[:：]?\s*/i, '')
        .trim()
        .slice(0, 80);
      if (!line) return { text: '🎙️ 想让我用语音念什么呀？发「用语音说 早上好呀」试试～' };
      if (checkHardBlock && checkHardBlock(line).blocked) {
        return { text: '这句不能念哦，换句轻松好玩的话吧～' };
      }

      const token = typeof getHubVoiceToken === 'function' ? getHubVoiceToken() : '';
      try {
        const resp = await fetch(hubVoiceEggUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(token ? { Authorization: 'Bearer ' + token } : {}),
          },
          body: JSON.stringify({ text: line }),
          signal: AbortSignal.timeout(20000),
        });
        if (!resp.ok) {
          return { text: '🎙️ 云端声源刚才打了个盹没合成出来，稍后再试一次～' };
        }
        const buf = Buffer.from(await resp.arrayBuffer());
        if (!buf.length) return { text: '🎙️ 云端声源返回为空，稍后再试～' };
        const fileName = `egg_${Date.now()}.mp3`;
        const hostPath = path.join(sharedHostDir, fileName);
        fs.writeFileSync(hostPath, buf);
        voiceEggCooldown.set(bucketKey, Date.now());
        const r = await callOneBot(scope === 'group' ? 'send_group_msg' : 'send_private_msg', {
          ...(scope === 'group' ? { group_id: Number(groupId) } : { user_id: Number(senderQq) }),
          message: [{ type: 'record', data: { file: `file://${sharedContainerDir}/${fileName}` } }],
        });
        if (r && r.retcode === 0) {
          return { text: `🎙️ 大肥鱼语音条彩蛋送达：「${line}」` };
        }
        return { text: '🎙️ 语音合成好了，但 QQ 语音接口刚才抽风没发出去～' };
      } catch (e) {
        log('voice_egg err: ' + ((e && e.message) || e));
        return { text: '🎙️ 云端语音服务暂未接通，稍后再试～' };
      }
    },
  };

  return [webSearchMod, fxCalcMod, routePlanMod, posterScheduleMod, voiceEggMod];
}

module.exports = { createPublicUtilsModules };
