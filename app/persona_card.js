/* ===========================================================================
 * 大肥鱼桌宠 —— 外置 Markdown 角色卡热加载器 (persona_card.js)
 * ---------------------------------------------------------------------------
 * 支持「一卡双吃」：
 *  1) 优先自动读取本机 ~/.gemini/config/agy-soul/characters/dafeiyu.md；
 *  2) 其次读取数据目录 <dataDir>/persona/dafeiyu.md（便于 Mac mini 无插件独立运行）；
 *  3) 自动剥离 YAML Frontmatter、替换 {{char}} / {{user}} 占位符并按文件 mtime 热重载；
 *  4) 若本机未放外置角色卡，无感回退到内置默认人设，零报错、零依赖。
 * =========================================================================== */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

function stripFrontmatter(md) {
  const raw = String(md || '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  const m = raw.match(/^---\n[\s\S]*?\n---\n?/);
  return (m ? raw.slice(m[0].length) : raw).trim();
}

function renderTemplate(body, { charName = '大肥鱼', userLabel = '主人' } = {}) {
  return String(body || '')
    .replace(/\{\{\s*char\s*\}\}/gi, charName)
    .replace(/\{\{\s*user\s*\}\}/gi, userLabel)
    .trim();
}

function createPersonaCardLoader(options = {}) {
  const cardId = String(options.cardId || 'dafeiyu').trim() || 'dafeiyu';
  const dataDir = String(options.dataDir || '').trim();
  const explicitFile = String(options.cardFile || '').trim();
  const log = typeof options.log === 'function' ? options.log : () => {};

  let cachePath = '';
  let cacheMtime = 0;
  let cacheRawBody = '';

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

  function loadRawBody() {
    for (const p of candidatePaths()) {
      try {
        if (!p || !fs.existsSync(p)) continue;
        const st = fs.statSync(p);
        if (!st.isFile()) continue;
        if (p === cachePath && st.mtimeMs === cacheMtime && cacheRawBody) {
          return { path: p, body: cacheRawBody };
        }
        const text = fs.readFileSync(p, 'utf8');
        const body = stripFrontmatter(text);
        if (!body) continue;
        cachePath = p;
        cacheMtime = st.mtimeMs;
        cacheRawBody = body;
        log(`persona-card loaded (${cardId}) from ${p} (${body.length} chars)`);
        return { path: p, body };
      } catch {}
    }
    return { path: '', body: '' };
  }

  function getCardInfo({ charName = '大肥鱼', userLabel = '主人' } = {}) {
    const loaded = loadRawBody();
    return {
      loaded: Boolean(loaded.body),
      path: loaded.path,
      body: loaded.body ? renderTemplate(loaded.body, { charName, userLabel }) : '',
    };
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

  return {
    getCardInfo,
    buildSystemPrompt,
    candidatePaths,
  };
}

module.exports = {
  createPersonaCardLoader,
  stripFrontmatter,
  renderTemplate,
};
