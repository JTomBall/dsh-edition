/* ===========================================================================
 * 大肥鱼 Mac mini 永续中枢 —— 日本生活三合一实时守护模块 (jp_life_guard.js)
 * ---------------------------------------------------------------------------
 * 1) 🚨 实时地震速报 (P2P地震情報 v2 WebSocket + REST)
 *    - 监测 EEW 紧急地震速报 (code=556) 与地震情报 (code=551)
 *    - 目标区域震度 >= 3 时毫秒回调触发全屋应急开灯 + MR3 原声警报 + Bark 穿透强响
 * 2) 🚃 东京/关东电车延误守门员 (Yahoo!路線情報 関東实时运行情报)
 *    - 工作日早高峰每 5 分钟巡检关注线路；一旦延误/停运立刻报警并提醒提前出门绕行
 * 3) 🌧️ 15 分钟级高精度雨云雷达 (Open-Meteo minutely_15)
 *    - 精准判断未来 4 小时降水起止时间，为洗衣机晾衣/烘干与出门带伞提供决策建议
 * =========================================================================== */
'use strict';

const fs = require('fs');
const path = require('path');

const P2P_WS_URL = 'wss://api.p2pquake.net/v2/ws';
const P2P_HISTORY_URL = 'https://api.p2pquake.net/v2/history?codes=551&limit=5';
const YAHOO_KANTO_TRAIN_URL = 'https://transit.yahoo.co.jp/diainfo/area/4';
const ODPT_TOEI_ASAKUSA_URL = 'https://api-public.odpt.org/api/v4/odpt:Train?odpt:railway=odpt.Railway:Toei.Asakusa';
const ODPT_TOEI_SHINJUKU_URL = 'https://api-public.odpt.org/api/v4/odpt:Train?odpt:railway=odpt.Railway:Toei.Shinjuku';
const HOKUSO_EMGC_URL = 'https://www.hokuso-railway.co.jp/data/train_info/emgc.js';
const routePlanner = require(path.resolve(__dirname, '..', 'app', 'route_planner'));

const SCALE_LABEL = {
  10: '震度1',
  20: '震度2',
  30: '震度3',
  40: '震度4',
  45: '震度5弱',
  50: '震度5強',
  55: '震度6弱',
  60: '震度6強',
  70: '震度7',
};

function scaleToText(scale) {
  return SCALE_LABEL[Number(scale)] || (scale > 0 ? `震度${Math.round(scale / 10)}` : '不明');
}

function createJpLifeGuard(options = {}) {
  const storageFile = options.storageFile || '';
  const onQuakeAlert = typeof options.onQuakeAlert === 'function' ? options.onQuakeAlert : () => {};
  const onTrainDelayAlert = typeof options.onTrainDelayAlert === 'function' ? options.onTrainDelayAlert : () => {};
  const log = typeof options.log === 'function' ? options.log : () => {};

  const defCfg = {
    latitude: 35.7926, // 千葉県白井市堀込（401室坐标，雨云雷达精准到家门口）
    longitude: 140.0566,
    areaLabel: '白井・千葉ニュータウン',
    destLatitude: 35.6989, // 千代田区 神保町・水道橋 一线中点坐标
    destLongitude: 139.7556,
    destAreaLabel: '神保町・水道橋',
    commuteMinutes: 75, // 从白井出发经東日本橋/馬喰横山抵达神保町/水道橋约 75 分钟
    commuteRouteLabel: '白井 → 東日本橋/馬喰横山 → 神保町',
    quakeMinScale: 30, // 默认震度 3 (30) 及以上触发全屋避险
    quakeAreaKeywords: ['千葉', '東京', '埼玉', '神奈川', '関東'],
    watchLines: ['北総線', '京成成田スカイアクセス線', '京成押上線', '都営浅草線', '都営新宿線'],
    microDelayAlertMin: 5, // ODPT 实时列车位置捕捉到 ≥5 分钟微延误（Yahoo <15分不报的盲区）即触发预警
    trainAlertMorningOnly: false,
  };

  let config = (() => {
    try {
      if (storageFile && fs.existsSync(storageFile)) {
        const raw = JSON.parse(fs.readFileSync(storageFile, 'utf8'));
        if (raw && typeof raw === 'object') {
          return {
            ...defCfg,
            ...raw,
            quakeAreaKeywords: Array.isArray(raw.quakeAreaKeywords) ? raw.quakeAreaKeywords : defCfg.quakeAreaKeywords,
            watchLines: Array.isArray(raw.watchLines) ? raw.watchLines : defCfg.watchLines,
          };
        }
      }
    } catch {}
    return { ...defCfg };
  })();

  function saveConfig() {
    if (!storageFile) return;
    try {
      fs.mkdirSync(path.dirname(storageFile), { recursive: true });
      fs.writeFileSync(storageFile, JSON.stringify(config, null, 2), 'utf8');
    } catch {}
  }

  // ==================== 1. 实时地震速报 (P2P地震情報) ====================
  let ws = null;
  let wsReconnectTimer = null;
  let wsReconnectAttempt = 0;
  let stopped = false;
  const seenQuakeIds = new Set();

  function parseQuakeEvent(obj) {
    if (!obj || typeof obj !== 'object') return null;
    const code = Number(obj.code);
    if (code !== 551 && code !== 556) return null;
    const id = String(obj.id || `${code}:${obj.time || Date.now()}`);
    if (seenQuakeIds.has(id)) return null;

    const eq = obj.earthquake || {};
    const hypo = eq.hypocenter || {};
    const maxScale = Number(eq.maxScale || 0);
    const place = String(hypo.name || '日本近海');
    const mag = hypo.magnitude != null && Number(hypo.magnitude) > 0 ? `M${Number(hypo.magnitude).toFixed(1)}` : '';
    const depth = hypo.depth != null && Number(hypo.depth) >= 0 ? `深さ${hypo.depth}km` : '';

    // 判断是否影响关注区域（EEW 紧急地震速报检查 areas；551 地震情报检查 points）
    const areaKeys = config.quakeAreaKeywords || defCfg.quakeAreaKeywords;
    let localScale = 0;
    const matchedAreas = new Set();
    if (code === 556 && Array.isArray(obj.areas)) {
      for (const a of obj.areas) {
        const nm = String((a && (a.pref || a.name)) || '');
        if (areaKeys.some((k) => nm.includes(k))) {
          matchedAreas.add(nm);
          localScale = Math.max(localScale, Number(a.scaleTo || a.scaleFrom || maxScale || 30));
        }
      }
    } else if (code === 551 && Array.isArray(obj.points)) {
      for (const pt of obj.points) {
        const nm = String((pt && (pt.pref || pt.addr)) || '');
        if (areaKeys.some((k) => nm.includes(k))) {
          matchedAreas.add(String(pt.pref || nm));
          localScale = Math.max(localScale, Number(pt.scale || 0));
        }
      }
    }

    const effectiveScale = localScale || (areaKeys.some((k) => place.includes(k)) ? maxScale : 0);
    if (effectiveScale < (config.quakeMinScale || 30)) return null;

    seenQuakeIds.add(id);
    if (seenQuakeIds.size > 100) {
      const first = seenQuakeIds.values().next().value;
      if (first) seenQuakeIds.delete(first);
    }

    const isEew = code === 556;
    const scaleText = scaleToText(effectiveScale);
    const areaText = matchedAreas.size ? [...matchedAreas].slice(0, 3).join('、') : config.areaLabel;
    return {
      id,
      code,
      isEew,
      time: String(obj.time || ''),
      place,
      mag,
      depth,
      scale: effectiveScale,
      scaleText,
      areaText,
      title: isEew ? `🚨 紧急地震速报 · ${areaText} 预估 ${scaleText}！` : `⚠️ 日本地震情报 · ${areaText} ${scaleText}`,
      body: [
        `• 震源：${place} ${mag} ${depth}`.trim(),
        `• 影响区域：${areaText}（${scaleText}）`,
        isEew ? '• 防灾动作：已自动开启全屋照明，请立刻护头远离玻璃高柜！' : '• 提示：注意余震与燃气/门窗安全。',
      ].join('\n'),
      voiceText: isEew
        ? `紧急地震速报！震源 ${place}，${areaText} 预估 ${scaleText}！我已经把家里灯全打开了，快护住头注意避险！`
        : `地震情报：刚才震源 ${place} ${mag}，${areaText} 观测到 ${scaleText}，注意余震安全哦。`,
    };
  }

  function connectQuakeWs() {
    if (stopped || typeof WebSocket !== 'function') return;
    try {
      ws = new WebSocket(P2P_WS_URL);
      ws.addEventListener('open', () => {
        wsReconnectAttempt = 0;
        log('jp-life-guard p2pquake ws connected');
      });
      ws.addEventListener('message', (evt) => {
        try {
          const obj = JSON.parse(String(evt.data || ''));
          const alert = parseQuakeEvent(obj);
          if (alert) {
            log(`jp-life-guard QUAKE ALERT code=${alert.code} place=${alert.place} scale=${alert.scaleText}`);
            onQuakeAlert(alert);
          }
        } catch {}
      });
      ws.addEventListener('close', () => {
        ws = null;
        if (stopped) return;
        const delayMs = Math.min(60000, 3000 * Math.pow(2, wsReconnectAttempt++));
        wsReconnectTimer = setTimeout(connectQuakeWs, delayMs);
        if (wsReconnectTimer.unref) wsReconnectTimer.unref();
      });
      ws.addEventListener('error', () => {
        try { if (ws) ws.close(); } catch {}
      });
    } catch (e) {
      log('jp-life-guard ws init err: ' + ((e && e.message) || e));
    }
  }

  async function fetchRecentQuakes(limit = 4) {
    const r = await fetch(P2P_HISTORY_URL, { signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const list = await r.json();
    if (!Array.isArray(list) || !list.length) return '最近暂无日本地震速报记录。';
    const lines = ['🌏 日本最近地震情报（P2P地震情報）'];
    for (const item of list.slice(0, limit)) {
      const eq = item.earthquake || {};
      const hypo = eq.hypocenter || {};
      const mag = hypo.magnitude > 0 ? `M${Number(hypo.magnitude).toFixed(1)}` : '';
      lines.push(`• [${String(item.time || '').slice(5, 16)}] ${hypo.name || '不明'} ${mag} · 最大 ${scaleToText(eq.maxScale)}`);
    }
    lines.push(`• 全屋避险守护：${ws ? '🟢 实时 WebSocket 监听中' : '⚪ 离线'}（${config.areaLabel} ≥ ${scaleToText(config.quakeMinScale)} 触发全屋开灯+强警报）`);
    return lines.join('\n');
  }

  function buildTestQuakeAlert() {
    return {
      isTest: true,
      isEew: true,
      scale: 40,
      scaleText: '震度4',
      title: '🚨 [演练] 紧急地震速报 · 东京圈 预估 震度4！',
      body: '• 震源：千葉県北西部 M5.2 深さ60km\n• 防灾动作：演练联动全屋灯光全开 + MR3 原声紧急播报（本次为安全演练）',
      voiceText: '紧急地震速报演练！东京圈预估震度4，正在测试全屋应急灯光与语音避险联动。',
    };
  }

  // ==================== 2. 主干通勤电车三源实时守护 (ODPT 微延误 + 北総官方一手 + Yahoo 辅检 + Google Maps 直链) ====================
  const notifiedTrainDelays = new Map(); // lineName -> lastNotifiedAt

  async function fetchOdptToeiMicroDelays() {
    const fetchLine = async (name, url) => {
      try {
        const r = await fetch(url, { signal: AbortSignal.timeout(7000) });
        if (!r.ok) return { name, ok: false, trainCount: 0, delayedCount: 0, maxDelayMin: 0 };
        const arr = await r.json();
        if (!Array.isArray(arr)) return { name, ok: false, trainCount: 0, delayedCount: 0, maxDelayMin: 0 };
        const delaysSec = arr.map((x) => Number(x && x['odpt:delay']) || 0).filter((s) => s > 0);
        const maxDelaySec = delaysSec.length ? Math.max(...delaysSec) : 0;
        return {
          name,
          ok: true,
          trainCount: arr.length,
          delayedCount: delaysSec.length,
          maxDelaySec,
          maxDelayMin: Math.round(maxDelaySec / 60),
        };
      } catch {
        return { name, ok: false, trainCount: 0, delayedCount: 0, maxDelayMin: 0 };
      }
    };
    const [asakusa, shinjuku] = await Promise.all([
      fetchLine('都営浅草線', ODPT_TOEI_ASAKUSA_URL),
      fetchLine('都営新宿線', ODPT_TOEI_SHINJUKU_URL),
    ]);
    return [asakusa, shinjuku];
  }

  async function fetchHokusoDirectStatus() {
    try {
      const r = await fetch(HOKUSO_EMGC_URL, { signal: AbortSignal.timeout(6000) });
      if (!r.ok) return { ok: false, active: false, message: '' };
      const js = await r.text();
      const flgM = js.match(/emgc_auto_flg\s*=\s*(\d+)/);
      const msgM = js.match(/emgc_auto\s*=\s*'([^']*)'/) || js.match(/emgc_auto\s*=\s*"([^"]*)"/);
      const active = Boolean(flgM && Number(flgM[1]) > 0);
      const message = String((msgM && msgM[1]) || '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
      return { ok: true, active: active && Boolean(message), message };
    } catch {
      return { ok: false, active: false, message: '' };
    }
  }

  function buildCommuteGoogleMapsUrl() {
    try {
      const built = routePlanner.buildRoutePlanUrl({
        provider: 'google',
        origin: '白井駅',
        destination: '神保町駅',
        travelMode: 'transit',
        timeMode: 'depart',
        departureTime: new Date(),
      });
      return (built && built.url) || '';
    } catch {
      return '';
    }
  }

  async function fetchKantoTrainDelays() {
    const [yahooRes, odptLines, hokuso] = await Promise.all([
      (async () => {
        try {
          const r = await fetch(YAHOO_KANTO_TRAIN_URL, {
            headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)' },
            signal: AbortSignal.timeout(9000),
          });
          if (!r.ok) return [];
          const html = await r.text();
          const troubles = [];
          const seen = new Set();
          const re = /<a[^>]+href="(\/diainfo\/\d+\/0)"[^>]*>([^<]+)<\/a>[\s\S]{0,260}?<span[^>]*class="[^"]*colTrouble[^"]*"[^>]*>([^<]+)<\/span>/gi;
          let m;
          while ((m = re.exec(html)) !== null) {
            const name = String(m[2] || '').trim();
            const status = String(m[3] || '').trim();
            const url = 'https://transit.yahoo.co.jp' + m[1];
            if (!name || seen.has(name)) continue;
            seen.add(name);
            troubles.push({ name, status, url });
          }
          return troubles;
        } catch {
          return [];
        }
      })(),
      fetchOdptToeiMicroDelays(),
      fetchHokusoDirectStatus(),
    ]);

    const troubles = yahooRes;
    const watch = config.watchLines || [];
    const watchedHit = troubles.filter((t) => watch.some((w) => t.name.includes(w) || w.includes(t.name)));
    return { troubles, watchedHit, watchLines: watch, odptLines, hokuso };
  }

  async function formatTrainStatusText() {
    const { troubles, watchedHit, watchLines, odptLines, hokuso } = await fetchKantoTrainDelays();
    const otherTroubles = troubles.filter((t) => !watchedHit.some((w) => w.name === t.name));
    const gmapUrl = buildCommuteGoogleMapsUrl();
    const lines = [
      `🚃 主干通勤线三源守护（${config.commuteRouteLabel || '白井 → 東日本橋/馬喰横山 → 神保町'}）`,
      `• 重点主盯（5条）：${watchLines.length ? watchLines.join(' → ') : '未设置'}`,
    ];

    // 1. 实时秒级微延误遥测（与 Google Maps 同源 ODPT 东京都交通局在途列车位置，<15分微延误照样抓！）
    const okOdpt = (odptLines || []).filter((x) => x.ok);
    if (okOdpt.length) {
      lines.push('');
      lines.push('📡 实时在途列车微延误监测（ODPT/Google 同源，捕捉 1–14 分钟微延误）：');
      for (const l of okOdpt) {
        if (l.maxDelayMin >= 1) {
          const icon = l.maxDelayMin >= (config.microDelayAlertMin || 5) ? '🟡' : '🟢';
          lines.push(`• ${icon} ${l.name}：在途 ${l.trainCount} 班中 ${l.delayedCount} 班微延误，最大约 **+${l.maxDelayMin} 分钟**`);
        } else {
          lines.push(`• 🟢 ${l.name}：在途 ${l.trainCount} 班全员准点（0 延误）`);
        }
      }
    }

    // 2. 北総鉄道官方一手速报（含折返区间与振替换乘站）
    if (hokuso && hokuso.active) {
      lines.push('');
      lines.push('🚨 北総鉄道官方一手速报：');
      lines.push(hokuso.message.slice(0, 260));
    }

    // 3. Yahoo 重大延误/停运通报
    if (watchedHit.length) {
      lines.push('');
      lines.push('🚨 主干线公式运行异常（Yahoo!路線情報）：');
      for (const h of watchedHit) {
        lines.push(`• ${h.name}：【${h.status}】\n${h.url}`);
      }
    } else if (!(hokuso && hokuso.active)) {
      lines.push('');
      lines.push('✅ 白井 ↔ 東日本橋/馬喰横山 ↔ 神保町 无重大延误/停运通报！');
    }

    // 4. Google Maps 实时出发与微延误/绕行直链
    if (gmapUrl) {
      lines.push('');
      lines.push('🗺️ Google Maps 实时列车与微延误直链（此刻出发）：');
      lines.push(gmapUrl);
    }

    if (otherTroubles.length) {
      lines.push('');
      lines.push(`📢 关东全区辅检（其他 ${otherTroubles.length} 条异常）：`);
      for (const t of otherTroubles.slice(0, 5)) {
        lines.push(`• ${t.name}：${t.status}`);
      }
    }
    lines.push('\n用法：/train_watch 线路名 可增删重点关注线路');
    return lines.join('\n');
  }

  function toggleWatchLine(lineName) {
    const clean = String(lineName || '').trim();
    if (!clean) return { ok: false, error: '请提供线路名，如 /train_watch 北総線' };
    const idx = config.watchLines.findIndex((x) => x === clean);
    if (idx >= 0) {
      config.watchLines.splice(idx, 1);
      saveConfig();
      return { ok: true, action: 'removed', line: clean, watchLines: [...config.watchLines] };
    }
    config.watchLines.push(clean);
    saveConfig();
    return { ok: true, action: 'added', line: clean, watchLines: [...config.watchLines] };
  }

  // ==================== 3. 15 分钟级双点雨云与抵达天气雷达 (Open-Meteo) ====================
  function wmoWeatherText(code) {
    const c = Number(code);
    if (c === 0) return '☀️ 晴朗';
    if (c === 1 || c === 2) return '🌤 晴间多云';
    if (c === 3) return '☁️ 阴天';
    if (c === 45 || c === 48) return '🌫 有雾';
    if (c >= 51 && c <= 57) return '🌦 毛毛雨';
    if (c === 61 || c === 80) return '🌧 小雨';
    if (c === 63 || c === 81) return '🌧 中雨';
    if (c === 65 || c === 82) return '⛈ 大雨';
    if (c >= 71 && c <= 77) return '❄️ 降雪';
    if (c >= 95) return '⛈ 雷阵雨';
    return '⛅ 多云';
  }

  async function fetchPointRainRadar({ lat, lon, label, hours = 4 }) {
    const slots = Math.max(8, Math.min(36, Math.round(hours * 4)));
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&minutely_15=precipitation,rain,temperature_2m,apparent_temperature,weather_code,wind_speed_10m&forecast_minutely_15=${slots}&timezone=Asia%2FTokyo`;
    const r = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw new Error(`Open-Meteo HTTP ${r.status}`);
    const j = await r.json();
    const m15 = j && j.minutely_15;
    if (!m15 || !Array.isArray(m15.time) || !Array.isArray(m15.precipitation)) {
      throw new Error('雨云雷达数据为空');
    }
    const entries = m15.time.map((t, idx) => ({
      time: String(t),
      hm: String(t).slice(11, 16),
      mm: Number(m15.precipitation[idx] || 0),
      temp: Array.isArray(m15.temperature_2m) ? Number(m15.temperature_2m[idx]) : null,
      feelsLike: Array.isArray(m15.apparent_temperature) ? Number(m15.apparent_temperature[idx]) : null,
      wmo: Array.isArray(m15.weather_code) ? Number(m15.weather_code[idx]) : null,
      wind: Array.isArray(m15.wind_speed_10m) ? Number(m15.wind_speed_10m[idx]) : null,
    }));
    const firstRainIdx = entries.findIndex((e) => e.mm >= 0.1);
    const maxMm = entries.reduce((acc, e) => Math.max(acc, e.mm), 0);
    const willRain = firstRainIdx >= 0;
    const minsUntilRain = willRain ? firstRainIdx * 15 : null;
    const firstRainHm = willRain ? entries[firstRainIdx].hm : '';
    const rainNow = entries[0] && entries[0].mm >= 0.1;
    return {
      areaLabel: label,
      hours,
      willRain,
      rainNow,
      firstRainHm,
      minsUntilRain,
      maxMm,
      entries,
    };
  }

  async function fetchShortTermRainRadar(hours = 4) {
    return fetchPointRainRadar({
      lat: config.latitude,
      lon: config.longitude,
      label: config.areaLabel,
      hours,
    });
  }

  async function fetchDestRainRadar(hours = 5) {
    return fetchPointRainRadar({
      lat: config.destLatitude || defCfg.destLatitude,
      lon: config.destLongitude || defCfg.destLongitude,
      label: config.destAreaLabel || defCfg.destAreaLabel,
      hours,
    });
  }

  async function getLaundryAdvice() {
    try {
      const r = await fetchShortTermRainRadar(4);
      if (r.rainNow) {
        return '外面正在下雨，千万别晾阳台，直接开烘干或室内晾哦！';
      }
      if (r.willRain) {
        return `雨云雷达显示约 ${r.minsUntilRain} 分钟后（${r.firstRainHm} 左右）可能下雨（峰值 ${r.maxMm.toFixed(1)}mm），建议直接烘干或晾室内！`;
      }
      return '雨云雷达显示未来 4 小时晴朗无雨，放心晾阳台晒太阳吧～';
    } catch {
      return '记得拿出来抖一抖晾好哦～';
    }
  }

  function parseEtaOffsetMinutes(argStr) {
    const raw = String(argStr || '').trim();
    const defMins = Number(config.commuteMinutes) || 75;
    if (!raw) return defMins;
    const minM = raw.match(/^(\d{1,3})\s*(?:分|min|m)?$/i);
    if (minM) return Math.max(15, Math.min(360, Number(minM[1])));
    const hmM = raw.match(/^(\d{1,2})[:：](\d{2})$/);
    if (hmM) {
      const now = new Date();
      const target = new Date(now);
      target.setHours(Number(hmM[1]), Number(hmM[2]), 0, 0);
      let diff = Math.round((target.getTime() - now.getTime()) / 60000);
      if (diff < 0) diff += 24 * 60;
      if (diff >= 15 && diff <= 360) return diff;
    }
    return defMins;
  }

  async function formatRainRadarText(argStr = '') {
    const etaMins = parseEtaOffsetMinutes(argStr);
    const hoursNeeded = Math.max(4, Math.ceil((etaMins + 120) / 60));
    const [home, dest] = await Promise.all([
      fetchShortTermRainRadar(4),
      fetchDestRainRadar(hoursNeeded),
    ]);

    const etaSlotIdx = Math.min(
      Math.max(0, Math.round(etaMins / 15)),
      Math.max(0, dest.entries.length - 1)
    );
    const arrivalSlot = dest.entries[etaSlotIdx] || dest.entries[0];
    const arrivalWindow = dest.entries.slice(etaSlotIdx, Math.min(dest.entries.length, etaSlotIdx + 8)); // 抵达后 2 小时
    const arrivalRainSlot = arrivalWindow.find((e) => e.mm >= 0.1);
    const arrivalMaxMm = arrivalWindow.reduce((acc, e) => Math.max(acc, e.mm), 0);
    const homeDepartureRain = home.entries.slice(0, 3).some((e) => e.mm >= 0.1); // 出门 45 分钟内

    const barRow = (arr) => arr.map((e) => {
      const icon = e.mm >= 1.5 ? '⛈' : (e.mm >= 0.1 ? '🌧' : '▫️');
      return `${e.hm}${icon}`;
    }).join(' ');

    const lines = [
      `🌧️ 双点 15 分钟雨云雷达（出发：${home.areaLabel} ➔ 抵达：${dest.areaLabel}）`,
      '',
    ];

    // 1. 一句话综合出门/带伞/穿衣结论
    if (homeDepartureRain && arrivalRainSlot) {
      lines.push(`☔ 综合结论：白井出门有雨，约 ${etaMins} 分钟后抵达 ${dest.areaLabel}（${arrivalSlot.hm}）也有雨（峰值 ${arrivalMaxMm.toFixed(1)}mm），务必带伞！`);
    } else if (!homeDepartureRain && arrivalRainSlot) {
      lines.push(`⚠️ 异地防淋提醒：白井现在没雨，但你约 ${etaMins} 分钟后到 ${dest.areaLabel}（${arrivalRainSlot.hm} 左右）有雨（${arrivalMaxMm.toFixed(1)}mm），出门一定要顺手带伞！`);
    } else if (homeDepartureRain && !arrivalRainSlot) {
      lines.push(`🌂 综合结论：白井出门需打伞，约 ${etaMins} 分钟后到 ${dest.areaLabel}（${arrivalSlot.hm}）雨已停/无雨！`);
    } else {
      lines.push(`☀️ 综合结论：白井出发与约 ${etaMins} 分钟后抵达 ${dest.areaLabel}（${arrivalSlot.hm}）全程无雨，放心空手出门！`);
    }

    // 2. 目的地抵达时段精准天气推算
    const tempPart = arrivalSlot.temp != null
      ? `${arrivalSlot.temp.toFixed(1)}°C${arrivalSlot.feelsLike != null ? `（体感 ${arrivalSlot.feelsLike.toFixed(1)}°C）` : ''}`
      : '';
    const windPart = arrivalSlot.wind != null ? ` · 风速 ${arrivalSlot.wind.toFixed(0)}km/h` : '';
    const rainPart = arrivalSlot.mm >= 0.1 ? ` · 降水 ${arrivalSlot.mm.toFixed(1)}mm` : ' · 无降水';
    lines.push('');
    lines.push(`📍 抵达推算｜${dest.areaLabel}（约 ${arrivalSlot.hm} 到达，+${etaMins}分）`);
    lines.push(`• 抵达天气：${wmoWeatherText(arrivalSlot.wmo)} ${tempPart}${windPart}${rainPart}`.trim());
    lines.push(`• 抵达后 2h：${barRow(arrivalWindow)}`);

    // 3. 家门口（白井）雨云雷达 + 晾衣参考
    const homeNow = home.entries[0];
    const homeTempPart = homeNow && homeNow.temp != null ? `（${homeNow.temp.toFixed(1)}°C）` : '';
    lines.push('');
    lines.push(`🏠 出发地｜${home.areaLabel}${homeTempPart}`);
    lines.push(`• 未来 3h：${barRow(home.entries.slice(0, 12))}`);
    lines.push(`• 晾衣建议：${home.rainNow ? '正在下雨别晾阳台' : (home.willRain ? `约 ${home.minsUntilRain} 分钟后（${home.firstRainHm}）有雨，建议烘干` : '未来 4h 无雨可放心晾阳台')}`);
    lines.push('\n💡 可带到达时间查询：如 /rain 90 或 /rain 18:30');
    return lines.join('\n');
  }

  // 工作日早高峰（06:00–11:00）与返程晚高峰（15:00–22:30）主干通勤线自动巡检
  let trainTimer = null;
  async function runTrainPollTick() {
    const now = new Date();
    const day = now.getDay();
    const hr = now.getHours();
    if (day === 0 || day === 6) return;
    const isMorning = hr >= 6 && hr <= 10;
    const isEvening = hr >= 15 && hr <= 22;
    if (!isMorning && !isEvening) return;
    try {
      const { watchedHit, odptLines, hokuso } = await fetchKantoTrainDelays();
      const gmapUrl = buildCommuteGoogleMapsUrl();
      const microMin = Number(config.microDelayAlertMin) || 5;

      // 1) 北総鉄道一手官方事故/停运/直通中止
      if (hokuso && hokuso.active) {
        const lastAt = notifiedTrainDelays.get('__hokuso_direct__') || 0;
        if (Date.now() - lastAt >= 90 * 60 * 1000) {
          notifiedTrainDelays.set('__hokuso_direct__', Date.now());
          onTrainDelayAlert({
            line: '北総線',
            status: '官方一手运行异常',
            url: gmapUrl,
            title: '🚨 北総線官方一手预警（影响白井→神保町）',
            body: `${hokuso.message.slice(0, 260)}\n\n🗺️ Google Maps 实时绕行直链：\n${gmapUrl}`,
            voiceText: '通勤紧急提醒！北总铁道官方刚才发布了运行异常或直通中止通报，快看手机里的 Google Maps 绕行路线吧！',
          });
        }
      }

      // 2) ODPT/Google 同源秒级微延误（专门补齐 Yahoo <15 分钟不报的盲区！）
      for (const l of (odptLines || [])) {
        if (!l.ok || l.maxDelayMin < microMin) continue;
        const key = '__odpt__' + l.name;
        const lastAt = notifiedTrainDelays.get(key) || 0;
        if (Date.now() - lastAt < 60 * 60 * 1000) continue;
        notifiedTrainDelays.set(key, Date.now());
        onTrainDelayAlert({
          line: l.name,
          status: `实时微延误 +${l.maxDelayMin}分`,
          url: gmapUrl,
          title: `🟡 实时微延误预警 · ${l.name}（最大 +${l.maxDelayMin} 分钟）`,
          body: `• 监测源：ODPT/Google 同源在途列车位置\n• 实时状态：${l.name} 在途 ${l.trainCount} 班中 ${l.delayedCount} 班延迟（最大 +${l.maxDelayMin} 分钟）\n• 🗺️ Google Maps 实时班次直链：\n${gmapUrl}`,
          voiceText: `微延误提醒！${l.name} 实时监测到列车晚点约 ${l.maxDelayMin} 分钟，出门可以提早几分钟哦。`,
        });
      }

      // 3) Yahoo!路線情報 5 条主干线重大异常兜底
      for (const h of watchedHit) {
        const lastAt = notifiedTrainDelays.get(h.name) || 0;
        if (Date.now() - lastAt < 90 * 60 * 1000) continue;
        notifiedTrainDelays.set(h.name, Date.now());
        onTrainDelayAlert({
          line: h.name,
          status: h.status,
          url: h.url,
          title: `🚃 通勤主干线预警 · ${h.name}（${h.status}）`,
          body: `• 通勤走廊：${config.commuteRouteLabel || '白井 → 東日本橋/馬喰横山 → 神保町'}\n• 异常线路：${h.name}（${h.status}）\n• 🗺️ Google Maps 实时绕行直链：\n${gmapUrl}\n• Yahoo 详情：\n${h.url}`,
          voiceText: `通勤预警！你从白井去神保町经过的 ${h.name} 刚才出现${h.status}，建议提前出门或者看 Google Maps 绕行哦！`,
        });
      }
    } catch (e) {
      log('jp-life-guard train poll err: ' + ((e && e.message) || e));
    }
  }

  function start() {
    stopped = false;
    connectQuakeWs();
    if (!trainTimer) {
      trainTimer = setInterval(() => { runTrainPollTick().catch(() => {}); }, 5 * 60 * 1000);
      if (trainTimer.unref) trainTimer.unref();
    }
  }

  function stop() {
    stopped = true;
    if (wsReconnectTimer) { clearTimeout(wsReconnectTimer); wsReconnectTimer = null; }
    if (trainTimer) { clearInterval(trainTimer); trainTimer = null; }
    try { if (ws) ws.close(); } catch {}
    ws = null;
  }

  return {
    start,
    stop,
    fetchRecentQuakes,
    buildTestQuakeAlert,
    fetchKantoTrainDelays,
    formatTrainStatusText,
    toggleWatchLine,
    fetchShortTermRainRadar,
    fetchDestRainRadar,
    getLaundryAdvice,
    formatRainRadarText,
  };
}

module.exports = { createJpLifeGuard, scaleToText };
