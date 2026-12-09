'use strict';

/**
 * 通用出行路线规划直链生成器（route_planner.js）
 *
 * 设计目标：
 * - 默认优先使用 Google Maps，输出确定到「规划路线」且带精确本地墙钟时间戳的直链；
 * - 同时支持「按出发时间规划（depart）」与「按到达时间反搜出发时间（arrive）」；
 * - 提供可插拔地图供应商抽象（google / yahoo_jp / apple / amap / baidu），方便不同地区用户切换其他地图程序。
 */

const TRAVEL_MODES = new Set(['transit', 'driving', 'walking', 'bicycling']);

function normalizeTravelMode(mode) {
  const m = String(mode || '').trim().toLowerCase();
  if (m === 'car' || m === 'drive' || m === 'driving' || m === '0') return 'driving';
  if (m === 'bike' || m === 'ride' || m === 'cycling' || m === 'bicycling' || m === '1') return 'bicycling';
  if (m === 'walk' || m === 'walking' || m === '2') return 'walking';
  if (TRAVEL_MODES.has(m)) return m;
  return 'transit';
}

function normalizeTimeMode(mode) {
  const m = String(mode || '').trim().toLowerCase();
  if (m === 'arrive' || m === 'arrival' || m === 'arrive_by' || m === 'arr' || m === '1') return 'arrive';
  return 'depart';
}

function detectTimeModeFromText(text) {
  const s = String(text || '');
  if (/(?:到达|抵达|赶到|之前到|前要到|前到|点前到|分前到|点到|分到|到着|までに着|に着く|arrive\s*by|arrival|反推|反搜|倒推)/i.test(s)) {
    return 'arrive';
  }
  return 'depart';
}

function toValidDate(input) {
  if (input && typeof input.getTime === 'function' && Number.isFinite(input.getTime())) {
    return input;
  }
  if (typeof input === 'number' && Number.isFinite(input)) {
    const d = new Date(input);
    return Number.isFinite(d.getTime()) ? d : null;
  }
  if (typeof input === 'string' && input.trim()) {
    const s = input.trim();
    const m = s.match(/^(\d{4})[-\/](\d{1,2})[-\/](\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
    if (m) {
      const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4] || 0), Number(m[5] || 0), Number(m[6] || 0), 0);
      if (Number.isFinite(d.getTime())) return d;
    }
    const parsed = new Date(s);
    if (Number.isFinite(parsed.getTime())) return parsed;
  }
  return null;
}

function toLocalWallEpochSec(date) {
  const dt = toValidDate(date) || new Date();
  // Google Maps !7e2 本地墙钟模式：传入按当地年月日时分计算的 UTC 纪元秒
  return Math.floor(Date.UTC(
    dt.getFullYear(),
    dt.getMonth(),
    dt.getDate(),
    dt.getHours(),
    dt.getMinutes(),
    0
  ) / 1000);
}

function formatShortTimeLabel(date) {
  const dt = toValidDate(date);
  if (!dt) return '';
  const mm = String(dt.getMonth() + 1).padStart(2, '0');
  const dd = String(dt.getDate()).padStart(2, '0');
  const hh = String(dt.getHours()).padStart(2, '0');
  const mi = String(dt.getMinutes()).padStart(2, '0');
  return `${mm}-${dd} ${hh}:${mi}`;
}

function cleanPlace(value) {
  return String(value || '').replace(/[\r\n]+/g, ' ').trim();
}

const ROUTE_PROVIDERS = {
  google: {
    id: 'google',
    name: 'Google Maps',
    supportsTimestamp: true,
    supportsArriveBy: true,
    buildUrl({ origin, destination, time, timeMode = 'depart', travelMode = 'transit' }) {
      const o = cleanPlace(origin).replace(/\//g, ' ');
      const d = cleanPlace(destination).replace(/\//g, ' ');
      if (!o || !d) return '';
      const modeMap = { driving: '0', bicycling: '1', walking: '2', transit: '3' };
      const modeCode = modeMap[normalizeTravelMode(travelMode)] || '3';
      const typeCode = normalizeTimeMode(timeMode) === 'arrive' ? '1' : '0'; // 6e0=出发 6e1=到达反推
      const epoch = toLocalWallEpochSec(time || new Date());
      return `https://www.google.com/maps/dir/${encodeURIComponent(o)}/${encodeURIComponent(d)}/data=!4m6!4m5!2m3!6e${typeCode}!7e2!8j${epoch}!3e${modeCode}`;
    },
  },
  yahoo_jp: {
    id: 'yahoo_jp',
    name: 'Yahoo!乗換案内',
    supportsTimestamp: true,
    supportsArriveBy: true,
    buildUrl({ origin, destination, time, timeMode = 'depart' }) {
      const o = cleanPlace(origin);
      const d = cleanPlace(destination);
      if (!o || !d) return '';
      const dt = toValidDate(time) || new Date();
      const y = String(dt.getFullYear());
      const m = String(dt.getMonth() + 1).padStart(2, '0');
      const day = String(dt.getDate()).padStart(2, '0');
      const hh = String(dt.getHours()).padStart(2, '0');
      const mi = String(dt.getMinutes()).padStart(2, '0');
      const type = normalizeTimeMode(timeMode) === 'arrive' ? '4' : '1'; // 1=出発 4=到着
      return `https://transit.yahoo.co.jp/search/result?from=${encodeURIComponent(o)}&to=${encodeURIComponent(d)}&y=${y}&m=${m}&d=${day}&hh=${hh}&m1=${mi[0]}&m2=${mi[1]}&type=${type}`;
    },
  },
  apple: {
    id: 'apple',
    name: 'Apple Maps',
    supportsTimestamp: false,
    supportsArriveBy: false,
    buildUrl({ origin, destination, travelMode = 'transit' }) {
      const o = cleanPlace(origin);
      const d = cleanPlace(destination);
      if (!o || !d) return '';
      const dirflgMap = { driving: 'd', walking: 'w', bicycling: 'w', transit: 'r' };
      const dirflg = dirflgMap[normalizeTravelMode(travelMode)] || 'r';
      return `https://maps.apple.com/?saddr=${encodeURIComponent(o)}&daddr=${encodeURIComponent(d)}&dirflg=${dirflg}`;
    },
  },
  amap: {
    id: 'amap',
    name: '高德地图',
    supportsTimestamp: false,
    supportsArriveBy: false,
    buildUrl({ origin, destination, travelMode = 'transit' }) {
      const o = cleanPlace(origin);
      const d = cleanPlace(destination);
      if (!o || !d) return '';
      const modeMap = { driving: 'car', walking: 'walk', bicycling: 'ride', transit: 'bus' };
      const mode = modeMap[normalizeTravelMode(travelMode)] || 'bus';
      return `https://uri.amap.com/navigation?from=,,${encodeURIComponent(o)}&to=,,${encodeURIComponent(d)}&mode=${mode}&callnative=1`;
    },
  },
  baidu: {
    id: 'baidu',
    name: '百度地图',
    supportsTimestamp: false,
    supportsArriveBy: false,
    buildUrl({ origin, destination, travelMode = 'transit' }) {
      const o = cleanPlace(origin);
      const d = cleanPlace(destination);
      if (!o || !d) return '';
      const modeMap = { driving: 'driving', walking: 'walking', bicycling: 'riding', transit: 'transit' };
      const mode = modeMap[normalizeTravelMode(travelMode)] || 'transit';
      return `https://api.map.baidu.com/direction?origin=${encodeURIComponent(o)}&destination=${encodeURIComponent(d)}&mode=${mode}&output=html&src=fishpet`;
    },
  },
};

function normalizeProviderId(id) {
  const s = String(id || '').trim().toLowerCase();
  if (s === 'gmaps' || s === 'google_maps' || s === 'googlemaps' || s === '谷歌' || s === '谷歌地图') return 'google';
  if (s === 'yahoo' || s === 'yahoo_transit' || s === 'yahoojp' || s === '乗換案内') return 'yahoo_jp';
  if (s === 'apple_maps' || s === 'applemaps' || s === '苹果' || s === '苹果地图') return 'apple';
  if (s === 'gaode' || s === '高德' || s === '高德地图') return 'amap';
  if (s === 'baidu_maps' || s === '百度' || s === '百度地图') return 'baidu';
  return ROUTE_PROVIDERS[s] ? s : 'google';
}

function getProvider(id) {
  return ROUTE_PROVIDERS[normalizeProviderId(id)] || ROUTE_PROVIDERS.google;
}

function listProviders() {
  return Object.values(ROUTE_PROVIDERS).map((p) => ({
    id: p.id,
    name: p.name,
    supportsTimestamp: p.supportsTimestamp,
    supportsArriveBy: p.supportsArriveBy,
  }));
}

function parseRouteFromUrl(rawUrl) {
  const input = String(rawUrl || '').trim();
  if (!input) return null;
  let parsed;
  try { parsed = new URL(input); } catch { return null; }
  const host = (parsed.hostname || '').toLowerCase();
  const pathname = parsed.pathname || '';

  // 1. Google Maps
  if (/(?:^|\.)google\.[a-z.]+$/i.test(host) && /^\/maps\/dir\b/i.test(pathname)) {
    let origin = '';
    let destination = '';
    let travelMode = 'transit';
    let timeMode = '';
    if (parsed.searchParams.get('origin') || parsed.searchParams.get('destination')) {
      origin = cleanPlace(parsed.searchParams.get('origin'));
      destination = cleanPlace(parsed.searchParams.get('destination'));
      if (parsed.searchParams.get('travelmode')) {
        travelMode = normalizeTravelMode(parsed.searchParams.get('travelmode'));
      }
    } else {
      const segs = pathname.replace(/^\/maps\/dir\/?/i, '').split('/').filter(Boolean);
      const places = [];
      for (const seg of segs) {
        if (/^@|^data=/i.test(seg)) {
          const mMode = seg.match(/!3e([0-3])/);
          if (mMode) travelMode = normalizeTravelMode(mMode[1]);
          const mType = seg.match(/!6e([01])/);
          if (mType) timeMode = mType[1] === '1' ? 'arrive' : 'depart';
          continue;
        }
        try { places.push(decodeURIComponent(seg).replace(/\+/g, ' ').trim()); }
        catch { places.push(seg.trim()); }
      }
      if (places.length >= 2) {
        origin = cleanPlace(places[0]);
        destination = cleanPlace(places[places.length - 1]);
      }
    }
    if (origin && destination) {
      return { provider: 'google', origin, destination, travelMode, timeMode };
    }
  }

  // 2. Yahoo!乗換案内
  if (/transit\.yahoo\.co\.jp$/i.test(host)) {
    const origin = cleanPlace(parsed.searchParams.get('from'));
    const destination = cleanPlace(parsed.searchParams.get('to'));
    if (origin && destination) {
      const t = parsed.searchParams.get('type');
      return {
        provider: 'yahoo_jp',
        origin,
        destination,
        travelMode: 'transit',
        timeMode: t === '4' ? 'arrive' : (t === '1' ? 'depart' : ''),
      };
    }
  }

  // 3. Apple Maps
  if (/maps\.apple\.com$/i.test(host)) {
    const origin = cleanPlace(parsed.searchParams.get('saddr'));
    const destination = cleanPlace(parsed.searchParams.get('daddr'));
    if (origin && destination) {
      const flg = (parsed.searchParams.get('dirflg') || '').toLowerCase();
      const travelMode = flg === 'd' ? 'driving' : (flg === 'w' ? 'walking' : 'transit');
      return { provider: 'apple', origin, destination, travelMode, timeMode: '' };
    }
  }

  // 4. 高德地图
  if (/uri\.amap\.com$/i.test(host)) {
    const fromParts = String(parsed.searchParams.get('from') || '').split(',');
    const toParts = String(parsed.searchParams.get('to') || '').split(',');
    const origin = cleanPlace(fromParts[fromParts.length - 1]);
    const destination = cleanPlace(toParts[toParts.length - 1]);
    if (origin && destination) {
      return {
        provider: 'amap',
        origin,
        destination,
        travelMode: normalizeTravelMode(parsed.searchParams.get('mode') || 'transit'),
        timeMode: '',
      };
    }
  }

  // 5. 百度地图
  if (/api\.map\.baidu\.com$/i.test(host)) {
    const origin = cleanPlace(parsed.searchParams.get('origin'));
    const destination = cleanPlace(parsed.searchParams.get('destination'));
    if (origin && destination) {
      return {
        provider: 'baidu',
        origin,
        destination,
        travelMode: normalizeTravelMode(parsed.searchParams.get('mode') || 'transit'),
        timeMode: '',
      };
    }
  }

  return null;
}

function buildRoutePlanUrl(options = {}) {
  const provider = getProvider(options.provider || 'google');
  const origin = cleanPlace(options.origin);
  const destination = cleanPlace(options.destination || options.dest);
  if (!origin || !destination) {
    return { ok: false, error: 'missing-origin-or-destination', url: '' };
  }
  const timeMode = normalizeTimeMode(options.timeMode || (options.arrivalTime ? 'arrive' : 'depart'));
  const travelMode = normalizeTravelMode(options.travelMode || 'transit');
  const targetTime = toValidDate(timeMode === 'arrive' ? (options.arrivalTime || options.time) : (options.departureTime || options.time)) || new Date();
  const url = provider.buildUrl({
    origin,
    destination,
    time: targetTime,
    timeMode,
    travelMode,
  });
  const shortTime = formatShortTimeLabel(targetTime);
  const modeLabel = timeMode === 'arrive' ? '到达反推' : '出发';
  return {
    ok: Boolean(url),
    provider: provider.id,
    providerName: provider.name,
    origin,
    destination,
    timeMode,
    travelMode,
    time: targetTime,
    timeLabel: shortTime ? `${shortTime} ${modeLabel}` : modeLabel,
    supportsTimestamp: provider.supportsTimestamp,
    supportsArriveBy: provider.supportsArriveBy,
    url,
  };
}

/**
 * 升级已有地图链接（默认保留/归一到 Google Maps，若显式指定 preferredProvider 可切换供应商）。
 * 支持按出发时间（depart）或到达时间反推（arrive）补全精确时间戳。
 */
function upgradeRouteUrl(rawUrl, options = {}) {
  const input = String(rawUrl || '').trim();
  if (!input) return { ok: false, url: '', upgraded: false };
  const parsed = parseRouteFromUrl(input);
  if (!parsed) {
    return { ok: true, url: input, upgraded: false, provider: '', providerName: '' };
  }
  const useProvider = options.preferredProvider
    ? normalizeProviderId(options.preferredProvider)
    : (parsed.provider || 'google');
  const inferredTimeMode = options.timeMode
    ? normalizeTimeMode(options.timeMode)
    : (parsed.timeMode || (options.arrivalTime ? 'arrive' : 'depart'));
  const targetTime = inferredTimeMode === 'arrive'
    ? (options.arrivalTime || options.time || options.departureTime)
    : (options.departureTime || options.time || options.arrivalTime);
  const built = buildRoutePlanUrl({
    provider: useProvider,
    origin: parsed.origin,
    destination: parsed.destination,
    time: targetTime,
    timeMode: inferredTimeMode,
    travelMode: options.travelMode || parsed.travelMode || 'transit',
  });
  if (!built.ok) {
    return { ok: true, url: input, upgraded: false, provider: parsed.provider };
  }
  return { ...built, upgraded: built.url !== input };
}

module.exports = {
  ROUTE_PROVIDERS,
  normalizeProviderId,
  normalizeTravelMode,
  normalizeTimeMode,
  detectTimeModeFromText,
  toLocalWallEpochSec,
  getProvider,
  listProviders,
  parseRouteFromUrl,
  buildRoutePlanUrl,
  upgradeRouteUrl,
};
