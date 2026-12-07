'use strict';

// Unified vision helper backed directly by ai_service (free GLM-4V-Flash with personal key override).
// Serves as the shared visual foundation across ALL modes (GLM / DSH / DeepSeek & Custom API) and ALL editions.
const aiService = require('./ai_service');

function loadConfig() {
  const st = aiService.status();
  return {
    endpoint: st.endpoint,
    model: st.visionModel,
    apiKey: st.available ? 'configured' : '',
    maxWidth: 1280,
    maxHeight: 800,
    usingBuiltinFreeKey: Boolean(st.usingBuiltinFreeKey),
  };
}

function isConfigured() {
  return aiService.status().available;
}

async function describeImage(imageBase64, prompt = '请用2~3句具体中文客观描述这张电脑屏幕截图里主人正在做什么。', opts = {}) {
  const res = await aiService.vision({
    imageBase64,
    prompt,
    maxTokens: Number(opts.maxTokens) || 240,
    timeoutMs: Number(opts.timeoutMs) || 30000,
  });
  if (!res.ok) throw new Error(res.error || 'vision-failed');
  return res.text;
}

module.exports = {
  loadConfig,
  readConfig: loadConfig,
  isConfigured,
  describeImage,
};
