'use strict';

/**
 * Sandboxed Gemini Multimodal Vision Bridge for QQ Bot
 * ----------------------------------------------------
 * Supports:
 *   1) Attached / quoted QQ images (PNG/JPG/WEBP/GIF)
 *   2) QQ video segments (MP4)
 *   3) QQ group files (.mp4/.mov/.webm/.mkv/.gif/.png/.jpg/.jpeg/.webp), including
 *      filename lookup in group root files when referenced in chat or quoted replies!
 *
 * Videos & animated GIFs are sampled via local ffmpeg into a 6-frame 3x2 chronological
 * storyboard JPG inside an isolated per-job temp folder, analyzed by Gemini Ultra
 * (`agy --sandbox`) or GLM-4V fallback, then immediately wiped from disk.
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');

const FFMPEG_BIN = fs.existsSync('/Users/jtomball/.local/bin/ffmpeg')
  ? '/Users/jtomball/.local/bin/ffmpeg'
  : (fs.existsSync('/opt/homebrew/bin/ffmpeg') ? '/opt/homebrew/bin/ffmpeg' : 'ffmpeg');
const FFPROBE_BIN = fs.existsSync('/Users/jtomball/.local/bin/ffprobe')
  ? '/Users/jtomball/.local/bin/ffprobe'
  : (fs.existsSync('/opt/homebrew/bin/ffprobe') ? '/opt/homebrew/bin/ffprobe' : 'ffprobe');

const VIDEO_EXT_RE = /\.(mp4|mov|webm|mkv|avi|flv|m4v|gif)$/i;
const IMAGE_EXT_RE = /\.(png|jpe?g|webp|bmp|heic)$/i;
const MEDIA_FILENAME_RE = /([A-Za-z0-9_\-\u4e00-\u9fa5().@+]{2,110}\.(?:mp4|mov|webm|mkv|gif|png|jpe?g|webp))/i;
const X_MEDIA_ID_RE = /(?:^|[\s/\\([{"'【（])@?([A-Za-z0-9_]{2,24})[-_\s]+(\d{15,20})(?:[-_]\d{1,3})?(?:\.(?:mp4|mov|webm|mkv|gif|png|jpe?g|webp))?(?=$|[\s.,;:!?)\]】）"'/\\])/i;

function extractXOriginHint(text) {
  const s = String(text || '');
  const urlM = s.match(/(?:x\.com|twitter\.com)\/([A-Za-z0-9_]{1,24})\/status\/(\d{15,20})/i);
  if (urlM) return { screenName: urlM[1], tweetId: urlM[2] };
  const fileM = s.match(X_MEDIA_ID_RE);
  if (fileM) return { screenName: fileM[1], tweetId: fileM[2] };
  return null;
}

async function lookupXOriginMeta(text, timeoutMs = 8000) {
  const hint = extractXOriginHint(text);
  if (!hint) return { ok: false };
  const url = `https://api.fxtwitter.com/${encodeURIComponent(hint.screenName)}/status/${encodeURIComponent(hint.tweetId)}`;
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return { ok: false, error: `fxtwitter-http-${res.status}`, ...hint };
    const j = await res.json();
    const tw = j && j.tweet;
    if (!tw) return { ok: false, error: 'fxtwitter-empty', ...hint };
    const authorName = (tw.author && tw.author.name) || hint.screenName;
    const screenName = (tw.author && tw.author.screen_name) || hint.screenName;
    const rawText = String(tw.text || '').trim();
    const quoteText = tw.quote && tw.quote.text ? String(tw.quote.text).trim() : '';
    const canonicalUrl = tw.url || `https://x.com/${screenName}/status/${hint.tweetId}`;
    const summaryParts = [
      `原推作者：${authorName} (@${screenName})`,
      rawText ? `原推正文：${rawText}` : '',
      quoteText ? `引用推文：${quoteText}` : '',
      `链接：${canonicalUrl}`,
    ].filter(Boolean);
    return {
      ok: true,
      screenName,
      authorName,
      tweetId: hint.tweetId,
      text: rawText,
      quoteText,
      url: canonicalUrl,
      summary: summaryParts.join(' | '),
    };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e), ...hint };
  }
}

function runExec(bin, args, timeoutMs = 35000) {
  return new Promise((resolve) => {
    execFile(bin, args, { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      resolve({ ok: !err, err, stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });
}

async function downloadToFile(url, destPath, { maxBytes = 120 * 1024 * 1024, timeoutMs = 45000 } = {}) {
  const res = await fetch(url, {
    redirect: 'follow',
    headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)' },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`download http ${res.status}`);
  const cl = Number(res.headers.get('content-length') || 0);
  if (cl > maxBytes) throw new Error(`file too large (${Math.round(cl / 1048576)}MB > ${Math.round(maxBytes / 1048576)}MB)`);
  const arrBuf = await res.arrayBuffer();
  const buf = Buffer.from(arrBuf);
  if (buf.length > maxBytes) throw new Error(`file too large (${Math.round(buf.length / 1048576)}MB)`);
  if (buf.length < 32) throw new Error('empty media response');
  fs.writeFileSync(destPath, buf);
  return buf.length;
}

async function probeDurationSec(videoPath) {
  const r = await runExec(FFPROBE_BIN, [
    '-v', 'error',
    '-show_entries', 'format=duration',
    '-of', 'default=noprint_wrappers=1:nokey=1',
    videoPath,
  ], 10000);
  if (r.ok) {
    const v = parseFloat(r.stdout.trim());
    if (Number.isFinite(v) && v > 0) return v;
  }
  return 0;
}

async function extractVideoStoryboard(videoPath, outJpgPath) {
  const dur = await probeDurationSec(videoPath);
  const targetFrames = 6;
  const fpsVal = dur > 0.8 ? (targetFrames / Math.max(1.2, dur)).toFixed(4) : '2';
  // Build a crisp 3x2 storyboard (1280px wide total -> each tile 426px wide)
  const r1 = await runExec(FFMPEG_BIN, [
    '-y',
    '-i', videoPath,
    '-vf', `fps=${fpsVal},scale=426:-2:force_original_aspect_ratio=decrease,tile=3x2:padding=4:margin=4:color=black`,
    '-frames:v', '1',
    '-q:v', '3',
    outJpgPath,
  ], 35000);
  if (r1.ok && fs.existsSync(outJpgPath) && fs.statSync(outJpgPath).size > 500) {
    return { ok: true, frames: targetFrames, durationSec: dur };
  }
  // Fallback: extract single representative frame
  const r2 = await runExec(FFMPEG_BIN, [
    '-y',
    '-i', videoPath,
    '-vf', 'scale=960:-2:force_original_aspect_ratio=decrease',
    '-frames:v', '1',
    '-q:v', '3',
    outJpgPath,
  ], 25000);
  if (r2.ok && fs.existsSync(outJpgPath) && fs.statSync(outJpgPath).size > 200) {
    return { ok: true, frames: 1, durationSec: dur };
  }
  return { ok: false, error: (r2.stderr || r1.stderr || 'ffmpeg extract failed').slice(0, 180) };
}

function createVisionBridge({ stackDir, callOneBot, llm, log = () => {} } = {}) {
  const baseStack = stackDir || path.join(process.env.HOME || '', 'qq-bot-stack');
  const visionTmpRoot = path.join(baseStack, 'vision-tmp');
  const visionCacheFile = path.join(baseStack, 'memory', 'media-vision-cache.json');
  const sharedContainerRoot = '/app/llbot/data';
  const sharedHostRoot = path.join(baseStack, 'llbot_config');

  function loadVisionCache() {
    try {
      if (fs.existsSync(visionCacheFile)) {
        const j = JSON.parse(fs.readFileSync(visionCacheFile, 'utf8'));
        if (j && typeof j === 'object') return j;
      }
    } catch {}
    return { byName: {} };
  }

  function saveVisionCacheEntry(nameKey, entry) {
    if (!nameKey || !entry || !entry.description) return;
    try {
      const cache = loadVisionCache();
      cache.byName = cache.byName || {};
      cache.byName[String(nameKey).trim().toLowerCase()] = {
        ...entry,
        cachedAt: Date.now(),
      };
      // Keep latest 60 analyzed group media entries
      const keys = Object.keys(cache.byName);
      if (keys.length > 60) {
        keys
          .sort((a, b) => Number(cache.byName[a].cachedAt || 0) - Number(cache.byName[b].cachedAt || 0))
          .slice(0, keys.length - 60)
          .forEach((k) => delete cache.byName[k]);
      }
      fs.mkdirSync(path.dirname(visionCacheFile), { recursive: true });
      const tmp = `${visionCacheFile}.tmp.${process.pid}`;
      fs.writeFileSync(tmp, JSON.stringify(cache, null, 2) + '\n', 'utf8');
      fs.renameSync(tmp, visionCacheFile);
    } catch {}
  }

  function lookupVisionCache(nameKey) {
    if (!nameKey) return null;
    const cache = loadVisionCache();
    return (cache.byName && cache.byName[String(nameKey).trim().toLowerCase()]) || null;
  }

  function mapContainerPathToHost(p) {
    const s = String(p || '').replace(/^file:\/\//i, '');
    if (s.startsWith(sharedContainerRoot)) {
      const mapped = path.join(sharedHostRoot, s.slice(sharedContainerRoot.length));
      if (fs.existsSync(mapped)) return mapped;
    }
    if (fs.existsSync(s)) return s;
    return '';
  }

  async function resolveGroupFileUrl(groupId, fileSeg, mentionedName = '') {
    let fileId = (fileSeg && (fileSeg.file_id || fileSeg.fileId)) || '';
    let busid = Number((fileSeg && fileSeg.busid) || 102);
    let name = String((fileSeg && (fileSeg.name || fileSeg.file)) || mentionedName || '').trim();

    if (!fileId && groupId && name) {
      const root = await callOneBot('get_group_root_files', { group_id: Number(groupId), file_count: 300 });
      const files = (root && root.data && root.data.files) || [];
      const exact = files.find((f) => String(f.file_name || '').trim().toLowerCase() === name.toLowerCase());
      const fuzzy = exact || files.find((f) => String(f.file_name || '').toLowerCase().includes(name.toLowerCase()));
      if (fuzzy) {
        fileId = fuzzy.file_id;
        busid = Number(fuzzy.busid || 102);
        name = fuzzy.file_name;
      }
    }

    if (fileId && groupId) {
      const r = await callOneBot('get_group_file_url', {
        group_id: Number(groupId),
        file_id: String(fileId),
        busid,
      });
      const url = (r && r.data && r.data.url) || '';
      if (url) return { ok: true, url, name: name || 'group_file' };
    }

    if (fileId) {
      const r2 = await callOneBot('get_file', { file_id: String(fileId) });
      const localPath = mapContainerPathToHost((r2 && r2.data && (r2.data.file || r2.data.url)) || '');
      const url = (r2 && r2.data && r2.data.url && /^https?:\/\//i.test(r2.data.url)) ? r2.data.url : '';
      if (localPath || url) return { ok: true, localPath, url, name: name || 'file' };
    }

    return { ok: false, name };
  }

  async function resolveVideoSeg(videoSeg) {
    if (!videoSeg) return { ok: false };
    const directUrl = String(videoSeg.url || '').trim();
    if (/^https?:\/\//i.test(directUrl)) {
      return { ok: true, url: directUrl, name: String(videoSeg.file || 'video.mp4') };
    }
    const fid = String(videoSeg.file_id || videoSeg.file || '').trim();
    if (fid) {
      const r = await callOneBot('get_file', { file_id: fid });
      const u = String((r && r.data && r.data.url) || '').trim();
      const lp = mapContainerPathToHost((r && r.data && (r.data.file || r.data.url)) || '');
      if (/^https?:\/\//i.test(u) || lp) {
        return { ok: true, url: /^https?:\/\//i.test(u) ? u : '', localPath: lp, name: String(videoSeg.file || 'video.mp4') };
      }
    }
    return { ok: false };
  }

  function detectMentionedMediaName(text, quotedText) {
    const combined = `${text || ''} ${quotedText || ''}`;
    const m = combined.match(MEDIA_FILENAME_RE);
    return m ? m[1].trim() : '';
  }

  async function inspectMedia({
    isGroup = false,
    groupId = '',
    imageUrls = [],
    videoSegments = [],
    fileSegments = [],
    text = '',
    quotedText = '',
    userQuestion = '',
    signal = null,
  } = {}) {
    const cleanImages = (Array.isArray(imageUrls) ? imageUrls : []).filter((u) => /^https?:\/\//i.test(String(u || ''))).slice(0, 5);
    const videos = Array.isArray(videoSegments) ? videoSegments : [];
    const files = Array.isArray(fileSegments) ? fileSegments : [];
    const mentionedName = detectMentionedMediaName(text, quotedText);

    const mediaFiles = files.filter((f) => {
      const n = String((f && (f.name || f.file)) || '');
      return VIDEO_EXT_RE.test(n) || IMAGE_EXT_RE.test(n);
    });

    if (!cleanImages.length && !videos.length && !mediaFiles.length && !mentionedName) {
      return { attempted: false, ok: false };
    }

    // Check persistent visual memory cache first for named group files (instant hit across restarts, zero re-download!)
    const cacheLookupName = (mediaFiles[0] && (mediaFiles[0].name || mediaFiles[0].file)) || mentionedName || '';
    const xOriginPromise = cacheLookupName ? lookupXOriginMeta(cacheLookupName).catch(() => ({ ok: false })) : Promise.resolve({ ok: false });

    if (cacheLookupName && !cleanImages.length) {
      const hit = lookupVisionCache(cacheLookupName);
      if (hit && hit.description) {
        let desc = hit.description;
        let xOrigin = hit.xOrigin || null;
        if (!xOrigin) {
          const xo = await xOriginPromise;
          if (xo && xo.ok && xo.summary) {
            xOrigin = xo;
            if (!desc.includes('原推正文：')) {
              desc = `${desc}\n【X 原推出处元数据】${xo.summary}`;
            }
            saveVisionCacheEntry(cacheLookupName, { ...hit, description: desc, xOrigin: xo });
            log(`vision cache enriched with X origin name=${cacheLookupName} tweet=${xo.screenName}/${xo.tweetId}`);
          }
        }
        log(`vision cache hit name=${cacheLookupName}`);
        return {
          attempted: true,
          ok: true,
          fromCache: true,
          kind: hit.kind || 'video',
          mediaLabel: hit.mediaLabel || cacheLookupName,
          detectedGame: hit.detectedGame || '',
          detectedKeywords: hit.detectedKeywords || '',
          description: desc,
          xOrigin,
          isNsfw: Boolean(hit.isNsfw),
          provider: `${hit.provider || 'gemini-vision'}(memory-cache)`,
        };
      }
    }

    const jobId = `vis-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
    const jobDir = path.join(visionTmpRoot, jobId);
    fs.mkdirSync(jobDir, { recursive: true });

    try {
      const preparedImages = [];
      let mediaLabel = '';
      let isStoryboard = false;
      let durationSec = 0;

      // Priority 1: Video segment or video/media group file
      if (videos.length || mediaFiles.length || mentionedName) {
        let resolved = null;
        if (videos.length) {
          resolved = await resolveVideoSeg(videos[0]);
        }
        if ((!resolved || !resolved.ok) && (mediaFiles.length || mentionedName)) {
          resolved = await resolveGroupFileUrl(groupId, mediaFiles[0] || null, mentionedName);
        }

        if (resolved && resolved.ok) {
          const fileName = String(resolved.name || 'media.mp4');
          const extMatch = fileName.match(/\.([A-Za-z0-9]{2,5})$/);
          const ext = extMatch ? `.${extMatch[1].toLowerCase()}` : '.mp4';
          const rawPath = path.join(jobDir, `source${ext}`);

          if (resolved.localPath && fs.existsSync(resolved.localPath)) {
            fs.copyFileSync(resolved.localPath, rawPath);
          } else if (resolved.url) {
            await downloadToFile(resolved.url, rawPath, { maxBytes: 150 * 1024 * 1024, timeoutMs: 55000 });
          }

          if (fs.existsSync(rawPath)) {
            const rawSize = fs.statSync(rawPath).size;
            const isNativeGeminiVideo = /\.(mp4|webm)$/i.test(ext) && rawSize > 1024 && rawSize <= 60 * 1024 * 1024;
            if (isNativeGeminiVideo) {
              // Direct native MP4/WebM pass to Gemini multimodal read_file (sees real frames AND hears real audio!)
              const dur = await probeDurationSec(rawPath);
              preparedImages.push(rawPath);
              isStoryboard = false;
              durationSec = dur || 0;
              mediaLabel = `${fileName}${durationSec > 0 ? `（约 ${Math.round(durationSec)} 秒，Gemini 原生视听直读）` : '（Gemini 原生视听直读）'}`;
            } else if (VIDEO_EXT_RE.test(fileName) || ext === '.mp4' || ext === '.mov' || ext === '.webm' || ext === '.gif') {
              const sheetPath = path.join(jobDir, 'storyboard.jpg');
              const ex = await extractVideoStoryboard(rawPath, sheetPath);
              try { fs.unlinkSync(rawPath); } catch {}
              if (ex.ok) {
                preparedImages.push(sheetPath);
                isStoryboard = ex.frames > 1;
                durationSec = ex.durationSec || 0;
                mediaLabel = `${fileName}${durationSec > 0 ? `（约 ${Math.round(durationSec)} 秒，已抽 ${ex.frames} 帧分镜）` : ''}`;
              } else {
                log(`vision storyboard failed for ${fileName}: ${ex.error}`);
              }
            } else {
              preparedImages.push(rawPath);
              mediaLabel = fileName;
            }
          }
        }
      }

      // Priority 2: Direct attached/quoted images (if no video/file already prepared)
      if (!preparedImages.length && cleanImages.length) {
        for (let i = 0; i < cleanImages.length; i++) {
          const dest = path.join(jobDir, `img_${i + 1}.jpg`);
          try {
            await downloadToFile(cleanImages[i], dest, { maxBytes: 15 * 1024 * 1024, timeoutMs: 20000 });
            preparedImages.push(dest);
          } catch (e) {
            log(`vision image download err [${i + 1}]: ${(e && e.message) || e}`);
          }
        }
        if (preparedImages.length) {
          mediaLabel = preparedImages.length === 1 ? '图片' : `${preparedImages.length} 张图片`;
        }
      }

      if (!preparedImages.length) {
        return { attempted: true, ok: false, error: 'media-download-or-extract-failed', mediaLabel: mentionedName || '媒体文件' };
      }

      const xOriginRes = await xOriginPromise;
      const xOriginNote = (xOriginRes && xOriginRes.ok && xOriginRes.summary)
        ? `文件原推来源元数据（真实可信，请直接结合识别游戏名与角色名）：${xOriginRes.summary}`
        : '';
      const qHint = String(userQuestion || text || '').trim().slice(0, 180);
      const isDirectVideoFile = preparedImages.length === 1 && /\.(mp4|webm)$/i.test(preparedImages[0]);
      const visPrompt = [
        isDirectVideoFile
          ? `请直接调用 read_file 查看当前目录下的视频文件 ${path.basename(preparedImages[0])}（视频「${mediaLabel}」，包含画面与音轨）。`
          : (isStoryboard
            ? `下面这张 storyboard.jpg 是从视频「${mediaLabel}」按时间顺序均匀抽取的 3×2 六宫格分镜图（从左到右、从上到下代表时间推进）。`
            : `请一次性查看当前目录下的全部 ${preparedImages.length} 张图片：${preparedImages.map((p) => path.basename(p)).join('、')}。`),
        xOriginNote,
        qHint ? `用户的提问/附言是：「${qHint}」。` : '',
        '输出格式要求（严格遵守，不要输出文件路径或 Markdown 链接）：',
        '1. 安全检查：如果画面明显包含露骨色情/R-18 成人内容，请在第一行严格写 [NSFW_FLAG]，且不要详细描写露骨部位。',
        '2. 紧接着输出一行结构化主体标签：[主体：游戏=<若为游戏截图或游戏视频写准确游戏中文名如异环/鸣潮/原神/崩铁/绝区零/白银之城/蓝色星原/三谋/率土，否则写无> | 关键词=<图中或视频里的核心角色名、卡池名、物品名或主题，逗号分隔，最多6个>]',
        '3. 接下来用客观、准确、简洁的中文描述画面与听到的声音核心内容（300 字以内）：若为游戏角色库(BOX)/卡池截图，明确列出游戏名、UP卡池与角色名、已有高练度角色与等级/属性；若为视频，概括完整剧情动作变化、角色外观、背景音乐/人声台词及关键外文翻译。',
      ].filter(Boolean).join('\n');

      let res = null;
      if (llm && typeof llm.describeLocalMediaWithGemini === 'function') {
        res = await llm.describeLocalMediaWithGemini(preparedImages, visPrompt, {
          timeoutMs: isDirectVideoFile ? 60000 : 48000,
          signal,
        });
      }

      // Fallback to GLM-4V for direct static image URLs if Gemini vision temporarily fails
      if ((!res || !res.ok) && cleanImages.length && llm && typeof llm.describeImage === 'function') {
        const fb = await llm.describeImage(cleanImages[0], qHint || '请简短描述这张图片的内容并识别其中的游戏名、角色名与外文文字。', { skipGemini: true });
        if (fb && fb.ok && fb.text) {
          res = { ok: true, provider: 'glm-4v-flash', text: fb.text };
        }
      }

      if (!res || !res.ok || !res.text) {
        return { attempted: true, ok: false, error: (res && res.error) || 'vision-model-failed', mediaLabel };
      }

      const rawDesc = String(res.text || '').trim();
      const isNsfw = /\[NSFW_FLAG\]/i.test(rawDesc);
      let cleaned = rawDesc.replace(/\[NSFW_FLAG\]\s*/gi, '').trim();
      let detectedGame = '';
      let detectedKeywords = '';
      const metaMatch = cleaned.match(/\[主体[：:]\s*游戏\s*=\s*([^|\]]+?)\s*\|\s*关键词\s*=\s*([^\]]+)\]/);
      if (metaMatch) {
        const gRaw = String(metaMatch[1] || '').trim();
        const kRaw = String(metaMatch[2] || '').trim();
        if (gRaw && !/^(?:无|未知|none|n\/a)$/i.test(gRaw)) detectedGame = gRaw;
        if (kRaw && !/^(?:无|未知|none|n\/a)$/i.test(kRaw)) detectedKeywords = kRaw;
        cleaned = cleaned.replace(metaMatch[0], '').trim();
      }
      let description = cleaned || rawDesc;
      if (xOriginRes && xOriginRes.ok && xOriginRes.summary && !description.includes('原推正文：')) {
        description = `${description}\n【X 原推出处元数据】${xOriginRes.summary}`;
      }
      const resultObj = {
        attempted: true,
        ok: true,
        kind: (isDirectVideoFile || isStoryboard) ? 'video' : 'image',
        mediaLabel,
        detectedGame,
        detectedKeywords,
        description,
        xOrigin: (xOriginRes && xOriginRes.ok) ? xOriginRes : null,
        isNsfw,
        provider: res.provider || 'gemini-vision',
      };
      if (cacheLookupName) {
        saveVisionCacheEntry(cacheLookupName, resultObj);
      }
      log(`vision ok kind=${resultObj.kind} provider=${res.provider} game=${detectedGame || '-'} nsfw=${isNsfw} label=${mediaLabel}`);
      return resultObj;
    } catch (e) {
      log(`vision bridge err: ${(e && e.message) || e}`);
      return { attempted: true, ok: false, error: String((e && e.message) || e) };
    } finally {
      try { fs.rmSync(jobDir, { recursive: true, force: true }); } catch {}
    }
  }

  return { inspectMedia, detectMentionedMediaName, lookupVisionCache, extractXOriginHint, lookupXOriginMeta };
}

module.exports = { createVisionBridge };
