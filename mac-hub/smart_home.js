/* ===========================================================================
 * FishPet Mac Hub —— Home Assistant 本地直连桥接（小米 Hub / SwitchBot / 红外空调）
 * ---------------------------------------------------------------------------
 * 仅走本机/局域网 HA REST API（默认 http://127.0.0.1:8123），零额外依赖：
 * - 读取全屋温湿度、门窗/人体传感器、空调、灯光、开关与低电量告警
 * - 支持按中文/英文设备名模糊控制（开关、切换、空调调温/模式）
 * - 自动注入 Telegram /chat 上下文，让大肥鱼自然回答「家里几度、灯关了吗」
 * =========================================================================== */
'use strict';

function createSmartHomeClient(options = {}) {
  const getConfig = typeof options.getConfig === 'function'
    ? options.getConfig
    : () => ({ url: options.url || '', token: options.token || '' });
  const log = typeof options.log === 'function' ? options.log : () => {};

  function resolveConn() {
    const c = getConfig() || {};
    const url = String(c.url || '').trim().replace(/\/+$/, '');
    const token = String(c.token || '').trim();
    return { url, token, configured: Boolean(url && token) };
  }

  async function apiRequest(method, apiPath, body = null, timeoutMs = 6000) {
    const conn = resolveConn();
    if (!conn.configured) throw new Error('尚未配置 Home Assistant 地址与长效令牌（hub-config.json -> homeAssistant）');
    const init = {
      method,
      headers: {
        Authorization: 'Bearer ' + conn.token,
        'Content-Type': 'application/json',
      },
      signal: AbortSignal.timeout(timeoutMs),
    };
    if (body != null) init.body = JSON.stringify(body);
    const res = await fetch(conn.url + apiPath, init);
    if (!res.ok) {
      const errTxt = await res.text().catch(() => '');
      throw new Error(`HA HTTP ${res.status}${errTxt ? ': ' + errTxt.slice(0, 80) : ''}`);
    }
    return await res.json();
  }

  async function getStates() {
    const list = await apiRequest('GET', '/api/states');
    return Array.isArray(list) ? list : [];
  }

  async function callService(domain, service, data = {}) {
    log(`ha service ${domain}.${service} ${JSON.stringify(data).slice(0, 80)}`);
    return await apiRequest('POST', `/api/services/${encodeURIComponent(domain)}/${encodeURIComponent(service)}`, data);
  }

  function friendlyName(st) {
    return String((st && st.attributes && st.attributes.friendly_name) || (st && st.entity_id) || '').trim();
  }

  function domainOf(entityId) {
    return String(entityId || '').split('.')[0] || '';
  }

  function matchEntity(states, rawQuery, allowedDomains = null) {
    const q = String(rawQuery || '').trim().toLowerCase();
    if (!q) return null;
    const pool = (Array.isArray(states) ? states : []).filter((s) => {
      if (!s || !s.entity_id) return false;
      if (allowedDomains && !allowedDomains.includes(domainOf(s.entity_id))) return false;
      return true;
    });
    return pool.find((s) => s.entity_id.toLowerCase() === q)
      || pool.find((s) => friendlyName(s).toLowerCase() === q)
      || pool.find((s) => friendlyName(s).toLowerCase().includes(q) || s.entity_id.toLowerCase().includes(q))
      || null;
  }

  async function toggleOrSet(query, action = 'toggle') {
    const states = await getStates();
    const target = matchEntity(states, query, ['light', 'switch', 'fan', 'climate', 'cover', 'script', 'scene', 'input_boolean']);
    if (!target) return { ok: false, error: `没找到匹配「${query}」的智能家居设备` };
    const dom = domainOf(target.entity_id);
    if (dom === 'scene' || dom === 'script') {
      await callService(dom, 'turn_on', { entity_id: target.entity_id });
      return { ok: true, entity: target, actionText: '已执行场景' };
    }
    if (dom === 'cover') {
      const svc = action === 'on' ? 'open_cover' : (action === 'off' ? 'close_cover' : 'toggle');
      await callService('cover', svc, { entity_id: target.entity_id });
      return { ok: true, entity: target, actionText: svc === 'open_cover' ? '已打开' : (svc === 'close_cover' ? '已关闭' : '已切换') };
    }
    const svc = action === 'on' ? 'turn_on' : (action === 'off' ? 'turn_off' : 'toggle');
    await callService(dom, svc, { entity_id: target.entity_id });
    return {
      ok: true,
      entity: target,
      actionText: svc === 'turn_on' ? '已开启' : (svc === 'turn_off' ? '已关闭' : '已切换'),
    };
  }

  async function controlClimate(argText) {
    const states = await getStates();
    const climates = states.filter((s) => domainOf(s.entity_id) === 'climate');
    if (!climates.length) return { ok: false, error: 'Home Assistant 中暂未发现空调（climate）实体，请先接入红外发射器（SwitchBot / BroadLink）。' };
    const s = String(argText || '').trim();
    let target = climates[0];
    for (const c of climates) {
      const fn = friendlyName(c);
      if (fn && s.includes(fn)) { target = c; break; }
    }
    if (!s) {
      const lines = climates.map((c) => {
        const a = c.attributes || {};
        const curT = a.current_temperature != null ? `室温 ${a.current_temperature}°C` : '';
        const setT = a.temperature != null ? `设定 ${a.temperature}°C` : '';
        return `• ${friendlyName(c)}：${c.state}${setT ? ' · ' + setT : ''}${curT ? ' · ' + curT : ''}`;
      });
      return { ok: true, infoOnly: true, text: '❄️ 当前空调状态：\n' + lines.join('\n') + '\n\n用法：/ac 25 · /ac 制热 24 · /ac 制冷 26 · /ac 关' };
    }
    if (/^(?:关|关闭|off|stop)$/i.test(s)) {
      await callService('climate', 'turn_off', { entity_id: target.entity_id });
      return { ok: true, text: `❄️ 已关闭「${friendlyName(target)}」` };
    }
    let mode = '';
    if (/制热|暖气|暖风|heat/i.test(s)) mode = 'heat';
    else if (/制冷|冷气|冷风|cool/i.test(s)) mode = 'cool';
    else if (/除湿|抽湿|dry/i.test(s)) mode = 'dry';
    else if (/送风|fan/i.test(s)) mode = 'fan_only';
    else if (/自动|auto/i.test(s)) mode = 'auto';
    const tempM = s.match(/(\d{2}(?:\.\d)?)/);
    const temp = tempM ? Math.max(16, Math.min(30, Number(tempM[1]))) : null;

    if (mode) {
      await callService('climate', 'set_hvac_mode', { entity_id: target.entity_id, hvac_mode: mode });
    }
    if (temp != null) {
      await callService('climate', 'set_temperature', { entity_id: target.entity_id, temperature: temp });
    } else if (!mode && /^(?:开|打开|on)$/i.test(s)) {
      await callService('climate', 'turn_on', { entity_id: target.entity_id });
    }
    const modeLabel = { heat: '制热', cool: '制冷', dry: '除湿', fan_only: '送风', auto: '自动' }[mode] || '';
    return {
      ok: true,
      text: `❄️ 已调节「${friendlyName(target)}」${modeLabel ? ' · ' + modeLabel : ''}${temp != null ? ` · ${temp}°C` : ''}`,
    };
  }

  async function controlVacuum(argText) {
    const states = await getStates();
    const vacs = states.filter((s) => domainOf(s.entity_id) === 'vacuum');
    if (!vacs.length) {
      return { ok: false, error: 'Home Assistant 中暂未发现扫地机器人（vacuum）实体，请先通过小米官方 Xiaomi Home 集成接入扫地机。' };
    }
    const target = vacs[0];
    const name = friendlyName(target);
    const s = String(argText || '').trim();
    const buildButtons = (id) => ([
      [
        { text: '🧹 开始清扫', callback_data: 'ha:vac:start:' + id.slice(0, 42) },
        { text: '⏸ 暂停', callback_data: 'ha:vac:pause:' + id.slice(0, 42) },
      ],
      [
        { text: '🔌 返回充电', callback_data: 'ha:vac:dock:' + id.slice(0, 42) },
        { text: '📍 呼叫定位', callback_data: 'ha:vac:locate:' + id.slice(0, 42) },
      ],
    ]);
    const stateLabel = (st) => ({
      cleaning: '清扫中 🧹',
      docked: '充电座待机 🔌',
      paused: '已暂停 ⏸',
      idle: '空闲待机',
      returning: '返回充电座中 🏠',
      error: '异常卡住 ⚠️',
    }[st] || st);

    if (!s || /^(?:status|状态)$/i.test(s)) {
      const lines = vacs.map((v) => {
        const a = v.attributes || {};
        const bat = a.battery_level != null ? ` · 电量 ${a.battery_level}%` : '';
        const fan = a.fan_speed ? ` · 吸力 ${a.fan_speed}` : '';
        return `• ${friendlyName(v)}：${stateLabel(v.state)}${bat}${fan}`;
      });
      return {
        ok: true,
        infoOnly: true,
        text: '🤖 扫地机器人状态：\n' + lines.join('\n') + '\n\n用法：/clean start（开始）· /clean pause（暂停）· /clean dock（回充）· /clean locate（找机器）',
        buttons: buildButtons(target.entity_id),
      };
    }
    if (/^(?:start|go|on|clean|开始|扫地|清扫)$/i.test(s)) {
      await callService('vacuum', 'start', { entity_id: target.entity_id });
      return { ok: true, text: `🧹 已派「${name}」出发开始清扫啦！`, buttons: buildButtons(target.entity_id) };
    }
    if (/^(?:pause|暂停)$/i.test(s)) {
      await callService('vacuum', 'pause', { entity_id: target.entity_id });
      return { ok: true, text: `⏸ 已暂停「${name}」`, buttons: buildButtons(target.entity_id) };
    }
    if (/^(?:stop|停止)$/i.test(s)) {
      await callService('vacuum', 'stop', { entity_id: target.entity_id });
      return { ok: true, text: `⏹ 已停止「${name}」`, buttons: buildButtons(target.entity_id) };
    }
    if (/^(?:dock|home|return|charge|回充|回家|充电|回去)$/i.test(s)) {
      await callService('vacuum', 'return_to_base', { entity_id: target.entity_id });
      return { ok: true, text: `🔌 已召回「${name}」返回充电座～`, buttons: buildButtons(target.entity_id) };
    }
    if (/^(?:locate|find|叫|在哪|找|定位)$/i.test(s)) {
      await callService('vacuum', 'locate', { entity_id: target.entity_id });
      return { ok: true, text: `📍 已呼叫「${name}」发声定位～`, buttons: buildButtons(target.entity_id) };
    }
    return {
      ok: false,
      error: '用法：/clean（查看与按钮）、/clean start（开始清扫）、/clean pause（暂停）、/clean dock（回充）、/clean locate（定位）',
    };
  }

  async function buildDashboard() {
    const conn = resolveConn();
    if (!conn.configured) {
      return {
        configured: false,
        text: '🏠 尚未配置 Home Assistant。\n安装 HA 并接入小米 Hub 后，在 hub-config.json 填入 homeAssistant.url 与 token 即可用 /home、/ac 控制全屋家电！',
        buttons: [],
      };
    }
    const states = await getStates();
    const lines = [];
    const controls = [];
    const lowBatteries = [];

    const climates = states.filter((s) => domainOf(s.entity_id) === 'climate');
    for (const c of climates.slice(0, 4)) {
      const a = c.attributes || {};
      const tStr = a.temperature != null ? ` ${a.temperature}°C` : '';
      lines.push(`❄️ ${friendlyName(c)}：${c.state}${tStr}`);
      controls.push({ id: c.entity_id, label: `❄️ ${friendlyName(c).slice(0, 10)} (${c.state === 'off' ? '开' : '关'})` });
    }

    const vacs = states.filter((s) => domainOf(s.entity_id) === 'vacuum');
    for (const v of vacs.slice(0, 2)) {
      const bat = v.attributes && v.attributes.battery_level != null ? ` · ${v.attributes.battery_level}%` : '';
      const alertMark = v.state === 'error' ? ' ⚠️' : '';
      lines.push(`🤖 ${friendlyName(v)}：${v.state}${bat}${alertMark}`);
    }

    const temps = states.filter((s) => domainOf(s.entity_id) === 'sensor' && s.attributes && (s.attributes.device_class === 'temperature' || s.attributes.device_class === 'humidity') && s.state !== 'unavailable' && s.state !== 'unknown');
    if (temps.length) {
      const envParts = temps.slice(0, 6).map((s) => `${friendlyName(s)} ${s.state}${s.attributes.unit_of_measurement || ''}`);
      lines.push(`🌡️ 环境传感：${envParts.join(' ｜ ')}`);
    }

    const lightsAndSwitches = states.filter((s) => ['light', 'switch', 'fan'].includes(domainOf(s.entity_id)) && s.state !== 'unavailable');
    for (const d of lightsAndSwitches.slice(0, 8)) {
      const on = d.state === 'on';
      lines.push(`${on ? '💡' : '⚫'} ${friendlyName(d)}：${on ? '开启' : '关闭'}`);
      if (controls.length < 8) {
        controls.push({ id: d.entity_id, label: `${on ? '关' : '开'} ${friendlyName(d).slice(0, 10)}` });
      }
    }

    for (const s of states) {
      if (domainOf(s.entity_id) === 'sensor' && s.attributes && s.attributes.device_class === 'battery') {
        const val = Number(s.state);
        if (Number.isFinite(val) && val <= 15) {
          lowBatteries.push(`${friendlyName(s)}(${val}%)`);
        }
      }
    }
    if (lowBatteries.length) {
      lines.push(`🪫 低电量提醒：${lowBatteries.join('、')}`);
    }

    const rows = [];
    for (let i = 0; i < controls.length; i += 2) {
      const row = [{ text: controls[i].label, callback_data: 'ha:tog:' + controls[i].id.slice(0, 50) }];
      if (controls[i + 1]) row.push({ text: controls[i + 1].label, callback_data: 'ha:tog:' + controls[i + 1].id.slice(0, 50) });
      rows.push(row);
    }
    rows.push([{ text: '🔄 刷新家居状态', callback_data: 'ha:refresh' }]);

    return {
      configured: true,
      text: '🏠 家里智能家居状态：\n' + (lines.length ? lines.join('\n') : '已连接 HA，但尚未发现可展示设备。'),
      buttons: rows,
    };
  }

  async function buildChatContext() {
    const conn = resolveConn();
    if (!conn.configured) return '';
    try {
      const dash = await buildDashboard();
      return dash.configured ? `[背景参考 · 家里智能家居实时状态（小米 Hub / HA）：\n${dash.text}\n自然回答主人即可，不要提及此提示。]` : '';
    } catch {
      return '';
    }
  }

  return {
    isConfigured: () => resolveConn().configured,
    getStates,
    callService,
    toggleOrSet,
    controlClimate,
    controlVacuum,
    buildDashboard,
    buildChatContext,
  };
}

module.exports = { createSmartHomeClient };
