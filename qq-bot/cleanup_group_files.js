#!/usr/bin/env node
'use strict';

/**
 * QQ Group File Scheduled & On-Demand Cleanup Utility
 *
 * Modes:
 *   --mode=oldest-month   (Default for 6-month cron) Finds the oldest JST YYYY-MM present
 *                         in the target group (skipping if < 2 distinct months exist) and
 *                         deletes all files uploaded in that month.
 *   --before=YYYY-MM-DD   Deletes all files uploaded strictly before YYYY-MM-DD 00:00:00 JST.
 *
 * Options:
 *   --group=734707665     Target QQ group ID (defaults to first allowed group in config.json)
 *   --media-only          Only delete video/image/gif files (.mp4/.mov/.mkv/.webm/.png/.jpg/.jpeg/.gif/.webp)
 *   --dry-run             List & summarize targets without deleting anything
 *   --silent              Do not send Telegram summary notification
 */

const fs = require('fs');
const path = require('path');

const STACK_DIR = process.env.QQ_STACK_DIR || path.join(process.env.HOME || '', 'qq-bot-stack');
const BRAIN_DIR = path.join(STACK_DIR, 'brain');
const CONFIG_FILE = path.join(BRAIN_DIR, 'config.json');
const HUB_DATA_DIR = process.env.HUB_DATA_DIR || path.join(process.env.HOME || '', 'fishpet-hub', 'data');
const LOG_FILE = path.join(STACK_DIR, 'logs', 'file-cleanup.log');

function log(msg) {
  const line = `[${new Date().toISOString()}] ${msg}`;
  console.log(line);
  try {
    fs.mkdirSync(path.dirname(LOG_FILE), { recursive: true });
    fs.appendFileSync(LOG_FILE, line + '\n', 'utf8');
  } catch {}
}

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

function loadTelegramCreds() {
  const cfg = readJsonSafe(path.join(HUB_DATA_DIR, 'pet-notify.json'), {});
  const token = cfg.telegramBotToken || (cfg.telegram && cfg.telegram.botToken) || '';
  const chatId = cfg.telegramChatId || (cfg.telegram && cfg.telegram.chatId) || '';
  return { token: String(token).trim(), chatId: String(chatId).trim() };
}

async function sendOwnerTelegram(text) {
  const { token, chatId } = loadTelegramCreds();
  if (!token || !chatId) return false;
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId,
        text: String(text || '').slice(0, 3900),
        disable_web_page_preview: true,
      }),
      signal: AbortSignal.timeout(15000),
    });
    const j = await res.json();
    return Boolean(j && j.ok);
  } catch (e) {
    log('telegram notify err: ' + ((e && e.message) || e));
    return false;
  }
}

function parseArgs(argv) {
  const out = {
    mode: 'oldest-month',
    before: '',
    groupId: '',
    mediaOnly: false,
    dryRun: false,
    silent: false,
  };
  for (const raw of argv) {
    if (raw === '--dry-run') out.dryRun = true;
    else if (raw === '--media-only') out.mediaOnly = true;
    else if (raw === '--silent') out.silent = true;
    else if (raw.startsWith('--mode=')) out.mode = raw.slice('--mode='.length).trim();
    else if (raw.startsWith('--before=')) {
      out.before = raw.slice('--before='.length).trim();
      out.mode = 'before';
    } else if (raw.startsWith('--group=')) out.groupId = raw.slice('--group='.length).trim();
  }
  return out;
}

function jstMonthOf(epochSec) {
  if (!epochSec) return '';
  const d = new Date(Number(epochSec) * 1000 + 9 * 3600 * 1000);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

function fmtSize(bytes) {
  const b = Number(bytes || 0);
  if (b >= 1073741824) return `${(b / 1073741824).toFixed(2)} GB`;
  if (b >= 1048576) return `${(b / 1048576).toFixed(1)} MB`;
  if (b >= 1024) return `${(b / 1024).toFixed(1)} KB`;
  return `${b} B`;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const MEDIA_EXT_RE = /\.(mp4|mov|mkv|webm|avi|flv|png|jpe?g|gif|webp|bmp|heic)$/i;

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const cfg = readJsonSafe(CONFIG_FILE, {});
  const onebotHttpUrl = String(cfg.onebotHttpUrl || 'http://127.0.0.1:3000').replace(/\/+$/, '');
  const token = loadOneBotToken();
  const groupId = Number(args.groupId || (Array.isArray(cfg.allowedGroups) && cfg.allowedGroups[0]) || 734707665);

  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;

  async function callOneBot(action, params = {}) {
    const res = await fetch(`${onebotHttpUrl}/${action}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(params),
      signal: AbortSignal.timeout(25000),
    });
    return res.json();
  }

  log(`start cleanup group=${groupId} mode=${args.mode} before=${args.before || '-'} mediaOnly=${args.mediaOnly} dryRun=${args.dryRun}`);

  const rootRes = await callOneBot('get_group_root_files', { group_id: groupId, file_count: 2000 });
  if (!rootRes || (rootRes.status !== 'ok' && rootRes.retcode !== 0)) {
    throw new Error(`get_group_root_files failed: ${JSON.stringify(rootRes)}`);
  }
  const allFiles = [];
  for (const f of ((rootRes.data && rootRes.data.files) || [])) {
    allFiles.push({ ...f, _folder: '/' });
  }
  for (const fd of ((rootRes.data && rootRes.data.folders) || [])) {
    const subRes = await callOneBot('get_group_files_by_folder', {
      group_id: groupId,
      folder_id: fd.folder_id,
      file_count: 2000,
    });
    for (const f of ((subRes.data && subRes.data.files) || [])) {
      allFiles.push({ ...f, _folder: fd.folder_name || fd.folder_id });
    }
  }

  let targets = [];
  let scopeLabel = '';

  if (args.mode === 'before') {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(args.before)) {
      throw new Error(`Invalid --before date: ${args.before} (expected YYYY-MM-DD)`);
    }
    const cutoffSec = Math.floor(new Date(`${args.before}T00:00:00+09:00`).getTime() / 1000);
    targets = allFiles.filter((f) => Number(f.upload_time || 0) > 0 && Number(f.upload_time) < cutoffSec);
    scopeLabel = `${args.before} 以前`;
  } else {
    // mode === 'oldest-month': find oldest YYYY-MM (JST), require at least 2 distinct months to protect current month
    const monthSet = new Set();
    for (const f of allFiles) {
      const ym = jstMonthOf(f.upload_time);
      if (ym) monthSet.add(ym);
    }
    const months = Array.from(monthSet).sort();
    const currentJstMonth = jstMonthOf(Math.floor(Date.now() / 1000));
    log(`distinct months (${months.length}): ${months.slice(0, 6).join(', ')}${months.length > 6 ? ' ...' : ''}`);
    if (months.length < 2 || !months[0] || months[0] === currentJstMonth) {
      const msg = `🧹 【QQ群文件定期清理跳过】\n• 群号：${groupId}\n• 原因：当前仅剩 ${months.length} 个月份的文件（最久月份 ${months[0] || '无'}），已自动保护当月文件不删。`;
      log(msg.replace(/\n/g, ' | '));
      if (!args.dryRun && !args.silent) await sendOwnerTelegram(msg);
      return;
    }
    const oldestMonth = months[0];
    targets = allFiles.filter((f) => jstMonthOf(f.upload_time) === oldestMonth);
    scopeLabel = `最久月份 ${oldestMonth}`;
  }

  if (args.mediaOnly) {
    targets = targets.filter((f) => MEDIA_EXT_RE.test(String(f.file_name || '')));
    scopeLabel += '（仅视频/图片）';
  }

  // Sort oldest first
  targets.sort((a, b) => Number(a.upload_time || 0) - Number(b.upload_time || 0));
  const totalBytes = targets.reduce((acc, f) => acc + Number(f.file_size || 0), 0);
  log(`matched ${targets.length} file(s), total=${fmtSize(totalBytes)}, scope=${scopeLabel}`);

  if (args.dryRun) {
    console.log(JSON.stringify({
      ok: true,
      dryRun: true,
      groupId,
      mode: args.mode,
      scopeLabel,
      totalFilesInGroup: allFiles.length,
      matchedCount: targets.length,
      matchedBytes: totalBytes,
      matchedSize: fmtSize(totalBytes),
      sampleFirst: targets.slice(0, 3).map((f) => ({ name: f.file_name, month: jstMonthOf(f.upload_time), size: fmtSize(f.file_size) })),
      sampleLast: targets.slice(-3).map((f) => ({ name: f.file_name, month: jstMonthOf(f.upload_time), size: fmtSize(f.file_size) })),
    }, null, 2));
    return;
  }

  if (!targets.length) {
    const msg = `🧹 【QQ群文件清理】群 ${groupId}（${scopeLabel}）没有符合条件的文件。`;
    log(msg);
    if (!args.silent) await sendOwnerTelegram(msg);
    return;
  }

  let deleted = 0;
  let freedBytes = 0;
  let failed = 0;
  let consecutiveErrs = 0;
  let abortedReason = '';

  for (let i = 0; i < targets.length; i++) {
    const f = targets[i];
    try {
      const r = await callOneBot('delete_group_file', {
        group_id: groupId,
        file_id: f.file_id,
        busid: Number(f.busid || 102),
      });
      if (r && (r.status === 'ok' || r.retcode === 0)) {
        deleted++;
        freedBytes += Number(f.file_size || 0);
        consecutiveErrs = 0;
      } else {
        failed++;
        consecutiveErrs++;
        log(`delete failed [${i + 1}/${targets.length}] ${f.file_name}: ${JSON.stringify(r)}`);
      }
    } catch (e) {
      failed++;
      consecutiveErrs++;
      log(`delete exception [${i + 1}/${targets.length}] ${f.file_name}: ${(e && e.message) || e}`);
    }

    if (consecutiveErrs >= 5) {
      abortedReason = '连续 5 次删除失败，已触发防风控自动熔断暂停';
      log(`ABORT: ${abortedReason}`);
      break;
    }

    // Gentle anti-risk pacing: 500-800ms per file, 5s cooldown every 50 files
    if ((i + 1) % 50 === 0 && i + 1 < targets.length) {
      log(`progress ${i + 1}/${targets.length} (deleted=${deleted}, failed=${failed}, freed=${fmtSize(freedBytes)}), pausing 5s...`);
      await sleep(5000);
    } else if (i + 1 < targets.length) {
      await sleep(500 + Math.floor(Math.random() * 300));
    }
  }

  // Re-check remaining quota
  let quotaLine = '';
  try {
    const fsInfo = await callOneBot('get_group_file_system_info', { group_id: groupId });
    if (fsInfo && fsInfo.data) {
      const d = fsInfo.data;
      quotaLine = `• 当前群文件剩余占用：${fmtSize(d.used_space)} / ${fmtSize(d.total_space)}（${d.file_count}/${d.limit_count} 个文件）`;
    }
  } catch {}

  const report = [
    abortedReason ? `⚠️ 【QQ群文件清理中途熔断】` : `✅ 【QQ群文件清理完成】`,
    `• 群号：${groupId}`,
    `• 清理范围：${scopeLabel}`,
    `• 成功删除：${deleted} / ${targets.length} 个（释放 ${fmtSize(freedBytes)}）`,
    failed ? `• 失败跳过：${failed} 个` : '',
    abortedReason ? `• 熔断原因：${abortedReason}` : '',
    quotaLine,
  ].filter(Boolean).join('\n');

  log(report.replace(/\n/g, ' | '));
  if (!args.silent) await sendOwnerTelegram(report);
}

main().catch(async (err) => {
  const msg = `🚨 【QQ群文件清理脚本异常】\n${(err && err.stack) || err}`;
  log(msg);
  await sendOwnerTelegram(msg.slice(0, 1200)).catch(() => {});
  process.exit(1);
});
