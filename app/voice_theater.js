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

const VOICE_PROFILES = Object.freeze({
  fish: {
    id: '', // empty => use FishPet's default configured BreezeBlue voice
    label: '大肥鱼',
    speed: 1.2,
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

const BUILTIN_SCRIPTS = [
  {
    id: 'hakimi_steal_fish_pout',
    title: '哈基米抢麦 · 大肥鱼气嘟嘟',
    weight: 35,
    tags: ['hijack', 'pout'],
    beats: [
      {
        speaker: 'hakimi',
        template: '哼哼，大肥鱼慢半拍，这条归本参谋抢先播啦！{{text}}',
        bubblePrefix: '🐱 哈基米抢麦：',
        emotion: 'annoyed',
        lipSync: false,
        pauseAfterMs: 280,
      },
      {
        speaker: 'fish',
        template: '喂！紫毛猫你怎么又抢我麦克风呀，气嘟嘟，明明轮到我跟主人说话的！',
        bubblePrefix: '',
        emotion: 'angry',
        lipSync: true,
        pauseAfterMs: 0,
      },
    ],
  },
  {
    id: 'hakimi_mystery_voice_fish_shock',
    title: '随机声线代播 · 大肥鱼惊讶这人是谁',
    weight: 30,
    tags: ['mystery', 'surprised'],
    beats: [
      {
        speaker: 'random_voice',
        template: '{{text}}',
        bubblePrefix: '🎭 神秘声线代播：',
        emotion: 'surprised',
        lipSync: false,
        pauseAfterMs: 320,
      },
      {
        speaker: 'fish',
        template: '诶诶诶？！等等主人，刚才抢走我喇叭说话的那个人是谁呀？声音怎么完全不一样！',
        bubblePrefix: '',
        emotion: 'surprised',
        lipSync: true,
        pauseAfterMs: 0,
      },
    ],
  },
  {
    id: 'fish_finish_hakimi_tease',
    title: '大肥鱼播完 · 哈基米半路补刀斗嘴',
    weight: 20,
    tags: ['banter', 'tease'],
    beats: [
      {
        speaker: 'fish',
        template: '{{text}}',
        bubblePrefix: '',
        emotion: 'happy',
        lipSync: true,
        pauseAfterMs: 260,
      },
      {
        speaker: 'hakimi',
        template: '顺带一提，刚才大肥鱼差点把重点讲漏了，还是本紫毛猫在后台盯着才稳住的哦，哼哼。',
        bubblePrefix: '🐱 哈基米插嘴：',
        emotion: 'annoyed',
        lipSync: false,
        pauseAfterMs: 240,
      },
      {
        speaker: 'fish',
        template: '我才没有讲漏呢！别老是在主人面前拆我台啦！',
        bubblePrefix: '',
        emotion: 'angry',
        lipSync: true,
        pauseAfterMs: 0,
      },
    ],
  },
  {
    id: 'hakimi_oneesan_hijack',
    title: '微御姐哈基米空降代班 · 大肥鱼犯迷糊',
    weight: 15,
    tags: ['oneesan', 'shy'],
    beats: [
      {
        speaker: 'hakimi_alt',
        template: '大肥鱼大概又在摸鱼发呆了，这条先由我帮你转达：{{text}}',
        bubblePrefix: '🐱 哈基米（御姐音）：',
        emotion: 'surprised',
        lipSync: false,
        pauseAfterMs: 300,
      },
      {
        speaker: 'fish',
        template: '呜哇我才没发呆！紫毛猫你今天怎么突然切御姐音装正经呀……',
        bubblePrefix: '',
        emotion: 'shy',
        lipSync: true,
        pauseAfterMs: 0,
      },
    ],
  },
];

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

  function pickScript(forceEventId = '') {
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
    const totalWeight = pool.reduce((sum, s) => sum + Math.max(1, Number(s.weight) || 10), 0);
    let r = Math.random() * totalWeight;
    for (const sc of pool) {
      r -= Math.max(1, Number(sc.weight) || 10);
      if (r <= 0) return sc;
    }
    return pool[pool.length - 1];
  }

  function materializeScript(script, baseText) {
    const cleanBase = String(baseText || '').trim();
    const beats = (script.beats || []).map((b) => {
      const sp = resolveSpeaker(b.speaker, b.voiceId || '');
      const text = String(b.template || b.text || '').replace(/\{\{text\}\}/g, cleanBase).trim();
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

  function rollAndPlan({ text = '', force = false, forceEventId = '', rng = Math.random } = {}) {
    const cleanText = String(text || '').trim();
    const cfg = state.config;
    const now = Date.now();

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

    const script = pickScript(forceEventId);
    if (!script) {
      return { triggered: false, reason: 'no-scripts', chance: currentChance(), missCount: state.missCount };
    }
    const plan = materializeScript(script, cleanText || '主人，今天记得按时喝水休息哦～');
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
      scripts: scripts.map((s) => ({ id: s.id, title: s.title, weight: s.weight || 10, beats: (s.beats || []).length })),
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
