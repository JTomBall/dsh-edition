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
(function initializeFishPetMotionCurve(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.FishPetMotionCurve = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function createApi() {
  'use strict';

  const VERSION = '1.0.0';
  const SMOOTH_MOTION_KEYS = new Set([
    'yaw', 'pitch', 'roll',
    'bodyX', 'bodyY', 'bodyZ',
    'bodyPX', 'bodyPY', 'bodyPZ',
    'lean',
  ]);

  function clamp(value, minimum, maximum) {
    return Math.max(minimum, Math.min(maximum, value));
  }

  function smoothStep(value) {
    const p = clamp(Number(value) || 0, 0, 1);
    return p * p * (3 - 2 * p);
  }

  function shouldSmoothMotionKey(key) {
    return SMOOTH_MOTION_KEYS.has(String(key || ''));
  }

  function buildTangents(track) {
    const tangents = new Array(track.length).fill(0);
    for (let index = 1; index < track.length - 1; index += 1) {
      const previous = track[index - 1];
      const next = track[index + 1];
      const span = Math.max(0.0001, Number(next[0]) - Number(previous[0]));
      tangents[index] = (Number(next[1]) - Number(previous[1])) / span;
    }

    // Fritsch-Carlson limiting keeps moving keyframes fluid without allowing
    // cubic overshoot past the values authored in the action table.
    for (let index = 1; index < track.length; index += 1) {
      const previous = track[index - 1];
      const current = track[index];
      const span = Math.max(
        0.0001,
        Number(current[0]) - Number(previous[0])
      );
      const delta = (Number(current[1]) - Number(previous[1])) / span;
      let left = Number(tangents[index - 1]) || 0;
      let right = Number(tangents[index]) || 0;
      if (Math.abs(delta) < 0.000001) {
        tangents[index - 1] = 0;
        tangents[index] = 0;
        continue;
      }
      if (left * delta <= 0) left = 0;
      if (right * delta <= 0) right = 0;
      const alpha = left / delta;
      const beta = right / delta;
      const magnitude = alpha * alpha + beta * beta;
      if (magnitude > 9) {
        const scale = 3 / Math.sqrt(magnitude);
        left *= scale;
        right *= scale;
      }
      tangents[index - 1] = left;
      tangents[index] = right;
    }
    return tangents;
  }

  function sampleTrack(track, progress) {
    if (!Array.isArray(track) || !track.length) return 0;
    const p = clamp(Number(progress) || 0, 0, 1);
    if (p <= Number(track[0][0])) return Number(track[0][1]) || 0;
    if (p >= Number(track[track.length - 1][0])) {
      return Number(track[track.length - 1][1]) || 0;
    }

    const tangents = buildTangents(track);
    for (let index = 1; index < track.length; index += 1) {
      const current = track[index];
      if (p > Number(current[0])) continue;
      const previous = track[index - 1];
      const span = Math.max(
        0.0001,
        Number(current[0]) - Number(previous[0])
      );
      const u = clamp((p - Number(previous[0])) / span, 0, 1);
      const u2 = u * u;
      const u3 = u2 * u;
      const h00 = 2 * u3 - 3 * u2 + 1;
      const h10 = u3 - 2 * u2 + u;
      const h01 = -2 * u3 + 3 * u2;
      const h11 = u3 - u2;
      const start = Number(previous[1]) || 0;
      const end = Number(current[1]) || 0;
      const startTangent = (Number(tangents[index - 1]) || 0) * span;
      const endTangent = (Number(tangents[index]) || 0) * span;
      return h00 * start + h10 * startTangent +
        h01 * end + h11 * endTangent;
    }
    return Number(track[track.length - 1][1]) || 0;
  }

  function sampleSmoothStepTrack(track, progress) {
    if (!Array.isArray(track) || !track.length) return 0;
    const p = clamp(Number(progress) || 0, 0, 1);
    if (p <= Number(track[0][0])) return Number(track[0][1]) || 0;
    for (let index = 1; index < track.length; index += 1) {
      const current = track[index];
      if (p > Number(current[0])) continue;
      const previous = track[index - 1];
      const span = Math.max(
        0.0001,
        Number(current[0]) - Number(previous[0])
      );
      const start = Number(previous[1]) || 0;
      const end = Number(current[1]) || 0;
      return start + (end - start) *
        smoothStep((p - Number(previous[0])) / span);
    }
    return Number(track[track.length - 1][1]) || 0;
  }

  function sample(key, track, progress) {
    return shouldSmoothMotionKey(key)
      ? sampleTrack(track, progress)
      : sampleSmoothStepTrack(track, progress);
  }

  return Object.freeze({
    VERSION,
    SMOOTH_MOTION_KEYS,
    shouldSmoothMotionKey,
    sampleTrack,
    sampleSmoothStepTrack,
    sample,
  });
});
