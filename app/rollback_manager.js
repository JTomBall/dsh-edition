'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const TRACKED_EXTS = new Set(['.js', '.html', '.css', '.json', '.ps1', '.sh', '.yaml', '.yml']);
const SKIP_DIRS = new Set(['node_modules', '.git', 'live2d', 'assets', 'docs', 'dist', 'build', 'rollbacks']);
const MAX_FILE_BYTES = 2 * 1024 * 1024;

function pad2(n) {
  return String(n).padStart(2, '0');
}

function formatStamp(d = new Date()) {
  return (
    d.getFullYear()
    + pad2(d.getMonth() + 1)
    + pad2(d.getDate())
    + '-'
    + pad2(d.getHours())
    + pad2(d.getMinutes())
    + pad2(d.getSeconds())
  );
}

function formatLocalTime(ts) {
  const d = new Date(Number(ts) || Date.now());
  if (Number.isNaN(d.getTime())) return '';
  return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

function collectFiles(rootDir, relPrefix = '', out = []) {
  if (!rootDir || !fs.existsSync(rootDir)) return out;
  let entries = [];
  try {
    entries = fs.readdirSync(rootDir, { withFileTypes: true });
  } catch {
    return out;
  }
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const ent of entries) {
    const name = ent.name;
    if (ent.isDirectory()) {
      if (SKIP_DIRS.has(name.toLowerCase())) continue;
      collectFiles(path.join(rootDir, name), relPrefix ? `${relPrefix}/${name}` : name, out);
      continue;
    }
    if (!ent.isFile()) continue;
    const ext = path.extname(name).toLowerCase();
    if (!TRACKED_EXTS.has(ext)) continue;
    const fullPath = path.join(rootDir, name);
    try {
      const st = fs.statSync(fullPath);
      if (!st.isFile() || st.size > MAX_FILE_BYTES) continue;
      out.push({ rel: relPrefix ? `${relPrefix}/${name}` : name, fullPath, size: st.size });
    } catch {}
  }
  return out;
}

function computeFingerprint(sourceDirs) {
  const hash = crypto.createHash('sha256');
  let count = 0;
  for (const src of sourceDirs) {
    const files = collectFiles(src.dir);
    for (const f of files) {
      hash.update(`${src.key}:${f.rel}\n`);
      try {
        hash.update(fs.readFileSync(f.fullPath));
      } catch {}
      count += 1;
    }
  }
  return { fingerprint: hash.digest('hex').slice(0, 16), fileCount: count };
}

function createRollbackManager(options = {}) {
  const rollbackRoot = String(options.rollbackRoot || '').trim();
  const sourceDirs = Array.isArray(options.sourceDirs)
    ? options.sourceDirs.filter((s) => s && s.key && s.dir)
    : [];
  const maxSnapshots = Math.max(1, Math.min(10, Number(options.maxSnapshots) || 3));
  const log = typeof options.log === 'function' ? options.log : () => {};
  const lastGoodFile = path.join(rollbackRoot, 'last-good.txt');

  function ensureRoot() {
    if (!rollbackRoot) return false;
    try {
      fs.mkdirSync(rollbackRoot, { recursive: true });
      return true;
    } catch {
      return false;
    }
  }

  function readMeta(snapDir, fallbackId) {
    const metaPath = path.join(snapDir, 'meta.json');
    try {
      if (fs.existsSync(metaPath)) {
        const j = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
        if (j && typeof j === 'object') {
          return {
            id: String(j.id || fallbackId),
            createdAt: Number(j.createdAt) || 0,
            iso: String(j.iso || ''),
            reason: String(j.reason || 'restart'),
            verified: j.verified === true,
            fileCount: Number(j.fileCount) || 0,
            fingerprint: String(j.fingerprint || ''),
            dir: snapDir,
          };
        }
      }
    } catch {}
    let mtime = 0;
    try { mtime = fs.statSync(snapDir).mtimeMs; } catch {}
    return {
      id: fallbackId,
      createdAt: mtime,
      iso: mtime ? new Date(mtime).toISOString() : '',
      reason: 'restart',
      verified: false,
      fileCount: 0,
      fingerprint: '',
      dir: snapDir,
    };
  }

  function writeMeta(snapDir, meta) {
    const clean = {
      id: meta.id,
      createdAt: meta.createdAt,
      iso: meta.iso,
      reason: meta.reason,
      verified: meta.verified === true,
      fileCount: meta.fileCount,
      fingerprint: meta.fingerprint,
    };
    fs.writeFileSync(path.join(snapDir, 'meta.json'), JSON.stringify(clean, null, 2), 'utf8');
  }

  function listSnapshots() {
    if (!rollbackRoot || !fs.existsSync(rollbackRoot)) return [];
    let entries = [];
    try {
      entries = fs.readdirSync(rollbackRoot, { withFileTypes: true });
    } catch {
      return [];
    }
    const items = [];
    for (const ent of entries) {
      if (!ent.isDirectory() || !ent.name.startsWith('rb-')) continue;
      const snapDir = path.join(rollbackRoot, ent.name);
      items.push(readMeta(snapDir, ent.name));
    }
    items.sort((a, b) => (b.createdAt - a.createdAt) || b.id.localeCompare(a.id));
    return items;
  }

  function readLastGoodId() {
    try {
      if (fs.existsSync(lastGoodFile)) {
        return String(fs.readFileSync(lastGoodFile, 'utf8') || '').trim();
      }
    } catch {}
    return '';
  }

  function writeLastGoodId(id) {
    if (!id || !ensureRoot()) return;
    try {
      fs.writeFileSync(lastGoodFile, String(id).trim(), 'utf8');
    } catch {}
  }

  function pruneOldSnapshots() {
    const all = listSnapshots();
    if (all.length <= maxSnapshots) return [];
    const removed = [];
    const excess = all.slice(maxSnapshots);
    for (const old of excess) {
      try {
        fs.rmSync(old.dir, { recursive: true, force: true });
        removed.push(old.id);
      } catch (e) {
        log('rollback prune err: ' + ((e && e.message) || e));
      }
    }
    // Keep last-good.txt valid after pruning
    const remaining = listSnapshots();
    const curGood = readLastGoodId();
    if (curGood && !remaining.some((s) => s.id === curGood)) {
      const nextGood = remaining.find((s) => s.verified) || remaining[0];
      if (nextGood) writeLastGoodId(nextGood.id);
    }
    return removed;
  }

  function createSnapshot({ reason = 'restart', verified = false, skipIfIdentical = false } = {}) {
    if (!ensureRoot() || !sourceDirs.length) {
      return { ok: false, error: 'rollbackRoot 或 sourceDirs 未配置' };
    }
    const { fingerprint } = computeFingerprint(sourceDirs);
    const existing = listSnapshots();
    if (skipIfIdentical && existing.length && existing[0].fingerprint && existing[0].fingerprint === fingerprint) {
      if (verified && !existing[0].verified) {
        existing[0].verified = true;
        try { writeMeta(existing[0].dir, existing[0]); } catch {}
        writeLastGoodId(existing[0].id);
      }
      return { ok: true, id: existing[0].id, skipped: true, keptCount: existing.length, pruned: [] };
    }

    const now = new Date();
    const safeReason = String(reason || 'restart').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 20) || 'restart';
    let id = `rb-${formatStamp(now)}-${safeReason}`;
    let snapDir = path.join(rollbackRoot, id);
    if (fs.existsSync(snapDir)) {
      id = `${id}-${crypto.randomBytes(2).toString('hex')}`;
      snapDir = path.join(rollbackRoot, id);
    }
    fs.mkdirSync(snapDir, { recursive: true });

    let copied = 0;
    for (const src of sourceDirs) {
      const files = collectFiles(src.dir);
      for (const f of files) {
        const dst = path.join(snapDir, src.key, ...f.rel.split('/'));
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        fs.copyFileSync(f.fullPath, dst);
        copied += 1;
      }
    }

    const meta = {
      id,
      createdAt: now.getTime(),
      iso: now.toISOString(),
      reason: safeReason,
      verified: verified === true,
      fileCount: copied,
      fingerprint,
    };
    writeMeta(snapDir, meta);
    if (verified) writeLastGoodId(id);

    const pruned = pruneOldSnapshots();
    log(`rollback snapshot created id=${id} files=${copied} verified=${verified} pruned=${pruned.length}`);
    return {
      ok: true,
      id,
      fileCount: copied,
      pruned,
      keptCount: listSnapshots().length,
    };
  }

  function markCurrentBootHealthy() {
    if (!ensureRoot() || !sourceDirs.length) return { ok: false };
    const { fingerprint } = computeFingerprint(sourceDirs);
    const all = listSnapshots();
    const match = all.find((s) => s.fingerprint && s.fingerprint === fingerprint);
    if (match) {
      if (!match.verified) {
        match.verified = true;
        try { writeMeta(match.dir, match); } catch {}
      }
      writeLastGoodId(match.id);
      log(`rollback boot verified existing id=${match.id}`);
      return { ok: true, id: match.id, created: false };
    }
    return createSnapshot({ reason: 'boot-ok', verified: true, skipIfIdentical: true });
  }

  function restoreSnapshot(targetSpec = 'good') {
    const all = listSnapshots();
    if (!all.length) return { ok: false, error: '当前没有任何回滚快照' };
    let target = null;
    const raw = String(targetSpec || 'good').trim();
    if (/^(good|last-good|stable)$/i.test(raw)) {
      const goodId = readLastGoodId();
      target = all.find((s) => s.id === goodId) || all.find((s) => s.verified) || all[0];
    } else if (/^(latest|1)$/i.test(raw)) {
      target = all[0];
    } else if (/^\d+$/.test(raw)) {
      const idx = Number(raw) - 1;
      if (idx >= 0 && idx < all.length) target = all[idx];
    } else {
      target = all.find((s) => s.id === raw || s.id.includes(raw));
    }
    if (!target) {
      return { ok: false, error: `未找到指定回滚点：${raw}` };
    }

    let restored = 0;
    for (const src of sourceDirs) {
      const snapSub = path.join(target.dir, src.key);
      if (!fs.existsSync(snapSub)) continue;
      const files = collectFiles(snapSub);
      for (const f of files) {
        const dst = path.join(src.dir, ...f.rel.split('/'));
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        fs.copyFileSync(f.fullPath, dst);
        restored += 1;
      }
    }
    if (!restored) {
      return { ok: false, error: `回滚点 ${target.id} 中没有可恢复的代码文件` };
    }
    log(`rollback restored id=${target.id} files=${restored}`);
    return {
      ok: true,
      id: target.id,
      restoredCount: restored,
      meta: target,
    };
  }

  function formatListCard(petName = '大肥鱼') {
    const all = listSnapshots();
    const goodId = readLastGoodId();
    if (!all.length) {
      return {
        text: `⏪ ${petName}回滚点管理（最多保留 ${maxSnapshots} 个）\n\n目前还没有保存任何回滚快照（每次 /restart 前会自动创建，满 ${maxSnapshots} 个自动清理最早的一份）。`,
        replyMarkup: null,
      };
    }
    const lines = [
      `⏪ ${petName}重启回滚点（保留最近 ${maxSnapshots} 次 · 防暴死自动兜底已开启）`,
      '',
    ];
    const buttons = [];
    all.forEach((s, idx) => {
      const badges = [];
      if (s.verified) badges.push('✅稳定');
      if (s.id === goodId) badges.push('🛡自动兜底点');
      const badgeStr = badges.length ? ` [${badges.join(' / ')}]` : '';
      lines.push(`${idx + 1}. ${formatLocalTime(s.createdAt)} · ${s.reason} · ${s.fileCount}文件${badgeStr}`);
      lines.push(`   ID: ${s.id}`);
      buttons.push([{ text: `⏪ 回滚到 #${idx + 1}（${formatLocalTime(s.createdAt).slice(0, 11)} ${s.reason}）`, callback_data: `rb:${s.id}` }]);
    });
    lines.push('', '发送 /rollback 1（或点下方按钮）即可恢复并自动重启；若重启后 6 秒内异常闪退，看门狗会自动回滚至「🛡自动兜底点」。');
    return {
      text: lines.join('\n'),
      replyMarkup: { inline_keyboard: buttons },
    };
  }

  return {
    createSnapshot,
    markCurrentBootHealthy,
    listSnapshots,
    restoreSnapshot,
    formatListCard,
    readLastGoodId,
    rollbackRoot,
    maxSnapshots,
  };
}

module.exports = {
  createRollbackManager,
};
