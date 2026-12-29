'use strict';

/**
 * Phone Network & Sleep-Mode PC Power Guard (Modular Mac mini Daemon)
 * -------------------------------------------------------------------
 * 1) Away Cellular Guard:
 *    When owner's iPhone disconnects from ALL home Wi-Fi networks and stays on
 *    Cellular data for >= thresholdMin (default 15 min), and the desktop PC is
 *    running -> automatically turns off all 3 monitors (display_off) and asks
 *    via Telegram whether to shut down / sleep / keep running.
 * 2) Sleep-with-PC-Running Guard:
 *    Triggered manually (sleep scene / command) or via iPhone Sleep Focus mode:
 *    waits delaySec (default 30s), turns off all 3 monitors without killing
 *    background downloads/tasks, and records sleep session metrics for wake brief.
 */

const fs = require('fs');
const path = require('path');

const DEFAULT_HOME_WIFI_SSIDS = [
  'TP-Link_CF00',
  'TP-Link_CF00_5G',
  'xg100n-133971-1',
  'xg100n-133971-3',
];

const DEFAULT_HOME_WIFI_PREFIXES = [
  'TP-Link_CF00',
  'xg100n-133971',
];

function createPhonePcGuard({
  stateFile,
  fetchHaStates,
  requestPhoneUpdate,
  checkPcOnline,
  checkPcActivity,
  checkMainModelActive,
  controlPc,
  notify,
  speakDeskNudge,
  speakBedGoodnight,
  onUnderBedWakeUp,
  onGymAutoCheckin,
  onZoneDepart,
  log = () => {},
} = {}) {
  let state = {
    enabled: true,
    thresholdMin: 15,
    homeWifiSsids: [...DEFAULT_HOME_WIFI_SSIDS],
    homeWifiPrefixes: [...DEFAULT_HOME_WIFI_PREFIXES],
    wasOnHomeWifi: false,
    lastHomeWifiSsid: '',
    lastHomeWifiAt: 0,
    cellularSince: 0,
    triggeredForTripAt: 0,
    lastConnectionType: '',
    lastSsid: '',
    lastBattery: null,
    lastFocusActive: false,
    lastFocusName: '',
    lastCheckedAt: 0,
    lastSensorUpdatedAt: 0,
    lastWakePushAt: 0,
    lastWakeBriefAt: 0,
    lastSleepEndedAt: 0,
    lastLocationAssessment: null,
    lastExemptReason: '',
    lastExemptAt: 0,
    bedtimeSensors: {
      deskEntityId: '',
      bedEntityId: '',
      bedFloorEntityId: '',
    },
    zoneTrack: {
      currentZoneId: '',
      currentZoneRaw: '',
      enteredAt: 0,
      confirmedZoneId: '',
      confirmedLabel: '',
      confirmedDwellMin: 0,
      leftPendingZoneId: '',
      leftPendingAt: 0,
      checkedInDayByGym: {},
      lastDepartPushAtByZone: {},
    },
    sleepSession: {
      active: false,
      startedAt: 0,
      endsAt: 0,
      durationMin: 120,
      source: '',
      displayOffSentAt: 0,
      delaySec: 30,
      escortState: 'none', // 'none' | 'waiting_bed' | 'in_bed_goodnight'
      nudgeCount: 0,
      lastNudgeAt: 0,
      inBedAt: 0,
    },
  };

  let pendingSleepTimer = null;

  function loadState() {
    if (!stateFile || !fs.existsSync(stateFile)) return;
    try {
      const raw = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
      if (raw && typeof raw === 'object') {
        state = {
          ...state,
          ...raw,
          homeWifiSsids: Array.isArray(raw.homeWifiSsids) && raw.homeWifiSsids.length ? raw.homeWifiSsids : [...DEFAULT_HOME_WIFI_SSIDS],
          homeWifiPrefixes: Array.isArray(raw.homeWifiPrefixes) && raw.homeWifiPrefixes.length ? raw.homeWifiPrefixes : [...DEFAULT_HOME_WIFI_PREFIXES],
          zoneTrack: {
            ...state.zoneTrack,
            ...(raw.zoneTrack || {}),
            checkedInDayByGym: { ...(raw.zoneTrack && raw.zoneTrack.checkedInDayByGym ? raw.zoneTrack.checkedInDayByGym : {}) },
            lastDepartPushAtByZone: { ...(raw.zoneTrack && raw.zoneTrack.lastDepartPushAtByZone ? raw.zoneTrack.lastDepartPushAtByZone : {}) },
          },
          bedtimeSensors: { ...state.bedtimeSensors, ...(raw.bedtimeSensors || {}) },
          sleepSession: { ...state.sleepSession, ...(raw.sleepSession || {}) },
        };
      }
    } catch (e) {
      log('phone-pc-guard load err: ' + ((e && e.message) || e));
    }
  }

  function saveState() {
    if (!stateFile) return;
    try {
      fs.mkdirSync(path.dirname(stateFile), { recursive: true });
      fs.writeFileSync(stateFile, JSON.stringify(state, null, 2), 'utf8');
    } catch (e) {
      log('phone-pc-guard save err: ' + ((e && e.message) || e));
    }
  }

  loadState();

  function isHomeWifiSsid(ssid) {
    const s = String(ssid || '').trim();
    if (!s || /^(not connected|unknown|unavailable|none)$/i.test(s)) return false;
    if (state.homeWifiSsids.some((x) => x.toLowerCase() === s.toLowerCase())) return true;
    if (state.homeWifiPrefixes.some((p) => s.toLowerCase().startsWith(p.toLowerCase()))) return true;
    return false;
  }

  function findEntity(states, exactIds, regex) {
    for (const id of exactIds) {
      const hit = states.find((s) => s.entity_id === id);
      if (hit) return hit;
    }
    return states.find((s) => regex.test(String(s.entity_id || ''))) || null;
  }

  function formatSpeedKBps(kbps) {
    const v = Number(kbps) || 0;
    if (v >= 1024) return `${(v / 1024).toFixed(1)} MB/s`;
    return `${Math.round(v)} KB/s`;
  }

  function haversineMeters(lat1, lon1, lat2, lon2) {
    const a1 = Number(lat1), o1 = Number(lon1), a2 = Number(lat2), o2 = Number(lon2);
    if (![a1, o1, a2, o2].every(Number.isFinite)) return null;
    const R = 6371000;
    const toRad = (d) => (d * Math.PI) / 180;
    const dLat = toRad(a2 - a1);
    const dLon = toRad(o2 - o1);
    const s = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a1)) * Math.cos(toRad(a2)) * Math.sin(dLon / 2) ** 2;
    return Math.round(2 * R * Math.atan2(Math.sqrt(s), Math.sqrt(1 - s)));
  }

  function getJstClock(now = Date.now()) {
    const d = new Date(now + 9 * 3600 * 1000);
    const hour = d.getUTCHours();
    const minute = d.getUTCMinutes();
    const isNightHomeWindow = hour >= 21 || hour < 7 || (hour === 7 && minute < 30);
    return { hour, minute, hhmm: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`, isNightHomeWindow };
  }

  function assessOwnerLocation(states, personEnt, now = Date.now()) {
    const clock = getJstClock(now);
    const zoneHome = findEntity(states, ['zone.home'], /^zone\.home$/i);
    const trackerEnt = findEntity(states, ['device_tracker.yin_jie_noiphone'], /^device_tracker\..*iphone/i);
    const geoEnt = findEntity(states, ['sensor.yin_jie_noiphone_geocoded_location'], /^sensor\..*iphone.*geocoded_location$/i);
    const locSrc = (trackerEnt && trackerEnt.attributes && Number.isFinite(Number(trackerEnt.attributes.latitude)))
      ? trackerEnt
      : personEnt;
    const hLat = zoneHome && zoneHome.attributes ? Number(zoneHome.attributes.latitude) : NaN;
    const hLon = zoneHome && zoneHome.attributes ? Number(zoneHome.attributes.longitude) : NaN;
    const zoneRadius = (zoneHome && zoneHome.attributes && Number.isFinite(Number(zoneHome.attributes.radius)))
      ? Number(zoneHome.attributes.radius)
      : 100;
    const pLat = locSrc && locSrc.attributes ? Number(locSrc.attributes.latitude) : NaN;
    const pLon = locSrc && locSrc.attributes ? Number(locSrc.attributes.longitude) : NaN;
    const acc = locSrc && locSrc.attributes && Number.isFinite(Number(locSrc.attributes.gps_accuracy))
      ? Number(locSrc.attributes.gps_accuracy)
      : 0;
    const distM = (Number.isFinite(hLat) && Number.isFinite(hLon) && Number.isFinite(pLat) && Number.isFinite(pLon))
      ? haversineMeters(hLat, hLon, pLat, pLon)
      : null;

    const personState = String((personEnt && personEnt.state) || (trackerEnt && trackerEnt.state) || '').trim();
    const zClass = classifyZone(personState);
    const homeRadiusM = Math.max(120, zoneRadius) + Math.min(80, Math.max(0, acc));
    const gpsUpdTs = Math.max(
      personEnt && personEnt.last_updated ? (Date.parse(personEnt.last_updated) || 0) : 0,
      trackerEnt && trackerEnt.last_updated ? (Date.parse(trackerEnt.last_updated) || 0) : 0,
    );
    const gpsAgeMin = gpsUpdTs > 0 ? Math.max(0, Math.round((now - gpsUpdTs) / 60000)) : null;

    const gpsAtHome = zClass.id === 'home' || (distM !== null && distM <= homeRadiusM);
    const gpsConfirmedAway = !gpsAtHome
      && zClass.id !== 'unknown'
      && (
        (zClass.id !== 'not_home' && zClass.id !== 'home')
        || (distM !== null && distM > Math.max(250, homeRadiusM + 80))
        || (distM === null && zClass.id === 'not_home' && !clock.isNightHomeWindow)
      );

    let verdict = 'uncertain';
    if (gpsAtHome) verdict = 'at_home_gps';
    else if (gpsConfirmedAway) verdict = 'away_confirmed';
    else if (clock.isNightHomeWindow) verdict = 'likely_home_night';

    return {
      verdict,
      personState,
      zoneId: zClass.id,
      zoneLabel: zClass.label || personState || '未知',
      distM,
      gpsAccuracyM: acc ? Math.round(acc) : null,
      homeRadiusM: Math.round(homeRadiusM),
      gpsAgeMin,
      geocoded: geoEnt && geoEnt.state && !/^(unknown|unavailable)$/i.test(String(geoEnt.state))
        ? String(geoEnt.state).replace(/\s+/g, ' ').trim()
        : '',
      jstTime: clock.hhmm,
      isNightHomeWindow: clock.isNightHomeWindow,
      gpsAtHome,
      gpsConfirmedAway,
    };
  }

  async function startSleepMode({ delaySec = 30, durationMin = 120, source = 'manual', silent = false } = {}) {
    const waitSec = Math.max(0, Math.min(300, Math.round(Number(delaySec) || 0)));
    const durMin = Math.max(0, Math.min(720, Math.round(Number(durationMin) || 0)));
    const now = Date.now();
    state.sleepSession = {
      active: true,
      startedAt: now,
      endsAt: durMin > 0 ? (now + durMin * 60 * 1000) : 0,
      durationMin: durMin,
      source,
      displayOffSentAt: 0,
      delaySec: waitSec,
      escortState: 'none',
      nudgeCount: 0,
      lastNudgeAt: 0,
      inBedAt: 0,
    };
    saveState();

    if (pendingSleepTimer) {
      clearTimeout(pendingSleepTimer);
      pendingSleepTimer = null;
    }

    const pcUp = typeof checkPcOnline === 'function' ? await checkPcOnline().catch(() => false) : false;
    if (pcUp && typeof controlPc === 'function') {
      const fireDisplayOff = async () => {
        pendingSleepTimer = null;
        try {
          const stillUp = await checkPcOnline().catch(() => false);
          if (!stillUp) return;
          const res = await controlPc('display_off');
          if (res && res.ok) {
            state.sleepSession.displayOffSentAt = Date.now();
            saveState();
            log(`sleep-guard: turned off 3 PC monitors after ${waitSec}s (source=${source})`);
          }
        } catch (e) {
          log('sleep-guard display_off err: ' + ((e && e.message) || e));
        }
      };
      if (waitSec === 0) {
        await fireDisplayOff();
      } else {
        pendingSleepTimer = setTimeout(fireDisplayOff, waitSec * 1000);
        if (pendingSleepTimer.unref) pendingSleepTimer.unref();
      }
    }

    if (!silent && typeof notify === 'function') {
      await notify({
        event: 'reminder',
        title: '😴 睡眠护航已开启',
        body: pcUp
          ? `安心睡吧～台式机还在运行，我会在 ${waitSec} 秒后自动帮你关闭三块屏幕（后台任务和网课不受影响），室内常规语音已切换静音。`
          : '安心睡吧～台式机已关机，室内常规语音已切换静音（紧急地震/防入侵警报仍保持值守）。',
        priority: 'quiet',
        barkCall: false,
      });
    }

    return { ok: true, pcOnline: pcUp, delaySec: waitSec, sleepSession: { ...state.sleepSession } };
  }

  function endSleepMode(reason = 'wake', now = Date.now()) {
    if (pendingSleepTimer) {
      clearTimeout(pendingSleepTimer);
      pendingSleepTimer = null;
    }
    const prev = { ...state.sleepSession };
    const sleptMin = prev.active && prev.startedAt ? Math.max(1, Math.round((now - prev.startedAt) / 60000)) : 0;
    if (prev.active) state.lastSleepEndedAt = now;
    state.sleepSession = {
      active: false,
      startedAt: 0,
      endsAt: 0,
      durationMin: 120,
      source: '',
      displayOffSentAt: 0,
      delaySec: 30,
      escortState: 'none',
      nudgeCount: 0,
      lastNudgeAt: 0,
      inBedAt: 0,
    };
    saveState();
    log(`sleep-guard ended (${reason}), sleptMin=${sleptMin}`);
    return { ok: true, wasSleeping: prev.active, sleptMin, startedAt: prev.startedAt };
  }

  function getJstDayKey(ts = Date.now()) {
    return new Date(ts + 9 * 3600 * 1000).toISOString().slice(0, 10);
  }

  function classifyZone(rawState) {
    const s = String(rawState || '').trim();
    const low = s.toLowerCase();
    if (!s || low === 'unknown' || low === 'unavailable') return { id: 'unknown', label: '', etaHomeMin: 0, minDwellMin: 0, gymId: '' };
    if (low === 'home' || s === '在家' || s === '我的家') return { id: 'home', label: '家', etaHomeMin: 0, minDwellMin: 0, gymId: '' };
    if (low === 'not_home' || s === '离家') return { id: 'not_home', label: '', etaHomeMin: 0, minDwellMin: 0, gymId: '' };
    if (/school|大原|水道橋|水道桥/i.test(s)) return { id: 'school', label: '大原簿記学校 水道橋', etaHomeMin: 60, minDwellMin: 15, gymId: '' };
    if (/gym\s*1|anytime|新鎌ヶ谷|新镰谷/i.test(s)) return { id: 'gym_1', label: 'Anytime Fitness 新鎌ヶ谷', etaHomeMin: 22, minDwellMin: 12, gymId: 'gym_1' };
    if (/gym\s*2|chocozap|白井堀込/i.test(s)) return { id: 'gym_2', label: 'chocoZAP 白井堀込', etaHomeMin: 6, minDwellMin: 8, gymId: 'gym_2' };
    return { id: 'custom_' + low.replace(/[^a-z0-9]+/g, '_'), label: s, etaHomeMin: 30, minDwellMin: 12, gymId: '' };
  }

  async function processZoneTracking(personEnt, now) {
    if (!personEnt) return;
    const zt = state.zoneTrack;
    const raw = String(personEnt.state || '').trim();
    const z = classifyZone(raw);
    if (z.id === 'unknown') return;

    if (z.id !== zt.currentZoneId) {
      // Transitioned into a different state
      const prevId = zt.currentZoneId;
      zt.currentZoneId = z.id;
      zt.currentZoneRaw = raw;
      zt.enteredAt = now;

      if (z.id === 'home') {
        // Arrived home -> clear any pending departure confirmation
        zt.confirmedZoneId = '';
        zt.confirmedLabel = '';
        zt.confirmedDwellMin = 0;
        zt.leftPendingZoneId = '';
        zt.leftPendingAt = 0;
        saveState();
        return;
      }

      if (z.id === 'not_home') {
        if (zt.confirmedZoneId && zt.confirmedZoneId === prevId) {
          zt.leftPendingZoneId = zt.confirmedZoneId;
          zt.leftPendingAt = now;
        }
        saveState();
        return;
      }

      // Entered an away zone (school / gym_1 / gym_2 / custom)
      zt.leftPendingZoneId = '';
      zt.leftPendingAt = 0;
      if (z.id !== zt.confirmedZoneId) {
        zt.confirmedZoneId = '';
        zt.confirmedLabel = '';
        zt.confirmedDwellMin = 0;
      }
      saveState();
      return;
    }

    // Staying in same zone
    const dwellMin = Math.floor((now - (zt.enteredAt || now)) / 60000);
    if (z.id !== 'home' && z.id !== 'not_home') {
      if (dwellMin >= (z.minDwellMin || 10)) {
        if (zt.confirmedZoneId !== z.id) {
          zt.confirmedZoneId = z.id;
          zt.confirmedLabel = z.label || raw;
          log(`zone-guard: confirmed dwell at ${zt.confirmedLabel} (${dwellMin}m)`);
        }
        zt.confirmedDwellMin = dwellMin;

        // Auto gym check-in once per JST calendar day
        if (z.gymId) {
          const today = getJstDayKey(now);
          if (zt.checkedInDayByGym[z.gymId] !== today) {
            zt.checkedInDayByGym[z.gymId] = today;
            saveState();
            if (typeof onGymAutoCheckin === 'function') {
              await Promise.resolve(onGymAutoCheckin({
                gymId: z.gymId,
                zoneId: z.id,
                zoneLabel: z.label,
                dwellMin,
              })).catch((e) => log('zone-guard auto-checkin err: ' + ((e && e.message) || e)));
            }
          }
        }
        saveState();
      }
      return;
    }

    // Staying in not_home after leaving a confirmed zone -> confirm departure after 2 min anti-jitter buffer
    if (z.id === 'not_home' && zt.leftPendingZoneId && zt.leftPendingAt) {
      const leftMs = now - zt.leftPendingAt;
      if (leftMs >= 2 * 60 * 1000) {
        const depZoneId = zt.leftPendingZoneId;
        const depLabel = zt.confirmedLabel || depZoneId;
        const depDwellMin = zt.confirmedDwellMin || 0;
        const depMeta = classifyZone(depLabel);
        const lastPushAt = Number(zt.lastDepartPushAtByZone[depZoneId] || 0);

        zt.leftPendingZoneId = '';
        zt.leftPendingAt = 0;
        zt.confirmedZoneId = '';
        zt.confirmedLabel = '';
        zt.confirmedDwellMin = 0;

        if (now - lastPushAt >= 3 * 3600 * 1000) {
          zt.lastDepartPushAtByZone[depZoneId] = now;
          saveState();
          log(`zone-guard: confirmed departure from ${depLabel} (dwelled ${depDwellMin}m, etaHome=${depMeta.etaHomeMin}m)`);
          if (typeof onZoneDepart === 'function') {
            await Promise.resolve(onZoneDepart({
              zoneId: depZoneId,
              zoneLabel: depLabel,
              etaHomeMin: depMeta.etaHomeMin || 30,
              dwellMin: depDwellMin,
              gymId: depMeta.gymId || '',
            })).catch((e) => log('zone-guard onZoneDepart err: ' + ((e && e.message) || e)));
          }
        } else {
          saveState();
        }
      }
    }
  }

  async function pollOnce(now = Date.now()) {
    // Auto-expire timed quiet sleep session (e.g., 2-hour nap timer while sensors are pending)
    if (state.sleepSession && state.sleepSession.active && state.sleepSession.endsAt > 0 && now >= state.sleepSession.endsAt) {
      endSleepMode('timer-expired');
    }
    if (!state.enabled || typeof fetchHaStates !== 'function') {
      return { ok: false, skipped: 'disabled-or-unconfigured' };
    }
    const states = await fetchHaStates().catch(() => null);
    if (!Array.isArray(states) || !states.length) {
      return { ok: false, skipped: 'ha-unavailable' };
    }

    const connEnt = findEntity(states, ['sensor.yin_jie_noiphone_connection_type'], /^sensor\..*iphone.*connection_type$/i);
    const ssidEnt = findEntity(states, ['sensor.yin_jie_noiphone_ssid'], /^sensor\..*iphone.*_ssid$/i);
    const batEnt = findEntity(states, ['sensor.yin_jie_noiphone_battery_level'], /^sensor\..*iphone.*battery_level$/i);
    const focusEnt = findEntity(states, ['binary_sensor.yin_jie_noiphone_focus'], /^binary_sensor\..*iphone.*_focus$/i);
    const focusNameEnt = findEntity(states, ['sensor.yin_jie_noiphone_focus_name'], /^sensor\..*iphone.*_focus_name$/i);
    const personEnt = findEntity(states, ['person.yj', 'device_tracker.yin_jie_noiphone'], /^device_tracker\..*iphone/i);

    const connType = connEnt ? String(connEnt.state || '').trim() : '';
    const ssid = ssidEnt ? String(ssidEnt.state || '').trim() : '';
    const focusOn = focusEnt ? String(focusEnt.state || '').toLowerCase() === 'on' : false;
    const focusName = focusNameEnt ? String(focusNameEnt.state || '').trim() : '';
    const battery = batEnt && Number.isFinite(Number(batEnt.state)) ? Number(batEnt.state) : state.lastBattery;

    // Compute real iPhone telemetry freshness from HA entity timestamps (not Mac mini poll time!)
    const tsCandidates = [batEnt, connEnt, ssidEnt, personEnt]
      .map((e) => (e && e.last_updated ? Date.parse(e.last_updated) : 0))
      .filter((t) => Number.isFinite(t) && t > 0);
    const latestSensorTs = tsCandidates.length ? Math.max(...tsCandidates) : (state.lastSensorUpdatedAt || 0);
    state.lastSensorUpdatedAt = latestSensorTs;

    // If iPhone sensors are stale (>= 10 min), send silent HA Companion `request_location_update` wake push (max once / 10 min)
    if (typeof requestPhoneUpdate === 'function' && latestSensorTs > 0 && (now - latestSensorTs) >= 10 * 60 * 1000) {
      if ((now - (Number(state.lastWakePushAt) || 0)) >= 10 * 60 * 1000) {
        state.lastWakePushAt = now;
        requestPhoneUpdate().catch(() => {});
      }
    }

    state.lastConnectionType = connType;
    state.lastSsid = ssid;
    state.lastBattery = battery;
    state.lastCheckedAt = now;

    // Auto-detect iPhone Sleep Focus transition -> activate 30s 3-monitor sleep guard
    const isSleepFocus = focusOn && /sleep|睡眠|おやすみ/i.test(focusName);
    if (isSleepFocus && !state.lastFocusActive && !state.sleepSession.active) {
      log(`iPhone Sleep Focus detected (${focusName}) -> starting 30s PC monitor sleep guard`);
      await startSleepMode({ delaySec: 30, source: 'iphone-sleep-focus', silent: true });
    } else if (!isSleepFocus && state.sleepSession.active && state.sleepSession.source === 'iphone-sleep-focus') {
      endSleepMode('iphone-sleep-focus-ended');
    }
    state.lastFocusActive = isSleepFocus;
    state.lastFocusName = focusName;

  const BEDTIME_NUDGE_LINES = [
    { speaker: 'pet', text: '主人，已经进睡眠模式啦，怎么还赖在书桌电脑前呀？再收尾两分钟就快去床上躺着吧。' },
    { speaker: 'advisor', text: '喂喂，书桌人感器还抓着你坐在电脑前呢！快存盘离座，床前人感正等着给你道晚安呢。' },
    { speaker: 'pet', text: '主人再不去睡明天身体要抗议啦，电脑后台交给我和哈基米守着，快乖乖上床嘛。' },
    { speaker: 'advisor', text: '最后催一遍哦，再赖在椅子上我就直接把三块屏摁灭啦，快去床上闭眼睡觉！' },
  ];
  const BEDTIME_NUDGE_GAPS_MS = [60 * 1000, 5 * 60 * 1000, 5 * 60 * 1000, 8 * 60 * 1000];

  async function processBedtimePresenceEscort(states, now) {
    const cfgSensors = state.bedtimeSensors || {};
    const deskCandidates = cfgSensors.deskEntityId
      ? [cfgSensors.deskEntityId]
      : ['binary_sensor.study_presence', 'binary_sensor.desk_presence'];
    const bedCandidates = cfgSensors.bedEntityId
      ? [cfgSensors.bedEntityId]
      : ['binary_sensor.bedroom_bed_presence', 'binary_sensor.bed_presence'];
    const bedFloorCandidates = cfgSensors.bedFloorEntityId
      ? [cfgSensors.bedFloorEntityId]
      : ['binary_sensor.bed_under_presence', 'binary_sensor.under_bed_presence', 'binary_sensor.bed_floor_presence'];

    const deskEnt = findEntity(states, deskCandidates, /^binary_sensor\..*(?:desk|study|computer|pc|书桌|书房).*(?:presence|occupancy|motion)$/i);
    const bedEnt = findEntity(states, bedCandidates, /^binary_sensor\..*(?:bed|bedroom|床前|床上|卧室).*(?:presence|occupancy|motion)$/i);
    const bedFloorEnt = findEntity(states, bedFloorCandidates, /^binary_sensor\..*(?:under_?bed|bed_?under|bed_?floor|床下|下床).*(?:presence|occupancy|motion)$/i);

    const isEntOn = (e) => (e ? /^(on|home|detected|true)$/i.test(String(e.state || '').trim()) : false);
    const deskOn = isEntOn(deskEnt);
    const bedOn = isEntOn(bedEnt);
    const bedFloorOn = isEntOn(bedFloorEnt);

    // 0. Under-bed floor sensor wake-up trigger (床下人感联动起床播报 + 自动退出睡眠模式)
    if (bedFloorEnt && bedFloorOn && canFireWakeBrief(now)) {
      const jstHour = Number(new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Tokyo', hour: '2-digit', hourCycle: 'h23' }).format(new Date(now))) % 24;
      if (state.sleepSession && state.sleepSession.active) {
        const sleptMin = state.sleepSession.startedAt ? Math.floor((now - state.sleepSession.startedAt) / 60000) : 0;
        // Guard against 00:00-05:59 midnight bathroom trips while Sleep Focus is still ON:
        // auto-wake via under-bed sensor fires only between 06:00-22:59 JST after >= 15 min sleep
        if (sleptMin >= 15 && jstHour >= 6 && jstHour < 23) {
          const sleepInfo = endSleepMode('under-bed-sensor', now);
          log(`under-bed-wake: ${bedFloorEnt.entity_id} triggered after ${sleptMin}m sleep -> ending sleep mode & firing wake brief`);
          if (typeof onUnderBedWakeUp === 'function') {
            onUnderBedWakeUp({ source: 'under-bed-sensor', sleepInfo, entityId: bedFloorEnt.entity_id }).catch(() => {});
          }
          return;
        }
      } else if (state.lastSleepEndedAt && (now - state.lastSleepEndedAt) <= 180 * 60 * 1000 && (state.lastWakeBriefAt || 0) < state.lastSleepEndedAt && jstHour >= 6 && jstHour < 23) {
        // Sleep session ended recently (timer expired or Sleep Focus turned off silently) and wake brief hasn't played yet -> fire now on stepping out of bed
        log(`under-bed-wake: ${bedFloorEnt.entity_id} triggered after sleep end -> firing wake brief`);
        if (typeof onUnderBedWakeUp === 'function') {
          onUnderBedWakeUp({ source: 'under-bed-after-sleep-off', sleepInfo: { wasSleeping: true, sleptMin: 0 }, entityId: bedFloorEnt.entity_id }).catch(() => {});
        }
        return;
      }
    }

    if (!state.sleepSession || !state.sleepSession.active) return;

    // Sleep-Mode Screen Keep-Dark Watchdog:
    // Windows VIDEOIDLE=0 means any stray notification/GameViewer wake leaves monitors glowing all night.
    // Every 10 min during active sleep (when desk sensor is clear & PC mouse/kbd idle >= 3 min), silently re-enforce display_off.
    if (state.sleepSession.displayOffSentAt > 0 && !deskOn && typeof controlPc === 'function') {
      const lastDarkAt = Number(state.sleepSession.lastReDarkenAt) || Number(state.sleepSession.displayOffSentAt) || 0;
      if ((now - lastDarkAt) >= 10 * 60 * 1000) {
        const pcUp = typeof checkPcOnline === 'function' ? await checkPcOnline().catch(() => false) : false;
        if (pcUp) {
          const act = typeof checkPcActivity === 'function' ? await checkPcActivity().catch(() => null) : null;
          const idleSec = act && act.ok && typeof act.idleSeconds === 'number' ? act.idleSeconds : 999;
          if (idleSec >= 180) {
            state.sleepSession.lastReDarkenAt = now;
            saveState();
            const r = await controlPc('display_off').catch(() => null);
            if (r && r.ok) log(`sleep-guard keep-dark: re-sent display_off (idle=${idleSec}s)`);
          }
        }
      }
    }

    if (state.sleepSession.escortState === 'in_bed_goodnight') return;
    if (!deskEnt && !bedEnt) return; // Sensors not yet paired in HA -> remain dormant gracefully

    // 1. Captured at bedside -> stop nudging, turn off PC monitors immediately, say Goodnight!
    if (bedOn && !deskOn) {
      state.sleepSession.escortState = 'in_bed_goodnight';
      state.sleepSession.inBedAt = now;
      if (pendingSleepTimer) {
        clearTimeout(pendingSleepTimer);
        pendingSleepTimer = null;
      }
      if (!state.sleepSession.displayOffSentAt && typeof controlPc === 'function') {
        const pcUp = typeof checkPcOnline === 'function' ? await checkPcOnline().catch(() => false) : false;
        if (pcUp) {
          const r = await controlPc('display_off').catch(() => null);
          if (r && r.ok) state.sleepSession.displayOffSentAt = now;
        }
      }
      saveState();
      log(`bedtime-escort: bed sensor captured owner (${bedEnt.entity_id}) -> goodnight & full quiet`);
      if (typeof speakBedGoodnight === 'function') {
        speakBedGoodnight('捕捉到你乖乖上床啦，书房三块屏幕已经替你关掉了，晚安好梦哦。').catch(() => {});
      }
      if (typeof notify === 'function') {
        await notify({
          event: 'reminder',
          title: '🌙 捕捉到主人乖乖上床啦，晚安！',
          body: '床前人感器已确认你躺好，书房三块屏幕已关闭，全屋正式切入静音守护模式。好梦哦～',
          priority: 'quiet',
          skipPcBridge: true,
          barkCall: false,
        });
      }
      return;
    }

    // 2. Still sitting at desk in Sleep Mode -> pause premature display_off and gently nudge via MR3 + Telegram
    if (deskOn && !bedOn) {
      if (pendingSleepTimer) {
        clearTimeout(pendingSleepTimer);
        pendingSleepTimer = null;
      }
      state.sleepSession.escortState = 'waiting_bed';
      const count = Number(state.sleepSession.nudgeCount) || 0;
      if (count >= BEDTIME_NUDGE_LINES.length) return;
      const requiredGap = BEDTIME_NUDGE_GAPS_MS[count] || (5 * 60 * 1000);
      const refAt = Number(state.sleepSession.lastNudgeAt) || Number(state.sleepSession.startedAt) || now;
      if (now - refAt < requiredGap) return;

      const pick = BEDTIME_NUDGE_LINES[count];
      state.sleepSession.nudgeCount = count + 1;
      state.sleepSession.lastNudgeAt = now;
      saveState();
      log(`bedtime-escort: desk still occupied (${deskEnt.entity_id}) -> nudge #${count + 1} (${pick.speaker})`);
      if (typeof speakDeskNudge === 'function') {
        speakDeskNudge(pick.text, { speaker: pick.speaker }).catch(() => {});
      }
      if (typeof notify === 'function') {
        await notify({
          event: 'reminder',
          title: `😴 催睡提醒（第 ${count + 1} 次）`,
          body: pick.text,
          priority: 'quiet',
          skipPcBridge: true,
          barkCall: false,
        });
      }
    }
  }

    // Dual-presence bedtime escort (desk presence nudge -> bedside presence goodnight)
    await processBedtimePresenceEscort(states, now).catch((e) => log('bedtime-escort err: ' + ((e && e.message) || e)));

    // Zone arrival/dwell/departure tracking (auto gym check-in + return-home ETA weather/train push)
    await processZoneTracking(personEnt, now).catch((e) => log('zone-track err: ' + ((e && e.message) || e)));

    const isWifi = /^wi-?fi$/i.test(connType);
    const isCellular = /^(cellular|5g|4g|lte|mobile)$/i.test(connType);
    const onHomeWifi = isWifi && isHomeWifiSsid(ssid);
    const loc = assessOwnerLocation(states, personEnt, now);
    state.lastLocationAssessment = loc;

    // 1. Connected to any home Wi-Fi -> reset away cellular timer cleanly
    if (onHomeWifi) {
      if (state.cellularSince) {
        log(`phone-pc-guard: iPhone back on home Wi-Fi (${ssid}), resetting cellular away timer`);
      }
      state.wasOnHomeWifi = true;
      state.lastHomeWifiSsid = ssid;
      state.lastHomeWifiAt = now;
      state.cellularSince = 0;
      state.triggeredForTripAt = 0;
      state.lastExemptReason = '';
      saveState();
      return { ok: true, mode: 'home_wifi', ssid, battery, location: loc };
    }

    // 2. Disconnected from all home Wi-Fi AND switched to Cellular data
    if (isCellular) {
      // Gate A: GPS + Time comprehensive location fusion!
      // If GPS clearly places owner at home (person=home or distM <= homeRadiusM), switching to 5G/Cellular at home MUST NEVER trigger away display-off!
      if (loc.gpsAtHome) {
        if (state.cellularSince || state.triggeredForTripAt) {
          log(`phone-pc-guard EXEMPT (GPS at home, dist=${loc.distM}m, ${loc.jstTime} JST): cellular at home -> resetting away timer`);
        }
        state.cellularSince = 0;
        state.triggeredForTripAt = 0;
        state.lastExemptReason = `gps_at_home(${loc.distM !== null ? loc.distM + 'm' : 'zone.home'},${loc.jstTime}JST)`;
        state.lastExemptAt = now;
        saveState();
        return { ok: true, mode: 'home_cellular_exempt', ssid, battery, location: loc };
      }

      // Gate B: Active sleep session at home or night home window (21:00-07:30 JST) without strong GPS confirmation of leaving home (>250m)
      if ((state.sleepSession && state.sleepSession.active) || (loc.isNightHomeWindow && !loc.gpsConfirmedAway)) {
        state.cellularSince = 0;
        state.lastExemptReason = state.sleepSession && state.sleepSession.active
          ? 'sleep_session_at_home'
          : `night_home_guard(${loc.jstTime}JST,gps=${loc.personState},dist=${loc.distM}m)`;
        state.lastExemptAt = now;
        saveState();
        return { ok: true, mode: 'night_or_sleep_exempt', ssid, battery, location: loc };
      }

      // Only arm timer once we have observed home Wi-Fi at least once OR GPS confirms away
      const confirmedDeparture = loc.gpsConfirmedAway || (state.wasOnHomeWifi && !loc.gpsAtHome);
      if (!confirmedDeparture) {
        saveState();
        return { ok: true, mode: 'cellular_standby', ssid, battery, location: loc };
      }
      if (!state.cellularSince) {
        state.cellularSince = now;
        log(`phone-pc-guard: iPhone away on Cellular (gps=${loc.personState}, dist=${loc.distM}m, ${loc.jstTime} JST), starting ${state.thresholdMin}m timer`);
        saveState();
        return { ok: true, mode: 'cellular_counting', elapsedMin: 0, location: loc };
      }

      const elapsedMs = now - state.cellularSince;
      const elapsedMin = Math.floor(elapsedMs / 60000);
      const thresholdMs = Math.max(1, Number(state.thresholdMin) || 15) * 60 * 1000;

      if (elapsedMs >= thresholdMs && !state.triggeredForTripAt) {
        // Gate C: Stale telemetry guard -> force a fresh iPhone location/network push first before acting on stale cache
        const sensorAgeMin = latestSensorTs > 0 ? Math.round((now - latestSensorTs) / 60000) : 0;
        if (sensorAgeMin >= 10 && typeof requestPhoneUpdate === 'function' && (now - (Number(state.lastWakePushAt) || 0)) >= 2 * 60 * 1000) {
          state.lastWakePushAt = now;
          requestPhoneUpdate().catch(() => {});
          saveState();
          log(`phone-pc-guard deferred: sensor telemetry stale (${sensorAgeMin}m old), requested live iPhone location refresh first`);
          return { ok: true, mode: 'deferred_stale_refresh', elapsedMin, sensorAgeMin, location: loc };
        }

        const pcOnline = typeof checkPcOnline === 'function' ? await checkPcOnline().catch(() => false) : false;
        if (!pcOnline) {
          state.triggeredForTripAt = now;
          saveState();
          log(`phone-pc-guard: cellular >= ${state.thresholdMin}m, PC is already offline -> skipped quietly`);
          return { ok: true, mode: 'triggered_pc_offline', elapsedMin, location: loc };
        }

        const netAct = typeof checkPcActivity === 'function'
          ? await checkPcActivity().catch(() => null)
          : null;

        // Gate D: Main-model active dialogue exemption (主模型对话豁免 — 正在或近20分钟内与主模型交互绝不息屏/关机!)
        let mainModelRes = null;
        if (typeof checkMainModelActive === 'function') {
          mainModelRes = await checkMainModelActive(netAct).catch(() => null);
        }
        const agyActiveFromPc = Boolean(netAct && netAct.ok && (netAct.agyBusy || netAct.agyRecentActive));
        if ((mainModelRes && mainModelRes.active) || agyActiveFromPc) {
          const reason = (mainModelRes && mainModelRes.reason) || (netAct && netAct.agyBusy ? 'pc-agy-busy' : 'pc-agy-recent');
          state.lastExemptReason = `main_model_chat(${reason})`;
          state.lastExemptAt = now;
          // Push cellularSince forward slightly so it re-checks cleanly after conversation truly ends
          state.cellularSince = now - Math.max(0, thresholdMs - 5 * 60 * 1000);
          saveState();
          log(`phone-pc-guard EXEMPT: owner actively chatting with main model (${reason}) -> skipped display_off`);
          return { ok: true, mode: 'exempt_main_model_chat', reason, elapsedMin, location: loc };
        }

        // Gate E: PC keyboard/mouse actively used within 5 min -> owner is right in front of the PC!
        if (netAct && netAct.ok && netAct.pcUserActive) {
          state.cellularSince = 0;
          state.triggeredForTripAt = 0;
          state.lastExemptReason = `pc_input_active(idle=${netAct.idleSeconds}s)`;
          state.lastExemptAt = now;
          saveState();
          log(`phone-pc-guard EXEMPT: PC keyboard/mouse active (idle=${netAct.idleSeconds}s) -> owner is at desk`);
          return { ok: true, mode: 'exempt_pc_active', idleSeconds: netAct.idleSeconds, location: loc };
        }

        state.triggeredForTripAt = now;
        saveState();

        // Turn off all 3 monitors immediately!
        const dispRes = typeof controlPc === 'function'
          ? await controlPc('display_off').catch((e) => ({ ok: false, error: e.message }))
          : { ok: false, error: 'no-control-fn' };

        const netLine = (netAct && netAct.ok && netAct.ready)
          ? (netAct.busyDownloading
              ? `\n⬇️ 注意：检测到台式机正在下载/传输（下行 ${formatSpeedKBps(netAct.downKBps)} / 上行 ${formatSpeedKBps(netAct.upKBps)}）`
              : `\n📶 当前网络流量：下行 ${formatSpeedKBps(netAct.downKBps)} / 上行 ${formatSpeedKBps(netAct.upKBps)}（无下载任务）`)
          : '';
        const locLine = loc.distM !== null
          ? `📍 GPS 综合核验：距家约 ${loc.distM}m（${loc.zoneLabel || loc.personState} · ${loc.jstTime} JST）`
          : `📍 GPS 状态：${loc.zoneLabel || loc.personState}（${loc.jstTime} JST）`;

        if (typeof notify === 'function') {
          await notify({
            event: 'reminder',
            title: `🌑 确认离家满 ${elapsedMin} 分钟 · 已自动三屏息屏`,
            body: [
              `检测到你的 iPhone 已断开家 Wi-Fi 并切蜂窝数据超过 ${state.thresholdMin} 分钟，且 GPS 确认已离家、当前未与主模型对话，但 ASUS 台式机仍在运行。`,
              locLine,
              dispRes && dispRes.ok
                ? '✅ 已自动帮你关闭台式机三块显示器进入省电状态。'
                : `⚠️ 尝试自动息屏未送达（${(dispRes && dispRes.error) || '请确认台式机新版大肥鱼运行中'}）。`,
              netLine ? netLine.trim() : '',
              '\n需要我顺手帮你远程关机吗？',
            ].filter(Boolean).join('\n'),
            priority: 'normal',
            barkCall: false,
            replyMarkup: {
              inline_keyboard: [
                [
                  { text: '⏻ 确认立即关机', callback_data: 'ha:pc:shutdown_confirm' },
                  { text: '😴 改为远程休眠', callback_data: 'ha:pc:sleep' },
                ],
                [{ text: '🖥️ 保持运行（不用关）', callback_data: 'ha:pc:cancel' }],
              ],
            },
          });
        }
        log(`phone-pc-guard TRIGGERED after ${elapsedMin}m away on Cellular (dist=${loc.distM}m): display_off=${Boolean(dispRes && dispRes.ok)}`);
        return { ok: true, mode: 'triggered_pc_online', elapsedMin, displayOffOk: Boolean(dispRes && dispRes.ok), location: loc };
      }

      saveState();
      return { ok: true, mode: 'cellular_counting', elapsedMin, triggered: Boolean(state.triggeredForTripAt), location: loc };
    }

    // 3. Connected to an outside Wi-Fi (neither home Wi-Fi nor cellular) -> pause cellular counter
    if (isWifi && !onHomeWifi && state.cellularSince) {
      state.cellularSince = 0;
    }
    saveState();
    return { ok: true, mode: isWifi ? 'outside_wifi' : 'other', connType, ssid, battery };
  }

  function getStatus() {
    const cellularElapsedMin = state.cellularSince ? Math.floor((Date.now() - state.cellularSince) / 60000) : 0;
    return {
      enabled: state.enabled,
      thresholdMin: state.thresholdMin,
      homeWifiSsids: state.homeWifiSsids,
      wasOnHomeWifi: state.wasOnHomeWifi,
      lastHomeWifiSsid: state.lastHomeWifiSsid,
      lastConnectionType: state.lastConnectionType,
      lastSsid: state.lastSsid,
      lastBattery: state.lastBattery,
      lastFocusName: state.lastFocusName,
      cellularSince: state.cellularSince,
      cellularElapsedMin,
      triggeredForTripAt: state.triggeredForTripAt,
      zoneTrack: { ...state.zoneTrack },
      bedtimeSensors: { ...state.bedtimeSensors },
      sleepSession: { ...state.sleepSession },
      lastWakeBriefAt: state.lastWakeBriefAt || 0,
      lastCheckedAt: state.lastCheckedAt,
      lastSensorUpdatedAt: state.lastSensorUpdatedAt || 0,
      sensorStaleMin: state.lastSensorUpdatedAt ? Math.max(0, Math.round((Date.now() - state.lastSensorUpdatedAt) / 60000)) : null,
      lastLocationAssessment: state.lastLocationAssessment || null,
      lastExemptReason: state.lastExemptReason || '',
      lastExemptAt: state.lastExemptAt || 0,
    };
  }

  async function triggerPhoneRefresh() {
    if (typeof requestPhoneUpdate === 'function') {
      state.lastWakePushAt = Date.now();
      await requestPhoneUpdate().catch(() => {});
      await new Promise((r) => setTimeout(r, 2500));
    }
    await pollOnce(Date.now()).catch(() => {});
    return getStatus();
  }

  function isQuietSleeping(now = Date.now()) {
    if (!state.sleepSession || !state.sleepSession.active) return false;
    if (state.sleepSession.endsAt > 0 && now >= state.sleepSession.endsAt) {
      endSleepMode('timer-expired', now);
      return false;
    }
    return true;
  }

  function canFireWakeBrief(now = Date.now()) {
    const gapMs = 20 * 60 * 1000; // 20-minute dedup across Sleep Focus OFF / under-bed sensor / manual shortcut
    return !state.lastWakeBriefAt || (now - state.lastWakeBriefAt) >= gapMs;
  }

  function markWakeBriefFired(now = Date.now()) {
    state.lastWakeBriefAt = now;
    saveState();
    return state.lastWakeBriefAt;
  }

  function setBedtimeSensors({ deskEntityId, bedEntityId, bedFloorEntityId } = {}) {
    if (!state.bedtimeSensors) state.bedtimeSensors = { deskEntityId: '', bedEntityId: '', bedFloorEntityId: '' };
    if (deskEntityId !== undefined) state.bedtimeSensors.deskEntityId = String(deskEntityId || '').trim();
    if (bedEntityId !== undefined) state.bedtimeSensors.bedEntityId = String(bedEntityId || '').trim();
    if (bedFloorEntityId !== undefined) state.bedtimeSensors.bedFloorEntityId = String(bedFloorEntityId || '').trim();
    saveState();
    return { ok: true, bedtimeSensors: { ...state.bedtimeSensors } };
  }

  return {
    pollOnce,
    startSleepMode,
    endSleepMode,
    setBedtimeSensors,
    canFireWakeBrief,
    markWakeBriefFired,
    triggerPhoneRefresh,
    isQuietSleeping,
    getStatus,
    isHomeWifiSsid,
  };
}

module.exports = {
  createPhonePcGuard,
  DEFAULT_HOME_WIFI_SSIDS,
  DEFAULT_HOME_WIFI_PREFIXES,
};
