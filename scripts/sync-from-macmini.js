#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');

const APPDATA_FISHPET = process.env.FISHPET_DATA_DIR
  || path.join(process.env.APPDATA || '', 'fishpet');
const CONFIG_FILE = path.join(APPDATA_FISHPET, 'mac-sync.json');
const LOG_FILE = path.join(APPDATA_FISHPET, 'mac-sync.log');

function readJsonSafe(file, fallback = null) {
  try {
    if (fs.existsSync(file)) {
      return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    }
  } catch {}
  return fallback;
}

function writeJsonAtomic(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.sync.tmp.' + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, file);
}

function logLine(msg) {
  const line = `${new Date().toISOString()} ${msg}\n`;
  try { fs.appendFileSync(LOG_FILE, line, 'utf8'); } catch {}
  if (process.argv.includes('--verbose')) process.stdout.write(line);
}

async function fetchBundle(cfg) {
  const urls = [cfg.lanUrl, cfg.remoteUrl].filter(Boolean).map((u) => String(u).replace(/\/+$/, ''));
  let lastErr = 'no-url-configured';
  for (const base of urls) {
    try {
      const r = await fetch(base + '/api/sync/bundle', {
        headers: { Authorization: 'Bearer ' + cfg.apiToken },
        signal: AbortSignal.timeout(base.startsWith('http://192.') ? 3000 : 8000),
      });
      if (!r.ok) {
        lastErr = `${base} HTTP ${r.status}`;
        continue;
      }
      const data = await r.json();
      if (data && data.ok && data.files) return { ok: true, base, data };
      lastErr = `${base} invalid-payload`;
    } catch (e) {
      lastErr = `${base} ${(e && e.message) || e}`;
    }
  }
  return { ok: false, error: lastErr };
}

async function main() {
  const cfg = readJsonSafe(CONFIG_FILE, null);
  if (!cfg || !cfg.apiToken) {
    logLine('skip: mac-sync.json not configured');
    process.exit(0);
  }
  const res = await fetchBundle(cfg);
  if (!res.ok) {
    logLine('unreachable: ' + res.error);
    process.exit(1);
  }

  let updated = 0;
  for (const [rel, remoteObj] of Object.entries(res.data.files || {})) {
    if (!remoteObj || typeof remoteObj !== 'object') continue;
    const localPath = path.join(APPDATA_FISHPET, rel);
    const localObj = readJsonSafe(localPath, null);

    let toWrite = remoteObj;
    // Preserve local Gmail IMAP credentials when syncing mail-parcel.json
    if (rel === 'user-accounts/mail-parcel.json') {
      const localAccounts = localObj && localObj.config && Array.isArray(localObj.config.gmailAccounts)
        ? localObj.config.gmailAccounts
        : [];
      toWrite = {
        ...remoteObj,
        config: {
          ...(remoteObj.config || {}),
          gmailAccounts: localAccounts,
        },
      };
    }

    const nextStr = JSON.stringify(toWrite, null, 2) + '\n';
    let curStr = '';
    try {
      if (fs.existsSync(localPath)) curStr = fs.readFileSync(localPath, 'utf8');
    } catch {}
    if (curStr !== nextStr) {
      writeJsonAtomic(localPath, toWrite);
      updated += 1;
    }
  }

  logLine(`sync ok via ${res.base} (host=${res.data.hostname}, updated=${updated})`);
  console.log(JSON.stringify({ ok: true, base: res.base, host: res.data.hostname, updated }));
}

main().catch((e) => {
  logLine('fatal: ' + ((e && e.message) || e));
  process.exit(1);
});
