'use strict';

// Unified Smart AI Service (DeepSeek-first for text reasoning & associative thinking + Free GLM fallback & vision)
// Priority for text (`complete` / `completeJson`):
//   1. User's DeepSeek API quota (configured via getDeepSeekCredentials or user-accounts/deepseek-balance.json)
//      - Automatic low-balance guard (default floor CNY 1.50) & HTTP 402/401 cooldown fallback
//   2. Personal Zhipu GLM key (if configured)
//   3. Built-in free Zhipu GLM distribution key (`glm-4.5-flash` -> `glm-4-flash-250414` -> `glm-4-flash`)
// Vision (`vision`) always uses built-in free `glm-4v-flash` (since `deepseek-chat` is text-only).

const fs = require('fs');
const path = require('path');
const glmDefaults = require('./glm_defaults');

const OFFICIAL_ENDPOINT = glmDefaults.officialEndpoint;
const DEEPSEEK_DEFAULT_ENDPOINT = 'https://api.deepseek.com/v1/chat/completions';
const DEEPSEEK_DEFAULT_MODEL = 'deepseek-chat';
const DEFAULT_TEXT_MODELS = Object.freeze(['glm-4.5-flash', 'glm-4-flash-250414', 'glm-4-flash']);
const DEFAULT_VISION_MODEL = 'glm-4v-flash';
const DEFAULT_LOW_BALANCE_FLOOR_CNY = 1.5;

let activeUserDataDir = '';
let activeModeGetter = () => 'glm';
let deepSeekCredsProvider = null;
let lowBalanceFloorCny = DEFAULT_LOW_BALANCE_FLOOR_CNY;
let deepSeekCooldownUntil = 0;
let deepSeekCooldownReason = '';

function configure({ userDataDir, getActiveMode, getDeepSeekCredentials, lowBalanceFloor } = {}) {
  if (userDataDir) activeUserDataDir = String(userDataDir);
  if (typeof getActiveMode === 'function') activeModeGetter = getActiveMode;
  if (typeof getDeepSeekCredentials === 'function') deepSeekCredsProvider = getDeepSeekCredentials;
  if (Number.isFinite(Number(lowBalanceFloor)) && Number(lowBalanceFloor) >= 0) {
    lowBalanceFloorCny = Number(lowBalanceFloor);
  }
}

function readJsonSafe(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return null;
  }
}

function candidateDataDirs() {
  const appData = process.env.APPDATA || '';
  const dirs = [
    activeUserDataDir,
    process.env.PET_USER_DATA || '',
    appData ? path.join(appData, 'fishpet') : '',
    appData ? path.join(appData, 'FishPet') : '',
    appData ? path.join(appData, 'FishPet-Unified') : '',
    appData ? path.join(appData, 'FishPet-GLM') : '',
  ].filter(Boolean);
  return [...new Set(dirs)];
}

function normalizeDeepSeekEndpoint(ep) {
  const raw = String(ep || '').trim();
  if (!raw) return DEEPSEEK_DEFAULT_ENDPOINT;
  if (/\/chat\/completions\/?$/i.test(raw)) return raw;
  return raw.replace(/\/+$/, '') + '/chat/completions';
}

function resolveDeepSeekCredentials() {
  const now = Date.now();
  const inCooldown = deepSeekCooldownUntil > now;

  // 1. Explicit provider hook from main.js (supports both DPAPI vault in fu edition & deepseek-balance in asus edition)
  if (typeof deepSeekCredsProvider === 'function') {
    try {
      const provided = deepSeekCredsProvider();
      if (provided && typeof provided === 'object') {
        const apiKey = String(provided.apiKey || '').trim();
        if (apiKey) {
          const endpoint = normalizeDeepSeekEndpoint(provided.endpoint);
          const model = String(provided.model || DEEPSEEK_DEFAULT_MODEL).trim() || DEEPSEEK_DEFAULT_MODEL;
          const balanceCny = Number.isFinite(Number(provided.balanceCny)) ? Number(provided.balanceCny) : null;
          const lowBalance = provided.lowBalance === true
            || (balanceCny !== null && balanceCny < lowBalanceFloorCny);
          return {
            available: !inCooldown && !lowBalance,
            hasKey: true,
            lowBalance,
            inCooldown,
            cooldownReason: inCooldown ? deepSeekCooldownReason : '',
            provider: 'deepseek',
            endpoint,
            apiKey,
            model,
            balanceCny,
          };
        }
      }
    } catch {}
  }

  // 2. Fallback: read local user-accounts/deepseek-balance.json or agent-bridge.json pointing to api.deepseek.com
  for (const dir of candidateDataDirs()) {
    const balCfg = readJsonSafe(path.join(dir, 'user-accounts', 'deepseek-balance.json'));
    if (balCfg && typeof balCfg.apiKey === 'string' && balCfg.apiKey.trim().startsWith('sk-')) {
      const cnyTotal = balCfg.lastBalance && balCfg.lastBalance.cny && Number.isFinite(Number(balCfg.lastBalance.cny.total))
        ? Number(balCfg.lastBalance.cny.total)
        : null;
      const usdTotal = balCfg.lastBalance && balCfg.lastBalance.usd && Number.isFinite(Number(balCfg.lastBalance.usd.total))
        ? Number(balCfg.lastBalance.usd.total)
        : null;
      const isExplicitlyUnavailable = balCfg.lastBalance && balCfg.lastBalance.isAvailable === false;
      const lowBalance = isExplicitlyUnavailable
        || (cnyTotal !== null && cnyTotal < lowBalanceFloorCny && (usdTotal === null || usdTotal < 0.25));
      return {
        available: !inCooldown && !lowBalance,
        hasKey: true,
        lowBalance,
        inCooldown,
        cooldownReason: inCooldown ? deepSeekCooldownReason : '',
        provider: 'deepseek',
        endpoint: DEEPSEEK_DEFAULT_ENDPOINT,
        apiKey: balCfg.apiKey.trim(),
        model: DEEPSEEK_DEFAULT_MODEL,
        balanceCny: cnyTotal,
      };
    }

    const bridgeCfg = readJsonSafe(path.join(dir, 'agent-bridge.json'));
    if (bridgeCfg && bridgeCfg.glm && typeof bridgeCfg.glm === 'object') {
      const ep = String(bridgeCfg.glm.endpoint || '').trim();
      const key = String(bridgeCfg.glm.apiKey || '').trim();
      if (key && /deepseek\.com/i.test(ep)) {
        return {
          available: !inCooldown,
          hasKey: true,
          lowBalance: false,
          inCooldown,
          cooldownReason: inCooldown ? deepSeekCooldownReason : '',
          provider: 'deepseek',
          endpoint: normalizeDeepSeekEndpoint(ep),
          apiKey: key,
          model: String(bridgeCfg.glm.model || DEEPSEEK_DEFAULT_MODEL).trim() || DEEPSEEK_DEFAULT_MODEL,
          balanceCny: null,
        };
      }
    }
  }

  return {
    available: false,
    hasKey: false,
    lowBalance: false,
    inCooldown,
    cooldownReason: '',
    provider: 'deepseek',
    endpoint: DEEPSEEK_DEFAULT_ENDPOINT,
    apiKey: '',
    model: DEEPSEEK_DEFAULT_MODEL,
    balanceCny: null,
  };
}

function resolveGlmCredentials({ forceGlm = true } = {}) {
  const activeMode = (() => {
    try { return String(activeModeGetter() || 'glm'); } catch { return 'glm'; }
  })();

  let bridgeCfg = null;
  for (const dir of candidateDataDirs()) {
    const cfg = readJsonSafe(path.join(dir, 'agent-bridge.json'));
    if (cfg && typeof cfg === 'object') {
      bridgeCfg = cfg;
      break;
    }
  }

  // When caller allows active custom API and user explicitly runs in 'api' mode with custom endpoint/key
  if (!forceGlm && activeMode === 'api' && bridgeCfg && bridgeCfg.glm && bridgeCfg.glm.endpoint && bridgeCfg.glm.apiKey) {
    return {
      provider: 'custom-api',
      endpoint: String(bridgeCfg.glm.endpoint).trim(),
      apiKey: String(bridgeCfg.glm.apiKey).trim(),
      models: [String(bridgeCfg.glm.model || 'deepseek-chat').trim()],
      usingBuiltinFreeKey: false,
    };
  }

  // Check if user provided a personal Zhipu GLM key
  let personalKey = '';
  let personalModel = '';
  if (bridgeCfg && bridgeCfg.glm && typeof bridgeCfg.glm === 'object') {
    const ep = String(bridgeCfg.glm.endpoint || '').trim();
    const key = String(bridgeCfg.glm.apiKey || '').trim();
    if (key && (!ep || ep === OFFICIAL_ENDPOINT)) {
      personalKey = key;
      personalModel = String(bridgeCfg.glm.model || '').trim();
    }
  }
  if (!personalKey) {
    for (const dir of candidateDataDirs()) {
      const v = readJsonSafe(path.join(dir, 'vision.json'));
      if (v && v.apiKey && (!v.endpoint || v.endpoint === OFFICIAL_ENDPOINT)) {
        personalKey = String(v.apiKey).trim();
        break;
      }
    }
  }

  if (personalKey) {
    const models = [...new Set([personalModel, ...DEFAULT_TEXT_MODELS].filter(Boolean))];
    return {
      provider: 'zhipu-glm',
      endpoint: OFFICIAL_ENDPOINT,
      apiKey: personalKey,
      models,
      usingBuiltinFreeKey: false,
    };
  }

  // Fallback to built-in free GLM distribution key
  const dist = glmDefaults.withDistributionKey({ endpoint: OFFICIAL_ENDPOINT });
  return {
    provider: 'zhipu-glm',
    endpoint: OFFICIAL_ENDPOINT,
    apiKey: String((dist && dist.apiKey) || '').trim(),
    models: [...DEFAULT_TEXT_MODELS],
    usingBuiltinFreeKey: Boolean(dist && dist.apiKey),
  };
}

function status() {
  const ds = resolveDeepSeekCredentials();
  const glm = resolveGlmCredentials({ forceGlm: true });
  return {
    ok: true,
    available: Boolean(ds.available || glm.apiKey),
    primaryTextProvider: ds.available ? 'deepseek' : glm.provider,
    deepSeekAvailable: ds.available,
    deepSeekHasKey: ds.hasKey,
    deepSeekLowBalance: ds.lowBalance,
    deepSeekModel: ds.model,
    provider: ds.available ? 'deepseek' : glm.provider,
    endpoint: ds.available ? ds.endpoint : glm.endpoint,
    models: ds.available ? [ds.model, ...glm.models] : glm.models,
    visionModel: DEFAULT_VISION_MODEL,
    usingBuiltinFreeKey: !ds.available && glm.usingBuiltinFreeKey,
    activeChatMode: (() => { try { return activeModeGetter(); } catch { return 'glm'; } })(),
  };
}

async function completeWithDeepSeek({ dsCreds, messages, maxTokens, temperature, timeoutMs, modelOverride }) {
  const model = String(modelOverride || dsCreds.model || DEEPSEEK_DEFAULT_MODEL).trim() || DEEPSEEK_DEFAULT_MODEL;
  const started = Date.now();
  try {
    const res = await fetch(dsCreds.endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + dsCreds.apiKey,
      },
      body: JSON.stringify({
        model,
        messages,
        stream: false,
        max_tokens: maxTokens,
        temperature,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const latencyMs = Date.now() - started;
    if (!res.ok) {
      if (res.status === 402 || res.status === 401 || res.status === 403) {
        deepSeekCooldownUntil = Date.now() + 15 * 60 * 1000;
        deepSeekCooldownReason = `http-${res.status}`;
      }
      return { ok: false, error: `deepseek-http-${res.status}`, text: '', latencyMs };
    }
    const data = await res.json();
    const content = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
    const text = String(content || '').trim();
    if (!text) return { ok: false, error: 'deepseek-empty-content', text: '', latencyMs };
    return {
      ok: true,
      text,
      model,
      provider: 'deepseek',
      usingDeepSeekQuota: true,
      usingBuiltinFreeKey: false,
      latencyMs,
    };
  } catch (err) {
    return {
      ok: false,
      error: 'deepseek-' + ((err && err.message) || 'fetch-error'),
      text: '',
      latencyMs: Date.now() - started,
    };
  }
}

async function complete(options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const messages = [];
  if (opts.systemPrompt) {
    messages.push({ role: 'system', content: String(opts.systemPrompt) });
  }
  if (Array.isArray(opts.messages) && opts.messages.length) {
    for (const m of opts.messages) {
      if (m && m.role && m.content !== undefined) messages.push({ role: String(m.role), content: m.content });
    }
  } else if (opts.prompt) {
    messages.push({ role: 'user', content: String(opts.prompt) });
  }
  if (!messages.length) {
    return { ok: false, error: 'empty-prompt', text: '' };
  }

  const maxTokens = Math.max(16, Math.min(4096, Number(opts.maxTokens) || 512));
  const temperature = Number.isFinite(Number(opts.temperature)) ? Number(opts.temperature) : 0.7;
  const timeoutMs = Math.max(5000, Math.min(90000, Number(opts.timeoutMs) || 30000));

  // 1. DeepSeek-first for all text reasoning / associative thinking unless caller explicitly pins GLM
  const preferGlm = opts.preferGlm === true;
  if (!preferGlm) {
    const dsCreds = resolveDeepSeekCredentials();
    if (dsCreds.available) {
      const dsRes = await completeWithDeepSeek({
        dsCreds,
        messages,
        maxTokens,
        temperature,
        timeoutMs: Math.min(timeoutMs, 22000),
        modelOverride: opts.deepSeekModel || (opts.model && /deepseek/i.test(opts.model) ? opts.model : ''),
      });
      if (dsRes.ok) return dsRes;
    }
  }

  // 2. Seamless fallback to built-in free GLM chain
  const forceGlm = opts.forceGlm !== false;
  const creds = resolveGlmCredentials({ forceGlm });
  if (!creds.apiKey) {
    return { ok: false, error: 'glm-api-key-unavailable', text: '' };
  }

  const modelChain = (opts.model && !/deepseek/i.test(opts.model))
    ? [...new Set([String(opts.model).trim(), ...creds.models].filter(Boolean))]
    : creds.models;

  let lastError = 'glm-request-failed';
  for (const model of modelChain) {
    const started = Date.now();
    try {
      const body = {
        model,
        messages,
        stream: false,
        max_tokens: maxTokens,
        temperature,
        ...(model.includes('glm-4.5') ? { thinking: { type: 'disabled' } } : {}),
      };
      const res = await fetch(creds.endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer ' + creds.apiKey,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
      const latencyMs = Date.now() - started;
      if (!res.ok) {
        lastError = `http-${res.status} (${model})`;
        if (res.status === 401 || res.status === 403) break;
        continue;
      }
      const data = await res.json();
      const content = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
      const text = String(content || '').trim();
      if (text) {
        return {
          ok: true,
          text,
          model,
          provider: creds.provider,
          usingDeepSeekQuota: false,
          usingBuiltinFreeKey: creds.usingBuiltinFreeKey,
          latencyMs,
        };
      }
      lastError = `empty-content (${model})`;
    } catch (err) {
      lastError = (err && err.message) || 'fetch-error';
    }
  }
  return { ok: false, error: lastError, text: '' };
}

async function completeJson(options = {}) {
  const res = await complete(options);
  if (!res.ok) return { ...res, json: null };
  const raw = res.text;
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = (fenced ? fenced[1] : raw).trim();
  try {
    return { ...res, json: JSON.parse(candidate) };
  } catch {
    const objMatch = candidate.match(/(\{[\s\S]*\}|\[[\s\S]*\])/);
    if (objMatch) {
      try { return { ...res, json: JSON.parse(objMatch[1]) }; } catch {}
    }
    return { ok: false, error: 'json-parse-failed', text: raw, json: null };
  }
}

async function vision(options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const creds = resolveGlmCredentials({ forceGlm: true });
  if (!creds.apiKey) {
    return { ok: false, error: 'glm-vision-key-unavailable', text: '' };
  }
  const rawImg = String(opts.imageBase64 || '').trim();
  if (!rawImg) return { ok: false, error: 'empty-image', text: '' };
  const dataUrl = rawImg.startsWith('data:') ? rawImg : ('data:image/jpeg;base64,' + rawImg);
  const model = String(opts.model || DEFAULT_VISION_MODEL).trim();
  const prompt = String(opts.prompt || '请用一两句简洁中文描述这张电脑屏幕截图里正在做什么。');
  const maxTokens = Math.max(16, Math.min(1024, Number(opts.maxTokens) || 180));
  const timeoutMs = Math.max(5000, Math.min(60000, Number(opts.timeoutMs) || 25000));
  const started = Date.now();
  try {
    const res = await fetch(creds.endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + creds.apiKey,
      },
      body: JSON.stringify({
        model,
        messages: [{
          role: 'user',
          content: [
            { type: 'text', text: prompt },
            { type: 'image_url', image_url: { url: dataUrl } },
          ],
        }],
        max_tokens: maxTokens,
        temperature: 0.4,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const latencyMs = Date.now() - started;
    if (!res.ok) return { ok: false, error: `vision-http-${res.status}`, text: '' };
    const data = await res.json();
    const content = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
    const text = String(content || '').trim();
    return { ok: Boolean(text), text, model, provider: creds.provider, latencyMs, error: text ? '' : 'empty-vision-reply' };
  } catch (err) {
    return { ok: false, error: (err && err.message) || 'vision-fetch-error', text: '' };
  }
}

module.exports = {
  configure,
  status,
  resolveDeepSeekCredentials,
  complete,
  completeJson,
  vision,
  OFFICIAL_ENDPOINT,
  DEEPSEEK_DEFAULT_ENDPOINT,
  DEEPSEEK_DEFAULT_MODEL,
  DEFAULT_TEXT_MODELS,
  DEFAULT_VISION_MODEL,
};
