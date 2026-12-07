'use strict';

// Unified Free GLM AI Service
// Encapsulates the built-in free Zhipu GLM API (text + vision) and exposes a clean,
// reusable interface for core features, future components, cloud addons, renderer IPC,
// and loopback HTTP (/api/ai/*).
// Priority: user's personal GLM key (if configured) -> built-in free distribution key.

const fs = require('fs');
const path = require('path');
const glmDefaults = require('./glm_defaults');

const OFFICIAL_ENDPOINT = glmDefaults.officialEndpoint;
const DEFAULT_TEXT_MODELS = Object.freeze(['glm-4.5-flash', 'glm-4-flash-250414', 'glm-4-flash']);
const DEFAULT_VISION_MODEL = 'glm-4v-flash';

let activeUserDataDir = '';
let activeModeGetter = () => 'glm';

function configure({ userDataDir, getActiveMode } = {}) {
  if (userDataDir) activeUserDataDir = String(userDataDir);
  if (typeof getActiveMode === 'function') activeModeGetter = getActiveMode;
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
    appData ? path.join(appData, 'FishPet-Unified') : '',
    appData ? path.join(appData, 'FishPet-GLM') : '',
    appData ? path.join(appData, 'FishPet') : '',
    appData ? path.join(appData, 'fishpet') : '',
  ].filter(Boolean);
  return [...new Set(dirs)];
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
  const creds = resolveGlmCredentials({ forceGlm: true });
  return {
    ok: true,
    available: Boolean(creds.apiKey),
    provider: creds.provider,
    endpoint: creds.endpoint,
    models: creds.models,
    visionModel: DEFAULT_VISION_MODEL,
    usingBuiltinFreeKey: creds.usingBuiltinFreeKey,
    activeChatMode: (() => { try { return activeModeGetter(); } catch { return 'glm'; } })(),
  };
}

async function complete(options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const forceGlm = opts.forceGlm !== false; // default true: expose free GLM reliably to all components
  const creds = resolveGlmCredentials({ forceGlm });
  if (!creds.apiKey) {
    return { ok: false, error: 'glm-api-key-unavailable', text: '' };
  }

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

  const modelChain = opts.model
    ? [...new Set([String(opts.model).trim(), ...creds.models].filter(Boolean))]
    : creds.models;
  const maxTokens = Math.max(16, Math.min(4096, Number(opts.maxTokens) || 512));
  const temperature = Number.isFinite(Number(opts.temperature)) ? Number(opts.temperature) : 0.7;
  const timeoutMs = Math.max(5000, Math.min(90000, Number(opts.timeoutMs) || 30000));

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
  complete,
  completeJson,
  vision,
  OFFICIAL_ENDPOINT,
  DEFAULT_TEXT_MODELS,
  DEFAULT_VISION_MODEL,
};
