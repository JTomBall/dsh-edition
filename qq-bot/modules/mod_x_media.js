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
    return /(?:做成|转成|转为|弄成|导出|变成|整成|搞成|发个|来个|搞个|给我|要|做|转|弄|传|提取|下载|保存|存个).{0,12}(?:gif|动图|表情包)/i.test(t)
      || /(?:gif|动图|表情包).{0,12}(?:弄下来|下下来|下载|传到群|发群里|发出来|扣底|透明|给我|来一个|要这个)/i.test(t)
      || /^(?:这个|刚才那个|那条|它的)?(?:的)?(?:gif|动图)(?:发一下|发我|来一个|要一下)?$/i.test(t);
  }

  function isMp4Command(text) {
    const t = String(text || '').trim();
    if (isGifCommand(t)) return false;
    return /(?:下载|下个|弄下来|扒下来|发群里|传群里|传到群|保存|提取|给我|来个|要).{0,12}(?:mp4|视频|原视频|录像)/i.test(t)
      || /(?:mp4|视频|原视频).{0,12}(?:下载|下下来|弄下来|发群里|传到群|发出来|给我|来一个)/i.test(t)
      || /^(?:下|下载|要这个|保存)?\s*(?:mp4|原?视频)$/i.test(t);
  }

  // Fuzzy command when user wants the media from a recent/quoted X tweet without specifying GIF vs MP4
  function isFuzzyMediaCommand(text) {
    const t = String(text || '').trim();
    if (isGifCommand(t) || isMp4Command(t)) return false;
    return /^(?:帮我|给我|麻烦)?(?:把)?(?:这个|刚才那个|上面那个|这条)?(?:素材|媒体|它)?(?:弄下来|下下来|下载一下|下载|存下来|存一下|发群里|发出来|扒下来|要这个)(?:吧|呗|一下|呀|吗|？|\?)?$/i.test(t);
  }

  function isMediaCommand(text) {
    return isGifCommand(text) || isMp4Command(text) || isFuzzyMediaCommand(text);
  }

  // Parse 1-based media index (e.g. "我要第一个图的gif", "不要P1 P2的动图", "第3张", "最后一个")
  function parseRequestedMediaIndex(text) {
    // Strip URLs and negated indices like "不要P1" / "除了第1个"
    let s = String(text || '')
      .replace(/https?:\/\/\S+/gi, ' ')
      .replace(/(?:不要|别要|跳过|除了|去掉|不是)\s*(?:[Pp]\s*\d+|第\s*[一二三四五六七八九两1-9]\s*[个张幅段条图]?|图\s*[一二三四五六七八九两1-9])/gi, ' ');
    if (/最后(?:一|1)?[个张幅段条图]?/.test(s)) return -1; // sentinel for last item
    const zhMap = { 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
    const m = s.match(/(?:第\s*([一二三四五六七八九两1-9])\s*(?:个|张|幅|段|条|图|份)?|[Pp]\s*([1-9])|(?:图|视频|动图)\s*([一二三四五六七八九两1-9]))/);
    if (!m) return 0; // not explicitly specified
    const raw = m[1] || m[2] || m[3] || '';
    return zhMap[raw] || Number(raw) || 0;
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

  function runGifWorker({ mp4Path, gifPath, mode }) {
    return new Promise((resolve) => {
      execFile(
        pythonBin,
        [workerScript, '--input', mp4Path, '--output', gifPath, '--mode', mode, '--max-mb', '5.85', '--ffmpeg', ffmpegBin],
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
      // Primary: container shared file path (zero base64 overhead); Fallback: base64://
      const r1 = await callOneBot(isGroup ? 'send_group_msg' : 'send_private_msg', {
        ...(isGroup ? { group_id: Number(groupId) } : { user_id: Number(senderQq) }),
        message: [{ type: 'image', data: { file: containerFile } }],
      });
      if (r1 && r1.retcode === 0) {
        sent = true;
      } else if (fs.existsSync(hostFile)) {
        const b64 = fs.readFileSync(hostFile).toString('base64');
        const r2 = await callOneBot(isGroup ? 'send_group_msg' : 'send_private_msg', {
          ...(isGroup ? { group_id: Number(groupId) } : { user_id: Number(senderQq) }),
          message: [{ type: 'image', data: { file: `base64://${b64}` } }],
        });
        sent = Boolean(r2 && r2.retcode === 0);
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

  async function finalizeGifJob(job, mode) {
    const gifName = `x_${job.tw.id}_${mode}_${Date.now()}.gif`;
    const gifPath = path.join(sharedHostDir, gifName);
    const modeLabel = mode === 'transparent' ? '透明底' : '原背景';
    if (log) log(`converting gif (${modeLabel}) from ${job.mp4Name}...`);

    const conv = await runGifWorker({ mp4Path: job.mp4Path, gifPath, mode });
    if (!conv || !conv.ok || !fs.existsSync(gifPath)) {
      const errMsg = `唔，转${modeLabel} GIF 失败了：${(conv && conv.error) || '未知错误'}`;
      if (job.isGroup) await sendQqGroup(job.groupId, errMsg);
      else await sendQqPrivate(job.senderQq, errMsg);
      return;
    }

    const finalBytes = fs.statSync(gifPath).size;
    if (finalBytes >= MAX_GIF_BYTES) {
      try { fs.unlinkSync(gifPath); } catch {}
      const overMsg = `⚠️ 转换后体积为 ${(finalBytes / 1024 / 1024).toFixed(2)} MB，仍超过 6MB 限制，已按规矩拦截未${job.isGroup ? '发进群' : '发出'}～`;
      if (job.isGroup) await sendQqGroup(job.groupId, overMsg);
      else await sendQqPrivate(job.senderQq, overMsg);
      return;
    }

    const idxTag = job.mediaTotal > 1 ? `（第 ${job.mediaIndex}/${job.mediaTotal} 个）` : '';
    const caption = `✨ ${modeLabel} GIF${idxTag} 做好直接发出来啦！${conv.width}×${conv.height}｜${conv.frames} 帧｜${conv.sizeMB} MB（< 6MB，纯 .gif 直传）`;
    const ok = await sendMediaToQq({
      isGroup: job.isGroup,
      groupId: job.groupId,
      senderQq: job.senderQq,
      type: 'gif',
      fileName: gifName,
      caption,
    });
    if (!ok) {
      const failMsg = 'GIF 已经压好在 6MB 内了，但 QQ 发送接口刚才抽风没传出去，稍后再试一次～';
      if (job.isGroup) await sendQqGroup(job.groupId, failMsg);
      else await sendQqPrivate(job.senderQq, failMsg);
    }
  }

  async function handlePendingChoice({ bucketKey, isGroup, groupId, senderQq, cleanText }) {
    const key = `${bucketKey}:${senderQq}`;
    const job = pendingGifJobs.get(key);
    if (!job) return false;
    const t = String(cleanText || '').trim();

    // Branch A: Pending fuzzy format choice (1=GIF vs 2=MP4)
    if (job.stage === 'format') {
      const chooseGif = /^(?:1|①|gif|动图|转gif|做成gif|要gif|透明底|扣透明底|原底|不用扣)/i.test(t) || /gif|动图|透明|扣底/i.test(t);
      const chooseMp4 = /^(?:2|②|mp4|视频|原视频|下mp4|要视频)/i.test(t) || /mp4|原视频|发视频/i.test(t);
      if (!chooseGif && !chooseMp4) return false;
      pendingGifJobs.delete(key);

      if (chooseMp4) {
        const sizeStr = job.mp4Bytes >= 1024 * 1024
          ? `${(job.mp4Bytes / 1024 / 1024).toFixed(2)} MB`
          : `${Math.round(job.mp4Bytes / 1024)} KB`;
        const ok = await sendMediaToQq({
          isGroup,
          groupId,
          senderQq,
          type: 'mp4',
          fileName: job.mp4Name,
          caption: `🎬 X 原视频发出来啦（@${job.tw.screenName}｜${sizeStr}）`,
        });
        if (!ok) {
          const failMsg = `MP4 已下载好（${sizeStr}），但 QQ 传视频失败了，稍后再试一次～`;
          if (isGroup) await sendQqGroup(groupId, failMsg, { atUserId: senderQq });
          else await sendQqPrivate(senderQq, failMsg);
        }
        return true;
      }

      // Chose GIF: check if they explicitly specified transparent/keep in the same reply
      const pref = detectExplicitTransparentInCommand(t);
      if (pref) {
        const note = pref === 'transparent'
          ? '好嘞，狐狸娘抠透明底压到 6MB 内，稍等几秒直接发 GIF！'
          : '收到，保留原背景压到 6MB 内，马上发 GIF！';
        if (isGroup) await sendQqGroup(groupId, note, { atUserId: senderQq });
        else await sendQqPrivate(senderQq, note);
        await finalizeGifJob(job, pref);
        return true;
      }
      job.stage = 'transparent';
      job.createdAt = Date.now();
      pendingGifJobs.set(key, job);
      const askTrans = `收到要做 GIF～那要不要顺手【扣透明底】呢？直接回「扣透明底」或「原底 / 不用扣」${isGroup ? '（不用再 @ 我）' : ''}～`;
      if (isGroup) await sendQqGroup(groupId, askTrans, { atUserId: senderQq });
      else await sendQqPrivate(senderQq, askTrans);
      return true;
    }

    // Branch B: Pending transparent-vs-keep choice for GIF
    const pref = detectTransparentFollowup(t);
    if (!pref) return false; // Not answering our transparent/keep prompt, let normal flow handle
    pendingGifJobs.delete(key);

    const startNote = pref === 'transparent'
      ? '好嘞，狐狸娘上场抠透明底并压到 6MB 以内，稍等几秒直接发 GIF！'
      : '收到，保留原画质背景压到 6MB 以内，马上直接发 GIF！';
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

    const reqIdx = parseRequestedMediaIndex(cleanText);
    let chosenIdx = 1;
    if (reqIdx === -1) {
      chosenIdx = videoList.length;
    } else if (reqIdx > 0) {
      if (reqIdx > videoList.length) {
        const msg = `这条推文里一共只有 ${videoList.length} 个可下载的动图/视频哦，没有第 ${reqIdx} 个～你可以说「第 1 个」到「第 ${videoList.length} 个」。`;
        if (isGroup) await sendQqGroup(groupId, msg);
        else await sendQqPrivate(senderQq, msg);
        return true;
      }
      chosenIdx = reqIdx;
    }
    const chosenVideo = videoList[chosenIdx - 1];
    const mediaTotal = videoList.length;
    const idxTag = mediaTotal > 1 ? `（第 ${chosenIdx}/${mediaTotal} 个）` : '';
    const multiTip = mediaTotal > 1 && reqIdx === 0 ? `（推文共 ${mediaTotal} 个动图/视频，默认取第 1 个，想要其他直接说「第2个/P2」）` : '';

    const mp4Name = `x_${tw.id}_p${chosenIdx}_${Date.now()}.mp4`;
    const mp4Path = path.join(sharedHostDir, mp4Name);
    let mp4Bytes = 0;
    try {
      mp4Bytes = await downloadFile(chosenVideo.url, mp4Path);
    } catch (e) {
      const errMsg = `下载 X 原视频失败了：${(e && e.message) || '网络超时'}，稍后再试一次～`;
      if (isGroup) await sendQqGroup(groupId, errMsg);
      else await sendQqPrivate(senderQq, errMsg);
      return true;
    }

    // Flow 2: Direct MP4 upload to QQ group / DM
    if (wantMp4) {
      const sizeStr = mp4Bytes >= 1024 * 1024
        ? `${(mp4Bytes / 1024 / 1024).toFixed(2)} MB`
        : `${Math.round(mp4Bytes / 1024)} KB`;
      const ok = await sendMediaToQq({
        isGroup,
        groupId,
        senderQq,
        type: 'mp4',
        fileName: mp4Name,
        caption: `🎬 X 原视频${idxTag}已下载${isGroup ? '发群里' : '发给你'}啦（@${tw.screenName}｜${sizeStr}）${multiTip}`,
      });
      if (!ok) {
        const failMsg = `MP4 已下载好（${sizeStr}），但 QQ 传视频失败了，可能体积受限或接口波动～`;
        if (isGroup) await sendQqGroup(groupId, failMsg);
        else await sendQqPrivate(senderQq, failMsg);
      }
      return true;
    }

    // Flow 0: Fuzzy media request -> download MP4 first, then ask branch (GIF vs MP4)!
    if (wantFuzzy) {
      const job = {
        stage: 'format',
        mp4Path,
        mp4Name,
        mp4Bytes,
        tw,
        mediaIndex: chosenIdx,
        mediaTotal,
        isGroup,
        groupId,
        senderQq,
        senderName,
        createdAt: Date.now(),
      };
      pendingGifJobs.set(`${bucketKey}:${senderQq}`, job);
      const sizeStr = mp4Bytes >= 1024 * 1024
        ? `${(mp4Bytes / 1024 / 1024).toFixed(2)} MB`
        : `${Math.round(mp4Bytes / 1024)} KB`;
      const askBranch = `原素材${idxTag}下好啦（${sizeStr}）！${multiTip ? `${multiTip}\n` : ''}你要哪条分支呀？直接回序号或关键词${isGroup ? '（不用再 @ 我）' : ''}：\n1️⃣ 转成 <6MB 纯 GIF（可选扣透明底）\n2️⃣ 直接把原视频 MP4 ${isGroup ? '发到群里' : '发给你'}`;
      if (isGroup) await sendQqGroup(groupId, askBranch, { atUserId: senderQq });
      else await sendQqPrivate(senderQq, askBranch);
      return true;
    }

    // Flow 1: GIF workflow -> check if user already stated transparent vs keep, otherwise ask!
    const job = {
      stage: 'transparent',
      mp4Path,
      mp4Name,
      mp4Bytes,
      tw,
      mediaIndex: chosenIdx,
      mediaTotal,
      isGroup,
      groupId,
      senderQq,
      senderName,
      createdAt: Date.now(),
    };
    const pref = detectExplicitTransparentInCommand(cleanText);
    if (pref) {
      await finalizeGifJob(job, pref);
      return true;
    }

    pendingGifJobs.set(`${bucketKey}:${senderQq}`, job);
    const sizeStr = mp4Bytes >= 1024 * 1024
      ? `${(mp4Bytes / 1024 / 1024).toFixed(2)} MB`
      : `${Math.round(mp4Bytes / 1024)} KB`;
    const dimStr = chosenVideo.width && chosenVideo.height ? `，${chosenVideo.width}×${chosenVideo.height}` : '';
    const askMsg = `🎬 原 MP4${idxTag} 下好啦（${sizeStr}${dimStr}）！${multiTip ? `\n${multiTip}` : ''}\n要不要顺手【扣透明底】再转成 6MB 以内的纯 GIF ${isGroup ? '发群里' : '发给你'}？\n直接回复「扣透明底」或「不用扣 / 原底」就行${isGroup ? '（不用再 @ 我）' : ''}～`;
    if (isGroup) await sendQqGroup(groupId, askMsg, { atUserId: senderQq });
    else await sendQqPrivate(senderQq, askMsg);
    return true;
  }

  return {
    rememberTweet,
    getRecentTweet,
    isMediaCommand,
    hasPendingChoice,
    handlePendingChoice,
    handleMediaRequest,
  };
}

module.exports = { createXMediaHandler };
