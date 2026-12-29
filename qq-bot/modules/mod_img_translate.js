'use strict';

/**
 * Image Foreign-Language OCR Translation + Inpainting Typesetter + Author/Translator Watermark
 * --------------------------------------------------------------------------------------------
 * Pipeline:
 *   1. Download target image (attached, quoted image, or quoted X tweet image).
 *   2. Run native macOS Apple Vision OCR (`mac_ocr`) + bubble clustering (`img_translate_worker.py --stage extract`).
 *   3. Batch-translate all foreign text blocks to natural Chinese via Gemini Ultra (single call).
 *   4. Inpaint original foreign text, auto-fit Chinese typography, and stamp Author + Translator watermark.
 *   5. Pass safety gate and send the modified image directly to QQ group / DM.
 */

const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const tools = require('../public_tools');

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

function createImgTranslateHandler({
  stackDir,
  llm,
  callOneBot,
  sendQqGroup,
  sendQqPrivate,
  routeToTelegramReview,
  checkHardBlock,
  checkNsfwReview,
  getOwnerWatermarkName,
  log,
}) {
  const sharedHostDir = path.join(stackDir, 'llbot_config', 'shared_media');
  const sharedContainerDir = '/app/llbot/data/shared_media';
  const pythonBin = path.join(stackDir, 'media-venv', 'bin', 'python3');
  const ocrBin = path.join(stackDir, 'bin', 'mac_ocr');
  const workerScript = path.join(__dirname, 'img_translate_worker.py');

  try { fs.mkdirSync(sharedHostDir, { recursive: true }); } catch {}

  function isTranslateImageCommand(cleanText, imageUrls) {
    const t = String(cleanText || '');
    if (!imageUrls || !imageUrls.length) return false;
    return /(?:嵌字|汉化|翻图|翻成中文|帮翻|给翻一?下|翻一?下|翻译(?:这?张?|一?下|成中文|图|图片|漫画|外语|外文)?|替换(?:成)?(?:中文|原文)|涂白|机翻图)/i.test(t)
      && !/(?:搜图|出处|画师|哪一集|什么番|gif|mp4|下载视频)/i.test(t);
  }

  function extractExplicitAuthor(text, quotedText) {
    const m1 = String(text || '').match(/(?:原作者|作者|画师|author)\s*[：:=]?\s*([^\s，,。；;]+)/i);
    if (m1 && m1[1]) return m1[1].trim();
    const xMention = String(quotedText || '').match(/（(@[A-Za-z0-9_]{1,30})\s*·/);
    if (xMention && xMention[1]) return xMention[1];
    const xHit = tools.extractXStatus(`${text || ''} ${quotedText || ''}`);
    if (xHit && xHit.user) return `@${xHit.user}`;
    return '';
  }

  function runWorker(args, timeoutMs = 60000) {
    return new Promise((resolve) => {
      execFile(pythonBin, [workerScript, ...args], { timeout: timeoutMs, maxBuffer: 2 * 1024 * 1024 }, (err, stdout, stderr) => {
        const line = String(stdout || '').trim().split(/\r?\n/).pop() || '';
        try {
          return resolve(JSON.parse(line));
        } catch {}
        resolve({ ok: false, error: (err && err.message) || String(stderr || '').slice(0, 180) || 'img_translate_worker err' });
      });
    });
  }

  async function translateBlocksBatch(blocks) {
    const inputList = blocks.map((b) => ({ id: b.id, text: b.text }));
    const sys = [
      '你是专业漫画/梗图/海报汉化嵌字翻译官。',
      '输入是一个 JSON 数组，每项含 id 和外文 text（日文/英文/韩文等）。',
      '请将每项翻译成自然、简洁、适合嵌回原图气泡/版面的简体中文（尽量精炼贴合原气泡长度）。',
      '严格只输出纯 JSON 数组，格式：[{"id":1,"zh":"译文"},...]，严禁输出任何 Markdown 代码块或多余解释。',
      '若内容涉及敏感政治、暴力恐怖或违法犯罪，只回复 [BLOCK]。',
    ].join('\n');
    const res = await llm.complete(sys, [{ role: 'user', content: JSON.stringify(inputList) }], { maxTokens: 900, timeoutMs: 35000 });
    if (!res.ok) return { ok: false, error: '翻译模型暂时无响应' };
    if (/\[BLOCK\]/i.test(res.text)) return { ok: false, blocked: true };

    const raw = String(res.text || '').replace(/```(?:json)?/gi, '').replace(/```/g, '').trim();
    const m = raw.match(/\[[\s\S]*\]/);
    if (!m) return { ok: false, error: '翻译输出格式解析失败' };
    try {
      const arr = JSON.parse(m[0]);
      const map = new Map();
      for (const item of arr) {
        if (item && item.id != null && item.zh) map.set(Number(item.id), String(item.zh).trim());
      }
      return { ok: true, map };
    } catch {
      return { ok: false, error: '翻译 JSON 解析失败' };
    }
  }

  async function handleTranslateImage({ isGroup, groupId, senderQq, senderName, cleanText, imageUrls, quotedText }) {
    if (!isTranslateImageCommand(cleanText, imageUrls)) return false;

    const imgUrl = imageUrls[0];
    const ts = Date.now();
    const srcPath = path.join(sharedHostDir, `imgtr_src_${ts}.img`);
    const planPath = path.join(sharedHostDir, `imgtr_plan_${ts}.json`);
    const outName = `imgtr_out_${ts}.png`;
    const outPath = path.join(sharedHostDir, outName);

    try {
      const res = await fetch(imgUrl, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(20000) });
      if (!res.ok) throw new Error(`图片下载失败 (HTTP ${res.status})`);
      const buf = Buffer.from(await res.arrayBuffer());
      fs.writeFileSync(srcPath, buf);

      // 1. Extract OCR text blocks
      const ext = await runWorker(['--stage', 'extract', '--input', srcPath, '--ocr-bin', ocrBin], 30000);
      if (!ext || !ext.ok) {
        const msg = `唔，图上文字识别失败了：${(ext && ext.error) || 'OCR 异常'}`;
        if (isGroup) await sendQqGroup(groupId, msg);
        else await sendQqPrivate(senderQq, msg);
        return true;
      }

      const blocks = Array.isArray(ext.blocks) ? ext.blocks : [];
      if (!blocks.length) {
        const msg = '这张图里没识别到需要翻译的外语文字呀～（或者字体太艺术化了，可以再截清晰一点试试）';
        if (isGroup) await sendQqGroup(groupId, msg);
        else await sendQqPrivate(senderQq, msg);
        return true;
      }

      const allRawText = blocks.map((b) => b.text).join(' ');
      if (checkHardBlock(allRawText).blocked) {
        const msg = '图上文本涉及敏感红线内容，咱们不处理这张哈～';
        if (isGroup) await sendQqGroup(groupId, msg);
        else await sendQqPrivate(senderQq, msg);
        return true;
      }

      // 2. Translate all blocks in one Gemini batch call
      const tr = await translateBlocksBatch(blocks);
      if (!tr.ok) {
        const msg = tr.blocked ? '图上内容触发安全限制，已跳过翻译～' : `翻译文字时卡住了：${tr.error || '请稍后再试'}`;
        if (isGroup) await sendQqGroup(groupId, msg);
        else await sendQqPrivate(senderQq, msg);
        return true;
      }

      const mergedBlocks = blocks
        .map((b) => ({ ...b, zh: tr.map.get(Number(b.id)) || '' }))
        .filter((b) => b.zh);

      if (!mergedBlocks.length) {
        const msg = '识别到了文字但翻译结果为空，稍后再试一次～';
        if (isGroup) await sendQqGroup(groupId, msg);
        else await sendQqPrivate(senderQq, msg);
        return true;
      }

      const allZhText = mergedBlocks.map((b) => b.zh).join(' ');
      const nsfw = checkNsfwReview(`${allRawText} ${allZhText}`);

      // 3. Render Chinese-inpainted image + Author & Translator watermark
      const author = extractExplicitAuthor(cleanText, quotedText);
      const translator = (typeof getOwnerWatermarkName === 'function' && getOwnerWatermarkName()) || 'Atetrice';
      fs.writeFileSync(planPath, JSON.stringify({ blocks: mergedBlocks, author, translator }, null, 2), 'utf8');

      const ren = await runWorker(['--stage', 'render', '--input', srcPath, '--output', outPath, '--plan-json', planPath], 45000);
      if (!ren || !ren.ok || !fs.existsSync(outPath)) {
        const msg = `嵌字渲染失败了：${(ren && ren.error) || '渲染异常'}`;
        if (isGroup) await sendQqGroup(groupId, msg);
        else await sendQqPrivate(senderQq, msg);
        return true;
      }

      // NSFW pre-review gate before sending modified image into group
      if (isGroup && nsfw.needsReview) {
        await routeToTelegramReview({
          groupId,
          requesterQq: senderQq,
          requesterName: senderName,
          sourceType: 'image_translate',
          reason: nsfw.reason,
          originalPrompt: cleanText,
          fullText: `嵌字翻译完成（共替换 ${mergedBlocks.length} 处外文）：\n${mergedBlocks.map((b) => `• ${b.text} → ${b.zh}`).join('\n')}`,
          textOnlyFallback: mergedBlocks.map((b) => `• ${b.zh}`).join('\n'),
          imageUrl: imgUrl,
        });
        await sendQqGroup(groupId, '这张嵌字图带擦边/敏感文字，怕封号我先发给老板 Telegram 审核啦～');
        return true;
      }

      const containerFile = `file://${sharedContainerDir}/${outName}`;
      const r1 = await callOneBot(isGroup ? 'send_group_msg' : 'send_private_msg', {
        ...(isGroup ? { group_id: Number(groupId) } : { user_id: Number(senderQq) }),
        message: [{ type: 'image', data: { file: containerFile } }],
      });
      if (!r1 || r1.retcode !== 0) {
        const b64 = fs.readFileSync(outPath).toString('base64');
        await callOneBot(isGroup ? 'send_group_msg' : 'send_private_msg', {
          ...(isGroup ? { group_id: Number(groupId) } : { user_id: Number(senderQq) }),
          message: [{ type: 'image', data: { file: `base64://${b64}` } }],
        });
      }

      const tip = `🖌 嵌字汉化完成！已识别并替换 ${mergedBlocks.length} 处外文，底部已加「${ren.watermark}」水印${author ? '' : '（下次可附「作者:@xxx」自动写上原作者名哦）'}～`;
      if (isGroup) await sendQqGroup(groupId, tip);
      else await sendQqPrivate(senderQq, tip);
      if (log) log(`img_translate ok blocks=${mergedBlocks.length} out=${outName}`);
      return true;
    } catch (e) {
      const msg = `图片翻译嵌字出错了：${(e && e.message) || '请稍后再试'}`;
      if (isGroup) await sendQqGroup(groupId, msg);
      else await sendQqPrivate(senderQq, msg);
      return true;
    } finally {
      try { fs.unlinkSync(srcPath); } catch {}
      try { fs.unlinkSync(planPath); } catch {}
    }
  }

  return {
    isTranslateImageCommand,
    handleTranslateImage,
  };
}

module.exports = { createImgTranslateHandler };
