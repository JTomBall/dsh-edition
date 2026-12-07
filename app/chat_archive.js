/* ===========================================================================
 * 大肥鱼桌宠（三版通用）—— 陪伴对话 15 天 UI 清理 & 用户隔离区 .txt 归档
 * ---------------------------------------------------------------------------
 * 1. 仅清理桌宠 UI 下拉/列表留存，不删除任何用户的真实记录；
 * 2. 超过 15 天的会话自动按日期导出为 UTF-8(BOM) .txt，Windows 记事本打开零乱码；
 * 3. 归档严格存于 %APPDATA%\<FishPet|FishPet-GLM>\user-accounts\chat-archives\，
 *    绝不进安装包与 GitHub。
 * =========================================================================== */
'use strict';

const fs = require('fs');
const path = require('path');

function pad2(n) {
  return String(Math.floor(Number(n) || 0)).padStart(2, '0');
}

function fmtDate(ts) {
  const d = new Date(Number(ts) || Date.now());
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function fmtDateTime(ts) {
  const d = new Date(Number(ts) || Date.now());
  return `${fmtDate(d.getTime())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function sanitizeFilePart(raw, fallback = '陪伴对话') {
  const s = String(raw || '')
    .replace(/[\\/:*?"<>|\r\n\t]+/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 32);
  return s || fallback;
}

function createChatArchiveManager(options = {}) {
  const archiveDir = String(options.archiveDir || '').trim();
  const cacheDir = path.join(archiveDir, '.cache');
  const indexFile = path.join(cacheDir, 'archived-index.json');
  const log = typeof options.log === 'function' ? options.log : () => {};

  function ensureDir() {
    if (!archiveDir) return '';
    fs.mkdirSync(archiveDir, { recursive: true });
    return archiveDir;
  }

  function loadIndex() {
    try {
      if (fs.existsSync(indexFile)) {
        const j = JSON.parse(fs.readFileSync(indexFile, 'utf8'));
        if (j && typeof j === 'object') return j;
      }
    } catch {}
    return {};
  }

  function saveIndex(idx) {
    try {
      fs.mkdirSync(cacheDir, { recursive: true });
      fs.writeFileSync(indexFile, JSON.stringify(idx, null, 2) + '\n', 'utf8');
    } catch {}
  }

  function safeSessionKey(sessionId) {
    return String(sessionId || 'default').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64) || 'default';
  }

  function recordTurn(sessionId, role, text, ts = Date.now()) {
    if (!archiveDir || !sessionId) return;
    const clean = String(text || '').replace(/\r\n/g, '\n').trim();
    if (!clean) return;
    try {
      fs.mkdirSync(cacheDir, { recursive: true });
      const file = path.join(cacheDir, safeSessionKey(sessionId) + '.txt');
      const speaker = role === 'user' ? '主人' : '大肥鱼';
      fs.appendFileSync(file, `[${fmtDateTime(ts)}] ${speaker}：${clean}\n`, 'utf8');
    } catch {}
  }

  function archiveExpiredSessions(sessions = []) {
    ensureDir();
    const list = Array.isArray(sessions) ? sessions : [];
    const idx = loadIndex();
    let archivedCount = 0;

    for (const s of list) {
      if (!s || !s.sessionId) continue;
      const sid = String(s.sessionId);
      if (idx[sid] && fs.existsSync(path.join(archiveDir, idx[sid]))) continue;

      const ts = Number(s.updatedAt || s.createdAt || Date.now());
      const dateStr = fmtDate(ts);
      const title = String(s.title || s.shortLabel || '陪伴对话').trim() || '陪伴对话';
      const shortId = sid.replace(/[^a-zA-Z0-9]/g, '').slice(-6) || 'chat';
      const fileName = `${dateStr}_${sanitizeFilePart(title)}_${shortId}.txt`;
      const fullPath = path.join(archiveDir, fileName);

      // Read cached transcript if available
      let transcript = '';
      const cacheFile = path.join(cacheDir, safeSessionKey(sid) + '.txt');
      try {
        if (fs.existsSync(cacheFile)) {
          transcript = fs.readFileSync(cacheFile, 'utf8').trim();
        }
      } catch {}
      if (!transcript && Array.isArray(s.messages) && s.messages.length) {
        transcript = s.messages.map((m) => {
          const sp = m && m.role === 'user' ? '主人' : '大肥鱼';
          const when = m && m.at ? `[${fmtDateTime(m.at)}] ` : '';
          return `${when}${sp}：${String((m && (m.text || m.content)) || '').trim()}`;
        }).filter(Boolean).join('\n');
      }

      const header = [
        '========================================',
        '大肥鱼陪伴对话归档（超过 15 天自动转存）',
        '会话标题：' + title,
        '会话日期：' + fmtDateTime(ts),
        '归档时间：' + fmtDateTime(Date.now()),
        '会话编号：' + sid,
        '========================================',
        '',
      ].join('\r\n');

      const body = transcript
        ? transcript.replace(/\r?\n/g, '\r\n')
        : '（该会话已超过 15 天并从桌宠 UI 列表清理；此处已为你保留完整日期、标题与编号索引。）';

      // UTF-8 with BOM so Windows Notepad displays Chinese cleanly
      fs.writeFileSync(fullPath, '\uFEFF' + header + body + '\r\n', 'utf8');
      idx[sid] = fileName;
      archivedCount += 1;
      try { if (fs.existsSync(cacheFile)) fs.unlinkSync(cacheFile); } catch {}
      log('chat-archive saved -> ' + fileName);
    }

    if (archivedCount > 0) saveIndex(idx);
    const info = listArchives();
    return { ok: true, archivedCount, ...info };
  }

  function listArchives() {
    ensureDir();
    try {
      const files = fs.readdirSync(archiveDir)
        .filter((f) => f.toLowerCase().endsWith('.txt'))
        .map((name) => {
          const fullPath = path.join(archiveDir, name);
          const st = fs.statSync(fullPath);
          return { name, fullPath, size: st.size, mtime: st.mtimeMs };
        })
        .sort((a, b) => b.mtime - a.mtime);
      return { dir: archiveDir, count: files.length, files: files.slice(0, 50) };
    } catch {
      return { dir: archiveDir, count: 0, files: [] };
    }
  }

  return {
    ensureDir,
    recordTurn,
    archiveExpiredSessions,
    listArchives,
  };
}

module.exports = {
  createChatArchiveManager,
};
