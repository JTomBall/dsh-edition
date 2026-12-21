/* ===========================================================================
 * 大肥鱼桌宠 —— Telegram Bot 增强指令与智能上下文模块
 * ---------------------------------------------------------------------------
 * 统一封装以下远程能力（由主进程注入各服务依赖，按版本能力自动启停）：
 *   1. /brief    每日综合简报（天气 / 今日日程与提醒 / 行情 / 二游日历 / 扩展项）
 *   2. /market   行情增强（强制破熔断刷新 / 单股临时查价 / 增删自选 / 取消静音 / 盘前盘后）
 *   3. /game     二游更新日历（近 14 天倒计时 / 按游戏筛选 / 一键刷新与加入提醒）
 *   4. /cal      /today 日程查询（iCloud + ICS + Outlook + 本地提醒合并）与 /cal add 写入
 *   5. /route    通用出行路线规划（默认 Google Maps + 出发/到达反推 !8j 精确时间戳 + 一键写日历）
 *   6. /weather  实时天气与未来 3 天预报（支持任意城市）
 *   7. /search   联网实时速查
 *   8. /sleep    电脑睡眠 + 高危电源命令（/shutdown /reboot /logoff /sleep）20 秒内联二次确认
 *   9. /uac      主动查询当前 UAC 授权等待状态
 *  10. /notify   远程查看与切换推送总开关 / 仅离席模式 / 语音开关
 *  11. /logs     查看最近运行日志（严格脱敏）
 *  12. Telegram /chat 同步桌面端智能上下文（天气 / 日历写协议 / 路线规划协议 / 二游 / 联网）
 * =========================================================================== */
'use strict';

const fs = require('fs');
const crypto = require('crypto');

const GAME_CAL_QUERY_RE = /(?:蔚蓝档案|ブルーアーカイブ|ブルアカ|blue\s*archive|原神|崩铁|星铁|星穹铁道|绝区零|鸣潮|崩坏3|崩3|明日方舟|终末地|少前2|重返未来|1999|nikke|妮姬|星布谷地|异环|蓝色星原|旅谣|二游|游戏日历).*(?:维护|更新|停服|开服|卡池|版本|活动|前瞻|总力战|大决战|合同火力|深渊|日历|メンテ|アプデ|ガチャ)|(?:维护|更新|停服|开服|卡池|前瞻|总力战|大决战|メンテ).*(?:蔚蓝档案|ブルーアーカイブ|ブルアカ|blue\s*archive|原神|崩铁|星铁|绝区零|鸣潮|崩坏3|方舟|终末地|少前2|1999|nikke|二游|日服|亚服|国服)/i;

const ROUTE_CHAT_CUE_RE = /(?:路线|导航|换乘|乗換|怎么走|怎么去|坐车|电车|公交|地铁|出发|到达|抵达|谷歌地图|google\s*map|高德|百度地图|苹果地图|apple\s*map|yahoo|直链)/i;

function pad2(n) {
  return String(n).padStart(2, '0');
}

function formatDateTimeShort(d) {
  if (!d || typeof d.getTime !== 'function' || !Number.isFinite(d.getTime())) return '';
  return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function formatHm(d) {
  if (!d || typeof d.getTime !== 'function' || !Number.isFinite(d.getTime())) return '';
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function formatYmd(d) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function parseFlexibleDateTime(raw, nowMs = Date.now()) {
  const s = String(raw || '').trim();
  if (!s) return null;
  const now = new Date(nowMs);
  let base = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
  let explicitDate = false;

  const ymd = s.match(/(\d{4})[-/年](\d{1,2})[-/月](\d{1,2})日?/);
  const md = !ymd ? s.match(/(\d{1,2})[-/月](\d{1,2})日?/) : null;
  if (ymd) {
    base = new Date(Number(ymd[1]), Number(ymd[2]) - 1, Number(ymd[3]), 0, 0, 0, 0);
    explicitDate = true;
  } else if (md) {
    base = new Date(now.getFullYear(), Number(md[1]) - 1, Number(md[2]), 0, 0, 0, 0);
    if (base.getTime() < nowMs - 12 * 3600 * 1000) {
      base = new Date(now.getFullYear() + 1, Number(md[1]) - 1, Number(md[2]), 0, 0, 0, 0);
    }
    explicitDate = true;
  } else if (/大后天/.test(s)) {
    base.setDate(base.getDate() + 3);
    explicitDate = true;
  } else if (/后天/.test(s)) {
    base.setDate(base.getDate() + 2);
    explicitDate = true;
  } else if (/明天|明日/.test(s)) {
    base.setDate(base.getDate() + 1);
    explicitDate = true;
  } else if (/今天|今日/.test(s)) {
    explicitDate = true;
  }

  let hh = null;
  let mm = 0;
  const hmColon = s.match(/(?:(凌晨|早上|上午|中午|下午|傍晚|晚上|今晚|明早|明晚)\s*)?(\d{1,2})\s*[:：]\s*(\d{2})/);
  const hmCn = !hmColon ? s.match(/(凌晨|早上|上午|中午|下午|傍晚|晚上|今晚|明早|明晚)?\s*(\d{1,2})\s*点(?:\s*(半|(\d{1,2})\s*分?))?/) : null;
  if (hmColon) {
    const period = hmColon[1] || '';
    hh = Number(hmColon[2]);
    mm = Number(hmColon[3]);
    if (/(下午|傍晚|晚上|今晚|明晚)/.test(period) && hh >= 1 && hh <= 11) hh += 12;
    if (/中午/.test(period) && hh >= 1 && hh <= 6) hh += 12;
  } else if (hmCn) {
    const period = hmCn[1] || '';
    hh = Number(hmCn[2]);
    mm = hmCn[3] === '半' ? 30 : (hmCn[4] ? Number(hmCn[4]) : 0);
    if (/(下午|傍晚|晚上|今晚|明晚)/.test(period) && hh >= 1 && hh <= 11) hh += 12;
    if (/中午/.test(period) && hh >= 1 && hh <= 6) hh += 12;
  }
  if (hh == null || hh < 0 || hh > 23 || mm < 0 || mm > 59) return null;

  const dt = new Date(base.getFullYear(), base.getMonth(), base.getDate(), hh, mm, 0, 0);
  if (!explicitDate && dt.getTime() < nowMs - 5 * 60 * 1000) {
    dt.setDate(dt.getDate() + 1);
  }
  return dt;
}

function parseRouteCommandArgs(argText, defaultProvider = 'google', nowMs = Date.now()) {
  let s = String(argText || '').trim();
  if (!s) return null;

  let provider = defaultProvider;
  const mapOpt = s.match(/(?:\s|^)(?:map|地图)\s*[=：:]\s*([a-zA-Z0-9_\u4e00-\u9fa5]+)/i);
  if (mapOpt) {
    provider = mapOpt[1];
    s = s.replace(mapOpt[0], ' ').trim();
  }

  let travelMode = 'transit';
  if (/(?:驾车|开车|自驾|driving)/i.test(s)) {
    travelMode = 'driving';
    s = s.replace(/(?:驾车|开车|自驾|driving)/gi, ' ').trim();
  } else if (/(?:步行|走路|walking)/i.test(s)) {
    travelMode = 'walking';
    s = s.replace(/(?:步行|走路|walking)/gi, ' ').trim();
  } else if (/(?:骑行|骑车|自行车|bicycling)/i.test(s)) {
    travelMode = 'bicycling';
    s = s.replace(/(?:骑行|骑车|自行车|bicycling)/gi, ' ').trim();
  }

  const timeMode = /(?:到达|抵达|前到|之前到|到着|まで|arrive)/i.test(s) ? 'arrive' : 'depart';
  const parsedTime = parseFlexibleDateTime(s, nowMs);

  // Strip time tokens from route string so origin/destination remain clean
  const stripped = s
    .replace(/\d{4}[-/年]\d{1,2}[-/月]\d{1,2}日?/g, ' ')
    .replace(/\d{1,2}[-/月]\d{1,2}日?/g, ' ')
    .replace(/(?:今天|今日|明天|明日|后天|大后天)/g, ' ')
    .replace(/(?:凌晨|早上|上午|中午|下午|傍晚|晚上|今晚|明早|明晚)?\s*\d{1,2}\s*[:：]\s*\d{2}/g, ' ')
    .replace(/(?:凌晨|早上|上午|中午|下午|傍晚|晚上|今晚|明早|明晚)?\s*\d{1,2}\s*点(?:\s*(?:半|\d{1,2}\s*分?))?/g, ' ')
    .replace(/(?:之前到|前到|到达|抵达|到着|出发|走|去|反推|电车|公交|地铁|换乘|乗換)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  let origin = '';
  let destination = '';
  const sepMatch = stripped.match(/^从?\s*(.+?)\s*(?:->|→|=>|至|到)\s*(.+)$/);
  if (sepMatch) {
    origin = sepMatch[1].trim();
    destination = sepMatch[2].trim();
  } else {
    const toks = stripped.split(/\s+/).filter(Boolean);
    if (toks.length >= 2) {
      origin = toks[0];
      destination = toks.slice(1).join(' ');
    }
  }
  if (!origin || !destination) return null;

  return {
    origin,
    destination,
    provider,
    travelMode,
    timeMode,
    time: parsedTime || new Date(nowMs),
    hasExplicitTime: Boolean(parsedTime),
  };
}

function redactLogLines(rawText, maxLines = 30) {
  const lines = String(rawText || '').split(/\r?\n/).filter(Boolean);
  const tail = lines.slice(-Math.max(5, Math.min(80, Number(maxLines) || 30)));
  return tail.map((line) => line
    .replace(/([a-zA-Z0-9_-]*?(?:token|secret|password|passwd|apikey|api_key|devicekey|auth)\s*[:=]\s*)([^\s,;'"&]+)/gi, '$1[REDACTED]')
    .replace(/(Bearer\s+)[A-Za-z0-9._-]+/gi, '$1[REDACTED]')
    .replace(/\b\d{8,12}:[A-Za-z0-9_-]{25,}\b/g, '[BOT_TOKEN_REDACTED]')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[EMAIL_REDACTED]')
  );
}

function createTelegramBotExt(deps = {}) {
  const {
    marketWatch = null,
    getGameCalendar = null,
    calendar = null,
    reminderCenter = null,
    routePlanner = null,
    weather = null,
    quickWebSearch = null,
    shouldWebSearch = null,
    formatWebSearchContext = null,
    aiService = null,
    uacWatcher = null,
    getLogFilePath = null,
    getDefaultMapProviderId = () => 'google',
    setDefaultMapProviderId = null,
    getTelegramChatTarget = () => 'chat',
    powerActions = {},
    executePowerAction = null,
    buildVoiceToggleMarkup = null,
    ensureKnownIcloudEvents = null,
    refreshTodayCache = null,
    extraBriefSection = null,
    log = () => {},
  } = deps;

  const pendingPowerTokens = new Map(); // token -> { action, chatId, expiresAt }
  const pendingRouteTokens = new Map(); // token -> { origin, destination, url, time, timeMode, providerName, timeLabel, expiresAt }
  const cachedGameSlots = new Map(); // chatId -> upcoming events array for quick remind

  function cleanExpiredTokens() {
    const now = Date.now();
    for (const [k, v] of pendingPowerTokens.entries()) {
      if (!v || v.expiresAt <= now) pendingPowerTokens.delete(k);
    }
    for (const [k, v] of pendingRouteTokens.entries()) {
      if (!v || v.expiresAt <= now) pendingRouteTokens.delete(k);
    }
  }

  function buildMarketReplyMarkup() {
    if (!marketWatch) return undefined;
    const snap = marketWatch.getSnapshot();
    const anyMuted = Array.isArray(snap.items) && snap.items.some((i) => i.mutedToday);
    const row = [{ text: '🔄 强制刷新全部', callback_data: 'mkt:refresh:ALL' }];
    if (anyMuted) {
      row.push({ text: '🔔 取消全部静音', callback_data: 'mkt:unmute:ALL' });
    }
    return { inline_keyboard: [row] };
  }

  async function buildMergedScheduleText(days = 7) {
    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
    const endRange = new Date(startOfToday.getTime() + days * 24 * 60 * 60 * 1000 - 1);
    const rows = [];

    if (calendar && typeof calendar.readRange === 'function') {
      try {
        const evs = await calendar.readRange(startOfToday, endRange);
        for (const e of (Array.isArray(evs) ? evs : [])) {
          const ts = Number.isFinite(e.startMs) ? e.startMs : Date.parse(String(e.start || '').replace(' ', 'T'));
          rows.push({
            ts: Number.isFinite(ts) ? ts : startOfToday.getTime(),
            timeLabel: String(e.start || '').slice(5, 16) || formatDateTimeShort(new Date(ts || Date.now())),
            title: String(e.subject || e.title || '未命名日程').trim(),
            tag: e.feedName ? `[${e.feedName}]` : '[日历]',
            url: e.url || '',
          });
        }
      } catch (err) {
        log('tg /cal readRange failed: ' + ((err && err.message) || err));
      }
    }

    if (reminderCenter && typeof reminderCenter.listUpcoming === 'function') {
      try {
        const rems = reminderCenter.listUpcoming();
        for (const r of rems) {
          if (r.at <= endRange.getTime()) {
            rows.push({
              ts: r.at,
              timeLabel: r.dateTimeText || formatDateTimeShort(new Date(r.at)),
              title: r.label,
              tag: r.urgent ? '[🔔强提醒]' : '[⏰提醒]',
              url: '',
            });
          }
        }
      } catch {}
    }

    rows.sort((a, b) => a.ts - b.ts);
    if (!rows.length) {
      return `未来 ${days} 天暂无日程或待办提醒～\n发 /cal add 明天 14:30 开会 可直接写入日历。`;
    }
    const todayKey = formatYmd(now);
    const tomorrow = new Date(startOfToday.getTime() + 86400000);
    const tomorrowKey = formatYmd(tomorrow);
    return rows.slice(0, 18).map((r) => {
      const d = new Date(r.ts);
      const ymd = formatYmd(d);
      const dayTag = ymd === todayKey ? '今天' : (ymd === tomorrowKey ? '明天' : `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`);
      const hm = formatHm(d);
      const linkLine = r.url ? `\n   🔗 ${r.url}` : '';
      return `• ${dayTag} ${hm} ${r.tag} ${r.title}${linkLine}`;
    }).join('\n');
  }

  async function buildGameSummaryForTelegram(chatId, queryArg = '') {
    const gc = typeof getGameCalendar === 'function' ? getGameCalendar() : null;
    if (!gc) {
      return {
        text: '🎮 当前尚未启用「二游更新日历」模块。\n请在桌面端「设置 → 云端功能模块」安装并开启后即可在 Telegram 使用 /game 哦～',
        replyMarkup: undefined,
      };
    }
    try {
      const brief = typeof gc.formatBriefForChat === 'function'
        ? await gc.formatBriefForChat(queryArg)
        : '';
      const snap = typeof gc.getSnapshot === 'function' ? gc.getSnapshot() : null;
      const now = new Date();
      const todayMs = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
      const maxMs = todayMs + 14 * 86400000;
      const upcoming = [];
      if (snap && Array.isArray(snap.events)) {
        for (const ev of snap.events) {
          const m = String(ev.date || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
          if (!m) continue;
          const dtMs = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime();
          if (dtMs >= todayMs && dtMs <= maxMs) {
            const diff = Math.round((dtMs - todayMs) / 86400000);
            upcoming.push({ ...ev, diffDays: diff, dtMs });
          }
        }
      }
      upcoming.sort((a, b) => a.dtMs - b.dtMs);
      cachedGameSlots.set(String(chatId), upcoming.slice(0, 6));

      const body = brief && brief.trim()
        ? brief.trim()
        : (upcoming.length
          ? upcoming.slice(0, 10).map((e) => {
            const dTag = e.diffDays === 0 ? '今天' : (e.diffDays === 1 ? '明天' : `${e.diffDays}天后`);
            return `• [${dTag} ${e.date.slice(5)}] ${e.gameName || e.gameId}${e.regionLabel ? `(${e.regionLabel})` : ''}：${e.title}`;
          }).join('\n')
          : '近 14 天暂无已开启二游的更新或卡池日程～');

      const buttons = [[{ text: '🔄 刷新二游日历', callback_data: 'gc:refresh' }]];
      if (upcoming.length) {
        const first = upcoming[0];
        buttons.push([{
          text: `⏰ 加入提醒：${String(first.gameName || '二游').slice(0, 8)} ${String(first.date || '').slice(5)}`,
          callback_data: 'gc:remind:0',
        }]);
      }
      return {
        text: '🎮 二游更新日历：\n' + body,
        replyMarkup: { inline_keyboard: buttons },
      };
    } catch (err) {
      return {
        text: '🎮 拉取二游日历失败：' + ((err && err.message) || '网络异常'),
        replyMarkup: { inline_keyboard: [[{ text: '🔄 重试刷新', callback_data: 'gc:refresh' }]] },
      };
    }
  }

  function buildNotifyPanel(notifier) {
    const cfg = notifier && notifier.config ? notifier.config : {};
    const tg = cfg.telegram || {};
    const enabled = cfg.enabled !== false;
    const awayOnly = cfg.onlyWhenAway === true;
    const voiceOn = tg.sendVoice !== false;
    const text = `🔔 移动端推送当前设置：\n`
      + `• 总开关：${enabled ? '✅ 已开启' : '⛔ 已暂停'}\n`
      + `• 触发时机：${awayOnly ? '🚶 仅离席时推送' : '🌐 随时推送（在电脑前也推）'}\n`
      + `• /chat 外部语音朗读：${voiceOn ? '🔊 已开启' : '🔇 已关闭'}\n\n`
      + `快捷命令：/notify on | off | away | always`;
    const replyMarkup = {
      inline_keyboard: [
        [
          { text: enabled ? '⛔ 暂停全部推送' : '✅ 开启全部推送', callback_data: 'ntf:toggle' },
          { text: awayOnly ? '🌐 改为随时推送' : '🚶 改为仅离席推', callback_data: 'ntf:away' },
        ],
        [
          { text: voiceOn ? '🔇 关闭 /chat 语音' : '🔊 开启 /chat 语音', callback_data: 'ntf:voice' },
        ],
      ],
    };
    return { text, replyMarkup };
  }

  async function handleCommand({ chatId, text, voice, notifier }) {
    cleanExpiredTokens();

    // 0. 语音消息友好提示（避免静默丢弃）
    if (voice && !String(text || '').trim()) {
      await notifier.sendTelegramMessage(
        '🎙️ 收到你的语音条啦～目前 Telegram 语音消息暂不支持自动转文字，直接打字发给我，或输入 /help 查看全部快捷指令哦！',
        { chatId }
      );
      return true;
    }

    const trimmed = String(text || '').trim();
    if (!trimmed) return false;
    const isWorkMode = getTelegramChatTarget() === 'work';

    // 1. /market 增强（查全自选 / 查单只 / add / del / unmute）
    if (marketWatch && /^\/market(@\w+)?(?:\s+([\s\S]+))?$/i.test(trimmed)) {
      const m = trimmed.match(/^\/market(@\w+)?(?:\s+([\s\S]+))?$/i);
      const arg = String((m && m[2]) || '').trim();
      try {
        if (!arg || /^refresh|刷新$/i.test(arg)) {
          await marketWatch.refreshAll({ emitAlerts: false, forceFresh: true });
          const brief = marketWatch.formatBriefText();
          await notifier.sendTelegramMessage('📊 当前自选行情（已强制刷新）：\n' + brief, {
            chatId,
            replyMarkup: buildMarketReplyMarkup(),
          });
          return true;
        }
        const addM = arg.match(/^add\s+(\S+)(?:\s+(.+))?$/i);
        if (addM) {
          const res = await marketWatch.addSymbol(addM[1], addM[2] || '');
          if (!res.ok) {
            await notifier.sendTelegramMessage('⚠️ 添加自选失败：' + (res.error || '未知错误'), { chatId });
          } else {
            const summary = marketWatch.formatSingleQuote({ ok: true, name: res.item.name, quote: res.quote });
            await notifier.sendTelegramMessage(
              `✅ ${res.existed ? '已更新' : '已加入'}自选列表：\n` + summary,
              { chatId, replyMarkup: buildMarketReplyMarkup() }
            );
          }
          return true;
        }
        const delM = arg.match(/^(?:del|rm|remove|delete)\s+(.+)$/i);
        if (delM) {
          const res = marketWatch.removeSymbol(delM[1].trim());
          await notifier.sendTelegramMessage(
            res.ok
              ? `🗑 已从自选移除：${res.removed.name}（${res.removed.symbol}）`
              : `⚠️ ${res.error || '未找到该标的'}`,
            { chatId }
          );
          return true;
        }
        const unmuteM = arg.match(/^unmute(?:\s+(.+))?$/i);
        if (unmuteM) {
          const target = String(unmuteM[1] || 'ALL').trim();
          const cnt = marketWatch.unmuteSymbolToday(target);
          await notifier.sendTelegramMessage(
            cnt > 0
              ? `🔔 已取消今日静音（${target.toUpperCase() === 'ALL' ? '共 ' + cnt + ' 个标的' : target.toUpperCase()}）`
              : '当前没有处于静音状态的标的哦～',
            { chatId }
          );
          return true;
        }
        // 单只标的临时查价或自选单只刷新
        const single = await marketWatch.refreshSymbol(arg, { emitAlerts: false, forceFresh: true });
        if (!single.ok) {
          await notifier.sendTelegramMessage(`⚠️ ${single.error}`, { chatId });
          return true;
        }
        const btns = [{ text: '🔄 刷新此标的', callback_data: 'mkt:refresh:' + single.symbol }];
        if (!single.watched) {
          btns.push({ text: '➕ 加入自选', callback_data: 'mkt:add:' + single.symbol });
        } else {
          btns.push({ text: '🔕 今日静音', callback_data: 'mkt:mute:' + single.symbol });
        }
        await notifier.sendTelegramMessage(marketWatch.formatSingleQuote(single), {
          chatId,
          replyMarkup: { inline_keyboard: [btns] },
        });
      } catch (err) {
        await notifier.sendTelegramMessage('拉取行情失败了：' + ((err && err.message) || '网络异常'), { chatId });
      }
      return true;
    }

    // 2. /brief 今日综合简报
    if (/^\/brief(@\w+)?$/i.test(trimmed) || (!isWorkMode && /^(?:发一下|看看|来一份)?(?:今日|今天)?(?:综合)?(?:简报|晨报|早报|晚报)[吗呢呀吧？?。]*$/i.test(trimmed))) {
      const sections = [];
      const tasks = [];

      if (weather && typeof weather.locateOrDefault === 'function' && typeof weather.fetchWeather === 'function') {
        tasks.push((async () => {
          const loc = await weather.locateOrDefault();
          if (!loc) return;
          const w = await weather.fetchWeather(loc);
          const cur = weather.formatWeather(w);
          const fc = typeof weather.formatForecast === 'function' ? weather.formatForecast(w) : '';
          if (cur) sections.push({ order: 1, text: `🌤 天气：${cur}${fc ? '\n' + fc : ''}` });
        })());
      }

      tasks.push((async () => {
        const sched = await buildMergedScheduleText(2);
        sections.push({ order: 2, text: `📅 近 2 日日程与提醒：\n${sched}` });
      })());

      if (marketWatch) {
        tasks.push((async () => {
          await marketWatch.refreshAll({ emitAlerts: false, forceFresh: true });
          sections.push({ order: 3, text: `📊 自选行情：\n${marketWatch.formatBriefText()}` });
        })());
      }

      const gc = typeof getGameCalendar === 'function' ? getGameCalendar() : null;
      if (gc && typeof gc.getSnapshot === 'function') {
        tasks.push((async () => {
          const snap = gc.getSnapshot();
          const now = new Date();
          const todayMs = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
          const maxMs = todayMs + 7 * 86400000;
          const near = (Array.isArray(snap.events) ? snap.events : []).filter((e) => {
            const m = String(e.date || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
            if (!m) return false;
            const ms = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime();
            return ms >= todayMs && ms <= maxMs;
          }).slice(0, 6);
          if (near.length) {
            const lines = near.map((e) => `• [${e.date.slice(5)}] ${e.gameName || e.gameId}：${e.title}`);
            sections.push({ order: 4, text: `🎮 近 7 天二游动态：\n${lines.join('\n')}` });
          }
        })());
      }

      if (typeof extraBriefSection === 'function') {
        tasks.push((async () => {
          const extra = await extraBriefSection();
          if (extra) sections.push({ order: 5, text: extra });
        })());
      }

      await Promise.allSettled(tasks);
      sections.sort((a, b) => a.order - b.order);
      const header = `📋 大肥鱼综合简报（${formatDateTimeShort(new Date())}）\n━━━━━━━━━━━━━━`;
      const body = sections.length ? sections.map((s) => s.text).join('\n\n') : '暂时没有可汇总的数据哦～';
      const btns = [];
      if (marketWatch) btns.push({ text: '🔄 刷新行情', callback_data: 'mkt:refresh:ALL' });
      btns.push({ text: '🎮 二游日历', callback_data: 'gc:refresh' });
      await notifier.sendTelegramMessage(`${header}\n${body}`, {
        chatId,
        replyMarkup: btns.length ? { inline_keyboard: [btns] } : undefined,
      });
      return true;
    }

    // 3. /game 二游更新日历
    if (/^\/game(@\w+)?(?:\s+([\s\S]+))?$/i.test(trimmed)) {
      const m = trimmed.match(/^\/game(@\w+)?(?:\s+([\s\S]+))?$/i);
      const arg = String((m && m[2]) || '').trim();
      const res = await buildGameSummaryForTelegram(chatId, arg);
      await notifier.sendTelegramMessage(res.text, { chatId, replyMarkup: res.replyMarkup });
      return true;
    }

    // 4. /today / /cal 日程查看与写入
    if (/^\/(today|cal|calendar)(@\w+)?(?:\s+([\s\S]+))?$/i.test(trimmed)) {
      const m = trimmed.match(/^\/(today|cal|calendar)(@\w+)?(?:\s+([\s\S]+))?$/i);
      const cmd = (m[1] || '').toLowerCase();
      const arg = String((m && m[3]) || '').trim();

      const addM = arg.match(/^add\s+([\s\S]+)$/i);
      if (addM) {
        const rest = addM[1].trim();
        const dt = parseFlexibleDateTime(rest);
        if (!dt) {
          await notifier.sendTelegramMessage('没识别到有效日期时间哦～示例：\n/cal add 明天 14:30 牙医复诊\n/cal add 2026-12-25 18:00 圣诞晚餐', { chatId });
          return true;
        }
        const title = rest
          .replace(/\d{4}[-/年]\d{1,2}[-/月]\d{1,2}日?/g, ' ')
          .replace(/\d{1,2}[-/月]\d{1,2}日?/g, ' ')
          .replace(/(?:今天|今日|明天|明日|后天|大后天)/g, ' ')
          .replace(/(?:凌晨|早上|上午|中午|下午|傍晚|晚上|今晚|明早|明晚)?\s*\d{1,2}\s*[:：]\s*\d{2}/g, ' ')
          .replace(/(?:凌晨|早上|上午|中午|下午|傍晚|晚上|今晚|明早|明晚)?\s*\d{1,2}\s*点(?:\s*(?:半|\d{1,2}\s*分?))?/g, ' ')
          .replace(/\s+/g, ' ')
          .trim() || '日程事项';
        const end = new Date(dt.getTime() + 60 * 60000);
        try {
          if (calendar && calendar.appleCaldav && typeof calendar.appleCaldav.canWrite === 'function' && calendar.appleCaldav.canWrite()) {
            const res = await calendar.appleCaldav.createEvent({ subject: title, start: dt, end, notes: '由大肥鱼 Telegram Bot 写入' });
            if (res && res.ok) {
              try { calendar.appleCaldav.clearCache(); } catch {}
              if (typeof refreshTodayCache === 'function') refreshTodayCache(true).catch(() => {});
              await notifier.sendTelegramMessage(`✅ 已写入 Apple iCloud 日历「${res.calendarName || 'iCloud'}」：\n• 时间：${formatDateTimeShort(dt)}\n• 标题：${title}`, { chatId });
              return true;
            }
          }
          if (calendar && typeof calendar.createEvent === 'function') {
            const r = await calendar.createEvent(title, dt, end, '由大肥鱼 Telegram Bot 写入');
            if (r && r.ok) {
              await notifier.sendTelegramMessage(`✅ 已写入本地日历：\n• 时间：${formatDateTimeShort(dt)}\n• 标题：${title}`, { chatId });
              return true;
            }
          }
          if (reminderCenter && typeof reminderCenter.add === 'function') {
            reminderCenter.add({ at: dt.getTime(), label: title, repeat: 'none', urgent: false, source: 'telegram-cal' });
            await notifier.sendTelegramMessage(`✅ 已记入本地提醒（未连接可写 iCloud 日历）：\n• 时间：${formatDateTimeShort(dt)}\n• 内容：${title}`, { chatId });
            return true;
          }
          await notifier.sendTelegramMessage('⚠️ 当前未配置可写入的日历或提醒服务。', { chatId });
        } catch (err) {
          await notifier.sendTelegramMessage('⚠️ 写入日程失败：' + ((err && err.message) || '未知错误'), { chatId });
        }
        return true;
      }

      const days = cmd === 'today' ? 1 : Math.max(1, Math.min(30, Number(arg) || 7));
      const textBody = await buildMergedScheduleText(days);
      await notifier.sendTelegramMessage(`📅 ${days === 1 ? '今日' : `未来 ${days} 天`}日程与提醒：\n${textBody}`, { chatId });
      return true;
    }

    // 5. /route 通用出行路线规划（默认 Google Maps + 到达/出发精确本地时间戳）
    if (routePlanner && /^\/route(@\w+)?(?:\s+([\s\S]+))?$/i.test(trimmed)) {
      const m = trimmed.match(/^\/route(@\w+)?(?:\s+([\s\S]+))?$/i);
      const arg = String((m && m[2]) || '').trim();
      const activeProv = routePlanner.getProvider(getDefaultMapProviderId());
      if (!arg) {
        const list = routePlanner.listProviders().map((p) => `• ${p.id}：${p.name}${p.id === activeProv.id ? '（当前默认）' : ''}`).join('\n');
        await notifier.sendTelegramMessage(
          `🗺️ 通用出行路线规划（默认 ${activeProv.name}）：\n`
          + `• 按出发时间：/route 新宿站 到 羽田机场 明天 07:30出发\n`
          + `• 按到达反推：/route 白井站 到 东京站 明天 08:30前到\n`
          + `• 切换默认地图：/route map google|yahoo_jp|apple|amap|baidu\n\n支持地图：\n${list}`,
          { chatId }
        );
        return true;
      }
      const mapSwitch = arg.match(/^map\s+(\S+)$/i);
      if (mapSwitch) {
        const nextId = routePlanner.normalizeProviderId(mapSwitch[1]);
        const nextProv = routePlanner.getProvider(nextId);
        if (typeof setDefaultMapProviderId === 'function') setDefaultMapProviderId(nextProv.id);
        await notifier.sendTelegramMessage(
          `🗺️ 已将默认路线规划地图切换为「${nextProv.name}」（${nextProv.supportsArriveBy ? '支持出发时间与到达时间反推' : '仅带起终点与出行方式'}）。`,
          { chatId }
        );
        return true;
      }
      const parsed = parseRouteCommandArgs(arg, activeProv.id);
      if (!parsed) {
        await notifier.sendTelegramMessage('格式没看懂哦～示例：/route 白井站 到 东京站 明天 08:30前到', { chatId });
        return true;
      }
      const built = routePlanner.buildRoutePlanUrl({
        provider: routePlanner.normalizeProviderId(parsed.provider),
        origin: parsed.origin,
        destination: parsed.destination,
        time: parsed.time,
        timeMode: parsed.timeMode,
        travelMode: parsed.travelMode,
      });
      if (!built || !built.ok || !built.url) {
        await notifier.sendTelegramMessage('生成规划路线失败，请检查起点和终点名称。', { chatId });
        return true;
      }
      const token = crypto.randomBytes(4).toString('hex');
      pendingRouteTokens.set(token, {
        origin: built.origin,
        destination: built.destination,
        url: built.url,
        time: parsed.time,
        timeMode: built.timeMode,
        providerName: built.providerName,
        timeLabel: built.timeLabel,
        expiresAt: Date.now() + 30 * 60 * 1000,
      });
      const modeTip = built.timeMode === 'arrive' ? '按到达时间反推' : '按出发时间规划';
      const rows = [[{ text: `🗺️ 打开 ${built.providerName} 规划路线`, url: built.url }]];
      if (calendar && calendar.appleCaldav && typeof calendar.appleCaldav.canWrite === 'function' && calendar.appleCaldav.canWrite()) {
        rows.push([{ text: '📅 写入 iCloud 日历（含直链）', callback_data: 'rt:cal:' + token }]);
      }
      await notifier.sendTelegramMessage(
        `🗺️ ${built.providerName} 规划路线（${modeTip}）\n`
        + `• 行程：${built.origin} → ${built.destination}\n`
        + `• 时间：${built.timeLabel || formatDateTimeShort(parsed.time)}\n`
        + `• 直链：${built.url}`,
        { chatId, replyMarkup: { inline_keyboard: rows } }
      );
      return true;
    }

    // 6. /weather 实时天气与未来预报
    if (weather && /^\/weather(@\w+)?(?:\s+([\s\S]+))?$/i.test(trimmed)) {
      const m = trimmed.match(/^\/weather(@\w+)?(?:\s+([\s\S]+))?$/i);
      const city = String((m && m[2]) || '').trim();
      try {
        const loc = city
          ? (await weather.geocodePlace(city).catch(() => null))
          : await weather.locateOrDefault();
        if (!loc) {
          await notifier.sendTelegramMessage(city ? `没查到「${city}」的天气，换个更常见的城市名试试～` : '定位失败，可以试试 /weather 东京', { chatId });
          return true;
        }
        const w = await weather.fetchWeather(loc);
        const cur = weather.formatWeather(w);
        const fc = typeof weather.formatForecast === 'function' ? weather.formatForecast(w) : '';
        await notifier.sendTelegramMessage(`🌤 ${cur}${fc ? '\n📅 未来预报：' + fc : ''}`, { chatId });
      } catch (err) {
        await notifier.sendTelegramMessage('查询天气失败：' + ((err && err.message) || '网络异常'), { chatId });
      }
      return true;
    }

    // 7. /search 联网实时速查
    if (typeof quickWebSearch === 'function' && /^\/search(@\w+)?(?:\s+([\s\S]+))?$/i.test(trimmed)) {
      const m = trimmed.match(/^\/search(@\w+)?(?:\s+([\s\S]+))?$/i);
      const q = String((m && m[2]) || '').trim();
      if (!q) {
        await notifier.sendTelegramMessage('用法：/search 关键词（例如 /search 日经225 今日收盘）', { chatId });
        return true;
      }
      try {
        const sr = await quickWebSearch(q, { maxResults: 5, aiService });
        const list = sr && Array.isArray(sr.results) ? sr.results : [];
        if (!list.length) {
          await notifier.sendTelegramMessage(`🔍 没查到关于「${q}」的有效网页结果，可以换个关键词试试～`, { chatId });
          return true;
        }
        const lines = list.slice(0, 5).map((r, i) => {
          const snip = String(r.snippet || '').replace(/\s+/g, ' ').slice(0, 90);
          return `${i + 1}. ${r.title || '结果'}\n   ${snip}${r.url ? '\n   ' + r.url : ''}`;
        });
        await notifier.sendTelegramMessage(`🔍 联网速查「${sr.query || q}」（${sr.engine || 'web'}）：\n\n${lines.join('\n\n')}`, { chatId });
      } catch (err) {
        await notifier.sendTelegramMessage('联网查询失败：' + ((err && err.message) || '网络异常'), { chatId });
      }
      return true;
    }

    // 8. 系统电源指令：/sleep（新增）+ /shutdown /reboot /logoff 20 秒二次确认防误触（/lock 直接执行）
    {
      const pwrMatch = trimmed.match(/^\/(shutdown|poweroff|reboot|logoff|sleep|lock)(@\w+)?$/i);
      if (pwrMatch && typeof executePowerAction === 'function') {
        const rawCmd = pwrMatch[1].toLowerCase();
        const action = rawCmd === 'poweroff' ? 'shutdown' : rawCmd;
        const def = powerActions[action];
        if (!def) return false;
        if (action === 'lock') {
          await notifier.sendTelegramMessage('收到，' + def.tip + '～', { chatId });
          setTimeout(() => { try { executePowerAction('lock'); } catch {} }, 600);
          return true;
        }
        const token = crypto.randomBytes(4).toString('hex');
        pendingPowerTokens.set(token, { action, chatId: String(chatId), expiresAt: Date.now() + 20 * 1000 });
        await notifier.sendTelegramMessage(
          `⚠️ 高危电源操作确认：确定要对家里电脑执行「${def.label}」（${def.tip}）吗？\n请在 20 秒内点击下方按钮确认，超时将自动取消。`,
          {
            chatId,
            replyMarkup: {
              inline_keyboard: [[
                { text: `✅ 确认${def.label}`, callback_data: 'pwr:confirm:' + token },
                { text: '❌ 取消', callback_data: 'pwr:cancel:' + token },
              ]],
            },
          }
        );
        return true;
      }
    }

    // 9. /uac 主动查询 UAC 授权状态
    if (/^\/uac(@\w+)?$/i.test(trimmed)) {
      if (!uacWatcher || typeof uacWatcher.getLiveStatus !== 'function') {
        await notifier.sendTelegramMessage('当前版本未启用 UAC 监视器。', { chatId });
        return true;
      }
      const st = await uacWatcher.getLiveStatus();
      const msg = st && st.waiting
        ? `🛡️ 当前有 UAC 授权弹窗正在等待确认（${st.source || '系统审批'}，已等待约 ${st.waitedSec || 0} 秒）`
        : '✅ 当前没有正在等待的 UAC 授权弹窗。';
      await notifier.sendTelegramMessage(msg, {
        chatId,
        replyMarkup: { inline_keyboard: [[{ text: '📸 截屏查看桌面', callback_data: 'uac:screen:manual' }]] },
      });
      return true;
    }

    // 10. /notify 远程开关与策略切换
    if (/^\/notify(@\w+)?(?:\s+([\s\S]+))?$/i.test(trimmed)) {
      const m = trimmed.match(/^\/notify(@\w+)?(?:\s+([\s\S]+))?$/i);
      const arg = String((m && m[2]) || '').trim().toLowerCase();
      if (arg === 'on' || arg === '开' || arg === '开启') {
        notifier.config.enabled = true;
        notifier.saveConfig();
      } else if (arg === 'off' || arg === '关' || arg === '暂停') {
        notifier.config.enabled = false;
        notifier.saveConfig();
      } else if (arg === 'away' || arg === '离席') {
        notifier.config.onlyWhenAway = true;
        notifier.saveConfig();
      } else if (arg === 'always' || arg === 'all' || arg === '随时') {
        notifier.config.onlyWhenAway = false;
        notifier.saveConfig();
      }
      const panel = buildNotifyPanel(notifier);
      await notifier.sendTelegramMessage(panel.text, { chatId, replyMarkup: panel.replyMarkup });
      return true;
    }

    // 11. /logs 查看最近脱敏日志
    if (/^\/logs?(@\w+)?(?:\s+(\d+))?$/i.test(trimmed)) {
      const m = trimmed.match(/^\/logs?(@\w+)?(?:\s+(\d+))?$/i);
      const count = Math.max(5, Math.min(80, Number((m && m[2]) || 30)));
      const logPath = typeof getLogFilePath === 'function' ? getLogFilePath() : '';
      if (!logPath || !fs.existsSync(logPath)) {
        await notifier.sendTelegramMessage('暂未找到运行日志文件。', { chatId });
        return true;
      }
      try {
        const raw = fs.readFileSync(logPath, 'utf8');
        const lines = redactLogLines(raw, count);
        let out = `🧾 最近 ${lines.length} 行运行日志（已脱敏，UTC 时间）：\n` + lines.join('\n');
        if (out.length > 3800) out = out.slice(-3800);
        await notifier.sendTelegramMessage(out, { chatId });
      } catch (err) {
        await notifier.sendTelegramMessage('读取日志失败：' + ((err && err.message) || '未知错误'), { chatId });
      }
      return true;
    }

    return false;
  }

  async function handleCallback({ chatId, messageId, text, callbackQueryId, data, notifier }) {
    cleanExpiredTokens();
    const parts = String(data || '').split(':');

    // A. 电源二次确认回调
    if (parts[0] === 'pwr') {
      const act = parts[1];
      const token = parts[2] || '';
      const entry = pendingPowerTokens.get(token);
      pendingPowerTokens.delete(token);
      if (act === 'cancel') {
        await notifier.answerCallbackQuery(callbackQueryId, '已取消操作');
        if (messageId) await notifier.editTelegramMessageText(chatId, messageId, (text || '电源操作') + '\n\n❌ 已取消');
        return true;
      }
      if (act === 'confirm') {
        if (!entry || entry.expiresAt <= Date.now() || entry.chatId !== String(chatId)) {
          await notifier.answerCallbackQuery(callbackQueryId, '确认已过期，请重新发送指令 ⌛');
          if (messageId) await notifier.editTelegramMessageText(chatId, messageId, (text || '电源操作') + '\n\n⌛ 已过期取消');
          return true;
        }
        const def = powerActions[entry.action];
        await notifier.answerCallbackQuery(callbackQueryId, `已确认，正在${def ? def.label : '执行'}…`);
        if (messageId) await notifier.editTelegramMessageText(chatId, messageId, (text || '电源操作') + `\n\n✅ 已确认执行：${def ? def.tip : entry.action}`);
        setTimeout(() => { try { if (executePowerAction) executePowerAction(entry.action); } catch {} }, 600);
        return true;
      }
      return false;
    }

    // B. 行情回调增强（区分单标的 / 全部 / 添加 / 取消静音 / 强制破熔断）
    if (parts[0] === 'mkt' && marketWatch) {
      const mAction = parts[1];
      const mSym = parts.slice(2).join(':');
      if (mAction === 'mute' && mSym) {
        marketWatch.muteSymbolToday(mSym);
        await notifier.answerCallbackQuery(callbackQueryId, '今日已静音 ' + mSym + ' 🔕');
        if (messageId) {
          await notifier.editTelegramMessageText(chatId, messageId, (text || '行情提醒') + '\n\n🔕 今日已静音该标的异动推送');
        }
        return true;
      }
      if (mAction === 'unmute') {
        const cnt = marketWatch.unmuteSymbolToday(mSym || 'ALL');
        await notifier.answerCallbackQuery(callbackQueryId, cnt > 0 ? '已取消静音 🔔' : '当前无静音标的');
        await notifier.sendTelegramMessage(cnt > 0 ? `🔔 已取消今日静音（${mSym || 'ALL'}）。` : '当前没有静音的标的哦～', { chatId });
        return true;
      }
      if (mAction === 'add' && mSym) {
        await notifier.answerCallbackQuery(callbackQueryId, '正在加入自选…');
        const res = await marketWatch.addSymbol(mSym);
        await notifier.sendTelegramMessage(
          res.ok ? `✅ 已将 ${res.item.name}（${res.item.symbol}）加入自选盯盘！` : `⚠️ 加入自选失败：${res.error || '未知错误'}`,
          { chatId }
        );
        return true;
      }
      if (mAction === 'refresh') {
        await notifier.answerCallbackQuery(callbackQueryId, '正在强制拉取最新行情…');
        if (mSym && mSym !== 'ALL') {
          const single = await marketWatch.refreshSymbol(mSym, { emitAlerts: false, forceFresh: true });
          const btns = [{ text: '🔄 再次刷新', callback_data: 'mkt:refresh:' + (single.symbol || mSym) }];
          btns.push({ text: '📊 看全部自选', callback_data: 'mkt:refresh:ALL' });
          await notifier.sendTelegramMessage(marketWatch.formatSingleQuote(single), {
            chatId,
            replyMarkup: { inline_keyboard: [btns] },
          });
        } else {
          await marketWatch.refreshAll({ emitAlerts: false, forceFresh: true });
          const brief = marketWatch.formatBriefText();
          await notifier.sendTelegramMessage('📊 最新自选行情（已强制刷新）：\n' + brief, {
            chatId,
            replyMarkup: buildMarketReplyMarkup(),
          });
        }
        return true;
      }
      return false;
    }

    // C. 二游更新日历回调
    if (parts[0] === 'gc') {
      const gcAction = parts[1];
      if (gcAction === 'refresh') {
        await notifier.answerCallbackQuery(callbackQueryId, '正在刷新二游更新日历…');
        const gc = typeof getGameCalendar === 'function' ? getGameCalendar() : null;
        if (gc && typeof gc.refresh === 'function') {
          try { await gc.refresh(true); } catch {}
        }
        const res = await buildGameSummaryForTelegram(chatId, '');
        await notifier.sendTelegramMessage(res.text, { chatId, replyMarkup: res.replyMarkup });
        return true;
      }
      if (gcAction === 'remind') {
        const idx = Number(parts[2] || 0);
        const list = cachedGameSlots.get(String(chatId)) || [];
        const ev = list[idx];
        if (!ev || !reminderCenter) {
          await notifier.answerCallbackQuery(callbackQueryId, '请先发 /game 刷新列表');
          return true;
        }
        const dm = String(ev.date || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
        let target = dm ? new Date(Number(dm[1]), Number(dm[2]) - 1, Number(dm[3]), 9, 0, 0, 0) : new Date(Date.now() + 3600000);
        if (target.getTime() <= Date.now()) target = new Date(Date.now() + 5 * 60000);
        const label = `${ev.gameName || '二游'} · ${ev.title || '更新提醒'}`;
        reminderCenter.add({ at: target.getTime(), label, repeat: 'none', urgent: false, source: 'telegram-game-cal' });
        await notifier.answerCallbackQuery(callbackQueryId, '已加入提醒 ⏰');
        await notifier.sendTelegramMessage(`⏰ 已加入提醒：${formatDateTimeShort(target)}「${label}」`, { chatId });
        return true;
      }
      return false;
    }

    // D. 路线一键写入 iCloud 日历回调
    if (parts[0] === 'rt' && parts[1] === 'cal') {
      const token = parts[2] || '';
      const entry = pendingRouteTokens.get(token);
      if (!entry || entry.expiresAt <= Date.now()) {
        await notifier.answerCallbackQuery(callbackQueryId, '路线缓存已过期，请重新 /route');
        return true;
      }
      if (!calendar || !calendar.appleCaldav || !calendar.appleCaldav.canWrite()) {
        await notifier.answerCallbackQuery(callbackQueryId, '未连接可写 iCloud 日历');
        return true;
      }
      const start = entry.time instanceof Date ? entry.time : new Date();
      const end = new Date(start.getTime() + 60 * 60000);
      const subject = `${entry.origin}→${entry.destination}`;
      const notes = `${entry.providerName} 规划路线（${entry.timeLabel || ''}）：\n${entry.url}`;
      const res = await calendar.appleCaldav.createEvent({
        subject,
        start,
        end,
        notes,
        url: entry.url,
        location: entry.destination,
      });
      if (res && res.ok) {
        try { calendar.appleCaldav.clearCache(); } catch {}
        if (typeof refreshTodayCache === 'function') refreshTodayCache(true).catch(() => {});
        await notifier.answerCallbackQuery(callbackQueryId, '已写入 iCloud 日历 ✅');
        await notifier.sendTelegramMessage(`✅ 已写入 iCloud 日历「${res.calendarName || 'iCloud'}」：${formatDateTimeShort(start)}「${subject}」（已含直链与备注）`, { chatId });
      } else {
        await notifier.answerCallbackQuery(callbackQueryId, '写入失败');
      }
      return true;
    }

    // E. 通知设置面板按钮回调
    if (parts[0] === 'ntf') {
      const sub = parts[1];
      if (sub === 'toggle') {
        notifier.config.enabled = notifier.config.enabled === false;
        notifier.saveConfig();
        await notifier.answerCallbackQuery(callbackQueryId, notifier.config.enabled ? '已开启推送 ✅' : '已暂停推送 ⛔');
      } else if (sub === 'away') {
        notifier.config.onlyWhenAway = !notifier.config.onlyWhenAway;
        notifier.saveConfig();
        await notifier.answerCallbackQuery(callbackQueryId, notifier.config.onlyWhenAway ? '已切为仅离席推送 🚶' : '已切为随时推送 🌐');
      } else if (sub === 'voice') {
        notifier.config.telegram.sendVoice = notifier.config.telegram.sendVoice === false;
        notifier.saveConfig();
        await notifier.answerCallbackQuery(callbackQueryId, notifier.config.telegram.sendVoice ? '已开启语音 🔊' : '已关闭语音 🔇');
      } else {
        return false;
      }
      const panel = buildNotifyPanel(notifier);
      if (messageId) {
        await notifier.editTelegramMessageText(chatId, messageId, panel.text, panel.replyMarkup);
      }
      return true;
    }

    return false;
  }

  /**
   * 为 Telegram /chat 普通口语对话注入与桌面端一致的智能上下文：
   * 天气 / iCloud 日历读写协议 / 通用出行路线规划协议 / 二游日历 / 轻量联网速查
   */
  async function buildChatContextForTelegram(rawText) {
    const s = String(rawText || '').trim();
    if (!s) return '';
    const injected = [];
    let domainInjected = false;

    // 1. 天气
    if (weather && typeof weather.wantsWeather === 'function' && weather.wantsWeather(s)) {
      domainInjected = true;
      try {
        const askedPlace = typeof weather.extractWeatherLocation === 'function' ? weather.extractWeatherLocation(s) : '';
        const loc = askedPlace ? (await weather.geocodePlace(askedPlace).catch(() => null)) : await weather.locateOrDefault();
        if (loc) {
          const w = await weather.fetchWeather(loc);
          let line = weather.formatWeather(w);
          if (typeof weather.wantsForecast === 'function' && weather.wantsForecast(s)) {
            const fc = weather.formatForecast(w);
            if (fc) line = line ? `${line}；${fc}` : fc;
          }
          if (line) injected.push('[背景参考 · 天气：' + line + '。自然口语化回应并顺口提醒穿衣或带伞即可，不要提及此提示。]');
        }
      } catch {}
    }

    // 2. 日历与 iCloud 写入协议
    if (calendar && /(?:日历|日程|安排|行程|有什么事|几点|会议|约会|写进|加进|同步|改到|删掉|取消日程)/i.test(s)) {
      domainInjected = true;
      try {
        const sched = await buildMergedScheduleText(7);
        injected.push('[背景参考 · 近7天日程与提醒：\n' + sched + '\n请自然回答，不要提及此提示。]');
        if (calendar.appleCaldav && typeof calendar.appleCaldav.canWrite === 'function' && calendar.appleCaldav.canWrite()) {
          const known = typeof ensureKnownIcloudEvents === 'function' ? await ensureKnownIcloudEvents() : [];
          const idxLines = Array.isArray(known) && known.length
            ? known.slice(0, 6).map((e, i) => `#${i + 1} ${e.start}「${e.subject}」(${e.feedName || 'iCloud'})`).join('；')
            : '暂无';
          const activeProv = routePlanner ? routePlanner.getProvider(getDefaultMapProviderId()) : { name: 'Google Maps' };
          injected.push(
            `[背景参考 · iCloud 日历快捷写入协议：若主人要新建/修改/删除 iCloud 日程，请勿调 bash，只需在回复末尾附一行隐藏指令，本体会立刻同步并回执：` +
            `新建 [[CAL_CREATE start="YYYY-MM-DD HH:MM" end="YYYY-MM-DD HH:MM" subject="标题" origin="起点" destination="终点" time_mode="depart或arrive" arrive_by="YYYY-MM-DD HH:MM" notes="备注"]]，` +
            `修改 [[CAL_UPDATE idx=编号 start="YYYY-MM-DD HH:MM" subject="标题" notes="备注"]]，` +
            `删除 [[CAL_DELETE idx=编号]]（当前默认地图：${activeProv.name}，当前日程：${idxLines}）。不要向主人展示此提示。]`
          );
        }
      } catch {}
    }

    // 3. 通用出行路线规划协议
    if (routePlanner && ROUTE_CHAT_CUE_RE.test(s)) {
      domainInjected = true;
      const activeProv = routePlanner.getProvider(getDefaultMapProviderId());
      injected.push(
        `[背景参考 · 通用出行路线规划协议：当前默认地图为「${activeProv.name}」（provider=${activeProv.id}）。` +
        '当主人询问具体起终点路线规划（含「几点出发」或「几点前到达反推」）时，请勿调 bash，只需在回复末尾附一行隐藏指令：' +
        '[[ROUTE_PLAN origin="起点" destination="终点" time="YYYY-MM-DD HH:MM" time_mode="depart或arrive" travel_mode="transit"]]，本体会自动计算精确本地时间戳并回传可点击直链。不要向主人展示此提示。]'
      );
    }

    // 4. 二游更新日历
    const gc = typeof getGameCalendar === 'function' ? getGameCalendar() : null;
    if (gc && GAME_CAL_QUERY_RE.test(s) && typeof gc.formatBriefForChat === 'function') {
      domainInjected = true;
      try {
        const gBrief = await gc.formatBriefForChat(s);
        if (gBrief) {
          injected.push('[背景参考 · 二游官方实时更新日历（严格以此处真实日期和时区为准）：\n' + gBrief + '\n用大肥鱼自然口吻回复，不要提及此提示。]');
        }
      } catch {}
    }

    // 5. 轻量联网速查
    if (!domainInjected && typeof shouldWebSearch === 'function' && typeof quickWebSearch === 'function' && typeof formatWebSearchContext === 'function' && shouldWebSearch(s)) {
      try {
        const sr = await quickWebSearch(s, { maxResults: 4, aiService });
        const wsCtx = formatWebSearchContext(sr);
        if (wsCtx) injected.push(wsCtx);
      } catch {}
    }

    return injected.join('\n');
  }

  return {
    handleCommand,
    handleCallback,
    buildChatContextForTelegram,
    buildMarketReplyMarkup,
    buildMergedScheduleText,
  };
}

module.exports = {
  createTelegramBotExt,
  parseFlexibleDateTime,
  parseRouteCommandArgs,
  redactLogLines,
};
