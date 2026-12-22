/* ===========================================================================
 * 大肥鱼桌宠（自用版专属）—— 多 Agent 喊错人自动交接路由模块
 * ---------------------------------------------------------------------------
 * 当用户在 Telegram 当前锁定某个通道（chat=大肥鱼 / agy=哈基米反重力参谋 /
 * work=主工作区）时，如果在消息开头直接呼唤另一个 Agent 的名字（如在 /agy
 * 模式下发「大肥鱼 27号中午提醒我...」，或在 /chat 模式下发「哈基米 帮我看...」），
 * 本模块会自动识别意图、排除第三人称提及防误切、完成通道切换与交接日志同步，
 * 并把消息无缝转交给真正的目标 Agent 处理。
 * =========================================================================== */
'use strict';

function escapeRe(s) {
  return String(s || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const TARGET_META = Object.freeze({
  chat: { id: 'chat', label: '💬 大肥鱼', short: '大肥鱼' },
  agy: { id: 'agy', label: '🧠 哈基米（反重力参谋）', short: '哈基米' },
  work: { id: 'work', label: '📋 主工作区', short: '主工作区' },
});

// 仅询问在不在 / 纯打招呼 → 切换通道即可，无需再触发一次昂贵 AI 回合
const PING_ONLY_RE = /^(?:在吗|在不在|还在吗|你好|哈喽|hello|hi|喂|出来|过来|切换|过来一下|出来一下)?[？?！!。~～\s]*$/i;

// 紧跟在名字后面、无停顿标点时，属于「第三人称讨论」而非「直接呼唤」的前缀词
const THIRD_PERSON_FOLLOW_RE = /^(?:ds|的|好像|似乎|是不是|有没有|刚才|刚刚|之前|上次|那边|里面|里|目前|现在|到底|为什么|怎么还|怎么没|为啥|怎么不|能不|可不|会不|已经|还没|不是|就是|跟|和|与)/i;

// 名字后面无空格/逗号但直接跟明确的祈使/执行动作 → 允许判定为直接呼唤
const IMPERATIVE_FOLLOW_RE = /^(?:帮我|请|麻烦|提醒|记录|记一下|买|卖|查|看|算|设|改|删|取消|把|给|发|推|播报|说|写|分析|出个|来个|来份|今天|明天|后天|\d{1,2}[号日月点:：])/i;

function buildCallPatterns(petName = '大肥鱼') {
  const customPet = String(petName || '').trim();
  const chatAliases = ['大肥鱼', '小肥鱼', '肥鱼', '鱼鱼'];
  if (customPet && !chatAliases.includes(customPet)) chatAliases.unshift(customPet);

  return [
    {
      target: 'chat',
      aliases: chatAliases,
    },
    {
      target: 'agy',
      aliases: ['哈基米', '反重力参谋', '反重力', '首席参谋', '参谋长', '参谋', '紫毛猫猫', '紫毛猫', '猫猫参谋', 'antigravity', 'agy'],
    },
    {
      target: 'work',
      aliases: ['主工作区', 'dsh工作区', '工作区'],
    },
  ];
}

/**
 * 检测用户消息是否「喊错了人」需要自动交接给另一个 Agent。
 * 返回 null 表示不交接；否则返回：
 * {
 *   fromTarget, toTarget, calledAlias,
 *   switchOnly: boolean,
 *   forwardedText: string,  // 去掉开头呼唤称呼后的正文（供目标 Agent 处理）
 *   rawText: string,
 * }
 */
function detectAgentHandoff(rawText, currentTarget = 'chat', petName = '大肥鱼') {
  const text = String(rawText || '').trim();
  if (!text) return null;
  // 显式斜杠指令由原命令路由处理，绝不抢占
  if (/^\//.test(text)) return null;

  const cur = (currentTarget === 'agy' || currentTarget === 'work') ? currentTarget : 'chat';
  const groups = buildCallPatterns(petName);

  for (const g of groups) {
    if (g.target === cur) continue;
    // 长别名优先匹配，避免「反重力」抢在「反重力参谋」前面
    const sortedAliases = [...g.aliases].sort((a, b) => b.length - a.length);
    const re = new RegExp(`^(?:@)?(${sortedAliases.map(escapeRe).join('|')})([\\s\\S]*)$`, 'i');
    const m = text.match(re);
    if (!m) continue;

    const calledAlias = m[1];
    const tailRaw = m[2] || '';

    // 情况 1：整句就是呼唤名字（如「大肥鱼」「哈基米？」）
    if (!tailRaw || /^[？?！!。~～\s]+$/.test(tailRaw)) {
      return {
        fromTarget: cur,
        toTarget: g.target,
        calledAlias,
        switchOnly: true,
        forwardedText: '',
        rawText: text,
      };
    }

    // 检查名字与正文之间是否有明确呼格分隔符（空格 / 逗号 / 冒号 / 顿号 / 感叹号 / 换行）
    const sepMatch = tailRaw.match(/^([\s，,、：:!！~～]+)([\s\S]*)$/);
    let body = '';
    if (sepMatch) {
      body = String(sepMatch[2] || '').trim();
      // 即使有空格，如果正文一开头明显是在谈论第三人称（如「哈基米 刚才好像掉线了」vs「大肥鱼 27号中午提醒我…」）
      // 仅对「好像/似乎/是不是/有没有/怎么没」这类典型陈述疑问词再做一道温和保护
      if (/^(?:好像|似乎|是不是|有没有|怎么没|怎么还|为啥没|挂了吗|掉线了)/i.test(body)) {
        continue;
      }
    } else {
      // 无分隔符紧贴后续文本：先排除第三人称叙述（如「大肥鱼ds好像不知道…」「哈基米的额度」）
      if (THIRD_PERSON_FOLLOW_RE.test(tailRaw)) {
        continue;
      }
      // 仅当紧贴的是打招呼（在吗）或明确祈使/执行词时才判定为呼唤
      if (PING_ONLY_RE.test(tailRaw)) {
        return {
          fromTarget: cur,
          toTarget: g.target,
          calledAlias,
          switchOnly: true,
          forwardedText: '',
          rawText: text,
        };
      }
      if (!IMPERATIVE_FOLLOW_RE.test(tailRaw)) {
        continue;
      }
      body = tailRaw.trim();
    }

    // 有分隔符但正文只是「在吗 / 出来一下」→ 纯切换
    if (!body || PING_ONLY_RE.test(body)) {
      return {
        fromTarget: cur,
        toTarget: g.target,
        calledAlias,
        switchOnly: true,
        forwardedText: '',
        rawText: text,
      };
    }

    return {
      fromTarget: cur,
      toTarget: g.target,
      calledAlias,
      switchOnly: false,
      forwardedText: body,
      rawText: text,
    };
  }

  return null;
}

function getTargetLabel(target, petName = '大肥鱼') {
  if (target === 'chat') return `💬 ${petName || '大肥鱼'}`;
  return (TARGET_META[target] && TARGET_META[target].label) || String(target || '');
}

function buildSwitchBackMarkup(fromTarget, petName = '大肥鱼') {
  if (fromTarget === 'agy') {
    return { inline_keyboard: [[{ text: '↩️ 切回哈基米（反重力参谋）', callback_data: 'agy:lock' }]] };
  }
  if (fromTarget === 'chat') {
    return { inline_keyboard: [[{ text: `↩️ 切回${petName || '大肥鱼'}`, callback_data: 'agy:chat' }]] };
  }
  return undefined;
}

module.exports = {
  detectAgentHandoff,
  getTargetLabel,
  buildSwitchBackMarkup,
  TARGET_META,
};
