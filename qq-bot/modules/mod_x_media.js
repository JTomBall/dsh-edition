'use strict';

/**
 * X / Twitter Media Downloader & <6MB GIF Studio Module for Sandboxed QQ Bot
 * --------------------------------------------------------------------------
 * Flow 1 (GIF):  Command -> Download MP4 -> Ask transparent vs original bg -> Convert <6MB GIF -> Send raw .gif directly to QQ
 * Flow 2 (MP4):  Command -> Download MP4 -> Send MP4 video directly to QQ (fallback to group file upload if needed)
 *
 * Writes media into `~/qq-bot-stack/llbot_config/shared_media/` which is mounted inside
 * `qq-llbot` Docker container at `/app/llbot/data/shared_media/` for zero-overhead transfer.
 */

const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const tools = require('../public_tools');

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const MAX_DOWNLOAD_BYTES = 45 * 1024 * 1024; // 45 MB safety cap
const MAX_GIF_BYTES = 6 * 1024 * 1024;       // strict < 6 MB rule
const PENDING_TTL_MS = 5 * 60 * 1000;
const TWEET_CACHE_TTL_MS = 15 * 60 * 1000;

function createXMediaHandler({
  stackDir,
  callOneBot,
  sendQqGroup,
  sendQqPrivate,
  routeToTelegramReview,
  checkHardBlock,
  checkNsfwReview,
  createTaskWatchdog = null,
  ctxStore = null,
  log,
}) {
  const sharedHostDir = path.join(stackDir, 'llbot_config', 'shared_media');
  const sharedContainerDir = '/app/llbot/data/shared_media';
  const pythonBin = path.join(stackDir, 'media-venv', 'bin', 'python3');
  const ffmpegBin = '/Users/jtomball/.local/bin/ffmpeg';
  const workerScript = path.join(__dirname, 'gif_worker.py');

  try { fs.mkdirSync(sharedHostDir, { recursive: true }); } catch {}

  const lastTweetByBucket = new Map(); // bucketKey -> { tw, at }
  const pendingGifJobs = new Map();    // `${bucketKey}:${userQq}` -> { mp4Path, mp4Name, mp4Bytes, tw, isGroup, groupId, senderQq, senderName, createdAt }

  function cleanupOldSharedFiles() {
    try {
      const now = Date.now();
      for (const name of fs.readdirSync(sharedHostDir)) {
        const fp = path.join(sharedHostDir, name);
        try {
          const st = fs.statSync(fp);
          if (now - st.mtimeMs > 20 * 60 * 1000) fs.unlinkSync(fp);
        } catch {}
      }
      for (const [k, job] of pendingGifJobs.entries()) {
        if (now - job.createdAt > PENDING_TTL_MS) pendingGifJobs.delete(k);
      }
    } catch {}
  }
  const cleanupTimer = setInterval(cleanupOldSharedFiles, 5 * 60 * 1000);
  if (cleanupTimer && typeof cleanupTimer.unref === 'function') cleanupTimer.unref();

  function rememberTweet(bucketKey, tw) {
    if (!bucketKey || !tw || !tw.url) return;
    lastTweetByBucket.set(bucketKey, { tw, at: Date.now() });
  }

  function getRecentTweet(bucketKey) {
    const rec = lastTweetByBucket.get(bucketKey);
    if (!rec) return null;
    if (Date.now() - rec.at > TWEET_CACHE_TTL_MS) {
      lastTweetByBucket.delete(bucketKey);
      return null;
    }
    return rec.tw;
  }

  function isGifCommand(text) {
    const t = String(text || '').trim();
    return /(?:做成|转成|转为|弄成|导出|变成|整成|搞成|发个|来个|搞个|给我|要|做|转|弄|传|提取|下载|保存|存个|扒|全扒|全下|都要|全要).{0,16}(?:gif|动图|表情包)/i.test(t)
      || /(?:gif|动图|表情包).{0,16}(?:弄下来|下下来|扒下来|扒出来|下载|传到群|发群里|发出来|扣底|透明|给我|来一个|要这个|都下|全下|都要|全要)/i.test(t)
      || /^(?:https?:\/\/\S+\s*)?(?:这个|刚才那个|那条|它的|全部|全都|剩下(?:的)?|后[一二两三四五六七八九1-9]个|前[一二两三四五六七八九1-9]个|最后(?:一|1)?个|第?[一二两三四五六七八九1-9](?:[个张]?[-~～到至、,，和跟与\s]+第?[一二两三四五六七八九1-9])*[个张]?|[Pp][1-9](?:[-~\s]+[Pp]?[1-9])*)(?:的)?(?:gif|动图)(?:发一下|发我|来一个|要一下|弄下来|扒下来|都要)?$/i.test(t);
  }

  function isMp4Command(text) {
    const t = String(text || '').trim();
    if (isGifCommand(t)) return false;
    return /(?:下载|下个|弄下来|扒下来|扒出来|发群里|传群里|传到群|保存|提取|给我|来个|要).{0,16}(?:mp4|视频|原视频|录像)/i.test(t)
      || /(?:mp4|视频|原视频).{0,16}(?:下载|下下来|弄下来|扒下来|发群里|传到群|发出来|给我|来一个)/i.test(t)
      || /^(?:下|下载|要这个|保存)?\s*(?:mp4|原?视频)$/i.test(t);
  }

  // Fuzzy command when user wants the media from a recent/quoted X tweet without specifying GIF vs MP4
  function isFuzzyMediaCommand(text) {
    const t = String(text || '').trim();
    if (isGifCommand(t) || isMp4Command(t)) return false;
    return /^(?:帮我|给我|麻烦)?(?:把)?(?:这个|刚才那个|上面那个|这条|全部|全都|后[一二两三四五六七八九1-9]个|前[一二两三四五六七八九1-9]个)?(?:素材|媒体|它)?(?:弄下来|下下来|下载一下|下载|存下来|存一下|发群里|发出来|扒下来|扒出来|要这个)(?:吧|呗|一下|呀|吗|？|\?)?$/i.test(t);
  }

  function isMediaCommand(text) {
    return isGifCommand(text) || isMp4Command(text) || isFuzzyMediaCommand(text);
  }

  // Parse 1-based media indices — supports single ("第2个", "P3", "最后一个") AND multi/batch/range
  // ("后三个", "前两个", "全部", "除了第1个", "2-4", "第2、3、4个", "P2 P3 P4")
  function parseRequestedMediaIndices(text, total) {
    const maxN = Math.max(1, Number(total) || 1);
    const zhMap = { 一: 1, 二: 2, 两: 2, 俩: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
    const toNum = (v) => zhMap[String(v || '').trim()] || Number(v) || 0;

    let s = String(text || '')
      .replace(/https?:\/\/\S+/gi, ' ')
      .replace(/\d+(?:\.\d+)?\s*(?:mb|kb|gb|fps|px)/gi, ' ');

    // Collect explicitly negated indices ("不要P1", "除了第1个", "去掉第一个")
    const excluded = new Set();
    const negRe = /(?:不要|别要|跳过|除了|去掉|不是)\s*(?:[Pp]\s*([1-9])|第\s*([一二两三四五六七八九1-9])\s*[个张幅段条图]?|图\s*([一二两三四五六七八九1-9])|([一二两三四五六七八九1-9])\s*[个张幅段条图])/gi;
    let nm;
    while ((nm = negRe.exec(s)) !== null) {
      const idx = toNum(nm[1] || nm[2] || nm[3] || nm[4]);
      if (idx >= 1 && idx <= maxN) excluded.add(idx);
    }
    const cleanPos = s.replace(negRe, ' ');

    const picked = new Set();
    let explicit = false;

    // 1. "后三个" / "后面3个" / "最后两个" / "倒数3个"
    const tailM = cleanPos.match(/(?:后面?|最后|倒数)\s*([一二两俩三四五六七八九1-9])\s*(?:个|张|幅|段|条|图|份)?/);
    if (tailM) {
      const count = toNum(tailM[1]);
      if (count >= 1) {
        explicit = true;
        const start = Math.max(1, maxN - count + 1);
        for (let i = start; i <= maxN; i++) picked.add(i);
      }
    } else if (/最后(?:一|1)?[个张幅段条图]?/.test(cleanPos)) {
      explicit = true;
      picked.add(maxN);
    }

    // 2. "前两个" / "前面3个" / "头两个"
    const headM = cleanPos.match(/(?:前面?|头)\s*([一二两俩三四五六七八九1-9])\s*(?:个|张|幅|段|条|图|份)?/);
    if (headM) {
      const count = toNum(headM[1]);
      if (count >= 1) {
        explicit = true;
        for (let i = 1; i <= Math.min(maxN, count); i++) picked.add(i);
      }
    }

    // 3. "全部" / "全都" / "全要" / "这些" / "这几个" / "这一套" / "整套" / "四个都"
    if (/(?:全部|全都|全要|全下|全扒|都要|所有|全弄|全都弄|都弄|这些|这几个|这几张|这几条|这几段|这一套|这套|整套|一整套|这一组|这组|这批|那些|那几个|都转|都发|全转|全发|[一二两三四五六七八九1-9]\s*(?:个|张|条|段|图)\s*都)/i.test(cleanPos)) {
      explicit = true;
      for (let i = 1; i <= maxN; i++) picked.add(i);
    }

    // 4. Ranges: "2-4", "2~4", "第2到第4个", "P2-P4", "二到四"
    const rangeRe = /(?:第|[Pp]|图)?\s*([一二两三四五六七八九1-9])\s*(?:个|张|幅|段|条|图)?\s*(?:-|~|～|到|至)\s*(?:第|[Pp]|图)?\s*([一二两三四五六七八九1-9])/g;
    let rm;
    while ((rm = rangeRe.exec(cleanPos)) !== null) {
      const a = toNum(rm[1]);
      const b = toNum(rm[2]);
      if (a >= 1 && b >= 1) {
        explicit = true;
        const lo = Math.min(a, b);
        const hi = Math.max(a, b);
        for (let i = lo; i <= hi; i++) picked.add(i);
      }
    }

    // 5. Explicit list like "第2、3、4个" or "P2 P3 P4" or "第1和第3个" or "2,3,4"
    const listGroupRe = /(?:第|[Pp]|图)?\s*([一二两三四五六七八九1-9](?:\s*[、,，和跟与\s]\s*(?:第|[Pp]|图)?\s*[一二两三四五六七八九1-9])+)\s*(?:个|张|幅|段|条|图)?/g;
    let lm;
    while ((lm = listGroupRe.exec(cleanPos)) !== null) {
      const nums = lm[1].match(/[一二两三四五六七八九1-9]/g) || [];
      if (nums.length >= 2) {
        explicit = true;
        for (const n of nums) {
          const v = toNum(n);
          if (v >= 1) picked.add(v);
        }
      }
    }

    // 6. Individual explicit markers ("第2个", "P3", "图2", "视频3")
    const singleRe = /(?:第\s*([一二两三四五六七八九1-9])\s*(?:个|张|幅|段|条|图|份)?|[Pp]\s*([1-9])|(?:图|视频|动图)\s*([一二两三四五六七八九1-9]))/g;
    let sm;
    while ((sm = singleRe.exec(cleanPos)) !== null) {
      const v = toNum(sm[1] || sm[2] || sm[3]);
      if (v >= 1) {
        explicit = true;
        picked.add(v);
      }
    }

    // 7. Exclusion-only ("除了第1个" / "不要P1") or "剩下的" / "后面几个"
    if (!explicit && excluded.size > 0) {
      explicit = true;
      for (let i = 1; i <= maxN; i++) {
        if (!excluded.has(i)) picked.add(i);
      }
    } else if (!explicit && /(?:剩下|其余|后面几个|其他几个|另外几个)/.test(cleanPos) && maxN > 1) {
      explicit = true;
      for (let i = 2; i <= maxN; i++) picked.add(i);
    }

    if (!explicit) {
      return { indices: [1], explicit: false, outOfRange: [] };
    }

    const valid = [];
    const outOfRange = [];
    for (const i of Array.from(picked).sort((a, b) => a - b)) {
      if (excluded.has(i)) continue;
      if (i >= 1 && i <= maxN) valid.push(i);
      else outOfRange.push(i);
    }
    return { indices: valid, explicit: true, outOfRange };
  }

  // Used on initial GIF command: ONLY match explicit background instructions (never generic "要" in "我要这个的gif"!)
  function detectExplicitTransparentInCommand(text) {
    const t = String(text || '');
    if (/(?:不要透明|不用扣|不扣|不抠|保留原底|保留背景|原底|原背景|不用去背|不要扣|不透明)/i.test(t)) {
      return 'keep';
    }
    if (/(?:扣透明|抠透明|透明底|透明背景|去背景|去底|扣底|抠底|扣图|抠图|要透明|要扣底|要抠底|做成透明|转透明)/i.test(t)) {
      return 'transparent';
    }
    return '';
  }

  // Used ONLY when answering our follow-up question "要不要扣透明底？"
  function detectTransparentFollowup(text) {
    const t = String(text || '').trim();
    if (/(?:不要|不用|不扣|不抠|保留原底|保留背景|原底|原背景|不用去背|直接转|不透明|不了|算了|否|no)/i.test(t)) {
      return 'keep';
    }
    if (/(?:扣透明|抠透明|透明底|透明背景|去背景|去底|扣底|抠底|扣图|抠图|透明|需要|是的|好呀|好的|要的|要|扣|抠|yes|ok)/i.test(t)) {
      return 'transparent';
    }
    return '';
  }

  function hasPendingChoice(bucketKey, userQq) {
    const key = `${bucketKey}:${userQq}`;
    const job = pendingGifJobs.get(key);
    if (!job) return false;
    if (Date.now() - job.createdAt > PENDING_TTL_MS) {
      pendingGifJobs.delete(key);
      return false;
    }
    return true;
  }

  async function downloadFile(url, destPath) {
    const res = await fetch(url, {
      headers: { 'User-Agent': UA, Referer: 'https://x.com/' },
      signal: AbortSignal.timeout(30000),
    });
    if (!res.ok) throw new Error(`download-http-${res.status}`);
    const cl = Number(res.headers.get('content-length') || 0);
    if (cl > MAX_DOWNLOAD_BYTES) throw new Error(`视频太大（${(cl / 1024 / 1024).toFixed(1)}MB），超过 45MB 上限`);
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > MAX_DOWNLOAD_BYTES) throw new Error(`视频太大（${(buf.length / 1024 / 1024).toFixed(1)}MB），超过 45MB 上限`);
    fs.writeFileSync(destPath, buf);
    return buf.length;
  }

  function runGifWorker({ mp4Path, gifPath, mode, maxMb = '2.4' }) {
    return new Promise((resolve) => {
      execFile(
        pythonBin,
        [workerScript, '--input', mp4Path, '--output', gifPath, '--mode', mode, '--max-mb', String(maxMb), '--ffmpeg', ffmpegBin],
        { timeout: 120000, maxBuffer: 2 * 1024 * 1024 },
        (err, stdout, stderr) => {
          const line = String(stdout || '').trim().split(/\r?\n/).pop() || '';
          try {
            const parsed = JSON.parse(line);
            return resolve(parsed);
          } catch {}
          resolve({
            ok: false,
            error: (err && err.message) || String(stderr || '').slice(0, 160) || 'GIF 转换异常',
          });
        },
      );
    });
  }

  async function sendMediaToQq({ isGroup, groupId, senderQq, type, fileName, caption }) {
    const containerFile = `file://${sharedContainerDir}/${fileName}`;
    const hostFile = path.join(sharedHostDir, fileName);
    let sent = false;

    if (type === 'gif') {
      // Primary: container shared file path (zero base64 overhead)
      const r1 = await callOneBot(isGroup ? 'send_group_msg' : 'send_private_msg', {
        ...(isGroup ? { group_id: Number(groupId) } : { user_id: Number(senderQq) }),
        message: [{ type: 'image', data: { file: containerFile } }],
      });
      if (r1 && r1.retcode === 0) {
        sent = true;
      } else {
        const errText = String((r1 && (r1.message || r1.wording)) || '');
        const isTimeout = /timeout|aborted/i.test(errText);
        // Never resend a huge base64 duplicate on timeout (llbot is usually still finishing the QQ upload!)
        if (isTimeout) {
          return 'timeout';
        }
        if (fs.existsSync(hostFile)) {
          const b64 = fs.readFileSync(hostFile).toString('base64');
          const r2 = await callOneBot(isGroup ? 'send_group_msg' : 'send_private_msg', {
            ...(isGroup ? { group_id: Number(groupId) } : { user_id: Number(senderQq) }),
            message: [{ type: 'image', data: { file: `base64://${b64}` } }],
          });
          sent = Boolean(r2 && r2.retcode === 0);
        }
      }
      if (sent && caption) {
        if (isGroup) await sendQqGroup(groupId, caption);
        else await sendQqPrivate(senderQq, caption);
      }
      return sent;
    }

    if (type === 'mp4') {
      // Try native QQ video message first
      const r1 = await callOneBot(isGroup ? 'send_group_msg' : 'send_private_msg', {
        ...(isGroup ? { group_id: Number(groupId) } : { user_id: Number(senderQq) }),
        message: [{ type: 'video', data: { file: containerFile } }],
      });
      if (r1 && r1.retcode === 0) {
        sent = true;
      } else {
        // Fallback: upload as group/private file so user always gets the MP4
        const r2 = await callOneBot(isGroup ? 'upload_group_file' : 'upload_private_file', {
          ...(isGroup ? { group_id: Number(groupId) } : { user_id: Number(senderQq) }),
          file: `${sharedContainerDir}/${fileName}`,
          name: fileName,
        });
        sent = Boolean(r2 && r2.retcode === 0);
      }
      if (sent && caption) {
        if (isGroup) await sendQqGroup(groupId, caption);
        else await sendQqPrivate(senderQq, caption);
      }
      return sent;
    }

    return false;
  }

  function formatItemsLabel(items, mediaTotal) {
    if (!items || !items.length) return '';
    if (items.length === 1) {
      return mediaTotal > 1 ? `（第 ${items[0].mediaIndex}/${mediaTotal} 个）` : '';
    }
    const idxList = items.map((x) => x.mediaIndex).join('、');
    return `（第 ${idxList} 个，共选 ${items.length}/${mediaTotal} 个）`;
  }

  async function finalizeSingleGifItem(job, item, mode, watchdog = null) {
    const gifName = `x_${job.tw.id}_p${item.mediaIndex}_${mode}_${Date.now()}.gif`;
    const gifPath = path.join(sharedHostDir, gifName);
    const modeLabel = mode === 'transparent' ? '透明底' : '原背景';
    const idxShort = job.mediaTotal > 1 ? `第 ${item.mediaIndex}/${job.mediaTotal} 个` : '这张';
    const notifyHere = (txt) => (job.isGroup ? sendQqGroup(job.groupId, txt) : sendQqPrivate(job.senderQq, txt));
    if (log) log(`converting gif (${modeLabel}) [${item.mediaIndex}/${job.mediaTotal}] from ${item.mp4Name}...`);
    if (watchdog) watchdog.tick(`压图 ${idxShort}（${modeLabel}）`);

    let conv = null;
    conv = await runGifWorker({ mp4Path: item.mp4Path, gifPath, mode, maxMb: '2.4' });
    if (!conv || !conv.ok || !fs.existsSync(gifPath)) {
      if (watchdog) watchdog.setStage(`二次压图 ${idxShort}（5.85MB档）`);
      // Fallback cap up to 5.85MB only if video is too long to fit under 2.4MB
      conv = await runGifWorker({ mp4Path: item.mp4Path, gifPath, mode, maxMb: '5.85' });
    }
    if (!conv || !conv.ok || !fs.existsSync(gifPath)) {
      const errMsg = `唔，第 ${item.mediaIndex} 个转${modeLabel} GIF 失败了：${(conv && conv.error) || '未知错误'}`;
      await notifyHere(errMsg);
      return false;
    }

    const finalBytes = fs.statSync(gifPath).size;
    if (finalBytes >= MAX_GIF_BYTES) {
      try { fs.unlinkSync(gifPath); } catch {}
      const overMsg = `⚠️ 第 ${item.mediaIndex} 个转换后体积为 ${(finalBytes / 1024 / 1024).toFixed(2)} MB，仍超过 6MB 限制，已按规矩拦截未${job.isGroup ? '发进群' : '发出'}～`;
      await notifyHere(overMsg);
      return false;
    }

    if (watchdog) watchdog.tick(`上传 ${idxShort}（${conv.sizeMB} MB）`);
    if (finalBytes >= 1.5 * 1024 * 1024) {
      await notifyHere(`📦 ${idxShort}动图体积偏大（${conv.sizeMB} MB），正在跨海上传施工中，大概十几到几十秒，没卡住别急哦～`);
    }

    const idxTag = job.mediaTotal > 1 ? `（第 ${item.mediaIndex}/${job.mediaTotal} 个）` : '';
    const caption = `✨ ${modeLabel} GIF${idxTag} 做好直接发出来啦！${conv.width}×${conv.height}｜${conv.frames} 帧｜${conv.sizeMB} MB（< 6MB，纯 .gif 直传）`;
    const ok = await sendMediaToQq({
      isGroup: job.isGroup,
      groupId: job.groupId,
      senderQq: job.senderQq,
      type: 'gif',
      fileName: gifName,
      caption,
    });
    if (ok === 'timeout') {
      const slowMsg = `⏳ ${idxShort} GIF（${conv.sizeMB} MB）仍在跨海上传施工中（稍慢但已在发了，不会重复发），我先继续处理下一个～`;
      await notifyHere(slowMsg);
      return true;
    }
    if (!ok) {
      const failMsg = `第 ${item.mediaIndex} 个 GIF 已经压好在 6MB 内了，但 QQ 发送接口刚才抽风没传出去，稍后再试一次～`;
      await notifyHere(failMsg);
      return false;
    }
    if (watchdog) watchdog.tick(`已完成 ${idxShort}`);
    return true;
  }

  async function finalizeGifJob(job, mode, { existingCpId = '', preDoneIndices = [] } = {}) {
    const list = Array.isArray(job.items) && job.items.length
      ? job.items
      : [{ mp4Path: job.mp4Path, mp4Name: job.mp4Name, mp4Bytes: job.mp4Bytes, mediaIndex: job.mediaIndex || 1 }];
    const bucketKey = job.isGroup ? `g:${job.groupId}` : `u:${job.senderQq}`;
    const doneSet = new Set(preDoneIndices);
    const allIndices = list.map((x) => x.mediaIndex);
    const cp = ctxStore && typeof ctxStore.startCheckpoint === 'function'
      ? ctxStore.startCheckpoint({
          id: existingCpId || undefined,
          kind: 'x_gif_batch',
          bucketKey,
          isGroup: job.isGroup,
          groupId: job.groupId,
          senderQq: job.senderQq,
          senderName: job.senderName,
          label: `X 动图批量转 GIF（@${(job.tw && job.tw.screenName) || 'x'}，共 ${list.length} 个）`,
          payload: {
            mode,
            mediaTotal: job.mediaTotal || list.length,
            tw: job.tw ? { id: job.tw.id, screenName: job.tw.screenName, url: job.tw.url } : {},
            items: list.map((it) => ({
              mp4Path: it.mp4Path,
              mp4Name: it.mp4Name,
              mp4Bytes: it.mp4Bytes,
              mediaIndex: it.mediaIndex,
              sourceUrl: it.sourceUrl || '',
            })),
          },
          doneIndices: [...doneSet],
          remainingIndices: allIndices.filter((idx) => !doneSet.has(idx)),
        })
      : null;

    const watchdog = typeof createTaskWatchdog === 'function'
      ? createTaskWatchdog({
          taskName: `X 动图批量转 GIF（共 ${list.length} 个）`,
          isGroup: job.isGroup,
          groupId: job.groupId,
          senderQq: job.senderQq,
          senderName: job.senderName,
          initialStage: `准备处理第 1/${list.length} 个`,
        })
      : null;
    let okCount = doneSet.size;
    try {
      for (let i = 0; i < list.length; i++) {
        const it = list[i];
        if (doneSet.has(it.mediaIndex)) continue;
        // Re-download MP4 if temp file was cleaned up before resume
        if ((!it.mp4Path || !fs.existsSync(it.mp4Path)) && it.sourceUrl) {
          const mp4Name = it.mp4Name || `x_${(job.tw && job.tw.id) || 'resume'}_p${it.mediaIndex}_${Date.now()}.mp4`;
          it.mp4Path = path.join(sharedHostDir, mp4Name);
          it.mp4Name = mp4Name;
          it.mp4Bytes = await downloadFile(it.sourceUrl, it.mp4Path);
        }
        const sent = await finalizeSingleGifItem(job, it, mode, watchdog);
        if (sent) {
          okCount++;
          doneSet.add(it.mediaIndex);
          if (cp && ctxStore) {
            ctxStore.updateCheckpoint(cp.id, {
              doneIndices: [...doneSet],
              remainingIndices: allIndices.filter((idx) => !doneSet.has(idx)),
            });
          }
        }
        if (i < list.length - 1) {
          await new Promise((r) => setTimeout(r, 700));
        }
      }
      if (cp && ctxStore) {
        const rem = allIndices.filter((idx) => !doneSet.has(idx));
        ctxStore.finishCheckpoint(cp.id, rem.length ? 'partial' : 'done', {
          doneIndices: [...doneSet],
          remainingIndices: rem,
        });
      }
      if (list.length > 1) {
        const doneMsg = `✅ 批量转换完成：已成功发出 ${okCount}/${list.length} 个 GIF${okCount < list.length ? '（失败项见上方提示）' : '，全部搞定！'}`;
        if (job.isGroup) await sendQqGroup(job.groupId, doneMsg);
        else await sendQqPrivate(job.senderQq, doneMsg);
      }
    } catch (err) {
      if (watchdog) await watchdog.fail(err);
      else throw err;
    } finally {
      if (watchdog) watchdog.stop();
    }
  }

  async function resumeCheckpoint(cp) {
    if (!cp || cp.kind !== 'x_gif_batch' || !cp.payload || !Array.isArray(cp.payload.items)) return false;
    const job = {
      items: cp.payload.items,
      tw: cp.payload.tw || { id: 'resume', screenName: 'x', url: '' },
      mediaTotal: cp.payload.mediaTotal || cp.payload.items.length,
      isGroup: Boolean(cp.isGroup),
      groupId: cp.groupId || '',
      senderQq: cp.senderQq || '',
      senderName: cp.senderName || '',
    };
    await finalizeGifJob(job, cp.payload.mode || 'keep', {
      existingCpId: cp.id,
      preDoneIndices: Array.isArray(cp.doneIndices) ? cp.doneIndices : [],
    });
    return true;
  }

  async function sendMp4Job(job, multiTip = '') {
    const list = Array.isArray(job.items) && job.items.length
      ? job.items
      : [{ mp4Path: job.mp4Path, mp4Name: job.mp4Name, mp4Bytes: job.mp4Bytes, mediaIndex: job.mediaIndex || 1 }];
    const watchdog = typeof createTaskWatchdog === 'function'
      ? createTaskWatchdog({
          taskName: `X 原视频发送（共 ${list.length} 个）`,
          isGroup: job.isGroup,
          groupId: job.groupId,
          senderQq: job.senderQq,
          senderName: job.senderName,
          initialStage: `上传第 1/${list.length} 个原视频`,
        })
      : null;
    let okCount = 0;
    try {
      for (let i = 0; i < list.length; i++) {
        const item = list[i];
        if (watchdog) watchdog.tick(`上传第 ${item.mediaIndex}/${job.mediaTotal} 个原视频`);
        const sizeStr = item.mp4Bytes >= 1024 * 1024
          ? `${(item.mp4Bytes / 1024 / 1024).toFixed(2)} MB`
          : `${Math.round(item.mp4Bytes / 1024)} KB`;
        const idxTag = job.mediaTotal > 1 ? `（第 ${item.mediaIndex}/${job.mediaTotal} 个）` : '';
        const ok = await sendMediaToQq({
          isGroup: job.isGroup,
          groupId: job.groupId,
          senderQq: job.senderQq,
          type: 'mp4',
          fileName: item.mp4Name,
          caption: `🎬 X 原视频${idxTag}发出来啦（@${job.tw.screenName}｜${sizeStr}）${i === list.length - 1 && multiTip ? multiTip : ''}`,
        });
        if (ok) okCount++;
        else {
          const failMsg = `第 ${item.mediaIndex} 个 MP4 已下载好（${sizeStr}），但 QQ 传视频失败了，稍后再试一次～`;
          if (job.isGroup) await sendQqGroup(job.groupId, failMsg, { atUserId: job.senderQq });
          else await sendQqPrivate(job.senderQq, failMsg);
        }
        if (i < list.length - 1) await new Promise((r) => setTimeout(r, 700));
      }
      if (list.length > 1) {
        const doneMsg = `✅ 批量原视频发送完毕：成功 ${okCount}/${list.length} 个～`;
        if (job.isGroup) await sendQqGroup(job.groupId, doneMsg);
        else await sendQqPrivate(job.senderQq, doneMsg);
      }
    } catch (err) {
      if (watchdog) await watchdog.fail(err);
      else throw err;
    } finally {
      if (watchdog) watchdog.stop();
    }
  }

  async function handlePendingChoice({ bucketKey, isGroup, groupId, senderQq, cleanText }) {
    const key = `${bucketKey}:${senderQq}`;
    const job = pendingGifJobs.get(key);
    if (!job) return false;
    const t = String(cleanText || '').trim();
    const batchCount = Array.isArray(job.items) ? job.items.length : 1;
    const batchWord = batchCount > 1 ? `这 ${batchCount} 个` : '';

    // Branch A: Pending fuzzy format choice (1=GIF vs 2=MP4)
    if (job.stage === 'format') {
      const chooseGif = /^(?:1|①|gif|动图|转gif|做成gif|要gif|透明底|扣透明底|原底|不用扣)/i.test(t) || /gif|动图|透明|扣底/i.test(t);
      const chooseMp4 = /^(?:2|②|mp4|视频|原视频|下mp4|要视频)/i.test(t) || /mp4|原视频|发视频/i.test(t);
      if (!chooseGif && !chooseMp4) return false;
      pendingGifJobs.delete(key);

      if (chooseMp4) {
        const startMp4 = `收到，这就把${batchWord || '原'}视频依次发出来～`;
        if (isGroup) await sendQqGroup(groupId, startMp4, { atUserId: senderQq });
        else await sendQqPrivate(senderQq, startMp4);
        await sendMp4Job(job);
        return true;
      }

      // Chose GIF: check if they explicitly specified transparent/keep in the same reply
      const pref = detectExplicitTransparentInCommand(t);
      if (pref) {
        const targetLabel = batchWord || '这张';
        const seqWord = batchCount > 1 ? '依次' : '';
        const note = pref === 'transparent'
          ? `好嘞，狐狸娘把${targetLabel}抠透明底压到 6MB 内，稍等${seqWord}直接发 GIF！`
          : `收到，保留原背景把${targetLabel}压到 6MB 内，马上${seqWord}发 GIF！`;
        if (isGroup) await sendQqGroup(groupId, note, { atUserId: senderQq });
        else await sendQqPrivate(senderQq, note);
        await finalizeGifJob(job, pref);
        return true;
      }
      job.stage = 'transparent';
      job.createdAt = Date.now();
      pendingGifJobs.set(key, job);
      const askTrans = `收到要做${batchWord} GIF～那要不要顺手【扣透明底】呢？直接回「扣透明底」或「原底 / 不用扣」${isGroup ? '（不用再 @ 我）' : ''}～`;
      if (isGroup) await sendQqGroup(groupId, askTrans, { atUserId: senderQq });
      else await sendQqPrivate(senderQq, askTrans);
      return true;
    }

    // Branch B: Pending transparent-vs-keep choice for GIF
    const pref = detectTransparentFollowup(t);
    if (!pref) return false; // Not answering our transparent/keep prompt, let normal flow handle
    pendingGifJobs.delete(key);

    const targetLabel = batchWord || '这张';
    const seqWord = batchCount > 1 ? '依次' : '';
    const startNote = pref === 'transparent'
      ? `好嘞，狐狸娘上场把${targetLabel}抠透明底并压到 6MB 以内，稍等${seqWord}发 GIF！`
      : `收到，保留原画质背景把${targetLabel}压到 6MB 以内，马上${seqWord}发 GIF！`;
    if (isGroup) await sendQqGroup(groupId, startNote, { atUserId: senderQq });
    else await sendQqPrivate(senderQq, startNote);

    await finalizeGifJob(job, pref);
    return true;
  }

  async function handleMediaRequest({ bucketKey, isGroup, groupId, senderQq, senderName, cleanText, rawText, quotedText, quotedJsonCardText }) {
    const wantGif = isGifCommand(cleanText);
    const wantMp4 = isMp4Command(cleanText);
    const wantFuzzy = isFuzzyMediaCommand(cleanText);
    if (!wantGif && !wantMp4 && !wantFuzzy) return false;

    const searchBlob = `${rawText || ''} ${cleanText || ''} ${quotedText || ''} ${quotedJsonCardText || ''}`;
    let tw = null;
    const xHit = tools.extractXStatus(searchBlob);
    if (xHit) {
      tw = await tools.resolveXLink(searchBlob, groupId || senderQq, { skipDedup: true });
    } else {
      tw = getRecentTweet(bucketKey);
    }

    if (!tw || !tw.ok) {
      const msg = '没找到要下载的 X(Twitter) 链接呀～请带上 X 推文链接，或者直接「引用」那条推文消息再喊我！';
      if (isGroup) await sendQqGroup(groupId, msg);
      else await sendQqPrivate(senderQq, msg);
      return true;
    }

    rememberTweet(bucketKey, tw);

    // Hard safety & NSFW gate before downloading/posting media to QQ group!
    const hard = checkHardBlock(tw.rawText || '');
    if (hard.blocked) {
      const msg = '这条推文触发安全红线，咱们不往群里搬运哈～';
      if (isGroup) await sendQqGroup(groupId, msg);
      else await sendQqPrivate(senderQq, msg);
      return true;
    }
    const nsfw = checkNsfwReview(tw.rawText || '', { possiblySensitive: tw.possiblySensitive });
    if (isGroup && nsfw.needsReview) {
      await routeToTelegramReview({
        groupId,
        requesterQq: senderQq,
        requesterName: senderName,
        sourceType: wantGif ? 'x_gif_request' : 'x_mp4_request',
        reason: nsfw.reason,
        originalPrompt: cleanText,
        fullText: `请求下载 X 媒体（@${tw.screenName}）：${tw.url}\n${tw.rawText || ''}`,
        textOnlyFallback: `该 X 媒体带敏感标记，已交老板审核：${tw.url}`,
        imageUrl: tw.imageUrl || '',
      });
      await sendQqGroup(groupId, '这条 X 媒体带敏感/擦边标记，怕封号我先发给老板 Telegram 审核啦～');
      return true;
    }

    const videoList = Array.isArray(tw.videoItems) && tw.videoItems.length
      ? tw.videoItems
      : (tw.videoUrl ? [{ index: 1, url: tw.videoUrl, width: tw.videoWidth || 0, height: tw.videoHeight || 0 }] : []);

    if (!videoList.length) {
      const msg = '这条 X 推文里没找到可下载的视频或动图（可能是纯文字或静态图哦）～';
      if (isGroup) await sendQqGroup(groupId, msg);
      else await sendQqPrivate(senderQq, msg);
      return true;
    }

    const mediaTotal = videoList.length;
    const sel = parseRequestedMediaIndices(cleanText, mediaTotal);
    if (!sel.indices.length) {
      const msg = `这条推文里一共只有 ${mediaTotal} 个可下载的动图/视频哦，没匹配到你指定的序号（${sel.outOfRange.join('、') || '超出范围'}）～可以说「第 1 个」到「第 ${mediaTotal} 个」，或「全部 / 后三个 / 2-4」。`;
      if (isGroup) await sendQqGroup(groupId, msg);
      else await sendQqPrivate(senderQq, msg);
      return true;
    }

    const multiTip = mediaTotal > 1 && !sel.explicit
      ? `（推文共 ${mediaTotal} 个动图/视频，默认取第 1 个；要多个可直接说「全部 / 后三个 / P2-P4」）`
      : '';

    const dlWatchdog = typeof createTaskWatchdog === 'function'
      ? createTaskWatchdog({
          taskName: `下载 X 原素材（共 ${sel.indices.length} 个）`,
          isGroup,
          groupId,
          senderQq,
          senderName,
          initialStage: `下载第 ${sel.indices[0]}/${mediaTotal} 个`,
        })
      : null;
    const downloadedItems = [];
    const failedIndices = [];
    try {
      for (const chosenIdx of sel.indices) {
        if (dlWatchdog) dlWatchdog.tick(`下载第 ${chosenIdx}/${mediaTotal} 个原视频`);
        const chosenVideo = videoList[chosenIdx - 1];
        const mp4Name = `x_${tw.id}_p${chosenIdx}_${Date.now()}.mp4`;
        const mp4Path = path.join(sharedHostDir, mp4Name);
        try {
          const mp4Bytes = await downloadFile(chosenVideo.url, mp4Path);
          downloadedItems.push({
            mp4Path,
            mp4Name,
            mp4Bytes,
            mediaIndex: chosenIdx,
            sourceUrl: chosenVideo.url,
            width: chosenVideo.width || 0,
            height: chosenVideo.height || 0,
          });
        } catch (e) {
          failedIndices.push(`${chosenIdx}(${(e && e.message) || '超时'})`);
        }
      }
    } finally {
      if (dlWatchdog) dlWatchdog.stop();
    }

    if (!downloadedItems.length) {
      const errMsg = `下载 X 原视频失败了：${failedIndices.join('、') || '网络超时'}，稍后再试一次～`;
      if (isGroup) await sendQqGroup(groupId, errMsg);
      else await sendQqPrivate(senderQq, errMsg);
      return true;
    }

    const totalBytes = downloadedItems.reduce((acc, it) => acc + it.mp4Bytes, 0);
    const totalSizeStr = totalBytes >= 1024 * 1024
      ? `${(totalBytes / 1024 / 1024).toFixed(2)} MB`
      : `${Math.round(totalBytes / 1024)} KB`;
    const idxTag = formatItemsLabel(downloadedItems, mediaTotal);
    const failNote = failedIndices.length ? `\n（注：第 ${failedIndices.join('、')} 个下载失败已跳过）` : '';

    const baseJob = {
      items: downloadedItems,
      mp4Path: downloadedItems[0].mp4Path,
      mp4Name: downloadedItems[0].mp4Name,
      mp4Bytes: downloadedItems[0].mp4Bytes,
      mediaIndex: downloadedItems[0].mediaIndex,
      tw,
      mediaTotal,
      isGroup,
      groupId,
      senderQq,
      senderName,
      createdAt: Date.now(),
    };

    // Flow 2: Direct MP4 upload to QQ group / DM
    if (wantMp4) {
      await sendMp4Job(baseJob, multiTip);
      return true;
    }

    // Flow 0: Fuzzy media request -> download MP4(s) first, then ask branch (GIF vs MP4)!
    if (wantFuzzy) {
      const job = { ...baseJob, stage: 'format' };
      pendingGifJobs.set(`${bucketKey}:${senderQq}`, job);
      const askBranch = `原素材${idxTag}下好啦（共 ${totalSizeStr}）！${failNote}${multiTip ? `\n${multiTip}` : ''}\n你要哪条分支呀？直接回序号或关键词${isGroup ? '（不用再 @ 我）' : ''}：\n1️⃣ 转成 <6MB 纯 GIF（可选扣透明底）\n2️⃣ 直接把原视频 MP4 ${isGroup ? '发到群里' : '发给你'}`;
      if (isGroup) await sendQqGroup(groupId, askBranch, { atUserId: senderQq });
      else await sendQqPrivate(senderQq, askBranch);
      return true;
    }

    // Flow 1: GIF workflow -> check if user already stated transparent vs keep, otherwise ask!
    const job = { ...baseJob, stage: 'transparent' };
    const pref = detectExplicitTransparentInCommand(cleanText);
    if (pref) {
      const startNote = pref === 'transparent'
        ? `好嘞，${idxTag}下好啦，狐狸娘开始抠透明底并压到 6MB 内依次发 GIF！`
        : `收到，${idxTag}下好啦，保留原背景压到 6MB 内马上依次发 GIF！`;
      if (isGroup) await sendQqGroup(groupId, startNote, { atUserId: senderQq });
      else await sendQqPrivate(senderQq, startNote);
      await finalizeGifJob(job, pref);
      return true;
    }

    pendingGifJobs.set(`${bucketKey}:${senderQq}`, job);
    const dimStr = downloadedItems.length === 1 && downloadedItems[0].width && downloadedItems[0].height
      ? `，${downloadedItems[0].width}×${downloadedItems[0].height}`
      : '';
    const askMsg = `🎬 原 MP4${idxTag} 下好啦（${totalSizeStr}${dimStr}）！${failNote}${multiTip ? `\n${multiTip}` : ''}\n要不要顺手【扣透明底】再${downloadedItems.length > 1 ? '批量' : ''}转成 6MB 以内的纯 GIF ${isGroup ? '依次发群里' : '依次发给你'}？\n直接回复「扣透明底」或「不用扣 / 原底」就行${isGroup ? '（不用再 @ 我）' : ''}～`;
    if (isGroup) await sendQqGroup(groupId, askMsg, { atUserId: senderQq });
    else await sendQqPrivate(senderQq, askMsg);
    return true;
  }

  return {
    rememberTweet,
    getRecentTweet,
    isMediaCommand,
    parseRequestedMediaIndices,
    hasPendingChoice,
    handlePendingChoice,
    handleMediaRequest,
    resumeCheckpoint,
  };
}

module.exports = { createXMediaHandler };
