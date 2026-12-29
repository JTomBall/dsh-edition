'use strict';

/**
 * Pluggable Module Registry for Sandboxed QQ Bot
 * ----------------------------------------------
 * Future ideas can be added as standalone files under `qq-bot/modules/`
 * exporting `{ id, name, description, match(ctx), run(ctx) }` and registered here.
 */

const tools = require('../public_tools');

const BUILTIN_MODULES = [
  {
    id: 'weather',
    name: '公开城市天气',
    scope: ['group', 'owner_dm', 'fu_dm'],
    match: ({ cleanText }) => /天气|气温|多少度|几度|下雨|带伞|冷不冷|热不热|穿啥|穿什么衣服/.test(cleanText) && cleanText.length <= 40,
    run: async ({ cleanText }) => {
      const city = cleanText
        .replace(/^(?:帮我|请|麻烦)?(?:查一?下|查|问一?下|看看|看一?下|帮我查|请问)?\s*/, '')
        .replace(/(?:今天|明天|后天|现在|最近|实时)?(?:的)?(?:天气|气温|多少度|几度|下雨吗|会下雨吗|要带伞吗|冷不冷|热不热|穿啥|穿什么衣服).*$/g, '')
        .trim();
      if (!city) {
        return { text: '🌤 告诉我具体哪个城市呀？比如「东京天气」「白井天气」「上海天气」～' };
      }
      const r = await tools.fetchCityWeather(city);
      return { text: r.ok ? r.text : r.error };
    },
  },
  {
    id: 'bilibili_guide',
    name: 'B站专属游戏攻略推荐',
    scope: ['group', 'owner_dm', 'fu_dm'],
    match: ({ cleanText, imageUrls = [] }) => {
      const t = String(cleanText || '').trim();
      if (!t) return false;
      // 1. Explicit request for Bilibili video / guide links ALWAYS matches
      const explicitVideoReq = /(?:B站|b站|哔哩哔哩|推荐视频|找视频|搜视频|推攻略|推几个攻略|找攻略|搜攻略|攻略视频|看攻略)/i.test(t);
      if (explicitVideoReq) return true;

      // 2. Personalized BOX analysis / pull-decision / team-comp advice questions MUST go to
      //    the Vision + Live-Meta-enriched AI brain (NEVER blindly dump raw Bilibili search links!)
      const analyticalAdviceRe = /(?:我的|帮我|给我|角色库|组合|配队建议|需要抽|抽不抽|值不值得抽|值得抽|要不要抽|该不该抽|怎么配|配一?个?队|BOX|box|练度|吗[？?]?$|[？?]$)/i;
      if (analyticalAdviceRe.test(t) || (Array.isArray(imageUrls) && imageUrls.length > 0)) {
        return false;
      }

      // 3. Short direct guide lookup without question/personal advice framing (e.g. "鸣潮攻略", "妮夏养成攻略", "流萤配队攻略")
      return t.length <= 28 && /(?:攻略|养成|出装|遗器|圣遗物|声骸|手法|排轴|开荒|测评)/i.test(t);
    },
    run: async ({ cleanText, visionContext = null }) => {
      let q = cleanText
        .replace(/^(?:帮我|请)?(?:查一?下|查|搜一?下|搜下?|帮我找|找一?下|推荐|B站|b站|哔哩哔哩)+/gi, '')
        .replace(/(?:的视频|视频|推荐一?下|看看)$/g, '')
        .trim();
      // Enrich vague/image-backed query with Gemini Vision detected game & entities!
      if (visionContext && visionContext.ok) {
        const g = String(visionContext.detectedGame || '').trim();
        const kw = String(visionContext.detectedKeywords || '').split(/[，,、]/).map((s) => s.trim()).filter(Boolean).slice(0, 2).join(' ');
        if (g && !q.includes(g)) {
          const coreIntent = /(?:配队|配将|抽取|抽不抽|需要抽|强度|养成|攻略)/.test(q) ? q.replace(/我的|需要|吗|[？?]/g, '').trim() : '攻略 配队';
          q = [g, kw, coreIntent].filter(Boolean).join(' ').trim();
        }
      }
      const r = await tools.searchBilibiliGuides(q || cleanText);
      return { text: r.ok ? r.text : r.error };
    },
  },
  {
    id: 'image_search',
    name: '海外以图搜图与搜番',
    scope: ['group', 'owner_dm', 'fu_dm'],
    match: ({ cleanText, imageUrls }) => imageUrls.length > 0 && /(?:搜图|识图|出处|画师|谁画的|哪一集|什么番|哪部番|什么动画|番名|原图|找原图|sauce|trace|这是谁|翻译)/i.test(cleanText),
    run: async ({ cleanText, imageUrls, config, llm }) => {
      const imgUrl = imageUrls[0];
      // If user explicitly asks for translation/recognition rather than reverse source search
      if (/翻译|这是啥|这是什么|看图/.test(cleanText) && !/搜图|出处|画师|哪一集|番名|原图/.test(cleanText)) {
        const vr = await llm.describeImage(imgUrl, cleanText);
        if (!vr.ok) return { text: '图片识别刚才卡了一下，稍后再发一次试试～' };
        const isAdult = /\[NSFW_FLAG\]/i.test(vr.text);
        const cleanOut = vr.text.replace(/\[NSFW_FLAG\]/gi, '').trim();
        return { text: cleanOut, imageUrl: imgUrl, isAdult, reviewReason: isAdult ? '识图检测含敏感/暴露画面' : '' };
      }
      const r = await tools.reverseImageSearch(imgUrl, { saucenaoApiKey: config.saucenaoApiKey || '' });
      if (!r.ok) return { text: r.error };
      return {
        text: r.found ? r.safeTextOnly : r.text,
        fullText: r.fullText || r.text,
        imageUrl: r.previewThumb || imgUrl,
        extraUrls: r.extUrls || [],
        isAdult: Boolean(r.isAdult),
        reviewReason: r.isAdult ? '搜图结果含 R-18 / 成人标签' : '',
      };
    },
  },
  {
    id: 'gacha_info',
    name: '公开二游日历与情报',
    scope: ['group', 'owner_dm', 'fu_dm'],
    match: ({ cleanText }) => /^(?:二游|二游日历|卡池|查二游|游戏日历)$/i.test(cleanText),
    run: async () => ({ text: tools.getPublicGachaIntro() }),
  },
];

function createModuleRegistry(extraModules = []) {
  // Extra feature modules take priority over generic builtin stubs (e.g. screenshot pass entry before generic image search)
  const modules = [...extraModules, ...BUILTIN_MODULES];

  function list() {
    return modules.map((m) => ({ id: m.id, name: m.name, scope: m.scope }));
  }

  async function dispatch(ctx) {
    for (const mod of modules) {
      if (Array.isArray(mod.scope) && !mod.scope.includes(ctx.scope)) continue;
      if (ctx.disabledModules && ctx.disabledModules.includes(mod.id)) continue;
      try {
        if (mod.match(ctx)) {
          const result = await mod.run(ctx);
          if (result) return { handled: true, moduleId: mod.id, ...result };
        }
      } catch (e) {
        if (ctx.log) ctx.log(`module ${mod.id} err: ${(e && e.message) || e}`);
      }
    }
    return { handled: false };
  }

  return { list, dispatch };
}

module.exports = { createModuleRegistry };
