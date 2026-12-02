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
(function (root) {
  'use strict';

  const DEFAULTS = Object.freeze({
    segments: 6,
    segmentLength: 0.19,
    gravity: 18,
    damping: 0.982,
    inertiaGain: 0.0078,
    maxInertia: 24,
    maxAcceleration: 3200,
    maxAngle: 0.72,
    constraintIterations: 10,
    responseDelay: 0.18,
    driveSmooth: 0.075,
    velocitySmooth: 0.070,
    accelerationSmooth: 0.085,
    maxOffset: 0.68,
  });

  const HORIZONTAL_PARAM_KEYS = Object.freeze([
    'SkirtX1',
    'SkirtX2',
    'SkirtX3',
    'SkirtX4',
    'SkirtSpecial',
    'SkirtSpecial2',
    'SkirtLayerX1',
    'SkirtLayerX2',
    'SkirtLayerX3',
    'SkirtLayerX4',
    'SkirtLayerX5',
    'SkirtLayerX6',
  ]);

  function clamp(value, minimum, maximum) {
    return Math.max(minimum, Math.min(maximum, value));
  }

  class SkirtCloth {
    constructor(options) {
      this.options = Object.assign({}, DEFAULTS, options || {});
      this.count = Math.max(4, Math.round(this.options.segments)) + 1;
      this.reset();
    }

    reset() {
      const count = this.count;
      const length = this.options.segmentLength;
      this.x = new Float64Array(count);
      this.y = new Float64Array(count);
      this.previousX = new Float64Array(count);
      this.previousY = new Float64Array(count);
      for (let i = 0; i < count; i++) {
        this.y[i] = i * length;
        this.previousY[i] = this.y[i];
      }
      this.lastBodyX = null;
      this.smoothedBodyX = 0;
      this.bodyVelocity = 0;
      this.bodyAcceleration = 0;
      this.historyTime = 0;
      this.bodyHistory = [{ at: 0, value: 0 }];
      this.lastAngles = new Float64Array(count - 1);
    }

    kick(strength) {
      const impulse = clamp(Number(strength) || 0, -1.5, 1.5) * 0.018;
      if (!Number.isFinite(impulse) || Math.abs(impulse) < 0.00001) return;
      for (let i = 1; i < this.count; i++) {
        const weight = i / Math.max(1, this.count - 1);
        this.previousX[i] -= impulse * weight;
      }
    }

    step(dt, bodyX, idleTime) {
      if (!Number.isFinite(dt) || dt <= 0 || !Number.isFinite(bodyX)) {
        return this.lastAngles;
      }

      const options = this.options;
      const frameDt = clamp(dt, 0.001, 0.033);
      if (this.lastBodyX == null || Math.abs(bodyX - this.lastBodyX) > 80) {
        this.lastBodyX = bodyX;
        this.smoothedBodyX = bodyX;
        this.bodyVelocity = 0;
        this.bodyAcceleration = 0;
        this.historyTime = 0;
        this.bodyHistory = [{ at: 0, value: bodyX }];
      } else {
        // 真正的短延迟，而不只是低通：骨盆改变方向后的前约 90ms，裙腰
        // 连“开始跟”都不会发生。随后再加少量低通，避免折返瞬间像弹簧抽动。
        this.historyTime += frameDt;
        this.bodyHistory.push({ at: this.historyTime, value: bodyX });
        const targetTime = this.historyTime - options.responseDelay;
        while (this.bodyHistory.length > 2 &&
          this.bodyHistory[1].at <= targetTime) {
          this.bodyHistory.shift();
        }
        const before = this.bodyHistory[0];
        const after = this.bodyHistory[1] || before;
        const span = Math.max(0.000001, after.at - before.at);
        const mix = clamp((targetTime - before.at) / span, 0, 1);
        const delayedBodyX = before.value + (after.value - before.value) * mix;
        const driveAlpha = 1 - Math.exp(-frameDt / options.driveSmooth);
        this.smoothedBodyX +=
          (delayedBodyX - this.smoothedBodyX) * driveAlpha;
        const rawVelocity = (this.smoothedBodyX - this.lastBodyX) / frameDt;
        const rawAcceleration = (rawVelocity - this.bodyVelocity) / frameDt;
        this.bodyVelocity += (rawVelocity - this.bodyVelocity) *
          (1 - Math.exp(-frameDt / options.velocitySmooth));
        this.bodyAcceleration += (rawAcceleration - this.bodyAcceleration) *
          (1 - Math.exp(-frameDt / options.accelerationSmooth));
        this.bodyAcceleration = clamp(
          this.bodyAcceleration,
          -options.maxAcceleration,
          options.maxAcceleration
        );
        this.lastBodyX = this.smoothedBodyX;
      }

      // 身体加速时，布料因惯性受到反向力。这里只注入力，不绑定位移目标；
      // 峰值时重力和约束会继续作用，所以裙摆会立即回摆，不会停在极限。
      const inertia = clamp(
        -this.bodyAcceleration * options.inertiaGain,
        -options.maxInertia,
        options.maxInertia
      );
      // 静止时只剩能听见呼吸一样大的微风；身体速度或加速度越高，
      // 风感才逐渐参与，避免裙摆看起来完全不靠身体自己在晃。
      const motionEnergy = clamp(
        Math.abs(this.bodyVelocity) * 0.42 +
        Math.abs(this.bodyAcceleration) * 0.055,
        0,
        1
      );
      const idle = Math.sin((Number(idleTime) || 0) * 1.9) *
        0.045 * (0.18 + motionEnergy * 0.82);
      const forceX = inertia + idle;
      const substeps = Math.max(1, Math.ceil(frameDt / (1 / 120)));
      const h = frameDt / substeps;
      const damping = Math.pow(options.damping, h * 120);
      const maxDx = options.segmentLength * Math.sin(options.maxAngle);
      const minDy = options.segmentLength * Math.cos(options.maxAngle);

      for (let substep = 0; substep < substeps; substep++) {
        for (let i = 1; i < this.count; i++) {
          const velocityX = (this.x[i] - this.previousX[i]) * damping;
          const velocityY = (this.y[i] - this.previousY[i]) * damping;
          this.previousX[i] = this.x[i];
          this.previousY[i] = this.y[i];
          this.x[i] += velocityX + forceX * h * h;
          this.y[i] += velocityY + options.gravity * h * h;
        }

        // 腰点是固定锚点，不沿窗口移动。
        this.x[0] = 0;
        this.y[0] = 0;
        this.previousX[0] = 0;
        this.previousY[0] = 0;

        for (let iteration = 0; iteration < options.constraintIterations; iteration++) {
          for (let i = 0; i < this.count - 1; i++) {
            let dx = this.x[i + 1] - this.x[i];
            let dy = this.y[i + 1] - this.y[i];
            const distance = Math.hypot(dx, dy) || 0.000001;
            const correction = (distance - options.segmentLength) / distance;
            if (i === 0) {
              this.x[i + 1] -= dx * correction;
              this.y[i + 1] -= dy * correction;
            } else {
              this.x[i] += dx * correction * 0.5;
              this.y[i] += dy * correction * 0.5;
              this.x[i + 1] -= dx * correction * 0.5;
              this.y[i + 1] -= dy * correction * 0.5;
            }

            // 裙片可以弯，但不能反折成硬折线或向上卷进身体。
            dx = this.x[i + 1] - this.x[i];
            dy = this.y[i + 1] - this.y[i];
            if (Math.abs(dx) > maxDx || dy < minDy) {
              dx = clamp(dx, -maxDx, maxDx);
              dy = Math.max(dy, minDy);
              const length = Math.hypot(dx, dy) || 0.000001;
              this.x[i + 1] = this.x[i] + dx / length * options.segmentLength;
              this.y[i + 1] = this.y[i] + dy / length * options.segmentLength;
            }
          }
        }
      }

      for (let i = 0; i < this.count - 1; i++) {
        const dx = this.x[i + 1] - this.x[i];
        const dy = this.y[i + 1] - this.y[i];
        this.lastAngles[i] = Math.atan2(dx, Math.max(0.000001, dy));
      }
      return this.lastAngles;
    }
  }

  function toParameterOffsets(angles, maxOffset) {
    const limit = Number.isFinite(maxOffset)
      ? Math.abs(maxOffset) : DEFAULTS.maxOffset;
    const angle = (index) => {
      const value = angles && Number(angles[index]);
      return Number.isFinite(value) ? value : 0;
    };
    const offset = (index, gain) => clamp(angle(index) * gain, -limit, limit);

    return {
      SkirtX1: offset(0, 0.94),
      SkirtX2: offset(1, 1.17),
      SkirtX3: offset(2, 1.37),
      SkirtX4: offset(3, 1.24),
      SkirtSpecial: -offset(1, 0.76),
      SkirtSpecial2: offset(0, 0.76),
      SkirtLayerX1: offset(0, 0.72),
      SkirtLayerX2: offset(1, 0.94),
      SkirtLayerX3: offset(2, 1.14),
      SkirtLayerX4: offset(3, 1.33),
      SkirtLayerX5: offset(4, 1.41),
      SkirtLayerX6: offset(5, 1.25),
    };
  }

  const API = { DEFAULTS, HORIZONTAL_PARAM_KEYS, SkirtCloth, toParameterOffsets };
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  if (root) root.SkirtCloth = API;
})(typeof globalThis !== 'undefined' ? globalThis : this);
