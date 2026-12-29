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
const careGuide = (() => { try { return require('./care_guide'); } catch { return null; } })();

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
    portfolioTracker = null,
    profitGuard = null,
    kabuGateway = null,
    kabuAdvisor = null,
    marketRitual = null,
    docScanner = null,
    mailParcel = null,
    expenseLedger = null,
    priceWatch = null,
    backupVault = null,
    hwmon = null,
    formatRemoteHwStatus = null,
    dispatchProfitGuardTest = null,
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
  const pendingScanBuffers = new Map(); // token -> { chatId, buffer, mime, caption, expiresAt }
  const pendingScanResults = new Map(); // token -> { chatId, scanRes, onArchiveBackup, expiresAt }
  const pendingPdfBuffers = new Map(); // token -> { chatId, buffer, fileName, caption, onArchiveBackup, expiresAt }
  const cachedGameSlots = new Map(); // chatId -> upcoming events array for quick remind

  function cleanExpiredTokens() {
    const now = Date.now();
    for (const [k, v] of pendingPowerTokens.entries()) {
      if (!v || v.expiresAt <= now) pendingPowerTokens.delete(k);
    }
    for (const [k, v] of pendingRouteTokens.entries()) {
      if (!v || v.expiresAt <= now) pendingRouteTokens.delete(k);
    }
    for (const [k, v] of pendingScanBuffers.entries()) {
      if (!v || v.expiresAt <= now) pendingScanBuffers.delete(k);
    }
    for (const [k, v] of pendingScanResults.entries()) {
      if (!v || v.expiresAt <= now) pendingScanResults.delete(k);
    }
    for (const [k, v] of pendingPdfBuffers.entries()) {
      if (!v || v.expiresAt <= now) pendingPdfBuffers.delete(k);
    }
  }

  function registerPendingPdfBuffer({ chatId, buffer, fileName = 'statement.pdf', caption = '', onArchiveBackup = null }) {
    if (!expenseLedger || !buffer) return '';
    cleanExpiredTokens();
    const token = crypto.randomBytes(4).toString('hex');
    pendingPdfBuffers.set(token, {
      chatId: String(chatId),
      buffer,
      fileName,
      caption,
      onArchiveBackup,
      expiresAt: Date.now() + 15 * 60 * 1000,
    });
    return token;
  }

  function buildLedgerReplyMarkup() {
    return {
      inline_keyboard: [
        [
          { text: '🏦 MUFG 明细', callback_data: 'ldg:bank:mufg' },
          { text: '🏦 SMBC 明细', callback_data: 'ldg:bank:smbc' },
        ],
        [
          { text: '📅 固定账单/对账排期', callback_data: 'ldg:bills' },
          { text: '✉️ 扫邮件记账', callback_data: 'mp:clean' },
        ],
      ],
    };
  }

  async function handleBankPdfMessage({ chatId, buffer, fileName = 'statement.pdf', caption = '', notifier, onArchiveBackup = null }) {
    if (!expenseLedger) {
      await notifier.sendTelegramMessage('当前未启用双银行记账对账模块。', { chatId });
      return;
    }
    await notifier.sendTelegramMessage(`🧾 正在本地解析「${fileName}」并核对 MUFG / SMBC 残高（0 Token）…`, { chatId, silent: true });
    const res = expenseLedger.reconcileBankPdfBuffer(buffer, { fileName, caption });
    const rows = [
      [
        { text: '💳 双银行总览', callback_data: 'ldg:summary' },
        { text: '📅 固定账单排期', callback_data: 'ldg:bills' },
      ],
    ];
    if (typeof onArchiveBackup === 'function') {
      const bakTok = registerPendingPdfBuffer({ chatId, buffer, fileName, caption, onArchiveBackup });
      if (bakTok) rows.push([{ text: '📦 顺便存入备份保险箱', callback_data: 'ldg:bak:' + bakTok }]);
    }
    await notifier.sendTelegramMessage(expenseLedger.formatReconcileReport(res), {
      chatId,
      replyMarkup: { inline_keyboard: rows },
    });
  }

  function registerPendingScanBuffer({ chatId, buffer, mime = 'image/jpeg', caption = '' }) {
    if (!docScanner || !buffer) return '';
    cleanExpiredTokens();
    const token = crypto.randomBytes(4).toString('hex');
    pendingScanBuffers.set(token, {
      chatId: String(chatId),
      buffer,
      mime,
      caption,
      expiresAt: Date.now() + 10 * 60 * 1000,
    });
    return token;
  }

  async function handleDeliveryPhotoMessage({ chatId, buffer, mime = 'image/jpeg', caption = '', notifier }) {
    if (!mailParcel) {
      await notifier.sendTelegramMessage('当前未启用快递追踪与识图定位模块。', { chatId });
      return;
    }
    await notifier.sendTelegramMessage('📸 正在用视觉模型分析快递员拍的置き配照片，推测放置位置…', { chatId, silent: true });
    const res = await mailParcel.locateDeliveryPhoto({
      buffer,
      mime,
      caption,
      emitVoice: true,
    });
    if (!res || !res.ok) {
      await notifier.sendTelegramMessage(`⚠️ 照片定位识别失败：${(res && res.error) || '请确认图片清晰'}`, { chatId });
      return;
    }
    const matchedLine = res.matched
      ? `\n📦 已自动关联更新到快递卡片：${res.matched.itemName}（${res.matched.trackingNo}）`
      : '\n（当前无待关联包裹，已给出独立定位结论）';
    await notifier.sendTelegramMessage(
      `📸 置き配照片定位结果：\n${res.locLine}${matchedLine}`,
      {
        chatId,
        replyMarkup: {
          inline_keyboard: [[
            { text: '📦 查看在途快递', callback_data: 'pkg:list' },
            { text: '✉️ 整理 Gmail', callback_data: 'mp:clean' },
          ]],
        },
      }
    );
  }

  async function handleScannedImage({ chatId, buffer, mime = 'image/jpeg', caption = '', notifier, onArchiveBackup = null }) {
    if (!docScanner) {
      await notifier.sendTelegramMessage('当前未启用生活单据识别模块。', { chatId });
      return;
    }
    await notifier.sendTelegramMessage('📄 正在识别单据中的日期、时间、番号与地点，稍等几秒…', { chatId, silent: true });
    const scanRes = await docScanner.scanLifeDocumentImage({
      aiService,
      buffer,
      mime,
      caption,
    });
    if (!scanRes || !scanRes.ok) {
      await notifier.sendTelegramMessage(`⚠️ 单据识别失败：${(scanRes && scanRes.error) || '请确认图片清晰'}`, { chatId });
      return;
    }
    const token = crypto.randomBytes(4).toString('hex');
    pendingScanResults.set(token, {
      chatId: String(chatId),
      scanRes,
      onArchiveBackup,
      expiresAt: Date.now() + 15 * 60 * 1000,
    });
    const kb = [];
    if (scanRes.startObj) {
      kb.push([
        { text: '✅ 日历 + 强提醒双写入', callback_data: 'scan:both:' + token },
      ]);
      kb.push([
        { text: '📅 仅写 iCloud 日历', callback_data: 'scan:cal:' + token },
        { text: '⏰ 仅设强提醒', callback_data: 'scan:rem:' + token },
      ]);
    }
    if (typeof onArchiveBackup === 'function') {
      kb.push([{ text: '📦 顺便备份原图到保险箱', callback_data: 'scan:bak:' + token }]);
    }
    await notifier.sendTelegramMessage(docScanner.formatScanSummaryText(scanRes), {
      chatId,
      replyMarkup: kb.length ? { inline_keyboard: kb } : undefined,
    });
  }

  function buildMarketReplyMarkup() {
    if (!marketWatch) return undefined;
    const snap = marketWatch.getSnapshot();
    const anyMuted = Array.isArray(snap.items) && snap.items.some((i) => i.mutedToday);
    const row1 = [{ text: '🔄 强制刷新全部', callback_data: 'mkt:refresh:ALL' }];
    if (anyMuted) {
      row1.push({ text: '🔔 取消全部静音', callback_data: 'mkt:unmute:ALL' });
    }
    const rows = [row1];
    const row2 = [];
    if (portfolioTracker) row2.push({ text: '💰 持仓收益', callback_data: 'pos:refresh' });
    if (profitGuard) row2.push({ text: '🛡 锁盈哨兵', callback_data: 'grd:refresh' });
    if (row2.length) rows.push(row2);
    return { inline_keyboard: rows };
  }

  function buildPosReplyMarkup() {
    const row1 = [
      { text: '🔄 刷新实时收益', callback_data: 'pos:refresh' },
      { text: '📜 交易流水', callback_data: 'pos:history' },
    ];
    const rows = [row1];
    if (profitGuard) {
      rows.push([{ text: '🛡 查看/设置锁盈哨兵', callback_data: 'grd:refresh' }]);
    }
    return { inline_keyboard: rows };
  }

  function buildGuardReplyMarkup(rules = []) {
    const rows = [[
      { text: '🔄 刷新哨兵状态', callback_data: 'grd:refresh' },
      { text: '🚨 演练三联警报', callback_data: 'grd:test' },
    ]];
    if (portfolioTracker) {
      rows[0].push({ text: '💰 持仓收益', callback_data: 'pos:refresh' });
    }
    for (const r of rules.slice(0, 5)) {
      rows.push([
        { text: `✏️ 修改 ${r.name}`, callback_data: 'grd:edit:' + r.id },
        { text: `🔄 重防 ${r.name}`, callback_data: 'grd:rearm:' + r.id },
        { text: `🗑 删除 ${r.name}`, callback_data: 'grd:del:' + r.id },
      ]);
    }
    return { inline_keyboard: rows };
  }

  function buildGuardEditPanel(rule) {
    const isTrail = rule.mode === 'trailing';
    const isPct = rule.metricType === 'pct';
    const floor = profitGuard.computeEffectiveFloor(rule);
    const fmtV = (v) => (isPct ? `${v >= 0 ? '+' : ''}${Number(v).toFixed(2)}%` : `${v}`);
    const stepArm = isPct ? 1 : (rule.metricType === 'pnl' ? 5000 : 500);
    const stepSub = isPct ? 0.5 : (rule.metricType === 'pnl' ? 2500 : 200);
    const unitLbl = isPct ? '%' : '';
    const text = `✏️ 修改锁盈哨兵：${rule.name}（${rule.symbol}）\n`
      + `• 规则 ID：${rule.id}\n`
      + `• 当前策略：${isTrail ? `追踪止盈（高点回撤 ${rule.trailDrop}${unitLbl}）` : '固定门槛锁盈'}\n`
      + `• 激活线：${fmtV(rule.armValue)}\n`
      + `• 预计/当前保护线：${fmtV(floor)}\n\n`
      + `点下方按钮即时微调，或直接发命令精确修改：\n`
      + (isTrail
        ? `/guard_edit ${rule.name} 10% 1.5%`
        : `/guard_edit ${rule.name} 10% 9.5%`);
    const rows = [
      [
        { text: `激活 -${stepArm}${unitLbl}`, callback_data: `grd:adj:${rule.id}:arm:-${stepArm}` },
        { text: `激活 +${stepArm}${unitLbl}`, callback_data: `grd:adj:${rule.id}:arm:${stepArm}` },
        { text: `激活 +${stepArm * 2}${unitLbl}`, callback_data: `grd:adj:${rule.id}:arm:${stepArm * 2}` },
      ],
      isTrail
        ? [
            { text: `回撤 -${stepSub}${unitLbl}`, callback_data: `grd:adj:${rule.id}:trail:-${stepSub}` },
            { text: `回撤 +${stepSub}${unitLbl}`, callback_data: `grd:adj:${rule.id}:trail:${stepSub}` },
            { text: '🔁 切固定锁盈', callback_data: `grd:adj:${rule.id}:mode:fixed` },
          ]
        : [
            { text: `保护线 -${stepSub}${unitLbl}`, callback_data: `grd:adj:${rule.id}:floor:-${stepSub}` },
            { text: `保护线 +${stepSub}${unitLbl}`, callback_data: `grd:adj:${rule.id}:floor:${stepSub}` },
            { text: '🔁 切追踪止盈', callback_data: `grd:adj:${rule.id}:mode:trailing` },
          ],
      [
        { text: '🔄 返回哨兵列表', callback_data: 'grd:refresh' },
        { text: `🗑 删除 ${rule.name}`, callback_data: 'grd:del:' + rule.id },
      ],
    ];
    return { text, replyMarkup: { inline_keyboard: rows } };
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

    let trimmed = String(text || '').trim();
    if (!trimmed) return false;
    // 0.5 统一兼容 Telegram 菜单下级分支补全指令（/pos_buy -> /pos buy、/guard_add -> /guard add、/kabu_sync -> /kabu sync、/care_am -> /care am、/ledger_mufg -> /ledger mufg 等）
    const subCmdAlias = trimmed.match(/^\/(pos|guard|market|kabu|ritual|care|ledger|bill)_([a-z]+)(?:@\w+)?(?:\s+([\s\S]+))?$/i);
    if (subCmdAlias) {
      const rootCmd = subCmdAlias[1].toLowerCase();
      const subCmd = subCmdAlias[2].toLowerCase();
      const rest = String(subCmdAlias[3] || '').trim();
      trimmed = rest ? `/${rootCmd} ${subCmd} ${rest}` : `/${rootCmd} ${subCmd}`;
    }

    // 0.55 /ledger /bill MUFG & SMBC 双银行记账、残高更新、商户退款核查与 PDF 自动对账
    if (expenseLedger && /^\/(ledger|bills?)(@\w+)?(?:\s+([\s\S]+))?$/i.test(trimmed)) {
      const lm = trimmed.match(/^\/(ledger|bills?)(@\w+)?(?:\s+([\s\S]+))?$/i);
      const rootCmd = String((lm && lm[1]) || 'ledger').toLowerCase();
      let lArg = String((lm && lm[3]) || '').trim();
      if (rootCmd === 'bill' || rootCmd === 'bills') {
        if (!lArg) lArg = 'bills';
      }
      if (!lArg || /^(?:summary|status|list|总览|概览)$/i.test(lArg)) {
        await notifier.sendTelegramMessage(expenseLedger.formatSummaryText(), {
          chatId,
          replyMarkup: buildLedgerReplyMarkup(),
        });
        return true;
      }
      if (/^(?:mufg|ufj|smbc)$/i.test(lArg)) {
        const bId = lArg.toLowerCase() === 'smbc' ? 'smbc' : 'mufg';
        const txt = expenseLedger.formatSummaryText({ bank: bId }) + '\n\n' + expenseLedger.formatRecentEntriesText({ bank: bId, limit: 10 });
        await notifier.sendTelegramMessage(txt, {
          chatId,
          replyMarkup: buildLedgerReplyMarkup(),
        });
        return true;
      }
      if (/^(?:bills?|排期|固定账单|年金|对账)$/i.test(lArg)) {
        await notifier.sendTelegramMessage(expenseLedger.formatPendingBillsText(), {
          chatId,
          replyMarkup: buildLedgerReplyMarkup(),
        });
        return true;
      }
      if (/^(?:recent|history|logs?|流水|明细)$/i.test(lArg)) {
        await notifier.sendTelegramMessage(expenseLedger.formatRecentEntriesText({ limit: 15 }), {
          chatId,
          replyMarkup: buildLedgerReplyMarkup(),
        });
        return true;
      }
      const setM = lArg.match(/^set(?:\s+(mufg|ufj|smbc)\s+[¥￥]?([\d,]+(?:\.\d+)?))?$/i);
      if (setM) {
        if (!setM[1] || !setM[2]) {
          await notifier.sendTelegramMessage(
            '💳 更新银行残高示范（点按可复制）：\n• /ledger_set mufg 588386\n• /ledger_set smbc 20000\n• 或直接说「记录现在ufj残高588386円」「SMBC残高20000」',
            { chatId, replyMarkup: buildLedgerReplyMarkup() }
          );
          return true;
        }
        const r = expenseLedger.setBalance(setM[1], Number(setM[2].replace(/,/g, '')), 'Telegram 手动更新残高');
        const diffNote = r.diff != null ? `（较上次 ${r.diff >= 0 ? '+' : '-'}¥${Math.abs(r.diff).toLocaleString()}）` : '';
        await notifier.sendTelegramMessage(
          r.ok
            ? `✅ 已更新 ${r.label} 残高为 ¥${r.balance.toLocaleString()}${diffNote}\n\n${expenseLedger.formatCompactSnapshot()}`
            : `⚠️ ${r.error}`,
          { chatId, replyMarkup: buildLedgerReplyMarkup() }
        );
        return true;
      }
      const addM = lArg.match(/^add(?:\s+([\s\S]+))?$/i);
      if (addM) {
        const rest = String(addM[1] || '').trim();
        if (!rest) {
          await notifier.sendTelegramMessage(
            '📝 手动记一笔示范：\n• /ledger add mufg 午饭 1200\n• /ledger add smbc 转入 +20000\n• 或直接说「记一笔 MUFG 午饭 1200」',
            { chatId, replyMarkup: buildLedgerReplyMarkup() }
          );
          return true;
        }
        const bank = /smbc|三井住友/i.test(rest) ? 'smbc' : 'mufg';
        const isIn = /\+|收入|转入|入金|退款/.test(rest);
        const numM = rest.match(/[+-]?[¥￥]?\s*([\d,]+(?:\.\d+)?)/);
        if (!numM) {
          await notifier.sendTelegramMessage('⚠️ 没识别出金额哦～示范：/ledger add mufg 午饭 1200', { chatId });
          return true;
        }
        const amount = Number(numM[1].replace(/,/g, ''));
        const merchant = rest.replace(numM[0], ' ').replace(/\b(mufg|ufj|smbc)\b/gi, ' ').replace(/\s+/g, ' ').trim() || (isIn ? '手动入账' : '手动支出');
        const r = expenseLedger.addEntry({ bank, dir: isIn ? 1 : -1, amount, merchant, source: 'telegram-cmd' });
        await notifier.sendTelegramMessage(
          r.ok ? `✅ 已记入 ${bank.toUpperCase()}：${isIn ? '+' : '-'}¥${amount.toLocaleString()}｜${merchant}` : `⚠️ ${r.error}`,
          { chatId, replyMarkup: buildLedgerReplyMarkup() }
        );
        return true;
      }
      const findM = lArg.match(/^(?:find|search|查)(?:\s+([\s\S]+))?$/i);
      if (findM) {
        const kw = String(findM[1] || '').trim();
        if (!kw) {
          await notifier.sendTelegramMessage(
            '🔍 按商户或金额查账示范：\n• /ledger_find じゃんぱら\n• /ledger_find 87677\n• 或直接说「じゃんぱら退款是不是只收到了一次？」',
            { chatId, replyMarkup: buildLedgerReplyMarkup() }
          );
          return true;
        }
        const numOnly = kw.match(/^[¥￥]?(\d{3,8})$/);
        const sr = expenseLedger.searchTransactions(numOnly ? { amount: Number(numOnly[1]), query: kw } : { query: kw });
        await notifier.sendTelegramMessage(expenseLedger.formatSearchReply(sr, { includeRefundFocus: true }), {
          chatId,
          replyMarkup: buildLedgerReplyMarkup(),
        });
        return true;
      }
      // Fallback: treat arg as search keyword
      const numOnly = lArg.match(/^[¥￥]?(\d{3,8})$/);
      const sr = expenseLedger.searchTransactions(numOnly ? { amount: Number(numOnly[1]), query: lArg } : { query: lArg });
      await notifier.sendTelegramMessage(expenseLedger.formatSearchReply(sr, { includeRefundFocus: true }), {
        chatId,
        replyMarkup: buildLedgerReplyMarkup(),
      });
      return true;
    }

    // 0.6 /care 每日洗护、护肤与造型手册（/care · /care_am · /care_pm · /care_bottles）
    if (careGuide && /^\/care(@\w+)?(?:\s+([\s\S]+))?$/i.test(trimmed)) {
      const cm = trimmed.match(/^\/care(@\w+)?(?:\s+([\s\S]+))?$/i);
      const arg = String((cm && cm[2]) || '').trim().toLowerCase();
      let msg = '';
      if (/^(?:am|morning|早|早上|出门|白天)$/i.test(arg)) {
        msg = careGuide.formatMorningRoutine();
      } else if (/^(?:pm|evening|night|晚|晚上|睡前|洗澡)$/i.test(arg)) {
        msg = careGuide.formatEveningRoutine();
      } else if (/^(?:bottles?|bottle|瓶|外观|对照|认瓶|防混|cerave)$/i.test(arg)) {
        msg = careGuide.formatBottlesCheatsheet();
      } else {
        msg = careGuide.formatAutoRoutine();
      }
      await notifier.sendTelegramMessage(msg, {
        chatId,
        replyMarkup: { inline_keyboard: careGuide.getCareButtons() },
      });
      return true;
    }
    const isWorkMode = getTelegramChatTarget() !== 'chat';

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

    // 1.5 /pos /pnl /buy /sell 持仓购入记录与实时收益计算
    if (portfolioTracker && /^\/(pos|pnl|portfolio|buy|sell)(@\w+)?(?:\s+([\s\S]+))?$/i.test(trimmed)) {
      const pm = trimmed.match(/^\/(pos|pnl|portfolio|buy|sell)(@\w+)?(?:\s+([\s\S]+))?$/i);
      const subCmd = String((pm && pm[1]) || 'pos').toLowerCase();
      let pArg = String((pm && pm[3]) || '').trim();
      try {
        if (subCmd === 'buy' || subCmd === 'sell') {
          pArg = `${subCmd} ${pArg}`.trim();
        }
        if (!pArg || /^(?:list|status|refresh|刷新|收益|持仓)$/i.test(pArg)) {
          const qInfo = await portfolioTracker.ensureLiveQuotes({ forceFresh: true });
          const rep = portfolioTracker.computeReport({ quotesMap: qInfo.map, jpyCnyRate: qInfo.jpyCnyRate });
          await notifier.sendTelegramMessage(
            '💰 持仓与实时收益：\n\n' + portfolioTracker.formatSummaryText(rep),
            {
              chatId,
              replyMarkup: buildPosReplyMarkup(),
            }
          );
          return true;
        }
        if (/^(?:buy|sell|买入|购入|卖出)$/i.test(pArg)) {
          const isSell = /^(?:sell|卖出)$/i.test(pArg);
          await notifier.sendTelegramMessage(
            isSell
              ? '🔴 记录卖出示例（可直接复制改数字）：\n• /pos_sell MX225 65000 5\n• 或 /pos sell MX225 65000 5\n• 或直接说「卖出 mx225 5口 65000」'
              : '🟢 记录买入示例（可直接复制改数字）：\n• /pos_buy MX225 59480 10\n• 或 /pos buy MX225 59480 10\n• 或直接说「记录 mx225 1口59480购入10口」',
            { chatId, replyMarkup: buildPosReplyMarkup() }
          );
          return true;
        }
        if (/^(?:history|log|logs|records|明细|流水|记录)$/i.test(pArg)) {
          const list = portfolioTracker.listTrades(10);
          const rows = list.slice(0, 6).map((t, i) => ([{
            text: `🗑 撤销 #${i + 1}（${t.name} ${t.qty}${t.unit}@${t.price}）`,
            callback_data: 'pos:del:' + t.id,
          }]));
          rows.unshift([{ text: '💰 返回持仓收益', callback_data: 'pos:refresh' }]);
          await notifier.sendTelegramMessage('📜 最近交易流水：\n' + portfolioTracker.formatHistoryText(10), {
            chatId,
            replyMarkup: { inline_keyboard: rows },
          });
          return true;
        }
        const delM = pArg.match(/^(?:del|rm|remove|delete|删除|撤销)\s+(.+)$/i);
        if (delM) {
          const r = portfolioTracker.removeTrade(delM[1].trim());
          await notifier.sendTelegramMessage(
            r.ok
              ? `🗑 已撤销交易记录：${r.removed.name}（${r.removed.symbol}）${r.removed.qty}${r.removed.unit} @ ${r.removed.price}`
              : `⚠️ ${r.error || '未找到对应记录'}`,
            { chatId }
          );
          return true;
        }
        const tradeM = pArg.match(/^(buy|sell|买入|购入|卖出)\s+([\s\S]+)$/i);
        if (tradeM) {
          const sideWord = tradeM[1].toLowerCase();
          const side = (sideWord === 'sell' || sideWord === '卖出') ? 'sell' : 'buy';
          const rest = tradeM[2].trim();
          let parsed = null;
          // 结构化：/pos buy MX225 59480 10 [备注]
          const std = rest.match(/^(\S+)\s+[¥￥$£€]?(\d+(?:,\d{3})*(?:\.\d+)?)\s+(\d+(?:\.\d+)?)(口|股|份|手)?(?:\s+([\s\S]+))?$/i);
          if (std) {
            parsed = {
              side,
              query: std[1],
              price: Number(std[2].replace(/,/g, '')),
              qty: Number(std[3]),
              unit: std[4] || '',
              note: String(std[5] || '').trim(),
              at: Date.now(),
            };
          } else {
            const nl = portfolioTracker.parseIntent ? portfolioTracker.parseIntent(`${side === 'sell' ? '卖出' : '购入'} ${rest}`) : null;
            if (nl && nl.action === 'trade') parsed = nl;
          }
          if (!parsed) {
            await notifier.sendTelegramMessage(
              '格式没看懂哦～示例：\n• /pos buy MX225 59480 10\n• /pos sell MX225 65000 5\n• 或直接说「记录 mx225 1口59480购入10口」',
              { chatId }
            );
            return true;
          }
          const rec = portfolioTracker.recordTrade({
            side: parsed.side,
            symbol: parsed.query,
            price: parsed.price,
            qty: parsed.qty,
            unit: parsed.unit,
            at: parsed.at || Date.now(),
            note: parsed.note || '',
            source: 'telegram-cmd',
          });
          if (!rec.ok) {
            await notifier.sendTelegramMessage('⚠️ 记录失败：' + (rec.error || '参数无效'), { chatId });
            return true;
          }
          const qInfo = await portfolioTracker.ensureLiveQuotes({ forceFresh: true, symbolFilter: rec.trade.symbol });
          const rep = portfolioTracker.computeReport({ quotesMap: qInfo.map, jpyCnyRate: qInfo.jpyCnyRate, symbolFilter: rec.trade.symbol });
          const verb = rec.trade.side === 'sell' ? '卖出' : '购入';
          await notifier.sendTelegramMessage(
            `✅ 已记录${verb}：${rec.trade.name}（${rec.trade.symbol}）${rec.trade.qty}${rec.trade.unit} @ ${rec.trade.price}\n\n`
            + portfolioTracker.formatSummaryText(rep),
            {
              chatId,
              replyMarkup: {
                inline_keyboard: [[
                  { text: '🔄 刷新实时收益', callback_data: 'pos:refresh' },
                  { text: '🗑 撤销这笔', callback_data: 'pos:del:' + rec.trade.id },
                ]],
              },
            }
          );
          return true;
        }
        // 单标的持仓收益查询：/pos MX225
        const qInfo = await portfolioTracker.ensureLiveQuotes({ forceFresh: true, symbolFilter: pArg });
        const rep = portfolioTracker.computeReport({ quotesMap: qInfo.map, jpyCnyRate: qInfo.jpyCnyRate, symbolFilter: pArg });
        await notifier.sendTelegramMessage('💰 持仓与实时收益：\n\n' + portfolioTracker.formatSummaryText(rep), {
          chatId,
          replyMarkup: {
            inline_keyboard: [[
              { text: '🔄 刷新实时收益', callback_data: 'pos:refresh' },
              { text: '📜 交易流水', callback_data: 'pos:history' },
            ]],
          },
        });
      } catch (err) {
        await notifier.sendTelegramMessage('处理持仓收益失败：' + ((err && err.message) || '未知错误'), { chatId });
      }
      return true;
    }

    // 1.6 /guard 锁盈抛售哨兵（固定门槛锁盈 + 移动追踪止盈）
    if (profitGuard && /^\/guard(@\w+)?(?:\s+([\s\S]+))?$/i.test(trimmed)) {
      const m = trimmed.match(/^\/guard(@\w+)?(?:\s+([\s\S]+))?$/i);
      const gArg = String((m && m[2]) || '').trim();
      const parseTok = (raw) => {
        const s = String(raw || '').trim().replace(/,/g, '');
        if (!s) return null;
        const pctM = s.match(/^([+-]?\d+(?:\.\d+)?)\s*(?:%|％)$/);
        if (pctM) return { value: Number(pctM[1]), type: 'pct' };
        const wanM = s.match(/^[¥￥$£€]?\s*([+-]?\d+(?:\.\d+)?)\s*万(?:日元|元|円)?$/);
        if (wanM) return { value: Number(wanM[1]) * 10000, type: 'pnl' };
        const curM = s.match(/^[¥￥$£€]\s*([+-]?\d+(?:\.\d+)?)$/) || s.match(/^([+-]?\d+(?:\.\d+)?)\s*(?:日元|円|元|美元)$/);
        if (curM) return { value: Number(curM[1]), type: 'pnl' };
        const numM = s.match(/^([+-]?\d+(?:\.\d+)?)$/);
        if (numM) return { value: Number(numM[1]), type: 'price' };
        return null;
      };
      try {
        if (!gArg || /^(?:list|status|show|查看|列表)$/i.test(gArg)) {
          if (marketWatch && profitGuard.listRules().length) {
            await marketWatch.refreshAll({ emitAlerts: false, forceFresh: true }).catch(() => {});
          }
          const rules = profitGuard.listRules();
          await notifier.sendTelegramMessage('🛡 锁盈抛售哨兵状态：\n\n' + profitGuard.formatListText(), {
            chatId,
            replyMarkup: buildGuardReplyMarkup(rules),
          });
          return true;
        }
        if (/^(?:add|fixed|trail|trailing)$/i.test(gArg)) {
          const isTrail = /^(?:trail|trailing)$/i.test(gArg);
          let sampleSym = 'MX225';
          try {
            if (portfolioTracker) {
              const rep = portfolioTracker.computeReport();
              if (rep && rep.positions && rep.positions[0]) sampleSym = rep.positions[0].name || rep.positions[0].symbol;
            }
          } catch {}
          await notifier.sendTelegramMessage(
            isTrail
              ? `🛡 新增【追踪止盈】哨兵用法（涨不封顶，回撤锁盈）：\n• /guard_trail ${sampleSym} 8% 1.5%（到+8%上膛，高点回撤1.5%报警卖）\n• /guard_trail ${sampleSym} 10% 2% 8%（带+8%硬保底线）\n• 或直接说「${sampleSym} 收益到8%激活，回撤1.5%追踪止盈」`
              : `🛡 新增【固定门槛锁盈】哨兵用法（达标上膛，跌破报警卖）：\n• /guard_add ${sampleSym} 10% 9.5%（到+10%上膛，跌破+9.5%报警卖）\n• /guard_add ${sampleSym} 60000円 55000円（按浮盈金额）\n• /guard_add ${sampleSym} 66000 65500（按绝对价格）\n• 或直接说「${sampleSym} 收益到10%上膛，跌破9.5%报警抛售」`,
            { chatId, replyMarkup: buildGuardReplyMarkup(profitGuard.listRules()) }
          );
          return true;
        }
        const testM = gArg.match(/^test(?:\s+(.+))?$/i);
        if (testM) {
          const ev = profitGuard.buildTestAlert((testM[1] || '').trim());
          if (typeof dispatchProfitGuardTest === 'function') {
            await dispatchProfitGuardTest(ev);
          } else {
            await notifier.sendTelegramMessage(`${ev.title}\n\n${ev.body}`, { chatId });
          }
          return true;
        }
        const delM = gArg.match(/^(?:del|rm|remove|delete|删除|移除)\s+(.+)$/i);
        if (delM) {
          const r = profitGuard.removeRule(delM[1].trim());
          await notifier.sendTelegramMessage(r.ok ? `🗑 已移除锁盈哨兵：${r.removed.name}（${r.removed.id}）` : `⚠️ ${r.error}`, { chatId });
          return true;
        }
        const pauseM = gArg.match(/^(?:pause|stop|暂停|停止)\s+(.+)$/i);
        if (pauseM) {
          const r = profitGuard.pauseRule(pauseM[1].trim());
          await notifier.sendTelegramMessage(r.ok ? `⏸ 已暂停 ${r.rule.name} 的锁盈哨兵` : `⚠️ ${r.error}`, { chatId });
          return true;
        }
        const rearmM = gArg.match(/^(?:rearm|resume|arm|重防|重新布防|恢复)\s+(.+)$/i);
        if (rearmM) {
          const r = profitGuard.rearmRule(rearmM[1].trim());
          await notifier.sendTelegramMessage(r.ok ? `🔄 已重新布防 ${r.rule.name} 的锁盈哨兵` : `⚠️ ${r.error}`, { chatId });
          return true;
        }
        if (/^(?:edit|modify|修改|编辑)$/i.test(gArg)) {
          const rules = profitGuard.listRules();
          if (rules.length === 1) {
            const panel = buildGuardEditPanel(rules[0]);
            await notifier.sendTelegramMessage(panel.text, { chatId, replyMarkup: panel.replyMarkup });
          } else {
            const sample = rules[0] ? rules[0].name : 'MX225';
            await notifier.sendTelegramMessage(
              `✏️ 修改锁盈哨兵用法：\n• /guard_edit ${sample} 10% 1.5%（修改激活线与回撤/保护线）\n• 或直接点下方各标的的「✏️ 修改」按钮一键微调`,
              { chatId, replyMarkup: buildGuardReplyMarkup(rules) }
            );
          }
          return true;
        }
        const editM = gArg.match(/^(?:edit|modify|update|set|修改|编辑)\s+(\S+)(?:\s+(fixed|trail|trailing))?\s+(\S+)(?:\s+(\S+))?(?:\s+(\S+))?$/i);
        if (editM) {
          const targetQ = editM[1];
          const modeWord = editM[2] ? editM[2].toLowerCase() : '';
          const t1 = parseTok(editM[3]);
          const t2 = editM[4] ? parseTok(editM[4]) : null;
          const t3 = editM[5] ? parseTok(editM[5]) : null;
          if (!t1) {
            await notifier.sendTelegramMessage('⚠️ 修改参数格式不对，示例：/guard_edit MX225 10% 1.5%', { chatId });
            return true;
          }
          const curRule = profitGuard.listRules().find((x) => x.id === targetQ || x.name.toLowerCase() === targetQ.toLowerCase() || x.symbol.toLowerCase() === targetQ.toLowerCase());
          const modeNext = modeWord ? ((modeWord === 'trail' || modeWord === 'trailing') ? 'trailing' : 'fixed') : (curRule ? curRule.mode : 'trailing');
          const r = profitGuard.updateRule(targetQ, {
            mode: modeNext,
            metricType: t1.type,
            armValue: t1.value,
            trailDrop: modeNext === 'trailing' && t2 ? Math.abs(t2.value) : undefined,
            floorValue: modeNext === 'fixed' ? (t2 ? t2.value : null) : (t3 ? t3.value : undefined),
          });
          if (!r.ok) {
            await notifier.sendTelegramMessage('⚠️ 修改失败：' + (r.error || '未找到规则'), { chatId });
            return true;
          }
          const panel = buildGuardEditPanel(r.rule);
          await notifier.sendTelegramMessage('✅ 已修改完成！\n\n' + panel.text, { chatId, replyMarkup: panel.replyMarkup });
          return true;
        }
        const addM = gArg.match(/^(add|fixed|trail|trailing)\s+(\S+)\s+(\S+)(?:\s+(\S+))?(?:\s+(\S+))?$/i);
        if (addM) {
          const modeWord = addM[1].toLowerCase();
          const mode = (modeWord === 'trail' || modeWord === 'trailing') ? 'trailing' : 'fixed';
          const symQ = addM[2];
          const t1 = parseTok(addM[3]);
          const t2 = addM[4] ? parseTok(addM[4]) : null;
          const t3 = addM[5] ? parseTok(addM[5]) : null;
          if (!t1) {
            await notifier.sendTelegramMessage('阈值格式不对哦～示例：\n• /guard add MX225 10% 9.5%\n• /guard trail MX225 8% 1.5%\n• /guard add 1346.T 66000 65500', { chatId });
            return true;
          }
          const metricType = t1.type;
          const r = profitGuard.addRule({
            symbol: symQ,
            mode,
            metricType,
            armValue: t1.value,
            floorValue: mode === 'fixed' ? (t2 ? t2.value : null) : (t3 ? t3.value : null),
            trailDrop: mode === 'trailing' ? (t2 ? Math.abs(t2.value) : null) : null,
          });
          if (!r.ok) {
            await notifier.sendTelegramMessage('⚠️ 设置锁盈哨兵失败：' + (r.error || '参数无效'), { chatId });
            return true;
          }
          const rule = r.rule;
          const floor = profitGuard.computeEffectiveFloor(rule);
          const fmt = (v) => (rule.metricType === 'pct' ? `${v >= 0 ? '+' : ''}${Number(v).toFixed(2)}%` : `${v}`);
          const bufTip = r.autoBuffered ? '\n💡 未指定保护线，已自动预留防抖缓冲防微震洗出。' : '';
          await notifier.sendTelegramMessage(
            `🛡 已启用「${mode === 'trailing' ? '追踪止盈' : '固定锁盈'}」哨兵：\n`
            + `• 标的：${rule.name}（${rule.symbol}）｜ ID: ${rule.id}\n`
            + `• 达标上膛：${fmt(rule.armValue)}\n`
            + (mode === 'trailing' ? `• 高点回撤触发：${rule.trailDrop}${rule.metricType === 'pct' ? '%' : ''}\n` : '')
            + `• 当前保护线：${fmt(floor)}\n`
            + `• 当前状态：${rule.state === 'armed' ? '🎯 已上膛（30秒高频盯盘中）' : '👀 蹲守中'}\n`
            + `• 警报通道：Telegram 卡片 + Bark 强响 + 桌面大肥鱼口癖语音${bufTip}`,
            {
              chatId,
              replyMarkup: {
                inline_keyboard: [[
                  { text: '🔄 查看哨兵', callback_data: 'grd:refresh' },
                  { text: '🗑 移除', callback_data: 'grd:del:' + rule.id },
                ]],
              },
            }
          );
          return true;
        }
        await notifier.sendTelegramMessage(
          '🛡 锁盈抛售哨兵用法：\n'
          + '• /guard — 查看全部哨兵状态\n'
          + '• /guard add MX225 10% 9.5% — 固定锁盈（到10%上膛，跌破9.5%报警卖）\n'
          + '• /guard trail MX225 8% 1.5% — 追踪止盈（到8%上膛，高点回撤1.5%报警卖）\n'
          + '• /guard test MX225 — 演练一次三联强警报\n'
          + '• /guard pause|rearm|del <标的或ID>',
          { chatId }
        );
      } catch (err) {
        await notifier.sendTelegramMessage('处理锁盈哨兵失败：' + ((err && err.message) || '未知错误'), { chatId });
      }
      return true;
    }

    // 1.7 /kabu UFJ kabuステーション 安全交易网关（若本机处于 standby 则自动透明代理至 Mac mini 主节点）
    const useMacKabuProxy = () => Boolean(kabuGateway && kabuGateway.config && kabuGateway.config.enabled === false);
    const callMacKabuApi = async (pathname, method = 'GET', bodyObj = null, timeoutMs = 15000) => {
      const opts = { method, headers: {}, signal: AbortSignal.timeout(timeoutMs) };
      if (bodyObj !== null && method !== 'GET') {
        opts.headers['Content-Type'] = 'application/json';
        opts.body = JSON.stringify(bodyObj);
      }
      const resp = await fetch(`http://192.168.1.11:18790${pathname}`, opts);
      return await resp.json().catch(() => ({ ok: false, error: `Mac kabu HTTP ${resp.status}` }));
    };

    if (kabuGateway && /^\/kabu(@\w+)?(?:\s+([\s\S]+))?$/i.test(trimmed)) {
      const m = trimmed.match(/^\/kabu(@\w+)?(?:\s+([\s\S]+))?$/i);
      const kArg = String((m && m[2]) || '').trim();
      const kbRows = [[
        { text: '🔄 刷新绿灯状态', callback_data: 'kabu:status' },
        { text: '📥 同步实盘持仓', callback_data: 'kabu:sync' },
      ], [
        { text: '🧪 验证端口测试', callback_data: 'kabu:sim' },
        { text: '⛔ 紧急熔断停止', callback_data: 'kabu:stop' },
      ]];
      try {
        if (!kArg || /^status|状态$/i.test(kArg)) {
          if (useMacKabuProxy()) {
            const d = await callMacKabuApi('/api/kabu/dashboard?env=live');
            const msg = d && d.ok
              ? `🟢 UFJ kabu 网关在线（Mac mini UTM 虚拟机主节点）\n• 现物+保证金总资产：¥${Math.round((d.overview && d.overview.totalEquityJpy) || 0).toLocaleString()}\n• 信用新建余力：¥${Math.round((d.overview && d.overview.marginBuyingPowerJpy) || 0).toLocaleString()}`
              : `⚠️ Mac mini UFJ 网关状态异常：${(d && d.error) || '请检查虚拟机 kabuステーション'}`;
            await notifier.sendTelegramMessage(msg, { chatId, replyMarkup: { inline_keyboard: kbRows } });
            return true;
          }
          await notifier.sendTelegramMessage(await kabuGateway.formatStatusText(), {
            chatId,
            replyMarkup: { inline_keyboard: kbRows },
          });
          return true;
        }
        if (/^sync|同步$/i.test(kArg)) {
          const ov = useMacKabuProxy()
            ? ((await callMacKabuApi('/api/kabu/dashboard?env=live')) || {}).overview
            : await kabuGateway.fetchOverview('live');
          await notifier.sendTelegramMessage(kabuGateway.formatOverviewText(ov || { ok: false, error: 'Mac mini 同步失败' }), {
            chatId,
            replyMarkup: { inline_keyboard: kbRows },
          });
          return true;
        }
        if (/^sim|test|验证$/i.test(kArg)) {
          const ov = useMacKabuProxy()
            ? ((await callMacKabuApi('/api/kabu/dashboard?env=sim')) || {}).overview
            : await kabuGateway.fetchOverview('sim');
          await notifier.sendTelegramMessage(kabuGateway.formatOverviewText(ov || { ok: false, error: 'Mac mini 验证端口失败' }), {
            chatId,
            replyMarkup: { inline_keyboard: kbRows },
          });
          return true;
        }
        if (/^scan|advisor|策略|建议|体检$/i.test(kArg)) {
          if (!kabuAdvisor) {
            await notifier.sendTelegramMessage('⚠️ 当前节点未挂载 kabu 策略顾问。', { chatId });
            return true;
          }
          const r = useMacKabuProxy()
            ? await callMacKabuApi('/api/kabu/advisor/scan', 'POST', { env: 'live', includeDrill: true }, 18000)
            : await kabuAdvisor.runScan({ env: 'live', manual: true, includeDrill: true });
          if (!r || !r.ok) {
            await notifier.sendTelegramMessage(`⚠️ 策略体检失败：${(r && r.error) || '未知错误'}`, { chatId });
            return true;
          }
          const cards = (r.newCards && r.newCards.length) ? r.newCards : (r.state && r.state.adviceCards || []).slice(0, 2);
          if (!cards.length) {
            await notifier.sendTelegramMessage(`✅ 策略扫描完成（${(r.session && r.session.label) || '盘中'}），当前无触发信号。\n• 信用新建余力：¥${Math.round((r.marginSummary && r.marginSummary.marginBuyingPowerJpy) || 0).toLocaleString()}`, { chatId });
            return true;
          }
          for (const c of cards.slice(0, 2)) {
            await notifier.sendTelegramMessage(kabuAdvisor.formatAdviceTelegramText(c), {
              chatId,
              replyMarkup: kabuAdvisor.buildAdviceTelegramMarkup(c),
            });
          }
          return true;
        }
        const shortM = kArg.match(/^(short|cover|空|平空)(?:\s+(\S+)(?:\s+(\d+))?(?:\s+(sim|live))?)?$/i);
        if (shortM) {
          const isCover = /^(cover|平空)$/i.test(shortM[1]);
          const sym = shortM[2];
          if (!sym) {
            await notifier.sendTelegramMessage(
              isCover
                ? '🛡️ 手动信用平空（返済買）示范：\n• `/kabu_cover 1346 1`（默认 18081 模拟验证）\n• `/kabu_cover 1346 1 live`（生成 18080 实盘 3 分钟确认草案，需解锁）'
                : '🔻 手动信用做空（新規売 · 一般信用デイトレ）示范：\n• `/kabu_short 1346 1`（默认 18081 模拟验证，自动附 +1.5% 硬止损参考）\n• `/kabu_short 1346 1 live`（生成 18080 实盘 3 分钟确认草案）',
              { chatId }
            );
            return true;
          }
          const qty = Math.max(1, Number(shortM[3]) || 1);
          const env = (shortM[4] || 'sim').toLowerCase() === 'live' ? 'live' : 'sim';
          const bRes = useMacKabuProxy()
            ? await callMacKabuApi(`/api/kabu/board?symbol=${encodeURIComponent(sym)}&env=live`).catch(() => null)
            : await kabuGateway.fetchBoard(sym, 'live').catch(() => null);
          const refPx = (bRes && bRes.ok && bRes.board && bRes.board.currentPrice) || 0;
          const propBody = {
            env,
            symbol: sym,
            tradeAction: isCover ? 'margin_cover' : 'margin_short',
            qty,
            price: refPx,
            orderType: refPx > 0 ? 'limit' : 'market',
            marginTradeType: 3,
            reason: isCover ? 'tg-manual-cover' : 'tg-manual-short',
          };
          const prop = useMacKabuProxy()
            ? await callMacKabuApi('/api/kabu/proposal', 'POST', propBody)
            : kabuGateway.createOrderProposal(propBody);
          if (!prop.ok) {
            await notifier.sendTelegramMessage(prop.error, { chatId });
            return true;
          }
          const p = prop.proposal;
          await notifier.sendTelegramMessage(
            `🟣 UFJ 手动二次确认单（${p.env === 'live' ? '本番实盘 18080' : '検証模拟 18081'} · 3分钟有效）\n`
            + `• 动作：${p.actionLabel}（${p.marginTradeLabel}）\n`
            + `• 标的：${p.symbol} × ${p.qty} 口\n`
            + `• 价格：${p.orderType === 'limit' ? '指値 ¥' + p.price.toLocaleString() : '成行'}（约 ¥${p.estAmount.toLocaleString()}）\n`
            + (p.stopLossPrice > 0 ? `• 🛑 强制参考硬止损：¥${p.stopLossPrice.toLocaleString()}（+1.5%）\n` : '')
            + `⚠️ 本草案绝不自动执行，请核对后手动点击确认或取消：`,
            {
              chatId,
              replyMarkup: {
                inline_keyboard: [[
                  { text: '🔴 手动确认发单', callback_data: 'kabu:confirm:' + p.token },
                  { text: '❌ 取消放弃', callback_data: 'kabu:cancel:' + p.token },
                ]],
              },
            }
          );
          return true;
        }
        if (/^stop|freeze|熔断|停止$/i.test(kArg)) {
          const r = await kabuGateway.emergencyStop();
          await notifier.sendTelegramMessage(`⛔ UFJ 网关紧急熔断已生效：\n• ${r.note}\n• 发 /kabu unfreeze 可解除冻结`, { chatId });
          return true;
        }
        if (/^unfreeze|resume|解冻$/i.test(kArg)) {
          kabuGateway.unfreeze();
          await notifier.sendTelegramMessage('✅ 已解除 UFJ 网关熔断冻结（实盘下单仍需二次按钮确认）。', { chatId });
          return true;
        }
        const realM = kArg.match(/^real\s+(on|off)$/i);
        if (realM) {
          const on = realM[1].toLowerCase() === 'on';
          kabuGateway.setRealOrderEnabled(on);
          await notifier.sendTelegramMessage(
            on
              ? '⚡ 已解锁 UFJ 半自动实盘下单权限（仍受白名单 + 资金笼子限额 + 手机二次按钮确认三重保护）。'
              : '🔒 已切回 UFJ 安全只读/模拟模式。',
            { chatId }
          );
          return true;
        }
        await notifier.sendTelegramMessage(await kabuGateway.formatStatusText(), {
          chatId,
          replyMarkup: { inline_keyboard: kbRows },
        });
      } catch (err) {
        await notifier.sendTelegramMessage('UFJ 网关操作异常：' + ((err && err.message) || '未知错误'), { chatId });
      }
      return true;
    }

    // 1.8 /ritual 盘前作战简报 (08:45 JST) & 收盘盈亏复盘卡 (15:40 JST)
    if (marketRitual && /^\/ritual(@\w+)?(?:\s+([\s\S]+))?$/i.test(trimmed)) {
      const m = trimmed.match(/^\/ritual(@\w+)?(?:\s+([\s\S]+))?$/i);
      const rArg = String((m && m[2]) || '').trim().toLowerCase();
      const rRows = [[
        { text: '🌅 演练盘前简报', callback_data: 'ritual:pre' },
        { text: '🌇 演练收盘复盘', callback_data: 'ritual:post' },
      ], [
        { text: marketRitual.isEnabled() ? '🔕 暂停每日战报' : '🔔 开启每日战报', callback_data: 'ritual:toggle' },
      ]];
      try {
        if (!rArg || rArg === 'status') {
          await notifier.sendTelegramMessage(marketRitual.formatStatusText(), {
            chatId,
            replyMarkup: { inline_keyboard: rRows },
          });
          return true;
        }
        if (rArg === 'pre') {
          const brief = await marketRitual.buildPreMarketBrief({ force: true });
          await notifier.sendTelegramMessage(brief.text, { chatId, replyMarkup: brief.replyMarkup });
          return true;
        }
        if (rArg === 'post') {
          const rev = await marketRitual.buildPostMarketReview({ force: true });
          await notifier.sendTelegramMessage(rev.text, { chatId, replyMarkup: rev.replyMarkup });
          return true;
        }
        if (rArg === 'toggle' || rArg === 'on' || rArg === 'off') {
          const next = rArg === 'on' ? true : (rArg === 'off' ? false : !marketRitual.isEnabled());
          marketRitual.setEnabled(next);
          await notifier.sendTelegramMessage(
            next ? '🔔 已开启工作日 08:45 盘前作战简报 & 15:40 收盘盈亏复盘！' : '🔕 已暂停每日盘前/收盘自动战报。',
            { chatId }
          );
          return true;
        }
      } catch (err) {
        await notifier.sendTelegramMessage('生成盘前/收盘战报失败：' + ((err && err.message) || '未知错误'), { chatId });
      }
      return true;
    }

    // 1.9 /scan 日本生活单据拍照识别使用说明
    if (docScanner && /^\/scan(@\w+)?(?:\s+[\s\S]*)?$/i.test(trimmed)) {
      await notifier.sendTelegramMessage(
        '📄 日本生活单据拍照一键入日历/提醒：\n'
        + '• 直接在 Telegram 发一张单据照片（粗大回收券、换机通知、不在票、医院/役所预约单、水电账单），附言写「识别」即可自动提取日期/时间/番号/地点！\n'
        + '• 或者直接发图后，点底部弹出的「📄 识别单据入日历/提醒」按钮。\n'
        + '• 识别到地点时会自动生成带精确到达时间的 Google Maps 路线写入 iCloud 日历！',
        { chatId }
      );
      return true;
    }

    // 1.95 /mail & /pkg Gmail 整理归档 + 快递双路追踪（含去重语音吐槽与置き配识图定位）
    if (mailParcel) {
      const mSetup = trimmed.match(/^\/mail[_ ]?setup(@\w+)?(?:\s+([\s\S]+))?$/i);
      if (mSetup) {
        const rawArg = String(mSetup[2] || '').trim();
        const snap = mailParcel.getSnapshot();
        const accts = (snap.config && snap.config.gmailAccounts) || [];
        if (!rawArg) {
          const boundBlock = accts.length
            ? ('\n\n📬 当前已绑定邮箱（支持同时绑多个，重复执行 /mail_setup 会新增而不会覆盖旧号）：\n'
              + accts.map((a, i) => `${i + 1}. ${a.alias}：${a.email}（${a.maskedPassword}）`).join('\n')
              + '\n移除账号：/mail_setup del <序号或邮箱>')
            : '';
          await notifier.sendTelegramMessage(
            '🔐 绑定多邮箱 IMAP 安全管家（支持 Gmail / QQ / Foxmail / 网易163·126 / iCloud / Yahoo JP 及自定义 IMAP，¥0 免费、绝不删信/发信）：\n\n'
            + '• Gmail / iCloud：在账号安全里开启两步验证 → 生成 16 位应用专用密码\n'
            + '• QQ / 网易163·126：在网页版邮箱「设置 → POP3/IMAP」开启 IMAP 服务并获取授权码\n'
            + '• 按格式发给我（系统自动识别常见邮箱服务器，自建域名邮箱可在末尾附加 imap.域名:993）：\n'
            + '/mail_setup 邮箱@gmail.com abcd efgh ijkl mnop 主号\n'
            + '/mail_setup 123456@qq.com 你的QQ授权码 QQ邮箱\n'
            + '/mail_setup me@mydomain.com 密码 公司邮 imap.mydomain.com:993\n'
            + '（注：微软个人版 Outlook/Hotmail 已停用应用密码 IMAP 暂不支持；绑定完建议顺手删掉含密码的消息）' + boundBlock,
            { chatId }
          );
          return true;
        }
        const delM = rawArg.match(/^(?:del|rm|remove|删除|移除)\s+(.+)$/i);
        if (delM) {
          const r = mailParcel.removeGmailAccount(delM[1].trim());
          await notifier.sendTelegramMessage(
            r.ok ? `🗑 已解绑邮箱：${r.removed.alias}（${r.removed.email}），剩余 ${r.remaining} 个已绑定邮箱。` : `⚠️ ${r.error}`,
            { chatId }
          );
          return true;
        }
        const toks = rawArg.split(/\s+/).filter(Boolean);
        const email = toks[0] || '';
        // Support both Gmail 4x4 spaced app passwords and single-token QQ/163/iCloud/custom auth codes
        let appPw = '';
        let alias = '';
        let imapHost = '';
        let imapPort = 0;
        let idx = 1;
        if (toks.length >= 5 && toks.slice(1, 5).every((t) => /^[a-zA-Z0-9]{4}$/.test(t))) {
          appPw = toks.slice(1, 5).join('');
          idx = 5;
        } else if (toks[1]) {
          appPw = toks[1];
          idx = 2;
        }
        const tailToks = toks.slice(idx);
        const aliasParts = [];
        for (const t of tailToks) {
          const hm = t.match(/^([a-z0-9.-]+\.[a-z]{2,})(?::(\d{2,5}))?$/i);
          if (hm && !imapHost) {
            imapHost = hm[1];
            if (hm[2]) imapPort = Number(hm[2]) || 993;
          } else {
            aliasParts.push(t);
          }
        }
        alias = aliasParts.join(' ').trim();
        if (!/@/.test(email) || appPw.length < 6) {
          await notifier.sendTelegramMessage('⚠️ 格式不对哦～示范：\n/mail_setup yourname@qq.com 授权码 QQ主号\n或 /mail_setup yourname@gmail.com abcd efgh ijkl mnop 主号', { chatId });
          return true;
        }
        const addRes = mailParcel.addOrUpdateGmailAccount({ email, appPassword: appPw, alias, imapHost, imapPort });
        if (!addRes || !addRes.ok) {
          await notifier.sendTelegramMessage('⚠️ 保存失败：' + ((addRes && addRes.error) || ''), { chatId });
          return true;
        }
        await notifier.sendTelegramMessage(`🔐 已${addRes.updated ? '更新' : '新增'}邮箱（${addRes.provider || 'IMAP'} · ${addRes.imapHost}:${addRes.imapPort}，当前共 ${addRes.total} 个），正在测试连接…`, { chatId, silent: true });
        const testRes = await mailParcel.testGmailConnection(email);
        if (testRes && testRes.ok) {
          await notifier.sendTelegramMessage(
            `✅ ${addRes.provider || 'IMAP'} 邮箱连接成功！（${testRes.alias || ''} ${testRes.email}，近 7 天收件箱共 ${testRes.recentCount} 封｜当前共绑定 ${addRes.total} 个邮箱）\n`
            + `💡 安全建议：顺手把上面含授权码/密码的那条聊天记录删掉即可。\n`
            + '点下方即可立即巡检抓快递 & 预览分类归档！',
            {
              chatId,
              replyMarkup: {
                inline_keyboard: [[
                  { text: '🧹 巡检全部邮箱 & 预览归档', callback_data: 'mp:clean' },
                  { text: '📦 查看在途快递', callback_data: 'pkg:list' },
                ]],
              },
            }
          );
        } else {
          await notifier.sendTelegramMessage(`⚠️ ${email} 连接测试失败：${(testRes && testRes.error) || '请确认已开启 IMAP 服务并填写正确的授权码 / 应用专用密码'}`, { chatId });
        }
        return true;
      }

      const mMail = trimmed.match(/^\/mail(?:_(clean|scan|digest))?(@\w+)?(?:\s+([\s\S]+))?$/i);
      if (mMail) {
        const sub = String(mMail[1] || mMail[3] || '').trim();
        const subLow = sub.toLowerCase();
        if (mMail[1] === 'digest' || /^(?:digest|汇总|汇报)/i.test(subLow)) {
          const r = mailParcel.flushMailDigestNow({ slotLabel: '手动提前汇报', emitAlert: false, clearQueue: true });
          await notifier.sendTelegramMessage(r.text, {
            chatId,
            replyMarkup: {
              inline_keyboard: [[
                { text: '🧹 立即巡检邮箱', callback_data: 'mp:clean' },
                { text: '📦 在途快递卡片', callback_data: 'pkg:list' },
              ]],
            },
          });
          return true;
        }
        if (mMail[1] || /^(?:clean|scan|整理|归档)/i.test(subLow)) {
          if (!mailParcel.isGmailConfigured()) {
            await notifier.sendTelegramMessage('✉️ 还没绑定 Gmail 应用专用密码哦～先发 /mail_setup 查看多账号 3 步绑定教程！', { chatId });
            return true;
          }
          const targetArg = mMail[1] ? String(mMail[3] || '').trim() : sub.replace(/^(?:clean|scan|整理|归档)\s*/i, '').trim();
          await notifier.sendTelegramMessage(
            targetArg ? `✉️ 正在巡检指定邮箱（${targetArg}）并生成归档预览…` : '✉️ 正在同时巡检全部已绑定 Gmail 收件箱、跨账号抓快递并生成归档预览…',
            { chatId, silent: true }
          );
          const r = await mailParcel.scanGmailInbox({ targetEmail: targetArg, days: 10, maxMessages: 20, createArchivePlan: true, emitAlerts: true });
          const rows = [];
          if (r && r.ok && r.planId) {
            rows.push([
              { text: '📋 邮件快照', callback_data: 'mp:snap:' + r.planId },
              { text: '✅ 确认一键归档', callback_data: 'mp:exec:' + r.planId },
              { text: '❌ 取消', callback_data: 'mp:cancel:' + r.planId },
            ]);
          }
          rows.push([{ text: '📦 查看在途快递', callback_data: 'pkg:list' }]);
          await notifier.sendTelegramMessage(mailParcel.formatArchivePreviewText(r), {
            chatId,
            replyMarkup: { inline_keyboard: rows },
          });
          return true;
        }
        const snap = mailParcel.getSnapshot();
        const cfg = snap.config || {};
        const accts = Array.isArray(cfg.gmailAccounts) ? cfg.gmailAccounts : [];
        const digestDesc = cfg.digestScheduleEnabled !== false
          ? `定时汇总（每日 ${(cfg.digestTimes || ['12:40', '18:00']).join(' / ')} · 待汇报 ${snap.pendingDigestCount || 0} 封）`
          : '即时推送';
        const statusTxt = accts.length
          ? `✉️ Gmail 多账号管家：✅ 已绑定 ${accts.length} 个邮箱（每 ${cfg.mailIntervalMinutes} 分钟静默巡检）\n`
            + accts.map((a, i) => `  ${i + 1}. ${a.alias}：${a.email}（${a.maskedPassword}）${a.lastError ? ' ⚠️' + a.lastError : ''}`).join('\n')
            + `\n• 自动处理：${cfg.autoOrganizeNewMail ? '扫到即变已读 → 分类归档（0 删除）' : '仅巡检预览'}\n`
            + `• 汇报策略：${digestDesc}\n`
            + `• 当前在途快递：${snap.activeCount} 件\n`
          : '✉️ Gmail 邮箱管家：尚未绑定（支持同时绑定多个 Gmail，发 /mail_setup 查看教程）\n';
        await notifier.sendTelegramMessage(
          statusTxt + '\n快捷指令：/mail_digest（提前看汇总）· /mail_clean [序号或全部] · /mail_setup · /pkg',
          {
            chatId,
            replyMarkup: {
              inline_keyboard: [
                [
                  { text: `📬 提前看汇总(${snap.pendingDigestCount || 0})`, callback_data: 'mp:digest' },
                  { text: '🧹 巡检全部 & 预览归档', callback_data: 'mp:clean' },
                ],
                [{ text: '📦 在途快递卡片', callback_data: 'pkg:list' }],
              ],
            },
          }
        );
        return true;
      }

      const mPkg = trimmed.match(/^\/pkg(?:_(list|add|refresh|done|del))?(@\w+)?(?:\s+([\s\S]+))?$/i);
      if (mPkg) {
        const subCmd = String(mPkg[1] || '').toLowerCase();
        const arg = String(mPkg[3] || '').trim();
        const sub = subCmd || (arg.split(/\s+/)[0] || '').toLowerCase();

        if (subCmd === 'list' || (!subCmd && /^(?:list|all|全部|已拉取|明细)$/i.test(sub))) {
          const includeDone = /all|全部|历史/i.test(arg);
          await mailParcel.hydrateParcelSummaries();
          const snap = mailParcel.getSnapshot();
          const shown = includeDone ? (snap.parcels || []) : (snap.parcels || []).filter((p) => !p.done);
          const rows = [[
            { text: '🔄 刷新全部物流', callback_data: 'pkg:refresh:ALL' },
            { text: '✉️ 从 Gmail 抓新单', callback_data: 'mp:clean' },
          ]];
          shown.slice(0, 5).forEach((p, idx) => {
            const rBtns = [
              { text: `🔄 #${idx + 1}`, callback_data: 'pkg:refresh:' + p.id },
              { text: `✅ 签收 #${idx + 1}`, callback_data: 'pkg:done:' + p.id },
            ];
            if (p.gmailUid || p.gmailSnippet || p.gmailSubject) {
              rBtns.push({ text: `📄 快照 #${idx + 1}`, callback_data: 'pkg:mail:' + p.id });
            }
            rows.push(rBtns);
          });
          await notifier.sendTelegramMessage(
            `📦 已拉取快递详单（共 ${shown.length} 件 · 含发出方与邮件货物摘要）：\n\n`
            + mailParcel.formatParcelsBriefText({ includeDone })
            + '\n\n💡 发 /pkg_list all 可含已签收历史 ｜ 点下方按钮看原邮件快照或刷物流',
            { chatId, replyMarkup: { inline_keyboard: rows } }
          );
          return true;
        }

        if (subCmd === 'add' || (!subCmd && /^add$/i.test(sub))) {
          const rest = subCmd === 'add' ? arg : arg.replace(/^add\s*/i, '').trim();
          if (!rest) {
            await notifier.sendTelegramMessage(
              '📦 手动录入快递追踪（若 Gmail 早就自动抓过，会智能合并并触发大肥鱼语音吐槽哦～）：\n'
              + '示范（点按可复制修改）：\n'
              + '/pkg_add 412345678901 爱丽思小循环扇\n'
              + '/pkg_add 1234-5678-9012 佐川 浴室角架\n'
              + '📸 也可以直接把快递员发的置き配照片发给我（附言写「放哪了」或点图片下方定位按钮），自动看图告诉你放门口还是邮箱！',
              { chatId }
            );
            return true;
          }
          const mNo = rest.match(/([A-Za-z]{0,2}\d[\d\-‐‑]{7,16}\d[A-Za-z]{0,2})/);
          if (!mNo) {
            await notifier.sendTelegramMessage('⚠️ 没识别出有效快递单号～示范：/pkg_add 412345678901 商品名', { chatId });
            return true;
          }
          const no = mNo[1];
          const note = rest.replace(no, '').trim();
          const res = await mailParcel.addParcel({ trackingNo: no, itemName: note, source: 'manual', emitVoice: true });
          if (!res || !res.ok) {
            await notifier.sendTelegramMessage('⚠️ 录入失败：' + ((res && res.error) || '无效单号'), { chatId });
            return true;
          }
          if (res.duplicate) {
            await notifier.sendTelegramMessage(
              `💡 已自动去重（不建重复卡片，并已触发大肥鱼语音提示）：\n${res.duplicateVoice}\n\n${mailParcel.formatParcelLine(res.parcel)}`,
              {
                chatId,
                replyMarkup: {
                  inline_keyboard: [[
                    { text: '🔄 立即刷物流', callback_data: 'pkg:refresh:' + res.parcel.id },
                    { text: '✅ 标已签收', callback_data: 'pkg:done:' + res.parcel.id },
                  ]],
                },
              }
            );
            return true;
          }
          await notifier.sendTelegramMessage(
            `✅ 已手动加入快递追踪卡片：\n${mailParcel.formatParcelLine(res.parcel)}`,
            {
              chatId,
              replyMarkup: {
                inline_keyboard: [
                  [{ text: '🔗 打开官网查单', url: res.parcel.trackUrl }],
                  [
                    { text: '🔄 刷新物流', callback_data: 'pkg:refresh:' + res.parcel.id },
                    { text: '✅ 标已签收', callback_data: 'pkg:done:' + res.parcel.id },
                  ],
                ],
              },
            }
          );
          return true;
        }

        if (subCmd === 'refresh' || (!subCmd && /^(?:refresh|刷新)$/i.test(sub))) {
          await notifier.sendTelegramMessage('📦 正在查询黑猫/佐川/日本郵便最新物流节点，稍等几秒…', { chatId, silent: true });
          await mailParcel.refreshAllParcels({ emitAlerts: false });
          await notifier.sendTelegramMessage('📦 在途快递最新状态：\n' + mailParcel.formatParcelsBriefText(), {
            chatId,
            replyMarkup: { inline_keyboard: [[{ text: '🔄 再次刷新', callback_data: 'pkg:refresh:ALL' }, { text: '✉️ 扫 Gmail 抓新单', callback_data: 'mp:clean' }]] },
          });
          return true;
        }

        if (subCmd === 'done' || (!subCmd && /^(?:done|签收)$/i.test(sub))) {
          const target = subCmd === 'done' ? (arg || '1') : (arg.replace(/^(?:done|签收)\s*/i, '').trim() || '1');
          const r = mailParcel.markParcelDone(target, true);
          await notifier.sendTelegramMessage(
            r.ok ? `✅ 已标记签收完成：${r.parcel.itemName}（${r.parcel.trackingNo}）` : '⚠️ 未找到对应快递，可先发 /pkg 查看序号。',
            { chatId }
          );
          return true;
        }

        await mailParcel.hydrateParcelSummaries();
        const snap = mailParcel.getSnapshot();
        const active = (snap.parcels || []).filter((p) => !p.done);
        const rows = [];
        rows.push([
          { text: '🔄 刷新全部物流', callback_data: 'pkg:refresh:ALL' },
          { text: '✉️ 从 Gmail 抓单', callback_data: 'mp:clean' },
        ]);
        active.slice(0, 5).forEach((p, idx) => {
          const rBtns = [
            { text: `🔄 #${idx + 1}`, callback_data: 'pkg:refresh:' + p.id },
            { text: `✅ 签收 #${idx + 1}`, callback_data: 'pkg:done:' + p.id },
          ];
          if (p.gmailUid || p.gmailSnippet || p.gmailSubject) {
            rBtns.push({ text: '📄 邮件快照', callback_data: 'pkg:mail:' + p.id });
          }
          if (p.etaDate && !p.calendarSynced) {
            rBtns.push({ text: '📅日历', callback_data: 'pkg:cal:' + p.id });
          }
          rows.push(rBtns);
        });
        await notifier.sendTelegramMessage(
          `📦 在途快递追踪卡片（共 ${active.length} 件）：\n\n` + mailParcel.formatParcelsBriefText()
          + '\n\n用法：/pkg_list（查已拉取详单）· /pkg_add <单号> [商品名] · /pkg_refresh · /pkg_done <序号>',
          { chatId, replyMarkup: { inline_keyboard: rows } }
        );
        return true;
      }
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
          if (portfolioTracker && portfolioTracker.listTrades(1).length) {
            const qInfo = portfolioTracker.getQuotesMap();
            const rep = portfolioTracker.computeReport({ quotesMap: qInfo.map, jpyCnyRate: qInfo.jpyCnyRate });
            const compactPnl = portfolioTracker.formatSummaryText(rep, { compact: true });
            if (compactPnl) sections.push({ order: 3.5, text: `💰 持仓实时盈亏：\n${compactPnl}` });
          }
          if (profitGuard && profitGuard.listRules().length) {
            const compactGrd = profitGuard.formatListText({ compact: true });
            if (compactGrd) sections.push({ order: 3.6, text: `🛡 锁盈抛售哨兵：\n${compactGrd}` });
          }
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

    // 3. /game 二游更新日历（支持 /game on|off <游戏名> [区服] 直改订阅）
    if (/^\/game(@\w+)?(?:\s+([\s\S]+))?$/i.test(trimmed)) {
      const m = trimmed.match(/^\/game(@\w+)?(?:\s+([\s\S]+))?$/i);
      const arg = String((m && m[2]) || '').trim();
      const toggleM = arg.match(/^(on|off|enable|disable|开启|打开|订阅|停用|停推|关闭)\s+(.+)$/i);
      if (toggleM) {
        const gc = typeof getGameCalendar === 'function' ? getGameCalendar() : null;
        if (gc && typeof gc.setGameSubscription === 'function') {
          const isOn = /^(on|enable|开启|打开|订阅)$/i.test(toggleM[1]);
          const parts = toggleM[2].trim().split(/\s+/);
          const r = await gc.setGameSubscription({ game: parts[0], enabled: isOn, region: parts[1] || undefined });
          await notifier.sendTelegramMessage(
            r && r.ok
              ? `🎮 已更新二游日历：${r.gameName}（${(r.regions || []).join('/')}）→ ${r.enabled ? '✅ 已开启推送' : '🔕 已停用推送'}`
              : `⚠️ ${(r && r.error) || '未识别到该游戏名称'}`,
            { chatId }
          );
          return true;
        }
      }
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

    // F. 持仓收益回调
    if (parts[0] === 'pos' && portfolioTracker) {
      const pAct = parts[1];
      const pArg = parts.slice(2).join(':');
      if (pAct === 'refresh') {
        await notifier.answerCallbackQuery(callbackQueryId, '正在刷新持仓实时收益…');
        const qInfo = await portfolioTracker.ensureLiveQuotes({ forceFresh: true });
        const rep = portfolioTracker.computeReport({ quotesMap: qInfo.map, jpyCnyRate: qInfo.jpyCnyRate });
        await notifier.sendTelegramMessage('💰 持仓与实时收益（已刷新）：\n\n' + portfolioTracker.formatSummaryText(rep), {
          chatId,
          replyMarkup: buildPosReplyMarkup(),
        });
        return true;
      }
      if (pAct === 'history') {
        await notifier.answerCallbackQuery(callbackQueryId, '正在加载交易流水…');
        const list = portfolioTracker.listTrades(10);
        const rows = list.slice(0, 6).map((t, i) => ([{
          text: `🗑 撤销 #${i + 1}（${t.name} ${t.qty}${t.unit}@${t.price}）`,
          callback_data: 'pos:del:' + t.id,
        }]));
        rows.unshift([{ text: '💰 返回持仓收益', callback_data: 'pos:refresh' }]);
        await notifier.sendTelegramMessage('📜 最近交易流水：\n' + portfolioTracker.formatHistoryText(10), {
          chatId,
          replyMarkup: { inline_keyboard: rows },
        });
        return true;
      }
      if (pAct === 'del' && pArg) {
        const r = portfolioTracker.removeTrade(pArg);
        await notifier.answerCallbackQuery(callbackQueryId, r.ok ? '已撤销该笔交易 🗑' : '记录已不存在');
        if (messageId && r.ok) {
          await notifier.editTelegramMessageText(chatId, messageId, (text || '交易记录') + '\n\n🗑 已撤销该笔记录');
        }
        return true;
      }
      return false;
    }

    // G. 锁盈抛售哨兵回调
    if (parts[0] === 'grd' && profitGuard) {
      const gAct = parts[1];
      const gId = parts.slice(2).join(':');
      if (gAct === 'refresh') {
        await notifier.answerCallbackQuery(callbackQueryId, '正在刷新锁盈哨兵状态…');
        if (marketWatch && profitGuard.listRules().length) {
          await marketWatch.refreshAll({ emitAlerts: false, forceFresh: true }).catch(() => {});
        }
        const rules = profitGuard.listRules();
        await notifier.sendTelegramMessage('🛡 锁盈抛售哨兵（已刷新）：\n\n' + profitGuard.formatListText(), {
          chatId,
          replyMarkup: buildGuardReplyMarkup(rules),
        });
        return true;
      }
      if (gAct === 'test') {
        await notifier.answerCallbackQuery(callbackQueryId, '正在演练三联锁盈抛售警报…');
        const ev = profitGuard.buildTestAlert(gId || '');
        if (typeof dispatchProfitGuardTest === 'function') {
          await dispatchProfitGuardTest(ev);
        } else {
          await notifier.sendTelegramMessage(`${ev.title}\n\n${ev.body}`, { chatId });
        }
        return true;
      }
      if (gAct === 'edit' && gId) {
        const rule = profitGuard.listRules().find((x) => x.id === gId);
        if (!rule) {
          await notifier.answerCallbackQuery(callbackQueryId, '哨兵已不存在');
          return true;
        }
        await notifier.answerCallbackQuery(callbackQueryId, '打开参数微调面板 ✏️');
        const panel = buildGuardEditPanel(rule);
        if (messageId) {
          await notifier.editTelegramMessageText(chatId, messageId, panel.text, { replyMarkup: panel.replyMarkup });
        } else {
          await notifier.sendTelegramMessage(panel.text, { chatId, replyMarkup: panel.replyMarkup });
        }
        return true;
      }
      if (gAct === 'adj' && parts.length >= 5) {
        const ruleId = parts[2];
        const field = parts[3];
        const valRaw = parts[4];
        const rule = profitGuard.listRules().find((x) => x.id === ruleId);
        if (!rule) {
          await notifier.answerCallbackQuery(callbackQueryId, '哨兵已不存在');
          return true;
        }
        const patch = {};
        if (field === 'arm') patch.armValue = Number(rule.armValue || 0) + Number(valRaw || 0);
        else if (field === 'trail') patch.trailDrop = Math.max(rule.metricType === 'pct' ? 0.5 : 100, Number(rule.trailDrop || 1.5) + Number(valRaw || 0));
        else if (field === 'floor') patch.floorValue = Number(rule.floorValue != null ? rule.floorValue : rule.armValue) + Number(valRaw || 0);
        else if (field === 'mode') patch.mode = valRaw === 'fixed' ? 'fixed' : 'trailing';
        const r = profitGuard.updateRule(ruleId, patch);
        if (!r.ok) {
          await notifier.answerCallbackQuery(callbackQueryId, '修改失败：' + (r.error || ''));
          return true;
        }
        await notifier.answerCallbackQuery(callbackQueryId, '✅ 参数已更新');
        const panel = buildGuardEditPanel(r.rule);
        if (messageId) {
          await notifier.editTelegramMessageText(chatId, messageId, panel.text, { replyMarkup: panel.replyMarkup });
        } else {
          await notifier.sendTelegramMessage(panel.text, { chatId, replyMarkup: panel.replyMarkup });
        }
        return true;
      }
      if (gAct === 'rearm' && gId) {
        const r = profitGuard.rearmRule(gId);
        await notifier.answerCallbackQuery(callbackQueryId, r.ok ? '已重新布防 🔄' : '哨兵不存在');
        if (messageId && r.ok) {
          await notifier.editTelegramMessageText(chatId, messageId, (text || '锁盈哨兵') + `\n\n🔄 已重新布防（${r.rule.name} 回到蹲守状态）`);
        }
        return true;
      }
      if (gAct === 'mute' && gId) {
        const r = profitGuard.muteRuleToday(gId);
        await notifier.answerCallbackQuery(callbackQueryId, r.ok ? '今日已静默 🔕' : '哨兵不存在');
        if (messageId && r.ok) {
          await notifier.editTelegramMessageText(chatId, messageId, (text || '锁盈哨兵') + `\n\n🔕 ${r.rule.name} 今日已静默`);
        }
        return true;
      }
      if (gAct === 'del' && gId) {
        const r = profitGuard.removeRule(gId);
        await notifier.answerCallbackQuery(callbackQueryId, r.ok ? '已移除哨兵 🗑' : '哨兵已不存在');
        if (messageId && r.ok) {
          await notifier.editTelegramMessageText(chatId, messageId, (text || '锁盈哨兵') + '\n\n🗑 已移除该锁盈哨兵');
        }
        return true;
      }
      if (gAct === 'sold' && gId) {
        const rules = profitGuard.listRules();
        const rule = rules.find((x) => x.id === gId);
        if (!rule) {
          await notifier.answerCallbackQuery(callbackQueryId, '哨兵记录已不存在');
          return true;
        }
        let note = '已暂停该哨兵';
        if (portfolioTracker) {
          const rep = portfolioTracker.computeReport({ symbolFilter: rule.symbol });
          const pos = rep && rep.positions ? rep.positions.find((p) => p.symbol === rule.symbol && p.qty > 0) : null;
          const sellPrice = rule.lastPrice || (pos && pos.livePrice) || 0;
          if (pos && pos.qty > 0 && sellPrice > 0) {
            const rec = portfolioTracker.recordTrade({
              side: 'sell',
              symbol: rule.symbol,
              name: rule.name,
              price: sellPrice,
              qty: pos.qty,
              unit: pos.unit,
              at: Date.now(),
              note: '锁盈哨兵一键卖出记账',
              source: 'profit-guard-btn',
            });
            if (rec && rec.ok) {
              note = `已记入卖出 ${pos.qty}${pos.unit} @ ${sellPrice}，并暂停哨兵`;
            }
          }
        }
        profitGuard.pauseRule(gId);
        await notifier.answerCallbackQuery(callbackQueryId, '✅ ' + note);
        if (messageId) {
          await notifier.editTelegramMessageText(chatId, messageId, (text || '锁盈哨兵') + `\n\n✅ ${note}`);
        }
        return true;
      }
      return false;
    }

    // H. UFJ kabuステーション 网关回调（本机 standby 时自动透明代理至 Mac mini 主节点）
    const useMacKabuProxyCb = () => Boolean(kabuGateway && kabuGateway.config && kabuGateway.config.enabled === false);
    const callMacKabuCbApi = async (pathname, method = 'GET', bodyObj = null, timeoutMs = 15000) => {
      const opts = { method, headers: {}, signal: AbortSignal.timeout(timeoutMs) };
      if (bodyObj !== null && method !== 'GET') {
        opts.headers['Content-Type'] = 'application/json';
        opts.body = JSON.stringify(bodyObj);
      }
      const resp = await fetch(`http://192.168.1.11:18790${pathname}`, opts);
      return await resp.json().catch(() => ({ ok: false, error: `Mac kabu HTTP ${resp.status}` }));
    };

    if (parts[0] === 'kabu' && kabuGateway) {
      const kAct = parts[1];
      const kArg = parts.slice(2).join(':');
      if (kAct === 'status') {
        await notifier.answerCallbackQuery(callbackQueryId, '正在探测 UFJ 端口状态…');
        if (useMacKabuProxyCb()) {
          const d = await callMacKabuCbApi('/api/kabu/dashboard?env=live');
          const msg = d && d.ok
            ? `🟢 UFJ kabu 网关在线（Mac mini UTM 虚拟机主节点）\n• 总资产：¥${Math.round((d.overview && d.overview.totalEquityJpy) || 0).toLocaleString()} ｜ 信用新建余力：¥${Math.round((d.overview && d.overview.marginBuyingPowerJpy) || 0).toLocaleString()}`
            : `⚠️ Mac mini UFJ 状态异常：${(d && d.error) || '请检查虚拟机'}`;
          await notifier.sendTelegramMessage(msg, { chatId });
          return true;
        }
        await notifier.sendTelegramMessage(await kabuGateway.formatStatusText(), { chatId });
        return true;
      }
      if (kAct === 'sync' || kAct === 'sim') {
        await notifier.answerCallbackQuery(callbackQueryId, kAct === 'sim' ? '正在联调验证端口…' : '正在同步 UFJ 实盘账户…');
        const env = kAct === 'sim' ? 'sim' : 'live';
        const ov = useMacKabuProxyCb()
          ? ((await callMacKabuCbApi(`/api/kabu/dashboard?env=${env}`)) || {}).overview
          : await kabuGateway.fetchOverview(env);
        await notifier.sendTelegramMessage(kabuGateway.formatOverviewText(ov || { ok: false, error: 'Mac mini 同步失败' }), { chatId });
        return true;
      }
      if (kAct === 'stop') {
        const r = await kabuGateway.emergencyStop();
        await notifier.answerCallbackQuery(callbackQueryId, '⛔ 已紧急熔断冻结');
        await notifier.sendTelegramMessage(`⛔ UFJ 网关紧急熔断已生效：\n• ${r.note}`, { chatId });
        return true;
      }
      if (kAct === 'propose_sell' && profitGuard) {
        const rule = profitGuard.listRules().find((r) => r.id === kArg);
        if (!rule) {
          await notifier.answerCallbackQuery(callbackQueryId, '对应哨兵已不存在');
          return true;
        }
        const pos = portfolioTracker ? (portfolioTracker.computeReport({ symbolFilter: rule.symbol }).positions.find((p) => p.symbol === rule.symbol && p.qty > 0) || null) : null;
        const qty = (pos && pos.qty > 0) ? pos.qty : (rule.fixedQty || 1);
        const refPrice = rule.lastPrice || (pos && pos.livePrice) || 0;
        const env = kabuGateway.config.allowRealOrder ? 'live' : 'sim';
        const propBody = {
          symbol: rule.symbol,
          side: 'sell',
          qty,
          price: refPrice,
          orderType: 'market',
          env,
          reason: `锁盈哨兵 ${rule.id} 触发抛售`,
        };
        const prop = useMacKabuProxyCb()
          ? await callMacKabuCbApi('/api/kabu/proposal', 'POST', propBody)
          : kabuGateway.createOrderProposal(propBody);
        if (!prop.ok) {
          await notifier.answerCallbackQuery(callbackQueryId, '风控拦截');
          await notifier.sendTelegramMessage(`⚠️ 无法生成 UFJ 抛售单：${prop.error}`, { chatId });
          return true;
        }
        await notifier.answerCallbackQuery(callbackQueryId, '已生成二次确认抛售单');
        const p = prop.proposal;
        await notifier.sendTelegramMessage(
          `🔴 UFJ 抛售二次确认单（${p.env === 'live' ? '本番实盘 18080' : '验证环境 18081'} · 3分钟有效）\n`
          + `• 标的：${p.symbol}（${rule.name}）\n`
          + `• 方向：现物卖出（成行）｜ 数量：${p.qty}\n`
          + `• 参考价：¥${p.price || '--'} ｜ 预估额：¥${(p.estAmount || 0).toLocaleString()}\n`
          + `• 原因：${p.reason}\n\n请确认后点击下方执行：`,
          {
            chatId,
            replyMarkup: {
              inline_keyboard: [[
                { text: '🔴 确认立即发单', callback_data: 'kabu:confirm:' + p.token },
                { text: '❌ 取消放弃', callback_data: 'kabu:cancel:' + p.token },
              ]],
            },
          }
        );
        return true;
      }
      if (kAct === 'confirm' && kArg) {
        await notifier.answerCallbackQuery(callbackQueryId, '正在向 UFJ 提交订单…');
        const res = useMacKabuProxyCb()
          ? await callMacKabuCbApi('/api/kabu/confirm', 'POST', { token: kArg }, 18000)
          : await kabuGateway.confirmAndSendOrder(kArg);
        const note = res && res.ok
          ? `✅ UFJ 下单已受理！OrderId: ${res.orderId}`
          : `❌ ${(res && res.error) || '下单失败'}`;
        if (messageId) await notifier.editTelegramMessageText(chatId, messageId, (text || 'UFJ 确认单') + '\n\n' + note);
        else await notifier.sendTelegramMessage(note, { chatId });
        return true;
      }
      if (kAct === 'cancel' && kArg) {
        if (useMacKabuProxyCb()) {
          await callMacKabuCbApi('/api/kabu/cancel', 'POST', { token: kArg }).catch(() => {});
        } else {
          kabuGateway.pendingProposals.delete(kArg);
        }
        await notifier.answerCallbackQuery(callbackQueryId, '已取消该笔交易单');
        if (messageId) await notifier.editTelegramMessageText(chatId, messageId, (text || 'UFJ 确认单') + '\n\n❌ 已取消放弃');
        return true;
      }
      return false;
    }

    // H.5 kabu 半自动策略顾问回调（只给建议 · 手动生成草案）
    if (parts[0] === 'kabuadv' && kabuAdvisor) {
      const act = parts[1] || '';
      if (act === 'scan') {
        await notifier.answerCallbackQuery(callbackQueryId, '正在执行策略体检…');
        const r = useMacKabuProxyCb()
          ? await callMacKabuCbApi('/api/kabu/advisor/scan', 'POST', { env: 'live', includeDrill: true }, 18000)
          : await kabuAdvisor.runScan({ env: 'live', manual: true, includeDrill: true });
        const c = r && r.ok && ((r.newCards && r.newCards[0]) || (r.state && r.state.adviceCards && r.state.adviceCards[0]));
        if (c) {
          await notifier.sendTelegramMessage(kabuAdvisor.formatAdviceTelegramText(c), {
            chatId,
            replyMarkup: kabuAdvisor.buildAdviceTelegramMarkup(c),
          });
        } else {
          await notifier.sendTelegramMessage(`ℹ️ 策略扫描完成：${(r && r.error) || '当前无新信号'}`, { chatId });
        }
        return true;
      }
      if (act === 'mute') {
        if (useMacKabuProxyCb()) {
          await callMacKabuCbApi('/api/kabu/advisor/dismiss', 'POST', { id: parts[2] || '', muteSymbol: parts[3] || '' }).catch(() => {});
        } else {
          kabuAdvisor.dismissAdvice({ id: parts[2] || '', muteSymbol: parts[3] || '' });
        }
        await notifier.answerCallbackQuery(callbackQueryId, '今日已静默该标的策略建议');
        if (messageId) await notifier.editTelegramMessageText(chatId, messageId, (text || '策略建议') + '\n\n🔕 今日已忽略此标的');
        return true;
      }
      if (act === 'draft') {
        const draftBody = { adviceId: parts[2] || '', routeKey: parts[3] || 'A', env: parts[4] || 'sim' };
        const res = useMacKabuProxyCb()
          ? await callMacKabuCbApi('/api/kabu/advisor/draft', 'POST', draftBody)
          : kabuAdvisor.createDraftFromAdvice(draftBody);
        if (!res.ok) {
          await notifier.answerCallbackQuery(callbackQueryId, '生成草案被拦截');
          await notifier.sendTelegramMessage(res.error || '生成草案失败', { chatId });
          return true;
        }
        const p = res.proposal;
        await notifier.answerCallbackQuery(callbackQueryId, '已生成 3 分钟手动确认草案');
        await notifier.sendTelegramMessage(
          `🟣 UFJ 策略确认单（${p.env === 'live' ? '本番实盘 18080' : '検証模拟 18081'} · 3分钟有效）\n`
          + `• 动作：${p.actionLabel}${p.marginTradeLabel ? ' · ' + p.marginTradeLabel : ''}\n`
          + `• 标的：${p.symbol} × ${p.qty} 口 @ ${p.orderType === 'limit' ? '指値 ¥' + p.price.toLocaleString() : '成行'}（约 ¥${p.estAmount.toLocaleString()}）\n`
          + (p.stopLossPrice > 0 ? `• 🛑 参考硬止损：¥${p.stopLossPrice.toLocaleString()}\n` : '')
          + `⚠️ 必须由你手动点下方按钮才会提交：`,
          {
            chatId,
            replyMarkup: {
              inline_keyboard: [[
                { text: '🔴 手动确认发单', callback_data: 'kabu:confirm:' + p.token },
                { text: '❌ 取消放弃', callback_data: 'kabu:cancel:' + p.token },
              ]],
            },
          }
        );
        return true;
      }
      return false;
    }

    // I. 盘前/收盘每日战报回调
    if (parts[0] === 'ritual' && marketRitual) {
      const rAct = parts[1];
      if (rAct === 'pre') {
        await notifier.answerCallbackQuery(callbackQueryId, '正在生成盘前作战简报…');
        const brief = await marketRitual.buildPreMarketBrief({ force: true });
        await notifier.sendTelegramMessage(brief.text, { chatId, replyMarkup: brief.replyMarkup });
        return true;
      }
      if (rAct === 'post') {
        await notifier.answerCallbackQuery(callbackQueryId, '正在生成收盘盈亏复盘…');
        const rev = await marketRitual.buildPostMarketReview({ force: true });
        await notifier.sendTelegramMessage(rev.text, { chatId, replyMarkup: rev.replyMarkup });
        return true;
      }
      if (rAct === 'toggle') {
        const next = !marketRitual.isEnabled();
        marketRitual.setEnabled(next);
        await notifier.answerCallbackQuery(callbackQueryId, next ? '🔔 已开启每日战报' : '🔕 已暂停每日战报');
        if (messageId) await notifier.editTelegramMessageText(chatId, messageId, marketRitual.formatStatusText());
        return true;
      }
      return false;
    }

    // K. Gmail 归档 & 快递追踪回调 (mp:* / pkg:*)
    if (parts[0] === 'mp' && mailParcel) {
      const mAct = parts[1];
      const mArg = parts.slice(2).join(':');
      if (mAct === 'digest') {
        await notifier.answerCallbackQuery(callbackQueryId, '📬 正在拉取待汇报邮件汇总…');
        const r = mailParcel.flushMailDigestNow({ slotLabel: '手动提前汇报', emitAlert: false, clearQueue: true });
        await notifier.sendTelegramMessage(r.text, {
          chatId,
          replyMarkup: {
            inline_keyboard: [[
              { text: '🧹 立即巡检邮箱', callback_data: 'mp:clean' },
              { text: '📦 在途快递卡片', callback_data: 'pkg:list' },
            ]],
          },
        });
        return true;
      }
      if (mAct === 'clean' || mAct === 'scan') {
        await notifier.answerCallbackQuery(callbackQueryId, '✉️ 正在巡检 Gmail 并生成归档预览…');
        const r = await mailParcel.scanGmailInbox({ days: 10, maxMessages: 25, createArchivePlan: true, emitAlerts: true });
        const rows = [];
        if (r && r.ok && r.planId) {
          rows.push([
            { text: '📋 邮件快照', callback_data: 'mp:snap:' + r.planId },
            { text: '✅ 确认一键归档', callback_data: 'mp:exec:' + r.planId },
            { text: '❌ 取消', callback_data: 'mp:cancel:' + r.planId },
          ]);
        }
        rows.push([{ text: '📦 查看在途快递', callback_data: 'pkg:list' }]);
        await notifier.sendTelegramMessage(mailParcel.formatArchivePreviewText(r), {
          chatId,
          replyMarkup: { inline_keyboard: rows },
        });
        return true;
      }
      if (mAct === 'snap' && mArg) {
        await notifier.answerCallbackQuery(callbackQueryId, '📋 正在展开待整理邮件快照…');
        const sr = mailParcel.getArchivePlanSnapshot(mArg);
        await notifier.sendTelegramMessage(
          sr && sr.ok ? sr.text : ('⚠️ ' + ((sr && sr.error) || '快照已过期')),
          {
            chatId,
            replyMarkup: sr && sr.ok ? {
              inline_keyboard: [[
                { text: '✅ 确认一键归档', callback_data: 'mp:exec:' + mArg },
                { text: '❌ 取消', callback_data: 'mp:cancel:' + mArg },
              ]],
            } : undefined,
          }
        );
        return true;
      }
      if (mAct === 'exec' && mArg) {
        await notifier.answerCallbackQuery(callbackQueryId, '🗂 正在分类归档移动邮件…');
        const r = await mailParcel.executeArchivePlan(mArg);
        if (r && r.ok) {
          const msg = `✅ Gmail 归档完成（共整理 ${r.totalMoved} 封，绝未删除任何邮件）：\n` + (r.details || []).join('\n');
          if (messageId) await notifier.editTelegramMessageText(chatId, messageId, msg);
          else await notifier.sendTelegramMessage(msg, { chatId });
        } else {
          await notifier.sendTelegramMessage('⚠️ 执行归档失败：' + ((r && r.error) || '预览已过期'), { chatId });
        }
        return true;
      }
      if (mAct === 'cancel' && mArg) {
        mailParcel.cancelArchivePlan(mArg);
        await notifier.answerCallbackQuery(callbackQueryId, '已取消归档，邮件保持原样');
        if (messageId) await notifier.editTelegramMessageText(chatId, messageId, (text || 'Gmail 归档预览') + '\n\n❌ 已取消，收件箱保持原样。');
        return true;
      }
      return false;
    }

    if (parts[0] === 'pkg' && mailParcel) {
      const pAct = parts[1];
      const pArg = parts.slice(2).join(':');
      if (pAct === 'list') {
        await notifier.answerCallbackQuery(callbackQueryId);
        const snap = mailParcel.getSnapshot();
        const active = (snap.parcels || []).filter((p) => !p.done);
        const rows = [[{ text: '🔄 全部刷物流', callback_data: 'pkg:refresh:ALL' }, { text: '✉️ 扫 Gmail', callback_data: 'mp:clean' }]];
        active.slice(0, 5).forEach((p, idx) => {
          const rb = [{ text: `🔄 #${idx + 1}`, callback_data: 'pkg:refresh:' + p.id }, { text: `✅ 签收 #${idx + 1}`, callback_data: 'pkg:done:' + p.id }];
          if (p.gmailUid || p.gmailSnippet || p.gmailSubject) rb.push({ text: '📄 邮件快照', callback_data: 'pkg:mail:' + p.id });
          rows.push(rb);
        });
        await notifier.sendTelegramMessage('📦 在途快递追踪：\n' + mailParcel.formatParcelsBriefText(), {
          chatId,
          replyMarkup: { inline_keyboard: rows },
        });
        return true;
      }
      if (pAct === 'mail' && pArg) {
        await notifier.answerCallbackQuery(callbackQueryId, '📄 正在读取原邮件快照…');
        const sr = await mailParcel.getParcelEmailSnapshot(pArg);
        await notifier.sendTelegramMessage(
          sr && sr.ok ? sr.text : ('⚠️ ' + ((sr && sr.error) || '暂无关联邮件快照')),
          { chatId }
        );
        return true;
      }
      if (pAct === 'refresh') {
        await notifier.answerCallbackQuery(callbackQueryId, '📦 正在刷新最新物流…');
        if (pArg && pArg !== 'ALL') {
          const r = await mailParcel.refreshParcel(pArg, { emitAlerts: false });
          const txt = (r && r.ok) ? ('📦 最新物流：\n' + mailParcel.formatParcelLine(r.parcel)) : ('⚠️ 刷新提示：' + ((r && r.reason) || '暂不支持自动查单，请点官网查看'));
          await notifier.sendTelegramMessage(txt, { chatId });
        } else {
          await mailParcel.refreshAllParcels({ emitAlerts: false });
          await notifier.sendTelegramMessage('📦 全部在途快递最新状态：\n' + mailParcel.formatParcelsBriefText(), { chatId });
        }
        return true;
      }
      if (pAct === 'done' && pArg) {
        const r = mailParcel.markParcelDone(pArg, true);
        await notifier.answerCallbackQuery(callbackQueryId, r.ok ? '✅ 已标记签收' : '未找到该快递');
        if (r.ok) await notifier.sendTelegramMessage(`✅ 已标记签收完成：${r.parcel.itemName}（${r.parcel.trackingNo}）`, { chatId });
        return true;
      }
      if (pAct === 'cal' && pArg && calendar) {
        const p = mailParcel.findParcelByQuery(pArg);
        if (!p || !p.etaDate) {
          await notifier.answerCallbackQuery(callbackQueryId, '该快递暂无预计送达日期');
          return true;
        }
        const hmM = String(p.etaWindow || '').match(/(\d{1,2})\s*[:：時]?/);
        const hh = hmM ? Math.min(22, Math.max(7, Number(hmM[1]))) : 9;
        const start = new Date(`${p.etaDate}T${String(hh).padStart(2, '0')}:00:00`);
        const end = new Date(start.getTime() + 2 * 3600 * 1000);
        const cRes = await calendar.addEvent({
          title: `📦 收快递：${p.itemName}`,
          start,
          end,
          notes: `快递：${p.carrier}\n单号：${p.trackingNo}\n预计时段：${p.etaWindow || '全天'}`,
        });
        if (cRes && cRes.ok) {
          p.calendarSynced = true;
          mailParcel.saveConfig({});
          await notifier.answerCallbackQuery(callbackQueryId, '📅 已写入 iCloud 日历');
          await notifier.sendTelegramMessage(`📅 已写入日历：${p.etaDate} ${String(hh).padStart(2, '0')}:00「📦 收快递：${p.itemName}」`, { chatId });
        } else {
          await notifier.answerCallbackQuery(callbackQueryId, '写入日历失败');
        }
        return true;
      }
      if (pAct === 'photo' && pArg) {
        const bufEntry = pendingScanBuffers.get(pArg);
        pendingScanBuffers.delete(pArg);
        if (!bufEntry) {
          await notifier.answerCallbackQuery(callbackQueryId, '图片缓存已过期，请重发图片');
          return true;
        }
        await notifier.answerCallbackQuery(callbackQueryId, '📸 正在看图推测放置位置…');
        await handleDeliveryPhotoMessage({
          chatId,
          buffer: bufEntry.buffer,
          mime: bufEntry.mime,
          caption: bufEntry.caption,
          notifier,
        });
        return true;
      }
      return false;
    }

    // J. 日本生活单据拍照识别回调
    if (parts[0] === 'scan' && docScanner) {
      const sAct = parts[1];
      const sTok = parts[2] || '';
      if (sAct === 'run') {
        const bufEntry = pendingScanBuffers.get(sTok);
        pendingScanBuffers.delete(sTok);
        if (!bufEntry) {
          await notifier.answerCallbackQuery(callbackQueryId, '图片缓存已过期，请重发图片');
          return true;
        }
        await notifier.answerCallbackQuery(callbackQueryId, '📄 正在识别单据…');
        await handleScannedImage({
          chatId,
          buffer: bufEntry.buffer,
          mime: bufEntry.mime,
          caption: bufEntry.caption,
          notifier,
        });
        return true;
      }
      const entry = pendingScanResults.get(sTok);
      if (!entry) {
        await notifier.answerCallbackQuery(callbackQueryId, '识别确认单已过期');
        return true;
      }
      const sr = entry.scanRes;
      const p = sr.parsed;
      if (sAct === 'bak') {
        await notifier.answerCallbackQuery(callbackQueryId, '📦 正在备份原图…');
        if (typeof entry.onArchiveBackup === 'function') await entry.onArchiveBackup();
        return true;
      }
      if (sAct === 'cal' || sAct === 'rem' || sAct === 'both') {
        const doneParts = [];
        let routeUrl = '';
        if (p.location && sr.startObj && routePlanner && typeof routePlanner.buildRouteUrl === 'function') {
          try {
            const rt = routePlanner.buildRouteUrl({
              provider: getDefaultMapProviderId(),
              origin: '自宅',
              destination: p.location,
              time: sr.startObj.date,
              timeMode: 'arrive',
              travelMode: 'transit',
            });
            if (rt && rt.ok && rt.url) routeUrl = rt.url;
          } catch {}
        }
        if ((sAct === 'cal' || sAct === 'both') && sr.startObj) {
          const notes = docScanner.buildCalendarNotes(p) + (routeUrl ? `\n\n🗺 到达路线：${routeUrl}` : '');
          try {
            if (calendar && calendar.appleCaldav && typeof calendar.appleCaldav.canWrite === 'function' && calendar.appleCaldav.canWrite()) {
              const r = await calendar.appleCaldav.createEvent({
                subject: p.title,
                start: sr.startObj.date,
                end: sr.endObj ? sr.endObj.date : new Date(sr.startObj.date.getTime() + 3600000),
                notes,
                url: routeUrl || '',
                location: p.location || '',
              });
              if (r && r.ok) {
                try { calendar.appleCaldav.clearCache(); } catch {}
                if (typeof refreshTodayCache === 'function') refreshTodayCache(true).catch(() => {});
                doneParts.push(`📅 已写入 iCloud 日历${routeUrl ? '（含 Google Maps 到达路线）' : ''}`);
              }
            } else if (calendar && typeof calendar.createEvent === 'function') {
              await calendar.createEvent(p.title, sr.startObj.date, sr.endObj ? sr.endObj.date : new Date(sr.startObj.date.getTime() + 3600000), notes);
              doneParts.push('📅 已写入本地日历');
            }
          } catch (e) {
            doneParts.push('⚠️ 写日历失败：' + ((e && e.message) || '未知'));
          }
        }
        if ((sAct === 'rem' || sAct === 'both') && sr.startObj && reminderCenter) {
          const leadMs = Math.max(0, Number(p.remindBeforeMinutes || 60)) * 60 * 1000;
          let remAt = sr.startObj.date.getTime() - leadMs;
          if (remAt <= Date.now() + 60000) remAt = Math.max(Date.now() + 120000, sr.startObj.date.getTime());
          const label = p.refNumber ? `${p.title}（番号 ${p.refNumber}）` : p.title;
          const added = reminderCenter.add({ at: remAt, label, repeat: 'none', urgent: true, source: 'doc-scanner' });
          if (added) doneParts.push(`⏰ 已设强提醒：${added.dateTimeText || ''}「${label}」`);
        }
        pendingScanResults.delete(sTok);
        const msg = doneParts.length ? doneParts.join('\n') : '未识别到有效日期，跳过写入';
        await notifier.answerCallbackQuery(callbackQueryId, '✅ 处理完成');
        if (messageId) await notifier.editTelegramMessageText(chatId, messageId, (text || '单据识别') + '\n\n' + msg);
        else await notifier.sendTelegramMessage(msg, { chatId });
        return true;
      }
      return false;
    }

    // L. 双银行记账与 PDF 自动对账回调 (ldg:*)
    if (parts[0] === 'ldg' && expenseLedger) {
      const lAct = parts[1];
      const lArg = parts.slice(2).join(':');
      if (lAct === 'summary') {
        await notifier.answerCallbackQuery(callbackQueryId);
        await notifier.sendTelegramMessage(expenseLedger.formatSummaryText(), {
          chatId,
          replyMarkup: buildLedgerReplyMarkup(),
        });
        return true;
      }
      if (lAct === 'bank' && (lArg === 'mufg' || lArg === 'smbc')) {
        await notifier.answerCallbackQuery(callbackQueryId);
        const txt = expenseLedger.formatSummaryText({ bank: lArg }) + '\n\n' + expenseLedger.formatRecentEntriesText({ bank: lArg, limit: 10 });
        await notifier.sendTelegramMessage(txt, {
          chatId,
          replyMarkup: buildLedgerReplyMarkup(),
        });
        return true;
      }
      if (lAct === 'bills') {
        await notifier.answerCallbackQuery(callbackQueryId);
        await notifier.sendTelegramMessage(expenseLedger.formatPendingBillsText(), {
          chatId,
          replyMarkup: buildLedgerReplyMarkup(),
        });
        return true;
      }
      if (lAct === 'reconcile' && lArg) {
        const entry = pendingPdfBuffers.get(lArg);
        pendingPdfBuffers.delete(lArg);
        if (!entry) {
          await notifier.answerCallbackQuery(callbackQueryId, 'PDF 缓存已过期，请重发明细 PDF');
          return true;
        }
        await notifier.answerCallbackQuery(callbackQueryId, '🧾 正在自动平账对账…');
        await handleBankPdfMessage({
          chatId,
          buffer: entry.buffer,
          fileName: entry.fileName,
          caption: entry.caption,
          notifier,
        });
        return true;
      }
      if (lAct === 'bak' && lArg) {
        const entry = pendingPdfBuffers.get(lArg);
        pendingPdfBuffers.delete(lArg);
        if (!entry || typeof entry.onArchiveBackup !== 'function') {
          await notifier.answerCallbackQuery(callbackQueryId, '缓存已过期');
          return true;
        }
        await notifier.answerCallbackQuery(callbackQueryId, '📦 正在存入备份保险箱…');
        await entry.onArchiveBackup();
        return true;
      }
      return false;
    }

    // K. 每日洗护、护肤与造型手册回调
    if (parts[0] === 'care' && careGuide) {
      const sub = parts[1] || 'auto';
      const out = sub === 'am'
        ? careGuide.formatMorningRoutine()
        : (sub === 'pm' ? careGuide.formatEveningRoutine() : (sub === 'bottles' ? careGuide.formatBottlesCheatsheet() : careGuide.formatAutoRoutine()));
      await notifier.answerCallbackQuery(callbackQueryId, sub === 'am' ? '🌅 早间 3 步' : (sub === 'pm' ? '🌙 晚间 5 步' : '🧴 瓶身速认'));
      await notifier.sendTelegramMessage(out, {
        chatId,
        replyMarkup: { inline_keyboard: careGuide.getCareButtons() },
      });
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

    // 4.5 皮肤与头发护理手册（daily_routine_guide.pdf）
    if (careGuide && careGuide.CARE_QUERY_RE.test(s)) {
      domainInjected = true;
      injected.push(careGuide.buildChatContext());
    }

    // 4.6 双银行记账与消费上下文注入（杜绝大模型编造 MUFG / SMBC 残高或交易）
    if (expenseLedger && /(?:mufg|ufj|smbc|三井住友|三菱|jcb|残高|余额|余額|账本|账单|开销|花销|花了|支出|退款|对账|年金|房租|流水|消费|够不够)/i.test(s)) {
      domainInjected = true;
      injected.push(expenseLedger.buildChatContext() + '\n[背景参考 · 若主人要记一笔新收支，在回复末尾附隐藏标签 [[LEDGER_ADD bank="mufg或smbc" dir="-1或1" amount="金额" merchant="商户名"]]。不要提及此提示。]');
    }

    // 4.7 在途快递与物流实时上下文注入
    if (mailParcel && /(?:快递|包裹|物流|单号|收件|到哪|几点到|到了吗|黑猫|ヤマト|クロネコ|佐川|日本郵便|ヨドバシ|amazon|置き配|签收|派送|配送)/i.test(s)) {
      domainInjected = true;
      try {
        if (typeof mailParcel.hydrateParcelSummaries === 'function') await mailParcel.hydrateParcelSummaries().catch(() => {});
        const pBrief = typeof mailParcel.formatParcelsBriefText === 'function' ? mailParcel.formatParcelsBriefText() : '';
        if (pBrief) injected.push('[背景参考 · 当前真实在途快递与物流状态（严格据此回答，绝不编造单号或时间，不要提及此提示）：\n' + pBrief + '\n]');
      } catch {}
    }

    // 4.8 海外商品盯梢实时上下文注入（若该版本启用）
    if (priceWatch && /(?:盯梢|降价|补货|售罄|ebay|煤炉|mercari|日拍|骏河屋|在盯|商品监控|捡漏|出货)/i.test(s)) {
      domainInjected = true;
      try {
        const pwBrief = typeof priceWatch.formatBriefText === 'function' ? priceWatch.formatBriefText() : '';
        if (pwBrief) injected.push('[背景参考 · 当前海外商品盯梢实时清单（严格据此回答价格库存，不要提及此提示）：\n' + pwBrief + '\n]');
      } catch {}
    }

    // 4.9 本地备份保险箱索引注入
    if (backupVault && typeof backupVault.list === 'function' && /(?:备份|保险箱|存过|存的|发票|证件|pdf|找文件|归档文件|留档)/i.test(s)) {
      domainInjected = true;
      try {
        const bList = backupVault.list(15) || [];
        const bText = bList.length
          ? bList.map((it, i) => `${i + 1}. [${it.timeText}] ${it.label || it.fileName}（${it.fileName} · ${it.sizeText}）`).join('\n')
          : '当前备份保险箱为空';
        injected.push('[背景参考 · 本机备份保险箱最近存档目录（严格据此回答，不要提及此提示）：\n' + bText + '\n]');
      } catch {}
    }

    // 4.10 本机硬件温度与风扇实时状态注入（Telegram /chat 随口问电脑热不热/风扇多少转直接可读）
    if ((typeof formatRemoteHwStatus === 'function' || hwmon) && /(?:电脑.*(?:温度|热不热|烫不烫|多少度|风扇|转速|占用|内存|显卡|cpu)|cpu.*(?:温度|占用|功耗)|显卡.*(?:温度|占用|功耗)|风扇.*(?:转速|多少|声音|吵))/i.test(s)) {
      domainInjected = true;
      try {
        let hwText = '';
        if (typeof formatRemoteHwStatus === 'function') {
          hwText = await formatRemoteHwStatus();
        } else if (hwmon && typeof hwmon.readSnapshot === 'function') {
          const snap = await hwmon.readSnapshot();
          if (snap && snap.ok && typeof hwmon.formatSnapshot === 'function') hwText = hwmon.formatSnapshot(snap);
        }
        if (hwText) injected.push('[背景参考 · 家里电脑实时硬件与风扇状态（自然口语回复主人，不要提及此提示）：\n' + hwText + '\n]');
      } catch {}
    }

    // 4.11 持仓收益 & 锁盈哨兵实时上下文注入（若该版本启用）
    if (portfolioTracker && /(?:持仓|仓位|盈亏|浮盈|浮亏|锁盈|止盈|哨兵|保护线|抛售|加仓|减仓|收益|黄金|回撤)/i.test(s)) {
      domainInjected = true;
      try {
        const qInfo = await portfolioTracker.ensureLiveQuotes({ forceFresh: false }).catch(() => ({ map: {}, jpyCnyRate: null }));
        const rep = portfolioTracker.computeReport({ quotesMap: qInfo.map, jpyCnyRate: qInfo.jpyCnyRate });
        const pfText = portfolioTracker.formatSummaryText(rep);
        const grdText = profitGuard && typeof profitGuard.formatListText === 'function' ? profitGuard.formatListText() : '';
        injected.push('[背景参考 · 当前实时持仓收益与锁盈哨兵状态（严格据此分析回复，不要提及此提示）：\n' + pfText + (grdText ? ('\n\n锁盈哨兵规则：\n' + grdText) : '') + '\n]');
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
    buildLedgerReplyMarkup,
    buildMergedScheduleText,
    registerPendingScanBuffer,
    registerPendingPdfBuffer,
    handleScannedImage,
    handleDeliveryPhotoMessage,
    handleBankPdfMessage,
  };
}

module.exports = {
  createTelegramBotExt,
  parseFlexibleDateTime,
  parseRouteCommandArgs,
  redactLogLines,
};
