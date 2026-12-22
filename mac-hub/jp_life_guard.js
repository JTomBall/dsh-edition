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
    latitude: 35.6895, // 默认东京圈坐标，可在 hub-config / jp-life-guard.json 调整为自家坐标
    longitude: 139.6917,
    areaLabel: '东京圈',
    quakeMinScale: 30, // 默认震度 3 (30) 及以上触发全屋避险
    quakeAreaKeywords: ['東京', '千葉', '埼玉', '神奈川', '関東'],
    watchLines: ['北総線', '都営浅草線', '山手線', '中央線'],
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

  // ==================== 2. 东京/关东电车延误守门员 (Yahoo!路線情報) ====================
  const notifiedTrainDelays = new Map(); // lineName -> lastNotifiedAt

  async function fetchKantoTrainDelays() {
    const r = await fetch(YAHOO_KANTO_TRAIN_URL, {
      headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)' },
      signal: AbortSignal.timeout(9000),
    });
    if (!r.ok) throw new Error(`Yahoo Transit HTTP ${r.status}`);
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
    const watch = config.watchLines || [];
    const watchedHit = troubles.filter((t) => watch.some((w) => t.name.includes(w) || w.includes(t.name)));
    return { troubles, watchedHit, watchLines: watch };
  }

  async function formatTrainStatusText() {
    const { troubles, watchedHit, watchLines } = await fetchKantoTrainDelays();
    const lines = [
      '🚃 关东电车实时运行守门员（Yahoo!路線情報）',
      `• 你的重点关注线路：${watchLines.length ? watchLines.join('、') : '未设置'}`,
    ];
    if (watchedHit.length) {
      lines.push('');
      lines.push('🚨 关注线路异常：');
      for (const h of watchedHit) {
        lines.push(`• ${h.name}：【${h.status}】 ${h.url}`);
      }
    } else {
      lines.push('✅ 你的全部关注线路目前运行正常！');
    }
    if (troubles.length) {
      lines.push('');
      lines.push(`📢 关东全区当前异常（共 ${troubles.length} 条）：`);
      for (const t of troubles.slice(0, 8)) {
        lines.push(`• ${t.name}：${t.status}`);
      }
    } else {
      lines.push('🟢 关东全区暂无延误/停运通报。');
    }
    lines.push('\n用法：/train_watch 线路名 可增删重点关注线路（如 /train_watch 北総線）');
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

  // ==================== 3. 15 分钟级高精度雨云雷达 (Open-Meteo) ====================
  async function fetchShortTermRainRadar(hours = 4) {
    const slots = Math.max(4, Math.min(32, Math.round(hours * 4)));
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${config.latitude}&longitude=${config.longitude}&minutely_15=precipitation,rain&forecast_minutely_15=${slots}&timezone=Asia%2FTokyo`;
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
    }));
    const firstRainIdx = entries.findIndex((e) => e.mm >= 0.1);
    const maxMm = entries.reduce((acc, e) => Math.max(acc, e.mm), 0);
    const willRain = firstRainIdx >= 0;
    const minsUntilRain = willRain ? firstRainIdx * 15 : null;
    const firstRainHm = willRain ? entries[firstRainIdx].hm : '';
    const rainNow = entries[0] && entries[0].mm >= 0.1;
    return {
      areaLabel: config.areaLabel,
      hours,
      willRain,
      rainNow,
      firstRainHm,
      minsUntilRain,
      maxMm,
      entries,
    };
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

  async function formatRainRadarText() {
    const r = await fetchShortTermRainRadar(4);
    const lines = [
      `🌧️ 15 分钟级雨云降水雷达（${r.areaLabel} · 未来 ${r.hours} 小时）`,
    ];
    if (r.rainNow) {
      lines.push(`• 实时结论：☔ 正在降雨（当前 ${r.entries[0].mm.toFixed(1)}mm / 峰值 ${r.maxMm.toFixed(1)}mm），出门必带伞，衣服建议室内烘干！`);
    } else if (r.willRain) {
      lines.push(`• 实时结论：⚠️ 预计约 ${r.minsUntilRain} 分钟后（${r.firstRainHm}）有雨云经过（峰值 ${r.maxMm.toFixed(1)}mm），出门记得带伞、别晾阳台！`);
    } else {
      lines.push('• 实时结论：☀️ 未来 4 小时无雨云经过，放心出门 & 放心晾阳台！');
    }
    const barRow = r.entries.slice(0, 12).map((e) => {
      const icon = e.mm >= 1.5 ? '⛈' : (e.mm >= 0.1 ? '🌧' : '▫️');
      return `${e.hm}${icon}`;
    }).join(' ');
    lines.push(`• 时间轴：${barRow}`);
    return lines.join('\n');
  }

  // 工作日早高峰电车延误自动巡检
  let trainTimer = null;
  async function runTrainPollTick() {
    const now = new Date();
    const day = now.getDay();
    const hr = now.getHours();
    if (day === 0 || day === 6) return;
    if (hr < 6 || hr > 10) return;
    try {
      const { watchedHit } = await fetchKantoTrainDelays();
      for (const h of watchedHit) {
        const lastAt = notifiedTrainDelays.get(h.name) || 0;
        if (Date.now() - lastAt < 90 * 60 * 1000) continue;
        notifiedTrainDelays.set(h.name, Date.now());
        onTrainDelayAlert({
          line: h.name,
          status: h.status,
          url: h.url,
          title: `🚃 电车延误预警 · ${h.name}（${h.status}）`,
          body: `• 线路：${h.name}\n• 状态：${h.status}\n• 建议：提前 15–20 分钟出门，可发 /route 起点 到 终点 几点前到 立即生成 Google Maps 绕行备选路线！\n• 详情：${h.url}`,
          voiceText: `早安提醒！你关注的 ${h.name} 刚才出现${h.status}，建议提前出门或者换乘绕行路线哦！`,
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
    getLaundryAdvice,
    formatRainRadarText,
  };
}

module.exports = { createJpLifeGuard, scaleToText };
