'use strict';

/**
 * Dual-Voice Interactive Theater Engine (Escalating Pity / Random Mischief System)
 * -------------------------------------------------------------------------------
 * Tracks consecutive normal FishPet single-voice broadcasts and steadily raises
 * the hijack probability (pity escalation). When triggered, turns a normal
 * broadcast into a multi-beat multi-voice interactive skit between Hakimi
 * (impish / mature / mystery voice pool) and FishPet (live2d expression + lip-sync).
 *
 * Custom user scripts can be appended or overridden in:
 *   <userAccountsDir>/voice-theater-scripts.json
 */

const fs = require('fs');
const path = require('path');
const { BUILTIN_SCRIPTS } = require('./voice_theater_scripts');

const VOICE_PROFILES = Object.freeze({
  fish: {
    id: '', // empty => use FishPet's default configured BreezeBlue voice
    label: '大肥鱼',
    speed: 0, // 0 => inherit active FishPet speed from pet-voice.json
  },
  hakimi: {
    id: 'voc_2msv3gywnwjj', // 哈基米参谋（小恶魔古灵精怪版）
    label: '哈基米（小恶魔）',
    speed: 1.08,
  },
  hakimi_alt: {
    id: 'voc_seewbquy8a43', // 哈基米参谋（紫毛猫微御姐版）
    label: '哈基米（微御姐）',
    speed: 1.05,
  },
  mystery_soft: {
    id: 'voc_t8fg3jzdg7yu', // 浅夏余音（神秘客串声线）
    label: '神秘声线',
    speed: 1.05,
  },
});

const RANDOM_MYSTERY_POOL = ['hakimi', 'hakimi_alt', 'mystery_soft'];

const DEFAULT_CONFIG = Object.freeze({
  enabled: true,
  baseChance: 0.08,      // 初始触发概率 8%
  stepIncrease: 0.07,    // 每次正常播报未被抢麦，概率 +7%
  maxChance: 0.85,       // 概率上限 85%
  hardPityCount: 12,     // 连续 12 次未触发则第 13 次必触发保底
  cooldownSec: 180,      // 触发后冷却 180 秒，防连续刷屏
  minTextChars: 6,       // 太短的语气词不抢麦
  maxTextChars: 220,     // 超长播报不强行套剧场，避免合成超时
});

function clampNum(v, min, max, fallback) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function createVoiceTheater({ stateFile, customScriptsFile, log = () => {} } = {}) {
  let state = {
    config: { ...DEFAULT_CONFIG },
    missCount: 0,
    totalNormalCount: 0,
    totalTriggeredCount: 0,
    lastTriggeredAt: 0,
    lastEventId: '',
    lastRoll: null,
    history: [], // last 12 triggers
  };

  function loadState() {
    if (!stateFile || !fs.existsSync(stateFile)) return;
    try {
      const raw = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
      if (raw && typeof raw === 'object') {
        state = {
          ...state,
          ...raw,
          config: { ...DEFAULT_CONFIG, ...(raw.config || {}) },
          history: Array.isArray(raw.history) ? raw.history.slice(-12) : [],
        };
      }
    } catch (e) {
      log('voice-theater load err: ' + ((e && e.message) || e));
    }
  }

  function saveState() {
    if (!stateFile) return;
    try {
      fs.mkdirSync(path.dirname(stateFile), { recursive: true });
      fs.writeFileSync(stateFile, JSON.stringify(state, null, 2), 'utf8');
    } catch (e) {
      log('voice-theater save err: ' + ((e && e.message) || e));
    }
  }

  loadState();

  function listScripts() {
    let custom = [];
    if (customScriptsFile && fs.existsSync(customScriptsFile)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(customScriptsFile, 'utf8'));
        if (Array.isArray(parsed)) custom = parsed;
        else if (parsed && Array.isArray(parsed.scripts)) custom = parsed.scripts;
      } catch (e) {
        log('voice-theater custom scripts parse err: ' + ((e && e.message) || e));
      }
    }
    const merged = new Map();
    for (const sc of BUILTIN_SCRIPTS) merged.set(sc.id, sc);
    for (const sc of custom) {
      if (sc && sc.id && Array.isArray(sc.beats) && sc.beats.length) {
        merged.set(String(sc.id), sc);
      }
    }
    return [...merged.values()].filter((s) => s.disabled !== true);
  }

  function currentChance() {
    const c = state.config;
    if (c.hardPityCount > 0 && state.missCount >= c.hardPityCount) return 1.0;
    const raw = c.baseChance + state.missCount * c.stepIncrease;
    return Number(Math.min(c.maxChance, Math.max(0, raw)).toFixed(4));
  }

  function resolveSpeaker(speakerKey, voiceIdOverride = '') {
    if (voiceIdOverride) {
      return { speaker: speakerKey || 'custom', voiceId: voiceIdOverride, speed: 1.06, label: '自定义声线' };
    }
    if (speakerKey === 'random_voice') {
      const pickedKey = RANDOM_MYSTERY_POOL[Math.floor(Math.random() * RANDOM_MYSTERY_POOL.length)];
      const p = VOICE_PROFILES[pickedKey] || VOICE_PROFILES.hakimi;
      return { speaker: pickedKey, voiceId: p.id, speed: p.speed, label: p.label };
    }
    const p = VOICE_PROFILES[speakerKey] || VOICE_PROFILES.fish;
    return { speaker: speakerKey || 'fish', voiceId: p.id, speed: p.speed, label: p.label };
  }

  function computeScriptWeight(sc, baseText, nowDate = new Date(), healthContext = null) {
    const h = healthContext && typeof healthContext === 'object' ? healthContext : null;
    // Health-aware guard: never scold/tell user to sleep when Apple Watch proves they just woke up!
    if (sc.requireNotJustWokeUp && h && h.justWokeUp) {
      return 0;
    }
    if (sc.requireHealth) {
      if (!h) return 0;
      if (sc.requireHealth === 'justWokeUp' && !h.justWokeUp) return 0;
      if (sc.requireHealth === 'sleepDeprived' && !h.isSleepDeprived) return 0;
      if (sc.requireHealth === 'freshRecovery' && !h.isFreshRecovery) return 0;
    }
    let w = Math.max(1, Number(sc.weight) || 10);
    if (sc.requireHealth) w *= 3.2;
    const txt = String(baseText || '');
    // Strict topic gate: skits declaring matchRegex ONLY trigger when the broadcast actually matches that topic!
    // (Prevents e.g. washing-machine/balcony skits firing on unrelated task-completion announcements.)
    if (sc.matchRegex) {
      let matched = false;
      try {
        const rx = sc.matchRegex instanceof RegExp ? sc.matchRegex : new RegExp(sc.matchRegex, 'i');
        matched = rx.test(txt);
      } catch {}
      if (!matched) return 0;
      w *= 4.5;
    }
    // Strict time-of-day gate: time-specific skits (e.g. morning greeting / late-night) never fire outside their window
    if (Array.isArray(sc.hourRange) && sc.hourRange.length === 2) {
      const hr = nowDate.getHours();
      const [hStart, hEnd] = sc.hourRange;
      const inRange = hStart <= hEnd ? (hr >= hStart && hr <= hEnd) : (hr >= hStart || hr <= hEnd);
      if (!inRange) return 0;
      w *= 2.0;
    }
    return w;
  }

  function pickScript(forceEventId = '', baseText = '', nowDate = new Date(), healthContext = null) {
    const scripts = listScripts();
    if (!scripts.length) return null;
    if (forceEventId) {
      const exact = scripts.find((s) => s.id === forceEventId || String(s.title || '').includes(forceEventId));
      if (exact) return exact;
    }
    // Avoid immediate back-to-back duplicate script when >= 2 scripts exist
    const pool = scripts.length > 1 && state.lastEventId
      ? scripts.filter((s) => s.id !== state.lastEventId)
      : scripts;
    const weighted = pool
      .map((sc) => ({ sc, w: computeScriptWeight(sc, baseText, nowDate, healthContext) }))
      .filter((x) => x.w > 0);
    if (!weighted.length) return scripts[0];
    const totalWeight = weighted.reduce((sum, x) => sum + x.w, 0);
    let r = Math.random() * totalWeight;
    for (const item of weighted) {
      r -= item.w;
      if (r <= 0) return item.sc;
    }
    return weighted[weighted.length - 1].sc;
  }

  function adaptPerspectiveForSpeaker(rawText, speakerKey, templatePrefix = '') {
    let t = String(rawText || '').trim();
    if (!t) return '';
    const isHakimi = speakerKey === 'hakimi' || speakerKey === 'hakimi_alt';
    const isFish = speakerKey === 'fish';
    const prefixHasUserAddress = /主人/.test(String(templatePrefix || ''));
    const hasPrefix = String(templatePrefix || '').trim().length > 0;
    if (isHakimi) {
      // Hakimi addresses the user as "你", never FishPet's "主人主人"
      t = t
        .replace(/^(?:主人主人|主人呀?)[，,！!～~\s]+/g, '')
        .replace(/([。！？!?；;]\s*)(?:主人主人|主人呀?)[，,！!～~\s]+/g, '$1')
        .replace(/让主人/g, '让你')
        .replace(/给主人/g, '给你')
        .replace(/跟主人/g, '跟你')
        .replace(/帮主人/g, '帮你')
        .replace(/告诉主人/g, '告诉你')
        .replace(/主人(?=(?:千万|快|别|放心|今天|明天|记得|可以|要不要|最近|现在|刚刚))/g, '你')
        .replace(/你托我查的那件事/g, '你让我查的那件事')
        .replace(/收到(?:哈基米|参谋)指挥啦[，,]?\s*(?:已经)?(?:帮你|替你)?/g, '我刚才已经帮你');
      const beforeSelf = t;
      t = t
        .replace(/(?:后台的?|幕后的?)?(?:首席参谋|哈基米参谋|哈基米|参谋)(?:那边|那头|这边)?(?=(?:那事儿?|那件事儿?|这事儿?|这件事儿?|那个|这个|刚才|刚刚|已经|已|把|帮|替|给|做好|搞定|完成|查完|记好|发好|改好|修好|处理|回复|回信|写好|整理|上线|跑通|同步|说|回|报|查|算|看|盯|测|确认|发现|提醒|全|都|也|又|刚|正|在|就|不|会))/g, '我')
        .replace(/^(?:哈基米|参谋)(?=[把已刚做搞完查记发改修那这说])/g, '我')
        .replace(/我我+/g, '我');
      if (t !== beforeSelf) {
        // Strip third-person indirect-quote "说" left over after rewriting Hakimi -> 我
        t = t.replace(/([——\-：:，,]\s*)说(?=[不这那已刚可还真挺超能有会要其])/g, '$1');
      }
    } else if (isFish) {
      if (prefixHasUserAddress || hasPrefix) {
        t = t.replace(/^(?:主人主人|主人呀?)[，,！!～~\s]+/g, '');
      }
      const beforeSelf = t;
      t = t
        .replace(/(?:桌面上的?|家里电脑上的?)?大肥鱼(?:那边|那头|这边)?(?=(?:那事儿?|那件事儿?|这事儿?|这件事儿?|那个|这个|刚才|刚刚|已经|已|把|帮|替|给|做好|搞定|完成|查完|记好|发好|改好|修好|处理|回复|回信|写好|整理|上线|跑通|同步|说|回|报|查|算|看|盯|测|确认|发现|提醒|全|都|也|又|刚|正|在|就|不|会))/g, '我')
        .replace(/^(?:(?:主人主人|主人呀?)[，,！!～~\s]*)?大肥鱼(?=[把已刚做搞完查记发改修那这说])/g, (m) => m.replace(/大肥鱼$/, '我'))
        .replace(/我我+/g, '我');
      if (t !== beforeSelf) {
        t = t.replace(/([——\-：:，,]\s*)说(?=[不这那已刚可还真挺超能有会要其])/g, '$1');
      }
    }
    return t.trim();
  }

  function buildFatigueNote(h) {
    const sleepNum = h && h.sleepHours != null && Number.isFinite(Number(h.sleepHours)) ? Number(h.sleepHours) : null;
    const hrvNum = h && h.hrv != null && Number.isFinite(Number(h.hrv)) ? Math.round(Number(h.hrv)) : null;
    if (sleepNum !== null && sleepNum > 0 && sleepNum < 6.0) {
      return hrvNum !== null && hrvNum < 28
        ? `最近才睡了 ${sleepNum} 小时，HRV 也掉到 ${hrvNum} 了`
        : `最近才睡了 ${sleepNum} 小时，睡眠明显偏少`;
    }
    if (hrvNum !== null && hrvNum < 28) {
      return sleepNum !== null && sleepNum >= 6.0
        ? `虽然最近睡了 ${sleepNum} 小时，但 HRV 掉到 ${hrvNum} 了，身体恢复还没完全跟上`
        : `最近 HRV 掉到 ${hrvNum} 了，身体有点透支`;
    }
    return '最近状态有点累，恢复指数偏低';
  }

  function getRadioTimeSlot(nowDate = new Date()) {
    let hr = nowDate.getHours();
    try {
      const formatted = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Tokyo', hour: '2-digit', hourCycle: 'h23' }).format(nowDate);
      const parsed = Number(formatted);
      if (Number.isFinite(parsed)) hr = parsed % 24;
    } catch {}
    if (hr >= 5 && hr < 9) return '早间';
    if (hr >= 9 && hr < 12) return '晨间';
    if (hr >= 12 && hr < 18) return '午后';
    return '深夜';
  }

  function materializeScript(script, baseText, healthContext = null, nowDate = new Date()) {
    const cleanBase = String(baseText || '').trim();
    const h = healthContext && typeof healthContext === 'object' ? healthContext : {};
    const sharedVars = {
      sleepHours: h.sleepHours != null ? String(h.sleepHours) : '充足的',
      wakeAt: h.wakeAt || '刚刚',
      awakeHours: h.awakeHours != null ? String(h.awakeHours) : '没多久',
      hrv: h.hrv != null ? String(Math.round(Number(h.hrv))) : '平稳',
      rhr: h.restingHeartRate != null ? String(Math.round(Number(h.restingHeartRate))) : '平稳',
      heartRate: h.heartRate != null ? String(Math.round(Number(h.heartRate))) : '平稳',
      spo2: h.spo2 != null ? String(h.spo2) : '98',
      fatigueNote: buildFatigueNote(h),
      radioSlot: getRadioTimeSlot(nowDate),
    };
    const beats = (script.beats || []).map((b) => {
      const sp = resolveSpeaker(b.speaker, b.voiceId || '');
      const tpl = String(b.template || b.text || '');
      const textIdx = tpl.indexOf('{{text}}');
      const templatePrefix = textIdx >= 0 ? tpl.slice(0, textIdx) : '';
      const vars = {
        ...sharedVars,
        text: adaptPerspectiveForSpeaker(cleanBase, sp.speaker, templatePrefix),
      };
      const text = tpl.replace(/\{\{(\w+)\}\}/g, (_m, k) => (vars[k] !== undefined ? vars[k] : '')).trim();
      return {
        speaker: sp.speaker,
        speakerLabel: sp.label,
        voiceId: sp.voiceId,
        speed: Number(b.speed) || sp.speed,
        text,
        bubblePrefix: String(b.bubblePrefix || ''),
        emotion: String(b.emotion || ''),
        lipSync: b.lipSync !== false,
        pauseAfterMs: Math.max(0, Math.min(2000, Number(b.pauseAfterMs) || 0)),
      };
    }).filter((b) => b.text);
    return {
      triggered: true,
      eventId: script.id,
      eventTitle: script.title || script.id,
      beats,
    };
  }

  function rollAndPlan({ text = '', force = false, forceEventId = '', rng = Math.random, healthContext = null, nowMs = null } = {}) {
    const cleanText = String(text || '').trim();
    const cfg = state.config;
    const now = Number.isFinite(Number(nowMs)) && Number(nowMs) > 0 ? Number(nowMs) : Date.now();

    if (!force) {
      if (!cfg.enabled) {
        return { triggered: false, reason: 'disabled', chance: currentChance(), missCount: state.missCount };
      }
      if (cleanText.length < cfg.minTextChars || cleanText.length > cfg.maxTextChars) {
        return { triggered: false, reason: 'length-filtered', chance: currentChance(), missCount: state.missCount };
      }
      const inCooldown = cfg.cooldownSec > 0 && state.lastTriggeredAt > 0 && ((now - state.lastTriggeredAt) < cfg.cooldownSec * 1000);
      if (inCooldown) {
        state.missCount += 1;
        state.totalNormalCount += 1;
        saveState();
        return {
          triggered: false,
          reason: 'cooldown',
          chance: currentChance(),
          missCount: state.missCount,
        };
      }
      const chance = currentChance();
      const roll = Number(rng());
      state.lastRoll = { at: now, roll: Number(roll.toFixed(4)), chance };
      if (roll >= chance) {
        state.missCount += 1;
        state.totalNormalCount += 1;
        saveState();
        return {
          triggered: false,
          reason: 'miss',
          roll,
          chanceBefore: chance,
          chanceNext: currentChance(),
          missCount: state.missCount,
        };
      }
    }

    const script = pickScript(forceEventId, cleanText, new Date(now), healthContext);
    if (!script) {
      return { triggered: false, reason: 'no-scripts', chance: currentChance(), missCount: state.missCount };
    }
    const plan = materializeScript(script, cleanText || '主人，今天记得按时喝水休息哦～', healthContext, new Date(now));
    state.missCount = 0;
    state.totalTriggeredCount += 1;
    state.lastTriggeredAt = now;
    state.lastEventId = script.id;
    state.history.push({ at: now, eventId: script.id, title: script.title, forced: Boolean(force) });
    if (state.history.length > 12) state.history = state.history.slice(-12);
    saveState();
    log(`voice-theater triggered: ${script.id} (${script.title}) beats=${plan.beats.length} forced=${Boolean(force)}`);
    return {
      ...plan,
      missCount: 0,
      chanceNext: currentChance(),
    };
  }

  function updateConfig(patch = {}) {
    if (!patch || typeof patch !== 'object') return getStatus();
    const next = { ...state.config };
    if (patch.enabled !== undefined) next.enabled = Boolean(patch.enabled);
    if (patch.baseChance !== undefined) next.baseChance = clampNum(patch.baseChance, 0, 1, next.baseChance);
    if (patch.stepIncrease !== undefined) next.stepIncrease = clampNum(patch.stepIncrease, 0, 0.5, next.stepIncrease);
    if (patch.maxChance !== undefined) next.maxChance = clampNum(patch.maxChance, next.baseChance, 1, next.maxChance);
    if (patch.hardPityCount !== undefined) next.hardPityCount = Math.round(clampNum(patch.hardPityCount, 0, 100, next.hardPityCount));
    if (patch.cooldownSec !== undefined) next.cooldownSec = Math.round(clampNum(patch.cooldownSec, 0, 3600, next.cooldownSec));
    state.config = next;
    saveState();
    return getStatus();
  }

  function getStatus() {
    const scripts = listScripts();
    return {
      enabled: state.config.enabled,
      config: { ...state.config },
      missCount: state.missCount,
      currentChance: currentChance(),
      totalNormalCount: state.totalNormalCount,
      totalTriggeredCount: state.totalTriggeredCount,
      lastEventId: state.lastEventId,
      lastTriggeredAt: state.lastTriggeredAt,
      scriptsCount: scripts.length,
      scripts: scripts.map((s) => ({ id: s.id, title: s.title, category: s.category || '自定义', weight: s.weight || 10, beats: (s.beats || []).length })),
      voiceProfiles: VOICE_PROFILES,
      customScriptsFile: customScriptsFile || '',
    };
  }

  return {
    rollAndPlan,
    updateConfig,
    getStatus,
    listScripts,
    currentChance,
    VOICE_PROFILES,
    BUILTIN_SCRIPTS,
  };
}

module.exports = {
  createVoiceTheater,
  VOICE_PROFILES,
  DEFAULT_CONFIG,
  BUILTIN_SCRIPTS,
};
