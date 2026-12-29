'use strict';

/**
 * Opt-In QQ Bot <-> Desktop FishPet Sanitized Memory Sync Client
 * --------------------------------------------------------------
 * Privacy-First Design:
 *   1. Disabled by default (`enabled: false`) — sends ZERO bytes until the user
 *      explicitly obtains a 6-char bind code in QQ (`生成桌宠绑定码`) and enables sync.
 *   2. NEVER uploads raw chat logs! Locally distills ONLY high-level, PII-scrubbed
 *      interest tags, subscribed games, and optional short user-approved summary
 *      (previewable via `previewPayload()`).
 *   3. Bidirectional: also pulls the user's OWN isolated QQ-side summary (monthly passes,
 *      daily checklist, SLG servers, double-topup watches, and Fu's own reminders) into
 *      `user-accounts/qq-synced-summary.json` so their desktop FishPet stays in sync!
 *   4. One-click unbind immediately revokes the remote token and wipes synced cloud tags.
 */

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const DEFAULT_RELAY_URL = 'https://ajaymac-mini.tail0429d3.ts.net:8443';

const LOCAL_PII_RE = [
  /sk-[A-Za-z0-9_-]{16,}/g,
  /ghp_[A-Za-z0-9]{20,}/g,
  /\b\d{16,19}\b/g,
  /(?<!\d)1[3-9]\d{9}(?!\d)/g,
  /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g,
  /(?:密码|口令|token|apikey|secret|身份证|银行卡|真实住址|门牌号)\s*[:：=]?\s*\S+/gi,
];

function readJsonSafe(p, fallback) {
  try {
    if (fs.existsSync(p)) return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {}
  return fallback;
}

function writeJsonAtomic(p, obj) {
  try {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    const tmp = `${p}.tmp.${process.pid}.${Date.now()}`;
    fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n', 'utf8');
    fs.renameSync(tmp, p);
  } catch {}
}

function scrub(raw, maxLen = 180) {
  let s = String(raw || '').replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
  for (const re of LOCAL_PII_RE) s = s.replace(re, '');
  return s.replace(/\s{2,}/g, ' ').slice(0, maxLen).trim();
}

function createQqPetSyncClient({
  userAccountsDir,
  edition = 'unified', // 'fu' | 'unified' | 'owner'
  log = () => {},
} = {}) {
  const cfgFile = path.join(userAccountsDir, 'qq-pet-sync.json');
  const pulledFile = path.join(userAccountsDir, 'qq-synced-summary.json');
  const unifiedDbFile = path.join(userAccountsDir, 'unified-context-db.json');

  let timer = null;

  function loadConfig() {
    const def = {
      enabled: false, // Strictly OFF by default!
      relayUrl: DEFAULT_RELAY_URL,
      syncToken: '',
      memberCode: '',
      qqNick: '',
      scope: edition === 'fu' ? 'fu_private' : 'group_public',
      shareInGroup: edition !== 'fu',
      customTags: [],      // Optional user-approved public tags (e.g. ["二次元", "装机党"])
      shareGames: true,    // Share subscribed gacha games list
      shareSummary: true,  // Share distilled non-private status summary
      lastPushAt: 0,
      lastPullAt: 0,
      lastError: '',
    };
    const saved = readJsonSafe(cfgFile, null);
    if (!saved || typeof saved !== 'object') return def;
    return { ...def, ...saved, customTags: Array.isArray(saved.customTags) ? saved.customTags : [] };
  }

  function saveConfig(cfg) {
    writeJsonAtomic(cfgFile, cfg);
  }

  // Distill a strictly sanitized, non-PII summary from local unified-context-db.json (NEVER raw chat logs!)
  function buildSanitizedPayload(cfg = loadConfig()) {
    const db = readJsonSafe(unifiedDbFile, null) || {};
    const games = [];
    if (cfg.shareGames && db.games) {
      for (const d of (Array.isArray(db.games.daily) ? db.games.daily : [])) {
        if (d && d.name && !games.includes(d.name)) games.push(scrub(d.name, 20));
      }
      for (const p of (Array.isArray(db.games.passes) ? db.games.passes : [])) {
        if (p && p.name && !games.includes(p.name)) games.push(scrub(p.name, 20));
      }
    }

    const tags = (cfg.customTags || []).map((t) => scrub(t, 24)).filter(Boolean).slice(0, 8);
    const summaryParts = [];
    if (cfg.shareSummary) {
      if (games.length) summaryParts.push(`桌宠端在玩：${games.slice(0, 6).join('、')}`);
      if (db.games && Array.isArray(db.games.slgServers) && db.games.slgServers.length) {
        const s0 = db.games.slgServers[0];
        if (s0 && s0.serverName) summaryParts.push(`SLG区服：${scrub(s0.serverName, 24)}`);
      }
      if (db.healthPantry && db.healthPantry.pantryCount > 0 && edition === 'fu') {
        summaryParts.push(`本地食料库已录 ${db.healthPantry.pantryCount} 项`);
      }
    }

    return {
      tags,
      games: games.slice(0, 12),
      summary: scrub(summaryParts.join('；'), 220),
      mood: '',
      shareInGroup: Boolean(cfg.shareInGroup),
    };
  }

  async function bindWithCode({ bindCode, relayUrl = '', deviceName = '' } = {}) {
    const cfg = loadConfig();
    const base = String(relayUrl || cfg.relayUrl || DEFAULT_RELAY_URL).replace(/\/+$/, '');
    const code = String(bindCode || '').trim().toUpperCase();
    if (!code) return { ok: false, error: '请输入在 QQ 里获取的 6 位绑定码' };

    const res = await fetch(`${base}/relay/bind`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        bindCode: code,
        deviceName: deviceName || `FishPet-${os.hostname().slice(0, 16)}`,
      }),
      signal: AbortSignal.timeout(12000),
    });
    const j = await res.json();
    if (!j || !j.ok || !j.syncToken) {
      return { ok: false, error: (j && j.error) || '绑定失败' };
    }
    cfg.relayUrl = base;
    cfg.syncToken = j.syncToken;
    cfg.memberCode = j.memberCode || '';
    cfg.qqNick = j.qqNick || '';
    cfg.scope = j.scope || cfg.scope;
    cfg.shareInGroup = j.scope !== 'fu_private';
    cfg.enabled = true;
    cfg.lastError = '';
    saveConfig(cfg);
    log(`qq-pet-sync bound ok code=${cfg.memberCode} scope=${cfg.scope}`);
    await syncNow().catch(() => {});
    return { ok: true, status: getStatus() };
  }

  async function syncNow() {
    const cfg = loadConfig();
    if (!cfg.enabled || !cfg.syncToken) {
      return { ok: false, skipped: true, reason: 'disabled-or-unbound' };
    }
    const base = String(cfg.relayUrl || DEFAULT_RELAY_URL).replace(/\/+$/, '');
    const headers = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${cfg.syncToken}`,
    };

    const result = { ok: true, pushed: false, pulled: false };
    // 1. Push sanitized summary (only if non-empty)
    const payload = buildSanitizedPayload(cfg);
    if (payload.tags.length || payload.games.length || payload.summary) {
      try {
        const pr = await fetch(`${base}/relay/pet-summary`, {
          method: 'POST',
          headers,
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(12000),
        });
        const pj = await pr.json();
        if (pj && pj.ok) {
          cfg.lastPushAt = Date.now();
          cfg.lastError = '';
          result.pushed = true;
        } else if (pr.status === 401) {
          cfg.enabled = false;
          cfg.syncToken = '';
          cfg.lastError = 'QQ 侧已解绑，本地同步已自动关闭';
          saveConfig(cfg);
          return { ok: false, error: cfg.lastError };
        }
      } catch (e) {
        cfg.lastError = String((e && e.message) || e);
      }
    }

    // 2. Pull this user's own isolated QQ-side summary back to desktop pet
    try {
      const gr = await fetch(`${base}/relay/pull`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${cfg.syncToken}` },
        signal: AbortSignal.timeout(12000),
      });
      const gj = await gr.json();
      if (gj && gj.ok && gj.data) {
        writeJsonAtomic(pulledFile, {
          memberCode: gj.memberCode || cfg.memberCode,
          scope: gj.scope || cfg.scope,
          today: gj.today,
          pulledAt: Date.now(),
          data: gj.data,
        });
        cfg.lastPullAt = Date.now();
        result.pulled = true;
      }
    } catch (e) {
      cfg.lastError = String((e && e.message) || e);
    }

    saveConfig(cfg);
    return result;
  }

  async function unbind() {
    const cfg = loadConfig();
    if (cfg.syncToken) {
      const base = String(cfg.relayUrl || DEFAULT_RELAY_URL).replace(/\/+$/, '');
      await fetch(`${base}/relay/unbind`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${cfg.syncToken}` },
        signal: AbortSignal.timeout(8000),
      }).catch(() => {});
    }
    cfg.enabled = false;
    cfg.syncToken = '';
    cfg.memberCode = '';
    cfg.lastError = '';
    saveConfig(cfg);
    try { if (fs.existsSync(pulledFile)) fs.unlinkSync(pulledFile); } catch {}
    return { ok: true, status: getStatus() };
  }

  function updateOptions(patch = {}) {
    const cfg = loadConfig();
    if (typeof patch.enabled === 'boolean') cfg.enabled = patch.enabled && Boolean(cfg.syncToken);
    if (typeof patch.shareInGroup === 'boolean') cfg.shareInGroup = patch.shareInGroup;
    if (typeof patch.shareGames === 'boolean') cfg.shareGames = patch.shareGames;
    if (typeof patch.shareSummary === 'boolean') cfg.shareSummary = patch.shareSummary;
    if (Array.isArray(patch.customTags)) {
      cfg.customTags = patch.customTags.map((x) => scrub(x, 24)).filter(Boolean).slice(0, 8);
    }
    if (typeof patch.relayUrl === 'string' && /^https?:\/\//i.test(patch.relayUrl.trim())) {
      cfg.relayUrl = patch.relayUrl.trim().replace(/\/+$/, '');
    }
    saveConfig(cfg);
    return { ok: true, status: getStatus() };
  }

  function getStatus() {
    const cfg = loadConfig();
    return {
      enabled: Boolean(cfg.enabled && cfg.syncToken),
      bound: Boolean(cfg.syncToken),
      relayUrl: cfg.relayUrl,
      memberCode: cfg.memberCode,
      qqNick: cfg.qqNick,
      scope: cfg.scope,
      shareInGroup: Boolean(cfg.shareInGroup),
      shareGames: Boolean(cfg.shareGames),
      shareSummary: Boolean(cfg.shareSummary),
      customTags: cfg.customTags,
      lastPushAt: cfg.lastPushAt,
      lastPullAt: cfg.lastPullAt,
      lastError: cfg.lastError,
      preview: buildSanitizedPayload(cfg),
    };
  }

  function start() {
    if (timer) return;
    timer = setInterval(() => {
      const cfg = loadConfig();
      if (cfg.enabled && cfg.syncToken) {
        syncNow().catch(() => {});
      }
    }, 30 * 60 * 1000);
    if (timer.unref) timer.unref();
    const cfg = loadConfig();
    if (cfg.enabled && cfg.syncToken) {
      setTimeout(() => { syncNow().catch(() => {}); }, 15000);
    }
  }

  function stop() {
    if (timer) { clearInterval(timer); timer = null; }
  }

  return {
    start,
    stop,
    getStatus,
    previewPayload: () => buildSanitizedPayload(loadConfig()),
    bindWithCode,
    updateOptions,
    syncNow,
    unbind,
  };
}

module.exports = { createQqPetSyncClient, DEFAULT_RELAY_URL };
