/* ===========================================================================
 * 大肥鱼桌宠 —— 非官方个人实验分支
 * ---------------------------------------------------------------------------
 * 源码来源：https://github.com/ygc06/fishpet-release
 * 本分支修改者：JTomBall
 *
 * 声明：未获原作者明确授权，仅供小范围测试交流，请勿商用或二次分发。
 *       原作者如有异议，请通过仓库 issue 联系，将立即停止分发并配合处理。
 *
 * 素材：Live2D「大肥鱼」角色模型、贴图、原角色形象版权归角色原作者
 *       （神宫凉子 / 霓虹猫_NeonNeko 等），详见《素材来源与授权说明.md》。
 *       第三方组件（Electron / Live2D Cubism / PixiJS / ws 等）各自受其许可证约束。
 * =========================================================================== */
(function initializeFishPetEmotionVisuals(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.FishPetEmotionVisuals = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function createApi() {
  'use strict';

  const VERSION = '1.2.0';
  const SLEEP_ENTER_ENERGY = 4;
  const WAKE_AT_ENERGY = 10;
  const LOW_ENERGY_QUIET = 16;
  const CRY_VALENCE = -36;
  const SAD_VALENCE = -16;
  const TRANSIENT_EMOTION_MS = 6 * 60_000;
  const STRONG_EMOTION_MS = 12 * 60_000;
  const YANDERE_EMOTION_MS = 15 * 60_000;
  const EXPRESSION_LOOKS = Object.freeze([
    'neutral',
    'smile',
    'happy',
    'angry',
    'cry',
    'sad',
    'dizzy',
    'smug',
    'blush',
    'sweat',
    'blank',
    'heart',
  ]);

  const TEXT_RULES = Object.freeze([
    Object.freeze({
      kind: 'yandere',
      look: 'heart',
      source: '病娇',
      pattern: /病娇|占有欲|独占|只能(?:看|想|属于)|不许(?:离开|看别人)|你是我的|我的东西|藏起来|吃醋|嫉妒|一直看着我|盯得过分|太在乎/,
      strong: true,
      heartEyes: true,
    }),
    Object.freeze({
      kind: 'cry',
      look: 'cry',
      source: '伤心',
      pattern: /哭|泪|抽噎|抽泣|呜咽|难过|伤心|委屈|心凉|心碎|心酸|难受|扎心|崩溃|低落|失落|想哭|掉泪/,
      strong: true,
      tears: true,
    }),
    Object.freeze({
      kind: 'angry',
      look: 'angry',
      source: '生气',
      pattern: /愤怒|生气|恼火|火大|气死|炸毛|炸了|震怒|发火|不爽|恼怒|凶巴巴|烦死|带刺/,
      strong: true,
    }),
    Object.freeze({
      kind: 'dizzy',
      look: 'dizzy',
      source: '发晕',
      pattern: /发晕|头晕|眩晕|天旋地转|转圈圈|眼冒金星|晕乎乎|看晕/,
      strong: true,
    }),
    Object.freeze({
      kind: 'anxious',
      look: 'sweat',
      source: '紧张',
      pattern: /紧张|害怕|慌|惊恐|冷汗|焦虑|不安|急得|发抖|心跳得厉害|忐忑|绷住/,
      strong: true,
    }),
    Object.freeze({
      kind: 'blush',
      look: 'blush',
      source: '害羞',
      pattern: /害羞|羞|臊|脸红|耳根|心动|心跳|想他|想靠|被撩|黏|贴近|蹭|软了|暖暖|暧昧|喜欢/,
    }),
    Object.freeze({
      kind: 'smug',
      look: 'smug',
      source: '得意',
      pattern: /得意|坏笑|狡黠|阴阳|屑|嘚瑟|傲娇|拿捏|小小得意|欠揍|坏心眼| smug /i,
    }),
    Object.freeze({
      kind: 'blank',
      look: 'blank',
      source: '发愣',
      pattern: /^空$|发愣|呆住|放空|空白|麻木|发懵|木然|失神|没反应/,
    }),
    Object.freeze({
      kind: 'happy',
      look: 'happy',
      source: '开心',
      pattern: /开心|高兴|雀跃|兴奋|被哄|满足|甜|轻快|舒服|想笑|笑出来|笑成|幸福感|快乐|狂喜/,
    }),
    Object.freeze({
      kind: 'smile',
      look: 'smile',
      source: '放松',
      pattern: /微笑|笑了笑|想逗|好奇|松快|松了|温柔|安心|放松/,
    }),
  ]);

  function finite(value, fallback) {
    const number = Number(value);
    return Number.isFinite(number) ? number : fallback;
  }

  function firstFinite(...values) {
    for (const value of values) {
      const number = Number(value);
      if (Number.isFinite(number)) return number;
    }
    return 0;
  }

  function timestampMs(value) {
    if (value == null || value === '') return 0;
    const number = Number(value);
    if (!Number.isFinite(number) || number <= 0) return 0;
    return number < 1e12 ? number * 1000 : number;
  }

  function clamp(value, minimum, maximum) {
    return Math.max(minimum, Math.min(maximum, value));
  }

  function smoothStep(value) {
    const t = clamp(value, 0, 1);
    return t * t * (3 - 2 * t);
  }

  function text(value) {
    if (value == null) return '';
    if (typeof value === 'string') return value;
    if (typeof value === 'object') {
      if (value.text != null) return String(value.text);
      if (value.label != null) return String(value.label);
      if (value.name != null) return String(value.name);
    }
    return String(value);
  }

  function stringList(value) {
    if (!Array.isArray(value)) return [];
    const out = [];
    for (const item of value) {
      const part = text(item).trim();
      if (part) out.push(part);
    }
    return out;
  }

  function unpackDashboard(value) {
    if (!value || typeof value !== 'object') return null;
    if (value.value && typeof value.value === 'object') return value.value;
    if (value.data && typeof value.data === 'object' && value.data.now) return value.data;
    return value;
  }

  function axesOf(value) {
    const out = {};
    const axes = value && Array.isArray(value.axes) ? value.axes : [];
    for (const axis of axes) {
      if (!axis || !axis.key) continue;
      const number = Number(axis.value);
      if (Number.isFinite(number)) out[String(axis.key)] = number;
    }
    const after = value && value.currentRound && value.currentRound.axesAfter;
    if (after && typeof after === 'object') {
      for (const [key, valueAfter] of Object.entries(after)) {
        if (!Number.isFinite(Number(out[key])) && Number.isFinite(Number(valueAfter))) {
          out[key] = Number(valueAfter);
        }
      }
    }
    return out;
  }

  function normalizeExtreme(now, value) {
    const source = now.extreme && typeof now.extreme === 'object'
      ? now.extreme
      : (value.extreme && typeof value.extreme === 'object' ? value.extreme : {});
    const rawItems = Array.isArray(source.items) ? source.items.slice(0, 6) : [];
    const items = [];
    const keys = [];
    const labels = [];
    for (const item of rawItems) {
      if (item && typeof item === 'object') {
        const copy = { ...item };
        const key = text(copy.key).trim();
        const label = text(copy.label).trim();
        if (key) copy.key = key;
        if (label) copy.label = label;
        items.push(copy);
        if (key && !keys.includes(key)) keys.push(key);
        if (label) labels.push(label);
      } else {
        const label = text(item).trim();
        if (!label) continue;
        items.push(label);
        labels.push(label);
        if (/病娇|占有|独占|只能|不许|我的/.test(label) && !keys.includes('clingy')) {
          keys.push('clingy');
        }
      }
    }
    const label = text(source.label || (value.extreme && value.extreme.label)).trim();
    return {
      label: [label, ...labels].filter(Boolean).join(' '),
      items,
      keys,
    };
  }

  function normalizeDashboard(input) {
    const value = unpackDashboard(input);
    if (!value || typeof value !== 'object') return null;
    const now = value.now && typeof value.now === 'object' ? value.now : {};
    const moodInput = value.mood && typeof value.mood === 'object' ? value.mood : {};
    const axes = axesOf(value);
    const feelings = [
      ...stringList(now.feelings),
      ...stringList(value.feelings),
    ].slice(0, 6);
    const body = text(now.body || value.body).trim();
    const state = text(now.state || value.state).trim();
    const moodLine = text(now.mood || value.mood_line).trim();
    const emo = text(now.emo || moodInput.last_emo || feelings[0] || value.emo).trim();
    const spirit = now.spirit && typeof now.spirit === 'object' ? now.spirit : {};
    const vitalityInput = value.vitality && typeof value.vitality === 'object'
      ? value.vitality
      : {};
    const activity = value.activity && typeof value.activity === 'object'
      ? { ...value.activity }
      : null;
    const extreme = normalizeExtreme(now, value);
    const generatedAt = firstFinite(value.generatedAt, value.updatedAt, Date.now());
    const bodyInput = now.body && typeof now.body === 'object' ? now.body : {};
    const roundAt = timestampMs(value.currentRound && value.currentRound.at);
    const bodyAt = timestampMs(bodyInput.at);
    const extremeAt = Math.max(
      0,
      ...(Array.isArray(extreme.items)
        ? extreme.items
          .filter((item) => item && typeof item === 'object')
          .map((item) => timestampMs(item.at))
        : []),
    );
    const latestEmotionAt = Math.max(roundAt, bodyAt, extremeAt);
    const observedAgeMs = latestEmotionAt > 0
      ? Math.max(0, generatedAt - latestEmotionAt)
      : 0;
    const activityAgeMs = activity && activity.ageSeconds != null
      ? Math.max(0, finite(activity.ageSeconds, 0) * 1000)
      : 0;
    // 有时间戳时以最新一轮为准；只有看板没给时间时才退回首轮/活动时长。
    const fallbackAgeMs = latestEmotionAt > 0
      ? 0
      : Math.max(
          0,
          finite(bodyInput.ageMs, 0),
          activityAgeMs,
        );
    const emotionAgeMs = clamp(
      Math.max(observedAgeMs, fallbackAgeMs),
      0,
      30 * 24 * 60 * 60_000,
    );
    const emotionUpdatedAt = latestEmotionAt ||
      (emotionAgeMs > 0 ? Math.max(0, generatedAt - emotionAgeMs) : 0);
    const energy = clamp(firstFinite(
      axes.energy,
      spirit.value,
      vitalityInput.energy,
      moodInput.energy,
      value.energy,
      65
    ), 0, 100);
    const valence = clamp(firstFinite(
      axes.valence,
      moodInput.valence,
      value.valence,
      0
    ), -100, 100);
    const arousal = clamp(firstFinite(
      axes.arousal,
      moodInput.arousal,
      value.arousal,
      0
    ), -100, 100);
    const dominance = clamp(firstFinite(
      axes.dominance,
      moodInput.dominance,
      value.dominance,
      0
    ), -100, 100);
    const clinginess = clamp(firstFinite(
      axes.clinginess,
      axes.clingy,
      moodInput.clinginess,
      Number.isFinite(Number(moodInput.cling_adj))
        ? Number(moodInput.cling_adj) + 20
        : NaN,
      value.clinginess,
      20
    ), 0, 100);
    const trust = clamp(firstFinite(
      axes.trust,
      moodInput.trust,
      value.trust,
      0
    ), -50, 100);
    const explicitSleeping = Boolean(
      activity && activity.kind === 'sleeping' ||
      vitalityInput.sleeping === true ||
      now.sleeping === true ||
      value.sleeping === true
    );

    return {
      schemaVersion: Number(value.schemaVersion) || 0,
      pluginVersion: text(value.pluginVersion),
      generatedAt,
      receivedAt: firstFinite(value.receivedAt, Date.now()),
      source: 'emotion-dashboard',
      mood: {
        valence,
        arousal,
        energy,
        dominance,
        // 新版看板只提供 0..100 的 clinginess；保留旧字段名给渲染器兼容，
        // 但不再暗减 20，避免情绪轴在渲染层被错误压缩。
        cling_adj: clamp(clinginess, -20, 100),
        clinginess,
        trust,
      },
      vitality: {
        energy,
        sleeping: explicitSleeping,
      },
      activity,
      axes,
      emo,
      mood_line: moodLine,
      state,
      body,
      feelings,
      extreme,
      emotionUpdatedAt,
      emotionAgeMs,
      explicitSleeping,
    };
  }

  function energyVisual(energyInput, wasAsleep = false, forceSleep = false) {
    const parsed = Number(energyInput);
    const energy = clamp(Number.isFinite(parsed) ? parsed : 65, 0, 100);
    const sleepByEnergy = energy <= SLEEP_ENTER_ENERGY;
    const stayAsleep = wasAsleep === true && energy <= WAKE_AT_ENERGY;
    const asleep = forceSleep === true || sleepByEnergy || stayAsleep;
    let eyeOpenScale = 1;
    if (asleep) {
      eyeOpenScale = 0;
    } else if (energy < 65) {
      const p = smoothStep(
        (energy - WAKE_AT_ENERGY) / Math.max(1, 65 - WAKE_AT_ENERGY)
      );
      eyeOpenScale = 0.18 + p * 0.82;
    }
    return {
      energy,
      asleep,
      eyeOpenScale: clamp(eyeOpenScale, 0, 1),
      tired: clamp((55 - energy) / 55, 0, 1),
      sleepWeight: asleep ? 1 : 0,
      sleepEnterEnergy: SLEEP_ENTER_ENERGY,
      wakeAtEnergy: WAKE_AT_ENERGY,
    };
  }

  function combinedText(state) {
    const now = state && typeof state === 'object' ? state : {};
    const extreme = now.extreme && typeof now.extreme === 'object' ? now.extreme : {};
    const items = Array.isArray(extreme.items)
      ? extreme.items.map((item) => text(item))
      : [];
    return [
      now.emo,
      now.mood_line,
      now.state,
      now.body,
      ...(Array.isArray(now.feelings) ? now.feelings : []),
      extreme.label,
      ...items,
    ].map(text).filter(Boolean).join(' ');
  }

  function detectEmotion(state, options = {}) {
    const now = state && typeof state === 'object' ? state : {};
    const mood = now.mood && typeof now.mood === 'object' ? now.mood : {};
    const textAllowed = options.textAllowed !== false;
    const words = textAllowed ? combinedText(now) : '';
    if (textAllowed) {
      for (const rule of TEXT_RULES) {
        if (!rule.pattern.test(words)) continue;
        return {
          kind: rule.kind,
          look: rule.look,
          source: rule.source,
          reason: rule.source,
          basis: 'text',
          strong: rule.strong === true,
          heartEyes: rule.heartEyes === true,
          tears: rule.tears === true,
        };
      }
    }

    const valence = finite(mood.valence, 0);
    const arousal = finite(mood.arousal, 0);
    const dominance = finite(mood.dominance, 0);
    const extreme = now.extreme && typeof now.extreme === 'object' ? now.extreme : {};
    const extremeText = textAllowed
      ? [
          extreme.label,
          ...(Array.isArray(extreme.items) ? extreme.items : []),
        ].map(text).join(' ')
      : '';
    if (textAllowed && /炸了|火大|愤怒|气死|崩溃/.test(extremeText) && valence < -20) {
      return {
        kind: 'angry',
        look: 'angry',
        source: '情绪爆发',
        reason: 'extreme',
        basis: 'extreme',
        strong: true,
      };
    }
    if (valence <= CRY_VALENCE) {
      return {
        kind: 'cry',
        look: 'cry',
        source: '心情很低',
        reason: 'valence',
        basis: 'axes',
        strong: true,
        tears: true,
      };
    }
    if (valence <= SAD_VALENCE) {
      return {
        kind: 'sad',
        look: 'sad',
        source: '情绪低落',
        reason: 'valence',
        basis: 'axes',
      };
    }
    if (valence >= 46 && arousal >= 14) {
      return {
        kind: 'happy',
        look: 'happy',
        source: '心情很好',
        reason: 'valence+arousal',
        basis: 'axes',
      };
    }
    if (valence >= 42 && dominance < -25) {
      return {
        kind: 'blush',
        look: 'blush',
        source: '底气不足',
        reason: 'valence+dominance',
        basis: 'axes',
      };
    }
    if (valence >= 16) {
      return {
        kind: 'smile',
        look: 'smile',
        source: '心情不错',
        reason: 'valence',
        basis: 'axes',
      };
    }
    return {
      kind: 'neutral',
      look: 'neutral',
      source: '平静',
      reason: 'fallback',
      basis: 'axes',
    };
  }

  function externalLook(value) {
    const look = String(value || '');
    return EXPRESSION_LOOKS.includes(look) ? look : '';
  }

  function isYandereState(state, words) {
    const extreme = state.extreme && typeof state.extreme === 'object' ? state.extreme : {};
    const extremeText = [
      extreme.label,
      ...(Array.isArray(extreme.items) ? extreme.items : []),
    ].map(text).join(' ');
    if (/病娇|占有欲|独占|只能看我|不许离开|你是我的/.test(extremeText)) return true;
    if (/病娇|占有欲|独占|只能(?:看|想|属于)|不许(?:离开|看别人)|你是我的|我的东西|藏起来|吃醋|嫉妒/.test(words)) {
      return true;
    }
    return Number(state.mood && state.mood.clinginess) >= 92 &&
      /病娇|占有|独占/.test(extremeText);
  }

  function resolve(stateInput, options = {}) {
    const state = normalizeDashboard(stateInput) ||
      normalizeDashboard({ now: {}, axes: [] });
    const energy = energyVisual(
      state.mood.energy,
      options.wasAsleep === true,
      state.explicitSleeping === true
    );
    if (energy.asleep) {
      return Object.freeze({
        version: VERSION,
        kind: 'sleep',
        look: 'neutral',
        source: '精力耗尽',
        reason: 'sleep',
        sleeping: true,
        energy,
        eyeOpenScale: 0,
        sleepWeight: 1,
        persistentHeartEyes: false,
        heartEyes: false,
        tears: false,
        microAllowed: false,
        allowTransientFace: false,
        allowIdle: false,
        quiet: true,
        emotionLocked: true,
        priority: 100,
        emotionAgeMs: state.emotionAgeMs,
        emotionTtlMs: 0,
        emotionExpired: false,
        expiredLook: '',
      });
    }

    const words = combinedText(state);
    const initialDetected = detectEmotion(state);
    const initialYandere = isYandereState(state, words) ||
      initialDetected.heartEyes === true;
    const expirable = initialYandere || initialDetected.basis !== 'axes';
    const emotionTtlMs = initialYandere
      ? YANDERE_EMOTION_MS
      : initialDetected.strong === true
        ? STRONG_EMOTION_MS
        : TRANSIENT_EMOTION_MS;
    const emotionExpired = expirable && state.emotionAgeMs > emotionTtlMs;
    const expiredLook = initialYandere ? 'heart' : initialDetected.look;
    const detected = emotionExpired
      ? detectEmotion(state, { textAllowed: false })
      : initialDetected;
    const yandere = !emotionExpired &&
      (isYandereState(state, words) || detected.heartEyes === true);
    const sad = detected.kind === 'cry';
    const hardLock = detected.strong === true || yandere;
    const external = externalLook(options.externalFace);
    const chosen = external && !hardLock
      ? {
          kind: 'external',
          look: external,
          source: '聊天瞬时表情',
          reason: 'external',
          strong: false,
          heartEyes: false,
          tears: external === 'cry',
        }
      : detected;
    const normalized = yandere
      ? {
          kind: 'yandere',
          look: 'heart',
          source: '病娇',
          reason: 'extreme',
          strong: true,
          heartEyes: true,
          tears: false,
        }
      : chosen;
    const look = EXPRESSION_LOOKS.includes(normalized.look) ? normalized.look : 'neutral';
    const persistentHeartEyes = yandere;
    const tears = look === 'cry' || normalized.tears === true || sad;
    const locked = hardLock || persistentHeartEyes;
    return Object.freeze({
      version: VERSION,
      kind: normalized.kind || look,
      look,
      source: normalized.source || '',
      reason: normalized.reason || '',
      sleeping: false,
      energy,
      eyeOpenScale: energy.eyeOpenScale,
      sleepWeight: 0,
      persistentHeartEyes,
      heartEyes: persistentHeartEyes || normalized.heartEyes === true || look === 'heart',
      tears,
      microAllowed: !external && !locked &&
        ['neutral', 'smile', 'happy'].includes(look),
      allowTransientFace: !locked,
      allowIdle: !locked,
      quiet: energy.energy <= LOW_ENERGY_QUIET || locked,
      emotionLocked: locked,
      priority: persistentHeartEyes ? 95 : locked ? 80 : external ? 60 : 40,
      emotionAgeMs: state.emotionAgeMs,
      emotionTtlMs,
      emotionExpired,
      expiredLook,
    });
  }

  return Object.freeze({
    VERSION,
    SLEEP_ENTER_ENERGY,
    WAKE_AT_ENERGY,
    LOW_ENERGY_QUIET,
    CRY_VALENCE,
    SAD_VALENCE,
    TRANSIENT_EMOTION_MS,
    STRONG_EMOTION_MS,
    YANDERE_EMOTION_MS,
    EXPRESSION_LOOKS,
    normalizeDashboard,
    energyVisual,
    detectEmotion,
    resolve,
  });
});
