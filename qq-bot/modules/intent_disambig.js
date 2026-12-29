'use strict';

/**
 * Universal Colloquial Fuzzy-Intent & Disambiguation Engine for Sandboxed QQ Bot
 * ------------------------------------------------------------------------------
 * Modeled after Desktop FishPet's `app/intent_disambig.js`, tailored for all QQ Bot
 * modules (X media/card, image translate/search/OCR, gacha calendar & passes,
 * SLG per-server tracker, Bilibili guides, city weather, Fu personal assistant,
 * and Owner group controls).
 *
 * Isolation: Pending choices are strictly keyed by `${bucketKey}:${senderQq}` with
 * a 3-minute TTL. In groups, follow-up replies ("1", "2", "选第二个", "搜图", "0",
 * "算了") work WITHOUT requiring `@bot`.
 */

const DEFAULT_TTL_MS = 3 * 60 * 1000;

const CN_DIGIT_MAP = {
  '零': 0, '〇': 0,
  '一': 1, '①': 1, '1': 1,
  '二': 2, '两': 2, '②': 2, '2': 2,
  '三': 3, '③': 3, '3': 3,
  '四': 4, '④': 4, '4': 4,
  '五': 5, '⑤': 5, '5': 5,
  '六': 6, '⑥': 6, '6': 6,
  '七': 7, '⑦': 7, '7': 7,
  '八': 8, '⑧': 8, '8': 8,
  '九': 9, '⑨': 9, '9': 9,
};

const ZERO_CHAT_RE = /^(?:选?\s*0|第?\s*0\s*个?|零|都不是|都不对|都不是[啦呀啊吧哦]?|正常聊(?:天)?|普通聊天|就正常聊|当正常聊天|继续聊(?:天)?|按正常聊天)[。！!~～\s]*$/i;
const CANCEL_CHOICE_RE = /^(?:算了|不用了?|取消|先不用|先不|都不选|都不删|先留着|没事了?|没啥|罢了|不改了|先不改)[吧呀呢哦啦~～!！。.\s]*$/i;

const EXPLICIT_GAME_NAME_RE = /原神|genshin|星穹铁道|崩铁|星铁|hsr|绝区零|zzz|崩坏\s*3|崩\s*3|hi3|星布谷地|重返未来|1999|明日方舟|方舟|终末地|鸣潮|wuwa|少女前线|少前|追放|gf2|异环|蓝色星原|旅谣|白银之城|白银|蔚蓝档案|碧蓝档案|nikke|妮姬|胜利女神/i;
const EXPLICIT_SLG_NAME_RE = /三谋|三国[:：]?谋定天下|谋定天下|sanmou|nslg|率土(?:之滨)?|stzb/i;

// Ambiguous colloquial trigger patterns (scoped carefully so clear commands execute directly)
const AMBIG_IMAGE_TEXT_RE = /^(?:(?:帮我|请|麻烦)?(?:看看|看一?下|瞅瞅|瞧瞧|弄一?下|整一?下|搞一?下|处理一?下|识别一?下|分析一?下|查一?下|扫一?下)?(?:这?张?图|图片|截图|这个)?(?:看不懂|这写的啥|啥意思|什么意思|这是什么|这是啥|这啥|能翻吗|能搜吗|帮看看|帮查下)?)?[？?！!。.~～\s]*$/i;

const AMBIG_X_MEDIA_RE = /^(?:帮我|请|麻烦)?(?:把)?(?:这?个|这些|这几个|这一套|这套|整套|刚才那个|上面那个|这条)?(?:扒一?下|整一?下|弄一?下|搞一?下|拿一?下|保存一?下|收一?下|下下来|拉一?下|给我|发群里|发出来)[吧呀呢哦~～!！。.\s]*$/i;

const AMBIG_NEWS_RE = /^(?:帮我|请)?(?:查一?下|看看|看一?下|刷一?下|刷下)?(?:最近|近期|今天|现在|最新)?(?:的)?(?:有啥|有什么|啥时候|什么时候)?(?:新)?(?:公告|维护|更新|新版本|活动|卡池|排期|版本更新)(?:啥时候|什么时候|有啥|有什么|吗|呢)?[吧呀呢哦?？!！。.~～\s]*$/i;

const AMBIG_GUIDE_OR_TEAM_RE = /^(?:帮我|请)?(?:看看|查一?下|搜一?下|给个|推荐个?|整套?)?(?:配队|配将|阵容|开荒|攻略|怎么配|怎么开荒|怎么打)[吧呀呢哦?？!！。.~～\s]*$/i;
const SLG_AND_GUIDE_COLLIDE_RE = /(?:三谋|三国[:：]?谋定天下|率土(?:之滨)?).*(?:攻略|视频|B站|b站)|(?:攻略|视频|B站|b站).*(?:三谋|三国[:：]?谋定天下|率土(?:之滨)?)/i;

const AMBIG_WEATHER_BARE_RE = /^(?:帮我|请)?(?:查一?下|看看|看一?下|问一?下)?(?:今天|明天|后天|现在|最近|实时)?(?:的)?(?:天气|气温|温度|几度|多少度|冷不冷|热不热|下雨吗|会下雨吗|要带伞吗|穿什么|穿啥)(?:怎么样|咋样|好不好|吗|呢|呀)?[吧呀呢哦?？!！。.~～\s]*$/i;

const AMBIG_PASS_VAGUE_RE = /^(?:帮我|请)?(?:看看|查一?下|记一?下|录一?下|搞一?下)?(?:小?月卡|大月卡|战令|通行证|二游订阅|订阅)(?:呢|吧|吗|怎么记|咋记)?[吧呀呢哦?？!！。.~～\s]*$/i;

const AMBIG_SLG_VAGUE_RE = /^(?:帮我|请)?(?:看看|查一?下|弄一?下)?(?:区服|霸业|赛季|打城|攻城|开关)(?:呢|吧|吗|怎么样|咋弄)?[吧呀呢哦?？!！。.~～\s]*$/i;

const AMBIG_RECORD_VAGUE_RE = /^(?:帮我|请)?(?:记一?下|记录一?下|记个东西|备忘一?下|定个提醒|设个提醒|新建提醒|记个快递)[吧呀呢哦?？!！。.~～\s]*$/i;

const AMBIG_STATUS_LIST_RE = /^(?:帮我|请)?(?:看看|查一?下|看一?下|查看)?(?:我的)?(?:清单|待办|列表|状态|有什么事|有啥事|机器人状态)[吧呀呢哦?？!！。.~～\s]*$/i;

const AMBIG_OWNER_CTRL_RE = /^(?:调一?下|开关一?下|设置一?下|改一?下)?(?:群聊)?(?:监听|接茬|静音|发言)(?:设置|开关|模式)?[吧呀呢哦?？!！。.~～\s]*$/i;

function dedupeOptions(list) {
  const seen = new Set();
  const out = [];
  for (const item of list || []) {
    if (!item || !item.action || !item.label) continue;
    const key = item.key || `${item.action}::${item.label}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

function formatPrompt(pending, { isGroup = false } = {}) {
  if (!pending || !Array.isArray(pending.options) || !pending.options.length) return '';
  const tip = isGroup ? '直接回数字或关键词就行（不用再 @ 我）' : '直接回数字或关键词就行';
  const lines = [`${pending.question || '你想让我执行哪一个呀？'}（${tip}）`];
  pending.options.forEach((opt, idx) => {
    lines.push(`${idx + 1}. ${opt.label}`);
  });
  lines.push(`0. ${pending.zeroLabel || '都不是，正常聊天'}`);
  return lines.join('\n');
}

function createQqIntentDisambiguator({ ttlMs = DEFAULT_TTL_MS } = {}) {
  const pendingMap = new Map(); // `${bucketKey}:${senderQq}` -> pending

  function makeKey(bucketKey, senderQq) {
    return `${String(bucketKey || 'dm')}:${String(senderQq || '0')}`;
  }

  function cleanupExpired() {
    const now = Date.now();
    for (const [k, v] of pendingMap.entries()) {
      if (!v || now - v.createdAt > ttlMs) pendingMap.delete(k);
    }
  }

  function getPending(bucketKey, senderQq) {
    cleanupExpired();
    const key = makeKey(bucketKey, senderQq);
    const p = pendingMap.get(key);
    if (!p) return null;
    if (Date.now() - p.createdAt > ttlMs) {
      pendingMap.delete(key);
      return null;
    }
    return p;
  }

  function hasPending(bucketKey, senderQq) {
    return Boolean(getPending(bucketKey, senderQq));
  }

  function clearPending(bucketKey, senderQq) {
    pendingMap.delete(makeKey(bucketKey, senderQq));
  }

  function openChoice(bucketKey, senderQq, {
    originalText,
    topic,
    question,
    options,
    zeroLabel,
    zeroMode = 'chat',
    isGroup = false,
    contextData = {},
  }) {
    const clean = dedupeOptions(options).slice(0, 9);
    if (clean.length < 2) return null;
    const pending = {
      id: 'qqdis-' + Date.now(),
      createdAt: Date.now(),
      originalText: String(originalText || ''),
      topic: String(topic || ''),
      question: String(question || '有几个相近的功能，你想让我做哪一个呀？'),
      options: clean,
      zeroLabel: zeroLabel || (zeroMode === 'cancel' ? '都不操作，先取消' : '都不是，正常聊天'),
      zeroMode,
      contextData: contextData || {},
    };
    pendingMap.set(makeKey(bucketKey, senderQq), pending);
    return {
      pending,
      promptText: formatPrompt(pending, { isGroup }),
    };
  }

  function detect(rawText, ctx = {}) {
    const s = String(rawText || '').trim();
    const {
      bucketKey = 'dm',
      senderQq = '0',
      isGroup = false,
      isOwner = false,
      scope = 'group',
      imageUrls = [],
      quotedText = '',
      hasRecentTweet = false,
      hasXUrl = false,
    } = ctx;

    // 1. Image attached with vague / empty caption -> disambiguate across ALL 4 visual modules!
    if (imageUrls.length > 0 && (!s || (s.length <= 28 && AMBIG_IMAGE_TEXT_RE.test(s)))) {
      return openChoice(bucketKey, senderQq, {
        originalText: s || '[图片]',
        topic: 'image_ambig',
        isGroup,
        question: '瞅见这张图啦～你想让我怎么处理它呀？',
        contextData: { imageUrls: [...imageUrls], quotedText },
        options: [
          {
            action: 'img_translate',
            label: '外语嵌字翻译成中文（带原作者 & 翻译水印）',
            matchRe: /(?:嵌字|汉化|翻译|翻图|外语|中文)/i,
          },
          {
            action: 'img_search',
            label: '海外以图搜图 / 查原画师与动漫出处',
            matchRe: /(?:搜图|出处|画师|搜番|原图|识图)/i,
          },
          {
            action: 'poster_schedule',
            label: '识别活动海报 / 课表提取日程并生成 .ics 文件',
            matchRe: /(?:海报|课表|日程|排期|ics|时间)/i,
          },
          {
            action: 'meal_photo_ocr',
            label: '估算图中食物热量与三大营养素（记入今日饮食）',
            matchRe: /(?:热量|卡路里|饮食|食物|吃)/i,
          },
          {
            action: 'game_pass_ocr',
            label: '识别二游小月卡 / 大月卡截图并自动记账',
            matchRe: /(?:月卡|大月卡|战令|通行证)/i,
          },
          {
            action: 'slg_box_ocr',
            label: '识别三谋 / 率土武将库或战报并按赛季配队',
            matchRe: /(?:三谋|率土|武将|战报|配队|配将)/i,
          },
        ],
      });
    }

    if (!s || s.length > 48) return null;

    // 2. X/Twitter media ambiguity (has recent tweet or X URL, vague colloquial request without explicit GIF/MP4)
    const hasTweetContext = Boolean(hasRecentTweet || hasXUrl || /x\.com|twitter\.com|X 推文解析/i.test(quotedText));
    const explicitXMode = /(?:gif|动图|mp4|原视频|发视频|截图|卡片)/i.test(s);
    if (hasTweetContext && !explicitXMode && AMBIG_X_MEDIA_RE.test(s)) {
      return openChoice(bucketKey, senderQq, {
        originalText: s,
        topic: 'x_media_ambig',
        isGroup,
        question: '看到推文素材啦～你想让我给你做成哪种呀？',
        contextData: { quotedText },
        options: [
          {
            action: 'x_gif_keep',
            label: '转成 <6MB 纯 GIF（保留原背景，自动识别单张/全套）',
            matchRe: /(?:原底|原背景|不扣|不用扣|普通\s*gif|gif)/i,
          },
          {
            action: 'x_gif_transparent',
            label: '转成 <6MB 透明底 GIF（自动抠图去背）',
            matchRe: /(?:透明|扣底|抠底|去背)/i,
          },
          {
            action: 'x_mp4',
            label: '直接把原视频 MP4 发出来',
            matchRe: /(?:mp4|原视频|视频)/i,
          },
          {
            action: 'x_card',
            label: '只要推文原文 + 中文翻译截图卡片',
            matchRe: /(?:卡片|截图|翻译|看文字)/i,
          },
        ],
      });
    }

    // Never intercept raw URLs past X media check
    if (/https?:\/\//i.test(s)) return null;

    // 3. Owner group control ambiguity (only for vague control words, never hijacking explicit commands)
    if (isOwner && isGroup && AMBIG_OWNER_CTRL_RE.test(s)) {
      return openChoice(bucketKey, senderQq, {
        originalText: s,
        topic: 'owner_ctrl_ambig',
        isGroup,
        zeroLabel: '先不改，保持现状',
        zeroMode: 'cancel',
        question: '老板，你想调整本群哪一项发言/监听开关？',
        options: [
          { action: 'ctrl_chime_on', label: '开启本群无 @ 自然接茬监听', matchRe: /(?:开.*接茬|开.*监听|允许接茬)/i },
          { action: 'ctrl_chime_off', label: '关闭本群无 @ 自然接茬（仅 @ 才回）', matchRe: /(?:关.*接茬|关.*监听|停止接茬)/i },
          { action: 'ctrl_mute', label: '本群暂停说话（静默监听）', matchRe: /(?:静音|闭嘴|暂停)/i },
          { action: 'ctrl_unmute', label: '解除本群静音恢复说话', matchRe: /(?:解除|恢复|可以说话)/i },
        ],
      });
    }

    // 4. Bare weather without city name ("今天天气怎么样 / 会下雨吗 / 几度")
    if (AMBIG_WEATHER_BARE_RE.test(s)) {
      return openChoice(bucketKey, senderQq, {
        originalText: s,
        topic: 'weather_city_ambig',
        isGroup,
        question: '你想查哪个城市的天气呀？',
        options: [
          { action: 'weather_city', payload: { city: '白井' }, label: '查白井市 / 千叶天气', matchRe: /(?:白井|千叶)/i },
          { action: 'weather_city', payload: { city: '东京' }, label: '查东京天气', matchRe: /(?:东京|tokyo)/i },
          { action: 'weather_city', payload: { city: '上海' }, label: '查上海天气', matchRe: /(?:上海|shanghai)/i },
          { action: 'weather_city', payload: { city: '北京' }, label: '查北京天气（或直接回「城市名天气」）', matchRe: /(?:北京|beijing)/i },
        ],
      });
    }

    // 5. Bare news / update / maintenance without naming any game
    if (!EXPLICIT_GAME_NAME_RE.test(s) && !EXPLICIT_SLG_NAME_RE.test(s) && AMBIG_NEWS_RE.test(s)) {
      return openChoice(bucketKey, senderQq, {
        originalText: s,
        topic: 'game_news_ambig',
        isGroup,
        question: '你问的「更新 / 公告」是想查哪一类呀？',
        options: [
          { action: 'game_calendar_all', label: '查二游更新日历与卡池维护排期（原神/崩铁/鸣潮/蓝色星原等）', matchRe: /(?:二游|日历|卡池|原神|崩铁|鸣潮)/i },
          { action: 'slg_news_sanmou', label: '查《三国：谋定天下》最新官方公告', matchRe: /(?:三谋|谋定)/i },
          { action: 'slg_news_stzb', label: '查《率土之滨》最新官方公告', matchRe: /(?:率土)/i },
          { action: 'slg_overview', label: '查我已绑定的三谋 / 率土区服档案与合服排查', matchRe: /(?:区服|档案|合服)/i },
        ],
      });
    }

    // 6. Guide / Team-building ambiguity (bare OR colliding between SLG season advisor & Bilibili video search)
    if (
      (AMBIG_GUIDE_OR_TEAM_RE.test(s) && !EXPLICIT_GAME_NAME_RE.test(s) && !EXPLICIT_SLG_NAME_RE.test(s))
      || SLG_AND_GUIDE_COLLIDE_RE.test(s)
    ) {
      return openChoice(bucketKey, senderQq, {
        originalText: s,
        topic: 'guide_vs_slg_ambig',
        isGroup,
        question: '你是想让我按哪种方式帮你找配队/攻略呀？',
        options: [
          { action: 'slg_team_advice', label: '走三谋 / 率土独立区服军师按当前赛季配将', matchRe: /(?:军师|区服|赛季|三谋|率土|配将)/i },
          { action: 'bili_guide_search', label: '去 B 站搜最新高赞攻略 / 配队视频', matchRe: /(?:b站|哔哩|视频|攻略)/i },
          { action: 'game_calendar_all', label: '查二游版本更新与卡池排期', matchRe: /(?:二游|日历|卡池)/i },
        ],
      });
    }

    // 7. Vague pass / subscription mention without game name or days
    if (!EXPLICIT_GAME_NAME_RE.test(s) && !/\d+/.test(s) && AMBIG_PASS_VAGUE_RE.test(s)) {
      return openChoice(bucketKey, senderQq, {
        originalText: s,
        topic: 'pass_sub_ambig',
        isGroup,
        question: '关于月卡 / 订阅，你想做哪一项呀？',
        options: [
          { action: 'game_pass_list', label: '查看我已记录的全部小月卡与大月卡倒计时', matchRe: /(?:查|看|倒计时|剩余|我的月卡)/i },
          { action: 'game_sub_list', label: '查看我已订阅的二游日历列表', matchRe: /(?:订阅|关注)/i },
          { action: 'game_pass_help', label: '看快捷录入示范（支持多行文字或直接发截图）', matchRe: /(?:记|录|怎么|示范|帮助)/i },
        ],
      });
    }

    // 8. Vague SLG keyword without game name or parameters
    if (!EXPLICIT_SLG_NAME_RE.test(s) && AMBIG_SLG_VAGUE_RE.test(s)) {
      return openChoice(bucketKey, senderQq, {
        originalText: s,
        topic: 'slg_ambig',
        isGroup,
        question: '三谋 / 率土区服管家在这儿！你想操作哪一项？',
        options: [
          { action: 'slg_overview', label: '查看我已绑定的三谋 / 率土区服档案', matchRe: /(?:档案|总览|区服|我的)/i },
          { action: 'slg_news_all', label: '刷新并查看三谋 & 率土官方最新公告', matchRe: /(?:公告|维护|合服|更新)/i },
          { action: 'slg_help', label: '看绑定新区服 / 赛季配将 / 攻城提醒示范', matchRe: /(?:绑定|提醒|打城|攻城|帮助|示范)/i },
        ],
      });
    }

    // 9. Vague "记一下 / 帮我记个东西" without content
    if (AMBIG_RECORD_VAGUE_RE.test(s)) {
      const opts = [];
      if (scope === 'fu_dm' || scope === 'owner_dm') {
        opts.push({ action: 'personal_expense_help', label: '记一笔消费账（如「记账 午饭 35」）', matchRe: /(?:记账|消费|花了|花钱|账单)/i });
        opts.push({ action: 'personal_meal_help', label: '记一顿饮食热量（拍照或打字估卡路里）', matchRe: /(?:饮食|热量|吃饭|卡路里)/i });
      }
      if (scope === 'fu_dm') {
        opts.push({ action: 'fu_remind_help', label: '新建定时提醒（如「明天10点提醒我抢票」）', matchRe: /(?:提醒|闹钟|定时)/i });
        opts.push({ action: 'fu_parcel_help', label: '记一笔在途快递并追踪实时物流', matchRe: /(?:快递|包裹|物流|单号)/i });
      }
      opts.push({ action: 'game_daily_list', label: '查看 / 打卡今日二游日课清单', matchRe: /(?:日课|清体力|打卡)/i });
      opts.push({ action: 'game_pass_help', label: '登记二游小月卡 / 大月卡倒计时', matchRe: /(?:月卡|大月卡|战令|二游)/i });
      opts.push({ action: 'slg_help', label: '绑定三谋 / 率土区服或设攻城提醒', matchRe: /(?:三谋|率土|区服|攻城|打城)/i });
      return openChoice(bucketKey, senderQq, {
        originalText: s,
        topic: 'record_vague',
        isGroup,
        question: '你想让我帮你记哪一类呀？',
        options: opts,
      });
    }

    // 10. Vague "看看清单 / 查状态 / 有啥待办"
    if (AMBIG_STATUS_LIST_RE.test(s)) {
      const opts = [
        { action: 'game_daily_list', label: '查看今日二游日课打卡清单', matchRe: /(?:日课|清体力|打卡)/i },
        { action: 'game_pass_list', label: '查看我的二游月卡与日历订阅', matchRe: /(?:月卡|日历|订阅)/i },
        { action: 'slg_overview', label: '查看我的三谋 / 率土区服与攻城排期', matchRe: /(?:三谋|率土|区服|攻城)/i },
        { action: 'group_price_list', label: '查看当前公共商品补货/降价盯梢清单', matchRe: /(?:盯梢|补货|商品)/i },
      ];
      if (scope === 'fu_dm' || scope === 'owner_dm') {
        opts.unshift({ action: 'personal_expense_list', label: '查看我的独立本月账单与今日饮食热量', matchRe: /(?:账单|开销|饮食|热量)/i });
      }
      if (scope === 'fu_dm') {
        opts.unshift({ action: 'fu_list_all', label: '查看我的定时提醒、在途快递与邮件摘要', matchRe: /(?:提醒|快递|邮件|待办)/i });
      }
      if (isOwner) {
        opts.push({ action: 'owner_bot_status', label: '查看 QQ 机器人在线状态、监听与任务看门狗', matchRe: /(?:机器人|状态|监听|系统)/i });
      }
      return openChoice(bucketKey, senderQq, {
        originalText: s,
        topic: 'status_list',
        isGroup,
        question: '你想查看哪一份清单/状态呀？',
        options: opts,
      });
    }

    return null;
  }

  function resolveReply(bucketKey, senderQq, rawText) {
    const active = getPending(bucketKey, senderQq);
    if (!active) return { matched: false };
    const s = String(rawText || '').trim();
    if (!s) return { matched: false };

    if (CANCEL_CHOICE_RE.test(s)) {
      clearPending(bucketKey, senderQq);
      return { matched: true, kind: 'cancel', pending: active };
    }
    if (ZERO_CHAT_RE.test(s)) {
      clearPending(bucketKey, senderQq);
      return {
        matched: true,
        kind: active.zeroMode === 'cancel' ? 'cancel' : 'chat',
        pending: active,
      };
    }

    // 1. Numeric selection ("1", "2", "选2", "第2个", "②", "二")
    const numM = s.match(/^(?:我?选|要|查|看|做|第)?\s*([1-9一二两三四五六七八九①②③④⑤⑥⑦⑧⑨])\s*(?:个|项|条|号)?[吧呀啊呢哦啦~～!！。.\s]*$/i);
    if (numM) {
      const idx = CN_DIGIT_MAP[numM[1]];
      if (idx >= 1 && idx <= active.options.length) {
        clearPending(bucketKey, senderQq);
        return { matched: true, kind: 'option', option: active.options[idx - 1], pending: active };
      }
    }

    // 2. Short keyword match against option regexes (strictly unique match)
    if (s.length <= 24) {
      const hits = active.options.filter((opt) => opt.matchRe && opt.matchRe.test(s));
      if (hits.length === 1) {
        clearPending(bucketKey, senderQq);
        return { matched: true, kind: 'option', option: hits[0], pending: active };
      }
    }

    // 3. Unrelated message -> clear stale choice and let normal pipeline handle it
    clearPending(bucketKey, senderQq);
    return { matched: false, expiredByNewTopic: true };
  }

  return {
    detect,
    resolveReply,
    hasPending,
    getPending,
    clearPending,
    openChoice,
  };
}

module.exports = { createQqIntentDisambiguator, formatPrompt };
