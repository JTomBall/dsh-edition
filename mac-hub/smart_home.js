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
   * 地震速报应急全屋开灯：把 HA 内全部可调灯光实体（含 3 处 E26 Tapo L535E）拉满 100%，
   * 并联动触发三屋 Abitelax 红外吸顶灯幂等全灯脚本（如已配置）。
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
    const irAllOn = states.find((s) => s.entity_id === 'script.abitelax_all_full_on');
    if (irAllOn) {
      try {
        await callService('script', 'turn_on', { entity_id: irAllOn.entity_id });
        turnedOn += 3;
      } catch {}
    }
    return { ok: true, count: turnedOn };
  }

  /**
   * 6 路 Tapo P110M 计量插座实时功耗 & 东京电力电费报表
   * （TCL 洗衣机 / ASUS 台式机 / 脱衣室小循环扇 / Nitori 小太阳 / 山善微波烤箱 / Kaitou 工业扇或 NS2）
   */
  const washerTrack = { running: false, belowSince: 0 };
  const idlePcTrack = { idleSince: 0, lastAlertDay: '' };

  async function buildPowerCostReport(yenPerKwh = 31) {
    if (!resolveConn().configured) {
      return {
        ok: true,
        text: '⚡ 6 路 Tapo P110M 功耗电费看板\n• 尚未接入 Home Assistant（Mac mini 到货配好 Tapo 集成后自动展示：洗衣机 / ASUS 台式机 / 脱衣室小循环扇 / Nitori 小太阳 / 山善微波烤箱 / 工业扇或 NS2 的实时功率与预估电费！）',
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

    const lines = [`⚡ 6 路 Tapo P110M 计量插座实时功耗与电费（按 ¥${yenPerKwh}/kWh）`];
    let totalW = 0;
    let totalTodayKwh = 0;
    if (!powerSensors.length) {
      lines.push('• 暂未发现 Tapo 功率传感器（请在 HA 接入 TP-Link Tapo 并分别命名为 洗衣机 / 台式机 / 小循环扇 / 小太阳 / 微波烤箱 / 工业扇）');
    } else {
      for (const ps of powerSensors.slice(0, 10)) {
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
   * 监测洗衣机洗烘结束（Tapo P110M 功耗从 >15W 降至 <5W 满 3 分钟）、台式机半夜空转提醒
   * 以及 401 室 40A（4,000W）高负载预警（洗衣机烘干 >=680W + 台式机高载 >=400W + 空调开启）
   */
  const overloadTrack = { lastAlertAt: 0 };

  function classifyWasherStage(w) {
    if (!Number.isFinite(w) || w < 5) return { stage: 'idle', label: '待机/关闭', danger: false };
    if (w >= 680) return { stage: 'drying', label: '烘干中（~800W）', danger: true };
    if (w >= 400) return { stage: 'spin_or_hot', label: '脱水/温水洗（~550-650W）', danger: true };
    return { stage: 'washing', label: '普通洗涤中（~90W）', danger: false };
  }

  async function checkTapoAutomations(nowMs = Date.now()) {
    if (!resolveConn().configured) return { washerDone: false, idlePcNight: false, overloadWarning: null };
    const states = await getStates();
    let washerDone = false;
    let idlePcNight = false;
    let overloadWarning = null;

    const washerP = states.find((s) => /^sensor\./.test(s.entity_id) && /(washer|washing|laundry|洗衣机|洗濯機)/i.test(s.entity_id + ' ' + ((s.attributes && s.attributes.friendly_name) || '')) && /W/i.test(String((s.attributes && s.attributes.unit_of_measurement) || '')));
    const washerW = washerP ? Number(washerP.state) : NaN;
    if (washerP && Number.isFinite(washerW)) {
      if (washerW >= 15) {
        washerTrack.running = true;
        washerTrack.belowSince = 0;
      } else if (washerTrack.running && washerW <= 5) {
        if (!washerTrack.belowSince) washerTrack.belowSince = nowMs;
        else if (nowMs - washerTrack.belowSince >= 3 * 60 * 1000) {
          washerTrack.running = false;
          washerTrack.belowSince = 0;
          washerDone = true;
        }
      }
    }

    const pcP = states.find((s) => /^sensor\./.test(s.entity_id) && /(asus|desktop|pc|台式机)/i.test(s.entity_id + ' ' + ((s.attributes && s.attributes.friendly_name) || '')) && /W/i.test(String((s.attributes && s.attributes.unit_of_measurement) || '')));
    const pcW = pcP ? Number(pcP.state) : NaN;
    const hr = new Date(nowMs).getHours();
    const dayKey = new Date(nowMs).toISOString().slice(0, 10);
    if (pcP && hr >= 1 && hr <= 6) {
      if (Number.isFinite(pcW) && pcW >= 25 && pcW <= 95) {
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

    // 40A 总闸防跳闸预警：洗衣机烘干(>=680W) + 台式机高载(>=400W) + 空调运行中
    const activeClimates = states.filter((s) => domainOf(s.entity_id) === 'climate' && !['off', 'unavailable', 'unknown', 'fan_only'].includes(String(s.state || '').toLowerCase()));
    if (Number.isFinite(washerW) && washerW >= 680 && Number.isFinite(pcW) && pcW >= 400 && activeClimates.length > 0) {
      if (nowMs - overloadTrack.lastAlertAt >= 45 * 60 * 1000) {
        overloadTrack.lastAlertAt = nowMs;
        const estW = Math.round(washerW + pcW + 1200 + 200);
        overloadWarning = {
          washerW: Math.round(washerW),
          pcW: Math.round(pcW),
          estAmp: Number((estW / 100).toFixed(1)),
          climates: activeClimates.map((c) => friendlyName(c)),
        };
      }
    }

    return { washerDone, idlePcNight, overloadWarning };
  }

  /**
   * 401 室「吹头发动态算载护闸模式（/hair）」：
   * - 针对国行徕芬（~1600W，经 3000W 变压器在 100V 侧约吃 17A）保护日本 100V/40A 总闸与 20A 分路：
   *   1. 先实时汇总全屋负载（TCL 洗衣机 + ASUS 台式机 + 山善微波烤箱 + Nitori 小太阳 + 小米 IH 电饭煲 + 客厅东芝 RAS-C405RT 空调估算 + 徕芬 17A + 基础常驻 2A）；
   *   2. 仅当预计总电流 >= 36A（留 4A 安全余量）时才按优先级切载：① 先切 Nitori 小太阳，重算；② 仍 >= 36A 时再暂停客厅空调，保留原模式与设定温度；
   *   3. 严禁硬断洗衣机/台式机/微波烤箱电源；洗衣机高载（>=400W）或微波烤箱运行中（>=600W）直接红灯拦截；
   *   4. 倒计时结束（默认 12 分钟）或手动 /hair_done 自动恢复已暂停的空调与小太阳。
   */
  const hairGuard = {
    active: false,
    startedAt: 0,
    expiresAt: 0,
    durationMin: 12,
    pausedClimates: [],
    pausedSwitches: [],
    timer: null,
  };

  function estimateClimateWatts(c) {
    const st = String((c && c.state) || '').toLowerCase();
    if (['off', 'unavailable', 'unknown', 'fan_only'].includes(st)) return 0;
    if (st === 'heat') return 1500; // 東芝 RAS-C405RT(W) 制热额定 14.79A / 低温峰值 ~16A
    if (st === 'cool') return 1320; // 制冷额定 13.13A
    if (st === 'dry') return 900;
    return 1350; // auto / heat_cool 保守估算
  }

  function getHairGuardStatus() {
    const now = Date.now();
    const remainSec = hairGuard.active ? Math.max(0, Math.round((hairGuard.expiresAt - now) / 1000)) : 0;
    return {
      active: hairGuard.active,
      startedAt: hairGuard.startedAt,
      expiresAt: hairGuard.expiresAt,
      remainMin: Math.ceil(remainSec / 60),
      remainSec,
      pausedClimates: hairGuard.pausedClimates.map((c) => ({ ...c })),
      pausedSwitches: hairGuard.pausedSwitches.map((s) => ({ ...s })),
    };
  }

  async function restoreHairDryerGuard(opts = {}) {
    const reason = String(opts.reason || 'manual');
    if (hairGuard.timer) {
      clearTimeout(hairGuard.timer);
      hairGuard.timer = null;
    }
    const savedClimates = hairGuard.pausedClimates.slice();
    const savedSwitches = hairGuard.pausedSwitches.slice();
    const wasActive = hairGuard.active;
    hairGuard.active = false;
    hairGuard.startedAt = 0;
    hairGuard.expiresAt = 0;
    hairGuard.pausedClimates = [];
    hairGuard.pausedSwitches = [];

    if (!wasActive && !savedClimates.length && !savedSwitches.length) {
      return {
        ok: true,
        restored: [],
        text: '💨 当前没有正在运行的吹发护闸任务哦～',
        speech: '当前没有正在运行的吹头发护闸模式哦。',
      };
    }

    const restored = [];
    const failed = [];
    if (resolveConn().configured) {
      for (const sw of savedSwitches) {
        try {
          await callService('switch', 'turn_on', { entity_id: sw.entity_id });
          restored.push(sw.name);
        } catch (e) {
          failed.push(`${sw.name}（${(e && e.message) || '恢复失败'}）`);
        }
      }
      for (const c of savedClimates) {
        try {
          if (c.prevMode && c.prevMode !== 'off') {
            await callService('climate', 'set_hvac_mode', { entity_id: c.entity_id, hvac_mode: c.prevMode });
          } else {
            await callService('climate', 'turn_on', { entity_id: c.entity_id });
          }
          if (Number.isFinite(c.prevTemp)) {
            await callService('climate', 'set_temperature', { entity_id: c.entity_id, temperature: c.prevTemp });
          }
          restored.push(`${c.name}（${c.prevMode || '恢复'}${Number.isFinite(c.prevTemp) ? ` ${c.prevTemp}°C` : ''}）`);
        } catch (e) {
          failed.push(`${c.name}（${(e && e.message) || '恢复失败'}）`);
        }
      }
    }

    const reasonTag = reason === 'timeout' ? '⏱️ 护闸倒计时结束，' : '✅ 吹完头发啦！';
    const detail = restored.length
      ? `已自动恢复：${restored.join('、')}`
      : ((savedClimates.length || savedSwitches.length) ? '（未连接 HA，未能自动恢复设备）' : '本次无需切载，无需恢复');
    const failLine = failed.length ? `\n⚠️ 恢复异常：${failed.join('、')}` : '';
    return {
      ok: true,
      restored,
      failed,
      text: `${reasonTag}${detail}${failLine}`,
      speech: restored.length
        ? `吹头发护闸结束啦，已经帮你自动恢复${[...savedSwitches, ...savedClimates].map((x) => x.name).join('和')}啦。`
        : '吹头发护闸模式已结束。',
    };
  }

  async function startHairDryerGuard(opts = {}) {
    const durationMin = Math.max(3, Math.min(30, Math.round(Number(opts.durationMin) || 12)));
    const onAutoRestore = typeof opts.onAutoRestore === 'function' ? opts.onAutoRestore : null;
    const SAFE_CEILING_AMP = 36.0;

    if (!resolveConn().configured) {
      return {
        ok: true,
        configured: false,
        safeToBlow: true,
        text: [
          '💨 吹头发动态算载护闸模式（401室 40A 防跳闸）',
          '• Home Assistant 尚未配置，Mac mini 到货接入 HA 后将自动执行：',
          '  1) 先实时汇总 6 路 Tapo P110M + 东芝 RAS-C405RT 空调 + 小米电饭煲 + 徕芬 17A 负载',
          '  2) 预计 <36A 直接绿灯放行不乱关空调；≥36A 时按序先切小太阳、仍超再暂关空调并在 12 分钟后自动恢复',
          '  3) 洗衣机烘干/脱水或微波烤箱运行中直接红灯拦截，绝不硬断电',
        ].join('\n'),
        speech: '吹头发动态算载护闸模式已就绪，等接入家庭中枢后就能先算电流再按需切载啦。',
      };
    }

    const states = await getStates();
    const findPowerW = (re) => {
      const ent = states.find((s) => /^sensor\./.test(s.entity_id) && re.test(s.entity_id + ' ' + ((s.attributes && s.attributes.friendly_name) || '')) && /W/i.test(String((s.attributes && s.attributes.unit_of_measurement) || '')));
      return { ent, w: ent && Number.isFinite(Number(ent.state)) ? Number(ent.state) : 0 };
    };

    // 1. 读取 401 各路真实实时功耗
    const { ent: washerP, w: washerW } = findPowerW(/(washer|washing|laundry|洗衣机|洗濯機)/i);
    const washerInfo = classifyWasherStage(washerW);
    const { ent: pcP, w: pcW } = findPowerW(/(asus|desktop|pc|台式机)/i);
    const { ent: ovenP, w: ovenW } = findPowerW(/(oven|microwave|yamazen|微波|烤箱|レンジ)/i);
    const { ent: heaterP, w: heaterPowerW } = findPowerW(/(heater|nitori.*heater|小太阳|ヒーター|ストーブ)/i);
    const heaterSw = states.find((s) => /^switch\./.test(s.entity_id) && /(heater|小太阳|ヒーター|ストーブ)/i.test(s.entity_id + ' ' + ((s.attributes && s.attributes.friendly_name) || '')));
    let heaterW = heaterPowerW > 0 ? heaterPowerW : (heaterSw && heaterSw.state === 'on' ? 600 : 0);

    // 2. 小米 IH 电饭煲 3L（1,130W 猛火煮饭中）
    const cookerEnt = states.find((s) => /(rice_?cooker|cooker|炊飯|电饭煲)/i.test(s.entity_id + ' ' + ((s.attributes && s.attributes.friendly_name) || '')));
    const cookerState = cookerEnt ? String(cookerEnt.state || '').toLowerCase() : '';
    const riceCooking = Boolean(cookerEnt && /(cooking|working|running|boil|heating|煮饭|炊飯)/i.test(cookerState) && !/warm|idle|off|standby|保温|待机/i.test(cookerState));
    const cookerW = riceCooking ? 1130 : 0;

    // 3. 客厅空调東芝 RAS-C405RT(W) 运行估算（严禁插 15A 计量插座，按运行模式估算）
    const climates = states.filter((s) => domainOf(s.entity_id) === 'climate');
    const activeClimates = climates.filter((c) => estimateClimateWatts(c) > 0);
    let acEstW = activeClimates.reduce((sum, c) => sum + estimateClimateWatts(c), 0);

    // 4. 先计算预计总负载（国行徕芬经 3000W 变压器 ~1,700W + 冰箱/光猫/Mac mini 常驻 ~200W）
    const laifenW = 1700;
    const baseIdleW = 200;
    const calcTotalW = () => Math.round(baseIdleW + washerW + pcW + ovenW + cookerW + heaterW + acEstW + laifenW);
    const initialAmp = Number((calcTotalW() / 100).toFixed(1));

    const newlyPausedHeaters = [];
    const newlyPausedClimates = [];

    // 5. 仅在预计 >= 36A 时分级切载：优先切 Nitori 小太阳，仍超再暂停客厅空调
    if (calcTotalW() / 100 >= SAFE_CEILING_AMP && heaterSw && heaterSw.state === 'on') {
      try {
        await callService('switch', 'turn_off', { entity_id: heaterSw.entity_id });
        const snap = { entity_id: heaterSw.entity_id, name: friendlyName(heaterSw) };
        if (!hairGuard.pausedSwitches.some((x) => x.entity_id === snap.entity_id)) {
          hairGuard.pausedSwitches.push(snap);
        }
        newlyPausedHeaters.push(`${snap.name}（腾出 ~${(heaterW / 100).toFixed(1)}A）`);
        heaterW = 0;
      } catch (e) {
        log(`hairGuard pause heater err (${heaterSw.entity_id}): ${(e && e.message) || e}`);
      }
    }

    if (calcTotalW() / 100 >= SAFE_CEILING_AMP && activeClimates.length > 0) {
      for (const c of activeClimates) {
        if (calcTotalW() / 100 < SAFE_CEILING_AMP) break;
        const st = String(c.state || '').toLowerCase();
        const estW = estimateClimateWatts(c);
        const alreadySaved = hairGuard.pausedClimates.some((x) => x.entity_id === c.entity_id);
        const a = c.attributes || {};
        const snap = {
          entity_id: c.entity_id,
          name: friendlyName(c),
          prevMode: st,
          prevTemp: Number.isFinite(Number(a.temperature)) ? Number(a.temperature) : null,
        };
        try {
          await callService('climate', 'turn_off', { entity_id: c.entity_id });
          if (!alreadySaved) hairGuard.pausedClimates.push(snap);
          newlyPausedClimates.push(`${snap.name}（原 ${snap.prevMode}${snap.prevTemp != null ? ` ${snap.prevTemp}°C` : ''}，腾出 ~${(estW / 100).toFixed(1)}A）`);
          acEstW = Math.max(0, acEstW - estW);
        } catch (e) {
          log(`hairGuard pause climate err (${c.entity_id}): ${(e && e.message) || e}`);
        }
      }
    }

    // 6. 仅当有设备被暂停或护闸已激活时维护自动恢复倒计时
    const now = Date.now();
    const hasPausedAnything = hairGuard.pausedClimates.length > 0 || hairGuard.pausedSwitches.length > 0;
    if (hasPausedAnything || hairGuard.active) {
      hairGuard.active = true;
      hairGuard.startedAt = hairGuard.startedAt || now;
      hairGuard.durationMin = durationMin;
      hairGuard.expiresAt = now + durationMin * 60 * 1000;
      if (hairGuard.timer) clearTimeout(hairGuard.timer);
      hairGuard.timer = setTimeout(async () => {
        try {
          const res = await restoreHairDryerGuard({ reason: 'timeout' });
          if (onAutoRestore) await onAutoRestore(res);
        } catch (e) {
          log('hairGuard auto-restore err: ' + ((e && e.message) || e));
        }
      }, durationMin * 60 * 1000);
      if (hairGuard.timer.unref) hairGuard.timer.unref();
    }

    const totalW = calcTotalW();
    const estAmp = Number((totalW / 100).toFixed(1));
    const ovenHot = ovenW >= 600;

    let verdict = '';
    let speech = '';
    let safeToBlow = true;
    if (washerInfo.danger) {
      safeToBlow = false;
      verdict = `🚨 暂缓开吹风机！洗衣机当前「${washerInfo.label}」（${Math.round(washerW)}W），洗漱间 20A 分路易跳闸！请先手动按洗衣机暂停再吹（切勿硬断插座电源）。`;
      speech = `注意哦，洗衣机正在${washerInfo.stage === 'drying' ? '烘干' : '高功率运转'}，先去按一下洗衣机暂停再开吹风机，别直接断电哦。`;
    } else if (ovenHot) {
      safeToBlow = false;
      verdict = `🚨 暂缓开吹风机！山善微波烤箱正在高功率加热（${Math.round(ovenW)}W），预计总负载 ${estAmp}A / 40A，等加热完再开吹风机！`;
      speech = `微波烤箱正在加热中，等叮一声结束再开吹风机哦，不然容易撞总闸。`;
    } else if (estAmp >= SAFE_CEILING_AMP) {
      safeToBlow = false;
      verdict = `⚠️ 总负载仍逼近上限（预计 ${estAmp}A / 40A）！吹发这几分钟请勿同时开微波炉/烤箱/小太阳。`;
      speech = `已经帮你切了可调负载，但现在全屋电流还是偏高，吹头发这几分钟千万别再开大功率电器哦。`;
    } else {
      safeToBlow = true;
      const cutSummary = [...newlyPausedHeaters, ...newlyPausedClimates];
      verdict = cutSummary.length
        ? `✅ 算载护闸放行！原预计 ${initialAmp}A → 切载后预计 **${estAmp}A / 40A**，放心开徕芬吹头发吧～`
        : `✅ 免切载直接绿灯！实时核算总负载仅 **${estAmp}A / 40A**（未达 36A 线），空调与暖气照常运行不用关～`;
      speech = cutSummary.length
        ? `刚刚算了下总电流会超三十六安，已经帮你先关掉${[...hairGuard.pausedSwitches, ...hairGuard.pausedClimates].map((x) => x.name).join('和')}，现在总负载约${Math.round(estAmp)}安，放心吹头发吧，${durationMin}分钟后自动恢复。`
        : `刚刚算过全屋实时电流，加上吹风机也才约${Math.round(estAmp)}安，没超安全线，空调都不用关，直接放心吹头发吧。`;
    }

    const cutLines = [];
    if (newlyPausedHeaters.length) cutLines.push(`• 🔥 优先切载：已暂停 ${newlyPausedHeaters.join('、')}（${durationMin} 分钟后自动恢复）`);
    if (newlyPausedClimates.length) cutLines.push(`• ❄️ 空调护闸：已暂停 ${newlyPausedClimates.join('、')}（${durationMin} 分钟后自动恢复）`);
    if (!cutLines.length) {
      cutLines.push(activeClimates.length
        ? `• ❄️ 空调状态：保留运行中（估算 ~${(acEstW / 100).toFixed(1)}A，未触发切载）`
        : '• ❄️ 空调状态：当前未开启制热/制冷');
    }

    const lines = [
      `💨 401 室吹头发动态算载护闸（阈值 36A / 总闸 40A）`,
      verdict,
      '━━━━━━━━━━━━━━',
      ...cutLines,
      `• 🧺 TCL 洗衣机：${washerP ? `${Math.round(washerW)}W（${washerInfo.label}）` : '未读取到传感器'}`,
      `• 🖥️ ASUS 台式机：${pcP ? `${Math.round(pcW)}W` : '未读取到传感器'}`,
      `• 🍲 山善微波烤箱：${ovenP ? `${Math.round(ovenW)}W` : '未读取到/空闲'}`,
      `• 🔥 Nitori 小太阳：${heaterP ? `${Math.round(heaterPowerW)}W` : (heaterSw ? heaterSw.state : '未接入/空闲')}`,
      `• 🍚 小米 IH 电饭煲：${cookerEnt ? (riceCooking ? '🔥 猛火煮饭中（~1130W）' : `安全（${cookerEnt.state}）`) : '未接入/空闲'}`,
      `• 💨 徕芬估算：~${laifenW}W + 常驻 ${baseIdleW}W ｜ 核定合计约 ${estAmp}A / 40A`,
    ];

    return {
      ok: true,
      configured: true,
      safeToBlow,
      estAmp,
      initialAmp,
      totalW,
      pausedClimates: hairGuard.pausedClimates.map((c) => ({ ...c })),
      pausedSwitches: hairGuard.pausedSwitches.map((s) => ({ ...s })),
      text: lines.join('\n'),
      speech,
    };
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
    startHairDryerGuard,
    restoreHairDryerGuard,
    getHairGuardStatus,
    buildDashboard,
    buildChatContext,
  };
}

module.exports = { createSmartHomeClient };
