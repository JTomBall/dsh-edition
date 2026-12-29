#!/usr/bin/env node
'use strict';

/**
 * Upload a newly built FishPet Unified Installer (.exe) into a QQ Group via LLOneBot
 * and automatically delete older FishPet installer versions from the group files.
 *
 * Usage (on Mac mini):
 *   node ~/qq-bot-stack/bin/publish_unified_exe_to_qq.js --file=FishPet-Unified-Setup-1.24.exe [--group=734707665] [--keep-temp]
 *
 * Prerequisite:
 *   The .exe file is staged at ~/qq-bot-stack/llbot_config/tmp_upload/<filename>
 *   (which maps to /app/llbot/data/tmp_upload/<filename> inside Docker container qq-llbot).
 */

const fs = require('fs');
const path = require('path');

const STACK_DIR = process.env.QQ_STACK_DIR || path.join(process.env.HOME || '', 'qq-bot-stack');
const CONFIG_FILE = path.join(STACK_DIR, 'brain', 'config.json');
const STAGE_DIR_HOST = path.join(STACK_DIR, 'llbot_config', 'tmp_upload');
const STAGE_DIR_CONTAINER = '/app/llbot/data/tmp_upload';

function readJsonSafe(p, fallback) {
  try {
    if (fs.existsSync(p)) return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {}
  return fallback;
}

function loadOneBotToken() {
  try {
    const p = path.join(STACK_DIR, 'llbot_config', 'onebot_token.txt');
    if (fs.existsSync(p)) return fs.readFileSync(p, 'utf8').trim();
  } catch {}
  return '';
}

function parseArgs(argv) {
  const out = { file: '', groupId: '', keepTemp: false, dryRun: false };
  for (const a of argv) {
    if (a === '--keep-temp') out.keepTemp = true;
    else if (a === '--dry-run') out.dryRun = true;
    else if (a.startsWith('--file=')) out.file = path.basename(a.slice('--file='.length).trim());
    else if (a.startsWith('--group=')) out.groupId = a.slice('--group='.length).trim();
  }
  return out;
}

const OLD_UNIFIED_EXE_RE = /^FishPet-(?:Unified-Setup|GLM-Setup|PUB-Setup|Setup)-[\d.]+(?:[-a-zA-Z0-9._]*)?\.exe$/i;

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.file) {
    throw new Error('Missing --file=<FishPet-Unified-Setup-x.y.exe>');
  }

  const cfg = readJsonSafe(CONFIG_FILE, {});
  const onebotHttpUrl = String(cfg.onebotHttpUrl || 'http://127.0.0.1:3000').replace(/\/+$/, '');
  const token = loadOneBotToken();
  const groupId = Number(args.groupId || (Array.isArray(cfg.allowedGroups) && cfg.allowedGroups[0]) || 734707665);

  const hostPath = path.join(STAGE_DIR_HOST, args.file);
  const containerPath = `${STAGE_DIR_CONTAINER}/${args.file}`;

  if (!args.dryRun && !fs.existsSync(hostPath)) {
    throw new Error(`Staged installer not found at ${hostPath}`);
  }

  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;

  async function callOneBot(action, params = {}, timeoutMs = 180000) {
    const res = await fetch(`${onebotHttpUrl}/${action}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(params),
      signal: AbortSignal.timeout(timeoutMs),
    });
    return res.json();
  }

  // 1. Inspect existing installers before upload
  const beforeRes = await callOneBot('get_group_root_files', { group_id: groupId, file_count: 2000 }, 30000);
  const beforeFiles = (beforeRes && beforeRes.data && beforeRes.data.files) || [];
  const oldCandidates = beforeFiles.filter((f) => {
    const name = String(f.file_name || '');
    return OLD_UNIFIED_EXE_RE.test(name) && name.toLowerCase() !== args.file.toLowerCase();
  });

  if (args.dryRun) {
    console.log(JSON.stringify({
      ok: true,
      dryRun: true,
      groupId,
      newFile: args.file,
      containerPath,
      oldInstallersToDelete: oldCandidates.map((f) => ({ name: f.file_name, file_id: f.file_id, busid: f.busid, size: f.file_size })),
    }, null, 2));
    return;
  }

  // 2. Upload the new installer via Docker shared container path
  const upRes = await callOneBot('upload_group_file', {
    group_id: groupId,
    file: containerPath,
    name: args.file,
  }, 300000);

  if (!upRes || (upRes.status !== 'ok' && upRes.retcode !== 0)) {
    throw new Error(`upload_group_file failed: ${JSON.stringify(upRes)}`);
  }

  // 3. Verify the newly uploaded file appears in group root files before deleting old ones
  await new Promise((r) => setTimeout(r, 2500));
  const afterRes = await callOneBot('get_group_root_files', { group_id: groupId, file_count: 2000 }, 30000);
  const afterFiles = (afterRes && afterRes.data && afterRes.data.files) || [];
  const confirmedNew = afterFiles.find((f) => String(f.file_name || '').toLowerCase() === args.file.toLowerCase());
  if (!confirmedNew) {
    throw new Error(`Upload succeeded but ${args.file} not yet visible in get_group_root_files; aborting old file deletion for safety.`);
  }

  // 4. Delete all older FishPet installer versions (never deleting confirmedNew.file_id)
  const toDelete = afterFiles.filter((f) => {
    const name = String(f.file_name || '');
    return OLD_UNIFIED_EXE_RE.test(name)
      && name.toLowerCase() !== args.file.toLowerCase()
      && f.file_id !== confirmedNew.file_id;
  });

  const deleted = [];
  const failedDeletes = [];
  for (const oldFile of toDelete) {
    const delRes = await callOneBot('delete_group_file', {
      group_id: groupId,
      file_id: oldFile.file_id,
      busid: Number(oldFile.busid || 102),
    }, 30000);
    if (delRes && (delRes.status === 'ok' || delRes.retcode === 0)) {
      deleted.push(oldFile.file_name);
    } else {
      failedDeletes.push({ name: oldFile.file_name, res: delRes });
    }
    await new Promise((r) => setTimeout(r, 600));
  }

  // 5. Clean up host staging file unless --keep-temp
  if (!args.keepTemp) {
    try { fs.unlinkSync(hostPath); } catch {}
  }

  console.log(JSON.stringify({
    ok: true,
    groupId,
    uploaded: {
      name: confirmedNew.file_name,
      file_id: confirmedNew.file_id,
      size: confirmedNew.file_size,
      busid: confirmedNew.busid,
    },
    deletedOldVersions: deleted,
    failedDeletes,
  }, null, 2));
}

main().catch((err) => {
  console.error((err && err.stack) || err);
  process.exit(1);
});
