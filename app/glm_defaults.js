'use strict';

const officialEndpoint = 'https://open.bigmodel.cn/api/paas/v4/chat/completions';

function withDistributionKey(config = {}) {
  if (String(config.apiKey || '').trim() || (config.endpoint && config.endpoint !== officialEndpoint)) return config;
  try {
    const { apiKey } = require('./private/glm.json');
    return { ...config, endpoint: officialEndpoint, apiKey };
  } catch {
    return config;
  }
}

module.exports = { withDistributionKey, officialEndpoint };
