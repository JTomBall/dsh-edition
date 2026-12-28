'use strict';

/**
 * Room 401 Smart Home Scenarios, 4-Fan Airflow Advisor & Wake-Up Brief Engine
 * ---------------------------------------------------------------------------
 * Modular intelligence layer combining:
 *  - Real HA Xiaomi climate sensors -> 401 4-fan relay airflow / humidity advice
 *  - Read-only Lecture Copilot progress monitor (NEVER disrupts live recording)
 *  - Sleep-guard & Wake-up brief aggregator (sleep duration, lectures, parcels, room climate)
 */

function extractClimateRooms(haStates = []) {
  const map = new Map();
  for (const s of (haStates || [])) {
    if (!s || !s.entity_id || !String(s.entity_id).startsWith('sensor.')) continue;
    const id = String(s.entity_id);
    const attrs = s.attributes || {};
    const dc = String(attrs.device_class || '').toLowerCase();
    const unit = String(attrs.unit_of_measurement || '');
    const fname = String(attrs.friendly_name || '');
    const val = Number(s.state);
    if (!Number.isFinite(val)) continue;
    // Strictly exclude battery / voltage / charging sensors whose friendly_name mentions "温湿度计"
    if (dc === 'battery' || /battery|电池|电量/i.test(id + ' ' + fname)) continue;
    const isTemp = dc === 'temperature' || /°C|℃/.test(unit) || /temperature/i.test(id);
    const isHum = dc === 'humidity' || (unit === '%' && /relative_humidity|humidity|相对湿度/i.test(id + ' ' + fname));
    if (!isTemp && !isHum) continue;

    // Group temperature + humidity from the same physical sensor by prefix before _temperature/_humidity or _p_2_
    const key = id
      .replace(/_(temperature|relative_humidity|humidity)(_p_\d+_\d+)?$/i, '')
      .replace(/_p_\d+_\d+$/i, '');
    let rawName = fname
      .replace(/\s*(温度|相对湿度|相対湿度|湿度|环境|温湿度计|温湿度传感器|米家智能)\s*/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!rawName || /^相对$/.test(rawName)) {
      if (/10kgp3sng5400/i.test(key)) rawName = '传感器 #1';
      else if (/1k4afehb0co00/i.test(key)) rawName = '传感器 #2';
      else if (/1pila7ajo4800|mini/i.test(key)) rawName = '温湿度计 3 mini';
      else rawName = key.slice(-8);
    } else if (/^3 mini/i.test(rawName)) {
      rawName = '温湿度计 3 mini';
    }

    if (!map.has(key)) {
      map.set(key, { key, name: rawName, temp: null, hum: null, updatedAt: s.last_updated || '' });
    }
    const rec = map.get(key);
    if (isTemp && val > -10 && val < 55) rec.temp = Number(val.toFixed(1));
    if (isHum && val >= 0 && val <= 100) rec.hum = Math.round(val);
    if (s.last_updated && s.last_updated > rec.updatedAt) rec.updatedAt = s.last_updated;
  }
  return [...map.values()].filter((r) => r.temp !== null || r.hum !== null);
}

function computeAirflowAdvice(haStates = [], outdoor = null) {
  const rooms = extractClimateRooms(haStates);
  const temps = rooms.map((r) => r.temp).filter((v) => v !== null);
  const hums = rooms.map((r) => r.hum).filter((v) => v !== null);

  if (!rooms.length) {
    return {
      ok: true,
      status: 'no_data',
      headline: '等待温湿度传感器读数',
      detail: '暂未读取到小米温湿度传感器数据，请确认 Home Assistant 网关在线。',
      recommendedFanMode: '待机',
      rooms: [],
      avgTemp: null,
      avgHum: null,
      spreadTemp: 0,
    };
  }

  const avgTemp = temps.length ? Number((temps.reduce((a, b) => a + b, 0) / temps.length).toFixed(1)) : null;
  const avgHum = hums.length ? Math.round(hums.reduce((a, b) => a + b, 0) / hums.length) : null;
  const maxTemp = temps.length ? Math.max(...temps) : null;
  const minTemp = temps.length ? Math.min(...temps) : null;
  const spreadTemp = (maxTemp !== null && minTemp !== null) ? Number((maxTemp - minTemp).toFixed(1)) : 0;
  const maxHum = hums.length ? Math.max(...hums) : null;
  const minHum = hums.length ? Math.min(...hums) : null;

  let status = 'optimal';
  let headline = '401 室温湿均衡舒适';
  let detail = `室内均温 ${avgTemp ?? '--'}°C · 均湿 ${avgHum ?? '--'}%（各房间温差 ${spreadTemp}°C），无需额外开启循环扇接力。`;
  let recommendedFanMode = '关闭 / 微风待机';

  if (maxHum !== null && maxHum >= 66) {
    status = 'humid';
    headline = `室内偏潮（最高 ${maxHum}% RH）· 建议开启循环扇除湿接力`;
    detail = `检测到房间湿度达 ${maxHum}%，建议开启 IRIS 循环扇 PCF-MKM15N 对角上仰 45° 接力通风 15 分钟（避免墙角结露发霉）。`;
    recommendedFanMode = '中档上仰 45° 对角接力 15 分钟';
  } else if (spreadTemp >= 3.2) {
    status = 'uneven';
    headline = `各房间温差偏大（Δ${spreadTemp}°C）· 建议四扇接力匀温`;
    detail = `房间最高 ${maxTemp}°C / 最低 ${minTemp}°C，温差 ${spreadTemp}°C；开启循环扇朝天花板吹送可把空调暖风快速带到书房和干区。`;
    recommendedFanMode = '低~中档朝天花板循环 10 分钟';
  } else if (minHum !== null && minHum <= 38) {
    status = 'dry';
    headline = `室内偏干（最低 ${minHum}% RH）· 注意加湿与保湿`;
    detail = `冬季空气偏干（均湿 ${avgHum}%），建议多喝温水、夜间开加湿或挂湿毛巾，刷牙护肤时加厚保湿乳液。`;
    recommendedFanMode = '关闭强风（防水分流失）';
  }

  if (outdoor && Number.isFinite(Number(outdoor.temp))) {
    detail += `（白井室外 ${Number(outdoor.temp).toFixed(1)}°C${outdoor.humidity ? ' / ' + outdoor.humidity + '%' : ''}）`;
  }

  return {
    ok: true,
    status,
    headline,
    detail,
    recommendedFanMode,
    rooms,
    avgTemp,
    avgHum,
    spreadTemp,
  };
}

async function fetchLectureWatchdogSnapshot({ baseUrl = 'http://127.0.0.1:18795', token = '' } = {}) {
  const cleanUrl = String(baseUrl || 'http://127.0.0.1:18795').replace(/\/+$/, '');
  try {
    const [hRes, sRes] = await Promise.all([
      fetch(`${cleanUrl}/api/health`, { signal: AbortSignal.timeout(2500) }).then((r) => r.json()).catch(() => null),
      token
        ? fetch(`${cleanUrl}/api/sessions`, {
            headers: { Authorization: 'Bearer ' + token },
            signal: AbortSignal.timeout(3000),
          }).then((r) => r.json()).catch(() => null)
        : Promise.resolve(null),
    ]);
    const sessions = (sRes && sRes.ok && Array.isArray(sRes.sessions)) ? sRes.sessions : [];
    const active = sessions.filter((s) => s.status === 'recording');
    return {
      ok: Boolean(hRes && hRes.ok),
      asrReady: Boolean(hRes && hRes.asr && hRes.asr.ready),
      asrModel: (hRes && hRes.asr && hRes.asr.model) || '',
      uptimeSec: Number((hRes && hRes.asr && hRes.asr.uptimeSec) || 0),
      booksCount: Number((hRes && hRes.booksCount) || 0),
      sessionsCount: sessions.length,
      recordingCount: active.length,
      sessions: sessions.slice(0, 6).map((s) => ({
        id: s.id,
        title: s.title,
        status: s.status,
        chunkCount: Number(s.chunkCount) || 0,
        entryCount: Number(s.entryCount) || 0,
        currentPage: Number(s.currentPage) || 0,
        hasNotes: Boolean(s.hasNotes),
        startedAt: s.startedAt || '',
      })),
    };
  } catch (e) {
    return { ok: false, error: (e && e.message) || 'unreachable', sessions: [] };
  }
}

function buildWakeUpBriefText({ sleepInfo, lectureSnap, parcels = [], airflow, phoneStatus } = {}) {
  const lines = ['☀️ 欢迎醒来！这是你睡着期间的 401 室全景战报：', ''];
  if (sleepInfo && sleepInfo.sleptMin > 0) {
    const h = Math.floor(sleepInfo.sleptMin / 60);
    const m = sleepInfo.sleptMin % 60;
    lines.push(`😴 本次小睡/睡眠时长：${h ? h + ' 小时 ' : ''}${m} 分钟`);
  }
  if (lectureSnap && lectureSnap.ok) {
    const recText = lectureSnap.recordingCount > 0
      ? `🟢 ${lectureSnap.recordingCount} 门课正在稳稳录制中`
      : `📘 共 ${lectureSnap.sessionsCount} 场记录（MLX ${lectureSnap.asrReady ? '就绪' : '待机'}）`;
    lines.push(`📡 课堂副驾驶：${recText}`);
    for (const s of (lectureSnap.sessions || []).slice(0, 3)) {
      lines.push(`   • ${s.status === 'recording' ? '🔴' : '✅'} ${s.title}：已听 ${s.chunkCount} 段 · 干货 ${s.entryCount} 条${s.currentPage ? ' · P.' + s.currentPage : ''}`);
    }
  }
  if (airflow && airflow.ok && airflow.rooms.length) {
    lines.push(`🌀 401 室温湿风道：${airflow.headline}`);
    lines.push(`   • ${airflow.rooms.map((r) => `${r.name} ${r.temp ?? '--'}°C/${r.hum ?? '--'}%`).join(' ｜ ')}`);
  }
  const activeParcels = (parcels || []).filter((p) => p && p.status !== 'delivered');
  if (activeParcels.length) {
    lines.push(`📦 在途快递（${activeParcels.length} 件）：`);
    for (const p of activeParcels.slice(0, 4)) {
      lines.push(`   • ${p.itemName || p.cargoSummary || p.trackingNo}（${p.statusText || p.status}）`);
    }
  }
  if (phoneStatus && phoneStatus.lastConnectionType) {
    lines.push(`📱 iPhone：${phoneStatus.lastConnectionType}${phoneStatus.lastSsid && phoneStatus.lastSsid !== 'Not Connected' ? ' · ' + phoneStatus.lastSsid : ''}${phoneStatus.lastBattery != null ? ' · 电量 ' + phoneStatus.lastBattery + '%' : ''}`);
  }
  return lines.join('\n');
}

module.exports = {
  extractClimateRooms,
  computeAirflowAdvice,
  fetchLectureWatchdogSnapshot,
  buildWakeUpBriefText,
};
