'use strict';

// Associative Brain for FishPet
// 1) Dynamic context-aware quick-reply chips (replaces static 3 buttons above the chat input)
// 2) Post-action associative follow-up brain (after 0-Token local actions such as Gmail scan,
//    parcel tracking, calendar edits, ledger queries, or price watch checks, uses DeepSeek
//    to suggest one genuinely helpful next step + coherent 3 quick chips in a single API call).

const DEFAULT_CHIPS = Object.freeze(['你在干嘛', '看看今天日程', '陪我聊会儿']);

function cleanChipText(raw) {
  let s = String(raw || '')
    .replace(/^[\s\d.、\-•*✦♡✧]+/, '')
    .replace(/["""''「」『』【】]/g, '')
    .replace(/[。！!？?~～]+$/, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (s.length < 2 || s.length > 16) return '';
  if (/(?:json|prompt|system|assistant|dsml|\[\[)/i.test(s)) return '';
  return s;
}

function normalizeChips(list, fallback = DEFAULT_CHIPS) {
  const out = [];
  const seen = new Set();
  for (const item of (Array.isArray(list) ? list : [])) {
    const clean = cleanChipText(item);
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
    if (out.length >= 3) break;
  }
  for (const fb of fallback) {
    if (out.length >= 3) break;
    if (!seen.has(fb)) {
      seen.add(fb);
      out.push(fb);
    }
  }
  return out.slice(0, 3);
}

function cleanFollowUpText(raw) {
  const s = String(raw || '')
    .replace(/```[\s\S]*?```/g, '')
    .replace(/\[\[[^\]]*\]\]/g, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/^["'「]+|["'」]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!s || s.length < 4) return '';
  if (/^(?:无|没有|无需|不需要|暂无|null|none|n\/a)$/i.test(s)) return '';
  return s.slice(0, 120);
}

function createAssociativeBrain(options = {}) {
  const aiService = options.aiService;
  const getPetName = typeof options.getPetName === 'function' ? options.getPetName : () => '大肥鱼';
  const getCapabilities = typeof options.getCapabilities === 'function'
    ? options.getCapabilities
    : () => 'iCloud日历读写、提醒设置、Gmail/IMAP邮箱归档与抓单、快递物流查询、双银行记账对账、Google Maps路线规划、二游日历、天气与联网速查';
  const onSuggestions = typeof options.onSuggestions === 'function' ? options.onSuggestions : () => {};
  const log = typeof options.log === 'function' ? options.log : () => {};

  let suggestionSeq = 0;
  let lastActionFollowUpAt = 0;

  function formatNowTag() {
    const d = new Date();
    const p2 = (n) => String(n).padStart(2, '0');
    const wk = ['日', '一', '二', '三', '四', '五', '六'][d.getDay()];
    return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} 周${wk} ${p2(d.getHours())}:${p2(d.getMinutes())}`;
  }

  function formatHistorySnippet(recentTurns) {
    const list = Array.isArray(recentTurns) ? recentTurns.slice(-4) : [];
    return list
      .map((t) => `${t.role === 'user' ? '主人' : getPetName()}：${String(t.text || '').replace(/\s+/g, ' ').trim().slice(0, 140)}`)
      .filter(Boolean)
      .join('\n');
  }

  /**
   * Refresh the 3 dynamic context-aware quick-reply chips after any normal chat turn.
   */
  async function refreshSuggestions({ recentTurns = [], userText = '', assistantText = '' } = {}) {
    if (!aiService || typeof aiService.completeJson !== 'function') return null;
    const seq = ++suggestionSeq;
    const u = String(userText || '').trim().slice(0, 160);
    const a = String(assistantText || '').trim().slice(0, 260);
    if (!u && !a) return null;

    const history = formatHistorySnippet(recentTurns);
    const prompt = [
      `当前时间：${formatNowTag()}`,
      `桌宠已具备的真实能力：${getCapabilities()}`,
      history ? `最近对话：\n${history}` : '',
      u ? `主人刚说：${u}` : '',
      a ? `${getPetName()}刚回：${a}` : '',
      '请结合刚才的对话内容，帮主人联想接下来最可能想点按的 3 条中文快捷回复/下一步操作。',
      '要求：1) 每条 4~11 个汉字，口语自然像主人直接对桌宠说的话；2) 尽量贴合刚聊到的具体事项（日历/快递/邮箱/记账/路线/提醒/追问），不要泛泛的“好的/谢谢”；3) 3 条彼此角度不同；4) 严格只输出 JSON：{"suggestions":["...","...","..."]}',
    ].filter(Boolean).join('\n\n');

    try {
      const res = await aiService.completeJson({
        systemPrompt: '你是桌面宠物对话快捷联想助手。只输出合法 JSON，不解释，不加 Markdown 代码块。',
        prompt,
        maxTokens: 120,
        temperature: 0.72,
        timeoutMs: 9000,
      });
      if (seq !== suggestionSeq) return null; // Stale turn discarded
      if (!res || !res.ok || !res.json) return null;
      const rawArr = Array.isArray(res.json) ? res.json : res.json.suggestions;
      const chips = normalizeChips(rawArr);
      onSuggestions(chips);
      log(`assoc chips refreshed provider=${res.provider || 'unknown'} chips=${chips.join('|')}`);
      return { ok: true, chips, provider: res.provider || '' };
    } catch (err) {
      log('assoc chips err: ' + ((err && err.message) || err));
      return null;
    }
  }

  /**
   * Single-call post-action associative follow-up + 3 coherent quick chips.
   * Runs after local 0-Token commands (mail scan, parcel query, calendar edit, ledger, price watch, etc.).
   */
  async function analyzePostAction({
    actionKind = 'local_action',
    userText = '',
    resultText = '',
    recentTurns = [],
    allowFollowUp = true,
  } = {}) {
    if (!aiService || typeof aiService.completeJson !== 'function') {
      return { ok: false, followUp: '', chips: [...DEFAULT_CHIPS] };
    }
    const cleanResult = String(resultText || '').trim();
    if (!cleanResult || cleanResult.length < 6) {
      return { ok: false, followUp: '', chips: [...DEFAULT_CHIPS] };
    }

    const seq = ++suggestionSeq;
    const now = Date.now();
    const canSpeakFollowUp = allowFollowUp && (now - lastActionFollowUpAt >= 4000);
    const petName = getPetName();
    const history = formatHistorySnippet(recentTurns);

    const prompt = [
      `当前时间：${formatNowTag()}`,
      `动作类型：${actionKind}`,
      `桌宠真实能力：${getCapabilities()}`,
      history ? `最近对话背景：\n${history}` : '',
      userText ? `主人刚才的指令：${String(userText).slice(0, 140)}` : '',
      `本地工具刚刚返回的真实结果：\n${cleanResult.slice(0, 1200)}`,
      '',
      '请你作为大肥鱼的「联想思维大脑」，根据上面真实结果一次性完成两件事：',
      '1) followUp：用大肥鱼活泼自然、贴心简短的口吻（1~2句，不超过65字，纯中文口语无Markdown/无星号），顺着刚才的结果给出 1 个真正有价值的「下一步联想建议」或提醒（例如：扫邮箱看到预约/车票/账单→问要不要写日历或对账；查快递看到今天上午/晚上派送→提醒留意收件或改时间；改完日历→问要不要同步查路线或改提醒；记完账→提醒本月消费节奏）。严禁编造结果里没出现的单号/邮件/金额；如果结果为空/报错或确实没什么可联想的，followUp 必须返回空字符串 ""。',
      '2) suggestions：结合刚才结果生成 3 条给主人一键点按的下一步快捷话术（每条 4~11 字，彼此不同、具体可执行）。',
      '严格只输出 JSON：{"followUp":"...","suggestions":["...","...","..."]}',
    ].filter(Boolean).join('\n');

    try {
      const res = await aiService.completeJson({
        systemPrompt: `你是桌面伴侣「${petName}」的联想思维引擎。温柔机灵、说人话、绝不编造未查到的事实。只输出合法 JSON。`,
        prompt,
        maxTokens: 210,
        temperature: 0.65,
        timeoutMs: 12000,
      });
      if (!res || !res.ok || !res.json || typeof res.json !== 'object') {
        return { ok: false, followUp: '', chips: [...DEFAULT_CHIPS] };
      }
      const chips = normalizeChips(res.json.suggestions);
      if (seq === suggestionSeq) {
        onSuggestions(chips);
      }
      const followUp = canSpeakFollowUp ? cleanFollowUpText(res.json.followUp) : '';
      if (followUp) lastActionFollowUpAt = Date.now();
      log(`assoc post-action kind=${actionKind} provider=${res.provider || 'unknown'} followUpLen=${followUp.length} chips=${chips.join('|')}`);
      return {
        ok: true,
        followUp,
        chips,
        provider: res.provider || '',
      };
    } catch (err) {
      log('assoc post-action err: ' + ((err && err.message) || err));
      return { ok: false, followUp: '', chips: [...DEFAULT_CHIPS] };
    }
  }

  function resetChips() {
    suggestionSeq++;
    onSuggestions([...DEFAULT_CHIPS]);
  }

  return {
    refreshSuggestions,
    analyzePostAction,
    resetChips,
    DEFAULT_CHIPS,
  };
}

module.exports = {
  createAssociativeBrain,
  DEFAULT_CHIPS,
  normalizeChips,
};
