/* ===========================================================================
 * 大肥鱼桌宠（本地 GLM 版）—— 本地主动陪伴 & 屏幕按需查看权限模块
 * ---------------------------------------------------------------------------
 * 替代原来依赖 DSH 桥接插件的 /api/proactive 与 /api/screen：
 *   - 主动陪伴设置与每日计数持久化到 %APPDATA%\FishPet-GLM\proactive.json
 *   - 按需看屏权限与每日配额持久化到 %APPDATA%\FishPet-GLM\screen-prefs.json
 *   - 满足全部门控条件时触发回调，由本地 GLM 生成自然搭话。
 * =========================================================================== */
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const PROACTIVE_DEFAULTS = Object.freeze({
  enabled: false,
  minSilenceMinutes: 30,
  cooldownMinutes: 180,
  dailyLimit: 2,
  quietStart: '23:00',
  quietEnd: '08:00',
});

const SCREEN_DEFAULTS = Object.freeze({
  enabled: true,
  dailyLimit: 24,
  minIntervalSeconds: 30,
});

const RETRY_BACKOFF_MS = 10 * 60 * 1000;
const TICK_INTERVAL_MS = 30 * 1000;

function todayKey(ms = Date.now()) {
  const d = new Date(ms);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function validClock(value, fallback) {
  const s = String(value || '').trim();
  return /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(s) ? s : fallback;
}

function parseClockMinutes(clock) {
  const [hh, mm] = String(clock || '00:00').split(':').map((x) => Number(x) || 0);
  return hh * 60 + mm;
}

function isQuietHours(quietStart, quietEnd, nowDate = new Date()) {
  const start = parseClockMinutes(quietStart);
  const end = parseClockMinutes(quietEnd);
  if (start === end) return false;
  const cur = nowDate.getHours() * 60 + nowDate.getMinutes();
  if (start < end) return cur >= start && cur < end;
  // 跨午夜，例如 23:00 - 08:00
  return cur >= start || cur < end;
}

function clampInt(value, min, max, fallback) {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function readJsonSafe(file) {
  try {
    if (!fs.existsSync(file)) return null;
    return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return null;
  }
}

function writeJsonSafe(file, data) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmp, file);
  } catch {}
}

class GlmCompanionController {
  constructor(options = {}) {
    const dir = options.dataDir || path.join(process.env.APPDATA || '', 'FishPet-GLM');
    this.proactiveFile = path.join(dir, 'proactive.json');
    this.screenFile = path.join(dir, 'screen-prefs.json');
    this.log = typeof options.log === 'function' ? options.log : () => {};
    this.getActivity = typeof options.getActivity === 'function' ? options.getActivity : () => null;
    this.isBusy = typeof options.isBusy === 'function' ? options.isBusy : () => false;
    this.isConfigured = typeof options.isConfigured === 'function' ? options.isConfigured : () => false;
    this.onTriggerProactive = typeof options.onTriggerProactive === 'function' ? options.onTriggerProactive : null;

    this.lastInteractionAt = Date.now();
    this.inFlight = false;
    this.timer = null;

    this.proactive = this.loadProactive();
    this.screen = this.loadScreen();
  }

  loadProactive() {
    const raw = readJsonSafe(this.proactiveFile) || {};
    return {
      enabled: raw.enabled === true,
      minSilenceMinutes: clampInt(raw.minSilenceMinutes, 5, 480, PROACTIVE_DEFAULTS.minSilenceMinutes),
      cooldownMinutes: clampInt(raw.cooldownMinutes, 15, 720, PROACTIVE_DEFAULTS.cooldownMinutes),
      dailyLimit: clampInt(raw.dailyLimit, 1, 12, PROACTIVE_DEFAULTS.dailyLimit),
      quietStart: validClock(raw.quietStart, PROACTIVE_DEFAULTS.quietStart),
      quietEnd: validClock(raw.quietEnd, PROACTIVE_DEFAULTS.quietEnd),
      day: typeof raw.day === 'string' && raw.day ? raw.day : todayKey(),
      usedToday: Math.max(0, Number(raw.usedToday) || 0),
      lastSpokenAt: Math.max(0, Number(raw.lastSpokenAt) || 0),
      lastFailedAt: Math.max(0, Number(raw.lastFailedAt) || 0),
    };
  }

  saveProactive() {
    writeJsonSafe(this.proactiveFile, this.proactive);
  }

  loadScreen() {
    const raw = readJsonSafe(this.screenFile) || {};
    return {
      enabled: raw.enabled !== undefined ? raw.enabled === true : SCREEN_DEFAULTS.enabled,
      dailyLimit: clampInt(raw.dailyLimit, 1, 100, SCREEN_DEFAULTS.dailyLimit),
      minIntervalSeconds: clampInt(raw.minIntervalSeconds, 5, 600, SCREEN_DEFAULTS.minIntervalSeconds),
      day: typeof raw.day === 'string' && raw.day ? raw.day : todayKey(),
      usedToday: Math.max(0, Number(raw.usedToday) || 0),
      lastCaptureAt: Math.max(0, Number(raw.lastCaptureAt) || 0),
    };
  }

  saveScreen() {
    writeJsonSafe(this.screenFile, this.screen);
  }

  rollDays(now = Date.now()) {
    const key = todayKey(now);
    if (this.proactive.day !== key) {
      this.proactive.day = key;
      this.proactive.usedToday = 0;
      this.saveProactive();
    }
    if (this.screen.day !== key) {
      this.screen.day = key;
      this.screen.usedToday = 0;
      this.saveScreen();
    }
  }

  recordInteraction(at = Date.now()) {
    this.lastInteractionAt = Math.max(this.lastInteractionAt, Number(at) || Date.now());
  }

  // ---------- 屏幕按需查看 ----------

  screenStatus(now = Date.now()) {
    this.rollDays(now);
    let reason = 'ready';
    if (!this.screen.enabled) {
      reason = 'disabled';
    } else if (this.screen.usedToday >= this.screen.dailyLimit) {
      reason = 'daily-limit';
    } else if (this.screen.lastCaptureAt && (now - this.screen.lastCaptureAt) < this.screen.minIntervalSeconds * 1000) {
      reason = 'cooldown';
    }
    return {
      ok: true,
      value: {
        available: true,
        toolRegistered: true,
        enabled: this.screen.enabled,
        usedToday: this.screen.usedToday,
        dailyLimit: this.screen.dailyLimit,
        minIntervalSeconds: this.screen.minIntervalSeconds,
        reason,
      },
    };
  }

  setScreenEnabled(enabled) {
    this.screen.enabled = enabled === true;
    this.saveScreen();
    this.log('glm screen permission -> ' + (this.screen.enabled ? 'enabled' : 'disabled'));
    return this.screenStatus();
  }

  checkScreenCaptureGate(now = Date.now()) {
    this.rollDays(now);
    if (!this.screen.enabled) return { ok: false, reason: 'disabled', message: '屏幕查看权限已关闭，你可以在设置里打开「屏幕按需查看」。' };
    if (this.screen.usedToday >= this.screen.dailyLimit) {
      return { ok: false, reason: 'daily-limit', message: '今天看屏幕的次数已经用完啦（24 次），明天再看哦。' };
    }
    const elapsed = now - (this.screen.lastCaptureAt || 0);
    const minMs = this.screen.minIntervalSeconds * 1000;
    if (this.screen.lastCaptureAt && elapsed < minMs) {
      const wait = Math.max(1, Math.ceil((minMs - elapsed) / 1000));
      return { ok: false, reason: 'cooldown', message: `刚刚才看过一眼，等 ${wait} 秒再看吧～` };
    }
    return { ok: true, reason: 'ready' };
  }

  markScreenCaptured(now = Date.now()) {
    this.rollDays(now);
    this.screen.usedToday += 1;
    this.screen.lastCaptureAt = now;
    this.saveScreen();
  }

  // ---------- 主动陪伴 ----------

  evaluateProactive(now = Date.now()) {
    this.rollDays(now);
    const p = this.proactive;
    if (!p.enabled) return { eligible: false, reason: 'disabled', nextEligibleAt: 0 };
    if (!this.isConfigured()) return { eligible: false, reason: 'agent-unavailable', nextEligibleAt: 0 };
    if (isQuietHours(p.quietStart, p.quietEnd, new Date(now))) {
      return { eligible: false, reason: 'quiet-hours', nextEligibleAt: 0 };
    }
    if (p.usedToday >= p.dailyLimit) {
      return { eligible: false, reason: 'daily-limit', nextEligibleAt: 0 };
    }
    if (this.inFlight || this.isBusy()) {
      return { eligible: false, reason: 'busy', nextEligibleAt: 0 };
    }
    if (p.lastFailedAt && now - p.lastFailedAt < RETRY_BACKOFF_MS) {
      return { eligible: false, reason: 'retry-after', nextEligibleAt: p.lastFailedAt + RETRY_BACKOFF_MS };
    }
    const cooldownMs = p.cooldownMinutes * 60 * 1000;
    if (p.lastSpokenAt && now - p.lastSpokenAt < cooldownMs) {
      return { eligible: false, reason: 'cooldown', nextEligibleAt: p.lastSpokenAt + cooldownMs };
    }
    const activity = this.getActivity();
    const isAway = activity && (
      activity.state === 'locked'
      || activity.state === 'away'
      || (activity.state === 'idle' && Number(activity.idleSec) >= 300)
    );
    if (isAway) {
      return { eligible: false, reason: 'client-inactive', nextEligibleAt: 0 };
    }
    const silenceMs = p.minSilenceMinutes * 60 * 1000;
    const silentFor = now - this.lastInteractionAt;
    if (silentFor < silenceMs) {
      return { eligible: false, reason: 'min-silence', nextEligibleAt: this.lastInteractionAt + silenceMs };
    }
    return { eligible: true, reason: 'ready', nextEligibleAt: now };
  }

  proactiveStatus(now = Date.now()) {
    const evalResult = this.evaluateProactive(now);
    return {
      ok: true,
      value: {
        enabled: this.proactive.enabled,
        minSilenceMinutes: this.proactive.minSilenceMinutes,
        cooldownMinutes: this.proactive.cooldownMinutes,
        dailyLimit: this.proactive.dailyLimit,
        quietStart: this.proactive.quietStart,
        quietEnd: this.proactive.quietEnd,
        usedToday: this.proactive.usedToday,
        reason: evalResult.reason,
        nextEligibleAt: evalResult.nextEligibleAt,
        petConnected: true,
        clientActive: evalResult.reason !== 'client-inactive',
      },
    };
  }

  updateProactive(patch = {}) {
    const input = patch && typeof patch === 'object' ? patch : {};
    if (typeof input.enabled === 'boolean') this.proactive.enabled = input.enabled;
    if (input.minSilenceMinutes !== undefined) {
      this.proactive.minSilenceMinutes = clampInt(input.minSilenceMinutes, 5, 480, this.proactive.minSilenceMinutes);
    }
    if (input.cooldownMinutes !== undefined) {
      this.proactive.cooldownMinutes = clampInt(input.cooldownMinutes, 15, 720, this.proactive.cooldownMinutes);
    }
    if (input.dailyLimit !== undefined) {
      this.proactive.dailyLimit = clampInt(input.dailyLimit, 1, 12, this.proactive.dailyLimit);
    }
    if (input.quietStart !== undefined) {
      this.proactive.quietStart = validClock(input.quietStart, this.proactive.quietStart);
    }
    if (input.quietEnd !== undefined) {
      this.proactive.quietEnd = validClock(input.quietEnd, this.proactive.quietEnd);
    }
    this.saveProactive();
    this.log('glm proactive updated enabled=' + this.proactive.enabled);
    return this.proactiveStatus();
  }

  async tick() {
    if (this.inFlight || !this.onTriggerProactive) return;
    const now = Date.now();
    const gate = this.evaluateProactive(now);
    if (!gate.eligible) return;

    this.inFlight = true;
    try {
      const activity = this.getActivity();
      const silentMinutes = Math.max(1, Math.round((now - this.lastInteractionAt) / 60_000));
      const ok = await this.onTriggerProactive({ activity, silentMinutes });
      if (ok) {
        this.proactive.usedToday += 1;
        this.proactive.lastSpokenAt = Date.now();
        this.proactive.lastFailedAt = 0;
        this.lastInteractionAt = Date.now();
        this.saveProactive();
        this.log(`glm proactive delivered (${this.proactive.usedToday}/${this.proactive.dailyLimit})`);
      } else {
        this.proactive.lastFailedAt = Date.now();
        this.saveProactive();
      }
    } catch (error) {
      this.proactive.lastFailedAt = Date.now();
      this.saveProactive();
      this.log('glm proactive tick failed: ' + ((error && error.message) || 'unknown'));
    } finally {
      this.inFlight = false;
    }
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => {
      this.tick().catch(() => {});
    }, TICK_INTERVAL_MS);
    if (typeof this.timer.unref === 'function') this.timer.unref();
    this.log('glm proactive scheduler started');
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}

module.exports = {
  GlmCompanionController,
  PROACTIVE_DEFAULTS,
  SCREEN_DEFAULTS,
};
