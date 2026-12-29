'use strict';

/**
 * Persistent Context Memory & Hot-Restart Auto-Resume Checkpoint Engine for QQ Bot
 * --------------------------------------------------------------------------------
 * Stored strictly inside `~/qq-bot-stack/memory/`:
 *   - `context-store.json`: rolling per-group & DM conversation history (40 turns each)
 *     plus recent task ledger (25 entries) so the bot remembers context across restarts
 *     and can answer "回顾上下文 / 刚才说到哪了 / 继续刚才没有完成的工程".
 *   - `active-task-checkpoints.json`: atomic checkpoints for in-flight tasks (especially
 *     X multi-media GIF/MP4 batches, OCR translations, and long AI jobs). On hot-restart
 *     recovery, any unfinished checkpoint within 30 minutes is automatically resumed!
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

function readJsonSafe(file, fallback) {
  try {
    if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {}
  return fallback;
}

function writeJsonAtomic(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, file);
}

function createContextCheckpointStore({ memoryDir, log = () => {} } = {}) {
  const ctxFile = path.join(memoryDir, 'context-store.json');
  const cpFile = path.join(memoryDir, 'active-task-checkpoints.json');

  const store = readJsonSafe(ctxFile, {
    updatedAt: 0,
    groups: {}, // groupId -> [{ role, content, at }]
    ownerDm: [], // [{ role, content, at }]
    recentTasks: [], // [{ id, kind, bucketKey, isGroup, groupId, senderQq, senderName, label, status, payload, doneIndices, remainingIndices, startedAt, updatedAt }]
  });
  if (!store.groups || typeof store.groups !== 'object') store.groups = {};
  if (!Array.isArray(store.ownerDm)) store.ownerDm = [];
  if (!Array.isArray(store.recentTasks)) store.recentTasks = [];

  let checkpoints = readJsonSafe(cpFile, { active: [] });
  if (!checkpoints || !Array.isArray(checkpoints.active)) checkpoints = { active: [] };

  let saveTimer = null;
  function scheduleSaveStore() {
    if (saveTimer) return;
    saveTimer = setTimeout(() => {
      saveTimer = null;
      store.updatedAt = Date.now();
      try { writeJsonAtomic(ctxFile, store); } catch (e) { log('ctx-store save err: ' + ((e && e.message) || e)); }
    }, 1500);
    saveTimer.unref?.();
  }

  function flushStoreNow() {
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    store.updatedAt = Date.now();
    try { writeJsonAtomic(ctxFile, store); } catch (e) { log('ctx-store flush err: ' + ((e && e.message) || e)); }
  }

  function saveCheckpointsNow() {
    try { writeJsonAtomic(cpFile, checkpoints); } catch (e) { log('checkpoint save err: ' + ((e && e.message) || e)); }
  }

  function getGroupHistory(groupId) {
    const key = String(groupId || '');
    if (!key) return [];
    if (!Array.isArray(store.groups[key])) store.groups[key] = [];
    return store.groups[key];
  }

  function appendGroupTurn(groupId, role, content, maxLen = 40) {
    const arr = getGroupHistory(groupId);
    arr.push({ role, content: String(content || '').slice(0, 600), at: Date.now() });
    while (arr.length > maxLen) arr.shift();
    scheduleSaveStore();
  }

  function getOwnerDmHistory() {
    return store.ownerDm;
  }

  function appendOwnerDmTurn(role, content, maxLen = 40) {
    store.ownerDm.push({ role, content: String(content || '').slice(0, 600), at: Date.now() });
    while (store.ownerDm.length > maxLen) store.ownerDm.shift();
    scheduleSaveStore();
  }

  function searchHistory(bucketKey, query = '', limit = 12) {
    const isG = String(bucketKey || '').startsWith('g:');
    const arr = isG ? getGroupHistory(String(bucketKey).slice(2)) : store.ownerDm;
    const q = String(query || '').trim().toLowerCase();
    const filtered = q
      ? arr.filter((x) => String(x.content || '').toLowerCase().includes(q))
      : arr;
    return filtered.slice(-limit);
  }

  function recordTaskLedger(entry) {
    const id = entry.id || ('task_' + crypto.randomBytes(4).toString('hex'));
    const idx = store.recentTasks.findIndex((t) => t.id === id);
    const merged = {
      ...(idx >= 0 ? store.recentTasks[idx] : {}),
      ...entry,
      id,
      updatedAt: Date.now(),
    };
    if (idx >= 0) store.recentTasks[idx] = merged;
    else store.recentTasks.push(merged);
    if (store.recentTasks.length > 25) store.recentTasks = store.recentTasks.slice(-25);
    scheduleSaveStore();
    return merged;
  }

  function startCheckpoint({
    id = '',
    kind,
    bucketKey,
    isGroup = false,
    groupId = '',
    senderQq = '',
    senderName = '',
    label = '',
    payload = {},
    doneIndices = [],
    remainingIndices = [],
  }) {
    const cpId = id || ('cp_' + crypto.randomBytes(4).toString('hex'));
    const rec = {
      id: cpId,
      kind: String(kind || 'generic'),
      bucketKey: String(bucketKey || ''),
      isGroup: Boolean(isGroup),
      groupId: String(groupId || ''),
      senderQq: String(senderQq || ''),
      senderName: String(senderName || ''),
      label: String(label || kind || '任务'),
      payload: payload || {},
      doneIndices: Array.isArray(doneIndices) ? [...doneIndices] : [],
      remainingIndices: Array.isArray(remainingIndices) ? [...remainingIndices] : [],
      status: 'running',
      startedAt: Date.now(),
      updatedAt: Date.now(),
      resumeAttempts: 0,
    };
    checkpoints.active = checkpoints.active.filter((x) => x.id !== cpId);
    checkpoints.active.push(rec);
    saveCheckpointsNow();
    recordTaskLedger(rec);
    return rec;
  }

  function updateCheckpoint(cpId, patch = {}) {
    const rec = checkpoints.active.find((x) => x.id === cpId);
    if (!rec) return null;
    Object.assign(rec, patch, { updatedAt: Date.now() });
    saveCheckpointsNow();
    recordTaskLedger(rec);
    return rec;
  }

  function finishCheckpoint(cpId, status = 'done', extra = {}) {
    const rec = checkpoints.active.find((x) => x.id === cpId);
    checkpoints.active = checkpoints.active.filter((x) => x.id !== cpId);
    saveCheckpointsNow();
    if (rec) {
      recordTaskLedger({ ...rec, ...extra, status, finishedAt: Date.now() });
    }
    flushStoreNow();
  }

  function getResumableCheckpoints(maxAgeMs = 30 * 60 * 1000) {
    const now = Date.now();
    const valid = [];
    let pruned = false;
    for (const cp of checkpoints.active) {
      if (!cp || (now - (cp.updatedAt || cp.startedAt || 0)) > maxAgeMs || (cp.resumeAttempts || 0) >= 2) {
        pruned = true;
        continue;
      }
      valid.push(cp);
    }
    if (pruned) {
      checkpoints.active = valid;
      saveCheckpointsNow();
    }
    return valid;
  }

  function findLatestIncompleteForBucket(bucketKey, maxAgeMs = 2 * 60 * 60 * 1000) {
    const now = Date.now();
    // 1. Check active interrupted checkpoints first
    const activeHit = [...checkpoints.active].reverse().find(
      (cp) => cp && cp.bucketKey === bucketKey && (now - (cp.updatedAt || cp.startedAt || 0)) <= maxAgeMs,
    );
    if (activeHit) return activeHit;
    // 2. Check recent task ledger for partial/interrupted tasks (e.g., X media where remainingIndices > 0)
    const ledgerHit = [...store.recentTasks].reverse().find(
      (t) => t
        && t.bucketKey === bucketKey
        && (now - (t.updatedAt || t.startedAt || 0)) <= maxAgeMs
        && (
          t.status === 'running'
          || t.status === 'interrupted'
          || (Array.isArray(t.remainingIndices) && t.remainingIndices.length > 0)
        ),
    );
    return ledgerHit || null;
  }

  function formatRecentTasksSnapshot(bucketKey, limit = 5) {
    const list = store.recentTasks
      .filter((t) => !bucketKey || t.bucketKey === bucketKey)
      .slice(-limit);
    if (!list.length) return '';
    return list.map((t) => {
      const rem = Array.isArray(t.remainingIndices) && t.remainingIndices.length
        ? `（待继续：第 ${t.remainingIndices.join('、')} 个）`
        : '';
      return `- [${t.status || 'done'}] ${t.label}${rem}`;
    }).join('\n');
  }

  return {
    getGroupHistory,
    appendGroupTurn,
    getOwnerDmHistory,
    appendOwnerDmTurn,
    searchHistory,
    recordTaskLedger,
    startCheckpoint,
    updateCheckpoint,
    finishCheckpoint,
    getResumableCheckpoints,
    findLatestIncompleteForBucket,
    formatRecentTasksSnapshot,
    flushStoreNow,
  };
}

module.exports = { createContextCheckpointStore };
