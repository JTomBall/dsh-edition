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
// JTomBall和她刚出生的肥鱼仔

(function initializeFishPetIdleBehavior(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.FishPetIdleBehavior = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function createApi() {
  'use strict';

  const VERSION = '1.5.2';
  const PERFORMANCE_LIBRARY = (() => {
    try {
      if (typeof require === 'function') return require('./performance_library');
      return globalThis.FishPetPerformances || null;
    } catch (error) {
      return null;
    }
  })();
  const LONG_PERFORMANCE_ACTIONS = PERFORMANCE_LIBRARY &&
    typeof PERFORMANCE_LIBRARY.schedulerActions === 'function'
    ? PERFORMANCE_LIBRARY.schedulerActions()
    : [];
  const SCREEN_ACTION_ID = 'screen_observe';
  const MODES = Object.freeze({
    PAUSED: 'paused',
    SLEEPING: 'sleeping',
    BUSY: 'busy',
    ATTENTIVE: 'attentive',
    AMBIENT: 'ambient',
    QUIET: 'quiet',
    AWAY: 'away',
  });
  const AUTONOMOUS_GAZES = Object.freeze([
    Object.freeze({ id: 'curious_left', weight: 1.55 }),
    Object.freeze({ id: 'curious_right', weight: 1.55 }),
    Object.freeze({ id: 'curious_up', weight: 0.72 }),
    Object.freeze({ id: 'curious_down', weight: 0.46 }),
    Object.freeze({ id: 'corner_left', weight: 0.56 }),
    Object.freeze({ id: 'corner_right', weight: 0.56 }),
  ]);

  // These ids are bindings into the renderer's already-audited Live2D action
  // table. They are not model motion-group names. The renderer resolves each
  // one through findDirectorAction(), so missing assets can use parameter-only
  // fallback animation instead of calling model.motion() blindly.
  const ACTIONS = Object.freeze([
    Object.freeze({
      id: 'quick_glance',
      label: '好奇瞟一眼',
      renderId: 'arc_look',
      family: 'look',
      visual: 'gaze',
      microExpression: 'brow_perk',
      kind: 'continuous',
      durationMs: 2450,
      priority: 24,
      cooldownMs: 14_000,
      modes: Object.freeze({ ambient: 3.2, quiet: 0.8, away: 0.25 }),
    }),
    Object.freeze({
      id: 'scan_surroundings',
      label: '东看看西看看',
      renderId: 'screen_scan',
      family: 'look',
      visual: 'scan',
      microExpression: 'curious_brow',
      kind: 'continuous',
      durationMs: 2850,
      priority: 25,
      cooldownMs: 18_000,
      modes: Object.freeze({ ambient: 2.7, quiet: 0.7, away: 0.2 }),
    }),
    Object.freeze({
      id: 'curious_head_tilt',
      label: '歪头好奇',
      renderId: 'curious_tilt',
      family: 'curiosity',
      visual: 'tilt',
      microExpression: 'curious_brow',
      kind: 'continuous',
      durationMs: 3400,
      priority: 28,
      cooldownMs: 22_000,
      modes: Object.freeze({ ambient: 2.8, quiet: 0.5 }),
    }),
    Object.freeze({
      id: 'curious_double_take',
      label: '回头再看一眼',
      renderId: 'double_take',
      family: 'curiosity',
      visual: 'perk',
      microExpression: 'brow_perk',
      kind: 'continuous',
      durationMs: 4000,
      priority: 30,
      cooldownMs: 28_000,
      modes: Object.freeze({ ambient: 1.8 }),
    }),
    Object.freeze({
      id: 'corner_check',
      label: '看看角落',
      renderId: 'corner_inspect',
      family: 'look',
      visual: 'gaze',
      microExpression: 'curious_brow',
      kind: 'continuous',
      durationMs: 3300,
      priority: 27,
      cooldownMs: 25_000,
      modes: Object.freeze({ ambient: 2.0, quiet: 0.4 }),
    }),
    Object.freeze({
      id: 'listen_tilt',
      label: '偏头听一下',
      renderId: 'listening_tilt',
      family: 'curiosity',
      visual: 'tilt',
      microExpression: 'curious_brow',
      kind: 'continuous',
      durationMs: 3100,
      priority: 26,
      cooldownMs: 24_000,
      modes: Object.freeze({ ambient: 1.5, quiet: 0.2 }),
    }),
    Object.freeze({
      id: 'real_head_turn',
      label: '转头看看身后',
      renderId: 'turn',
      family: 'look',
      visual: 'gaze',
      microExpression: 'brow_perk',
      kind: 'point',
      durationMs: 4000,
      priority: 31,
      cooldownMs: 36_000,
      modes: Object.freeze({ ambient: 1.0 }),
    }),
    Object.freeze({
      id: 'slow_return',
      label: '慢悠悠转回来',
      renderId: 'slow_return',
      family: 'look',
      visual: 'gaze',
      microExpression: 'soft_smile',
      kind: 'continuous',
      durationMs: 3000,
      priority: 22,
      cooldownMs: 24_000,
      modes: Object.freeze({ ambient: 1.4, quiet: 0.7 }),
    }),
    Object.freeze({
      id: 'settle_weight',
      label: '轻轻换重心',
      renderId: 'weight_shift',
      family: 'posture',
      visual: 'body',
      microExpression: 'lip_corner',
      kind: 'continuous',
      durationMs: 2800,
      priority: 20,
      cooldownMs: 24_000,
      modes: Object.freeze({ ambient: 2.0, quiet: 1.0, away: 0.55 }),
    }),
    Object.freeze({
      id: 'bored_daydream',
      label: '无聊地发会儿呆',
      renderId: 'daydream',
      family: 'bored',
      visual: 'ponder',
      microExpression: 'bored_flat',
      kind: 'continuous',
      durationMs: 3200,
      priority: 21,
      cooldownMs: 30_000,
      modes: Object.freeze({ ambient: 1.7, quiet: 1.1, away: 0.3 }),
    }),
    Object.freeze({
      id: 'bored_ponder',
      label: '没什么意思地想一下',
      renderId: 'ponder_brow',
      family: 'bored',
      visual: 'ponder',
      microExpression: 'tiny_pout',
      kind: 'point',
      durationMs: 3000,
      priority: 23,
      cooldownMs: 30_000,
      modes: Object.freeze({ ambient: 1.55, quiet: 0.7 }),
    }),
    Object.freeze({
      id: 'deadpan_glance',
      label: '没什么表情地瞟一眼',
      renderId: 'smug_sideeye',
      family: 'bored',
      visual: 'deadpan',
      microExpression: 'bored_flat',
      kind: 'point',
      durationMs: 2900,
      priority: 29,
      cooldownMs: 36_000,
      modes: Object.freeze({ ambient: 1.2 }),
    }),
    Object.freeze({
      id: 'nose_scrunch',
      label: '有点嫌弃',
      renderId: 'nose_scrunch',
      family: 'reaction',
      visual: 'face',
      microExpression: 'nose_twitch',
      requiresCalmFace: true,
      kind: 'point',
      durationMs: 2100,
      priority: 27,
      cooldownMs: 45_000,
      modes: Object.freeze({ ambient: 0.8 }),
    }),
    Object.freeze({
      id: 'puffed_reaction',
      label: '鼓一下脸',
      renderId: 'cheek_puff',
      family: 'playful',
      visual: 'face',
      microExpression: 'tiny_pout',
      requiresCalmFace: true,
      kind: 'point',
      durationMs: 2700,
      priority: 26,
      cooldownMs: 42_000,
      modes: Object.freeze({ ambient: 0.8, quiet: 0.2 }),
    }),
    Object.freeze({
      id: 'happy_sway',
      label: '自己晃两下',
      renderId: 'happy_sway',
      family: 'playful',
      visual: 'body',
      microExpression: 'soft_smile',
      kind: 'continuous',
      durationMs: 2200,
      priority: 20,
      cooldownMs: 36_000,
      modes: Object.freeze({ ambient: 0.65 }),
    }),
    Object.freeze({
      id: 'sleepy_pause',
      label: '困得点一下头',
      renderId: 'sleepy_nod',
      family: 'sleepy',
      visual: 'stretch',
      microExpression: 'bored_flat',
      requiresCalmFace: true,
      kind: 'continuous',
      durationMs: 3600,
      priority: 18,
      cooldownMs: 90_000,
      modes: Object.freeze({ ambient: 0.25, quiet: 1.0, away: 1.6 }),
    }),
    Object.freeze({
      id: 'breathing_fidget',
      label: '安静地呼吸起伏',
      renderId: 'breath_bob',
      family: 'posture',
      visual: 'body',
      microExpression: 'lip_corner',
      kind: 'continuous',
      durationMs: 1800,
      priority: 17,
      cooldownMs: 28_000,
      modes: Object.freeze({ ambient: 1.5, quiet: 0.55, away: 0.25 }),
    }),
    Object.freeze({
      id: 'thoughtful_look',
      label: '若有所思',
      renderId: 'think',
      family: 'bored',
      visual: 'ponder',
      microExpression: 'curious_brow',
      kind: 'continuous',
      durationMs: 2800,
      priority: 22,
      cooldownMs: 38_000,
      modes: Object.freeze({ ambient: 1.35, quiet: 0.45, away: 0.2 }),
    }),
    Object.freeze({
      id: 'surprised_perk',
      label: '突然被什么吸引了',
      renderId: 'surprise_perk',
      family: 'reaction',
      visual: 'perk',
      microExpression: 'brow_perk',
      requiresCalmFace: true,
      kind: 'point',
      durationMs: 1750,
      priority: 30,
      cooldownMs: 40_000,
      modes: Object.freeze({ ambient: 0.9, quiet: 0.15 }),
    }),
    Object.freeze({
      id: 'rabbit_teeth',
      label: '露出小兔牙',
      renderId: 'rabbit_tooth',
      family: 'playful',
      visual: 'face',
      microExpression: 'soft_smile',
      requiresCalmFace: true,
      kind: 'point',
      durationMs: 2500,
      priority: 24,
      cooldownMs: 48_000,
      modes: Object.freeze({ ambient: 0.9, quiet: 0.12 }),
    }),
    Object.freeze({
      id: 'mischievous_wink',
      label: '偷偷眨一只眼',
      renderId: 'idle_wink',
      family: 'playful',
      visual: 'face',
      microExpression: 'soft_smile',
      requiresCalmFace: true,
      kind: 'point',
      durationMs: 2200,
      priority: 27,
      cooldownMs: 52_000,
      modes: Object.freeze({ ambient: 0.75, quiet: 0.1 }),
    }),
    Object.freeze({
      id: 'tiny_tongue',
      label: '吐一下小舌头',
      renderId: 'tiny_blep',
      family: 'playful',
      visual: 'face',
      microExpression: 'lip_corner',
      requiresCalmFace: true,
      kind: 'point',
      durationMs: 2200,
      priority: 25,
      cooldownMs: 58_000,
      modes: Object.freeze({ ambient: 0.8, quiet: 0.1 }),
    }),
    Object.freeze({
      id: 'rabbit_giggle',
      label: '兔牙偷笑',
      renderId: 'rabbit_giggle',
      family: 'playful',
      visual: 'face',
      microExpression: 'soft_smile',
      requiresCalmFace: true,
      kind: 'point',
      durationMs: 3300,
      priority: 27,
      cooldownMs: 60_000,
      modes: Object.freeze({ ambient: 0.65, quiet: 0.1 }),
    }),
    Object.freeze({
      id: 'happy_nod',
      label: '开心地点两下头',
      renderId: 'happy_double_nod',
      family: 'playful',
      visual: 'body',
      microExpression: 'soft_smile',
      requiresCalmFace: true,
      kind: 'point',
      durationMs: 2300,
      priority: 23,
      cooldownMs: 38_000,
      modes: Object.freeze({ ambient: 0.9, quiet: 0.18 }),
    }),
    Object.freeze({
      id: 'bashful_peek',
      label: '害羞地别开脸',
      renderId: 'shy',
      family: 'cute',
      visual: 'bashful',
      microExpression: 'tiny_pout',
      requiresCalmFace: true,
      kind: 'point',
      durationMs: 2700,
      priority: 26,
      cooldownMs: 45_000,
      modes: Object.freeze({ ambient: 0.55, quiet: 0.15 }),
    }),
    Object.freeze({
      id: 'blush_glance',
      label: '脸红着瞄一下',
      renderId: 'blush_glance',
      family: 'cute',
      visual: 'bashful',
      microExpression: 'lip_corner',
      requiresCalmFace: true,
      kind: 'point',
      durationMs: 2900,
      priority: 25,
      cooldownMs: 50_000,
      modes: Object.freeze({ ambient: 0.7, quiet: 0.18 }),
    }),
    Object.freeze({
      id: 'tired_stretch',
      label: '困困地伸个懒腰',
      renderId: 'sleepy_stretch',
      family: 'sleepy',
      visual: 'stretch',
      microExpression: 'bored_flat',
      requiresCalmFace: true,
      kind: 'point',
      durationMs: 4300,
      priority: 21,
      cooldownMs: 75_000,
      modes: Object.freeze({ ambient: 0.35, quiet: 0.75, away: 0.65 }),
    }),
    Object.freeze({
      id: 'hand_on_chest',
      label: '安安静静把手放胸前',
      renderId: 'chest',
      family: 'cute',
      visual: 'hands',
      microExpression: 'soft_smile',
      kind: 'point',
      durationMs: 3700,
      priority: 24,
      cooldownMs: 90_000,
      modes: Object.freeze({ ambient: 0.42, quiet: 0.18 }),
    }),
    Object.freeze({
      id: 'room_sweep',
      label: '认真看看这个新家',
      renderId: 'explore_home',
      family: 'curiosity',
      visual: 'explore',
      microExpression: 'brow_perk',
      kind: 'point',
      durationMs: 5600,
      priority: 30,
      cooldownMs: 120_000,
      modes: Object.freeze({ ambient: 0.28, quiet: 0.08 }),
    }),
    Object.freeze({
      id: 'curious_lean',
      label: '好奇地凑近看看',
      renderId: 'big_lean_peek',
      family: 'curiosity',
      visual: 'lean',
      microExpression: 'curious_brow',
      kind: 'big',
      durationMs: 3050,
      priority: 30,
      cooldownMs: 42_000,
      modes: Object.freeze({ ambient: 0.8, quiet: 0.15 }),
    }),
    Object.freeze({
      id: 'rare_loading',
      label: '脑袋短暂卡了一下',
      renderId: 'loading_gag',
      family: 'rare',
      visual: 'prop',
      microExpression: 'bored_flat',
      requiresCalmFace: true,
      kind: 'point',
      durationMs: 4100,
      priority: 32,
      cooldownMs: 120_000,
      modes: Object.freeze({ ambient: 0.40, quiet: 0.12 }),
    }),
    Object.freeze({
      id: 'rare_confused',
      label: '突然有点看晕',
      renderId: 'confused_circles',
      family: 'funny',
      visual: 'dizzy',
      microExpression: 'tiny_pout',
      requiresCalmFace: true,
      kind: 'point',
      durationMs: 4000,
      priority: 32,
      cooldownMs: 135_000,
      modes: Object.freeze({ ambient: 0.36 }),
    }),
    Object.freeze({
      id: 'rare_monocle',
      label: '戴上单片眼镜认真看看',
      renderId: 'monocle_peek',
      family: 'rare',
      visual: 'prop',
      microExpression: 'curious_brow',
      requiresCalmFace: true,
      kind: 'point',
      durationMs: 5000,
      priority: 32,
      cooldownMs: 145_000,
      modes: Object.freeze({ ambient: 0.34 }),
    }),
    Object.freeze({
      id: 'rare_glasses',
      label: '推一下搞怪眼镜',
      renderId: 'silly_glasses',
      family: 'rare',
      visual: 'prop',
      microExpression: 'lip_corner',
      requiresCalmFace: true,
      kind: 'point',
      durationMs: 4600,
      priority: 32,
      cooldownMs: 160_000,
      modes: Object.freeze({ ambient: 0.32 }),
    }),
    Object.freeze({
      id: 'rare_pot',
      label: '好奇地摆弄一下钢盆',
      renderId: 'pot_curiosity',
      family: 'rare',
      visual: 'prop',
      microExpression: 'curious_brow',
      requiresCalmFace: true,
      kind: 'point',
      durationMs: 4800,
      priority: 32,
      cooldownMs: 170_000,
      modes: Object.freeze({ ambient: 0.30 }),
    }),
    ...LONG_PERFORMANCE_ACTIONS,
  ]);

  const EXPRESSION_FAMILIES = new Set(['reaction', 'playful', 'cute']);
  const EXPRESSION_VISUALS = new Set(['face', 'bashful', 'deadpan', 'prop', 'dizzy']);

  function isShortExpressionAction(action) {
    if (!action || Number(action.durationMs) >= 6_000) return false;
    return EXPRESSION_FAMILIES.has(action.family) ||
      EXPRESSION_VISUALS.has(action.visual);
  }

  const ACTION_BY_ID = new Map(ACTIONS.map((action) => [action.id, action]));
  const DEFAULT_CONFIG = Object.freeze({
    attentionWindowMs: 4_000,
    resumeQuietMs: 3_000,
    screenQuietMs: 12_000,
    screenRequestTtlMs: 5_000,
    lowEnergyQuietAt: 16,
    initialDelayMinMs: 10_000,
    initialDelayMaxMs: 18_000,
    ambientGapMinMs: 18_000,
    ambientGapMaxMs: 30_000,
    quietGapMinMs: 32_000,
    quietGapMaxMs: 52_000,
    awayGapMinMs: 60_000,
    awayGapMaxMs: 90_000,
    noCandidateRetryMs: 5_000,
    recentLimit: 5,
  });

  function finite(value, fallback) {
    const number = Number(value);
    return Number.isFinite(number) ? number : fallback;
  }

  function clamp(value, minimum, maximum) {
    return Math.max(minimum, Math.min(maximum, value));
  }

  function smoothStep(value) {
    const t = clamp(value, 0, 1);
    return t * t * (3 - 2 * t);
  }

  function screenObservationEnvelope(
    elapsedInput,
    durationInput,
    attackMs = 360,
    releaseMs = 520
  ) {
    const duration = Math.max(1, finite(durationInput, 3200));
    const elapsed = clamp(finite(elapsedInput, 0), 0, duration);
    const remaining = Math.max(0, duration - elapsed);
    const attack = smoothStep(elapsed / Math.max(1, attackMs));
    const release = smoothStep(remaining / Math.max(1, releaseMs));
    return Math.min(attack, release);
  }

  function cloneAction(action) {
    if (!action) return null;
    return {
      id: action.id,
      label: action.label,
      renderId: action.renderId,
      family: action.family,
      visual: action.visual || action.family || action.id,
      microExpression: action.microExpression || '',
      kind: action.kind,
      priority: action.priority,
      startAt: action.startAt,
      endAt: action.endAt,
      screen: action.screen === true,
    };
  }

  function createIdleBehaviorScheduler(options = {}) {
    const config = { ...DEFAULT_CONFIG, ...(options.config || {}) };
    const random = typeof options.random === 'function' ? options.random : Math.random;
    const startAt = finite(options.startAt, 0);
    const initialDelay = config.initialDelayMinMs +
      random() * Math.max(0, config.initialDelayMaxMs - config.initialDelayMinMs);

    let mode = MODES.AMBIENT;
    let previousMode = MODES.AMBIENT;
    let active = null;
    let nextActionAt = startAt + initialDelay;
    let resumeQuietUntil = startAt + initialDelay;
    let pendingScreen = null;
    let autonomousGaze = 'user';
    let gazeUntil = startAt + 700;
    let nextGazeAt = gazeUntil + 1_000 + random() * 1_500;
    let lastActionId = '';
    let lastFamily = '';
    let lastVisual = '';
    let recent = [];
    let recentVisuals = [];
    let recentScreenAt = -Infinity;
    let cooldownUntil = new Map();
    let decisionCount = 0;
    let actionStarts = 0;
    let screenLooks = 0;
    let commands = [];

    function pushCommand(type, data = {}) {
      commands.push({ type, ...data });
    }

    function pickGapRange(nextMode) {
      if (nextMode === MODES.AWAY) {
        return [config.awayGapMinMs, config.awayGapMaxMs];
      }
      if (nextMode === MODES.QUIET) {
        return [config.quietGapMinMs, config.quietGapMaxMs];
      }
      return [config.ambientGapMinMs, config.ambientGapMaxMs];
    }

    function scheduleNext(now, nextMode = mode) {
      const [minimum, maximum] = pickGapRange(nextMode);
      nextActionAt = now + minimum + random() * Math.max(0, maximum - minimum);
    }

    function settleAutonomousGaze(now, extraDelayMs = 0) {
      autonomousGaze = 'user';
      gazeUntil = now + 1_200 + extraDelayMs;
      nextGazeAt = gazeUntil + 1_400 + random() * 1_800;
    }

    function chooseAutonomousGaze(now) {
      const total = AUTONOMOUS_GAZES.reduce((sum, gaze) => sum + gaze.weight, 0);
      let pick = random() * total;
      let chosen = AUTONOMOUS_GAZES[AUTONOMOUS_GAZES.length - 1];
      for (const gaze of AUTONOMOUS_GAZES) {
        pick -= gaze.weight;
        if (pick <= 0) {
          chosen = gaze;
          break;
        }
      }
      autonomousGaze = chosen.id;
      gazeUntil = now + 1_800 + random() * 1_400;
    }

    function refreshAutonomousGaze(now, nextMode) {
      if (nextMode !== MODES.AMBIENT) {
        autonomousGaze = 'user';
        gazeUntil = now;
        nextGazeAt = now + 1_200;
        return;
      }
      if (active || now < gazeUntil) return;
      if (autonomousGaze !== 'user') {
        autonomousGaze = 'user';
        gazeUntil = now + 1_200 + random() * 1_200;
        nextGazeAt = gazeUntil + 1_400 + random() * 2_000;
        return;
      }
      if (now >= nextGazeAt) chooseAutonomousGaze(now);
    }

    function currentGaze(nextMode, now) {
      if (active && active.screen) return 'screen_center';
      if (active && nextMode === MODES.AWAY) return 'away_soft';
      if (active) return 'user';
      if (nextMode === MODES.SLEEPING) return 'user';
      if (nextMode === MODES.AWAY) return 'away_soft';
      if (nextMode === MODES.AMBIENT &&
          autonomousGaze !== 'user' &&
          now < gazeUntil) {
        return autonomousGaze;
      }
      return 'user';
    }

    function classifyMode(context) {
      if (context.paused === true || context.hidden === true) {
        return MODES.PAUSED;
      }
      if (context.asleep === true || context.sleeping === true) {
        return MODES.SLEEPING;
      }
      if (
        context.emotionLocked === true ||
        context.talking === true ||
        context.chatActive === true ||
        context.workActive === true ||
        context.externalBusy === true
      ) {
        return MODES.BUSY;
      }
      if (context.systemAway === true) return MODES.AWAY;
      const directIdle = Math.max(
        0,
        finite(context.directInteractionIdleSec, Number.POSITIVE_INFINITY) * 1000
      );
      if (directIdle < config.attentionWindowMs) {
        return MODES.ATTENTIVE;
      }
      const stateEnergy = context.mood && context.mood.energy;
      const energy = context.energy == null
        ? finite(stateEnergy == null ? 65 : stateEnergy, 65)
        : finite(context.energy, 65);
      const valence = finite(context.valence, 0);
      const clinginess = finite(
        context.clinginess == null ? context.cling_adj : context.clinginess,
        0
      );
      if (
        context.emotionQuiet === true ||
        energy <= config.lowEnergyQuietAt ||
        valence <= -45 ||
        clinginess >= 85
      ) {
        return MODES.QUIET;
      }
      return MODES.AMBIENT;
    }

    function stopActive(now, reason) {
      if (!active) return;
      const stopped = active;
      active = null;
      pushCommand('stop', {
        actionId: stopped.id,
        renderId: stopped.renderId,
        reason,
        at: now,
      });
      if (!stopped.screen) {
        nextActionAt = Math.max(nextActionAt, now + config.resumeQuietMs);
      }
    }

    function finishActive(now) {
      if (!active) return;
      const finished = active;
      active = null;
      pushCommand('end', {
        actionId: finished.id,
        renderId: finished.renderId,
        at: now,
        screen: finished.screen === true,
      });
      if (finished.screen) {
        recentScreenAt = now;
        nextActionAt = Math.max(nextActionAt, now + config.screenQuietMs);
        settleAutonomousGaze(now, config.screenQuietMs);
      } else {
        cooldownUntil.set(finished.id, now + (finished.cooldownMs || 0));
        scheduleNext(now, mode);
        settleAutonomousGaze(now);
      }
    }

    function startAction(now, descriptor, reason = 'ambient') {
      if (!descriptor) return false;
      const duration = Math.max(
        600,
        finite(
          typeof descriptor.durationMs === 'function'
            ? descriptor.durationMs()
            : descriptor.durationMs,
          descriptor.durationMs
        )
      );
      const renderedDuration = isShortExpressionAction(descriptor)
        ? Math.max(3_400, duration * 1.45)
        : duration;
      active = {
        ...descriptor,
        startAt: now,
        endAt: now + renderedDuration,
        screen: descriptor.id === SCREEN_ACTION_ID,
      };
      actionStarts += 1;
      pushCommand('start', {
        actionId: active.id,
        renderId: active.renderId,
        label: active.label,
        microExpression: active.microExpression || '',
        kind: active.kind,
        priority: active.priority,
        durationMs: renderedDuration,
        screen: active.screen,
        reason,
        direction: random() < 0.5 ? -1 : 1,
        at: now,
      });
      return true;
    }

    function eligibleActions(now, nextMode, context) {
      const candidates = [];
      for (const action of ACTIONS) {
        const baseWeight = Number(action.modes[nextMode] || 0);
        if (!(baseWeight > 0)) continue;
        if (action.requiresCalmFace && context.expressionAllowed === false) continue;
        if (action.id === lastActionId) continue;
        if (recent.slice(-2).includes(action.id)) continue;
        if (nextMode === MODES.QUIET && action.requiresFocus) continue;
        if ((cooldownUntil.get(action.id) || 0) > now) continue;
        const visual = action.visual || action.family || action.id;
        if (
          recentVisuals.length >= 2 &&
          recentVisuals[recentVisuals.length - 1] === visual &&
          recentVisuals[recentVisuals.length - 2] === visual
        ) {
          continue;
        }
        let weight = baseWeight;
        if (recent.includes(action.id)) weight *= 0.12;
        if (action.family === lastFamily) weight *= 0.38;
        if (visual === lastVisual) weight *= 0.34;
        else if (recentVisuals.slice(-2).includes(visual)) weight *= 0.72;
        if (isShortExpressionAction(action)) {
          weight *= nextMode === MODES.AMBIENT ? 1.9 : 1.4;
        }
        if (action.interaction === true) {
          const directIdle = Math.max(
            0,
            finite(context.directInteractionIdleSec, Number.POSITIVE_INFINITY)
          );
          weight *= directIdle <= 25 ? 2.8 : 0.65;
        }
        if (weight > 0.001) candidates.push({ action, weight });
      }
      return candidates;
    }

    function chooseAction(now, nextMode, context) {
      decisionCount += 1;
      const candidates = eligibleActions(now, nextMode, context)
        .filter((item) => !item.action.requiresFocus || context.windowFocused !== false);
      if (!candidates.length) {
        nextActionAt = now + config.noCandidateRetryMs;
        return null;
      }
      const total = candidates.reduce((sum, item) => sum + item.weight, 0);
      let pick = random() * Math.max(0.0001, total);
      let chosen = candidates[candidates.length - 1].action;
      for (const item of candidates) {
        pick -= item.weight;
        if (pick <= 0) {
          chosen = item.action;
          break;
        }
      }
      lastActionId = chosen.id;
      lastFamily = chosen.family;
      lastVisual = chosen.visual || chosen.family || chosen.id;
      recent.push(chosen.id);
      recent = recent.slice(-config.recentLimit);
      recentVisuals.push(lastVisual);
      recentVisuals = recentVisuals.slice(-config.recentLimit);
      return chosen;
    }

    function beginScreenObservation(now, request) {
      const durationMs = clamp(finite(request.durationMs, 3200), 2200, 6000);
      const screenAction = {
        id: SCREEN_ACTION_ID,
        label: '看当前屏幕',
        renderId: SCREEN_ACTION_ID,
        family: 'screen',
        kind: 'screen',
        priority: 100,
        durationMs,
        cooldownMs: 0,
        screen: true,
        reason: request.reason || 'screen-request',
        requestId: request.requestId || '',
      };
      if (active && active.priority >= screenAction.priority) {
        if (active.screen) active.endAt = Math.max(active.endAt, now + durationMs);
        return;
      }
      if (active) stopActive(now, 'priority-screen');
      startAction(now, screenAction, screenAction.reason);
      screenLooks += 1;
    }

    function update(nowInput, contextInput = {}) {
      const now = finite(nowInput, 0);
      const context = contextInput && typeof contextInput === 'object' ? contextInput : {};
      commands = [];
      const nextMode = classifyMode(context);
      mode = nextMode;

      if (nextMode === MODES.PAUSED) {
        if (active) stopActive(now, 'paused');
        pendingScreen = null;
      } else if (nextMode === MODES.SLEEPING) {
        if (active) stopActive(now, 'sleep');
        pendingScreen = null;
      } else if (
        nextMode === MODES.BUSY &&
        active &&
        !active.screen
      ) {
        stopActive(now, 'context-busy');
      }

      if (nextMode !== previousMode) {
        if (
          nextMode === MODES.AWAY &&
          active &&
          !active.screen
        ) {
          stopActive(now, 'context-away');
        }
        if (nextMode === MODES.AMBIENT) {
          settleAutonomousGaze(now, 500);
        }
        if (
          nextMode === MODES.QUIET &&
          previousMode !== MODES.QUIET &&
          previousMode !== MODES.BUSY &&
          previousMode !== MODES.PAUSED &&
          !active
        ) {
          scheduleNext(now, MODES.QUIET);
          settleAutonomousGaze(now, 500);
        }
        if (
          nextMode === MODES.BUSY ||
          nextMode === MODES.PAUSED ||
          nextMode === MODES.SLEEPING
        ) {
          nextActionAt = Math.max(nextActionAt, now + config.resumeQuietMs);
        } else if (
          previousMode === MODES.BUSY ||
          previousMode === MODES.PAUSED ||
          previousMode === MODES.SLEEPING
        ) {
          resumeQuietUntil = Math.max(resumeQuietUntil, now + config.resumeQuietMs);
          nextActionAt = Math.max(nextActionAt, resumeQuietUntil);
        }
      }
      previousMode = nextMode;

      if (pendingScreen) {
        if (now > pendingScreen.expiresAt) {
          pendingScreen = null;
        } else if (
          nextMode !== MODES.PAUSED &&
          nextMode !== MODES.SLEEPING
        ) {
          const request = pendingScreen;
          pendingScreen = null;
          beginScreenObservation(now, request);
        }
      }

      if (active && now >= active.endAt) finishActive(now);

      if (
        !active &&
        nextMode !== MODES.PAUSED &&
        nextMode !== MODES.SLEEPING &&
        nextMode !== MODES.BUSY &&
        nextMode !== MODES.ATTENTIVE &&
        now >= nextActionAt &&
        now >= resumeQuietUntil
      ) {
        const chosen = chooseAction(now, nextMode, context);
        if (chosen) startAction(now, chosen, nextMode);
      }

      refreshAutonomousGaze(now, nextMode);
      const action = cloneAction(active);
      const out = commands;
      commands = [];
      return {
        version: VERSION,
        mode: nextMode,
        gaze: currentGaze(nextMode, now),
        still: !active,
        action,
        commands: out,
        nextActionAt,
      };
    }

    function requestScreen(nowInput, request = {}) {
      const now = finite(nowInput, 0);
      const durationMs = clamp(finite(request.durationMs, 3200), 2200, 6000);
      const entry = {
        requestId: String(request.requestId || ''),
        reason: String(request.reason || 'screen-request'),
        durationMs,
        requestedAt: now,
        expiresAt: now + clamp(
          finite(request.queuedTtlMs, config.screenRequestTtlMs),
          500,
          30_000
        ),
      };
      if (active && active.screen) {
        active.endAt = Math.max(active.endAt, now + durationMs);
        return { queued: false, extended: true };
      }
      pendingScreen = entry;
      return { queued: true, extended: false };
    }

    function snapshot(nowInput) {
      const now = finite(nowInput, 0);
      return {
        version: VERSION,
        mode,
        gaze: currentGaze(mode, now),
        still: !active,
        action: cloneAction(active),
        nextActionAt,
        resumeQuietUntil,
        lastActionId,
        lastFamily,
        lastVisual,
        recent: recent.slice(),
        recentVisuals: recentVisuals.slice(),
        recentScreenAt,
        decisionCount,
        actionStarts,
        screenLooks,
        pendingScreen: pendingScreen ? { ...pendingScreen } : null,
        remainingMs: active ? Math.max(0, active.endAt - now) : 0,
      };
    }

    function reset(nowInput = startAt) {
      const now = finite(nowInput, startAt);
      active = null;
      pendingScreen = null;
      autonomousGaze = 'user';
      gazeUntil = now + 700;
      nextGazeAt = gazeUntil + 1_000 + random() * 1_500;
      mode = MODES.AMBIENT;
      previousMode = MODES.AMBIENT;
      lastActionId = '';
      lastFamily = '';
      lastVisual = '';
      recent = [];
      recentVisuals = [];
      recentScreenAt = -Infinity;
      cooldownUntil = new Map();
      decisionCount = 0;
      actionStarts = 0;
      screenLooks = 0;
      resumeQuietUntil = now + config.initialDelayMinMs;
      nextActionAt = now + config.initialDelayMinMs;
      commands = [];
    }

    return Object.freeze({
      update,
      requestScreen,
      snapshot,
      reset,
      getAction: (id) => ACTION_BY_ID.get(String(id || '')),
      actions: ACTIONS,
      config,
    });
  }

  return Object.freeze({
    VERSION,
    MODES,
    AUTONOMOUS_GAZES,
    ACTIONS,
    SCREEN_ACTION_ID,
    DEFAULT_CONFIG,
    screenObservationEnvelope,
    createIdleBehaviorScheduler,
  });
});
