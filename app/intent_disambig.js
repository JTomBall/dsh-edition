'use strict';

// Universal fuzzy-intent conflict detector & interactive option disambiguator.
// Shared across all FishPet editions; edition-specific capabilities are injected
// via options/providers so public builds remain strictly decoupled.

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

// Built-in ambiguity detectors (strictly scoped to avoid hijacking clear commands or casual chat)
const AMBIG_TEMP_RE = /^(?:帮我|请)?(?:看看|查一?下|看一?下|查看|测一?下)?(?:现在|当前|目前)?(?:的)?(?:温度|气温|几度|多少度)(?:多少|怎么样|高不高|热不热|冷不冷|了)?[吗呢呀啊吧?？!！。.~～\s]*$/i;
const EXPLICIT_HW_CUE_RE = /(?:CPU|处理器|显卡|GPU|主板|机箱|散热|风扇|硬盘|内存|本机|电脑|硬件|核心)/i;
const EXPLICIT_WEATHER_CUE_RE = /(?:天气|室外|户外|外面|降雨|下雨|下雪|刮风|穿衣|带伞|预报|明天|后天|大后天|周末|今日|今天天气|空气|湿度)/i;

const AMBIG_TOP_USAGE_RE = /^(?:帮我|请)?(?:看看|查一?下|看一?下|查看)?(?:谁|什么|哪个|哪些|啥)?(?:最?(?:占|吃|耗)(?:用)?(?:资源|性能)|占用(?:最高|排行|排行榜|前几|最大)|进程占用|资源占用(?:排行)?|什么(?:软件|程序|应用|东西)?最卡|谁(?:占用|负载)(?:最高|最大))[吗呢呀啊吧?？!！。.~～\s]*$/i;
const EXPLICIT_MEM_OR_CPU_RE = /(?:内存|RAM|运存|CPU|处理器|算力|显卡|GPU|显存|磁盘|硬盘|网络|流量)/i;

const AMBIG_REFRESH_RE = /^(?:帮我|请)?(?:重新)?(?:刷新|刷一?下|重刷)(?:一下|吧)?[吧呀呢哦~～!！。.\s]*$/i;

const AMBIG_STATUS_RE = /^(?:帮我|请)?(?:查一?下|看看|看一?下|查看)(?:当前|现在|目前)?(?:的)?(?:状态|监控|监控状态)[吧呀呢哦?？!！。.~～\s]*$/i;

const AMBIG_CLEAR_MONITOR_RE = /^(?:帮我|请)?(?:清除|清空|取消|停止|关掉|关闭|删掉|删除)(?:一下|全部|所有)?(?:的)?监控[吧呀呢哦~～!！。.\s]*$/i;
const AMBIG_CLEAR_GENERIC_RE = /^(?:帮我|请)?(?:全部|所有)?(?:清除|清空|取消)(?:一下|全部|所有)?[吧呀呢哦~～!！。.\s]*$/i;

const AMBIG_RENAME_RE = /^(?:帮我|请|给你|帮你)?(?:改个?|换个?|改一?下|修改|重置)(?:你的?)?(?:名字|昵称)[吧呀呢哦?？!！。.~～\s]*$/i;

const TIMER_STOP_AMBIG_RE = /(?:停止计时|结束计时|计时结束|计时停止|取消计时)/i;

function dedupeOptions(list) {
  const seen = new Set();
  const out = [];
  for (const item of list || []) {
    if (!item || !item.action || !item.label) continue;
    const key = item.key || (item.action + '::' + (item.payload && item.payload.id ? item.payload.id : item.label));
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

function formatPrompt(pending) {
  if (!pending || !Array.isArray(pending.options) || !pending.options.length) return '';
  const lines = [pending.question || '你想让我执行哪一个呀？（直接回数字就行）'];
  pending.options.forEach((opt, idx) => {
    lines.push((idx + 1) + '. ' + opt.label);
  });
  lines.push('0. ' + (pending.zeroLabel || '都不是，正常聊天'));
  return lines.join('\n');
}

function createIntentDisambiguator(config = {}) {
  const ttlMs = Number(config.ttlMs) > 5000 ? Number(config.ttlMs) : DEFAULT_TTL_MS;
  const capabilities = {
    hasPublicUpdate: Boolean(config.hasPublicUpdate),
  };
  const extraOptionProviders = (config.extraOptionProviders && typeof config.extraOptionProviders === 'object')
    ? config.extraOptionProviders
    : {};
  const customDetectors = Array.isArray(config.customDetectors) ? config.customDetectors : [];

  let pending = null;

  function getActivePending() {
    if (!pending) return null;
    if (Date.now() - pending.createdAt > ttlMs) {
      pending = null;
      return null;
    }
    return pending;
  }

  function clearPending() {
    pending = null;
  }

  function openChoice({ originalText, topic, question, options, zeroLabel, zeroMode = 'chat' }) {
    const clean = dedupeOptions(options).slice(0, 9);
    if (clean.length < 2) return null;
    pending = {
      id: 'disambig-' + Date.now(),
      createdAt: Date.now(),
      originalText: String(originalText || ''),
      topic: String(topic || ''),
      question: String(question || '有几个相近的选项，你想让我做哪一个呀？（直接回数字就行）'),
      options: clean,
      zeroLabel: zeroLabel || (zeroMode === 'cancel' ? '都不操作，先取消' : '都不是，正常聊天'),
      zeroMode,
    };
    return {
      pending,
      promptText: formatPrompt(pending),
    };
  }

  function collectExtras(slot, ctx) {
    const fn = extraOptionProviders[slot];
    if (typeof fn !== 'function') return [];
    try {
      const res = fn(ctx || {});
      return Array.isArray(res) ? res : [];
    } catch {
      return [];
    }
  }

  function detect(rawText, ctx = {}) {
    const s = String(rawText || '').trim();
    if (!s || s.length > 48) return null;
    // Never intercept URLs (let explicit link handlers process them directly)
    if (/https?:\/\//i.test(s)) return null;

    // 0. Custom edition-specific detectors (run first if registered)
    for (const detector of customDetectors) {
      if (typeof detector !== 'function') continue;
      try {
        const hit = detector(s, ctx);
        if (hit && Array.isArray(hit.options) && hit.options.length >= 2) {
          return openChoice({ originalText: s, ...hit });
        }
      } catch {}
    }

    const stopwatchRunning = Boolean(ctx.stopwatchRunning);
    const activeTimerCount = Number(ctx.activeTimerCount) || 0;

    // 1. Live collision: BOTH stopwatch AND countdown timer running when user says "停止计时/取消计时"
    if (stopwatchRunning && activeTimerCount > 0 && TIMER_STOP_AMBIG_RE.test(s)) {
      return openChoice({
        originalText: s,
        topic: 'timer_vs_stopwatch',
        question: '现在同时有秒表和倒计时在跑哦，你想停哪一个呀？（直接回数字就行）',
        zeroLabel: '都先保留，继续计时',
        zeroMode: 'cancel',
        options: [
          {
            action: 'stopwatch_end',
            label: '停止秒表并播报用时',
            matchRe: /(?:秒表|正计时|用时)/i,
          },
          {
            action: 'timer_cancel',
            label: '取消全部倒计时（当前 ' + activeTimerCount + ' 个）',
            matchRe: /(?:倒计时|定时)/i,
          },
          {
            action: 'timer_and_stopwatch_cancel',
            label: '全部停止（秒表 + 倒计时）',
            matchRe: /(?:全部|都停|一起|两个都)/i,
          },
        ],
      });
    }

    // 2. Temperature ambiguity: Hardware temp vs Outdoor weather temp
    const multiTempCollision = Boolean(ctx.hwmonHit && ctx.weatherHit)
      && !EXPLICIT_HW_CUE_RE.test(s)
      && !EXPLICIT_WEATHER_CUE_RE.test(s);
    if (multiTempCollision || (AMBIG_TEMP_RE.test(s) && !EXPLICIT_HW_CUE_RE.test(s) && !EXPLICIT_WEATHER_CUE_RE.test(s))) {
      return openChoice({
        originalText: s,
        topic: 'temperature',
        question: '诶，你问的「温度」是指哪一个呀？（直接回数字或关键词就行）',
        options: [
          {
            action: 'hw_temp',
            label: '查看本机 CPU / 显卡硬件温度',
            matchRe: /(?:本机|电脑|硬件|CPU|显卡|GPU|机箱|主机)/i,
          },
          {
            action: 'weather_now',
            label: '查询当地室外天气与气温',
            matchRe: /(?:室外|天气|外面|户外|气温|气候)/i,
          },
        ],
      });
    }

    // 3. Top resource usage ambiguity: Memory vs CPU vs Overall HW status
    if (AMBIG_TOP_USAGE_RE.test(s) && !EXPLICIT_MEM_OR_CPU_RE.test(s)) {
      return openChoice({
        originalText: s,
        topic: 'top_usage',
        question: '你想查哪一类的占用情况呀？（直接回数字或关键词就行）',
        options: [
          {
            action: 'hw_top_mem',
            label: '查看最吃内存的应用排行（Top 5）',
            matchRe: /(?:内存|RAM|运存)/i,
          },
          {
            action: 'hw_top_cpu',
            label: '查看最吃 CPU 的应用排行（Top 5）',
            matchRe: /(?:CPU|处理器|算力)/i,
          },
          {
            action: 'hw_status',
            label: '查看本机整体硬件状态（CPU / 显卡 / 内存 / 温度）',
            matchRe: /(?:整体|全部|硬件|状态|总览)/i,
          },
        ],
      });
    }

    // 4. Bare "刷新 / 刷新一下" ambiguity
    if (AMBIG_REFRESH_RE.test(s)) {
      const opts = [
        ...collectExtras('refresh', ctx),
      ];
      if (capabilities.hasPublicUpdate) {
        opts.push({
          action: 'update_check',
          label: '检查桌宠是否有新版本更新',
          matchRe: /(?:版本|更新|升级|补丁)/i,
        });
      }
      opts.push({
        action: 'hw_status',
        label: '查看本机最新硬件状态',
        matchRe: /(?:硬件|电脑|CPU|显卡|内存|温度|状态)/i,
      });
      opts.push({
        action: 'restart_pet',
        label: '重启刷新桌宠',
        matchRe: /(?:重启|桌宠|重开)/i,
      });
      return openChoice({
        originalText: s,
        topic: 'refresh',
        question: '你想让我刷新哪一项呀？（直接回数字就行）',
        options: opts,
      });
    }

    // 5. Bare "看看状态 / 查一下状态 / 监控状态" ambiguity
    if (AMBIG_STATUS_RE.test(s)) {
      const opts = [
        {
          action: 'hw_status',
          label: '查看本机硬件状态（CPU / 显卡 / 内存 / 温度）',
          matchRe: /(?:硬件|电脑|CPU|显卡|内存|温度)/i,
        },
        ...collectExtras('status', ctx),
        {
          action: 'calendar_read',
          label: '查看今日日程安排',
          matchRe: /(?:日程|日历|安排|计划)/i,
        },
      ];
      if (opts.length < 3) {
        opts.push({
          action: 'weather_now',
          label: '查询当地室外天气',
          matchRe: /(?:天气|气温|室外)/i,
        });
      }
      return openChoice({
        originalText: s,
        topic: 'status',
        question: '你想查看哪一方面的状态呀？（直接回数字就行）',
        options: opts,
      });
    }

    // 6. Bare "清除监控 / 取消监控 / 停止监控" or "全部清空" ambiguity
    if (AMBIG_CLEAR_MONITOR_RE.test(s) || AMBIG_CLEAR_GENERIC_RE.test(s)) {
      const opts = [
        ...collectExtras('clear', ctx),
      ];
      if (activeTimerCount > 0) {
        opts.push({
          action: 'timer_cancel',
          label: '取消全部倒计时（当前 ' + activeTimerCount + ' 个）',
          matchRe: /(?:倒计时|定时|计时)/i,
        });
      }
      if (stopwatchRunning) {
        opts.push({
          action: 'stopwatch_end',
          label: '停止当前秒表计时',
          matchRe: /(?:秒表)/i,
        });
      }
      // Only prompt if there are >= 2 real actionable options (never annoy on empty generic chat)
      if (opts.length >= 2) {
        return openChoice({
          originalText: s,
          topic: 'clear',
          question: '你想清除或取消哪一项呀？（直接回数字就行）',
          zeroLabel: '都不动，先取消',
          zeroMode: 'cancel',
          options: opts,
        });
      }
    }

    // 7. Bare "改个名字 / 换个名字" without specifying a new name
    if (AMBIG_RENAME_RE.test(s)) {
      return openChoice({
        originalText: s,
        topic: 'rename',
        question: '你想怎么调整我的名字呀？（可以直接说「以后叫你 xxx」，或回数字）',
        options: [
          {
            action: 'rename_reset',
            label: '恢复默认名字「大肥鱼」',
            matchRe: /(?:恢复|默认|大肥鱼|还原|重置)/i,
          },
          {
            action: 'rename_hint',
            label: '查看自定义改名用法示例',
            matchRe: /(?:示例|怎么改|用法|教我|新名字)/i,
          },
        ],
      });
    }

    return null;
  }

  function resolveReply(rawReply) {
    const active = getActivePending();
    if (!active) return { status: 'none' };
    const s = String(rawReply || '').trim();
    if (!s) return { status: 'pass_through' };

    // 1. Explicit "0 / 都不是 / 正常聊天"
    if (ZERO_CHAT_RE.test(s)) {
      const snap = active;
      clearPending();
      if (snap.zeroMode === 'cancel') {
        return { status: 'cancelled', pending: snap };
      }
      return { status: 'fallback_chat', originalText: snap.originalText, pending: snap };
    }

    // 2. Explicit cancel ("算了 / 取消 / 不用了")
    if (CANCEL_CHOICE_RE.test(s)) {
      const snap = active;
      clearPending();
      return { status: 'cancelled', pending: snap };
    }

    // 3. Number / ordinal selection ("1", "选2", "第1个", "第一个", "②", "2号")
    const numMatch = s.match(/^(?:我?选|选择|选第|第|要第|要|来个?)?\s*([1-9]|[一二两三四五六七八九]|[①②③④⑤⑥⑦⑧⑨])\s*(?:个|项|号|条|吧|呀|哦|啦)?[。！!~～\s]*$/i);
    if (numMatch) {
      const idx = CN_DIGIT_MAP[numMatch[1]];
      if (idx >= 1 && idx <= active.options.length) {
        const option = active.options[idx - 1];
        const snap = active;
        clearPending();
        return { status: 'selected', index: idx, option, pending: snap };
      }
      return {
        status: 'invalid_index',
        max: active.options.length,
        pending: active,
      };
    }

    // 4. Short keyword reply matching exactly one option's matchRe (e.g. "天气" / "显卡" / "行情")
    if (s.length <= 16) {
      const matched = [];
      active.options.forEach((opt, i) => {
        if (opt.matchRe && opt.matchRe.test(s)) {
          matched.push({ index: i + 1, option: opt });
        }
      });
      if (matched.length === 1) {
        const snap = active;
        clearPending();
        return { status: 'selected', index: matched[0].index, option: matched[0].option, pending: snap };
      }
    }

    // 5. Unrelated message: auto-clear so we NEVER trap the user!
    clearPending();
    return { status: 'pass_through' };
  }

  return {
    detect,
    openChoice,
    resolveReply,
    getActivePending,
    clearPending,
    formatPrompt,
  };
}

module.exports = {
  createIntentDisambiguator,
  formatPrompt,
};
