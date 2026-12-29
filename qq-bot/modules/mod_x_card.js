'use strict';

/**
 * Full X (Twitter) Tweet Card Screenshot Renderer (Original + Grok Translated Dual-Card)
 * --------------------------------------------------------------------------------------
 * Uses local Google Chrome (`--headless=new`, 2x Retina) + Pillow tight crop on Mac mini
 * to render crisp X Dark-Mode full tweet screenshots including:
 *   - Author avatar, display name, @handle, verified badge
 *   - Full tweet body + embedded Quoted Tweet full card (avatar, text, media)
 *   - Attached photos / video/GIF thumbnail with badge
 *   - Timestamp & engagement stats (replies / retweets / likes / views)
 *   - For foreign-language tweets: renders BOTH Original card AND Grok-translated Chinese card
 */

const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');

const CHROME_BIN = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

function escHtml(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmtStat(n) {
  const num = Number(n) || 0;
  if (num >= 10000) return `${(num / 10000).toFixed(1)}万`;
  return String(num);
}

function fmtTimeJst(rawDate) {
  try {
    const d = new Date(rawDate);
    if (Number.isNaN(d.getTime())) return String(rawDate || '');
    const fmt = new Intl.DateTimeFormat('zh-CN', {
      timeZone: 'Asia/Tokyo',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
    return `${fmt.format(d)} JST`;
  } catch {
    return String(rawDate || '');
  }
}

async function fetchAsDataUri(url) {
  if (!url || !/^https?:\/\//i.test(url)) return '';
  try {
    const res = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(8000) });
    if (!res.ok) return '';
    const ct = (res.headers.get('content-type') || 'image/jpeg').split(';')[0].trim();
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > 6 * 1024 * 1024) return '';
    return `data:${ct};base64,${buf.toString('base64')}`;
  } catch {
    return '';
  }
}

function buildMediaGridHtml(mediaItems) {
  if (!Array.isArray(mediaItems) || !mediaItems.length) return '';
  const items = mediaItems.slice(0, 4).filter((m) => m.dataUri);
  if (!items.length) return '';
  const cls = items.length === 1 ? 'media-1' : (items.length === 2 ? 'media-2' : 'media-grid');
  const cells = items.map((m) => {
    const badge = m.type === 'gif'
      ? '<span class="media-badge">GIF</span>'
      : (m.type === 'video' ? '<span class="media-badge">▶ VIDEO</span>' : '');
    return `<div class="media-cell"><img src="${m.dataUri}" />${badge}</div>`;
  }).join('');
  return `<div class="media-wrap ${cls}">${cells}</div>`;
}

function buildTweetHtml({ tw, translated = false, mainText, quoteText, translateBadge = '', assets = {} }) {
  const avatarHtml = assets.mainAvatar
    ? `<img class="avatar" src="${assets.mainAvatar}" />`
    : `<div class="avatar avatar-fallback">${escHtml((tw.authorName || 'X').slice(0, 1))}</div>`;

  const mainMediaHtml = buildMediaGridHtml(assets.mainMedia || []);

  let quoteHtml = '';
  if (tw.quote) {
    const q = tw.quote;
    const qAvatar = assets.quoteAvatar
      ? `<img class="q-avatar" src="${assets.quoteAvatar}" />`
      : `<div class="q-avatar avatar-fallback">${escHtml((q.authorName || 'X').slice(0, 1))}</div>`;
    const qMedia = buildMediaGridHtml(assets.quoteMedia || []);
    const qBody = escHtml(translated && quoteText ? quoteText : (q.rawText || '')).replace(/\n/g, '<br/>');
    quoteHtml = `
      <div class="quote-box">
        <div class="q-header">
          ${qAvatar}
          <span class="q-name">${escHtml(q.authorName || q.screenName)}</span>
          <span class="q-handle">@${escHtml(q.screenName || '')}</span>
          ${q.createdAt ? `<span class="q-dot">·</span><span class="q-time">${escHtml(fmtTimeJst(q.createdAt))}</span>` : ''}
        </div>
        ${qBody ? `<div class="q-text">${qBody}</div>` : ''}
        ${qMedia}
      </div>
    `;
  }

  const bodyHtml = escHtml(translated && mainText ? mainText : (tw.rawText || '')).replace(/\n/g, '<br/>');
  const topTag = translated
    ? `<div class="tr-pill">✨ ${escHtml(translateBadge || '由 Grok 翻译')}</div>`
    : `<div class="orig-pill">𝕏 原文推文</div>`;

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: 680px;
    background: #0a0c10;
    margin: 0;
  }
  body {
    padding: 20px;
    font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "STHeiti", "Helvetica Neue", Arial, sans-serif;
    color: #e7e9ea;
    -webkit-font-smoothing: antialiased;
  }
  .card {
    background: #12151b;
    border: 1px solid #2b313c;
    border-radius: 20px;
    padding: 22px 24px 18px;
    box-shadow: 0 10px 30px rgba(0, 0, 0, 0.45);
  }
  .top-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 14px;
  }
  .author {
    display: flex;
    align-items: center;
    gap: 12px;
    min-width: 0;
  }
  .avatar {
    width: 48px;
    height: 48px;
    border-radius: 50%;
    object-fit: cover;
    border: 1px solid #2f3642;
    flex-shrink: 0;
  }
  .avatar-fallback {
    display: flex;
    align-items: center;
    justify-content: center;
    background: #1d9bf0;
    color: #fff;
    font-weight: 700;
    font-size: 20px;
  }
  .author-meta { min-width: 0; }
  .name {
    font-size: 18px;
    font-weight: 700;
    color: #f4f6f8;
    line-height: 1.25;
  }
  .handle {
    font-size: 14px;
    color: #8b98a5;
    margin-top: 2px;
  }
  .orig-pill, .tr-pill {
    font-size: 13px;
    font-weight: 600;
    padding: 5px 12px;
    border-radius: 999px;
    white-space: nowrap;
    flex-shrink: 0;
  }
  .orig-pill {
    background: #1d222b;
    color: #b7c2ce;
    border: 1px solid #303846;
  }
  .tr-pill {
    background: rgba(29, 155, 240, 0.16);
    color: #62bfff;
    border: 1px solid rgba(29, 155, 240, 0.45);
  }
  .body-text {
    font-size: 20px;
    line-height: 1.52;
    color: #f1f4f8;
    word-break: break-word;
    margin-bottom: 14px;
  }
  .media-wrap {
    margin-top: 10px;
    margin-bottom: 12px;
    border-radius: 14px;
    overflow: hidden;
    border: 1px solid #2b313c;
    background: #0d1016;
  }
  .media-1 .media-cell { width: 100%; position: relative; background: #0d1016; }
  .media-1 img { width: 100%; max-height: 760px; object-fit: contain; display: block; background: #0d1016; }
  .media-2 { display: grid; grid-template-columns: 1fr 1fr; gap: 3px; }
  .media-2 .media-cell { height: 280px; position: relative; }
  .media-2 img { width: 100%; height: 100%; object-fit: cover; display: block; }
  .media-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 3px; }
  .media-grid .media-cell { height: 220px; position: relative; }
  .media-grid img { width: 100%; height: 100%; object-fit: cover; display: block; }
  .media-badge {
    position: absolute;
    left: 10px;
    bottom: 10px;
    background: rgba(0, 0, 0, 0.78);
    color: #fff;
    font-size: 13px;
    font-weight: 700;
    padding: 4px 10px;
    border-radius: 6px;
    border: 1px solid rgba(255, 255, 255, 0.2);
  }
  .quote-box {
    margin-top: 12px;
    margin-bottom: 12px;
    background: #171b24;
    border: 1px solid #323a48;
    border-radius: 14px;
    padding: 14px 16px;
  }
  .q-header {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-bottom: 8px;
    flex-wrap: wrap;
  }
  .q-avatar {
    width: 24px;
    height: 24px;
    border-radius: 50%;
    object-fit: cover;
    flex-shrink: 0;
  }
  .q-name { font-size: 15px; font-weight: 700; color: #f0f3f7; }
  .q-handle, .q-dot, .q-time { font-size: 13px; color: #8b98a5; }
  .q-text {
    font-size: 16px;
    line-height: 1.5;
    color: #dce3ec;
    word-break: break-word;
  }
  .footer {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding-top: 12px;
    margin-top: 8px;
    border-top: 1px solid #262c36;
    font-size: 14px;
    color: #8b98a5;
  }
  .stats {
    display: flex;
    gap: 16px;
    color: #b7c2ce;
    font-weight: 500;
  }
</style>
</head>
<body>
  <div class="card">
    <div class="top-row">
      <div class="author">
        ${avatarHtml}
        <div class="author-meta">
          <div class="name">${escHtml(tw.authorName || tw.screenName)}</div>
          <div class="handle">@${escHtml(tw.screenName || '')}</div>
        </div>
      </div>
      ${topTag}
    </div>
    ${bodyHtml ? `<div class="body-text">${bodyHtml}</div>` : ''}
    ${mainMediaHtml}
    ${quoteHtml}
    <div class="footer">
      <div>${escHtml(fmtTimeJst(tw.createdAt))}</div>
      <div class="stats">
        <span>💬 ${fmtStat(tw.replies)}</span>
        <span>🔁 ${fmtStat(tw.retweets)}</span>
        <span>❤ ${fmtStat(tw.likes)}</span>
        ${tw.views ? `<span>👁 ${fmtStat(tw.views)}</span>` : ''}
      </div>
    </div>
  </div>
</body>
</html>`;
}

function renderHtmlToPng({ htmlPath, rawPngPath, finalPngPath, pythonBin }) {
  return new Promise((resolve) => {
    const userDataDir = `/tmp/qq-xcard-chrome-${process.pid}-${Date.now()}`;
    execFile(
      CHROME_BIN,
      [
        '--headless=new',
        '--disable-gpu',
        '--no-sandbox',
        '--hide-scrollbars',
        '--force-device-scale-factor=2',
        '--window-size=680,2600',
        `--user-data-dir=${userDataDir}`,
        `--screenshot=${rawPngPath}`,
        `file://${htmlPath}`,
      ],
      { timeout: 25000 },
      (err) => {
        try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch {}
        if (err || !fs.existsSync(rawPngPath)) {
          return resolve({ ok: false, error: (err && err.message) || 'chrome-screenshot-failed' });
        }
        // Tight-crop below the card by scanning downward for the first 60-row solid background band (immune to Chrome bottom viewport hairlines!)
        const cropPy = [
          'import sys, numpy as np',
          'from PIL import Image',
          'im = Image.open(sys.argv[1]).convert("RGB")',
          'arr = np.array(im)',
          'bg = arr[0, 0].astype(int)',
          'diff = np.max(np.abs(arr.astype(int) - bg), axis=2)',
          'row_has_content = np.any(diff > 10, axis=1)',
          'last_content = 0',
          'blank_run = 0',
          'started = False',
          'for y in range(len(row_has_content)):',
          '    if row_has_content[y]:',
          '        started = True',
          '        last_content = y',
          '        blank_run = 0',
          '    elif started:',
          '        blank_run += 1',
          '        if blank_run >= 80:',
          '            break',
          'if last_content > 100:',
          '    y1 = min(arr.shape[0], last_content + 44)',
          '    im = im.crop((0, 0, arr.shape[1], y1))',
          'im.save(sys.argv[2], format="PNG", optimize=True)',
          'print(f"{im.size[0]}x{im.size[1]}")',
        ].join('\n');
        execFile(pythonBin, ['-c', cropPy, rawPngPath, finalPngPath], { timeout: 15000 }, (cerr, stdout) => {
          try { fs.unlinkSync(rawPngPath); } catch {}
          if (cerr || !fs.existsSync(finalPngPath)) {
            return resolve({ ok: false, error: (cerr && cerr.message) || 'crop-failed' });
          }
          resolve({ ok: true, dim: String(stdout || '').trim() });
        });
      },
    );
  });
}

function createXCardRenderer({ stackDir, log }) {
  const sharedHostDir = path.join(stackDir, 'llbot_config', 'shared_media');
  const sharedContainerDir = '/app/llbot/data/shared_media';
  const pythonBin = path.join(stackDir, 'media-venv', 'bin', 'python3');

  try { fs.mkdirSync(sharedHostDir, { recursive: true }); } catch {}

  async function renderCards({ tw, mainZh = '', quoteZh = '', translateProvider = '' }) {
    if (!fs.existsSync(CHROME_BIN)) {
      return { ok: false, error: 'chrome-not-installed', files: [] };
    }

    // Prefetch avatars & attached media images once in parallel for both Original & Translated cards
    const mainMediaUrls = (tw.mediaItems || []).slice(0, 4);
    const quoteMediaUrls = (tw.quote && tw.quote.mediaItems ? tw.quote.mediaItems : []).slice(0, 4);

    const [mainAvatar, quoteAvatar, mainMediaData, quoteMediaData] = await Promise.all([
      fetchAsDataUri(tw.avatarUrl),
      tw.quote ? fetchAsDataUri(tw.quote.avatarUrl) : Promise.resolve(''),
      Promise.all(mainMediaUrls.map(async (m) => ({ type: m.type, dataUri: await fetchAsDataUri(m.thumbUrl) }))),
      Promise.all(quoteMediaUrls.map(async (m) => ({ type: m.type, dataUri: await fetchAsDataUri(m.thumbUrl) }))),
    ]);

    const assets = {
      mainAvatar,
      quoteAvatar,
      mainMedia: mainMediaData.filter((x) => x.dataUri),
      quoteMedia: quoteMediaData.filter((x) => x.dataUri),
    };

    const ts = Date.now();
    const outFiles = [];

    // 1. Original Full Tweet Card (always generated)
    const origName = `xcard_${tw.id}_orig_${ts}.png`;
    const origHtmlPath = `/tmp/xcard_${tw.id}_orig_${ts}.html`;
    const origRawPath = `/tmp/xcard_${tw.id}_orig_raw_${ts}.png`;
    const origFinalPath = path.join(sharedHostDir, origName);
    fs.writeFileSync(origHtmlPath, buildTweetHtml({ tw, translated: false, assets }), 'utf8');
    const rOrig = await renderHtmlToPng({ htmlPath: origHtmlPath, rawPngPath: origRawPath, finalPngPath: origFinalPath, pythonBin });
    try { fs.unlinkSync(origHtmlPath); } catch {}
    if (rOrig.ok) {
      outFiles.push({
        kind: 'original',
        fileName: origName,
        hostPath: origFinalPath,
        containerUrl: `file://${sharedContainerDir}/${origName}`,
        dim: rOrig.dim,
      });
    }

    // 2. Translated Full Tweet Card (generated whenever foreign language translation exists)
    const hasTranslation = Boolean(mainZh || quoteZh);
    if (hasTranslation) {
      const providerLabel = /grok/i.test(translateProvider)
        ? `由 X 自带 Grok 翻译`
        : '由 Gemini 翻译';
      const trName = `xcard_${tw.id}_zh_${ts}.png`;
      const trHtmlPath = `/tmp/xcard_${tw.id}_zh_${ts}.html`;
      const trRawPath = `/tmp/xcard_${tw.id}_zh_raw_${ts}.png`;
      const trFinalPath = path.join(sharedHostDir, trName);
      fs.writeFileSync(
        trHtmlPath,
        buildTweetHtml({
          tw,
          translated: true,
          mainText: mainZh || tw.rawText,
          quoteText: quoteZh || (tw.quote ? tw.quote.rawText : ''),
          translateBadge: providerLabel,
          assets,
        }),
        'utf8',
      );
      const rTr = await renderHtmlToPng({ htmlPath: trHtmlPath, rawPngPath: trRawPath, finalPngPath: trFinalPath, pythonBin });
      try { fs.unlinkSync(trHtmlPath); } catch {}
      if (rTr.ok) {
        outFiles.push({
          kind: 'translated',
          fileName: trName,
          hostPath: trFinalPath,
          containerUrl: `file://${sharedContainerDir}/${trName}`,
          dim: rTr.dim,
        });
      }
    }

    if (log) log(`x_card rendered id=${tw.id} cards=${outFiles.length} (${outFiles.map((f) => `${f.kind}:${f.dim}`).join(', ')})`);
    return { ok: outFiles.length > 0, files: outFiles };
  }

  return { renderCards };
}

module.exports = { createXCardRenderer };
