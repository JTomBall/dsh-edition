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
(function initializeFishPetPerformanceLibrary(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.FishPetPerformances = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function createApi() {
  'use strict';

  const VERSION = '1.2.0';

  // Long-form micro-performances. The timing is informed by the public CMU
  // "Looking Around", "Shifting Weight" and "Waiting" captures, then rewritten
  // in FishPet's own parameter space. These are generated poses rather than
  // copied model motion, so the existing skirt cloth keeps ownership of all
  // lateral skirt parameters.
  const PERFORMANCES = Object.freeze([
    Object.freeze({
      id: 'restless_survey',
      renderId: 'restless_survey',
      label: '不安分地环顾一圈',
      family: 'curiosity',
      visual: 'scan',
      microExpression: 'curious_brow',
      priority: 29,
      durationMs: 8600,
      cooldownMs: 52_000,
      modes: Object.freeze({ ambient: 1.7, quiet: 0.32 }),
      renderer: Object.freeze({
        tier: 'frequent',
        mirror: true,
        tracks: Object.freeze({
          focus: [[0, 0], [0.05, 0.28], [0.16, 0.5], [0.86, 0.42], [1, 0]],
          eyeX: [[0, 0], [0.035, -0.7], [0.12, -0.68], [0.24, -0.52],
            [0.31, -0.38], [0.37, -0.73], [0.48, -0.58], [0.57, 0.3],
            [0.66, 0.72], [0.78, 0.62], [0.88, 0.3], [0.95, 0.08], [1, 0]],
          eyeY: [[0, 0], [0.04, 0.12], [0.16, 0.19], [0.34, 0.08],
            [0.46, 0.24], [0.6, 0.02], [0.72, -0.08], [0.88, 0.08], [1, 0]],
          yaw: [[0, 0], [0.06, -0.7], [0.14, -5], [0.24, -14],
            [0.4, -13], [0.5, -16], [0.59, -11], [0.66, -2],
            [0.75, 8], [0.84, 7], [0.92, 2], [1, 0]],
          pitch: [[0, 0], [0.06, -1.2], [0.16, -3.2], [0.39, -2.5],
            [0.51, -3.8], [0.62, -1], [0.75, 1.5], [0.87, 0.8], [1, 0]],
          roll: [[0, 0], [0.08, 1], [0.22, 6.5], [0.42, 6], [0.52, 8],
            [0.64, 1], [0.76, -5.5], [0.87, -3.2], [1, 0]],
          bodyX: [[0, 0], [0.12, -0.4], [0.24, -2.9], [0.43, -2.3],
            [0.57, -1.2], [0.71, 1.8], [0.84, 1.1], [1, 0]],
          bodyPX: [[0, 0], [0.14, -0.3], [0.27, -2.3], [0.47, -1.8],
            [0.6, -0.8], [0.73, 1.4], [0.86, 0.8], [1, 0]],
          bodyY: [[0, 0], [0.18, 0.35], [0.43, 0.2], [0.63, -0.15],
            [0.82, 0.12], [1, 0]],
          bodyZ: [[0, 0], [0.18, -1.2], [0.42, -1.5], [0.6, 0.2],
            [0.76, 1.4], [0.89, 0.5], [1, 0]],
          lean: [[0, 0], [0.16, 0.65], [0.39, 0.45], [0.6, -0.3],
            [0.8, -0.8], [1, 0]],
          ParamBrowLY: [[0, 0], [0.08, 0.18], [0.46, 0.2], [0.72, 0.12], [1, 0]],
          ParamBrowRY: [[0, 0], [0.1, 0.12], [0.46, 0.14], [0.72, 0.08], [1, 0]],
          mouthOpen: [[0, 0], [0.18, 0.035], [0.63, 0.025], [1, 0]],
        }),
      }),
    }),
    Object.freeze({
      id: 'bored_weight_shift',
      renderId: 'bored_weight_shift',
      label: '无聊地换一下重心',
      family: 'bored',
      visual: 'body',
      microExpression: 'bored_flat',
      requiresCalmFace: true,
      priority: 24,
      durationMs: 7800,
      cooldownMs: 58_000,
      modes: Object.freeze({ ambient: 1.8, quiet: 0.9, away: 0.25 }),
      renderer: Object.freeze({
        tier: 'common',
        mirror: true,
        tracks: Object.freeze({
          focus: [[0, 0], [0.05, 0.18], [0.16, 0.34], [0.86, 0.28], [1, 0]],
          eyeX: [[0, 0], [0.05, 0.68], [0.18, 0.58], [0.25, 0.32],
            [0.3, 0.66], [0.48, 0.61], [0.68, 0.48], [0.8, 0.14],
            [0.92, -0.08], [1, 0]],
          eyeY: [[0, 0], [0.08, -0.06], [0.24, -0.17], [0.56, -0.14],
            [0.74, -0.04], [1, 0]],
          yaw: [[0, 0], [0.08, 0.5], [0.18, 5], [0.3, 9], [0.58, 8],
            [0.69, 5], [0.8, 1.5], [0.92, -0.8], [1, 0]],
          pitch: [[0, 0], [0.12, -0.7], [0.3, -2.2], [0.62, -1.8],
            [0.82, -0.4], [1, 0]],
          roll: [[0, 0], [0.08, -2], [0.22, -7.5], [0.58, -6.2],
            [0.72, -1.5], [0.87, 2], [1, 0]],
          bodyX: [[0, 0], [0.2, 0.35], [0.34, 3.2], [0.57, 2.9],
            [0.72, 1.2], [0.86, -0.7], [1, 0]],
          bodyPX: [[0, 0], [0.17, 0.8], [0.35, 2.6], [0.59, 2.3],
            [0.75, 0.9], [0.89, -0.5], [1, 0]],
          bodyY: [[0, 0], [0.16, -0.35], [0.5, -0.65], [0.73, -0.35],
            [0.9, 0.08], [1, 0]],
          bodyPY: [[0, 0], [0.18, -0.25], [0.53, -0.45], [0.76, -0.22],
            [0.91, 0.05], [1, 0]],
          bodyZ: [[0, 0], [0.2, -0.9], [0.54, -1.1], [0.78, -0.2], [1, 0]],
          lean: [[0, 0], [0.12, -0.35], [0.38, -0.8], [0.68, -0.45],
            [0.86, 0.2], [1, 0]],
          eyeLScale: [[0, 1], [0.1, 0.94], [0.22, 0.8], [0.7, 0.84],
            [0.86, 1], [1, 1]],
          eyeRScale: [[0, 1], [0.1, 0.94], [0.22, 0.8], [0.7, 0.84],
            [0.86, 1], [1, 1]],
          ParamBrowLY: [[0, 0], [0.12, -0.12], [0.62, -0.1], [0.82, 0], [1, 0]],
          ParamBrowRY: [[0, 0], [0.12, -0.12], [0.62, -0.1], [0.82, 0], [1, 0]],
          mouthForm: [[0, 0], [0.14, -0.075], [0.68, -0.06], [0.88, 0], [1, 0]],
        }),
      }),
    }),
    Object.freeze({
      id: 'listen_sound_follow',
      renderId: 'listen_sound_follow',
      label: '听见动静追过去',
      family: 'look',
      visual: 'perk',
      microExpression: 'brow_perk',
      priority: 28,
      durationMs: 6900,
      cooldownMs: 50_000,
      modes: Object.freeze({ ambient: 1.55, quiet: 0.2 }),
      renderer: Object.freeze({
        tier: 'frequent',
        mirror: true,
        tracks: Object.freeze({
          focus: [[0, 0], [0.03, 0.25], [0.13, 0.56], [0.84, 0.45], [1, 0]],
          eyeX: [[0, 0], [0.025, -0.74], [0.1, -0.66], [0.3, -0.54],
            [0.43, -0.7], [0.53, 0.22], [0.62, 0.36], [0.78, 0.08], [1, 0]],
          eyeY: [[0, 0], [0.035, 0.36], [0.14, 0.28], [0.4, 0.23],
            [0.53, 0.31], [0.7, 0.1], [0.9, 0.02], [1, 0]],
          yaw: [[0, 0], [0.07, -0.8], [0.16, -6], [0.29, -12],
            [0.52, -10], [0.62, 3], [0.72, 7], [0.84, 3],
            [0.94, 0.5], [1, 0]],
          pitch: [[0, 0], [0.05, 2.5], [0.18, 4.5], [0.39, 3.3],
            [0.54, 4], [0.68, 0.8], [0.82, -0.35], [1, 0]],
          roll: [[0, 0], [0.06, 1], [0.18, 7.5], [0.34, 11],
            [0.54, 9], [0.65, -3], [0.77, -5], [0.91, -1], [1, 0]],
          bodyX: [[0, 0], [0.14, -0.4], [0.29, -2.8], [0.54, -2],
            [0.65, 1.2], [0.78, 1], [0.91, 0.3], [1, 0]],
          bodyPX: [[0, 0], [0.16, -0.3], [0.32, -2.2], [0.56, -1.5],
            [0.68, 0.9], [0.81, 0.7], [0.93, 0.2], [1, 0]],
          bodyY: [[0, 0], [0.04, 0.45], [0.17, 0.65], [0.45, 0.35],
            [0.7, 0.08], [1, 0]],
          bodyZ: [[0, 0], [0.18, -0.8], [0.44, -1.1], [0.68, 0.2], [1, 0]],
          lean: [[0, 0], [0.14, 0.35], [0.34, 0.75], [0.62, 0.3],
            [0.82, -0.2], [1, 0]],
          eyeLScale: [[0, 1], [0.035, 1.055], [0.18, 1.03], [0.44, 1], [1, 1]],
          eyeRScale: [[0, 1], [0.035, 1.055], [0.18, 1.03], [0.44, 1], [1, 1]],
          ParamBrowLY: [[0, 0], [0.04, 0.3], [0.28, 0.22], [0.66, 0.12], [1, 0]],
          ParamBrowRY: [[0, 0], [0.04, 0.24], [0.28, 0.18], [0.66, 0.1], [1, 0]],
          mouthOpen: [[0, 0], [0.07, 0.045], [0.45, 0.025], [1, 0]],
        }),
      }),
    }),
    Object.freeze({
      id: 'quiet_reverie',
      renderId: 'quiet_reverie',
      label: '托着手发一会儿呆',
      family: 'bored',
      visual: 'ponder',
      microExpression: 'soft_smile',
      requiresCalmFace: true,
      priority: 23,
      durationMs: 8800,
      cooldownMs: 82_000,
      modes: Object.freeze({ ambient: 1.35, quiet: 0.85 }),
      renderer: Object.freeze({
        tier: 'common',
        mirror: true,
        // m_raise2 forms the hands-at-chest pose in under a second. Hold its
        // peak while the eyes and body continue their long reverie, then use
        // m_raise as the release gesture instead of letting the arms drop out
        // immediately after the short native motion finishes.
        motion: Object.freeze({
          entry: 'raise2',
          exit: 'raise',
          holdAtMs: 780,
        }),
        tracks: Object.freeze({
          focus: [[0, 0], [0.05, 0.15], [0.18, 0.3], [0.86, 0.24], [1, 0]],
          eyeX: [[0, 0], [0.05, -0.16], [0.17, -0.42], [0.33, -0.36],
            [0.47, -0.67], [0.59, -0.22], [0.72, 0.14], [0.88, 0.03], [1, 0]],
          eyeY: [[0, 0], [0.07, 0.17], [0.21, 0.4], [0.43, 0.3],
            [0.56, 0.43], [0.7, 0.13], [0.9, 0.02], [1, 0]],
          yaw: [[0, 0], [0.07, -0.8], [0.17, -4], [0.31, -8],
            [0.51, -6], [0.63, -11], [0.77, -5], [0.9, -1], [1, 0]],
          pitch: [[0, 0], [0.1, 1], [0.25, 3.5], [0.48, 2.8],
            [0.62, 4.2], [0.77, 1.4], [0.92, 0.2], [1, 0]],
          roll: [[0, 0], [0.09, 1.5], [0.24, 7], [0.45, 9],
            [0.6, 6], [0.73, -4], [0.87, -2], [1, 0]],
          bodyX: [[0, 0], [0.16, -0.7], [0.31, -2], [0.58, -1.4],
            [0.73, -0.5], [0.89, 0.3], [1, 0]],
          bodyPX: [[0, 0], [0.18, -0.5], [0.34, -1.6], [0.61, -1.1],
            [0.76, -0.35], [0.91, 0.2], [1, 0]],
          bodyY: [[0, 0], [0.2, 0.28], [0.54, 0.2], [0.78, 0.05], [1, 0]],
          bodyZ: [[0, 0], [0.18, -1], [0.5, -1.3], [0.74, -0.25], [1, 0]],
          lean: [[0, 0], [0.15, 0.35], [0.38, 0.75], [0.68, 0.35],
            [0.86, -0.1], [1, 0]],
          ParamBrowLY: [[0, 0], [0.16, 0.06], [0.7, 0.08], [0.9, 0], [1, 0]],
          ParamBrowRY: [[0, 0], [0.16, 0.12], [0.7, 0.13], [0.9, 0], [1, 0]],
          mouthForm: [[0, 0], [0.22, 0.045], [0.7, 0.055], [0.92, 0], [1, 0]],
          eyeSmile: [[0, 0], [0.28, 0.025], [0.72, 0.03], [0.92, 0], [1, 0]],
        }),
      }),
    }),
    Object.freeze({
      id: 'locked_eye_contact',
      renderId: 'locked_eye_contact',
      label: '盯住你，再慢慢歪头',
      family: 'curiosity',
      visual: 'stare',
      microExpression: 'curious_brow',
      interaction: true,
      requiresFocus: true,
      priority: 31,
      durationMs: 6800,
      cooldownMs: 64_000,
      modes: Object.freeze({ ambient: 1.45 }),
      renderer: Object.freeze({
        tier: 'frequent',
        mirror: true,
        tracks: Object.freeze({
          focus: [[0, 0], [0.025, 0.45], [0.08, 0.97], [0.9, 0.96], [1, 0]],
          eyeX: [[0, 0], [0.04, 0.14], [0.08, 0.025], [0.3, 0.012],
            [0.64, -0.012], [0.84, 0], [1, 0]],
          eyeY: [[0, 0], [0.05, -0.04], [0.2, -0.065], [0.74, -0.05],
            [0.9, 0], [1, 0]],
          yaw: [[0, 0], [0.1, 0], [0.25, -1.2], [0.34, -2.5],
            [0.4, -2.2], [0.7, -1.2], [0.84, 1], [0.94, 0.2], [1, 0]],
          pitch: [[0, 0], [0.08, -0.6], [0.2, -1.5], [0.78, -1.1],
            [0.9, 0], [1, 0]],
          roll: [[0, 0], [0.08, 0], [0.22, 3], [0.34, 15],
            [0.44, 18], [0.68, 17], [0.8, 9], [0.91, 1], [1, 0]],
          bodyX: [[0, 0], [0.2, -0.2], [0.36, -1.4], [0.72, -1.1],
            [0.86, 0.3], [1, 0]],
          bodyPX: [[0, 0], [0.18, -0.15], [0.34, -1.1], [0.74, -0.8],
            [0.88, 0.2], [1, 0]],
          bodyZ: [[0, 0], [0.12, -0.3], [0.3, -1.2], [0.7, -0.8],
            [0.9, 0], [1, 0]],
          lean: [[0, 0], [0.12, 0.2], [0.3, 0.8], [0.7, 0.5],
            [0.9, -0.1], [1, 0]],
          eyeLScale: [[0, 1], [0.08, 1.045], [0.8, 1.03], [1, 1]],
          eyeRScale: [[0, 1], [0.08, 1.045], [0.8, 1.03], [1, 1]],
          ParamBrowLY: [[0, 0], [0.08, 0.13], [0.72, 0.1], [0.9, 0], [1, 0]],
          ParamBrowRY: [[0, 0], [0.1, 0.08], [0.72, 0.07], [0.9, 0], [1, 0]],
          mouthForm: [[0, 0], [0.12, -0.035], [0.7, -0.025], [0.92, 0], [1, 0]],
        }),
      }),
    }),
    Object.freeze({
      id: 'resigned_stare',
      renderId: 'resigned_stare',
      label: '无奈地盯着你',
      family: 'bored',
      visual: 'deadpan',
      microExpression: 'bored_flat',
      interaction: true,
      requiresFocus: true,
      requiresCalmFace: true,
      priority: 30,
      durationMs: 8200,
      cooldownMs: 76_000,
      modes: Object.freeze({ ambient: 1.3, quiet: 0.55 }),
      renderer: Object.freeze({
        tier: 'common',
        mirror: true,
        tracks: Object.freeze({
          focus: [[0, 0], [0.03, 0.4], [0.08, 0.97], [0.86, 0.96],
            [0.92, 0.94], [1, 0]],
          eyeX: [[0, 0], [0.04, 0.14], [0.08, 0.025], [0.23, -0.018],
            [0.52, 0.012], [0.74, -0.01], [0.88, 0], [1, 0]],
          eyeY: [[0, 0], [0.08, 0.03], [0.2, 0.045], [0.82, 0.035], [1, 0]],
          yaw: [[0, 0], [0.08, 0], [0.18, 1.2], [0.34, 2.2], [0.56, -0.8],
            [0.7, 1.3], [0.84, -0.3], [0.94, 0], [1, 0]],
          pitch: [[0, 0], [0.08, 0.5], [0.22, 1.5], [0.5, 1.1],
            [0.68, 1.8], [0.84, 0.8], [0.95, 0], [1, 0]],
          roll: [[0, 0], [0.12, 2], [0.3, 7], [0.5, 9],
            [0.72, 7], [0.86, -2], [0.95, 0], [1, 0]],
          bodyX: [[0, 0], [0.2, 0.1], [0.4, 1.3], [0.66, 1],
            [0.84, -0.3], [1, 0]],
          bodyPX: [[0, 0], [0.18, 0.1], [0.38, 1.1], [0.68, 0.8],
            [0.86, -0.2], [1, 0]],
          bodyY: [[0, 0], [0.12, -0.2], [0.36, -0.55], [0.7, -0.45],
            [0.9, 0], [1, 0]],
          bodyZ: [[0, 0], [0.16, 0.2], [0.42, 0.45], [0.74, 0.3],
            [0.92, 0], [1, 0]],
          lean: [[0, 0], [0.18, -0.2], [0.45, -0.5], [0.72, -0.3],
            [0.9, 0.1], [1, 0]],
          eyeLScale: [[0, 1], [0.06, 1], [0.13, 0.65], [0.2, 0.42],
            [0.72, 0.41], [0.84, 0.9], [0.94, 1], [1, 1]],
          eyeRScale: [[0, 1], [0.06, 1], [0.13, 0.65], [0.2, 0.42],
            [0.72, 0.41], [0.84, 0.9], [0.94, 1], [1, 1]],
          LEyeSquint: [[0, 0], [0.14, 0.025], [0.22, 0.04],
            [0.72, 0.035], [0.86, 0], [1, 0]],
          REyeSquint: [[0, 0], [0.14, 0.02], [0.22, 0.035],
            [0.72, 0.03], [0.86, 0], [1, 0]],
          ParamBrowLY: [[0, 0], [0.12, -0.38], [0.5, -0.36],
            [0.76, -0.2], [0.9, 0], [1, 0]],
          ParamBrowRY: [[0, 0], [0.12, -0.3], [0.5, -0.28],
            [0.76, -0.16], [0.9, 0], [1, 0]],
          ParamBrowLAngle: [[0, 0], [0.14, -0.24], [0.72, -0.22], [0.9, 0], [1, 0]],
          ParamBrowRAngle: [[0, 0], [0.14, 0.18], [0.72, 0.16], [0.9, 0], [1, 0]],
          mouthOpen: [[0, 0], [0.08, 0.01], [0.2, 0.04], [0.78, 0.02], [1, 0]],
          mouthForm: [[0, 0], [0.14, -0.4], [0.7, -0.38], [0.9, 0], [1, 0]],
          Mouthpucker: [[0, 0], [0.18, 0.04], [0.72, 0.035], [0.9, 0], [1, 0]],
        }),
      }),
    }),
  ]);

  function schedulerActions() {
    return PERFORMANCES.map((performance) => {
      const action = {
      id: performance.id,
      label: performance.label,
      renderId: performance.renderId,
      family: performance.family,
      visual: performance.visual,
      microExpression: performance.microExpression,
      kind: 'continuous',
      durationMs: performance.durationMs,
      priority: performance.priority,
      cooldownMs: performance.cooldownMs,
      modes: Object.freeze({ ...performance.modes }),
      };
      if (performance.requiresCalmFace === true) action.requiresCalmFace = true;
      if (performance.requiresFocus === true) action.requiresFocus = true;
      if (performance.interaction === true) action.interaction = true;
      return Object.freeze(action);
    });
  }

  function rendererIdles() {
    return PERFORMANCES.map((performance) => Object.freeze({
      id: performance.renderId,
      label: performance.label,
      duration: performance.durationMs,
      layer: 'continuous',
      tier: performance.renderer.tier,
      mirror: performance.renderer.mirror !== false,
      family: performance.family,
      motion: performance.renderer.motion || null,
      tracks: performance.renderer.tracks,
    }));
  }

  return Object.freeze({
    VERSION,
    PERFORMANCES,
    schedulerActions,
    rendererIdles,
  });
});
