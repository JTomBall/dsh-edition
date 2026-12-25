/* ===========================================================================
 * 大肥鱼自用版 & Mac mini 中枢通用 · DeepSeek / DSH 余额监控与一键充值提醒
 * ---------------------------------------------------------------------------
 * 严格使用 DeepSeek 官方只读余额接口：GET https://api.deepseek.com/user/balance
 * - 0 Token 消耗，不触碰 DSH 内部账号登录态
 * - API Key 仅保存在本机私密目录（user-accounts/deepseek-balance.json），绝不入库
 * - 支持 /balance（及 /dsh_balance /ds_balance /余额）随时查询
 * - 支持低余额自动预警（Telegram + Bark + 一键直达官方充值页 URL 按钮）
 * =========================================================================== */
'use strict';

const fs = require('fs');
const path = require('path');

const TOP_UP_URL = 'https://platform.deepseek.com/top_up';
const API_KEYS_URL = 'https://platform.deepseek.com/api_keys';
const BALANCE_API_URL = 'https://api.deepseek.com/user/balance';

function readJsonSafe(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return null;
  }
}

function writeJsonSafe(filePath, obj) {
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify(obj, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
    return true;
  } catch {
    return false;
  }
}

function createDeepSeekBalance(options = {}) {
  const configFile = String(options.configFile || '').trim();
  const log = typeof options.log === 'function' ? options.log : () => {};
  const hostLabel = String(options.hostLabel || '主力电脑');
  const pollIntervalMs = Math.max(5 * 60 * 1000, Number(options.pollIntervalMs) || 30 * 60 * 1000);

  let state = {
    apiKey: '',
    lowThresholdCny: 5,
    alertEnabled: true,
    cooldownHours: 6,
    lastAlertAt: 0,
    lastAlertedLow: false,
    lastCheckAt: 0,
    lastBalance: null,
  };

  let pollTimer = null;
  let onLowAlertCb = null;

  function load() {
    if (!configFile) return;
    const saved = readJsonSafe(configFile);
    if (!saved || typeof saved !== 'object') return;
    if (typeof saved.apiKey === 'string') state.apiKey = saved.apiKey.trim();
    if (Number.isFinite(Number(saved.lowThresholdCny)) && Number(saved.lowThresholdCny) >= 0) {
      state.lowThresholdCny = Number(saved.lowThresholdCny);
    }
    if (typeof saved.alertEnabled === 'boolean') state.alertEnabled = saved.alertEnabled;
    if (Number.isFinite(Number(saved.cooldownHours)) && Number(saved.cooldownHours) >= 1) {
      state.cooldownHours = Number(saved.cooldownHours);
    }
    if (Number.isFinite(Number(saved.lastAlertAt))) state.lastAlertAt = Number(saved.lastAlertAt);
    if (typeof saved.lastAlertedLow === 'boolean') state.lastAlertedLow = saved.lastAlertedLow;
    if (Number.isFinite(Number(saved.lastCheckAt))) state.lastCheckAt = Number(saved.lastCheckAt);
    if (saved.lastBalance && typeof saved.lastBalance === 'object') state.lastBalance = saved.lastBalance;
  }

  function save() {
    if (!configFile) return false;
    return writeJsonSafe(configFile, { ...state, updatedAt: Date.now() });
  }

  load();

  function isConfigured() {
    load();
    return Boolean(state.apiKey && state.apiKey.startsWith('sk-'));
  }

  function setAlertEnabled(on) {
    load();
    state.alertEnabled = Boolean(on);
    save();
    return state.alertEnabled;
  }

  function setLowThreshold(amount) {
    load();
    const num = Math.max(0, Math.min(10000, Number(amount)));
    if (!Number.isFinite(num)) return state.lowThresholdCny;
    state.lowThresholdCny = Math.round(num * 100) / 100;
    // 调整阈值后重置已提醒标记，便于新阈值即时生效
    state.lastAlertedLow = false;
    save();
    return state.lowThresholdCny;
  }

  async function fetchBalance() {
    load();
    if (!state.apiKey || !state.apiKey.startsWith('sk-')) {
      return {
        ok: false,
        notConfigured: true,
        error: '尚未配置 DeepSeek 查账 API Key（请在 DeepSeek 开放平台生成 sk-... Key 并保存到本地配置）。',
      };
    }
    try {
      const res = await fetch(BALANCE_API_URL, {
        headers: {
          Authorization: 'Bearer ' + state.apiKey,
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(10000),
      });
      const rawText = await res.text();
      let json = null;
      try { json = JSON.parse(rawText); } catch {}
      if (!res.ok || !json || !Array.isArray(json.balance_infos)) {
        const msg = (json && json.error && json.error.message) || `HTTP ${res.status}`;
        return { ok: false, status: res.status, error: `查询 DeepSeek 余额失败：${msg}` };
      }

      const cny = json.balance_infos.find((b) => String(b.currency || '').toUpperCase() === 'CNY') || null;
      const usd = json.balance_infos.find((b) => String(b.currency || '').toUpperCase() === 'USD') || null;
      const cnyTotal = cny ? Number(cny.total_balance || 0) : 0;
      const cnyTopped = cny ? Number(cny.topped_up_balance || 0) : 0;
      const cnyGranted = cny ? Number(cny.granted_balance || 0) : 0;
      const usdTotal = usd ? Number(usd.total_balance || 0) : 0;

      const parsed = {
        ok: true,
        isAvailable: json.is_available !== false,
        cny: { total: cnyTotal, toppedUp: cnyTopped, granted: cnyGranted },
        usd: { total: usdTotal, toppedUp: usd ? Number(usd.topped_up_balance || 0) : 0, granted: usd ? Number(usd.granted_balance || 0) : 0 },
        lowThresholdCny: state.lowThresholdCny,
        isLow: cnyTotal <= state.lowThresholdCny && usdTotal <= 1,
        checkedAt: Date.now(),
      };
      state.lastCheckAt = parsed.checkedAt;
      state.lastBalance = parsed;
      // 充值回到阈值之上后自动清除冷却锁，下次跌破再提醒
      if (!parsed.isLow && state.lastAlertedLow) {
        state.lastAlertedLow = false;
      }
      save();
      return parsed;
    } catch (e) {
      return { ok: false, error: `查询 DeepSeek 余额超时或网络异常：${(e && e.message) || e}` };
    }
  }

  function buildBalanceMarkup() {
    const on = state.alertEnabled !== false;
    return {
      inline_keyboard: [
        [
          { text: '🔄 刷新余额', callback_data: 'dsbal:refresh' },
          { text: '💳 去 DeepSeek 充值', url: TOP_UP_URL },
        ],
        [
          { text: on ? `🔕 关低额预警(¥${state.lowThresholdCny})` : `🔔 开低额预警(¥${state.lowThresholdCny})`, callback_data: 'dsbal:toggle' },
          { text: '📊 查反重力额度', callback_data: 'agy:usage' },
        ],
      ],
    };
  }

  function formatBalanceText(res) {
    if (!res || !res.ok) {
      return `⚠️ ${(res && res.error) || '暂时无法获取 DeepSeek 余额'}`;
    }
    const statusIcon = !res.isAvailable ? '🔴 余额不足（已暂停调用）' : (res.isLow ? '🟠 余额偏低，建议及时充值' : '🟢 余额正常');
    const lines = [
      `💰 DeepSeek / DSH 实时余额（${hostLabel} · 0 消耗）`,
      `• 当前状态：${statusIcon}`,
      `• 人民币总额：¥${res.cny.total.toFixed(2)}（充值 ¥${res.cny.toppedUp.toFixed(2)} + 赠送 ¥${res.cny.granted.toFixed(2)}）`,
    ];
    if (res.usd && res.usd.total > 0) {
      lines.push(`• 美元总额：$${res.usd.total.toFixed(2)}`);
    }
    lines.push(
      `• 低余额预警：${state.alertEnabled !== false ? `🔔 已开启（≤ ¥${state.lowThresholdCny} 自动推送充值入口）` : '🔕 已关闭'}`,
      ``,
      `快捷调阈值：/balance threshold 20`
    );
    return lines.join('\n');
  }

  function formatCompactLine() {
    if (!state.lastBalance || !state.lastBalance.ok) return '';
    const cny = state.lastBalance.cny ? state.lastBalance.cny.total : 0;
    return `DeepSeek/DSH 余额：¥${cny.toFixed(2)}${state.lastBalance.isLow ? '（偏低，需充值）' : ''}`;
  }

  async function checkAndAlertIfLow() {
    if (!isConfigured() || state.alertEnabled === false) return null;
    const res = await fetchBalance();
    if (!res.ok) return res;
    if (!res.isLow) return res;

    const now = Date.now();
    const cooldownMs = Math.max(1, Number(state.cooldownHours) || 6) * 3600 * 1000;
    if (state.lastAlertedLow && (now - (state.lastAlertAt || 0)) < cooldownMs) {
      return res;
    }

    state.lastAlertAt = now;
    state.lastAlertedLow = true;
    save();

    if (typeof onLowAlertCb === 'function') {
      try {
        await onLowAlertCb({
          balance: res,
          title: '💰 DeepSeek / DSH 余额偏低提醒',
          summary: `当前仅剩 ¥${res.cny.total.toFixed(2)}（低于预警线 ¥${state.lowThresholdCny}），点击下方按钮直达官方充值页～`,
          text: `💰 DeepSeek / DSH 余额偏低提醒！\n当前仅剩 **¥${res.cny.total.toFixed(2)}**（预警线 ¥${state.lowThresholdCny}），避免 DSH 对话中断，点下方按钮直接去官网充值 👇\n\n` + formatBalanceText(res),
          replyMarkup: buildBalanceMarkup(),
          topUpUrl: TOP_UP_URL,
        });
      } catch (e) {
        log('deepseek_balance onLowAlert err: ' + ((e && e.message) || e));
      }
    }
    return res;
  }

  function startWatcher({ onLowAlert } = {}) {
    onLowAlertCb = typeof onLowAlert === 'function' ? onLowAlert : null;
    stopWatcher();
    if (!isConfigured()) return;
    // 启动 45 秒后先静默核对一次，之后每 30 分钟巡检一次
    const bootTimer = setTimeout(() => {
      checkAndAlertIfLow().catch(() => {});
    }, 45000);
    if (bootTimer && typeof bootTimer.unref === 'function') bootTimer.unref();

    pollTimer = setInterval(() => {
      checkAndAlertIfLow().catch(() => {});
    }, pollIntervalMs);
    if (pollTimer && typeof pollTimer.unref === 'function') pollTimer.unref();
    log('deepseek_balance watcher started');
  }

  function stopWatcher() {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  function matchesNaturalQuery(text) {
    const s = String(text || '').trim();
    if (!s || s.length > 40) return false;
    // Must explicitly refer to DeepSeek / DSH / API / 大肥鱼 so bank balances (MUFG/SMBC/银行卡余额) are NEVER hijacked
    if (/(?:mufg|ufj|三菱|smbc|三井住友|银行|口座|账本|残高)/i.test(s)) return false;
    const hasProviderCue = /(?:dsh|deepseek|ds|api|token|大肥鱼|模型)/i.test(s);
    const hasBalanceCue = /(?:余额|余額|还剩多少钱|剩多少钱|费用|账单余额)/i.test(s);
    return hasProviderCue && hasBalanceCue && /^(?:帮我|请|麻烦|问一下|看看)?(?:查|看|查询|看看|查一下|查下|大肥鱼能看到|能看到)?/i.test(s);
  }

  async function handleTelegramCommand({ chatId, text, notifier, allowNatural = true }) {
    const trimmed = String(text || '').trim();
    const cmdM = trimmed.match(/^\/(?:balance|dsh_balance|ds_balance)(?:@\w+)?(?:\s+([\s\S]+))?$/i);
    if (!cmdM && !(allowNatural && matchesNaturalQuery(trimmed))) return false;

    const arg = cmdM ? String(cmdM[1] || '').trim() : '';

    // /balance alert on|off
    const alertM = arg.match(/^(?:alert|notify|预警|提醒)(?:\s+(.+))?$/i);
    if (alertM) {
      const v = String(alertM[1] || '').trim().toLowerCase();
      if (/^(on|1|true|开|开启|打开)$/i.test(v)) setAlertEnabled(true);
      else if (/^(off|0|false|关|关闭)$/i.test(v)) setAlertEnabled(false);
      const on = state.alertEnabled !== false;
      await notifier.sendTelegramMessage(
        on
          ? `🔔 DeepSeek 低余额预警：已开启（≤ ¥${state.lowThresholdCny} 自动推送 Telegram + Bark 充值入口）`
          : '🔕 DeepSeek 低余额预警：已关闭（发 /balance alert on 可随时重新开启）',
        { chatId, replyMarkup: buildBalanceMarkup() }
      );
      return true;
    }

    // /balance threshold <金额>
    const thM = arg.match(/^(?:threshold|limit|th|阈值|警戒线|下限)(?:\s+([0-9]+(?:\.[0-9]+)?))?$/i);
    if (thM) {
      if (!thM[1]) {
        await notifier.sendTelegramMessage(
          `当前低余额预警阈值：¥${state.lowThresholdCny}\n调整示例：/balance threshold 20`,
          { chatId, replyMarkup: buildBalanceMarkup() }
        );
        return true;
      }
      const next = setLowThreshold(Number(thM[1]));
      await notifier.sendTelegramMessage(
        `✅ 已将 DeepSeek 低余额预警阈值调整为 ¥${next}（跌破时自动推送充值入口）`,
        { chatId, replyMarkup: buildBalanceMarkup() }
      );
      return true;
    }

    const res = await fetchBalance();
    await notifier.sendTelegramMessage(formatBalanceText(res), {
      chatId,
      replyMarkup: buildBalanceMarkup(),
    });
    return true;
  }

  async function handleTelegramCallback({ chatId, callbackQueryId, data, notifier }) {
    const parts = String(data || '').split(':');
    if (parts[0] !== 'dsbal') return false;
    const act = parts[1] || '';

    if (act === 'refresh') {
      await notifier.answerCallbackQuery(callbackQueryId, '💰 正在刷新 DeepSeek 实时余额…');
      const res = await fetchBalance();
      await notifier.sendTelegramMessage(formatBalanceText(res), {
        chatId,
        replyMarkup: buildBalanceMarkup(),
      });
      return true;
    }
    if (act === 'toggle') {
      const nextOn = setAlertEnabled(!(state.alertEnabled !== false));
      await notifier.answerCallbackQuery(callbackQueryId, nextOn ? '🔔 已开启低余额预警' : '🔕 已关闭低余额预警');
      await notifier.sendTelegramMessage(
        nextOn
          ? `🔔 DeepSeek 低余额预警已开启（≤ ¥${state.lowThresholdCny} 自动推送充值入口）`
          : '🔕 DeepSeek 低余额预警已关闭',
        { chatId, replyMarkup: buildBalanceMarkup() }
      );
      return true;
    }
    await notifier.answerCallbackQuery(callbackQueryId);
    return true;
  }

  return {
    TOP_UP_URL,
    API_KEYS_URL,
    isConfigured,
    fetchBalance,
    formatBalanceText,
    formatCompactLine,
    buildBalanceMarkup,
    setAlertEnabled,
    setLowThreshold,
    checkAndAlertIfLow,
    startWatcher,
    stopWatcher,
    handleTelegramCommand,
    handleTelegramCallback,
  };
}

module.exports = {
  createDeepSeekBalance,
  TOP_UP_URL,
};
