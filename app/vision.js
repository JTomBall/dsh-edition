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

'use strict';

// Vision helper for the DSH build: DeepSeek cannot see images, so a free
// GLM-4V-Flash request turns a screenshot into a short text description that
// can be injected into the chat message before it reaches DSH.

const fs = require('fs');
const path = require('path');

const CONFIG_FILE = path.join(
  process.env.APPDATA || '',
  'FishPet-GLM',
  'vision.json'
);

const DEFAULTS = {
  endpoint: 'https://open.bigmodel.cn/api/paas/v4/chat/completions',
  model: 'glm-4v-flash',
  apiKey: '',
  maxWidth: 1280,
  maxHeight: 800,
};

function readConfig() {
  try {
    const raw = fs.readFileSync(CONFIG_FILE, 'utf8');
    const parsed = JSON.parse(raw.replace(/^\uFEFF/, ''));
    return { ...DEFAULTS, ...(parsed || {}) };
  } catch (error) {
    return { ...DEFAULTS };
  }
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
