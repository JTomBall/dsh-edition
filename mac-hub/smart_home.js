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

  /**
   * 远程控制 Xbox Series X（通过 HA 原生 Xbox 集成：remote.xbox* + media_player.xbox*）
   */
  async function controlXbox(action = 'status', gameId = '') {
    if (!resolveConn().configured) return { ok: false, error: '尚未配置 Home Assistant，等 Mac mini 上线后接入 Xbox 集成即可使用' };
    const states = await getStates();
    const remoteEnt = states.find((s) => /^remote\./.test(s.entity_id) && /xbox/i.test(s.entity_id + ' ' + ((s.attributes && s.attributes.friendly_name) || '')));
    const mediaEnt = states.find((s) => /^media_player\./.test(s.entity_id) && /xbox/i.test(s.entity_id + ' ' + ((s.attributes && s.attributes.friendly_name) || '')));
    if (!remoteEnt && !mediaEnt) {
      return { ok: false, error: '尚未在 Home Assistant 中发现 Xbox Series X 实体（请在 HA 设置 → 集成添加官方 Xbox 并设主机为睡眠模式）' };
    }
    const act = String(action || 'status').toLowerCase();
    const targetRemote = remoteEnt ? remoteEnt.entity_id : '';
    const targetMedia = mediaEnt ? mediaEnt.entity_id : '';
    const hdmiScript = states.find((s) => /^script\./.test(s.entity_id) && /xbox.*hdmi|hdmi.*xbox|game.*xbox/i.test(s.entity_id));

    if (act === 'on' || act === 'wake' || act === '开') {
      if (targetRemote) await callService('remote', 'turn_on', { entity_id: targetRemote });
      else await callService('media_player', 'turn_on', { entity_id: targetMedia });
      if (hdmiScript) { try { await callService('script', 'turn_on', { entity_id: hdmiScript.entity_id }); } catch {} }
      return {
        ok: true,
        text: `🎮 已远程唤醒 Xbox Series X！${hdmiScript ? '（并已联动 SwitchBot 切换显示器 HDMI 输入源）' : ''}`,
      };
    }
    if (act === 'off' || act === 'sleep' || act === '关') {
      if (targetRemote) await callService('remote', 'turn_off', { entity_id: targetRemote });
      else await callService('media_player', 'turn_off', { entity_id: targetMedia });
      return { ok: true, text: '🎮 已远程关闭 Xbox Series X（进入睡眠待机）。' };
    }
    if (act === 'launch' && gameId && targetMedia) {
      await callService('media_player', 'play_media', { entity_id: targetMedia, media_content_id: gameId, media_content_type: 'app' });
      return { ok: true, text: `🎮 已向 Xbox Series X 发送启动指令：${gameId}` };
    }
    const stText = mediaEnt ? mediaEnt.state : (remoteEnt ? remoteEnt.state : 'unknown');
    const appTitle = mediaEnt && mediaEnt.attributes && (mediaEnt.attributes.media_title || mediaEnt.attributes.app_name || '');
    return {
      ok: true,
      text: `🎮 Xbox Series X 状态：${stText}${appTitle ? `\n• 当前运行：${appTitle}` : ''}\n• 快捷指令：/xbox_on 开机 ｜ /xbox_off 关机`,
      buttons: [[
        { text: '🟢 远程开机', callback_data: 'ha:xbox:on' },
        { text: '🔴 远程关机', callback_data: 'ha:xbox:off' },
      ]],
    };
  }

  /**
   * 感知 Nintendo Switch 2 (NS2) 状态：
   *   - 通过书房底座 Tapo P110M 计量插座功率（>= 8W 判定底座游玩中）
   */
  async function controlNs2() {
    if (!resolveConn().configured) return { ok: false, error: '尚未配置 Home Assistant' };
    const states = await getStates();
    const powerEnt = states.find((s) => /^sensor\./.test(s.entity_id) && /(switch2|ns2)/i.test(s.entity_id + ' ' + ((s.attributes && s.attributes.friendly_name) || '')) && /(power|watt|功率)/i.test(s.entity_id + ' ' + ((s.attributes && s.attributes.device_class) || '')));

    const watt = powerEnt ? Number(powerEnt.state) : NaN;
    const playing = Number.isFinite(watt) && watt >= 8;
    const statusLine = Number.isFinite(watt)
      ? `${playing ? '🔥 底座游玩中' : '💤 休眠/待机中'}（插座功耗 ${watt.toFixed(1)}W）`
      : '⚪ 未绑定底座计量插座';
    return {
      ok: true,
      text: `🕹️ Nintendo Switch 2 状态：\n• 底座状态：${statusLine}`,
    };
  }

  /**
   * 读取 Home Assistant 原生 IPP 集成暴露的 Epson EW-056A 打印机状态与四色墨盒余量
   */
  async function readPrinterInkFromHa() {
    if (!resolveConn().configured) return { ok: false, error: 'ha-not-configured' };
    const states = await getStates();
    const printerEnt = states.find((s) => /^sensor\./.test(s.entity_id) && /(epson|ew_?056)/i.test(s.entity_id) && !/ink|cyan|magenta|yellow|black/i.test(s.entity_id));
    const inkEnts = states.filter((s) => /^sensor\./.test(s.entity_id) && /(epson|ew_?056|printer)/i.test(s.entity_id) && /(ink|black|cyan|magenta|yellow|墨|インク)/i.test(s.entity_id + ' ' + ((s.attributes && s.attributes.friendly_name) || '')));
    const inks = inkEnts.map((e) => ({
      key: e.entity_id,
      name: (e.attributes && e.attributes.friendly_name) || e.entity_id.replace(/^sensor\./, ''),
      level: Number(e.state),
    })).filter((x) => Number.isFinite(x.level));
    return {
      ok: true,
      status: printerEnt ? String(printerEnt.state || 'unknown') : (inks.length ? 'online' : 'not-found'),
      inks,
    };
  }

  /**
   * 室内空气体感主动巡检：CO2 超标提醒（>= 1050 ppm）
   */
  async function runSafetyAndComfortAudit() {
    if (!resolveConn().configured) return { highCo2: [] };
    const states = await getStates();
    const highCo2 = [];

    // SwitchBot CO2 传感器检测 (>= 1050 ppm)
    const co2Sensors = states.filter((s) => /^sensor\./.test(s.entity_id) && (
      (s.attributes && s.attributes.device_class === 'carbon_dioxide')
      || /co2|二氧化碳/i.test(s.entity_id + ' ' + ((s.attributes && s.attributes.friendly_name) || ''))
    ));
    for (const cs of co2Sensors) {
      const ppm = Number(cs.state);
      if (Number.isFinite(ppm) && ppm >= 1050) {
        highCo2.push({
          entityId: cs.entity_id,
          name: (cs.attributes && cs.attributes.friendly_name) || '室内',
          ppm: Math.round(ppm),
        });
      }
    }

    return { highCo2 };
  }

  /**
   * 地震速报应急全屋开灯：把 HA 内全部可调灯光实体瞬间拉满 100% 亮度
   */
  async function triggerEmergencyLightsOn() {
    if (!resolveConn().configured) return { ok: false, count: 0 };
    const states = await getStates();
    const lights = states.filter((s) => /^light\./.test(s.entity_id));
    let turnedOn = 0;
    for (const l of lights) {
      try {
        await callService('light', 'turn_on', { entity_id: l.entity_id, brightness_pct: 100 });
        turnedOn += 1;
      } catch {}
    }
    return { ok: true, count: turnedOn };
  }

  /**
   * 4 路 Tapo P110M 计量插座实时功耗 & 东京电力电费报表（洗衣机 / ASUS 台式机 / Xbox / NS2）
   */
  const washerTrack = { running: false, belowSince: 0 };
  const idlePcTrack = { idleSince: 0, lastAlertDay: '' };

  async function buildPowerCostReport(yenPerKwh = 31) {
    if (!resolveConn().configured) {
      return {
        ok: true,
        text: '⚡ 4 路 Tapo P110M 功耗电费看板\n• 尚未接入 Home Assistant（Mac mini 到货配好 Tapo 集成后自动展示：洗衣机 / ASUS 台式机 / Xbox Series X / NS2 实时功率与预估电费！）',
      };
    }
    const states = await getStates();
    const powerSensors = states.filter((s) => /^sensor\./.test(s.entity_id) && (
      (s.attributes && s.attributes.device_class === 'power')
      || /(tapo|p110|power|watt|功率|消费电力)/i.test(s.entity_id + ' ' + ((s.attributes && s.attributes.friendly_name) || ''))
    ) && /W|瓦/i.test(String((s.attributes && s.attributes.unit_of_measurement) || '')));

    const energySensors = states.filter((s) => /^sensor\./.test(s.entity_id) && (
      (s.attributes && s.attributes.device_class === 'energy')
      || /(today_energy|daily_energy|电量)/i.test(s.entity_id)
    ) && /kWh/i.test(String((s.attributes && s.attributes.unit_of_measurement) || '')));

    const lines = [`⚡ 4 路 Tapo 计量插座实时功耗与电费（按 ¥${yenPerKwh}/kWh）`];
    let totalW = 0;
    let totalTodayKwh = 0;
    if (!powerSensors.length) {
      lines.push('• 暂未发现 Tapo 功率传感器（请在 HA 接入 TP-Link Tapo 并分别命名为 洗衣机 / 台式机 / Xbox / NS2）');
    } else {
      for (const ps of powerSensors.slice(0, 8)) {
        const w = Number(ps.state);
        if (!Number.isFinite(w)) continue;
        totalW += w;
        const fname = (ps.attributes && ps.attributes.friendly_name) || ps.entity_id;
        const baseKey = ps.entity_id.replace(/_(current_consumption|power|watt).*$/i, '');
        const matchE = energySensors.find((e) => e.entity_id.startsWith(baseKey));
        const kwh = matchE ? Number(matchE.state) : NaN;
        if (Number.isFinite(kwh)) totalTodayKwh += kwh;
        const statusTag = w >= 15 ? '🔥 运行中' : (w >= 4 ? '🟡 待机/充电' : '💤 休眠');
        const costPart = Number.isFinite(kwh) ? ` ｜ 今日 ${kwh.toFixed(2)}kWh (≈¥${Math.round(kwh * yenPerKwh)})` : '';
        lines.push(`• ${fname}：${w.toFixed(1)}W ${statusTag}${costPart}`);
      }
      lines.push('━━━━━━━━━━━━━━');
      lines.push(`• 合计实时功率：${totalW.toFixed(1)}W${totalTodayKwh > 0 ? ` ｜ 今日合计 ${totalTodayKwh.toFixed(2)}kWh（约 ¥${Math.round(totalTodayKwh * yenPerKwh)}）` : ''}`);
    }
    return { ok: true, text: lines.join('\n'), totalW, totalTodayKwh };
  }

  /**
   * 监测洗衣机洗烘结束（Tapo P110M 功耗从 >15W 降至 <5W 满 3 分钟）& 台式机半夜空转提醒
   */
  async function checkTapoAutomations(nowMs = Date.now()) {
    if (!resolveConn().configured) return { washerDone: false, idlePcNight: false };
    const states = await getStates();
    let washerDone = false;
    let idlePcNight = false;

    const washerP = states.find((s) => /^sensor\./.test(s.entity_id) && /(washer|washing|laundry|洗衣机|洗濯機)/i.test(s.entity_id + ' ' + ((s.attributes && s.attributes.friendly_name) || '')) && /W/i.test(String((s.attributes && s.attributes.unit_of_measurement) || '')));
    if (washerP) {
      const w = Number(washerP.state);
      if (Number.isFinite(w)) {
        if (w >= 15) {
          washerTrack.running = true;
          washerTrack.belowSince = 0;
        } else if (washerTrack.running && w <= 5) {
          if (!washerTrack.belowSince) washerTrack.belowSince = nowMs;
          else if (nowMs - washerTrack.belowSince >= 3 * 60 * 1000) {
            washerTrack.running = false;
            washerTrack.belowSince = 0;
            washerDone = true;
          }
        }
      }
    }

    const pcP = states.find((s) => /^sensor\./.test(s.entity_id) && /(asus|desktop|pc|台式机)/i.test(s.entity_id + ' ' + ((s.attributes && s.attributes.friendly_name) || '')) && /W/i.test(String((s.attributes && s.attributes.unit_of_measurement) || '')));
    const hr = new Date(nowMs).getHours();
    const dayKey = new Date(nowMs).toISOString().slice(0, 10);
    if (pcP && hr >= 1 && hr <= 6) {
      const w = Number(pcP.state);
      if (Number.isFinite(w) && w >= 25 && w <= 95) {
        if (!idlePcTrack.idleSince) idlePcTrack.idleSince = nowMs;
        else if (nowMs - idlePcTrack.idleSince >= 60 * 60 * 1000 && idlePcTrack.lastAlertDay !== dayKey) {
          idlePcTrack.lastAlertDay = dayKey;
          idlePcNight = true;
        }
      } else {
        idlePcTrack.idleSince = 0;
      }
    } else {
      idlePcTrack.idleSince = 0;
    }

    return { washerDone, idlePcNight };
  }

  /**
   * 监测米家电动牙刷刷牙结束（通过小爱音箱 Play 增强版蓝牙 Mesh 网关上报至 HA）
   * - 首次轮询仅建立基线避免重启误报
   * - 检测到刷牙刚结束（状态回到 idle/off 或 last_brushing_time 更新）且距上次播报 >= 2 小时触发
   * - 同步读取全屋米家温湿度计平均湿度，供护理提醒动态补充保湿建议
   */
  const toothbrushTrack = { initialized: false, wasBrushing: false, lastStamp: '', lastTriggerAt: 0 };

  async function checkToothbrushFinished(nowMs = Date.now()) {
    if (!resolveConn().configured) return { triggered: false };
    const states = await getStates();
    const tbEnts = states.filter((s) => /(toothbrush|牙刷|歯ブラシ)/i.test(s.entity_id + ' ' + ((s.attributes && s.attributes.friendly_name) || '')));
    if (!tbEnts.length) return { triggered: false };

    const humVals = states
      .filter((s) => /^sensor\./.test(s.entity_id) && s.attributes && s.attributes.device_class === 'humidity')
      .map((s) => Number(s.state))
      .filter((n) => Number.isFinite(n) && n > 5 && n <= 100);
    const avgHumidity = humVals.length ? (humVals.reduce((a, b) => a + b, 0) / humVals.length) : null;

    const activeEnt = tbEnts.find((s) => /(brushing|working|running|on|刷牙中)/i.test(String(s.state || '')));
    const stampEnt = tbEnts.find((s) => /(last_brush|brush_time|brushing_end|score|event|刷牙)/i.test(s.entity_id) && s.state && !['unknown', 'unavailable', 'none'].includes(String(s.state).toLowerCase()));
    const curStamp = stampEnt ? `${stampEnt.entity_id}:${stampEnt.state}:${stampEnt.last_changed || ''}` : '';

    if (!toothbrushTrack.initialized) {
      toothbrushTrack.initialized = true;
      toothbrushTrack.wasBrushing = Boolean(activeEnt);
      toothbrushTrack.lastStamp = curStamp;
      return { triggered: false };
    }

    let finished = false;
    if (activeEnt) {
      toothbrushTrack.wasBrushing = true;
    } else if (toothbrushTrack.wasBrushing) {
      toothbrushTrack.wasBrushing = false;
      finished = true;
    }
    if (curStamp && curStamp !== toothbrushTrack.lastStamp) {
      toothbrushTrack.lastStamp = curStamp;
      if (!activeEnt) finished = true;
    }

    if (!finished) return { triggered: false };
    if (nowMs - toothbrushTrack.lastTriggerAt < 2 * 3600 * 1000) return { triggered: false };
    toothbrushTrack.lastTriggerAt = nowMs;
    const hr = new Date(nowMs).getHours();
    const period = (hr >= 5 && hr < 15) ? 'morning' : 'evening';
    return { triggered: true, period, humidity: avgHumidity };
  }

  return {
    isConfigured: () => resolveConn().configured,
    getStates,
    callService,
    toggleOrSet,
    controlClimate,
    controlVacuum,
    controlXbox,
    controlNs2,
    readPrinterInkFromHa,
    runSafetyAndComfortAudit,
    triggerEmergencyLightsOn,
    buildPowerCostReport,
    checkTapoAutomations,
    checkToothbrushFinished,
    buildDashboard,
    buildChatContext,
  };
}

module.exports = { createSmartHomeClient };
