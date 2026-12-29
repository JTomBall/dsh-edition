'use strict';

/**
 * Public-Only Sandboxed Tools for QQ Bot
 * --------------------------------------
 * Zero access to private user files, home location, finance, health, or HA.
 * Capabilities:
 *   1. City Weather (Open-Meteo Geocoding + Forecast, city required)
 *   2. Bilibili-only Game Guide Search (with anonymous buvid3 + 30m cache)
 *   3. Bilibili Shortlink (b23.tv / BV / QQ mini-app JSON card) Auto-Parser (5m per-group dedup)
 *   4. X / Twitter Link Safe Auto-Parser (fxtwitter API + sensitive media flag)
 *   5. Overseas Reverse Image / Anime Search (SauceNAO -> trace.moe -> Ascii2D link)
 *   6. Public Gacha Game Calendar & Info (no personal UID / spend)
 */

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const WMO_LABELS = {
  0: '晴', 1: '大部晴朗', 2: '多云', 3: '阴',
  45: '雾', 48: '冻雾',
  51: '小毛毛雨', 53: '毛毛雨', 55: '大毛毛雨',
  61: '小雨', 63: '中雨', 65: '大雨',
  71: '小雪', 73: '中雪', 75: '大雪',
  80: '阵雨', 81: '较强阵雨', 82: '强阵雨',
  95: '雷阵雨', 96: '雷阵雨伴冰雹', 99: '强雷暴冰雹',
};

const biliCache = new Map(); // query -> { at, data }
const biliDedup = new Map(); // groupId:bvid -> at
const xDedup = new Map();    // groupId:tweetId -> at

let cachedBuvidCookie = '';
let cachedBuvidAt = 0;

async function getBiliAnonymousCookie() {
  if (cachedBuvidCookie && (Date.now() - cachedBuvidAt) < 12 * 3600 * 1000) {
    return cachedBuvidCookie;
  }
  try {
    const res = await fetch('https://api.bilibili.com/x/frontend/finger/spi', {
      headers: { 'User-Agent': UA, Referer: 'https://www.bilibili.com/' },
      signal: AbortSignal.timeout(8000),
    });
    const j = await res.json();
    const b3 = j && j.data && j.data.b_3;
    const b4 = j && j.data && j.data.b_4;
    if (b3) {
      cachedBuvidCookie = `buvid3=${b3};${b4 ? ` buvid4=${b4};` : ''}`;
      cachedBuvidAt = Date.now();
      return cachedBuvidCookie;
    }
  } catch {}
  return 'buvid3=00000000-0000-0000-0000-000000000000infoc;';
}

function formatNumWan(n) {
  const v = Number(n) || 0;
  if (v >= 10000) return (v / 10000).toFixed(1).replace(/\.0$/, '') + '万';
  return String(v);
}

function formatDurationSec(sec) {
  const s = Math.max(0, Math.round(Number(sec) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
  return `${m}:${String(r).padStart(2, '0')}`;
}

// 1. Public City Weather (Open-Meteo)
async function fetchCityWeather(cityRaw) {
  const city = String(cityRaw || '').trim().replace(/(?:今天|明天|后天|现在|实时)?(?:的)?天气.*$/g, '').trim();
  if (!city || city.length > 32) {
    return { ok: false, error: '请告诉我具体想查哪个城市的天气哦（例如：东京天气、上海天气）' };
  }
  try {
    const geoUrl = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}&count=3&language=zh&format=json`;
    const geoRes = await fetch(geoUrl, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(8000) });
    const geo = await geoRes.json();
    const place = geo && Array.isArray(geo.results) && geo.results[0];
    if (!place) return { ok: false, error: `没找到「${city}」的公开气象站点，换个常见城市名试试？` };

    const wxUrl = `https://api.open-meteo.com/v1/forecast?latitude=${place.latitude}&longitude=${place.longitude}`
      + `&current=temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m`
      + `&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max`
      + `&timezone=auto&forecast_days=3`;
    const wxRes = await fetch(wxUrl, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(8000) });
    const wx = await wxRes.json();
    const cur = wx.current || {};
    const d = wx.daily || {};
    const label = WMO_LABELS[cur.weather_code] || '多云';
    const placeName = [place.name, place.admin1, place.country].filter(Boolean).slice(0, 2).join(' · ');
    const lines = [
      `🌤 ${placeName} 实时天气`,
      `• 当前：${label}，${Math.round(cur.temperature_2m)}°C（体感 ${Math.round(cur.apparent_temperature)}°C），湿度 ${cur.relative_humidity_2m}%，风速 ${Math.round(cur.wind_speed_10m)} km/h`,
    ];
    if (Array.isArray(d.time)) {
      const tags = ['今天', '明天', '后天'];
      for (let i = 0; i < Math.min(3, d.time.length); i++) {
        const dl = WMO_LABELS[d.weather_code[i]] || '多云';
        const pop = d.precipitation_probability_max ? d.precipitation_probability_max[i] : null;
        lines.push(`• ${tags[i]}（${d.time[i].slice(5)}）：${dl}，${Math.round(d.temperature_2m_min[i])}~${Math.round(d.temperature_2m_max[i])}°C${pop != null ? `，降水概率 ${pop}%` : ''}`);
      }
    }
    return { ok: true, text: lines.join('\n') };
  } catch (e) {
    return { ok: false, error: '天气查询超时了，稍后再试试～' };
  }
}

// 2. Bilibili-Only Game Guide Search
async function searchBilibiliGuides(rawQuery, { limit = 4 } = {}) {
  const q = String(rawQuery || '').trim();
  if (!q) return { ok: false, error: '告诉我游戏名+想查的攻略关键词，我帮你去 B 站翻高赞视频！' };
  const key = q.toLowerCase();
  const cached = biliCache.get(key);
  if (cached && (Date.now() - cached.at) < 30 * 60 * 1000) {
    return cached.data;
  }
  const keyword = /攻略|配队|养成|机制|测评|开荒|手法|教程/.test(q) ? q : `${q} 攻略`;
  try {
    const cookie = await getBiliAnonymousCookie();
    const url = `https://api.bilibili.com/x/web-interface/search/type?search_type=video&keyword=${encodeURIComponent(keyword)}&order=totalrank&page=1&page_size=12`;
    const res = await fetch(url, {
      headers: {
        'User-Agent': UA,
        Referer: 'https://search.bilibili.com/',
        Cookie: cookie,
      },
      signal: AbortSignal.timeout(10000),
    });
    const j = await res.json();
    const list = (j && j.data && Array.isArray(j.data.result)) ? j.data.result : [];
    const cleaned = list
      .filter((v) => v && v.bvid && Number(v.play || 0) >= 1000)
      .map((v) => ({
        bvid: v.bvid,
        title: String(v.title || '').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').trim(),
        author: String(v.author || '').trim(),
        play: Number(v.play || 0),
        like: Number(v.like || 0),
        duration: String(v.duration || ''),
        pubdate: v.pubdate ? new Date(v.pubdate * 1000).toISOString().slice(0, 10) : '',
        url: `https://www.bilibili.com/video/${v.bvid}`,
      }))
      .sort((a, b) => (b.play * 0.6 + b.like * 25) - (a.play * 0.6 + a.like * 25))
      .slice(0, limit);

    if (!cleaned.length) {
      return { ok: false, error: `B 站暂时没翻到「${keyword}」的高赞攻略，换个具体角色/关卡名试试？` };
    }
    const lines = [`🎮 B 站「${q}」精选攻略推荐：`];
    cleaned.forEach((v, idx) => {
      lines.push(`${idx + 1}. ${v.title}`);
      lines.push(`   UP：${v.author}｜播放 ${formatNumWan(v.play)}｜时长 ${v.duration}${v.pubdate ? `｜${v.pubdate}` : ''}`);
      lines.push(`   ${v.url}`);
    });
    const out = { ok: true, items: cleaned, text: lines.join('\n') };
    biliCache.set(key, { at: Date.now(), data: out });
    return out;
  } catch (e) {
    return { ok: false, error: 'B 站接口刚才波动了一下，稍后再查～' };
  }
}

// 3. Bilibili Shortlink / BV / QQ Mini-App Card Resolver
function normalizeEscapedUrls(rawText) {
  return String(rawText || '').replace(/\\+\//g, '/').replace(/&amp;/g, '&');
}

function extractBiliTargets(rawText) {
  const s = normalizeEscapedUrls(rawText);
  const b23 = s.match(/https?:\/\/(?:b23\.tv|bili2233\.cn)\/[A-Za-z0-9]+/i);
  const bv = s.match(/\b(BV1[0-9A-Za-z]{9})\b/);
  return {
    shortUrl: b23 ? b23[0] : '',
    bvid: bv ? bv[1] : '',
  };
}

async function resolveBilibiliLink(rawText, groupId = '', { skipDedup = false } = {}) {
  const { shortUrl, bvid: directBv } = extractBiliTargets(rawText);
  let bvid = directBv;
  try {
    if (!bvid && shortUrl) {
      const res = await fetch(shortUrl, {
        method: 'GET',
        redirect: 'follow',
        headers: { 'User-Agent': UA },
        signal: AbortSignal.timeout(8000),
      });
      const finalUrl = res.url || '';
      const m = finalUrl.match(/\b(BV1[0-9A-Za-z]{9})\b/);
      if (m) bvid = m[1];
    }
    if (!bvid) return null;

    const dedupKey = `${groupId || 'dm'}:${bvid}`;
    const lastAt = biliDedup.get(dedupKey) || 0;
    if (!skipDedup && Date.now() - lastAt < 5 * 60 * 1000) {
      return { ok: true, skippedDedup: true, bvid };
    }

    const cookie = await getBiliAnonymousCookie();
    const viewRes = await fetch(`https://api.bilibili.com/x/web-interface/view?bvid=${encodeURIComponent(bvid)}`, {
      headers: { 'User-Agent': UA, Referer: 'https://www.bilibili.com/', Cookie: cookie },
      signal: AbortSignal.timeout(8000),
    });
    const j = await viewRes.json();
    if (!j || j.code !== 0 || !j.data) return null;

    biliDedup.set(dedupKey, Date.now());
    const d = j.data;
    const st = d.stat || {};
    const desc = String(d.desc || '').replace(/\s+/g, ' ').trim().slice(0, 90);
    const cleanUrl = `https://www.bilibili.com/video/${bvid}`;
    const lines = [
      `📺 B站视频解析：${d.title}`,
      `UP：${(d.owner && d.owner.name) || '未知'}｜时长 ${formatDurationSec(d.duration)}｜分区 ${d.tname || ''}`,
      `播放 ${formatNumWan(st.view)}｜点赞 ${formatNumWan(st.like)}｜投币 ${formatNumWan(st.coin)}｜收藏 ${formatNumWan(st.favorite)}`,
      desc ? `简介：${desc}${String(d.desc || '').length > 90 ? '…' : ''}` : '',
      cleanUrl,
    ].filter(Boolean);

    return {
      ok: true,
      bvid,
      title: d.title,
      coverUrl: d.pic || '',
      cleanUrl,
      text: lines.join('\n'),
    };
  } catch {
    return null;
  }
}

// 4. X / Twitter Safe Link Parser (fxtwitter public API)
function extractXStatus(rawText) {
  const s = normalizeEscapedUrls(rawText);
  const m = s.match(/https?:\/\/(?:www\.|mobile\.)?(?:x\.com|twitter\.com)\/([A-Za-z0-9_]{1,30})\/status\/(\d{10,25})/i);
  if (!m) return null;
  return { user: m[1], id: m[2], url: `https://x.com/${m[1]}/status/${m[2]}` };
}

function mapTweetObject(tw, fallbackUser, fallbackId) {
  const mediaAll = (tw.media && Array.isArray(tw.media.all)) ? tw.media.all : [];
  const videosList = (tw.media && Array.isArray(tw.media.videos))
    ? tw.media.videos
    : mediaAll.filter((m) => m.type === 'video' || m.type === 'gif');
  const extractBestMp4 = (v) => {
    if (!v) return '';
    const mp4Variants = (Array.isArray(v.variants) ? v.variants : [])
      .filter((x) => x && x.url && /mp4/i.test(x.content_type || x.url))
      .sort((a, b) => (Number(b.bitrate) || 0) - (Number(a.bitrate) || 0));
    return (mp4Variants[0] && mp4Variants[0].url) || v.url || '';
  };
  const videoItems = videosList.map((v, idx) => ({
    index: idx + 1,
    url: extractBestMp4(v),
    width: Number(v.width || 0),
    height: Number(v.height || 0),
    duration: Number(v.duration || 0),
    type: v.type || 'video',
    thumbUrl: v.thumbnail_url || '',
  })).filter((v) => v.url);
  const firstVideo = videoItems[0] || null;
  const videoUrl = firstVideo ? firstVideo.url : '';
  const firstPhoto = mediaAll.find((m) => m.type === 'photo') || mediaAll[0] || null;
  const imageUrl = firstPhoto ? (firstPhoto.thumbnail_url || firstPhoto.url || '') : '';
  const mediaItems = mediaAll.map((m) => ({
    type: m.type || 'photo',
    thumbUrl: m.thumbnail_url || m.url || '',
    url: m.url || '',
  })).filter((m) => m.thumbUrl);

  const screenName = (tw.author && tw.author.screen_name) || fallbackUser || '';
  const tid = String(tw.id || fallbackId || '');
  const tr = tw.translation && tw.translation.text ? {
    text: String(tw.translation.text).trim(),
    provider: String(tw.translation.provider || 'grok'),
    sourceLang: String(tw.translation.source_lang || tw.lang || ''),
  } : null;

  return {
    ok: true,
    id: tid,
    url: tw.url || (screenName && tid ? `https://x.com/${screenName}/status/${tid}` : ''),
    authorName: (tw.author && tw.author.name) || screenName,
    screenName,
    avatarUrl: (tw.author && tw.author.avatar_url) || '',
    createdAt: tw.created_at || '',
    rawText: String(tw.text || '').trim(),
    lang: tw.lang || '',
    likes: tw.likes || 0,
    retweets: tw.retweets || 0,
    replies: tw.replies || 0,
    views: tw.views || 0,
    possiblySensitive: Boolean(tw.possibly_sensitive),
    mediaCount: mediaAll.length,
    mediaType: firstVideo ? firstVideo.type : (firstPhoto ? firstPhoto.type : ''),
    imageUrl,
    mediaItems,
    videoItems,
    videoUrl,
    videoWidth: firstVideo ? firstVideo.width : 0,
    videoHeight: firstVideo ? firstVideo.height : 0,
    videoDuration: firstVideo ? firstVideo.duration : 0,
    translation: tr,
  };
}

async function resolveXLink(rawText, groupId = '', { skipDedup = false } = {}) {
  const hit = extractXStatus(rawText);
  if (!hit) return null;
  const dedupKey = `${groupId || 'dm'}:${hit.id}`;
  const lastAt = xDedup.get(dedupKey) || 0;
  if (!skipDedup && Date.now() - lastAt < 5 * 60 * 1000) {
    return { ok: true, skippedDedup: true, id: hit.id };
  }
  try {
    // Request `/zh` endpoint so FxTwitter returns X's native Grok Chinese translation when available!
    const res = await fetch(`https://api.fxtwitter.com/${encodeURIComponent(hit.user)}/status/${hit.id}/zh`, {
      headers: { 'User-Agent': UA },
      signal: AbortSignal.timeout(12000),
    });
    if (!res.ok) return null;
    const j = await res.json();
    const tw = j && j.tweet;
    if (!tw) return null;
    xDedup.set(dedupKey, Date.now());

    const mapped = mapTweetObject(tw, hit.user, hit.id);
    if (tw.quote) {
      let qMapped = mapTweetObject(tw.quote, '', '');
      // If quoted tweet is also foreign and lacks translation, fetch its native Grok `/zh` translation too!
      if (qMapped.rawText && qMapped.lang && !/^zh/i.test(qMapped.lang) && !qMapped.translation && qMapped.screenName && qMapped.id) {
        try {
          const qr = await fetch(`https://api.fxtwitter.com/${encodeURIComponent(qMapped.screenName)}/status/${qMapped.id}/zh`, {
            headers: { 'User-Agent': UA },
            signal: AbortSignal.timeout(8000),
          });
          if (qr.ok) {
            const qj = await qr.json();
            if (qj && qj.tweet) qMapped = mapTweetObject(qj.tweet, qMapped.screenName, qMapped.id);
          }
        } catch {}
      }
      mapped.quote = qMapped;
    }
    return mapped;
  } catch {
    return null;
  }
}

// 5. Overseas Reverse Image / Anime Search (SauceNAO -> trace.moe -> Ascii2D)
async function reverseImageSearch(imageUrl, { saucenaoApiKey = '' } = {}) {
  const url = String(imageUrl || '').trim();
  if (!url) return { ok: false, error: '没拿到图片链接，试试重新发图或引用原图再 @我 搜图哦～' };

  const findings = [];
  let isAdult = false;
  let previewThumb = '';
  let extUrls = [];

  // Tier 1: SauceNAO (best for Pixiv / Twitter / Doujin art)
  if (saucenaoApiKey) {
    try {
      const snUrl = `https://saucenao.com/search.php?db=999&output_type=2&numres=3&api_key=${encodeURIComponent(saucenaoApiKey)}&url=${encodeURIComponent(url)}`;
      const res = await fetch(snUrl, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(12000) });
      const j = await res.json();
      const top = (j && Array.isArray(j.results)) ? j.results[0] : null;
      if (top && top.header && Number(top.header.similarity) >= 65) {
        const sim = Number(top.header.similarity).toFixed(1);
        const d = top.data || {};
        const title = d.title || d.source || d.jp_name || d.eng_name || d.material || '未知作品';
        const author = d.member_name || d.author_name || d.creator || d.twitter_user_handle || '';
        const pid = d.pixiv_id ? `Pixiv ID: ${d.pixiv_id}` : (d.tweet_id ? `Tweet ID: ${d.tweet_id}` : '');
        if (Array.isArray(d.ext_urls)) extUrls.push(...d.ext_urls);
        if (Number(top.header.hidden) > 0 || /r-?18|nsfw|hentai|fakku|e-hentai|nhentai|danbooru|gelbooru/i.test(JSON.stringify(top))) {
          isAdult = true;
        }
        previewThumb = top.header.thumbnail || '';
        findings.push(`🎨 插画出处（SauceNAO 相似度 ${sim}%）：\n• 作品：${title}${author ? `\n• 画师：${author}` : ''}${pid ? `\n• 编号：${pid}` : ''}`);
      }
    } catch {}
  }

  // Tier 2: trace.moe (free, no key — exact anime episode + timestamp)
  try {
    const tmUrl = `https://api.trace.moe/search?anilistInfo&url=${encodeURIComponent(url)}`;
    const res = await fetch(tmUrl, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(12000) });
    const j = await res.json();
    const top = (j && Array.isArray(j.result)) ? j.result[0] : null;
    if (top && Number(top.similarity) >= 0.85) {
      const sim = (Number(top.similarity) * 100).toFixed(1);
      const info = top.anilist || {};
      const title = (info.title && (info.title.native || info.title.romaji || info.title.english)) || top.filename || '未知番剧';
      if (info.isAdult) isAdult = true;
      const ts = formatDurationSec(top.from || 0);
      if (!previewThumb && top.image) previewThumb = top.image;
      findings.push(`🎬 番剧截图（trace.moe 相似度 ${sim}%）：\n• 番名：${title}\n• 位置：第 ${top.episode || '?'} 集 · ${ts}`);
    }
  } catch {}

  const ascii2dLink = `https://ascii2d.net/search/url/${encodeURIComponent(url)}`;
  if (!findings.length) {
    return {
      ok: true,
      found: false,
      isAdult: false,
      text: `🔍 刚才用 trace.moe${saucenaoApiKey ? ' + SauceNAO' : ''} 扫了一圈没找到高置信度匹配（可能是裁剪图、表情包或最新推特图）。\n可以点 Ascii2D 特征检索看看：\n${ascii2dLink}`,
    };
  }

  const safeTextOnly = findings.join('\n\n') + (isAdult ? '\n（检测到敏感/R-18标签，已自动屏蔽原图与外链）' : (extUrls.length ? `\n直链：${extUrls[0]}` : ''));
  return {
    ok: true,
    found: true,
    isAdult,
    previewThumb,
    extUrls,
    safeTextOnly,
    fullText: findings.join('\n\n') + (extUrls.length ? `\n外链：\n${extUrls.slice(0, 2).join('\n')}` : ''),
  };
}

// 6. SafeSearch Online Meme / Reaction Image Fetcher (strict adlt=strict, real bytes verified)
const WATERMARK_HOST_RE = /(?:699pic|qiantucdn|58pic|vcg\.com|veer\.com|shutterstock|istockphoto|dreamstime|alamy|123rf|nipic|ibaotu|tukuppt)/i;

async function searchSafeImages(query, { maxCount = 2 } = {}) {
  const rawQ = String(query || '').trim();
  if (!rawQ) return { ok: false, images: [], error: 'empty-query' };
  const q = rawQ
    .replace(/大肥鱼/g, '可爱 蓝鲸 萌')
    .replace(/哈基米/g, '紫毛 猫娘 可爱');
  try {
    const url = `https://www.bing.com/images/async?q=${encodeURIComponent(q)}&first=0&count=18&adlt=strict`;
    const res = await fetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        'Accept-Language': 'zh-CN,zh;q=0.9',
      },
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) return { ok: false, images: [], error: `bing-http-${res.status}` };
    const html = await res.text();
    const candidates = [];
    for (const m of html.matchAll(/murl&quot;:&quot;(https?:\/\/[^&"]+)&quot;/g)) {
      const u = m[1].replace(/\\u002f/gi, '/');
      if (!WATERMARK_HOST_RE.test(u) && !candidates.includes(u)) {
        candidates.push(u);
      }
    }
    const verified = [];
    for (const cand of candidates.slice(0, 10)) {
      if (verified.length >= Math.max(1, Math.min(3, maxCount))) break;
      try {
        const ir = await fetch(cand, {
          redirect: 'follow',
          headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)' },
          signal: AbortSignal.timeout(7000),
        });
        if (!ir.ok) continue;
        const ct = String(ir.headers.get('content-type') || '').toLowerCase();
        if (!/^image\/(jpeg|jpg|png|gif|webp)/i.test(ct)) continue;
        const buf = Buffer.from(await ir.arrayBuffer());
        if (buf.length < 3072 || buf.length > 5.5 * 1024 * 1024) continue;
        verified.push({
          url: cand,
          mime: ct.split(';')[0],
          size: buf.length,
          base64Uri: `base64://${buf.toString('base64')}`,
        });
      } catch {}
    }
    return { ok: verified.length > 0, query: q, images: verified };
  } catch (e) {
    return { ok: false, images: [], error: String((e && e.message) || e) };
  }
}

// 7. Public Gacha Calendar Summary (read-only public release/event info, zero personal data)
const PUBLIC_GACHA_INFO = [
  '• 原神 / 崩坏：星穹铁道 / 绝区零：6周大版本循环，前瞻直播通常在版本更新前12天周五晚间。',
  '• 鸣潮 / 明日方舟 / 碧蓝档案 / 胜利女神 NIKKE / 蓝色星原：旅谣 / 白银之城：支持指定游戏名让我去 B 站查最新卡池测评、前瞻汇总或角色攻略！',
];

function getPublicGachaIntro() {
  return '🎲 公开二游情报站（沙盒模式）：\n' + PUBLIC_GACHA_INFO.join('\n') + '\n直接喊「@大肥鱼 查 XXX 攻略 / 最新版本」我帮你去 B 站翻高赞视频！';
}

module.exports = {
  fetchCityWeather,
  searchBilibiliGuides,
  extractBiliTargets,
  resolveBilibiliLink,
  extractXStatus,
  resolveXLink,
  reverseImageSearch,
  searchSafeImages,
  getPublicGachaIntro,
};
