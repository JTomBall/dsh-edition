/* ===========================================================================
 * 大肥鱼桌宠 —— 非官方个人实验分支（本地 GLM 版）
 * ---------------------------------------------------------------------------
 * 源码来源：https://github.com/ygc06/fishpet-release
 * 本分支修改者：JTomBall
 *
 * 视觉辅助模块：使用 GLM-4V-Flash 理解屏幕截图。
 * 优先读取 %APPDATA%\FishPet-GLM\vision.json；若未单独配置 apiKey，
 * 自动复用 %APPDATA%\FishPet-GLM\agent-bridge.json 中的 glm.apiKey。
 * =========================================================================== */
'use strict';

const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(process.env.APPDATA || '', 'FishPet-GLM');
const CONFIG_FILE = path.join(DATA_DIR, 'vision.json');
const BRIDGE_CONFIG_FILE = path.join(DATA_DIR, 'agent-bridge.json');

const DEFAULTS = {
  endpoint: 'https://open.bigmodel.cn/api/paas/v4/chat/completions',
  model: 'glm-4v-flash',
  apiKey: '',
  maxWidth: 1280,
  maxHeight: 800,
};

function readJsonSafe(file) {
  try {
    const raw = fs.readFileSync(file, 'utf8');
    return JSON.parse(raw.replace(/^\uFEFF/, ''));
  } catch {
    return null;
  }
}

function readConfig() {
  const visionCfg = readJsonSafe(CONFIG_FILE) || {};
  const merged = { ...DEFAULTS, ...visionCfg };
  if (!merged.apiKey) {
    const bridgeCfg = readJsonSafe(BRIDGE_CONFIG_FILE);
    const local = bridgeCfg && bridgeCfg.glm || {};
    const glm = merged.endpoint === DEFAULTS.endpoint
      ? require('./glm_defaults').withDistributionKey(local)
      : local;
    if (glm && glm.apiKey) {
      merged.apiKey = String(glm.apiKey);
      if (!visionCfg.model && glm.visionModel) merged.model = String(glm.visionModel);
    }
  }
  return merged;
}

async function describeImage(imageBase64, prompt) {
  const cfg = readConfig();
  if (!cfg.apiKey) throw new Error('vision-not-configured');
  const body = {
    model: cfg.model || DEFAULTS.model,
    messages: [{
      role: 'user',
      content: [
        { type: 'text', text: String(prompt || '用一两句话客观描述这张屏幕截图的内容。') },
        {
          type: 'image_url',
          image_url: { url: 'data:image/jpeg;base64,' + String(imageBase64 || '') },
        },
      ],
    }],
    stream: false,
  };
  const response = await fetch(cfg.endpoint || DEFAULTS.endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer ' + cfg.apiKey,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(60000),
  });
  if (!response.ok) throw new Error('vision HTTP ' + response.status);
  const data = await response.json();
  const choice = data && data.choices && data.choices[0];
  const content = choice && choice.message ? choice.message.content : '';
  return String(content || '').trim();
}

module.exports = {
  describeImage,
  readConfig,
  CONFIG_FILE,
  DEFAULTS,
};
