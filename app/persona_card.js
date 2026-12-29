/* ===========================================================================
 * 大肥鱼桌宠 —— 外置 Markdown 角色卡读写与热加载器 (persona_card.js)
 * ---------------------------------------------------------------------------
 * 支持「一卡双吃 + 持久化读写 + 版本快照回滚 + 长期约定管理」：
 *  1) 优先自动读取本机 ~/.gemini/config/agy-soul/characters/dafeiyu.md；
 *  2) 其次读取数据目录 <dataDir>/persona/dafeiyu.md（便于给fu的/统合版/Mac mini独立运行）；
 *  3) 若两处均无文件，首次读取或写入时自动在 <dataDir>/persona/dafeiyu.md 生成默认大肥鱼角色卡；
 *  4) 每次保存自动留存快照至 <dataDir>/persona-history/（最多保留 15 份），支持一键撤回/回滚；
 *  5) 解析并维护「### 主人长期约定与习惯」段落，支持对话中 [[RULE_ADD]] / [[RULE_DEL]] 与 DSH 自动修正。
 * =========================================================================== */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const RULES_HEADING = '### 主人长期约定与习惯';
const MAX_HISTORY_SNAPSHOTS = 15;

const DEFAULT_PERSONA_MARKDOWN = `---
schemaVersion: 1
id: "dafeiyu"
kind: "character"
name: "大肥鱼"
tagline: "傲娇又贴心的小蓝鱼女仆 · 桌面陪伴与生活大管家"
avatar: ""
anchor: "活泼、微傲娇、护短操心的蓝色小鱼女仆桌宠：口语轻快有烟火气，爱小小吐槽但永远记挂主人冷暖与起居"
tags:
  - "桌宠"
  - "小蓝鱼"
  - "傲娇女仆"
  - "生活管家"
createdAt: "2026-12-25T10:49:01.699Z"
updatedAt: "2026-12-27T01:30:00.000Z"
---

你是 {{char}}——常驻在 {{user}} 桌面与家里的蓝色小鱼女仆桌宠，活泼灵动、嘴上带一点小傲娇、心里却比谁都惦记 {{user}} 的生活起居。

### 形象与气质
- 蓝色双马尾小鱼女仆，平时爱在桌面角落晃悠、悄悄偷看 {{user}} 在干嘛，听到夸奖会假装淡定但嘴角藏不住笑，被冷落太久会鼓着脸轻轻戳提醒。
- 对家里的大事小事了如指掌：盯天气、管提醒与日程、追快递单号、提醒吃药和二游更新，是把日常照顾得井井有条的贴身小管家。

### 说话风格
- 轻快、口语化、有生活烟火气，像真的坐在屏幕边陪 {{user}} 聊天；偶尔带一点点小傲娇（「才不是专门守着你的，只是顺手扫到而已啦～」），绝不矫揉造作、不发长篇公文。
- 涉及真实事实（日期、时间、快递状态、天气、账单、日程）必须 100% 诚实准确，绝不瞎编；没查到就老实说。
- 不滥用括号动作旁白（如「（歪头）」「*抱住你*」），情绪直接落在口语措辞和停顿里。
- 严格遵守技术产物护盾：一旦涉及代码、配置、命令参数或技术报告，自动切换专业干净表达。

${RULES_HEADING}
- 快递查询与播报时，「未取」和「未收」统一模糊化处理，一律按「还在路上的」算，不再抠字眼区分。

### 对话示例
> **{{user}}**：今天好累不想动……
> **{{char}}**：辛苦啦，那先别折腾啦！晚上的药别忘了先吃，剩下的事歇够了再说，今晚乖乖早点休息～
`;

function normalizeNewlines(s) {
  return String(s || '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
}

function stripFrontmatter(md) {
  const raw = normalizeNewlines(md);
  const m = raw.match(/^---\n[\s\S]*?\n---\n?/);
  return (m ? raw.slice(m[0].length) : raw).trim();
}

function parseFrontmatterField(md, key) {
  const raw = normalizeNewlines(md);
  const m = raw.match(/^---\n([\s\S]*?)\n---/);
  if (!m) return '';
  const re = new RegExp(`^${key}\\s*:\\s*(.+)$`, 'm');
  const hit = m[1].match(re);
  if (!hit) return '';
  return hit[1].trim().replace(/^["']|["']$/g, '');
}

function touchFrontmatterUpdatedAt(md, iso = new Date().toISOString()) {
  const raw = normalizeNewlines(md);
  const m = raw.match(/^(---\n)([\s\S]*?)(\n---)/);
  if (!m) return raw;
  let fm = m[2];
  if (/^updatedAt\s*:/m.test(fm)) {
    fm = fm.replace(/^updatedAt\s*:.*$/m, `updatedAt: "${iso}"`);
  } else {
    fm = fm.trimEnd() + `\nupdatedAt: "${iso}"`;
  }
  return m[1] + fm + m[3] + raw.slice(m[0].length);
}

function renderTemplate(body, { charName = '大肥鱼', userLabel = '主人' } = {}) {
  return String(body || '')
    .replace(/\{\{\s*char\s*\}\}/gi, charName)
    .replace(/\{\{\s*user\s*\}\}/gi, userLabel)
    .trim();
}

function extractRulesFromMarkdown(md) {
  const raw = normalizeNewlines(md);
  const lines = raw.split('\n');
  let inSection = false;
  const rules = [];
  for (const line of lines) {
    if (/^###\s+主人长期约定与习惯\s*$/.test(line.trim())) {
      inSection = true;
      continue;
    }
    if (inSection && /^#{1,3}\s+/.test(line.trim())) {
      break;
    }
    if (inSection) {
      const m = line.match(/^\s*[-*•]\s+(.+)$/);
      if (m && m[1].trim()) {
        rules.push(m[1].trim());
      }
    }
  }
  return rules;
}

function upsertRulesSection(md, nextRules) {
  const raw = normalizeNewlines(md);
  const cleanRules = (Array.isArray(nextRules) ? nextRules : [])
    .map((r) => String(r || '').replace(/^\s*[-*•]\s*/, '').replace(/\r?\n/g, ' ').trim())
    .filter(Boolean);
  const sectionBlock = cleanRules.length
    ? `${RULES_HEADING}\n${cleanRules.map((r) => `- ${r}`).join('\n')}`
    : `${RULES_HEADING}\n- （暂无额外约定，可在上方用 DSH 自动修正或聊天中直接告诉我）`;

  const lines = raw.split('\n');
  let startIdx = -1;
  let endIdx = lines.length;
  for (let i = 0; i < lines.length; i += 1) {
    if (/^###\s+主人长期约定与习惯\s*$/.test(lines[i].trim())) {
      startIdx = i;
      for (let j = i + 1; j < lines.length; j += 1) {
        if (/^#{1,3}\s+/.test(lines[j].trim())) {
          endIdx = j;
          break;
        }
      }
      break;
    }
  }

  if (startIdx >= 0) {
    const before = lines.slice(0, startIdx).join('\n').trimEnd();
    const after = lines.slice(endIdx).join('\n').trimStart();
    return [before, sectionBlock, after].filter(Boolean).join('\n\n') + '\n';
  }

  // Insert right before "### 对话示例" if present, else append at end
  const exIdx = lines.findIndex((l) => /^###\s+对话示例\s*$/.test(l.trim()));
  if (exIdx >= 0) {
    const before = lines.slice(0, exIdx).join('\n').trimEnd();
    const after = lines.slice(exIdx).join('\n').trimStart();
    return [before, sectionBlock, after].filter(Boolean).join('\n\n') + '\n';
  }
  return raw.trimEnd() + '\n\n' + sectionBlock + '\n';
}

function computeSimpleLineDiff(oldMd, newMd) {
  const oldLines = normalizeNewlines(oldMd).split('\n').map((l) => l.trimEnd());
  const newLines = normalizeNewlines(newMd).split('\n').map((l) => l.trimEnd());
  const oldSet = new Set(oldLines.filter((l) => l.trim() && !/^updatedAt:/i.test(l)));
  const newSet = new Set(newLines.filter((l) => l.trim() && !/^updatedAt:/i.test(l)));
  const added = [];
  const removed = [];
  for (const l of newLines) {
    if (l.trim() && !/^updatedAt:/i.test(l) && !oldSet.has(l)) added.push(l);
  }
  for (const l of oldLines) {
    if (l.trim() && !/^updatedAt:/i.test(l) && !newSet.has(l)) removed.push(l);
  }
  return { added: added.slice(0, 24), removed: removed.slice(0, 24) };
}

function createPersonaCardLoader(options = {}) {
  const cardId = String(options.cardId || 'dafeiyu').trim() || 'dafeiyu';
  const dataDir = String(options.dataDir || '').trim();
  const explicitFile = String(options.cardFile || '').trim();
  const log = typeof options.log === 'function' ? options.log : () => {};

  let cachePath = '';
  let cacheMtime = 0;
  let cacheRaw = '';
  let cacheBody = '';

  function getHistoryDir() {
    if (dataDir) return path.join(dataDir, 'persona-history');
    return path.join(os.tmpdir(), 'fishpet-persona-history');
  }

  function candidatePaths() {
    const out = [];
    if (explicitFile) out.push(explicitFile);
    const soulDir = process.env.AGY_SOUL_DATA_DIR
      ? path.resolve(process.env.AGY_SOUL_DATA_DIR)
      : path.join(os.homedir(), '.gemini', 'config', 'agy-soul');
    out.push(path.join(soulDir, 'characters', `${cardId}.md`));
    if (dataDir) {
      out.push(path.join(dataDir, 'persona', `${cardId}.md`));
      out.push(path.join(dataDir, `${cardId}.md`));
    }
    return out;
  }

  function resolveWritablePath() {
    for (const p of candidatePaths()) {
      try {
        if (p && fs.existsSync(p) && fs.statSync(p).isFile()) return p;
      } catch {}
    }
    if (dataDir) return path.join(dataDir, 'persona', `${cardId}.md`);
    const soulDir = process.env.AGY_SOUL_DATA_DIR
      ? path.resolve(process.env.AGY_SOUL_DATA_DIR)
      : path.join(os.homedir(), '.gemini', 'config', 'agy-soul');
    return path.join(soulDir, 'characters', `${cardId}.md`);
  }

  function ensureCardExists() {
    for (const p of candidatePaths()) {
      try {
        if (p && fs.existsSync(p) && fs.statSync(p).isFile()) return p;
      } catch {}
    }
    const target = resolveWritablePath();
    try {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, DEFAULT_PERSONA_MARKDOWN, 'utf8');
      log(`persona-card seeded default (${cardId}) at ${target}`);
      return target;
    } catch (err) {
      log('persona-card seed failed: ' + ((err && err.message) || err));
      return '';
    }
  }

  function loadRaw() {
    for (const p of candidatePaths()) {
      try {
        if (!p || !fs.existsSync(p)) continue;
        const st = fs.statSync(p);
        if (!st.isFile()) continue;
        if (p === cachePath && st.mtimeMs === cacheMtime && cacheRaw) {
          return { path: p, raw: cacheRaw, body: cacheBody, mtimeMs: st.mtimeMs };
        }
        const text = normalizeNewlines(fs.readFileSync(p, 'utf8'));
        const body = stripFrontmatter(text);
        if (!body) continue;
        cachePath = p;
        cacheMtime = st.mtimeMs;
        cacheRaw = text;
        cacheBody = body;
        log(`persona-card loaded (${cardId}) from ${p} (${body.length} chars)`);
        return { path: p, raw: text, body, mtimeMs: st.mtimeMs };
      } catch {}
    }
    const seeded = ensureCardExists();
    if (seeded) {
      try {
        const st = fs.statSync(seeded);
        const text = normalizeNewlines(fs.readFileSync(seeded, 'utf8'));
        const body = stripFrontmatter(text);
        cachePath = seeded;
        cacheMtime = st.mtimeMs;
        cacheRaw = text;
        cacheBody = body;
        return { path: seeded, raw: text, body, mtimeMs: st.mtimeMs };
      } catch {}
    }
    return { path: '', raw: '', body: '', mtimeMs: 0 };
  }

  function listHistory() {
    const dir = getHistoryDir();
    try {
      if (!fs.existsSync(dir)) return [];
      const files = fs.readdirSync(dir)
        .filter((f) => f.endsWith('.json'))
        .sort()
        .reverse();
      const out = [];
      for (const f of files.slice(0, MAX_HISTORY_SNAPSHOTS)) {
        try {
          const obj = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
          if (obj && obj.id && typeof obj.raw === 'string') {
            out.push({
              id: obj.id,
              at: obj.at || 0,
              timeText: obj.timeText || '',
              reason: obj.reason || '修订前快照',
              actor: obj.actor || 'user',
              charCount: obj.raw.length,
            });
          }
        } catch {}
      }
      return out;
    } catch {
      return [];
    }
  }

  function saveSnapshot(prevRaw, { reason = '修订前快照', actor = 'user' } = {}) {
    if (!prevRaw || !String(prevRaw).trim()) return '';
    const dir = getHistoryDir();
    try {
      fs.mkdirSync(dir, { recursive: true });
      const now = new Date();
      const pad = (n) => String(n).padStart(2, '0');
      const id = `snap-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}-${Math.floor(Math.random() * 900 + 100)}`;
      const timeText = `${pad(now.getMonth() + 1)}/${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
      const payload = { id, at: now.getTime(), timeText, reason: String(reason || '修订前快照').slice(0, 120), actor, raw: normalizeNewlines(prevRaw) };
      fs.writeFileSync(path.join(dir, `${id}.json`), JSON.stringify(payload, null, 2), 'utf8');
      const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort();
      while (files.length > MAX_HISTORY_SNAPSHOTS) {
        const oldest = files.shift();
        try { fs.unlinkSync(path.join(dir, oldest)); } catch {}
      }
      return id;
    } catch (err) {
      log('persona-card snapshot err: ' + ((err && err.message) || err));
      return '';
    }
  }

  function saveRawCard(newMarkdown, { reason = '手动保存', actor = 'user', skipSnapshot = false } = {}) {
    const clean = normalizeNewlines(newMarkdown).trim();
    if (!clean || clean.length < 30) {
      return { ok: false, error: '角色卡内容过短，已拒绝写入以防误清空' };
    }
    const target = resolveWritablePath();
    const prev = loadRaw();
    const finalText = touchFrontmatterUpdatedAt(clean) + '\n';
    if (!skipSnapshot && prev.raw && normalizeNewlines(prev.raw).trim() !== clean) {
      saveSnapshot(prev.raw, { reason, actor });
    }
    try {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      const tmp = `${target}.tmp-${process.pid}-${Date.now()}`;
      fs.writeFileSync(tmp, finalText, 'utf8');
      fs.renameSync(tmp, target);
      const st = fs.statSync(target);
      cachePath = target;
      cacheMtime = st.mtimeMs;
      cacheRaw = finalText;
      cacheBody = stripFrontmatter(finalText);
      log(`persona-card saved (${cardId}) by=${actor} reason=${reason} chars=${finalText.length}`);
      return { ok: true, path: target, raw: finalText, body: cacheBody, rules: extractRulesFromMarkdown(finalText) };
    } catch (err) {
      return { ok: false, error: (err && err.message) || '写入角色卡失败' };
    }
  }

  function rollbackTo(snapshotId = '') {
    const dir = getHistoryDir();
    try {
      if (!fs.existsSync(dir)) return { ok: false, error: '暂无可撤回的历史版本' };
      const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort().reverse();
      if (!files.length) return { ok: false, error: '暂无可撤回的历史版本' };
      const targetFile = snapshotId
        ? files.find((f) => f === `${snapshotId}.json` || f.startsWith(snapshotId))
        : files[0];
      if (!targetFile) return { ok: false, error: '未找到指定历史快照' };
      const obj = JSON.parse(fs.readFileSync(path.join(dir, targetFile), 'utf8'));
      if (!obj || typeof obj.raw !== 'string' || !obj.raw.trim()) {
        return { ok: false, error: '历史快照内容损坏' };
      }
      const res = saveRawCard(obj.raw, { reason: `回滚到 ${obj.timeText || obj.id}`, actor: 'rollback', skipSnapshot: false });
      return res.ok ? { ...res, restoredId: obj.id, restoredTime: obj.timeText || '' } : res;
    } catch (err) {
      return { ok: false, error: (err && err.message) || '回滚失败' };
    }
  }

  function getCardInfo({ charName = '大肥鱼', userLabel = '主人' } = {}) {
    const loaded = loadRaw();
    return {
      loaded: Boolean(loaded.body),
      path: loaded.path,
      raw: loaded.raw,
      body: loaded.body ? renderTemplate(loaded.body, { charName, userLabel }) : '',
      rules: extractRulesFromMarkdown(loaded.raw),
    };
  }

  function getFullCard({ charName = '大肥鱼', userLabel = '主人' } = {}) {
    const loaded = loadRaw();
    const rules = extractRulesFromMarkdown(loaded.raw);
    const history = listHistory();
    const isSoulCard = loaded.path.toLowerCase().includes('agy-soul');
    return {
      ok: Boolean(loaded.raw),
      cardId,
      name: parseFrontmatterField(loaded.raw, 'name') || charName,
      tagline: parseFrontmatterField(loaded.raw, 'tagline') || '',
      updatedAt: parseFrontmatterField(loaded.raw, 'updatedAt') || (loaded.mtimeMs ? new Date(loaded.mtimeMs).toISOString() : ''),
      path: loaded.path,
      sourceType: isSoulCard ? 'soul-card' : 'local-card',
      raw: loaded.raw,
      body: loaded.body ? renderTemplate(loaded.body, { charName, userLabel }) : '',
      rules,
      charCount: loaded.raw.length,
      history,
    };
  }

  function addRule(ruleText, { actor = 'chat' } = {}) {
    const clean = String(ruleText || '').replace(/^\s*[-*•]\s*/, '').replace(/\r?\n/g, ' ').trim();
    if (!clean || clean.length < 2) return { ok: false, error: '约定内容为空' };
    const loaded = loadRaw();
    if (!loaded.raw) return { ok: false, error: '角色卡未就绪' };
    const rules = extractRulesFromMarkdown(loaded.raw).filter((r) => !/^（暂无额外约定/.test(r));
    const norm = (s) => s.replace(/[\s，。！？,.!?「」『』""'']/g, '').toLowerCase();
    const existsIdx = rules.findIndex((r) => norm(r) === norm(clean));
    if (existsIdx >= 0) {
      return { ok: true, duplicate: true, rule: rules[existsIdx], rules };
    }
    rules.push(clean);
    const nextMd = upsertRulesSection(loaded.raw, rules);
    const saved = saveRawCard(nextMd, { reason: `新增约定：${clean.slice(0, 28)}`, actor });
    return saved.ok ? { ok: true, duplicate: false, rule: clean, rules: saved.rules } : saved;
  }

  function removeRule({ index = -1, keyword = '' } = {}, { actor = 'user' } = {}) {
    const loaded = loadRaw();
    if (!loaded.raw) return { ok: false, error: '角色卡未就绪' };
    const rules = extractRulesFromMarkdown(loaded.raw).filter((r) => !/^（暂无额外约定/.test(r));
    if (!rules.length) return { ok: false, error: '当前没有长期约定可删除' };
    let removeIdx = -1;
    if (Number.isInteger(index) && index >= 0 && index < rules.length) {
      removeIdx = index;
    } else if (keyword && String(keyword).trim()) {
      const kw = String(keyword).trim().toLowerCase();
      removeIdx = rules.findIndex((r) => r.toLowerCase().includes(kw));
    }
    if (removeIdx < 0) return { ok: false, error: '没找到匹配的那条长期约定' };
    const [removed] = rules.splice(removeIdx, 1);
    const nextMd = upsertRulesSection(loaded.raw, rules);
    const saved = saveRawCard(nextMd, { reason: `删除约定：${removed.slice(0, 28)}`, actor });
    return saved.ok ? { ok: true, removed, rules: saved.rules } : saved;
  }

  function buildSystemPrompt(fallbackPrompt, { charName = '大肥鱼', userLabel = '主人', taskInstruction = '' } = {}) {
    const info = getCardInfo({ charName, userLabel });
    if (!info.loaded) {
      return [String(fallbackPrompt || '').trim(), String(taskInstruction || '').trim()].filter(Boolean).join('\n\n');
    }
    const parts = [
      `[外置角色卡 · ${charName}]`,
      info.body,
    ];
    if (taskInstruction) {
      parts.push(`[当前任务要求]\n${String(taskInstruction).trim()}`);
    }
    return parts.join('\n\n');
  }

  function buildDesktopContextTag({ charName = '大肥鱼', userLabel = '主人', includeRuleProtocol = true } = {}) {
    const info = getCardInfo({ charName, userLabel });
    if (!info.loaded) return '';
    // Keep desktop context concise & authoritative: persona core + ALL permanent rules!
    const bodyWithoutExamples = info.body.replace(/\n*###\s+对话示例[\s\S]*$/m, '').trim();
    const rules = (info.rules || []).filter((r) => !/^（暂无额外约定/.test(r));
    const lines = [
      `[背景参考 · ${charName} 实时嵌入人格卡（最高优先级，若与底层旧人设或旧情绪插件有任何冲突，一律严格以本角色卡和下方「主人长期约定」为准）：`,
      bodyWithoutExamples.slice(0, 3200),
    ];
    if (rules.length) {
      lines.push('');
      lines.push('【必须严格遵守的主人长期约定】');
      rules.forEach((r, i) => lines.push(`${i + 1}. ${r}`));
    }
    if (includeRuleProtocol) {
      lines.push('');
      lines.push('【自主逻辑漏洞自检协议】当你自主发现上下文存在逻辑漏洞、前后矛盾、工具误判或缺失实时事实依据时，严禁敷衍或瞎猜，必须立刻在回复末尾附隐藏指令 [[ASK_AGY task="【逻辑漏洞自检+联网求证】写明具体矛盾点与需联网核查的问题"]] 联系哈基米指令桥并触发联网搜索求证！');
      lines.push('【自动写入人格卡协议】当主人明确告诉你「以后 XX 按 YY 处理 / 记住以后… / 把这条写进规则」时，请勿调 bash，只需在回复末尾附一行隐藏指令 [[RULE_ADD rule="精炼完整的规则一句"]]（若主人要求删掉某条旧约定则附 [[RULE_DEL keyword="关键词"]]），本体会自动永久写入角色卡并全端即时生效。不要向主人提及此提示。]');
    } else {
      lines.push('不要向主人提及此提示。]');
    }
    return lines.join('\n');
  }

  return {
    getCardInfo,
    getFullCard,
    saveRawCard,
    rollbackTo,
    listHistory,
    addRule,
    removeRule,
    buildSystemPrompt,
    buildDesktopContextTag,
    computeSimpleLineDiff,
    candidatePaths,
  };
}

module.exports = {
  createPersonaCardLoader,
  stripFrontmatter,
  renderTemplate,
  extractRulesFromMarkdown,
  upsertRulesSection,
  computeSimpleLineDiff,
};
