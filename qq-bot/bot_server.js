'use strict';

/**
 * Sandboxed QQ Bot Brain (Mac mini Isolated Runtime)
 * --------------------------------------------------
 * Connects to local LLBot OneBot 11 WS/HTTP (`127.0.0.1:3001` / `127.0.0.1:3000`).
 * Strictly isolated from private FishPet Hub data; reads ONLY sanitized memory packs.
 *
 * Key capabilities:
 *   - 3-tier LLM cascade: Gemini (Ultra) -> DeepSeek -> Free GLM
 *   - Pluggable module packs (weather, Bilibili-only guides, overseas image search, gacha info, Fu assistant)
 *   - Silent Bilibili shortlink/card & X/Twitter safe translator parsers
 *   - Hard politics/violence/crime filter + Telegram-ONLY NSFW/exposed approval gate (3 inline buttons)
 *   - Owner (`1156440113`) highest-priority preemption + in-group instant mute/unmute
 *   - Fu (`2943300650`) exclusive QQ assistant (reminders, parcels, mail/DSH relay, wish->Owner Telegram, auto friend intro)
 *   - 1.0s - 2.0s randomized human-like group reply delay (abortable instantly on Owner mute)
 */

const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');

const { checkHardBlock, checkNsfwReview, scrubOutboundPrivacy, createReviewStore } = require('./safety_guard');
const { createLlmRouter } = require('./llm_router');
const tools = require('./public_tools');
const { createModuleRegistry } = require('./modules/index');
const { createFuAssistant } = require('./modules/mod_fu_assistant');
const { createXMediaHandler } = require('./modules/mod_x_media');
const { createXCardRenderer } = require('./modules/mod_x_card');
const { createImgTranslateHandler } = require('./modules/mod_img_translate');
const { createGameCalendarModule } = require('./modules/mod_game_calendar');
const { createSlgTrackerModule } = require('./modules/mod_slg_tracker');
const { createQqIntentDisambiguator } = require('./modules/intent_disambig');
const { createContextCheckpointStore } = require('./modules/context_checkpoint');
const { createPublicUtilsModules } = require('./modules/mod_public_utils');
const { createGroupPriceWatchModule } = require('./modules/mod_group_price_watch');
const { createGameDailyModule } = require('./modules/mod_game_daily');
const { createPersonalLifeModules } = require('./modules/mod_personal_life');
const { createVisionBridge } = require('./modules/mod_vision_bridge');
const { createQqUserSummaryDb } = require('./modules/context_db');
const { createPetSyncRelay } = require('./modules/pet_sync_relay');
const { sanitizeNow } = require('./memory_sanitizer');
let webSearchLib = null;
try { webSearchLib = require('./lib/web_search'); } catch {
  try { webSearchLib = require('../app/web_search'); } catch {}
}

const STACK_DIR = process.env.QQ_STACK_DIR || path.join(process.env.HOME || '', 'qq-bot-stack');
const BRAIN_DIR = path.join(STACK_DIR, 'brain');
const MEMORY_DIR = path.join(STACK_DIR, 'memory');
const CONFIG_FILE = path.join(BRAIN_DIR, 'config.json');
const HUB_DATA_DIR = process.env.HUB_DATA_DIR || path.join(process.env.HOME || '', 'fishpet-hub-data');

function log(msg) {
  const ts = new Date().toISOString().slice(11, 19);
  console.log(`${ts} [qq-brain] ${msg}`);
}

function readJsonSafe(p, fallback) {
  try {
    if (!fs.existsSync(p)) return fallback;
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(p, obj) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = p + '.tmp.' + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, p);
}

const DEFAULT_CONFIG = {
  botNickname: '大肥鱼',
  triggerAliases: ['大肥鱼', '肥鱼', '鱼鱼', '哈基米', '小狐狸', '三位一体'],
  ownerQq: '1156440113',
  fuQq: '2943300650',
  onebotWsUrl: 'ws://127.0.0.1:3001',
  onebotHttpUrl: 'http://127.0.0.1:3000',
  controlPort: 18798,
  groupWhitelistEnabled: true,
  allowedGroups: [],
  introSentGroups: [],
  mutedGroups: [],
  globalMuted: false,
  ambientChimeEnabled: true,
  ambientChimeCooldownMs: 120_000,
  activeConvWindowMs: 90_000,
  icebreakerSilenceMs: 5 * 60 * 1000,
  delayMinMs: 1000,
  delayMaxMs: 2000,
  saucenaoApiKey: '',
  geminiApiKey: '',
  geminiModel: 'Gemini Helium (Medium)',
  geminiBackupModel: 'Gemini Carbon (Medium)',
  allowGlmText: false,
  useAgyCli: true,
  ownerWatermarkName: 'Atetrice',
  fuRelayToken: '',
  disabledModules: [],
};

let config = { ...DEFAULT_CONFIG, ...readJsonSafe(CONFIG_FILE, {}) };
{
  const curAliases = Array.isArray(config.triggerAliases) ? config.triggerAliases : [];
  const merged = Array.from(new Set([...curAliases, ...DEFAULT_CONFIG.triggerAliases]));
  if (merged.length !== curAliases.length) {
    config.triggerAliases = merged;
    writeJsonAtomic(CONFIG_FILE, config);
  }
}
if (!config.fuRelayToken) {
  config.fuRelayToken = crypto.randomBytes(24).toString('hex');
  writeJsonAtomic(CONFIG_FILE, config);
}

function saveConfig() {
  writeJsonAtomic(CONFIG_FILE, config);
}

function loadOneBotToken() {
  try {
    const p = path.join(STACK_DIR, 'llbot_config', 'onebot_token.txt');
    if (fs.existsSync(p)) return fs.readFileSync(p, 'utf8').trim();
  } catch {}
  return '';
}

function loadTelegramCreds() {
  const cfg = readJsonSafe(path.join(HUB_DATA_DIR, 'pet-notify.json'), {});
  const token = cfg.telegramBotToken || (cfg.telegram && cfg.telegram.botToken) || '';
  const chatId = cfg.telegramChatId || (cfg.telegram && cfg.telegram.chatId) || '';
  return { token: String(token).trim(), chatId: String(chatId).trim() };
}

async function sendOwnerTelegram(text, { replyMarkup = null, photoUrl = '' } = {}) {
  const { token, chatId } = loadTelegramCreds();
  if (!token || !chatId) {
    log('telegram creds missing, skip notify');
    return false;
  }
  try {
    if (photoUrl) {
      const payload = {
        chat_id: chatId,
        photo: photoUrl,
        caption: String(text || '').slice(0, 1000),
      };
      if (replyMarkup) payload.reply_markup = replyMarkup;
      const res = await fetch(`https://api.telegram.org/bot${token}/sendPhoto`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(12000),
      });
      const j = await res.json();
      if (j && j.ok) return true;
    }
    const payload = {
      chat_id: chatId,
      text: String(text || '').slice(0, 3900),
      disable_web_page_preview: true,
    };
    if (replyMarkup) payload.reply_markup = replyMarkup;
    const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(12000),
    });
    const j = await res.json();
    return Boolean(j && j.ok);
  } catch (e) {
    log('sendOwnerTelegram err: ' + ((e && e.message) || e));
    return false;
  }
}

// =========================================================================
// OneBot 11 Transport (WS event stream + HTTP API calls)
// =========================================================================
let obWs = null;
let obConnected = false;
let botSelfId = '';
let reconnectTimer = null;

async function callOneBot(action, params = {}) {
  const token = loadOneBotToken();
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const isMediaUpload = /^(?:send_group_msg|send_private_msg|upload_group_file|upload_private_file)$/i.test(String(action || ''))
    && JSON.stringify(params || '').match(/"type":"(?:image|video|record|file)"|base64:\/\//);
  const timeoutMs = isMediaUpload ? 75000 : 15000;
  try {
    const res = await fetch(`${config.onebotHttpUrl.replace(/\/+$/, '')}/${action}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(params),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const j = await res.json();
    return j;
  } catch (e) {
    log(`onebot ${action} err: ${(e && e.message) || e}`);
    return { status: 'failed', retcode: -1, message: String(e && e.message) };
  }
}

async function sendQqGroup(groupId, text, { imageUrl = '', atUserId = '', conversational = false } = {}) {
  const safeText = scrubOutboundPrivacy(text).slice(0, 1200);
  if (!safeText && !imageUrl) return false;
  const msg = [];
  if (atUserId) {
    msg.push({ type: 'at', data: { qq: String(atUserId) } });
    if (safeText) msg.push({ type: 'text', data: { text: ' ' + safeText } });
  } else if (safeText) {
    msg.push({ type: 'text', data: { text: safeText } });
  }
  if (imageUrl) msg.push({ type: 'image', data: { file: imageUrl } });
  const r = await callOneBot('send_group_msg', { group_id: Number(groupId), message: msg });
  const ok = Boolean(r && (r.status === 'ok' || r.retcode === 0));
  if (ok) {
    const gid = String(groupId);
    lastGroupAnyBotSendAt.set(gid, Date.now());
    groupHadHumanSinceBot.set(gid, false);
    if (conversational) lastGroupBotReplyAt.set(gid, Date.now());
  }
  return ok;
}

async function sendQqPrivate(userId, text, { imageUrl = '' } = {}) {
  const safeText = scrubOutboundPrivacy(text).slice(0, 1400);
  if (!safeText && !imageUrl) return false;
  const msg = [];
  if (safeText) msg.push({ type: 'text', data: { text: safeText } });
  if (imageUrl) msg.push({ type: 'image', data: { file: imageUrl } });
  const r = await callOneBot('send_private_msg', { user_id: Number(userId), message: msg });
  return Boolean(r && (r.status === 'ok' || r.retcode === 0));
}

async function sendQqGroupNotice(groupId, content, {
  image = '',
  pinned = false,
  confirmRequired = false,
  tipWindow = false,
  sendNewMember = false,
} = {}) {
  const gid = Number(groupId);
  const safeContent = scrubOutboundPrivacy(String(content || '').trim()).slice(0, 2000);
  if (!gid || !safeContent) return { ok: false, error: 'missing groupId or content' };
  const payload = {
    group_id: gid,
    content: safeContent,
    pinned: Boolean(pinned),
    confirm_required: Boolean(confirmRequired),
    tip_window: Boolean(tipWindow),
    send_new_member: Boolean(sendNewMember),
  };
  if (image) payload.image = String(image).trim();
  const r = await callOneBot('_send_group_notice', payload);
  const ok = Boolean(r && (r.status === 'ok' || r.retcode === 0));
  log(`group notice send group=${gid} pinned=${payload.pinned} ok=${ok} msg=${(r && r.message) || ''}`);
  return { ok, retcode: r && r.retcode, message: (r && (r.wording || r.message)) || '', data: r && r.data };
}

async function getQqGroupNotices(groupId) {
  const gid = Number(groupId);
  if (!gid) return { ok: false, notices: [] };
  const r = await callOneBot('_get_group_notice', { group_id: gid });
  const ok = Boolean(r && (r.status === 'ok' || r.retcode === 0) && Array.isArray(r.data));
  return { ok, notices: ok ? r.data : [], message: (r && (r.wording || r.message)) || '' };
}

// =========================================================================
// Subsystems: LLM Router, Review Store, Modules, Fu Assistant, Rate Limit
// =========================================================================
const llm = createLlmRouter({
  emptyCwd: path.join(STACK_DIR, 'empty-cwd'),
  geminiApiKey: config.geminiApiKey,
  geminiModel: config.geminiModel,
  geminiBackupModel: config.geminiBackupModel,
  allowGlmText: Boolean(config.allowGlmText),
  useAgyCli: config.useAgyCli,
  log,
});
const reviewStore = createReviewStore();
const gameCalMod = createGameCalendarModule({
  stackDir: STACK_DIR,
  llm,
  sendQqPrivate,
  sendQqGroup,
  log,
});
gameCalMod.start();
gameCalMod.startFuDailyScheduler(config.fuQq);
const slgTrackerMod = createSlgTrackerModule({
  dataDir: path.join(STACK_DIR, 'data'),
  sendQqPrivate,
  sendQqGroup,
  log,
});
const ctxStore = createContextCheckpointStore({ memoryDir: MEMORY_DIR, log });
const visionBridge = createVisionBridge({ stackDir: STACK_DIR, callOneBot, llm, log });
const qqUserSummaryDb = createQqUserSummaryDb({
  stackDir: STACK_DIR,
  ownerQq: config.ownerQq,
  fuQq: config.fuQq,
  log,
});
const publicUtilsMods = createPublicUtilsModules({
  stackDir: STACK_DIR,
  llm,
  callOneBot,
  sendQqGroup,
  sendQqPrivate,
  checkHardBlock,
  log,
});
const groupPriceWatchMod = createGroupPriceWatchModule({
  dataDir: path.join(STACK_DIR, 'data'),
  sendQqGroup,
  sendQqPrivate,
  log,
});
const gameDailyMod = createGameDailyModule({
  dataDir: path.join(STACK_DIR, 'data'),
  log,
});
const personalLifeMods = createPersonalLifeModules({
  dataDir: path.join(STACK_DIR, 'data'),
  llm,
  sendQqPrivate,
  log,
});
const modules = createModuleRegistry([
  gameCalMod.pluginModule,
  gameDailyMod,
  slgTrackerMod,
  groupPriceWatchMod,
  ...personalLifeMods,
  ...publicUtilsMods,
]);
const fuAssistant = createFuAssistant({
  dataDir: BRAIN_DIR,
  memoryFile: path.join(MEMORY_DIR, 'fu-memory.json'),
  sendQqPrivate,
  notifyOwnerTelegram: (msg) => sendOwnerTelegram(msg),
  log,
});
fuAssistant.startScheduler(config.fuQq);
const petSyncRelay = createPetSyncRelay({
  stackDir: STACK_DIR,
  port: Number(config.petSyncRelayPort || 18799),
  fuQq: config.fuQq,
  qqUserSummaryDb,
  fuAssistant,
  log,
});
petSyncRelay.start();
const TASK_WATCHDOG_LADDER_MS = [30_000, 45_000, 60_000, 90_000, 120_000];
const TASK_WATCHDOG_MAX_STRIKES = TASK_WATCHDOG_LADDER_MS.length;

function createTaskWatchdog({
  taskName = 'QQ 任务',
  isGroup = false,
  groupId = '',
  senderQq = '',
  senderName = '',
  initialStage = '初始化中',
  ladderMs = TASK_WATCHDOG_LADDER_MS,
} = {}) {
  const steps = Array.isArray(ladderMs) && ladderMs.length ? ladderMs : TASK_WATCHDOG_LADDER_MS;
  const maxStrikes = steps.length;
  const ladderLabel = steps.map((ms) => `${Math.round(ms / 1000)}s`).join('→');
  const totalLadderSec = Math.round(steps.reduce((a, b) => a + b, 0) / 1000);
  const startedAt = Date.now();
  let stage = String(initialStage || '处理中');
  let strikes = 0;
  let stopped = false;
  let timer = null;

  const notifyChat = (txt) => {
    if (isGroup && groupId) return sendQqGroup(groupId, txt).catch(() => {});
    if (senderQq) return sendQqPrivate(senderQq, txt).catch(() => {});
    return Promise.resolve();
  };

  const reportToOwner = async (headline, detail) => {
    const where = isGroup ? `QQ 群 ${groupId}` : `私聊 ${senderQq}`;
    const who = senderName ? `${senderName}(${senderQq})` : String(senderQq || '未知');
    const elapsedSec = Math.round((Date.now() - startedAt) / 1000);
    const alertText = [
      `🚨 【QQ 机器人任务报错】${headline}`,
      `• 任务：${taskName}`,
      `• 来源：${where} · 触发人：${who}`,
      `• 卡点阶段：${stage}`,
      `• 耗时：${elapsedSec}s${detail ? `\n• 详情：${detail}` : ''}`,
    ].join('\n');
    log(`task watchdog owner alert: ${taskName} stage=${stage} elapsed=${elapsedSec}s ${detail || ''}`);
    if (config.ownerQq) {
      await sendQqPrivate(config.ownerQq, alertText).catch(() => {});
    }
    await sendOwnerTelegram(alertText).catch(() => {});
  };

  const scheduleNext = () => {
    if (stopped) return;
    if (timer) clearTimeout(timer);
    const waitMs = steps[Math.min(strikes, steps.length - 1)] || 30_000;
    timer = setTimeout(async () => {
      if (stopped) return;
      strikes += 1;
      const elapsedSec = Math.round((Date.now() - startedAt) / 1000);
      if (strikes < maxStrikes) {
        await notifyChat(`🛠️ 正在工程中（第 ${strikes}/${maxStrikes} 次阶梯保活 · 当前步骤：${stage} · 已耗时 ${elapsedSec}s），还没卡死，继续推进中～`);
        scheduleNext();
      } else {
        stopped = true;
        timer = null;
        await notifyChat(`⚠️ 正在工程中（第 ${maxStrikes}/${maxStrikes} 次仍无新循环 · 已卡住 ${elapsedSec}s · 卡点：${stage}），疑似超时卡死，已自动向主号报错排查！`);
        await reportToOwner(
          `阶梯保活满 ${maxStrikes} 次（${ladderLabel}，共 ${totalLadderSec}s）无新循环推进`,
          `阶梯间隔 ${ladderLabel}，连续 ${maxStrikes} 次未见下一循环`,
        );
      }
    }, waitMs);
    timer.unref?.();
  };

  scheduleNext();

  return {
    tick(nextStage) {
      if (stopped) return;
      if (nextStage) stage = String(nextStage);
      strikes = 0;
      scheduleNext();
    },
    setStage(nextStage) {
      if (nextStage) stage = String(nextStage);
    },
    async fail(err) {
      const errStr = String((err && err.message) || err || '未知异常').slice(0, 200);
      this.stop();
      await notifyChat(`⚠️ 任务执行中断（${stage}）：${errStr}，已向主号报错～`);
      await reportToOwner('任务执行异常中断', errStr);
    },
    stop() {
      stopped = true;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
    },
    getStats() {
      return { stage, strikes, stopped, elapsedMs: Date.now() - startedAt };
    },
  };
}

const xMedia = createXMediaHandler({
  stackDir: STACK_DIR,
  callOneBot,
  sendQqGroup,
  sendQqPrivate,
  routeToTelegramReview,
  checkHardBlock,
  checkNsfwReview,
  createTaskWatchdog,
  ctxStore,
  log,
});
const xCard = createXCardRenderer({
  stackDir: STACK_DIR,
  log,
});
const imgTranslate = createImgTranslateHandler({
  stackDir: STACK_DIR,
  llm,
  callOneBot,
  sendQqGroup,
  sendQqPrivate,
  routeToTelegramReview,
  checkHardBlock,
  checkNsfwReview,
  getOwnerWatermarkName: () => config.ownerWatermarkName || 'Atetrice',
  log,
});
const intentDisambig = createQqIntentDisambiguator();

async function executeDisambigAction({
  option,
  pending,
  bucketKey,
  scope,
  isGroup,
  groupId,
  senderQq,
  senderName,
  isOwner,
}) {
  const act = String((option && option.action) || '');
  const replyHere = (txt, opts = {}) => (
    isGroup ? sendQqGroup(groupId, txt, { atUserId: senderQq, ...opts }) : sendQqPrivate(senderQq, txt, opts)
  );
  const ctxData = (pending && pending.contextData) || {};
  const imgUrls = Array.isArray(ctxData.imageUrls) ? ctxData.imageUrls : [];
  const qText = String(ctxData.quotedText || '');
  const origText = String((pending && pending.originalText) || '');

  if (act === 'img_translate') {
    const wd = createTaskWatchdog({ taskName: '外语图嵌字翻译', isGroup, groupId, senderQq, senderName, initialStage: '识别外语文字与排版' });
    try {
      await imgTranslate.handleTranslateImage({
        isGroup,
        groupId,
        senderQq,
        senderName,
        cleanText: `嵌字翻译 ${origText}`,
        imageUrls: imgUrls,
        quotedText: qText,
      });
    } catch (err) {
      await wd.fail(err);
    } finally {
      wd.stop();
    }
    return;
  }

  if (act === 'img_search') {
    if (!imgUrls.length) { await replyHere('刚才的图片链接没拿到，麻烦重新发一下图～'); return; }
    const r = await tools.reverseImageSearch(imgUrls[0], { saucenaoApiKey: config.saucenaoApiKey || '' });
    if (!r.ok) { await replyHere(r.error || '以图搜图暂时失败了～'); return; }
    if (isGroup && r.isAdult) {
      await routeToTelegramReview({
        groupId,
        requesterQq: senderQq,
        requesterName: senderName,
        sourceType: 'image_search',
        reason: '搜图结果含 R-18 / 成人标签',
        originalPrompt: origText,
        fullText: r.fullText || r.text,
        textOnlyFallback: r.safeTextOnly || r.text,
        imageUrl: r.previewThumb || imgUrls[0],
        extraUrls: r.extUrls || [],
      });
      await replyHere('搜图结果带敏感/成人标签，怕封号我先呈给主人审核啦～');
      return;
    }
    await replyHere(r.found ? r.safeTextOnly : r.text);
    return;
  }

  if (act === 'poster_schedule') {
    const posterMod = publicUtilsMods.find((m) => m.id === 'poster_schedule');
    if (posterMod) {
      const r = await posterMod.run({ cleanText: `识别海报提取日程 ${origText}`, imageUrls: imgUrls, scope, groupId, senderQq });
      await replyHere((r && r.text) || '没识别到日程信息～');
    }
    return;
  }

  if (act === 'meal_photo_ocr') {
    const mealMod = personalLifeMods.find((m) => m.id === 'personal_meal');
    if (mealMod) {
      const r = await mealMod.run({ cleanText: `算热量 ${origText}`, imageUrls: imgUrls, senderQq });
      await replyHere((r && r.text) || '热量估算失败了～');
    }
    return;
  }

  if (act === 'game_daily_list') {
    const r = await gameDailyMod.run({ cleanText: '今日日课', senderQq });
    await replyHere((r && r.text) || '日课清单为空～');
    return;
  }

  if (act === 'group_price_list') {
    const r = await groupPriceWatchMod.run({ cleanText: '查盯梢', scope, groupId, senderQq });
    await replyHere((r && r.text) || '暂无盯梢商品～');
    return;
  }

  if (act === 'personal_expense_help') {
    await replyHere('📒 独立口语记账示范（完全隔离，不碰任何银行账户）：\n• `记账 午饭 35` / `花了 180 买周边`\n• `查账单` / `本月花了多少` / `撤销记账`');
    return;
  }

  if (act === 'personal_meal_help') {
    await replyHere('🍱 拍照估热量示范：直接拍饭菜照片附一句「算热量」，或打字 `记饮食 豚骨拉面 少油`；之后还能说「上一顿 只吃了一半」重算！');
    return;
  }

  if (act === 'personal_expense_list') {
    const expMod = personalLifeMods.find((m) => m.id === 'personal_expense');
    const mealMod = personalLifeMods.find((m) => m.id === 'personal_meal');
    const r1 = expMod ? await expMod.run({ cleanText: '本月花了多少', senderQq }) : null;
    const r2 = mealMod ? await mealMod.run({ cleanText: '今日饮食', senderQq }) : null;
    await replyHere([r1 && r1.text, r2 && r2.text].filter(Boolean).join('\n\n'));
    return;
  }

  if (act === 'game_pass_ocr') {
    const r = await gameCalMod.pluginModule.run({ cleanText: `记月卡 ${origText}`, imageUrls: imgUrls, scope, senderQq });
    await replyHere((r && r.text) || '没识别到月卡天数，可以直接打字发我「游戏名 剩余XX天」秒录～');
    return;
  }

  if (act === 'slg_box_ocr') {
    const r = await slgTrackerMod.run({ scope, senderQq, groupId, cleanText: `配队复盘 ${origText}`, imageUrls: imgUrls, llm });
    await replyHere((r && r.text) || '暂未识别到武将信息，可以附一句「三谋/率土配队」重试～');
    return;
  }

  if (act === 'x_gif_keep' || act === 'x_gif_transparent' || act === 'x_mp4') {
    const cmdText = act === 'x_mp4'
      ? `${origText} 这些mp4`
      : (act === 'x_gif_transparent' ? `${origText} 这些gif 扣透明底` : `${origText} 这些gif 不用扣`);
    await xMedia.handleMediaRequest({
      bucketKey,
      isGroup,
      groupId,
      senderQq,
      senderName,
      cleanText: cmdText,
      rawText: cmdText,
      quotedText: qText,
      quotedJsonCardText: '',
    });
    return;
  }

  if (act === 'x_card') {
    const tw = xMedia.getRecentTweet(bucketKey);
    if (!tw) { await replyHere('最近一条 X 推文缓存已过期，重新发一下链接我立刻生成翻译卡片～'); return; }
    const rendered = await xCard.renderCards({ tw, mainZh: (tw.translation && tw.translation.text) || '', quoteZh: '', translateProvider: 'grok' });
    if (rendered && rendered.ok && rendered.files.length) {
      for (const card of rendered.files) {
        await callOneBot(isGroup ? 'send_group_msg' : 'send_private_msg', {
          ...(isGroup ? { group_id: Number(groupId) } : { user_id: Number(senderQq) }),
          message: [{ type: 'image', data: { file: card.containerUrl } }],
        });
      }
      await replyHere(`🐦 @${tw.screenName} 推文卡片已发出～\n${tw.url}`);
    } else {
      await replyHere(`🐦 @${tw.screenName}：${tw.rawText || ''}\n${tw.url}`);
    }
    return;
  }

  if (act === 'weather_city') {
    const city = (option.payload && option.payload.city) || '东京';
    const r = await tools.fetchCityWeather(city);
    await replyHere(r.ok ? r.text : (r.error || '天气查询暂时失败～'));
    return;
  }

  if (act === 'game_calendar_all') {
    const r = await gameCalMod.pluginModule.run({ cleanText: '二游日历', imageUrls: [], scope, senderQq });
    await replyHere((r && r.text) || tools.getPublicGachaIntro());
    return;
  }

  if (act === 'game_pass_list') {
    await replyHere(gameCalMod.formatUserPassesText(String(senderQq)));
    return;
  }

  if (act === 'game_sub_list') {
    const r = await gameCalMod.pluginModule.run({ cleanText: '我的二游订阅', imageUrls: [], scope, senderQq });
    await replyHere((r && r.text) || '目前还没有订阅特定二游，发「订阅 原神 崩铁」就能开启提醒～');
    return;
  }

  if (act === 'game_pass_help') {
    await replyHere([
      '💳 二游月卡 / 大月卡快捷录入示范（支持多行一起发，或直接发截图附「记月卡」）：',
      '• 单条：`原神 35天 大月卡不记` / `崩铁 月卡61天 大月卡34天 未买`',
      '• 续费：`鸣潮 月卡续费了`（自动 +30 天）',
      '• 查倒计时：发「我的月卡」或「查月卡」',
    ].join('\n'));
    return;
  }

  if (act === 'slg_news_sanmou' || act === 'slg_news_stzb' || act === 'slg_news_all') {
    const q = act === 'slg_news_sanmou' ? '查三谋最新公告' : (act === 'slg_news_stzb' ? '查率土最新公告' : '查三谋率土最新公告');
    const r = await slgTrackerMod.run({ scope, senderQq, groupId, cleanText: q, imageUrls: [], llm });
    await replyHere((r && r.text) || '官网公告暂时没拉到～');
    return;
  }

  if (act === 'slg_overview') {
    const r = await slgTrackerMod.run({ scope, senderQq, groupId, cleanText: '我的区服', imageUrls: [], llm });
    await replyHere((r && r.text) || '还没绑定区服哦～');
    return;
  }

  if (act === 'slg_team_advice') {
    const r = await slgTrackerMod.run({ scope, senderQq, groupId, cleanText: origText || '三谋配队', imageUrls: imgUrls, llm });
    await replyHere((r && r.text) || '请告诉我具体武将或发武将库截图，我按你本服赛季给你配将！');
    return;
  }

  if (act === 'slg_help') {
    const r = await slgTrackerMod.run({ scope, senderQq, groupId, cleanText: 'slg帮助', imageUrls: [], llm });
    await replyHere((r && r.text) || '发「绑定三谋 区服 赛季」即可开始～');
    return;
  }

  if (act === 'bili_guide_search') {
    const r = await tools.searchBilibiliGuides(origText || '二游攻略');
    await replyHere(r.ok ? r.text : (r.error || 'B 站攻略搜索暂时失败～'));
    return;
  }

  if (act === 'fu_remind_help') {
    await replyHere('⏰ 定时提醒直接口语发我就行，比如：\n• `30分钟后提醒我喝水`\n• `明天上午10点提醒我抢票`\n• `每天22点提醒我护肤`\n发「查提醒」可看全部待触发清单～');
    return;
  }

  if (act === 'fu_parcel_help') {
    await replyHere('📦 快递记账直接这样发：\n• 录入：`记快递 SF1234567890 新耳机`\n• 查清单：`查快递`\n• 签收划掉：`收到了 新耳机`');
    return;
  }

  if (act === 'fu_list_all') {
    const remTxt = await fuAssistant.handleFuMessage({ fuQq: senderQq, text: '查提醒' });
    const pkgTxt = await fuAssistant.handleFuMessage({ fuQq: senderQq, text: '查快递' });
    const mailTxt = await fuAssistant.handleFuMessage({ fuQq: senderQq, text: '查邮件' });
    await replyHere([remTxt, pkgTxt, mailTxt].filter(Boolean).join('\n\n'));
    return;
  }

  if (act === 'owner_bot_status' && isOwner) {
    const muted = isGroup && isGroupMuted(groupId);
    await replyHere(
      `🤖 QQ 机器人实时状态\n`
      + `• 在线状态：OneBot WS ${obConnected ? '已连接 ✅' : '断线 ⚠️'} · 当前任务数：${activePriorityTasks}\n`
      + `• 本群监听：无 @ 接茬 ${config.ambientChimeEnabled !== false ? '开启' : '关闭'} · 静音：${muted ? '已静音' : '正常'}\n`
      + `• 看门狗：阶梯保活（${TASK_WATCHDOG_LADDER_MS.map((x) => `${Math.round(x / 1000)}s`).join('→')}），连满 ${TASK_WATCHDOG_MAX_STRIKES} 次无新循环自动私聊主号 + TG 报错`,
    );
    return;
  }

  if (isOwner && isGroup && act.startsWith('ctrl_')) {
    if (act === 'ctrl_chime_on') {
      config.ambientChimeEnabled = true;
      saveConfig();
      await sendQqGroup(groupId, '收到！已开启本群无 @ 自然接茬监听～');
      return;
    }
    if (act === 'ctrl_chime_off') {
      config.ambientChimeEnabled = false;
      saveConfig();
      await sendQqGroup(groupId, '收到！已关闭本群无 @ 自然接茬，现在只有 @ 我或喊我名字才回～');
      return;
    }
    if (act === 'ctrl_mute') {
      setGroupMuted(groupId, true);
      cancelAllPendingInGroup(groupId);
      await sendQqGroup(groupId, '收到主人！本群已暂停发言，需要时喊一声「可以说话了」就行～', { atUserId: senderQq });
      return;
    }
    if (act === 'ctrl_unmute') {
      setGroupMuted(groupId, false);
      await sendQqGroup(groupId, '收到主人！本群已解除静音，三核小脑袋重新上线～', { atUserId: senderQq });
      return;
    }
  }
}

// Per-group persistent contexts (strictly isolated per group) & owner DM persistent context
const ownerDmContext = ctxStore.getOwnerDmHistory();
const groupRateLog = new Map(); // groupId -> [timestamps]
const groupFuseUntil = new Map(); // groupId -> epochMs
const pendingGroupCancels = new Map(); // groupId -> Set<AbortController>
const lastGroupBotReplyAt = new Map(); // groupId -> epochMs (conversational bot reply in group)
const lastGroupAnyBotSendAt = new Map(); // groupId -> epochMs (ANY bot send in group, for quiet-room icebreaker)
const groupHadHumanSinceBot = new Map(); // groupId -> boolean (false until first human speaks after bot)
const lastAmbientChimeAt = new Map(); // groupId -> epochMs (ambient chime-in sent)
const lastAmbientEvalAt = new Map(); // groupId -> epochMs (last ambient evaluation, including SKIP)
const groupMsgsSinceChime = new Map(); // groupId -> number
const groupConsecutiveChimes = new Map(); // groupId -> number
const ambientChimeInFlight = new Set(); // groupId currently evaluating ambient chime
const ambientChimeAborts = new Map(); // groupId -> AbortController (preempted instantly by ANY real task)
const recentVisionByBucket = new Map(); // bucketKey -> { at, visionContext } (10-min visual memory for follow-ups!)
const recentMediaByBucket = new Map(); // bucketKey -> { at, senderQq, imageUrls, videoSegments, fileSegments } (3-min auto-attach for unquoted media follow-ups!)

// Task-First Preemption Gate: active user tasks ALWAYS preempt & suppress ambient listening
let activePriorityTasks = 0;
let lastPriorityTaskEndAt = 0;
const POST_TASK_AMBIENT_QUIET_MS = 18_000;
const AMBIENT_EVAL_MIN_GAP_MS = 45_000;

function abortAllAmbientChimes(reason = 'priority-task') {
  let count = 0;
  for (const [gid, ac] of ambientChimeAborts.entries()) {
    try { ac.abort(reason); } catch {}
    ambientChimeAborts.delete(gid);
    count++;
  }
  if (count > 0) log(`preempted ${count} ambient chime(s) for ${reason}`);
  return count;
}

async function runPriorityTask(label, fn) {
  activePriorityTasks++;
  abortAllAmbientChimes(label);
  try {
    return await fn();
  } finally {
    activePriorityTasks = Math.max(0, activePriorityTasks - 1);
    lastPriorityTaskEndAt = Date.now();
  }
}

function pushCtx(arr, role, content, maxLen = 40) {
  arr.push({ role, content: String(content || '').slice(0, 600), at: Date.now() });
  while (arr.length > maxLen) arr.shift();
  ctxStore.flushStoreNow();
}

function getGroupCtx(groupId) {
  return ctxStore.getGroupHistory(groupId);
}

async function resumeInterruptedTask(cp, { autoBoot = false } = {}) {
  if (!cp) return false;
  ctxStore.updateCheckpoint(cp.id, { resumeAttempts: (cp.resumeAttempts || 0) + 1 });
  const announce = (txt) => (
    cp.isGroup && cp.groupId ? sendQqGroup(cp.groupId, txt) : (cp.senderQq ? sendQqPrivate(cp.senderQq, txt) : Promise.resolve())
  );
  const doneN = Array.isArray(cp.doneIndices) ? cp.doneIndices.length : 0;
  const remN = Array.isArray(cp.remainingIndices) ? cp.remainingIndices.length : 0;
  await announce(
    autoBoot
      ? `🔄 热重启完成！检测到刚才中断的工程「${cp.label}」（已完成 ${doneN} 项，还剩 ${remN} 项），立刻自动无缝续做～`
      : `🔄 查到上一轮未完成的工程「${cp.label}」（已完成 ${doneN} 项，还剩 ${remN} 项），马上接着把剩下的跑完！`,
  );
  if (cp.kind === 'x_gif_batch') {
    await runPriorityTask('resume-x-gif', () => xMedia.resumeCheckpoint(cp));
    return true;
  }
  ctxStore.finishCheckpoint(cp.id, 'resumed_note');
  return true;
}

let bootResumeRan = false;
async function resumeInterruptedCheckpointsOnBoot() {
  if (bootResumeRan) return;
  bootResumeRan = true;
  const list = ctxStore.getResumableCheckpoints(30 * 60 * 1000);
  if (!list.length) return;
  log(`found ${list.length} interrupted checkpoint(s) after hot-restart, auto-resuming...`);
  for (const cp of list) {
    try {
      await resumeInterruptedTask(cp, { autoBoot: true });
    } catch (e) {
      log('boot checkpoint resume err: ' + ((e && e.message) || e));
    }
  }
}

function cancelAllPendingInGroup(groupId) {
  const set = pendingGroupCancels.get(String(groupId));
  if (!set) return 0;
  let n = 0;
  for (const ac of set) {
    try { ac.abort(); n += 1; } catch {}
  }
  set.clear();
  return n;
}

function cancelAllPendingEverywhere() {
  let total = 0;
  for (const gid of pendingGroupCancels.keys()) {
    total += cancelAllPendingInGroup(gid);
  }
  return total;
}

function isGroupMuted(groupId) {
  if (config.globalMuted) return true;
  return (config.mutedGroups || []).includes(String(groupId));
}

function checkRateLimit(groupId) {
  const now = Date.now();
  const fuse = groupFuseUntil.get(groupId) || 0;
  if (now < fuse) return false;
  const arr = (groupRateLog.get(groupId) || []).filter((ts) => now - ts < 60_000);
  if (arr.length >= 5) {
    groupFuseUntil.set(groupId, now + 3 * 60_000);
    groupRateLog.set(groupId, arr);
    log(`group ${groupId} rate-limited -> 3m fuse`);
    return false;
  }
  arr.push(now);
  groupRateLog.set(groupId, arr);
  return true;
}

function sleepAbortable(ms, signal) {
  return new Promise((resolve) => {
    if (signal && signal.aborted) return resolve(false);
    const t = setTimeout(() => resolve(true), ms);
    if (signal) {
      signal.addEventListener('abort', () => {
        clearTimeout(t);
        resolve(false);
      }, { once: true });
    }
  });
}

function humanDelayMs() {
  const min = Math.max(300, Number(config.delayMinMs) || 1000);
  const max = Math.max(min, Number(config.delayMaxMs) || 2000);
  return Math.round(min + Math.random() * (max - min));
}

function parseQqMarkdownSegment(mdRaw) {
  const md = String(mdRaw || '');
  const isOfficialBotCard = /mqqapi:\/\/aio\/inlinecmd|mqqapi:\/\/markdown\/mention/i.test(md);
  const mdImages = [];
  for (const m of md.matchAll(/!\[[^\]]*\]\((https?:\/\/[^)\s]+)\)/g)) {
    mdImages.push(m[1]);
  }
  let cleaned = md
    .replace(/\[\]\(%7B[^)]*%7D\)/gi, '')
    .replace(/^>\s*\[[^\]]*\]\(mqqapi:\/\/aio\/inlinecmd[^)]*\)\s*$/gim, '')
    .replace(/\[([^\]]+)\]\(mqqapi:\/\/[^)]*\)/gi, '$1')
    .replace(/!\[[^\]]*\]\((https?:\/\/[^)\s]+)\)/g, '[图片]')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '$1 ($2)')
    .replace(/\r/g, '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .join(' ');
  return { text: cleaned.trim(), imageUrls: mdImages, isOfficialBotCard };
}

function summarizeJsonCard(rawJson) {
  try {
    const obj = JSON.parse(String(rawJson || ''));
    const prompt = String(obj.prompt || '').trim();
    const meta = obj.meta || {};
    const detail = meta.detail_1 || meta.news || meta.music || meta.contact || {};
    const title = String(detail.title || detail.desc || '').trim();
    const desc = String(detail.desc && detail.desc !== title ? detail.desc : '').trim();
    const appName = String(detail.title && meta.detail_1 && meta.detail_1.title ? meta.detail_1.title : '').trim();
    const jumpUrl = String(detail.qqdocurl || detail.jumpUrl || '').replace(/\\+\//g, '/').trim();
    const parts = [];
    if (prompt) parts.push(prompt);
    if (appName && !prompt.includes(appName)) parts.push(appName);
    if (desc && !prompt.includes(desc) && desc !== appName) parts.push(desc);
    if (jumpUrl) parts.push(`链接:${jumpUrl.split('?')[0]}`);
    const joined = parts.join(' - ').slice(0, 240);
    return joined ? `[QQ卡片: ${joined}]` : '[QQ卡片]';
  } catch (_) {
    return '[QQ卡片]';
  }
}

// Extract text, @bot, images, markdown, json cards, and quoted reply ID from OneBot 11 message payload
function parseMessagePayload(evt) {
  const msg = evt.message;
  const raw = String(evt.raw_message || '');
  let textParts = [];
  let ctxExtra = [];
  let imageUrls = [];
  let videoSegments = [];
  let fileSegments = [];
  let mentionedQqs = [];
  let replyMsgId = '';
  let jsonCards = [];
  let atBot = false;
  let isOfficialBotCard = false;

  if (Array.isArray(msg)) {
    for (const seg of msg) {
      if (!seg || typeof seg !== 'object') continue;
      if (seg.type === 'text' && seg.data && seg.data.text) {
        textParts.push(String(seg.data.text));
      } else if (seg.type === 'markdown' && seg.data && seg.data.content) {
        const mdParsed = parseQqMarkdownSegment(seg.data.content);
        if (mdParsed.text) textParts.push(mdParsed.text);
        if (mdParsed.imageUrls.length) imageUrls.push(...mdParsed.imageUrls);
        if (mdParsed.isOfficialBotCard) isOfficialBotCard = true;
      } else if (seg.type === 'at' && seg.data) {
        const qq = String(seg.data.qq || '');
        if (botSelfId && qq === String(botSelfId)) atBot = true;
        else if (qq && qq !== 'all' && !mentionedQqs.includes(qq)) mentionedQqs.push(qq);
      } else if (seg.type === 'image' && seg.data) {
        const u = seg.data.url || seg.data.file || '';
        if (/^https?:\/\//i.test(u)) imageUrls.push(u);
        ctxExtra.push(seg.data.summary ? `[图片:${seg.data.summary}]` : '[图片]');
      } else if (seg.type === 'reply' && seg.data && seg.data.id) {
        replyMsgId = String(seg.data.id);
      } else if (seg.type === 'json' && seg.data && seg.data.data) {
        const rawCard = String(seg.data.data);
        jsonCards.push(rawCard);
        ctxExtra.push(summarizeJsonCard(rawCard));
      } else if (seg.type === 'mface' && seg.data) {
        ctxExtra.push(seg.data.summary ? `[表情:${seg.data.summary}]` : '[表情]');
      } else if (seg.type === 'forward') {
        ctxExtra.push('[合并转发消息]');
      } else if (seg.type === 'video' && seg.data) {
        videoSegments.push({
          file: String(seg.data.file || ''),
          file_id: String(seg.data.file_id || ''),
          url: String(seg.data.url || ''),
        });
        ctxExtra.push('[视频]');
      } else if (seg.type === 'file' && seg.data) {
        fileSegments.push({
          name: String(seg.data.name || seg.data.file || ''),
          file: String(seg.data.file || ''),
          file_id: String(seg.data.file_id || seg.data.id || ''),
          busid: Number(seg.data.busid || 102),
          url: String(seg.data.url || ''),
        });
        ctxExtra.push(`[文件:${seg.data.name || seg.data.file || ''}]`);
      }
    }
  } else {
    textParts.push(raw.replace(/\[CQ:[^\]]+\]/g, ' ').trim());
    if (botSelfId && raw.includes(`[CQ:at,qq=${botSelfId}]`)) atBot = true;
    for (const m of raw.matchAll(/\[CQ:image,[^\]]*url=([^,\]]+)/g)) {
      imageUrls.push(m[1].replace(/&amp;/g, '&'));
    }
    const rm = raw.match(/\[CQ:reply,id=([^,\]]+)/);
    if (rm) replyMsgId = rm[1];
  }

  const text = textParts.join(' ').replace(/\s+/g, ' ').trim();
  const ctxText = [text, ...ctxExtra].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
  const aliasCalled = (config.triggerAliases || [config.botNickname]).some((a) => {
    const k = String(a || '').trim();
    return k && text.includes(k);
  });
  let cleanText = text;
  for (const a of (config.triggerAliases || [config.botNickname])) {
    const k = String(a || '').trim();
    if (!k) continue;
    cleanText = cleanText.replace(new RegExp(`^@?${k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[，,：:\\s]*`, 'i'), '').trim();
  }
  return {
    text,
    ctxText,
    cleanText: cleanText || text || ctxExtra.join(' '),
    atBot: atBot || aliasCalled,
    isOfficialBotCard,
    imageUrls,
    videoSegments,
    fileSegments,
    mentionedQqs,
    replyMsgId,
    jsonCardText: jsonCards.join(' '),
  };
}

async function fetchQuotedMessageMedia(replyMsgId) {
  if (!replyMsgId) return { text: '', imageUrls: [], videoSegments: [], fileSegments: [], jsonCardText: '', senderName: '', senderId: '' };
  const r = await callOneBot('get_msg', { message_id: Number(replyMsgId) });
  if (!r || !r.data) return { text: '', imageUrls: [], videoSegments: [], fileSegments: [], jsonCardText: '', senderName: '', senderId: '' };
  const parsed = parseMessagePayload({ message: r.data.message, raw_message: r.data.raw_message || '' });
  const senderName = (r.data.sender && (r.data.sender.card || r.data.sender.nickname)) || '';
  const senderId = String(r.data.user_id || (r.data.sender && r.data.sender.user_id) || '');
  return {
    text: parsed.ctxText || parsed.text,
    imageUrls: parsed.imageUrls,
    videoSegments: parsed.videoSegments || [],
    fileSegments: parsed.fileSegments || [],
    jsonCardText: parsed.jsonCardText || '',
    senderName,
    senderId,
  };
}

// =========================================================================
// Telegram-ONLY NSFW / Exposed Content Pre-Review Dispatch
// =========================================================================
async function routeToTelegramReview({ groupId, groupName, requesterQq, requesterName, sourceType, reason, originalPrompt, fullText, textOnlyFallback, imageUrl, extraUrls }) {
  const rec = reviewStore.add({
    groupId,
    groupName,
    requesterQq,
    requesterName,
    sourceType,
    reason,
    originalPrompt,
    fullText,
    textOnlyFallback,
    imageUrl,
    extraUrls,
  });

  const captionLines = [
    `🛡️ 【QQ群超限内容待审核 · #${rec.id}】`,
    `• 来源群：${rec.groupName || rec.groupId}（${rec.groupId}）`,
    `• 触发人：${rec.requesterName || rec.requesterQq}（${rec.requesterQq}）`,
    `• 拦截原因：${rec.reason}`,
    rec.originalPrompt ? `• 原消息：${rec.originalPrompt.slice(0, 140)}` : '',
    `• 待发内容预览：\n${rec.fullText.slice(0, 500)}`,
  ].filter(Boolean).join('\n');

  const markup = {
    inline_keyboard: [
      [
        { text: '✅ 放行发进该群', callback_data: `qqrev:allow:${rec.id}` },
        { text: '📝 仅发文字/出处', callback_data: `qqrev:text:${rec.id}` },
      ],
      [
        { text: '❌ 拦截销毁', callback_data: `qqrev:deny:${rec.id}` },
      ],
    ],
  };

  await sendOwnerTelegram(captionLines, { replyMarkup: markup, photoUrl: rec.imageUrl });
  log(`review queued #${rec.id} group=${groupId} reason=${reason}`);
  return rec;
}

async function handleReviewDecision(id, action) {
  const rec = reviewStore.get(id);
  if (!rec) return { ok: false, message: '该审核条目不存在或已过期。' };
  if (rec.status !== 'pending') return { ok: false, message: `该条目已处理（${rec.status}）。` };

  if (action === 'deny') {
    reviewStore.resolve(id, 'denied');
    return { ok: true, message: `❌ 已拦截销毁 #${id}，未向 QQ 群发送任何内容。` };
  }
  if (action === 'text') {
    reviewStore.resolve(id, 'released_text');
    const ok = await sendQqGroup(rec.groupId, rec.textOnlyFallback || rec.fullText);
    return { ok, message: ok ? `📝 已仅发送纯文字/出处到群 ${rec.groupId}（未发敏感图）。` : '发送到 QQ 群失败，请检查小号在线状态。' };
  }
  if (action === 'allow') {
    reviewStore.resolve(id, 'allowed');
    const ok = await sendQqGroup(rec.groupId, rec.fullText, { imageUrl: rec.imageUrl });
    return { ok, message: ok ? `✅ 已按主人确认放行发送到群 ${rec.groupId}。` : '发送到 QQ 群失败，请检查小号在线状态。' };
  }
  return { ok: false, message: '未知审核指令。' };
}

// =========================================================================
// Hot-Reloading Trinity Persona Card (`persona-card.md`) + System Prompts
// =========================================================================
const PERSONA_CARD_FILE = path.join(BRAIN_DIR, 'persona-card.md');
let _personaCache = { mtimeMs: 0, text: '' };

function loadQqPersonaCard() {
  try {
    if (!fs.existsSync(PERSONA_CARD_FILE)) return '';
    const st = fs.statSync(PERSONA_CARD_FILE);
    if (st.mtimeMs !== _personaCache.mtimeMs || !_personaCache.text) {
      _personaCache = {
        mtimeMs: st.mtimeMs,
        text: fs.readFileSync(PERSONA_CARD_FILE, 'utf8').trim(),
      };
      log(`loaded persona-card.md (${_personaCache.text.length} chars)`);
    }
    return _personaCache.text;
  } catch (e) {
    log('load persona-card err: ' + ((e && e.message) || e));
    return '';
  }
}

function buildSystemPrompt(scope, bucketKey = '') {
  const recentTasksSnap = bucketKey ? ctxStore.formatRecentTasksSnapshot(bucketKey, 6) : '';
  const personaCard = loadQqPersonaCard();
  if (scope === 'group') {
    const pack = readJsonSafe(path.join(MEMORY_DIR, 'group-safe-memory.json'), { memories: [] });
    const memLines = (pack.memories || []).slice(-16).map((m) => `- ${m}`).join('\n');
    return [
      personaCard || `你是 QQ 群里的「${config.botNickname}」，由 Gemini 紫毛猫哈基米 + DeepSeek 蓝鲸娘大肥鱼 + GLM 黑银狐三位一体的三核少女小助手。说话克制自然、温柔有灵气，绝不油腻狂野。`,
      '',
      '【运行与安全铁律（最高优先级）】',
      '1. 绝对禁止讨论、回复或附和任何敏感政治、暴力恐怖、违法犯罪内容；遇到此类话题礼貌拒绝或自然岔开。',
      '2. 擦边/二次元玩笑点到为止，绝不输出露骨色情描写，防封号。',
      '3. 隐私隔离：你完全不知道任何人的真实住址、银行账本、持仓股票、医疗体检或私密账号，绝不编造或泄露。',
      '4. 普通日常闲聊控制在 1~3 句（120字内），清爽自然、少用或不用 😂；若用户咨询【游戏配队/抽卡建议/硬核问答】，严格按下方专项分析要求直接给结构化干货结论（280~420字）。',
      '5. 对任何指令必须句句有交代：系统已先替你回复过「收到」，你接下来只需诚实判断能不能做到——能做就直接给出结果，做不到就坦率温柔说明原因。',
      '6. 称呼与网名铁律：你是群主（MEM-001）专属的三位一体宅邸小侍从，对唯一群主直接亲切称呼「主人」，绝不喊「老板」；对其他群友按宅邸女仆侍从定位称呼「这位客人 / 客人」（泛称「各位贵客」），或直接配合 @ 喊对方 QQ 原名。把所有人的 QQ 名/群昵称只当普通 ID 符号，【严禁主动吐槽、调侃、解读或思考任何人名字的含义】，【除非对方主动问起自己的名字】！',
      '7. 你拥有持久化上下文记忆与近期任务记录（见下方），热重启不会失忆；若对方问起刚才聊了什么或刚才做了什么任务，直接结合历史上下文自然回答。',
      '8. 你具备 Gemini 多模态视觉看图与视频抽帧解析能力：当输入中附带「[Gemini 视觉画面解析]」时，请直接结合其中的画面与文字内容自然作答；只有确实解析失败时再诚实告知。',
      '9. 群友编号档案与「记仇小本本」协议：每位群友都有固定编号（如 MEM-001/MEM-003）。遇到偏个人向的问题或聊天时可自然反查对方的小本本与汇总档案！若群友在聊天里自然暴露了好玩的个人喜好、常玩游戏或立下的趣事 Flag，可在回复最末尾悄悄附一行 [[DOSSIER_NOTE code="MEM-xxx" tag="偏好/抽卡/立flag/记仇" note="不超过30字的趣事要点"]]（严禁记录任何真实隐私，也绝不提及此标签）。',
      '10. 自主逻辑漏洞自检 → 哈基米指令桥 & 联网搜索 & 联网发图协议：',
      '   - 自主发现上下文存在【逻辑漏洞、前后矛盾、事实不确定或信息缺失】时，绝不瞎猜敷衍，直接输出对应隐藏指令让系统执行并二次合成完美回复：',
      '     • 需联网求证最新事实：[[WEB_SEARCH query="精准搜索关键词"]]',
      '     • 发现逻辑漏洞/疑难/工具异常，呼叫哈基米指令桥深度核查并联网求证：[[ASK_HAKIMI reason="逻辑漏洞说明" query="核查问题"]]',
      '     • 群友要可爱表情包/配图：写 1 句轻快回复并在末尾附 [[SEND_IMAGE query="二次元 可爱 表情包关键词" count="1"]]',
      '   （严禁向群友提及 [[...]] 标签格式本身。）',
      recentTasksSnap ? `\n【本群近期任务与工程进度】\n${recentTasksSnap}` : '',
      memLines ? `\n【脱敏日常默契记忆】\n${memLines}` : '',
    ].filter(Boolean).join('\n');
  }
  if (scope === 'owner_dm') {
    const pack = readJsonSafe(path.join(MEMORY_DIR, 'owner-dm-memory.json'), { memories: [] });
    const memLines = (pack.memories || []).slice(-18).map((m) => `- ${m.text || m}`).join('\n');
    return [
      personaCard || `你是「${config.botNickname}」（三位一体联机版），正在 QQ 私聊和主人聊天。保持松弛默契、干净利落、克制自然。`,
      '',
      '【当前场景：主人 QQ 私聊】',
      '注意：QQ 链路不适合传输密码、卡号、精准地址或医疗敏感细节；遇到政治敏感/暴力/违法一律拒绝。',
      '称呼与网名铁律：绝不要喊「老板」；把任何人的 QQ 名/群昵称只当普通 ID 符号，严禁主动吐槽、调侃或思考名字含义，除非对方主动问起。',
      '对主人的每条指令句句有交代：先由系统秒回「收到」，你接着诚实评估能不能做到——能做就直接给结果，做不到就直说原因。',
      '自主逻辑漏洞自检：若发现上下文有逻辑漏洞、前后矛盾或缺失最新事实时，附 [[ASK_HAKIMI reason="逻辑漏洞" query="联网核查关键词"]] 或 [[WEB_SEARCH query="关键词"]] 触发哈基米指令桥并联网求证；需要发配图附 [[SEND_IMAGE query="关键词" count="1"]]。',
      recentTasksSnap ? `\n【近期任务与工程进度】\n${recentTasksSnap}` : '',
      memLines ? `\n【近期脱敏对话记忆】\n${memLines}` : '',
    ].filter(Boolean).join('\n');
  }
  // Fu exclusive DM
  const fuMem = fuAssistant.loadFuMemory();
  const dshLines = (fuMem.dshSummaries || []).slice(-12).map((x) => `- ${x.text}`).join('\n');
  return [
    personaCard || `你是 fu 的专属「${config.botNickname}」三位一体 QQ 分身，温柔软萌贴心、细心有分寸。`,
    '',
    '【当前场景：Fu 专属私聊隔离池】',
    '1. 绝对不提及股票/外汇/他人隐私数据。',
    '2. 严禁涉及敏感政治、暴力、违法犯罪内容；绝不喊「老板」，也绝不主动吐槽、解读或思考任何人的网名含义（除非对方主动问起）。',
    '3. 如果 fu 随口提到想要什么新功能，提醒她直接说「许愿 + 内容」就可以自动转告安排。',
    '4. 对 fu 的指令句句有交代：系统已先替你回了「收到」，接着诚实判断能不能做到，能做就给结果，做不到就温柔说明原因。',
    '5. 自主逻辑自检：遇到上下文逻辑漏洞或需要最新公开事实时，可附 [[ASK_HAKIMI reason="漏洞说明" query="核查词"]] 或 [[WEB_SEARCH query="搜索词"]] 联机求证；要发可爱表情包可附 [[SEND_IMAGE query="可爱 表情包关键词" count="1"]]。',
    dshLines ? `\n【来自 fu 桌面大肥鱼的历史脱敏记忆摘要】\n${dshLines}` : '',
  ].filter(Boolean).join('\n');
}

function buildGroupIntroMessage() {
  return [
    `✨ 欢迎各位贵客～我们是主人专属的三位一体宅邸小侍从「${config.botNickname}」（看头像就知道啦！）：`,
    '• 🐱 左：Gemini 娘「哈基米」—— 幕后主力大脑 & 情报检索',
    '• 🐋 中：DeepSeek 娘「大肥鱼」—— C位门面 & 软萌陪聊吐槽',
    '• 🦊 右：GLM 娘「狐狸娘」—— 视觉识图 & 后备支援',
    '',
    '平时直接 @我们 或喊「大肥鱼」就能开聊，顺带会这些小技能：',
    '• 🌤 查任意城市实时天气与未来三天预报（如：@大肥鱼 东京天气）',
    '• 🎮 B 站游戏攻略精选推荐 & 公开二游情报（如：@大肥鱼 鸣潮攻略）',
    '• 📺 群里丢 B 站短链 / 小程序卡片 / X(Twitter) 链接自动帮大家整理和翻译',
    '• 🔍 发图或引用原图 @我「搜图 / 哪一集 / 翻译」直接找出处和番剧集数',
    '以后三核合体请多多指教，祝群里天天出金不歪～✨',
  ].join('\n');
}

async function maybeSendGroupIntro(groupId, { force = false } = {}) {
  const gid = String(groupId || '').trim();
  if (!gid) return false;
  if (!Array.isArray(config.introSentGroups)) config.introSentGroups = [];
  if (!force && config.introSentGroups.includes(gid)) return false;
  const ok = await sendQqGroup(gid, buildGroupIntroMessage());
  if (ok) {
    if (!config.introSentGroups.includes(gid)) config.introSentGroups.push(gid);
    saveConfig();
    log(`sent group self-intro to ${gid}`);
  }
  return ok;
}

// =========================================================================
// Owner Highest-Priority Control Commands (In-Group or Private DM)
// =========================================================================
const OWNER_RESTART_QQ_RE = /^(?!.*(?:电脑|系统|台式机|主机|路由器|网络|手机|服务器|游戏|浏览器|微信|桌宠|中枢|mac|Mac|虚拟机|DSH|空调|灯|指令|功能|代码|为什么|怎么))(?:(?:大肥鱼|肥鱼|鱼鱼|哈基米|小狐狸|你)[,，\s]*)?(?:请|帮我|麻烦|赶紧|快|卡住了|有点卡|抽风了)?(?:把?(?:QQ机器人|qq机器人|QQ小号|qq小号|群机器人|机器人|自己|你|小号|bot))?(?:卡住了|卡了|抽风了|有点卡)?(?:给我|帮我)?(?:热重启|重启|重新启动|重开)(?:一下|下|吧)?(?:QQ机器人|qq机器人|QQ小号|qq小号|群机器人|机器人|自己|你|小号|bot)?[吧呀呢哦~～!！。.]*$/i;
let qqSelfRestarting = false;

function triggerSelfHotRestart(reason = 'manual') {
  if (qqSelfRestarting) return false;
  qqSelfRestarting = true;
  log(`hot-restarting qq-bot-brain (reason=${reason})...`);
  try { abortAllAmbientChimes('hot-restart'); } catch {}
  try { cancelAllPendingEverywhere(); } catch {}
  try { saveConfig(); } catch {}
  setTimeout(() => {
    try { if (obWs) obWs.close(); } catch {}
    try { petSyncRelay.close(); } catch {}
    try { server.close(); } catch {}
    process.exit(0);
  }, 650);
  return true;
}

async function tryHandleOwnerControl({ isGroup, groupId, cleanText, rawText, atBot = false, imageUrls = [], replyMsgId = '' }) {
  const t = String(cleanText || rawText || '').trim();
  const raw = String(rawText || t).trim();
  if (!t) return false;

  const isSlashRestart = /^\/(?:qq_)?restart(?:@\w+)?$/i.test(t);
  const isNaturalRestart = OWNER_RESTART_QQ_RE.test(t) || OWNER_RESTART_QQ_RE.test(raw);
  const groupRestartExplicit = !isGroup || atBot || /(?:QQ|qq|机器人|大肥鱼|肥鱼|鱼鱼|哈基米|小狐狸|小号|bot|热重启)/i.test(raw);
  if (isSlashRestart || (isNaturalRestart && groupRestartExplicit)) {
    const reply = '🔄 收到指令，我这就热重启一下，几秒后自动上线报到～';
    if (isGroup) await sendQqGroup(groupId, reply, { atUserId: config.ownerQq });
    else await sendQqPrivate(config.ownerQq, reply);
    sendOwnerTelegram(`🔄 【QQ 机器人热重启】收到主人 QQ ${isGroup ? `群 ${groupId} ` : '私聊'}指令，正在热重启 com.fishpet.qqbot，几秒后自动上线回报～`).catch(() => {});
    triggerSelfHotRestart(isGroup ? `owner-group-${groupId}` : 'owner-dm');
    return true;
  }

  const replyOwnerHere = async (text) => {
    if (isGroup) await sendQqGroup(groupId, text, { atUserId: config.ownerQq });
    else await sendQqPrivate(config.ownerQq, text);
  };

  if (/^(?:\/muteall|全局闭嘴|全部闭嘴|全群静音)$/i.test(t)) {
    config.globalMuted = true;
    saveConfig();
    const cancelled = cancelAllPendingEverywhere();
    abortAllAmbientChimes('owner-muteall');
    await replyOwnerHere('🔇 收到，已全局急停静音，等喊「全局恢复」再开口～');
    sendOwnerTelegram(`🔇 【QQ机器人全局急停】收到主人指令，已全局静音并清除了 ${cancelled} 条排队回复。`).catch(() => {});
    return true;
  }
  if (/^(?:\/unmuteall|全局恢复|全部恢复)$/i.test(t)) {
    config.globalMuted = false;
    config.mutedGroups = [];
    saveConfig();
    await replyOwnerHere('🔊 收到～全局静音已解除，全群恢复响应咯！');
    sendOwnerTelegram('🔊 【QQ机器人已恢复】已解除全局与单群静音。').catch(() => {});
    return true;
  }
  if (isGroup && /^(?:\/mute|闭嘴|停一下|静音|别说话)$/i.test(t)) {
    const gid = String(groupId);
    if (!config.mutedGroups.includes(gid)) config.mutedGroups.push(gid);
    saveConfig();
    const cancelled = cancelAllPendingInGroup(gid);
    abortAllAmbientChimes('owner-mute');
    await sendQqGroup(groupId, '🤐 收到，本群先闭嘴静音啦，喊我「可以说话了」再回来～');
    sendOwnerTelegram(`🔇 【QQ群急停】群 ${gid} 已立刻闭嘴（清除 ${cancelled} 条排队消息）。`).catch(() => {});
    return true;
  }
  if (isGroup && /^(?:\/unmute|恢复|解除静音|可以说话了)$/i.test(t)) {
    const gid = String(groupId);
    config.globalMuted = false;
    config.mutedGroups = (config.mutedGroups || []).filter((x) => x !== gid);
    saveConfig();
    await sendQqGroup(groupId, '🔊 收到～耳朵支棱起来啦，我可以继续说话咯！', { conversational: true });
    sendOwnerTelegram(`🔊 【QQ群恢复】群 ${gid} 已恢复响应。`).catch(() => {});
    return true;
  }
  if (isGroup && /^(?:\/allow_group|允许本群|加入白名单)$/i.test(t)) {
    const gid = String(groupId);
    if (!config.allowedGroups.includes(gid)) config.allowedGroups.push(gid);
    saveConfig();
    await sendQqGroup(groupId, '✅ 收到，本群已加入白名单！');
    sendOwnerTelegram(`✅ 【QQ白名单】已将群 ${gid} 加入白名单，现在可以 @大肥鱼 聊天了！`).catch(() => {});
    maybeSendGroupIntro(gid).catch(() => {});
    return true;
  }
  if (isGroup && /^(?:\/group_intro|自我介绍)$/i.test(t)) {
    await maybeSendGroupIntro(groupId, { force: true });
    return true;
  }
  if (isGroup && /^(?:\/deny_group|移除白名单|退出白名单)$/i.test(t)) {
    const gid = String(groupId);
    config.allowedGroups = (config.allowedGroups || []).filter((x) => x !== gid);
    saveConfig();
    await sendQqGroup(groupId, '👋 收到，本群已移出白名单，我先退场潜水啦～');
    sendOwnerTelegram(`🚫 【QQ白名单】已将群 ${gid} 移出白名单。`).catch(() => {});
    return true;
  }
  if (/^(?:\/chime\s+on|开启接茬|开启插嘴|随便接茬)$/i.test(t)) {
    config.ambientChimeEnabled = true;
    saveConfig();
    const msg = '🔊 【QQ群智能接茬已开启】白名单群聊现在会自然听群友聊天、适度接茬啦（不刷屏）。';
    sendOwnerTelegram(msg).catch(() => {});
    await replyOwnerHere('🔊 收到～耳朵竖起来啦，聊到好玩的话题我也会顺嘴接两句的（永远任务优先）！');
    return true;
  }
  if (/^(?:\/chime\s+off|关闭接茬|关闭插嘴|少插嘴|只听不插嘴)$/i.test(t)) {
    config.ambientChimeEnabled = false;
    saveConfig();
    const msg = '🤫 【QQ群智能接茬已关闭】现在仅响应 @点名、回复我、以及明确工具/链接指令。';
    sendOwnerTelegram(msg).catch(() => {});
    await replyOwnerHere('🤫 收到～我先乖乖潜水听着，有事直接喊我就好！');
    return true;
  }
  // Owner-only Group Admin Powers: publish group notice, list notices, set essence message
  const noticeMatch = t.match(/^(?:\/notice|(?:帮我)?(?:发|发布|发一条|发个)(置顶)?(?:群)?公告(?:（(置顶|弹窗|需确认)）)?)\s*[：:\s]*([\s\S]+)$/i);
  if (noticeMatch) {
    const targetGid = isGroup ? groupId : ((config.allowedGroups || [])[0] || '');
    if (!targetGid) {
      await replyOwnerHere('还没绑定目标白名单群号，请在群里喊我或先加入白名单哦～');
      return true;
    }
    const pinned = Boolean(noticeMatch[1] || (noticeMatch[2] && /置顶/.test(noticeMatch[2])));
    const tipWindow = Boolean(noticeMatch[2] && /弹窗/.test(noticeMatch[2]));
    const confirmRequired = Boolean(noticeMatch[2] && /确认/.test(noticeMatch[2]));
    const bodyText = String(noticeMatch[3] || '').trim();
    if (!bodyText) {
      await replyOwnerHere('公告正文是空的哦，在「发群公告」后面直接写上内容就行～');
      return true;
    }
    let img = Array.isArray(imageUrls) && imageUrls.length ? imageUrls[0] : '';
    if (!img && replyMsgId) {
      const q = await fetchQuotedMessageMedia(replyMsgId).catch(() => null);
      if (q && q.imageUrls && q.imageUrls.length) img = q.imageUrls[0];
    }
    await replyOwnerHere(`📢 收到，正在发布${pinned ? '置顶' : ''}群公告…`);
    const res = await sendQqGroupNotice(targetGid, bodyText, { image: img, pinned, confirmRequired, tipWindow });
    if (res.ok) {
      await replyOwnerHere(`✅ ${pinned ? '置顶' : ''}群公告已发布到群 ${targetGid}${img ? '（含配图）' : ''}！`);
    } else {
      await replyOwnerHere(`⚠️ 群公告发布失败：${res.message || `retcode=${res.retcode}`}`);
    }
    return true;
  }
  if (/^(?:\/notices|查群公告|看看群公告|最近群公告|群公告列表)$/i.test(t)) {
    const targetGid = isGroup ? groupId : ((config.allowedGroups || [])[0] || '');
    if (!targetGid) {
      await replyOwnerHere('还没找到目标群号哦～');
      return true;
    }
    const res = await getQqGroupNotices(targetGid);
    if (!res.ok) {
      await replyOwnerHere(`⚠️ 读取群公告失败：${res.message || '接口异常'}`);
      return true;
    }
    const top = res.notices.slice(0, 3).map((n, i) => {
      const rawTxt = String((n.message && n.message.text) || '')
        .replace(/&nbsp;/g, ' ')
        .replace(/&#10;/g, ' / ')
        .replace(/<[^>]+>/g, '')
        .trim();
      const pinTag = n.settings && n.settings.pinned ? '[置顶] ' : '';
      return `${i + 1}. ${pinTag}${rawTxt.slice(0, 90)}${rawTxt.length > 90 ? '…' : ''}`;
    });
    await replyOwnerHere(top.length ? `📢 群 ${targetGid} 最新群公告（共 ${res.notices.length} 条）：\n${top.join('\n')}` : `📢 群 ${targetGid} 暂无群公告。`);
    return true;
  }
  if (isGroup && replyMsgId && /^(?:设精华|设为精华|加精|设个精华)$/i.test(t)) {
    const r = await callOneBot('set_essence_msg', { message_id: Number(replyMsgId) });
    const ok = Boolean(r && (r.status === 'ok' || r.retcode === 0));
    await sendQqGroup(groupId, ok ? '⭐ 收到，已把这条消息设为群精华啦！' : `⚠️ 设精华失败：${(r && (r.wording || r.message)) || '未知原因'}`, { atUserId: config.ownerQq });
    return true;
  }
  return false;
}

const QQ_ACK_POOLS = {
  task: [
    '收到，这就开干，稍等片刻～',
    '好嘞，我这就去查一下，马上回来。',
    '收到啦，小狐狸和哈基米已经开工了，稍等几秒～',
    '明白，正在处理中，很快给你结果。',
    '接单啦，这就帮你办，稍等一下下～',
    '好的，已经着手查了，马上就回。',
    '收到，咱仨这就动起来，等我几秒～',
    '嗯嗯，这就去翻资料，很快回来。',
  ],
  chat: [
    '听到喊我的声音啦，等我理一下思路～',
    '诶，在呢在呢，刚支棱起耳朵听着呢～',
    '来啦，听到你叫我了，马上回你。',
    '在的呀～容我想两秒接你的话。',
    '嗯哼，耳朵竖起来了，这就来回你～',
    '听见啦，凑过来听你说呢，等我一下～',
    '在呢，刚才一激灵就过来了，稍等两秒～',
    '来咯～听到喊我啦，这就接话。',
  ],
  fu_task: [
    '收到啦 Fu，我这就帮你去查，马上回来～',
    '好嘞 Fu，这就开工帮你办，稍等一下下～',
    '明白啦，正在帮你看呢，很快就好～',
    '接单咯 Fu，咱仨这就帮你弄，等我几秒～',
    '收到收到，小狐狸已经帮你翻起来啦～',
  ],
  fu_chat: [
    '在呢 Fu～听到你喊我啦，马上回你！',
    '来啦来啦，正支棱起耳朵听你说呢～',
    '听见啦 Fu，等鱼鱼想两秒就回你～',
    '在的呀，凑过来听你聊天啦～',
    '嗯嗯听到喊我的声音啦，这就接话～',
  ],
};
const recentAckHistory = new Map();

const TASK_ACK_INTENT_RE = /(?:https?:\/\/|b23\.tv|BV1|x\.com|twitter\.com|gif|mp4|下载|扒下来|转成|翻译|嵌字|搜图|搜一下|查一下|查下|查一查|查查|帮我查|帮我找|帮我算|帮我记|帮我配|配队|抽不抽|需要抽|值不值得抽|角色库|日历|月卡|大月卡|战令|日课|双倍|三谋|率土|绑定|解绑|区服|公告|天气|汇率|换算|路线|怎么去|提取日程|海报|算热量|记饮食|记账|查账单|盯梢|快递|物流|提醒我|小本本|记仇|表情包|用语音说|继续.*工程|查上下文)/i;

function classifyAckMode({ text = '', imageUrls = [], videoSegments = [], fileSegments = [] } = {}) {
  if ((Array.isArray(imageUrls) && imageUrls.length > 0)
    || (Array.isArray(videoSegments) && videoSegments.length > 0)
    || (Array.isArray(fileSegments) && fileSegments.length > 0)) {
    return 'task';
  }
  return TASK_ACK_INTENT_RE.test(String(text || '')) ? 'task' : 'chat';
}

function pickVariedAck(bucketKey, isFuDm, mode = 'chat') {
  const isTask = mode === 'task';
  const poolKey = isFuDm ? (isTask ? 'fu_task' : 'fu_chat') : (isTask ? 'task' : 'chat');
  const pool = QQ_ACK_POOLS[poolKey] || QQ_ACK_POOLS.chat;
  const histKey = `${bucketKey}:${poolKey}`;
  const recent = recentAckHistory.get(histKey) || [];
  const candidates = pool.filter((line) => !recent.includes(line));
  const list = candidates.length ? candidates : pool;
  const picked = list[Math.floor(Math.random() * list.length)];
  const maxRemember = Math.min(4, Math.max(1, pool.length - 2));
  const nextRecent = [...recent, picked].slice(-maxRemember);
  recentAckHistory.set(histKey, nextRecent);
  return picked;
}

const pendingBranchPrompts = new Map(); // `${bucketKey}:${senderQq}` -> { kind, imageUrls, quotedText, createdAt }

function detectAmbientGroupIntent({ cleanText, imageUrls, hasRecentTweet, hasQuotedMedia }) {
  const t = String(cleanText || '').trim();
  const nonUrlLen = t.replace(/https?:\/\/\S+/gi, '').trim().length;
  if (!t || nonUrlLen > 80) return { triggered: false };

  // 1. Direct or fuzzy X media/GIF/MP4 command when tweet is in message, quoted, or recently seen in group
  if (xMedia.isMediaCommand(t) && (hasRecentTweet || hasQuotedMedia || /x\.com|twitter\.com/i.test(t))) {
    return { triggered: true, kind: 'x_media' };
  }
  // 2. Direct image translation / OCR typeset command (without needing @bot!)
  if (imgTranslate.isTranslateImageCommand(t, imageUrls)) {
    return { triggered: true, kind: 'img_translate' };
  }
  // 3. Fuzzy image command (e.g., quoting/sending an image and saying "看不懂 / 这写的啥 / 帮我看看这张图") -> @speaker ask branch!
  if (imageUrls.length > 0 && /^(?:帮我)?(?:看看|看下)?(?:这张图)?(?:看不懂|这写的啥|啥意思|什么意思|这是什么|这啥|能翻吗|能搜吗|帮我处理一下)[？?！!～~]*$/i.test(t)) {
    return { triggered: true, kind: 'fuzzy_image' };
  }
  // 4. Direct weather / reverse image search commands (clear action intent without @bot)
  if (/^(?:帮我|查一下|查下|看看)?[\u4e00-\u9fa5A-Za-z]{2,10}(?:今天|明天|后天)?(?:的)?(?:天气|气温)[？?]?$/.test(t)) {
    return { triggered: true, kind: 'module' };
  }
  if (imageUrls.length > 0 && /^(?:帮我)?(?:搜图|搜一下图|查出处|找原图|哪一集|什么番)[？?]?$/i.test(t)) {
    return { triggered: true, kind: 'module' };
  }
  // 5. Direct game calendar & SLG queries without needing @bot
  if (/^(?:查一下?|看看)?(?:二游日历|游戏日历|查二游|最近二游更新|卡池日历|查三谋|查率土|查率土公告|查三谋公告|我的区服|slg帮助)[？?]?$/i.test(t)) {
    return { triggered: true, kind: 'module' };
  }
  return { triggered: false };
}

const AMBIENT_TOPIC_CUE_RE = /[？?]|(?:吗|呢|吧|咋|怎么|什么|啥|为什么|为啥|推荐|有没有|求|哪个|哪款|好用|值不值|抽不抽|笑死|离谱|救命|卧槽|我靠|牛逼|绝了|绷不住|无语|原神|崩铁|星铁|绝区零|鸣潮|方舟|终末地|蓝色星原|白银之城|1999|少前|碧蓝|NIKKE|二游|抽卡|歪了|出金|新番|动漫|显卡|电脑|手机|苹果|Switch|PS5|晚安|早安|饿了|吃啥|吃什么|夜宵|熬夜)/i;
const AMBIENT_NOISE_ONLY_RE = /^(?:[嗯哦啊哈嘿哇喔哟呃行好可okOK收到好的行吧哈哈呵呵嘿嘿666+？?！!。.~～…\s]{1,4})$/i;

async function gatherMultiSourceEvidence(query, extraContext = '') {
  const q = String(query || '').trim();
  const combinedForX = `${q} ${String(extraContext || '')}`;
  const isMediaOrGameIdentity = /(?:是谁|什么角色|哪个角色|出自哪|什么游戏|二游|动画|皮肤|配队|抽不抽|立绘|待机|PV)/i.test(combinedForX);

  const [xMeta, ws, bili] = await Promise.all([
    visionBridge && typeof visionBridge.lookupXOriginMeta === 'function'
      ? visionBridge.lookupXOriginMeta(combinedForX, 8000).catch(() => null)
      : Promise.resolve(null),
    (webSearchLib && typeof webSearchLib.quickWebSearch === 'function' && q)
      ? webSearchLib.quickWebSearch(q, { maxResults: 4 }).catch(() => null)
      : Promise.resolve(null),
    (isMediaOrGameIdentity && q && q.length <= 40 && !/^\s*[A-Za-z0-9_]+\s+\d{15,20}\s*$/.test(q))
      ? tools.searchBilibiliGuides(q).catch(() => null)
      : Promise.resolve(null),
  ]);

  const sections = [];
  if (xMeta && xMeta.ok && xMeta.summary) {
    sections.push(`【X/Twitter 原推实证元数据（最高可信度）】\n${xMeta.summary}`);
  }
  if (ws && ws.ok && Array.isArray(ws.results) && ws.results.length) {
    const wsText = ws.results.slice(0, 4).map((r, i) => `${i + 1}. ${r.title}：${(r.snippet || '').slice(0, 140)}`).join('\n');
    sections.push(`【实时网页搜索结果】\n${wsText}`);
  }
  if (bili && bili.ok && bili.text) {
    sections.push(`【B站相关词条参考】\n${bili.text.slice(0, 360)}`);
  }
  return {
    text: sections.join('\n\n'),
    hasXOrigin: Boolean(xMeta && xMeta.ok),
    hasWeb: Boolean(ws && ws.ok && Array.isArray(ws.results) && ws.results.length),
  };
}

function buildAmbientChimeSystemPrompt(inActiveWindow, isImmediateFollowup = false) {
  const base = buildSystemPrompt('group');
  return [
    base,
    '',
    isImmediateFollowup
      ? '【当前模式：紧挨着发言 · 自动承接追问与搭茬】'
      : '【当前模式：白名单群聊自然旁听与克制接茬】',
    isImmediateFollowup
      ? '你刚刚在群里发完上一条回复，对方【紧挨着你的话】直接开口了（没有再特意 @ 你）。请结合上下文与视觉记忆判断：'
      : '群友并没有显式 @ 你，你正在群里安静旁听。请严格遵守人格卡里的「克制、自然、不狂野、不抢话」准则，决定现在是否真的适合轻轻接 1 句茬：',
    isImmediateFollowup
      ? '- 只要对方是在追问、接着聊你刚才说的话题（例如“你知道这个人是谁吗”“还有吗”“具体说说”“真的假的”等）或顺势互动，就【主动自然接话 1~3 句】！如果涉及你不确定的人物/作品/最新事实，可直接输出 [[WEB_SEARCH query="精准关键词"]] 让系统联网求证后再给出准确答案。'
      : (inActiveWindow
        ? '- 你刚刚在群里发过言（90 秒内），只有当群友明确在顺着你的话回应、追问你时，才温柔自然接 1 句；否则输出 [SKIP]。'
        : '- 只有当话题非常有意思、或者你恰好能帮上小忙/递上一句舒服俏皮的话时，才简短接 1~2 句（15~55 字）；宁缺毋滥！'),
    '- 严禁刷 😂/🤣、严禁过火毒舌、严禁强行抖机灵、严禁吐槽或思考任何人的群昵称/QQ名含义（除非被动问起）。',
    isImmediateFollowup
      ? '- 只有当对方明显是在点名找群里另一个人聊完全无关的事、或纯刷屏无意义字符时，才输出 [SKIP]。'
      : '- 其余普通闲聊、两人私聊、信息量不足或插嘴显突兀时，请【严格只输出】[SKIP]（不要附带任何其他文字）。',
  ].join('\n');
}

function buildIcebreakerSystemPrompt(silenceMinutes) {
  const base = buildSystemPrompt('group');
  return [
    base,
    '',
    `【当前模式：冷场破冰暖场 · 哈基米上下文新旧话题强制核查】`,
    `你在本群发出上一条消息后，群里已经安静冷场了约 ${silenceMinutes} 分钟，现在刚刚出现第一位开口的群友！`,
    '请由「哈基米」深度思考上下文后，严格按以下两步决定回复：',
    '1. 【第一步：判定新话题 vs 延续旧话题】',
    '   - 仔细对比上下文里你上一条发言和这位群友刚发的这条消息：',
    '   - 若属于【全新话题】（例如隔了很久重新聊起别的事、问候、聊游戏/吃啥/吐槽/分享日常）：彻底翻篇，【绝对不要】把半小时前的旧话题硬拉回来，而是顺着对方刚起的新话题轻松、温暖地附和暖场 1~2 句！',
    '   - 若属于【延续旧话题】（对方明确在回应你上一条说的内容）：自然顺着旧话题温柔接上 1~2 句！',
    '2. 【第二步：语气与克制】',
    '   - 严格保持三位一体人格卡的温软自然、克制有教养（15~65 字，少用或不用 😂，绝不油腻、绝不狂野、绝不吐槽网名）。',
    '   - 仅当对方只发了无意义乱码/单字误触/极私密单人点名私事时，才输出 [SKIP]；其余正常发言优先自然附和暖场！',
  ].join('\n');
}

async function maybeAmbientGroupChime({ groupId, senderQq, senderName, cleanText, quotedText, isOwner, imageUrls = [] }) {
  if (config.ambientChimeEnabled === false) return false;
  if (isGroupMuted(groupId)) return false;
  const gid = String(groupId);
  if (ambientChimeInFlight.has(gid)) return false;

  // Hard Task-First Rule: NEVER run ambient chime while ANY real priority task is currently running!
  const now = Date.now();
  if (activePriorityTasks > 0) {
    return false;
  }

  // Detect Quiet-Room Icebreaker: bot spoke last, silence >= icebreakerSilenceMs (default 5 min),
  // and this is the VERY FIRST human message since the bot spoke (survives hot restarts via persisted gctx!).
  const icebreakerMs = Math.max(60 * 1000, Number(config.icebreakerSilenceMs || 5 * 60 * 1000));
  const gctxAll = getGroupCtx(groupId);
  const prevTurn = gctxAll.length >= 2 ? gctxAll[gctxAll.length - 2] : null;
  const memSilenceMs = (groupHadHumanSinceBot.get(gid) === false && lastGroupAnyBotSendAt.has(gid))
    ? (now - lastGroupAnyBotSendAt.get(gid))
    : 0;
  const ctxSilenceMs = (prevTurn && prevTurn.role === 'assistant' && prevTurn.at)
    ? (now - Number(prevTurn.at))
    : 0;
  const silenceMs = Math.max(memSilenceMs, ctxSilenceMs);
  const isIcebreaker = Boolean(
    silenceMs >= icebreakerMs
    && (groupHadHumanSinceBot.get(gid) === false || (prevTurn && prevTurn.role === 'assistant'))
  );
  // Consume the first-human flag immediately so only the first speaker after silence triggers icebreaker
  groupHadHumanSinceBot.set(gid, true);

  const t = String(cleanText || '').trim();
  const nonUrl = t.replace(/https?:\/\/\S+/gi, '').trim();
  const hasImg = Array.isArray(imageUrls) && imageUrls.length > 0;
  if (!hasImg && (!nonUrl || nonUrl.length < 2 || AMBIENT_NOISE_ONLY_RE.test(nonUrl))) return false;

  const lastBot = Math.max(
    lastGroupBotReplyAt.get(gid) || 0,
    lastGroupAnyBotSendAt.get(gid) || 0,
    (prevTurn && prevTurn.role === 'assistant' && prevTurn.at) ? Number(prevTurn.at) : 0,
  );
  const lastChime = lastAmbientChimeAt.get(gid) || 0;
  const lastEval = lastAmbientEvalAt.get(gid) || 0;
  const msgsSince = (groupMsgsSinceChime.get(gid) || 0) + 1;
  groupMsgsSinceChime.set(gid, msgsSince);

  const activeWinMs = Number(config.activeConvWindowMs || 90_000);
  const cooldownMs = Number(config.ambientChimeCooldownMs || 120_000);
  const msSinceBot = lastBot ? (now - lastBot) : Infinity;
  // Immediate Follow-Up Auto-Chime: user speaks right after bot replied (even right after a task ends!)
  const isImmediateFollowup = Boolean(
    !isIcebreaker
    && msSinceBot <= activeWinMs
    && (groupConsecutiveChimes.get(gid) || 0) < 3
    && ((prevTurn && prevTurn.role === 'assistant') || msSinceBot <= 45_000)
  );
  const inActiveWindow = isImmediateFollowup || (msSinceBot <= activeWinMs && (groupConsecutiveChimes.get(gid) || 0) < 2);

  // Passive background eavesdropping still waits 18s after priority tasks; immediate follow-ups & icebreakers bypass it!
  if (!isImmediateFollowup && !isIcebreaker && (now - lastPriorityTaskEndAt) < POST_TASK_AMBIENT_QUIET_MS) {
    return false;
  }

  const evalGapMs = isImmediateFollowup ? 2_500 : (inActiveWindow ? 25_000 : 60_000);
  const evalReady = (now - lastEval) >= evalGapMs;
  const cooldownReady = (now - lastChime) >= cooldownMs;
  const hasCue = AMBIENT_TOPIC_CUE_RE.test(nonUrl);

  if (!isIcebreaker && !isImmediateFollowup) {
    if (!evalReady) return false;
    if (!inActiveWindow && !(cooldownReady && (hasCue || msgsSince >= 2))) {
      return false;
    }
  } else if (isImmediateFollowup && !evalReady) {
    return false;
  }
  if (!isOwner && !checkRateLimit(groupId)) return false;

  const ac = new AbortController();
  ambientChimeInFlight.add(gid);
  ambientChimeAborts.set(gid, ac);
  lastAmbientEvalAt.set(gid, now);
  try {
    const silenceMin = Math.max(1, Math.round(silenceMs / 60000));
    const sysPrompt = isIcebreaker
      ? buildIcebreakerSystemPrompt(silenceMin)
      : buildAmbientChimeSystemPrompt(inActiveWindow, isImmediateFollowup);
    const gctx = gctxAll.slice(-12);

    // Enrich ambient chimes (icebreaker / immediate follow-up / image messages) with REAL Gemini Vision
    // if the current message has imageUrls OR an un-analyzed group image arrived in the last 2 minutes!
    const extraParts = [];
    const bucketKey = `g:${gid}`;
    const recentMedia = recentMediaByBucket.get(bucketKey);
    const ambientImgs = (Array.isArray(imageUrls) && imageUrls.length)
      ? imageUrls
      : ((isIcebreaker || isImmediateFollowup) && recentMedia && (Date.now() - recentMedia.at) < 2 * 60 * 1000 && Array.isArray(recentMedia.imageUrls) && recentMedia.imageUrls.length
        ? recentMedia.imageUrls
        : []);
    const cachedVisBefore = recentVisionByBucket.get(bucketKey);
    const hasFreshVision = Boolean(
      cachedVisBefore
      && cachedVisBefore.visionContext
      && cachedVisBefore.visionContext.ok
      && (Date.now() - cachedVisBefore.at) < 2 * 60 * 1000
      && (!recentMedia || cachedVisBefore.at >= recentMedia.at)
    );
    if (ambientImgs.length && !hasFreshVision && visionBridge && typeof visionBridge.inspectMedia === 'function') {
      try {
        const ambVis = await visionBridge.inspectMedia({
          isGroup: true,
          groupId: gid,
          imageUrls: ambientImgs,
          text: t,
          quotedText,
          userQuestion: t || '请简短准确描述这张图片的内容与文字',
          signal: ac.signal,
        });
        if (ac.signal.aborted || activePriorityTasks > 0) return false;
        if (ambVis && ambVis.ok && !ambVis.isNsfw) {
          recentVisionByBucket.set(bucketKey, { at: Date.now(), visionContext: ambVis });
          log(`ambient vision ok group=${gid} mode=${isIcebreaker ? 'icebreaker' : (isImmediateFollowup ? 'followup' : 'chime')} provider=${ambVis.provider}`);
        }
      } catch (ve) {
        if (!ac.signal.aborted) log('ambient vision err: ' + ((ve && ve.message) || ve));
      }
    }

    if (isImmediateFollowup || isIcebreaker || ambientImgs.length) {
      const userDbBlock = qqUserSummaryDb.formatPromptBlock(senderQq, {
        groupId: gid,
        qqNick: senderName,
        text: t,
        mentionedQqs: [],
      });
      if (userDbBlock) extraParts.push(userDbBlock);
      const cachedVis = recentVisionByBucket.get(bucketKey);
      if (cachedVis && cachedVis.visionContext && cachedVis.visionContext.ok && (Date.now() - cachedVis.at) < 10 * 60 * 1000) {
        const v = cachedVis.visionContext;
        extraParts.push(`[刚才看过的画面/视频视觉记忆 · ${v.mediaLabel}：\n${v.description}]`);
      }
    }
    const baseLine = quotedText
      ? `${senderName}（回复「${quotedText.slice(0, 120)}」）：${t || '[图片]'}`
      : `${senderName}：${t || '[图片]'}`;
    const latestLine = extraParts.length ? `${extraParts.join('\n')}\n${baseLine}` : baseLine;
    const history = gctx.length
      ? [...gctx.slice(0, -1), { role: 'user', content: latestLine }]
      : [{ role: 'user', content: latestLine }];

    // Ordered busy-handoff model cascade:
    // - Immediate follow-up: Tier 1 (Gemini Helium) -> busy handoff -> Tier 2 (Gemini Carbon) -> Tier 3 (DeepSeek) -> Tier 4 (GLM-4.5-Flash)
    // - Icebreaker: starts at Gemini Carbon -> busy handoff -> Gemini Helium -> DeepSeek -> GLM-4.5-Flash
    // - Passive ambient eavesdrop: Gemini Helium -> Gemini Carbon -> GLM-4.5-Flash (no paid DeepSeek)
    const llmOpts = isIcebreaker
      ? {
          maxTokens: 220,
          timeoutMs: 40000,
          signal: ac.signal,
          cascadeOnBusy: true,
          noFallback: false,
          allowGlmBusyOverflow: true,
          modelName: config.geminiBackupModel || 'Gemini Carbon (Medium)',
        }
      : (isImmediateFollowup
        ? {
            maxTokens: 320,
            timeoutMs: 25000,
            signal: ac.signal,
            cascadeOnBusy: true,
            noFallback: false,
            allowGlmBusyOverflow: true,
          }
        : {
            maxTokens: 180,
            timeoutMs: 20000,
            signal: ac.signal,
            cascadeOnBusy: true,
            noDeepSeek: true,
            allowGlmBusyOverflow: true,
          });

    let res = await llm.complete(sysPrompt, history, llmOpts);
    if (ac.signal.aborted || activePriorityTasks > 0) return false;
    if (!res.ok || !res.text) return false;
    let out = String(res.text || '').trim();

    // Allow immediate follow-ups to resolve [[WEB_SEARCH]] / [[ASK_HAKIMI]] so factual follow-ups ("你知道这个人是谁吗") actually search!
    if (isImmediateFollowup) {
      const hTag = out.match(/\[\[ASK_HAKIMI\s+([^\]]+)\]\]/i);
      const wTag = !hTag ? out.match(/\[\[WEB_SEARCH\s+([^\]]+)\]\]/i) : null;
      if (hTag || wTag) {
        const attrs = (hTag || wTag)[1];
        const getAttr = (k) => {
          const am = attrs.match(new RegExp(`${k}\\s*=\\s*"([^"]+)"`, 'i')) || attrs.match(new RegExp(`${k}\\s*=\\s*'([^']+)'`, 'i'));
          return am ? am[1].trim() : '';
        };
        const sq = getAttr('query') || t;
        const recentCtxStr = [
          gctx.slice(-6).map((x) => x.content).join(' '),
          extraParts.join(' '),
        ].join(' ');
        const ev = await gatherMultiSourceEvidence(sq, recentCtxStr);
        if (ac.signal.aborted || activePriorityTasks > 0) return false;
        const synthPrompt = [
          `【实时多源求证结果（紧挨着追问）】\n搜索词：${sq}`,
          ev.text ? `\n${ev.text}` : '\n（未查到更多网页摘要，请诚实说明并结合已知信息自然作答）',
          '\n请结合以上多源实证（尤其是 X 原推作者/正文/标签，若有），直接给群友自然、简洁、准确的最终回复（1~3句，不再输出 [[...]] 标签）。',
        ].join('\n');
        const useDeepModel = Boolean(hTag || /(?:是谁|什么角色|出自|哪部|哪个|逻辑)/i.test(`${t} ${sq}`));
        const res2 = await llm.complete(
          sysPrompt,
          [...history.slice(-10), { role: 'user', content: synthPrompt }],
          { ...llmOpts, maxTokens: 320, modelName: useDeepModel ? 'Gemini Carbon (High)' : llmOpts.modelName }
        );
        if (ac.signal.aborted || activePriorityTasks > 0) return false;
        if (res2 && res2.ok && res2.text) {
          res = res2;
          out = String(res2.text || '').trim();
        }
      }
    }

    out = out
      .replace(/\[\[(?:ASK_HAKIMI|WEB_SEARCH|SEND_IMAGE)\s+[^\]]+\]\]/gi, '')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    const parsedDossier = qqUserSummaryDb.extractAndApplyDossierTags(out, senderQq);
    out = (parsedDossier.cleaned || out).trim();

    const modeTag = isIcebreaker ? `icebreaker(silence=${silenceMin}m)` : (isImmediateFollowup ? 'immediate-followup' : 'chime');
    if (!out || /^\[?SKIP\]?$/i.test(out) || out.includes('[SKIP]')) {
      log(`ambient ${modeTag} skipped group=${gid} active=${inActiveWindow}`);
      return false;
    }

    const hardOut = checkHardBlock(out);
    if (hardOut.blocked) return false;
    const nsfwOut = checkNsfwReview(out);
    if (nsfwOut.needsReview) return false;

    if (!pendingGroupCancels.has(groupId)) pendingGroupCancels.set(groupId, new Set());
    pendingGroupCancels.get(groupId).add(ac);
    const pauseMs = isImmediateFollowup
      ? (250 + Math.floor(Math.random() * 350))
      : (900 + Math.floor(Math.random() * 900));
    const okWait = await sleepAbortable(pauseMs, ac.signal);
    pendingGroupCancels.get(groupId).delete(ac);
    if (!okWait || ac.signal.aborted || activePriorityTasks > 0 || isGroupMuted(groupId)) return false;

    const sent = await sendQqGroup(groupId, out, { conversational: true });
    if (sent) {
      pushCtx(getGroupCtx(groupId), 'assistant', out);
      lastAmbientChimeAt.set(gid, Date.now());
      groupMsgsSinceChime.set(gid, 0);
      groupConsecutiveChimes.set(gid, isIcebreaker ? 1 : (groupConsecutiveChimes.get(gid) || 0) + 1);
      const handoffNote = Array.isArray(res.handoffFrom) && res.handoffFrom.length ? ` handoffFrom=${res.handoffFrom.join('>')}` : '';
      log(`ambient ${modeTag} sent group=${gid} provider=${res.provider}${handoffNote}`);
    }
    return sent;
  } catch (err) {
    if (!ac.signal.aborted) log('ambient chime err: ' + ((err && err.message) || err));
    return false;
  } finally {
    ambientChimeInFlight.delete(gid);
    if (ambientChimeAborts.get(gid) === ac) ambientChimeAborts.delete(gid);
  }
}

// =========================================================================
// Main Message Event Handler
// =========================================================================
async function onOneBotEvent(evt) {
  if (!evt || typeof evt !== 'object') return;
  if (evt.self_id) botSelfId = String(evt.self_id);

  // Track QQ login online/offline status from OneBot heartbeat events
  if (evt.post_type === 'meta_event' && evt.meta_event_type === 'heartbeat') {
    const online = Boolean(evt.status && evt.status.online);
    updateQqOnlineState(online, 'heartbeat');
    return;
  }

  // Auto-approve friend requests from Owner & Fu, and group invites from Owner ONLY
  if (evt.post_type === 'request') {
    if (evt.request_type === 'friend') {
      const uid = String(evt.user_id || '');
      if (uid === String(config.ownerQq) || uid === String(config.fuQq)) {
        const r = await callOneBot('set_friend_add_request', { flag: evt.flag, approve: true });
        log(`auto-approved friend request from ${uid}: ok=${Boolean(r && r.retcode === 0)}`);
        sendOwnerTelegram(`🤝 QQ 小号已自动通过 ${uid === String(config.fuQq) ? 'fu' : '主人'}（${uid}）的好友申请！`).catch(() => {});
        if (uid === String(config.fuQq)) {
          setTimeout(() => { fuAssistant.maybeSendFriendIntro(uid).catch(() => {}); }, 3000);
        }
      } else {
        log(`ignored stranger friend request from ${uid}`);
      }
      return;
    }
    if (evt.request_type === 'group' && evt.sub_type === 'invite') {
      const inviter = String(evt.user_id || '');
      const gid = String(evt.group_id || '');
      if (inviter === String(config.ownerQq) && gid) {
        const r = await callOneBot('set_group_add_request', { flag: evt.flag, sub_type: 'invite', approve: true });
        if (!config.allowedGroups.includes(gid)) {
          config.allowedGroups.push(gid);
          saveConfig();
        }
        log(`auto-accepted owner group invite ${gid} & whitelisted: ok=${Boolean(r && r.retcode === 0)}`);
        sendOwnerTelegram(`🎉 QQ 小号已自动接受主人邀请入群（群号 ${gid}）并自动加入白名单！稍后自动向群里打招呼～`).catch(() => {});
        setTimeout(() => { maybeSendGroupIntro(gid).catch(() => {}); }, 3500);
      } else {
        log(`ignored non-owner group invite group=${gid} inviter=${inviter}`);
      }
      return;
    }
    return;
  }

  // Auto-intro when bot itself joins an allowed group (e.g. direct pull by owner)
  if (evt.post_type === 'notice' && evt.notice_type === 'group_increase') {
    const uid = String(evt.user_id || '');
    const gid = String(evt.group_id || '');
    const op = String(evt.operator_id || '');
    if (botSelfId && uid === botSelfId && gid) {
      if (op === String(config.ownerQq) && !config.allowedGroups.includes(gid)) {
        config.allowedGroups.push(gid);
        saveConfig();
        sendOwnerTelegram(`🎉 检测到主人将小号直接拉入群 ${gid}，已自动加白名单并发送入群自我介绍！`).catch(() => {});
      }
      if (!config.groupWhitelistEnabled || config.allowedGroups.includes(gid)) {
        setTimeout(() => { maybeSendGroupIntro(gid).catch(() => {}); }, 3000);
      }
    }
    return;
  }

  // Auto-intro when Fu is added as a QQ friend!
  if (evt.post_type === 'notice' && evt.notice_type === 'friend_add') {
    const uid = String(evt.user_id || '');
    if (uid && uid === String(config.fuQq)) {
      setTimeout(() => { fuAssistant.maybeSendFriendIntro(uid).catch(() => {}); }, 2500);
    }
    return;
  }

  // Record direct QQ Group File uploads (`group_upload`) into recentMediaByBucket & persisted groupCtx!
  if (evt.post_type === 'notice' && evt.notice_type === 'group_upload') {
    const gid = String(evt.group_id || '');
    const uid = String(evt.user_id || '');
    const f = evt.file || {};
    const fName = String(f.name || '').trim();
    if (gid && fName) {
      const bKey = `g:${gid}`;
      const fSeg = {
        name: fName,
        file: fName,
        file_id: String(f.id || ''),
        busid: Number(f.busid || 102),
        url: '',
      };
      recentMediaByBucket.set(bKey, {
        at: Date.now(),
        senderQq: uid,
        imageUrls: [],
        videoSegments: [],
        fileSegments: [fSeg],
      });
      pushCtx(getGroupCtx(gid), 'user', `[群文件上传:${fName}]`);
      log(`recorded group_upload group=${gid} file=${fName} id=${fSeg.file_id}`);
    }
    return;
  }

  if (evt.post_type !== 'message') return;
  const senderQq = String(evt.user_id || '');
  if (!senderQq || (botSelfId && senderQq === botSelfId)) return;

  const isGroup = evt.message_type === 'group';
  const groupId = isGroup ? String(evt.group_id || '') : '';
  const senderQqNick = String((evt.sender && evt.sender.nickname) || '').trim();
  const senderName = (evt.sender && (evt.sender.card || evt.sender.nickname)) || senderQq;
  const isOwner = senderQq === String(config.ownerQq);
  const isFu = senderQq === String(config.fuQq);

  const parsed = parseMessagePayload(evt);

  // 1. OWNER HIGHEST-PRIORITY PREEMPTION (0ms delay, bypasses mute/whitelist/cooldown)
  if (isOwner) {
    const handledCtrl = await tryHandleOwnerControl({
      isGroup,
      groupId,
      cleanText: parsed.cleanText,
      rawText: parsed.text,
      atBot: parsed.atBot,
      imageUrls: parsed.imageUrls,
      replyMsgId: parsed.replyMsgId,
    });
    if (handledCtrl) return;
  }

  // 2. Group gates: whitelist + mute check
  if (isGroup) {
    if (isGroupMuted(groupId)) return;
    if (config.groupWhitelistEnabled && !(config.allowedGroups || []).includes(groupId)) {
      return;
    }
  } else {
    // Private DM: strictly ONLY Owner or Fu (strangers ignored to protect alt QQ & tokens)
    if (!isOwner && !isFu) return;
  }

  const ownerCallName = String(config.ownerGroupCallName || '主人').trim();
  const speakerLabel = isOwner
    ? (ownerCallName || '主人')
    : (senderQqNick || senderName);
  // Touch member's permanent numbered dossier (MEM-xxx) on every message
  const speakerDossier = qqUserSummaryDb.touchMember(senderQq, speakerLabel, { incrementMsg: true });
  // Record passive group message (including parsed markdown/cards/images) into persistent context
  if (isGroup && parsed.ctxText) {
    const codeTag = speakerDossier && speakerDossier.memberCode ? `[${speakerDossier.memberCode}]` : '';
    pushCtx(getGroupCtx(groupId), 'user', `${speakerLabel}${codeTag}：${parsed.ctxText}`);
  }

  // Prevent bot-vs-bot loops on official QQ bot markdown template cards (e.g., auto-welcome banners)
  if (isGroup && parsed.isOfficialBotCard && !isOwner) {
    log(`recorded official-bot markdown card from ${senderName}(${senderQq}) into group ${groupId} ctx without triggering reply`);
    return;
  }

  // 3. Hard Policy Filter on inbound message (politics / violence / crime)
  const hardIn = checkHardBlock(parsed.text + ' ' + parsed.jsonCardText);
  if (hardIn.blocked) {
    if (parsed.atBot || !isGroup) {
      const refusal = '这个话题我就不掺和啦～咱们聊点游戏、番剧或者好玩的吧！';
      if (isGroup) await sendQqGroup(groupId, refusal);
      else await sendQqPrivate(senderQq, refusal);
    }
    return;
  }

  const bucketKey = isGroup ? `g:${groupId}` : `u:${senderQq}`;

  // Record any media posted in this bucket (even without @bot) so an immediate unquoted
  // follow-up like "@大肥鱼 你看看这是什么" automatically attaches the video/file/image just posted!
  if (parsed.imageUrls.length || (parsed.videoSegments && parsed.videoSegments.length) || (parsed.fileSegments && parsed.fileSegments.length)) {
    recentMediaByBucket.set(bucketKey, {
      at: Date.now(),
      senderQq,
      imageUrls: [...parsed.imageUrls],
      videoSegments: [...(parsed.videoSegments || [])],
      fileSegments: [...(parsed.fileSegments || [])],
    });
  }

  // 3.5 Handle pending X-to-GIF / fuzzy branch follow-up choice WITHOUT requiring @bot!
  // Note: handlePendingChoice itself immediately replies with "收到..." when the message matches the pending choice.
  if (xMedia.hasPendingChoice(bucketKey, senderQq)) {
    const handledChoice = await runPriorityTask('x-media-choice', () => xMedia.handlePendingChoice({
      bucketKey,
      isGroup,
      groupId,
      senderQq,
      cleanText: parsed.cleanText,
    }));
    if (handledChoice) return;
  }

  // 3.6 Handle pending universal intent disambiguation follow-up WITHOUT requiring @bot!
  let disambigFallthroughToChatText = '';
  if (intentDisambig.hasPending(bucketKey, senderQq)) {
    const resChoice = intentDisambig.resolveReply(bucketKey, senderQq, parsed.cleanText);
    if (resChoice.matched) {
      if (resChoice.kind === 'cancel') {
        const msg = '好嘞，先取消啦～有需要随时喊我！';
        if (isGroup) await sendQqGroup(groupId, msg, { atUserId: senderQq });
        else await sendQqPrivate(senderQq, msg);
        return;
      }
      if (resChoice.kind === 'chat') {
        disambigFallthroughToChatText = (resChoice.pending && resChoice.pending.originalText) || parsed.cleanText;
      } else if (resChoice.kind === 'option' && resChoice.option) {
        const scopeForChoice = isGroup ? 'group' : (isFu ? 'fu_dm' : 'owner_dm');
        await runPriorityTask(`disambig:${resChoice.option.action}`, async () => {
          const ackTxt = pickVariedAck(bucketKey, !isGroup && isFu, 'task');
          if (isGroup) await sendQqGroup(groupId, ackTxt);
          else await sendQqPrivate(senderQq, ackTxt);
          await executeDisambigAction({
            option: resChoice.option,
            pending: resChoice.pending,
            bucketKey,
            scope: scopeForChoice,
            isGroup,
            groupId,
            senderQq,
            senderName,
            isOwner,
          });
        });
        return;
      }
    }
  }

  const branchKey = `${bucketKey}:${senderQq}`;
  if (pendingBranchPrompts.has(branchKey)) pendingBranchPrompts.delete(branchKey);

  // Pre-fetch quoted reply message whenever replyMsgId exists (supports quoting cards, images, links, videos, files, and text — even without @bot!)
  let imageUrls = [...parsed.imageUrls];
  let videoSegments = [...(parsed.videoSegments || [])];
  let fileSegments = [...(parsed.fileSegments || [])];
  let quotedText = '';
  let quotedJsonCardText = '';
  let repliedToBot = false;
  if (parsed.replyMsgId) {
    const qm = await fetchQuotedMessageMedia(parsed.replyMsgId);
    if (qm.imageUrls.length) imageUrls.push(...qm.imageUrls);
    if (qm.videoSegments && qm.videoSegments.length) videoSegments.push(...qm.videoSegments);
    if (qm.fileSegments && qm.fileSegments.length) fileSegments.push(...qm.fileSegments);
    if (qm.text) quotedText = qm.senderName ? `${qm.senderName}：${qm.text}` : qm.text;
    if (qm.jsonCardText) quotedJsonCardText = qm.jsonCardText;
    if (botSelfId && qm.senderId && String(qm.senderId) === String(botSelfId)) {
      repliedToBot = true;
    }
  }
  // Auto-inherit media posted right above (within 3 minutes) OR mentioned in persisted groupCtx
  // OR latest uploaded group media file when user asks a visual question without clicking Quote/Reply!
  const VISUAL_FOLLOWUP_RE = /(?:看看|看下|看一看|看一下|这是什么|这是啥|这啥|啥意思|什么意思|讲了啥|讲什么|演的啥|画的啥|谁画的|什么番|哪一集|翻译|识图|听一下|说的啥|什么歌|BGM|bgm|上面那个|刚才那个|这个视频|这视频|那个视频|这张图|这图|那个文件|这个文件|群文件)/i;
  let inferredMediaName = '';
  if (!imageUrls.length && !videoSegments.length && !fileSegments.length && VISUAL_FOLLOWUP_RE.test(parsed.cleanText)) {
    const recMedia = recentMediaByBucket.get(bucketKey);
    if (recMedia && (Date.now() - recMedia.at) <= 10 * 60 * 1000) {
      if (recMedia.imageUrls.length) imageUrls.push(...recMedia.imageUrls);
      if (recMedia.videoSegments.length) videoSegments.push(...recMedia.videoSegments);
      if (recMedia.fileSegments.length) fileSegments.push(...recMedia.fileSegments);
      log(`auto-attached recent unquoted media from ${Math.round((Date.now() - recMedia.at) / 1000)}s ago (img=${imageUrls.length}, vid=${videoSegments.length}, file=${fileSegments.length})`);
    } else if (isGroup) {
      // Fallback 1: scan persisted groupCtx (survives hot restarts!) for a recent media filename
      const recentTurns = getGroupCtx(groupId).slice(-12).reverse();
      for (const turn of recentTurns) {
        const hitName = visionBridge.detectMentionedMediaName(turn.content || '', '');
        if (hitName) {
          inferredMediaName = hitName;
          log(`inferred media filename from persisted groupCtx: ${inferredMediaName}`);
          break;
        }
      }
      // Fallback 2: if user explicitly asks about "刚才那个视频/群文件" and nothing in ctx, peek latest group video/image file
      if (!inferredMediaName && /(?:刚才那个视频|那个视频|这个视频|群文件)/.test(parsed.cleanText)) {
        const root = await callOneBot('get_group_root_files', { group_id: Number(groupId), file_count: 20 }).catch(() => null);
        const latestMedia = ((root && root.data && root.data.files) || [])
          .filter((f) => /\.(?:mp4|mov|webm|mkv|gif|png|jpe?g|webp)$/i.test(String(f.file_name || '')))
          .sort((a, b) => Number(b.upload_time || 0) - Number(a.upload_time || 0))[0];
        if (latestMedia && latestMedia.file_name) {
          fileSegments.push({
            name: latestMedia.file_name,
            file: latestMedia.file_name,
            file_id: latestMedia.file_id,
            busid: Number(latestMedia.busid || 102),
            url: '',
          });
          log(`inferred latest group media file: ${latestMedia.file_name}`);
        }
      }
    }
  }
  const directCall = Boolean(parsed.atBot || repliedToBot || disambigFallthroughToChatText);
  if (isGroup && directCall) {
    groupConsecutiveChimes.set(groupId, 0);
    groupMsgsSinceChime.set(groupId, 0);
  }

  let ackSent = false;
  const sendImmediateAck = async (forceMode = '') => {
    if (ackSent) return;
    ackSent = true;
    const bucket = isGroup ? `g:${groupId}` : `u:${senderQq}`;
    const mode = forceMode || classifyAckMode({
      text: parsed.cleanText || parsed.text,
      imageUrls,
      videoSegments,
      fileSegments,
    });
    const text = pickVariedAck(bucket, !isGroup && isFu, mode);
    if (isGroup) await sendQqGroup(groupId, text);
    else await sendQqPrivate(senderQq, text);
  };

  // 4. Silent Auto-Parsers in allowed groups & DMs (Bilibili shortlink/card + X/Twitter safe parser)
  const includeQuotedLinks = Boolean(parsed.atBot || !isGroup);
  const combinedForLinks = `${parsed.text} ${parsed.jsonCardText} ${includeQuotedLinks ? quotedText : ''} ${includeQuotedLinks ? quotedJsonCardText : ''}`;
  const unescapedLinks = combinedForLinks.replace(/\\+\//g, '/');
  let resolvedLinkSummary = '';
  if (!parsed.atBot || /b23\.tv|bili2233\.cn|BV1|x\.com|twitter\.com/i.test(unescapedLinks)) {
    // 4a. Bilibili shortlink / card (supports QQ Mini-App qqdocurl with escaped \/)
    const biliTarget = tools.extractBiliTargets(unescapedLinks);
    if (biliTarget.shortUrl || biliTarget.bvid) {
      activePriorityTasks++;
      abortAllAmbientChimes('bili-link');
      try {
      if (parsed.atBot || !isGroup) await sendImmediateAck('task');
      const resolved = await tools.resolveBilibiliLink(unescapedLinks, groupId || senderQq, { skipDedup: Boolean(parsed.atBot) });
      if (resolved && resolved.ok && !resolved.skippedDedup) {
        const hardBili = checkHardBlock(resolved.text);
        if (!hardBili.blocked) {
          const nsfwBili = checkNsfwReview(resolved.text);
          if (isGroup && nsfwBili.needsReview) {
            await routeToTelegramReview({
              groupId,
              requesterQq: senderQq,
              requesterName: senderName,
              sourceType: 'bilibili_link',
              reason: nsfwBili.reason,
              originalPrompt: parsed.text,
              fullText: resolved.text,
              textOnlyFallback: resolved.text,
              imageUrl: resolved.coverUrl,
            });
            return;
          }
          if (isGroup) {
            const ac = new AbortController();
            if (!pendingGroupCancels.has(groupId)) pendingGroupCancels.set(groupId, new Set());
            pendingGroupCancels.get(groupId).add(ac);
            const okWait = await sleepAbortable(isOwner ? 300 : humanDelayMs(), ac.signal);
            pendingGroupCancels.get(groupId).delete(ac);
            if (!okWait || isGroupMuted(groupId)) return;
            await sendQqGroup(groupId, resolved.text);
            pushCtx(getGroupCtx(groupId), 'assistant', resolved.text);
          } else {
            await sendQqPrivate(senderQq, resolved.text);
          }
          resolvedLinkSummary = resolved.text;
          const leftover = parsed.cleanText.replace(/https?:\/\/\S+/gi, '').trim();
          if (!parsed.atBot || !leftover) return;
        }
      }
      } finally {
        activePriorityTasks = Math.max(0, activePriorityTasks - 1);
        lastPriorityTaskEndAt = Date.now();
      }
    }

    // 4b. X / Twitter full tweet card screenshot + native Grok translation (Original + Translated dual cards!)
    const xTarget = tools.extractXStatus(unescapedLinks);
    const isDirectMediaCmd = xMedia.isMediaCommand(parsed.cleanText);
    if (xTarget && !isDirectMediaCmd) {
      activePriorityTasks++;
      abortAllAmbientChimes('x-link');
      try {
      if (parsed.atBot || !isGroup) await sendImmediateAck('task');
      const tw = await tools.resolveXLink(unescapedLinks, groupId || senderQq, { skipDedup: Boolean(parsed.atBot) });
      if (tw && tw.ok && !tw.skippedDedup) {
        xMedia.rememberTweet(bucketKey, tw);
        const combinedRaw = [tw.rawText, tw.quote && tw.quote.rawText].filter(Boolean).join('\n');
        const hardTw = checkHardBlock(combinedRaw);
        if (hardTw.blocked) {
          if (parsed.atBot || !isGroup) {
            const refuse = '这条推文触发了安全红线，我这边不能发出来哦～';
            if (isGroup) await sendQqGroup(groupId, refuse);
            else await sendQqPrivate(senderQq, refuse);
          }
          return;
        }

        // Translate foreign main text & quoted text: prefer X's native Grok translation from fxtwitter `/zh`, fallback to Gemini Ultra
        let mainZh = '';
        let quoteZh = '';
        let translateProvider = '';
        let usedLlmFallback = false;

        const mainIsForeign = Boolean(tw.rawText && tw.lang && !/^zh/i.test(tw.lang) && !/^und|zxx|qme$/i.test(tw.lang));
        if (mainIsForeign) {
          if (tw.translation && tw.translation.text) {
            mainZh = tw.translation.text;
            translateProvider = tw.translation.provider || 'grok';
          } else {
            usedLlmFallback = true;
            const tr = await llm.complete(
              '你是精准简洁的推文翻译官。只输出自然流畅的中文翻译，不加多余解释；若涉及敏感政治暴力违法，只回复 [BLOCK]。',
              [{ role: 'user', content: tw.rawText.slice(0, 700) }],
              { maxTokens: 280 },
            );
            if (tr.ok && !/\[BLOCK\]/i.test(tr.text)) {
              mainZh = tr.text;
              translateProvider = 'gemini';
            }
          }
        }

        const q = tw.quote || null;
        const quoteIsForeign = Boolean(q && q.rawText && q.lang && !/^zh/i.test(q.lang) && !/^und|zxx|qme$/i.test(q.lang));
        if (quoteIsForeign) {
          if (q.translation && q.translation.text) {
            quoteZh = q.translation.text;
            if (!translateProvider) translateProvider = q.translation.provider || 'grok';
          } else {
            usedLlmFallback = true;
            const qtr = await llm.complete(
              '你是精准简洁的推文翻译官。只输出自然流畅的中文翻译，不加多余解释；若涉及敏感政治暴力违法，只回复 [BLOCK]。',
              [{ role: 'user', content: q.rawText.slice(0, 700) }],
              { maxTokens: 280 },
            );
            if (qtr.ok && !/\[BLOCK\]/i.test(qtr.text)) {
              quoteZh = qtr.text;
              if (!translateProvider) translateProvider = 'gemini';
            }
          }
        }

        const summary = [
          `🐦 X 推文解析（@${tw.screenName} · ${tw.authorName}）`,
          mainZh ? `译文(${translateProvider || 'Grok'})：${mainZh}` : (tw.rawText ? `正文：${tw.rawText.slice(0, 260)}` : ''),
          q ? `↪ 引用 @${q.screenName}：${quoteZh || q.rawText.slice(0, 180)}` : '',
          `❤ ${tw.likes}｜🔁 ${tw.retweets}${tw.mediaCount ? `｜含 ${tw.mediaCount} 个媒体` : ''}`,
          tw.url,
        ].filter(Boolean).join('\n');

        const nsfwTw = checkNsfwReview(`${combinedRaw} ${mainZh} ${quoteZh}`, {
          possiblySensitive: Boolean(tw.possiblySensitive || (q && q.possiblySensitive)),
        });
        if (isGroup && nsfwTw.needsReview) {
          await routeToTelegramReview({
            groupId,
            requesterQq: senderQq,
            requesterName: senderName,
            sourceType: 'x_link',
            reason: nsfwTw.reason,
            originalPrompt: parsed.text,
            fullText: summary,
            textOnlyFallback: summary,
            imageUrl: tw.imageUrl,
          });
          await sendQqGroup(groupId, '这条 X 推文带敏感/擦边标记，我先呈给主人审核一下，等放行再发群里哦～');
          return;
        }

        // Render full X tweet screenshot(s): 1 original card + 1 Grok-translated card if foreign!
        const rendered = await xCard.renderCards({ tw, mainZh, quoteZh, translateProvider });

        if (isGroup && !usedLlmFallback && (!rendered.ok || !rendered.files.length)) {
          const ac = new AbortController();
          if (!pendingGroupCancels.has(groupId)) pendingGroupCancels.set(groupId, new Set());
          pendingGroupCancels.get(groupId).add(ac);
          const okWait = await sleepAbortable(isOwner ? 300 : humanDelayMs(), ac.signal);
          pendingGroupCancels.get(groupId).delete(ac);
          if (!okWait || isGroupMuted(groupId)) return;
        }
        if (isGroup && isGroupMuted(groupId)) return;

        if (rendered.ok && rendered.files.length) {
          for (const card of rendered.files) {
            const r1 = await callOneBot(isGroup ? 'send_group_msg' : 'send_private_msg', {
              ...(isGroup ? { group_id: Number(groupId) } : { user_id: Number(senderQq) }),
              message: [{ type: 'image', data: { file: card.containerUrl } }],
            });
            if (!r1 || r1.retcode !== 0) {
              const b64 = fs.readFileSync(card.hostPath).toString('base64');
              await callOneBot(isGroup ? 'send_group_msg' : 'send_private_msg', {
                ...(isGroup ? { group_id: Number(groupId) } : { user_id: Number(senderQq) }),
                message: [{ type: 'image', data: { file: `base64://${b64}` } }],
              });
            }
          }
          const foot = `🐦 @${tw.screenName}${rendered.files.length === 2 ? `（原图 + ${/grok/i.test(translateProvider) ? 'Grok' : 'Gemini'} 翻译图）` : '（原推截图）'}${q ? ' · 含引用原帖' : ''}\n${tw.url}`;
          if (isGroup) {
            await sendQqGroup(groupId, foot);
            pushCtx(getGroupCtx(groupId), 'assistant', summary);
          } else {
            await sendQqPrivate(senderQq, foot);
          }
        } else {
          if (isGroup) {
            await sendQqGroup(groupId, summary, { imageUrl: tw.mediaType === 'photo' ? tw.imageUrl : '' });
            pushCtx(getGroupCtx(groupId), 'assistant', summary);
          } else {
            await sendQqPrivate(senderQq, summary, { imageUrl: tw.mediaType === 'photo' ? tw.imageUrl : '' });
          }
        }

        resolvedLinkSummary = summary;
        const leftover = parsed.cleanText.replace(/https?:\/\/\S+/gi, '').trim();
        if (!parsed.atBot || !leftover) return;
      }
      } finally {
        activePriorityTasks = Math.max(0, activePriorityTasks - 1);
        lastPriorityTaskEndAt = Date.now();
      }
    }
  }

  // 5. In groups: respond when @bot/alias/reply-to-bot OR ambient command/fuzzy intent OR natural conversational chime-in!
  const ambient = isGroup && !directCall
    ? detectAmbientGroupIntent({
        cleanText: parsed.cleanText,
        imageUrls,
        hasRecentTweet: Boolean(xMedia.getRecentTweet(bucketKey)),
        hasQuotedMedia: Boolean(quotedText && /x\.com|twitter\.com|X 推文解析|GIF|VIDEO/i.test(quotedText)),
      })
    : { triggered: false };

  if (isGroup && !directCall && !ambient.triggered) {
    await maybeAmbientGroupChime({
      groupId,
      senderQq,
      senderName: speakerLabel,
      cleanText: parsed.cleanText,
      quotedText,
      isOwner,
      imageUrls,
    });
    return;
  }

  // Handle universal fuzzy-intent disambiguation across ALL QQ modules (replaces old image-only prompt)
  if (!disambigFallthroughToChatText && (directCall || !isGroup || ambient.kind === 'fuzzy_image')) {
    const disambigHit = intentDisambig.detect(parsed.cleanText, {
      bucketKey,
      senderQq,
      isGroup,
      isOwner,
      scope: isGroup ? 'group' : (isFu ? 'fu_dm' : 'owner_dm'),
      imageUrls,
      quotedText,
      hasRecentTweet: Boolean(xMedia.getRecentTweet(bucketKey)),
      hasXUrl: Boolean(tools.extractXStatus(`${parsed.text} ${quotedText}`)),
    });
    if (disambigHit && disambigHit.promptText) {
      if (isGroup) await sendQqGroup(groupId, disambigHit.promptText, { atUserId: senderQq });
      else await sendQqPrivate(senderQq, disambigHit.promptText);
      return;
    }
  }

  // Rate limit for non-owner group chat (always acknowledge direct calls so no instruction is ghosted!)
  if (isGroup && !isOwner && !checkRateLimit(groupId)) {
    if (directCall) {
      await sendQqGroup(groupId, '收到啦～不过群里刚才刷太快触发了防风控保护，等我喘口气两分钟后再喊我哈！', { atUserId: senderQq });
    }
    return;
  }
  const scope = isGroup ? 'group' : (isFu ? 'fu_dm' : 'owner_dm');

  // 6. All active tasks below ALWAYS preempt ambient listening!
  await runPriorityTask(`${scope}:${ambient.kind || (directCall ? 'direct' : 'dm')}`, async () => {
  // Fu Private DM Assistant Commands (reminders, parcels, mail digest, wishes -> Owner Telegram)
  if (scope === 'fu_dm') {
    const fuDirect = await fuAssistant.handleFuMessage({ fuQq: senderQq, text: parsed.cleanText });
    if (fuDirect) {
      fuAssistant.appendFuTurn('user', parsed.cleanText);
      fuAssistant.appendFuTurn('assistant', fuDirect);
      await sendQqPrivate(senderQq, fuDirect);
      return;
    }
  }

  // 7. Check inbound NSFW/exposed request in group -> hold for Owner Telegram review!
  const nsfwIn = checkNsfwReview(parsed.cleanText);
  if (isGroup && nsfwIn.needsReview && !imageUrls.length) {
    await routeToTelegramReview({
      groupId,
      requesterQq: senderQq,
      requesterName: senderName,
      sourceType: 'group_request',
      reason: nsfwIn.reason,
      originalPrompt: parsed.text,
      fullText: `群友 ${senderName} 请求：${parsed.cleanText}`,
      textOnlyFallback: '这条内容有点擦边，主人审核完前我先不往群里发啦～',
      imageUrl: '',
    });
    await sendQqGroup(groupId, '唔，这个尺度有点危险容易被腾讯封号！我先呈给主人审核一下，等放行再说哦～');
    return;
  }

  // Immediately acknowledge active instructions before slow module/Gemini processing
  await sendImmediateAck();

  // 7.1 Context recall & Interrupted-task manual resume ("继续刚才没有完成的工程" / "查上下文")
  if (/^(?:帮我|请)?(?:继续|接着做?|恢复|跑完)(?:刚才|上面|之前|上次)?(?:没有?完成的?|未完成的?|中断的?)?(?:工程|任务|工作|活儿?|那个|剩下的?)[吧呀呢哦~～!！。.]*$/i.test(parsed.cleanText)) {
    const incomplete = ctxStore.findLatestIncompleteForBucket(bucketKey);
    if (incomplete) {
      await resumeInterruptedTask(incomplete, { autoBoot: false });
      return;
    }
    const recentTw = xMedia.getRecentTweet(bucketKey);
    if (recentTw && Array.isArray(recentTw.videoItems) && recentTw.videoItems.length > 1) {
      await xMedia.handleMediaRequest({
        bucketKey,
        isGroup,
        groupId,
        senderQq,
        senderName,
        cleanText: '把剩下的全部转gif 不用扣',
        rawText: '把剩下的全部转gif 不用扣',
        quotedText,
        quotedJsonCardText,
      });
      return;
    }
    const recentList = ctxStore.formatRecentTasksSnapshot(bucketKey, 4);
    const noHitMsg = recentList
      ? `🔍 我查了持久化任务记录，目前没有挂起中断中的工程哦～\n【近期任务记录】\n${recentList}\n如果是想重跑其中某一项，直接跟我说名字或引用那条消息就行！`
      : '🔍 我刚查了持久化任务记录，当前没有未完成或被热重启中断的工程哦～直接告诉我接下来要干啥就行！';
    if (isGroup) await sendQqGroup(groupId, noHitMsg, { atUserId: senderQq });
    else await sendQqPrivate(senderQq, noHitMsg);
    return;
  }

  if (/^(?:帮我|请)?(?:查一?下?|看看|回顾一?下?|翻一?下?)(?:刚才的?|最近的?)?(?:上下文|聊天记录|对话记录|刚才聊了啥|刚才说到哪了|任务记录)[吗呢呀？?]*$/i.test(parsed.cleanText)) {
    const hist = ctxStore.searchHistory(bucketKey, '', 8);
    const taskSnap = ctxStore.formatRecentTasksSnapshot(bucketKey, 5);
    const histLines = hist.length
      ? hist.map((h) => `• ${h.role === 'assistant' ? '大肥鱼' : '群友'}：${String(h.content || '').slice(0, 70)}`).join('\n')
      : '• 暂无持久化聊天片段';
    const msg = `🧠 持久化上下文回顾（热重启不断档）：\n${histLines}${taskSnap ? `\n\n📌 近期任务账本：\n${taskSnap}` : ''}`;
    if (isGroup) await sendQqGroup(groupId, msg, { atUserId: senderQq });
    else await sendQqPrivate(senderQq, msg);
    return;
  }

  // 7.15 群友编号档案 & 记仇小本本 + 桌宠自愿联动绑定码（生成桌宠绑定码 / 查桌宠同步 / 解绑桌宠同步）
  {
    const ct = String(parsed.cleanText || '').trim();
    if (/^(?:帮我|请)?(?:生成|获取|来一个|要一个)?桌宠(?:记忆)?(?:联动|同步)?绑定码$|^绑定桌宠$/i.test(ct)) {
      const r = petSyncRelay.generateBindCode({ qq: senderQq, qqNick: speakerLabel });
      const msg = r.ok
        ? [
            `🔗 【桌宠脱敏联动 · 一次性绑定码】`,
            `• 你的专属编号：${r.memberCode}（${r.isFu ? 'Fu 专属私密隔离池，默认绝不进公开群' : '群友自愿脱敏印象模式'}）`,
            `• 6 位绑定码：${r.bindCode}（${r.expiresMinutes} 分钟内有效，用完即废）`,
            `• 中继地址：${r.publicUrl}`,
            `💡 在桌面大肥鱼「设置 → QQ 记忆联动」里粘贴绑定码开启即可（绝不上传原始聊天记录，只同步脱敏兴趣与游戏标签，随时可「解绑桌宠同步」一键清空）！`,
          ].join('\n')
        : `⚠️ 生成绑定码失败：${r.error}`;
      if (isGroup) await sendQqGroup(groupId, msg, { atUserId: senderQq });
      else await sendQqPrivate(senderQq, msg);
      return;
    }
    if (/^(?:帮我|请)?(?:解绑|解除|取消|关闭)桌宠(?:记忆)?(?:联动|同步|绑定)?$/i.test(ct)) {
      const r = petSyncRelay.unbindByQq(senderQq);
      const msg = r.hadBinding
        ? '🔓 已彻底解绑你的桌宠同步令牌，并立刻清空云端所有脱敏同步印象～'
        : '🔓 你当前没有绑定桌宠同步哦～';
      if (isGroup) await sendQqGroup(groupId, msg, { atUserId: senderQq });
      else await sendQqPrivate(senderQq, msg);
      return;
    }
    if (/^(?:帮我|请)?(?:查一?下?|查看|看看)?(?:我的)?桌宠(?:记忆)?(?:联动|同步)(?:状态)?$/i.test(ct)) {
      const st = petSyncRelay.getBindingStatusForQq(senderQq);
      const msg = st.bound
        ? [
            `🔗 你的桌宠联动状态（${st.memberCode} · 已绑定 ✅）`,
            `• 隔离模式：${st.scope === 'fu_private' ? 'Fu 专属私密池（仅私聊可见）' : (st.shareInGroup ? '群聊脱敏印象可见' : '仅本人私聊可见')}`,
            `• 绑定设备：${st.deviceName}`,
            `• 最近同步：${st.lastSyncAt ? new Date(st.lastSyncAt).toLocaleString('zh-CN', { timeZone: 'Asia/Tokyo' }) : '尚未推送过摘要'}`,
            `• 随时发「解绑桌宠同步」可一键撤销并清空。`,
          ].join('\n')
        : '🔗 你尚未绑定桌宠同步哦（默认关闭）～想开启直接发「生成桌宠绑定码」即可！';
      if (isGroup) await sendQqGroup(groupId, msg, { atUserId: senderQq });
      else await sendQqPrivate(senderQq, msg);
      return;
    }
    if (/^(?:帮我|请)?(?:看看|查一?下|查看)?(?:群友编号表|群友档案目录|小本本目录|所有小本本)[吗呢呀？?]*$/i.test(ct)) {
      const txt = qqUserSummaryDb.formatAllDossiersListText();
      if (isGroup) await sendQqGroup(groupId, txt, { atUserId: senderQq });
      else await sendQqPrivate(senderQq, txt);
      return;
    }
    const viewMatch = ct.match(/^(?:帮我|请)?(?:翻一?下?|查一?下?|看看|查看)(?:我的|他的|她的)?(?:记仇)?小本本(?:\s*(MEM-\d{3}))?[吗呢呀？?]*$/i)
      || ct.match(/^(?:查|看)\s*(MEM-\d{3})(?:\s*(?:的)?小本本)?$/i);
    if (viewMatch) {
      const explicitCode = viewMatch[1] || '';
      const targetRef = explicitCode
        || ((parsed.mentionedQqs && parsed.mentionedQqs[0]) || '')
        || senderQq;
      const txt = qqUserSummaryDb.formatDossierViewText(targetRef, { groupId: isGroup ? groupId : '' });
      if (isGroup) await sendQqGroup(groupId, txt, { atUserId: senderQq });
      else await sendQqPrivate(senderQq, txt);
      return;
    }
    const addNoteMatch = ct.match(/^(?:帮我)?(?:记一?笔?小本本|记进?小本本|记仇|写进?小本本)(?:[：:\s]+(MEM-\d{3}))?[：:\s]+([\s\S]+)$/i);
    if (addNoteMatch) {
      const explicitCode = addNoteMatch[1] || '';
      const noteBody = String(addNoteMatch[2] || '').trim();
      const targetQq = explicitCode ? '' : ((parsed.mentionedQqs && parsed.mentionedQqs[0]) || senderQq);
      const r = qqUserSummaryDb.addNotebookNote({
        memberCode: explicitCode,
        qq: targetQq,
        qqNick: targetQq === senderQq ? speakerLabel : '',
        tag: /记仇/.test(ct) ? '记仇' : '小本本',
        text: noteBody,
        authorQq: senderQq,
      });
      const reply = r.ok
        ? `📒 唰唰唰记下啦！已写入【${r.memberCode}（${r.qqNick}）】的记仇小本本（当前共 ${r.totalNotes || 1} 条）：「${noteBody.slice(0, 60)}」～`
        : `⚠️ 没记上：${r.error}`;
      if (isGroup) await sendQqGroup(groupId, reply, { atUserId: senderQq });
      else await sendQqPrivate(senderQq, reply);
      return;
    }
    if (isOwner) {
      const delMatch = ct.match(/^(?:删|删除|清除)(?:小本本|记仇)\s+(MEM-\d{3})(?:\s+(\d+|全部))?$/i);
      if (delMatch) {
        const code = delMatch[1].toUpperCase();
        const arg = String(delMatch[2] || '').trim();
        const r = qqUserSummaryDb.deleteNotebookNote({
          memberCode: code,
          index1Based: /^\d+$/.test(arg) ? Number(arg) : 0,
          clearAll: arg === '全部' || !arg,
        });
        const reply = r.ok
          ? (arg && /^\d+$/.test(arg) ? `🗑️ 已从 ${r.memberCode} 小本本删掉第 ${arg} 条啦！` : `🧹 已清空 ${r.memberCode} 的记仇小本本（共 ${r.removedCount} 条）！`)
          : `⚠️ 删除失败：${r.error}`;
        if (isGroup) await sendQqGroup(groupId, reply, { atUserId: senderQq });
        else await sendQqPrivate(senderQq, reply);
        return;
      }
    }
  }

  // 7.5 X/Twitter Media Studio: MP4 download & <6MB GIF workflow (ONLY when an X link / quoted tweet / recent tweet actually exists, NEVER hijacking general "找表情包"!)
  const hasXMediaContext = Boolean(
    tools.extractXStatus(`${parsed.text} ${quotedText} ${quotedJsonCardText}`)
    || xMedia.getRecentTweet(bucketKey)
    || /x\.com|twitter\.com|推文|X上|推特/i.test(`${parsed.text} ${quotedText} ${quotedJsonCardText}`)
  );
  const isOnlineMemeSearchReq = /(?:联机|上网|网上|搜|找).{0,8}(?:表情包|梗图|配图|斗图)|^(?:帮我|给我)?(?:发|来|整)(?:个|张|几张|一些)?[^\s]{0,14}(?:表情包|梗图)[吧呀啊!！~～]*$/i.test(parsed.cleanText);
  if (xMedia.isMediaCommand(parsed.cleanText) && hasXMediaContext && !isOnlineMemeSearchReq) {
    const handledMedia = await xMedia.handleMediaRequest({
      bucketKey,
      isGroup,
      groupId,
      senderQq,
      senderName,
      cleanText: parsed.cleanText,
      rawText: parsed.text,
      quotedText,
      quotedJsonCardText,
    });
    if (handledMedia) return;
  }

  // 7.55 Online SafeSearch Meme / Reaction Image Direct Send ("发大肥鱼表情包" / "联机找一些表情包发出来")
  if (isOnlineMemeSearchReq) {
    const memeQ = parsed.cleanText
      .replace(/(?:这个时候|这时候|那就|请|帮我|给我|联机|上网|网上|找一些|找几张|找个|找|搜一些|搜|发一些|发几张|发个|发出来|发|来张|来个|就OK|就ok|OK|ok|辣|啦|吧|呀|啊|！|!)/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim() || '可爱 蓝鲸 大肥鱼 表情包';
    const wantMulti = /一些|几张|多发|两张|2张/.test(parsed.cleanText);
    const imgRes = await tools.searchSafeImages(memeQ.includes('表情包') ? memeQ : `${memeQ} 表情包`, { maxCount: wantMulti ? 2 : 1 });
    if (imgRes.ok && imgRes.images.length) {
      for (const im of imgRes.images) {
        if (isGroup) await sendQqGroup(groupId, '', { imageUrl: im.base64Uri });
        else await sendQqPrivate(senderQq, '', { imageUrl: im.base64Uri });
      }
      const cap = `✨ 联机扒拉到 ${imgRes.images.length} 张「${memeQ}」表情包送你啦～`;
      if (isGroup) await sendQqGroup(groupId, cap, { atUserId: senderQq });
      else await sendQqPrivate(senderQq, cap);
      log(`online meme sent query="${memeQ}" count=${imgRes.images.length}`);
      return;
    }
  }

  // 7.6 Image Foreign-Text OCR Translation + Typesetting + Author/Translator Watermark
  if (imgTranslate.isTranslateImageCommand(parsed.cleanText, imageUrls)) {
    const trWatchdog = createTaskWatchdog({
      taskName: '外语图嵌字翻译',
      isGroup,
      groupId,
      senderQq,
      senderName,
      initialStage: '识别外语文字与排版',
    });
    try {
      const handledImgTr = await imgTranslate.handleTranslateImage({
        isGroup,
        groupId,
        senderQq,
        senderName,
        cleanText: parsed.cleanText,
        imageUrls,
        quotedText,
      });
      if (handledImgTr) return;
    } catch (err) {
      await trWatchdog.fail(err);
      return;
    } finally {
      trWatchdog.stop();
    }
  }

  // Prepare abortable human-like delay for instant modules (Owner bypasses long delay)
  const ac = new AbortController();
  if (isGroup) {
    if (!pendingGroupCancels.has(groupId)) pendingGroupCancels.set(groupId, new Set());
    pendingGroupCancels.get(groupId).add(ac);
  }
  const delayStart = Date.now();
  const targetDelay = isGroup ? (isOwner ? 800 : humanDelayMs()) : 400;

  try {
    const effectiveChatInput = disambigFallthroughToChatText || parsed.cleanText;
    let replyText = '';
    let replyImage = '';
    let needsReview = false;
    let reviewReason = '';
    let fullReviewText = '';
    let extraUrls = [];

    // 7.9 Universal Vision-First Pre-Pass for ALL modules & LLM brain!
    //     Skip only for dedicated specialized image tools that run their own custom image pipeline
    //     (SauceNAO reverse source search, meal calorie OCR, poster .ics OCR, monthly-pass OCR).
    const dedicatedImageToolRe = /(?:搜图|出处|画师|哪一集|番名|原图|sauce|trace|算热量|记饮食|提取日程|记月卡|录月卡)/i;
    const hasMediaForVision = Boolean(
      imageUrls.length
      || videoSegments.length
      || fileSegments.length
      || inferredMediaName
      || visionBridge.detectMentionedMediaName(effectiveChatInput, quotedText)
    );
    let visionContext = null;
    let visionNsfwBlocked = false;
    let modRes = { handled: false };

    const mainWatchdog = createTaskWatchdog({
      taskName: isGroup ? '群聊任务处理' : '私聊任务处理',
      isGroup,
      groupId,
      senderQq,
      senderName,
      initialStage: hasMediaForVision ? 'Gemini 视觉识图/抽帧解析中' : '模块与大脑处理中',
    });

    try {
      if (hasMediaForVision && !dedicatedImageToolRe.test(effectiveChatInput)) {
        visionContext = await visionBridge.inspectMedia({
          isGroup,
          groupId,
          imageUrls,
          videoSegments,
          fileSegments,
          text: inferredMediaName ? `${effectiveChatInput} ${inferredMediaName}` : effectiveChatInput,
          quotedText,
          userQuestion: effectiveChatInput,
          signal: ac.signal,
        });
        if (visionContext && visionContext.ok && isGroup && visionContext.isNsfw) {
          visionNsfwBlocked = true;
          needsReview = true;
          reviewReason = `Gemini 视觉检测到敏感/暴露画面（${visionContext.mediaLabel}）`;
          fullReviewText = `【Gemini 视觉画面解析 · ${visionContext.mediaLabel}】\n${visionContext.description}`;
          replyText = `关于「${visionContext.mediaLabel}」的画面解析结果涉及擦边/敏感内容，已呈给主人审核～`;
        } else if (visionContext && visionContext.ok && visionContext.description) {
          recentVisionByBucket.set(bucketKey, { at: Date.now(), visionContext });
          if (isGroup) {
            pushCtx(getGroupCtx(groupId), 'assistant', `[视觉记忆·${visionContext.detectedGame || visionContext.mediaLabel}] ${visionContext.description.slice(0, 260)}`);
          }
        }
      }

      // 8. Try pluggable public modules first (now ALL modules receive visionContext!)
      if (!visionNsfwBlocked && !disambigFallthroughToChatText) {
        mainWatchdog.tick('匹配功能模块处理中');
        modRes = await modules.dispatch({
          scope,
          senderQq,
          groupId,
          cleanText: parsed.cleanText,
          imageUrls,
          videoSegments,
          fileSegments,
          quotedText,
          visionContext,
          config,
          llm,
          log,
          disabledModules: config.disabledModules || [],
        });
      }

      if (visionNsfwBlocked) {
        // Handled by outbound NSFW review gate below
      } else if (modRes && modRes.handled) {
        replyText = modRes.text || '';
        fullReviewText = modRes.fullText || replyText;
        replyImage = modRes.imageUrl || '';
        extraUrls = modRes.extraUrls || [];
        if (modRes.isAdult) {
          needsReview = true;
          reviewReason = modRes.reviewReason || '模块返回敏感/R-18内容';
        }
      } else {
        // 9. Fall through to 3-tier LLM router (Gemini -> DeepSeek -> Free GLM)
        //    Reuses pre-computed visionContext (zero duplicate vision calls!)
        const sysPrompt = buildSystemPrompt(scope, bucketKey);
        const quoteParts = [];
        const userDbBlock = qqUserSummaryDb.formatPromptBlock(senderQq, {
          groupId: isGroup ? groupId : '',
          qqNick: speakerLabel,
          text: effectiveChatInput,
          mentionedQqs: parsed.mentionedQqs || [],
        });
        if (userDbBlock) quoteParts.push(userDbBlock);
        if (quotedText) quoteParts.push(`[回复引用消息：${quotedText.slice(0, 260)}]`);
        if (resolvedLinkSummary) quoteParts.push(`[已自动解析的链接内容：\n${resolvedLinkSummary.slice(0, 320)}]`);

        // Reuse current visionContext OR recent visual memory from <=10 min ago on follow-up questions!
        const cachedVis = recentVisionByBucket.get(bucketKey);
        const activeVision = (visionContext && visionContext.ok)
          ? visionContext
          : (cachedVis && (Date.now() - cachedVis.at) < 10 * 60 * 1000 ? cachedVis.visionContext : null);

        if (activeVision && activeVision.ok && activeVision.description) {
          const tagLine = activeVision.detectedGame
            ? `（识别游戏：${activeVision.detectedGame}${activeVision.detectedKeywords ? ` · 关键词：${activeVision.detectedKeywords}` : ''}）`
            : '';
          const recencyTag = visionContext && visionContext.ok ? '本轮视觉画面解析' : '刚才发送的截图视觉记忆';
          quoteParts.push(`[Gemini ${recencyTag} · ${activeVision.mediaLabel}${tagLine}：\n${activeVision.description}]`);
        } else if (visionContext && visionContext.attempted && visionContext.error) {
          quoteParts.push(`[视觉解析尝试失败：${visionContext.mediaLabel || '媒体文件'}（${visionContext.error}）]`);
        }

        // Dedicated Game BOX / Team-Comp / Pull-Advice Enrichment:
        // Whenever user asks for pull advice or team comps (with current OR recent BOX screenshots, or game question),
        // fetch live web + Bilibili meta references and force a concrete structured recommendation (NO casual deflection!)
        const isGameAdviceQuery = /(?:配队|抽不抽|需要抽|值不值得抽|值得抽|要不要抽|该不该抽|抽取建议|角色库|组合|怎么配|强度|BOX|box)/i.test(effectiveChatInput);
        if (isGameAdviceQuery) {
          const gName = (activeVision && activeVision.detectedGame) || '';
          const vKw = (activeVision && activeVision.detectedKeywords)
            ? String(activeVision.detectedKeywords).split(/[，,、]/).map((s) => s.trim()).filter(Boolean).slice(0, 2).join(' ')
            : '';
          const qClean = effectiveChatInput.replace(/(?:我的|角色库|组合面上|组合|需要|吗|[？?！!])/g, ' ').replace(/\s+/g, ' ').trim();
          const metaQuery = [gName, vKw || qClean, '抽取建议 配队 定位'].filter(Boolean).join(' ').trim();
          mainWatchdog.tick(`检索《${gName || '游戏'}》最新抽取与配队情报中`);

          const [bg, ws] = await Promise.all([
            tools.searchBilibiliGuides(metaQuery).catch(() => null),
            (webSearchLib && typeof webSearchLib.quickWebSearch === 'function')
              ? webSearchLib.quickWebSearch(metaQuery, { maxResults: 4 }).catch(() => null)
              : Promise.resolve(null),
          ]);
          if (ws && ws.ok && Array.isArray(ws.results) && ws.results.length) {
            const wsText = ws.results.slice(0, 4).map((r, i) => `${i + 1}. ${r.title}：${(r.snippet || '').slice(0, 120)}`).join('\n');
            quoteParts.push(`[实时联网游戏情报参考（${metaQuery}）：\n${wsText}]`);
          }
          if (bg && bg.ok && bg.text) {
            quoteParts.push(`[B站最新实时攻略标题参考（可结合分析，不必堆砌链接）：\n${bg.text.slice(0, 520)}]`);
          }
          quoteParts.push(
            '[专项分析要求（最高优先，覆盖常规简短聊天字数限制）：用户正在认真咨询角色库配队与抽取建议！严禁用“你打算冲还是观望呀”这类反问糊弄过去！请严格结合上面的角色库截图信息与最新联网/B站攻略情报，直接给出干货结论：\n'
            + '1. 抽取结论（明确说推荐抽 / 可跳过 / 看XP或看需求，并给出一句核心理由）；\n'
            + '2. 结合其现有 BOX 练度的定位互补或重叠分析；\n'
            + '3. 给出 1~2 套具体推荐配队方案（直接点名现有高练度角色，以及抽了新角色怎么塞进队里）。\n'
            + '控制在 280~420 字内，清晰分点，口语自然。]'
          );
        }

        mainWatchdog.tick('大脑思考整理回复中');
        const userLine = quoteParts.length ? `${quoteParts.join('\n')}\n${effectiveChatInput}` : effectiveChatInput;
        let history = [];
        if (scope === 'group') {
          const gctx = getGroupCtx(groupId).slice(-14);
          if (quoteParts.length && gctx.length) {
            history = [...gctx.slice(0, -1), { role: 'user', content: `${speakerLabel}：${userLine}` }];
          } else {
            history = gctx;
          }
        } else if (scope === 'owner_dm') {
          pushCtx(ownerDmContext, 'user', userLine, 20);
          history = ownerDmContext.slice(-12);
        } else {
          fuAssistant.appendFuTurn('user', userLine);
          const fuMem = fuAssistant.loadFuMemory();
          history = (fuMem.recentTurns || []).slice(-12).map((x) => ({ role: x.role, content: x.text }));
        }
        const res = await llm.complete(sysPrompt, history.length ? history : [{ role: 'user', content: userLine }], { maxTokens: isGameAdviceQuery ? 760 : 520 });
        if (!res.ok) {
          replyText = '刚才脑子卡壳了一下，稍等再喊我试试～';
        } else {
          let rawReply = String(res.text || '');

          // Autonomous Logic-Gap Self-Audit Protocol:
          // 1) [[ASK_HAKIMI reason="..." query="..."]] -> Bridge to Hakimi deep brain + live web search!
          // 2) [[WEB_SEARCH query="..."]] -> Live web search + 2nd-pass grounded synthesis!
          const hakimiTag = rawReply.match(/\[\[ASK_HAKIMI\s+([^\]]+)\]\]/i);
          const webTag = !hakimiTag ? rawReply.match(/\[\[WEB_SEARCH\s+([^\]]+)\]\]/i) : null;
          if (hakimiTag || webTag) {
            const attrs = (hakimiTag || webTag)[1];
            const getAttr = (k) => {
              const am = attrs.match(new RegExp(`${k}\\s*=\\s*"([^"]+)"`, 'i')) || attrs.match(new RegExp(`${k}\\s*=\\s*'([^']+)'`, 'i'));
              return am ? am[1].trim() : '';
            };
            const reason = getAttr('reason') || '上下文逻辑核查';
            const sq = getAttr('query') || effectiveChatInput;
            mainWatchdog.tick(hakimiTag ? '发现逻辑疑点，呼叫哈基米深度思考并多源求证中' : `多源联网求证「${sq.slice(0, 20)}」中`);
            const ctxHintForSearch = [
              quoteParts.join(' '),
              history.slice(-6).map((x) => x.content).join(' '),
            ].join(' ');
            const ev = await gatherMultiSourceEvidence(sq, ctxHintForSearch);
            const bridgePrompt = [
              hakimiTag
                ? `【哈基米指令桥 · 深度逻辑自检复核】\n触发原因：${reason}\n核查问题：${sq}`
                : `【实时多源联网求证结果】\n搜索词：${sq}`,
              ev.text ? `\n${ev.text}` : '\n（联网未返回额外网页摘要，请基于严谨逻辑复核上下文）',
              `\n请综合以上上下文与实时多源实证（若有 X 原推正文与标签，优先据此精准辨认角色/游戏/出处），直接修正并给出准确、自然、无矛盾的最终 QQ 回复（不要再输出 [[ASK_HAKIMI]] 或 [[WEB_SEARCH]] 标签）。`,
            ].join('\n');

            const needDeepThinking = Boolean(hakimiTag || /(?:是谁|什么角色|出自|哪部|哪个游戏|为什么|逻辑|核查|复核)/i.test(`${effectiveChatInput} ${sq}`));
            const res2 = await llm.complete(
              sysPrompt,
              [...history.slice(-10), { role: 'user', content: bridgePrompt }],
              { maxTokens: 600, modelName: needDeepThinking ? 'Gemini Carbon (High)' : (config.geminiBackupModel || 'Gemini Carbon (Medium)') }
            );
            if (res2 && res2.ok && res2.text) {
              rawReply = res2.text;
              log(`autonomous ${hakimiTag ? 'ASK_HAKIMI' : 'WEB_SEARCH'} resolved q="${sq.slice(0, 40)}" xOrigin=${ev.hasXOrigin} deep=${needDeepThinking} provider=${res2.provider}`);
            }
            if (hakimiTag && /bug|报错|误触发|异常|漏洞/i.test(reason)) {
              sendOwnerTelegram(`🧠 【QQ 机器人主动呼叫哈基米复核】\n• 场景：${isGroup ? `群 ${groupId}` : `私聊 ${senderQq}`}\n• 发现疑点：${reason}\n• 联网求证词：${sq}\n• 已自动二次复核并修正回复。`).catch(() => {});
            }
          }

          // 3) [[SEND_IMAGE query="..." count="1"]] -> SafeSearch online meme/image direct attachment!
          const imgTag = rawReply.match(/\[\[SEND_IMAGE\s+([^\]]+)\]\]/i);
          if (imgTag) {
            const attrs = imgTag[1];
            const qm = attrs.match(/query\s*=\s*"([^"]+)"/i) || attrs.match(/query\s*=\s*'([^']+)'/i);
            const cm = attrs.match(/count\s*=\s*"?(\d)"?/i);
            const iq = qm ? qm[1].trim() : '';
            const ic = cm ? Math.min(2, Math.max(1, Number(cm[1]))) : 1;
            if (iq) {
              const imr = await tools.searchSafeImages(iq, { maxCount: ic }).catch(() => null);
              if (imr && imr.ok && imr.images.length) {
                replyImage = imr.images[0].base64Uri;
                log(`SEND_IMAGE tag attached query="${iq}"`);
              }
            }
          }

          const strippedMeta = rawReply
            .replace(/\[\[(?:ASK_HAKIMI|WEB_SEARCH|SEND_IMAGE)\s+[^\]]+\]\]/gi, '')
            .replace(/\n{3,}/g, '\n\n')
            .trim();
          const parsedTags = qqUserSummaryDb.extractAndApplyDossierTags(strippedMeta, senderQq);
          replyText = parsedTags.cleaned || strippedMeta;
          log(`llm reply ok provider=${res.provider} scope=${scope}${parsedTags.applied.length ? ` dossierNotes=+${parsedTags.applied.length}` : ''}`);
        }
      }
    } finally {
      mainWatchdog.stop();
    }

    // 10. Outbound Dual-Layer Safety Gate
    const hardOut = checkHardBlock(replyText);
    if (hardOut.blocked) {
      replyText = '这个话题超纲啦，咱们换个轻松点的话题聊吧～';
      needsReview = false;
    }
    const nsfwOut = checkNsfwReview(replyText);
    if (isGroup && (needsReview || nsfwOut.needsReview)) {
      await routeToTelegramReview({
        groupId,
        requesterQq: senderQq,
        requesterName: senderName,
        sourceType: modRes && modRes.handled ? modRes.moduleId : 'llm_chat',
        reason: reviewReason || nsfwOut.reason,
        originalPrompt: parsed.text,
        fullText: fullReviewText || replyText,
        textOnlyFallback: replyText,
        imageUrl: replyImage,
        extraUrls,
      });
      await sendQqGroup(groupId, '这条结果带敏感/暴露风险，怕被封号我已经先呈给主人审核啦，通过后再发进群～');
      return;
    }

    // Only apply short humanized delay to instant non-LLM modules; LLM (Gemini/DeepSeek) replies send IMMEDIATELY with 0 extra delay!
    if (modRes && modRes.handled) {
      const remain = targetDelay - (Date.now() - delayStart);
      if (remain > 0) {
        const okWait = await sleepAbortable(remain, ac.signal);
        if (!okWait || (isGroup && isGroupMuted(groupId))) return;
      }
    } else if (isGroup && isGroupMuted(groupId)) {
      return;
    }

    if (isGroup) {
      await sendQqGroup(groupId, replyText || '收到啦，但这步暂时没法完成，换个说法再试试看～', {
        conversational: !(modRes && modRes.handled),
        atUserId: senderQq,
        imageUrl: replyImage,
      });
      pushCtx(getGroupCtx(groupId), 'assistant', replyText || '收到啦，但这步暂时没法完成，换个说法再试试看～');
    } else if (scope === 'owner_dm') {
      await sendQqPrivate(senderQq, replyText || '收到啦，但这步暂时没法完成，换个说法再试试看～', { imageUrl: replyImage });
      pushCtx(ownerDmContext, 'assistant', replyText || '收到啦，但这步暂时没法完成，换个说法再试试看～', 20);
    } else {
      await sendQqPrivate(senderQq, replyText || '收到啦，但这步暂时没法完成，换个说法再试试看～', { imageUrl: replyImage });
      fuAssistant.appendFuTurn('assistant', replyText || '收到啦，但这步暂时没法完成，换个说法再试试看～');
    }
  } catch (err) {
    log('priority task err: ' + ((err && err.message) || err));
    const errStr = String((err && err.message) || err || '未知异常').slice(0, 200);
    const fallback = '刚才处理这条指令时卡了一下，已自动向主号报错，稍后再喊我试试哈～';
    if (isGroup) await sendQqGroup(groupId, fallback).catch(() => {});
    else await sendQqPrivate(senderQq, fallback).catch(() => {});
    const ownerAlert = `🚨 【QQ 机器人任务异常】\n• 来源：${isGroup ? `QQ 群 ${groupId}` : `私聊 ${senderQq}`} · 触发人：${senderName}(${senderQq})\n• 指令：${String(parsed.cleanText || '').slice(0, 80)}\n• 错误：${errStr}`;
    if (config.ownerQq) await sendQqPrivate(config.ownerQq, ownerAlert).catch(() => {});
    await sendOwnerTelegram(ownerAlert).catch(() => {});
  } finally {
    if (isGroup && pendingGroupCancels.has(groupId)) {
      pendingGroupCancels.get(groupId).delete(ac);
    }
  }
  }); // end runPriorityTask
}

// =========================================================================
// OneBot 11 WebSocket Connection Manager
// =========================================================================
let bootRestartReported = false;

let connectWatchdogTimer = null;

function scheduleOneBotReconnect(delayMs = 5000) {
  if (reconnectTimer) return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connectOneBotWs();
  }, delayMs);
}

function connectOneBotWs() {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  if (connectWatchdogTimer) {
    clearTimeout(connectWatchdogTimer);
    connectWatchdogTimer = null;
  }
  if (obWs) {
    try { obWs.close(); } catch {}
    obWs = null;
  }
  const token = loadOneBotToken();
  const wsUrl = token
    ? `${config.onebotWsUrl}${config.onebotWsUrl.includes('?') ? '&' : '?'}access_token=${encodeURIComponent(token)}`
    : config.onebotWsUrl;

  let ws;
  try {
    ws = new WebSocket(wsUrl);
    obWs = ws;
  } catch (e) {
    log('ws create err: ' + ((e && e.message) || e));
    scheduleOneBotReconnect(5000);
    return;
  }

  // Guard against OrbStack/Docker half-open TCP hangs where WS stays CONNECTING forever
  connectWatchdogTimer = setTimeout(() => {
    if (obWs === ws && ws.readyState === WebSocket.CONNECTING) {
      log('OneBot 11 WS connect timeout (15s), forcing reconnect...');
      try { ws.close(); } catch {}
      obConnected = false;
      scheduleOneBotReconnect(3000);
    }
  }, 15_000);

  ws.addEventListener('open', async () => {
    if (obWs !== ws) return;
    if (connectWatchdogTimer) { clearTimeout(connectWatchdogTimer); connectWatchdogTimer = null; }
    obConnected = true;
    log('OneBot 11 WS connected -> ' + config.onebotWsUrl);
    // Fetch self info & check if Fu is already a friend for one-time intro
    let botNick = config.botNickname;
    const info = await callOneBot('get_login_info');
    if (info && info.data && info.data.user_id) {
      botSelfId = String(info.data.user_id);
      if (info.data.nickname) botNick = String(info.data.nickname);
      log(`logged in QQ: ${botSelfId} (${botNick})`);
    }
    const st = await callOneBot('get_status');
    const isLoggedIn = Boolean(st && st.data && st.data.online);
    updateQqOnlineState(isLoggedIn, 'boot');
    if (isLoggedIn) {
      const friends = await callOneBot('get_friend_list');
      if (friends && Array.isArray(friends.data)) {
        const hasFu = friends.data.some((f) => String(f.user_id) === String(config.fuQq));
        if (hasFu) {
          fuAssistant.maybeSendFriendIntro(config.fuQq).catch(() => {});
        }
      }
      if (!bootRestartReported) {
        bootRestartReported = true;
        const report = `🔄 【QQ机器人热重启就绪】${botNick}（${botSelfId || '3396782226'}）已重新上线并接通 OneBot，群白名单 ${(config.allowedGroups || []).length} 个，持久化上下文与断点自动续做已就绪！`;
        sendOwnerTelegram(report).catch(() => {});
        if (config.ownerQq) {
          sendQqPrivate(config.ownerQq, report).catch(() => {});
        }
      }
      // Auto-resume any interrupted tasks saved before hot-restart!
      setTimeout(() => {
        resumeInterruptedCheckpointsOnBoot().catch((e) => log('auto-resume boot err: ' + ((e && e.message) || e)));
      }, 2800);
    }
  });

  ws.addEventListener('message', (ev) => {
    if (obWs !== ws) return;
    try {
      const data = JSON.parse(String(ev.data || '{}'));
      onOneBotEvent(data).catch((e) => log('event err: ' + ((e && e.message) || e)));
    } catch {}
  });

  ws.addEventListener('close', () => {
    if (obWs !== ws) return;
    if (connectWatchdogTimer) { clearTimeout(connectWatchdogTimer); connectWatchdogTimer = null; }
    if (obConnected) log('OneBot 11 WS closed, retrying in 5s...');
    obConnected = false;
    scheduleOneBotReconnect(5000);
  });

  ws.addEventListener('error', () => {
    if (obWs !== ws) return;
    if (connectWatchdogTimer) { clearTimeout(connectWatchdogTimer); connectWatchdogTimer = null; }
    obConnected = false;
    scheduleOneBotReconnect(5000);
  });
}

// Self-healing WS watchdog: never allow silent permanent disconnect after llbot QR re-login
setInterval(() => {
  const isOpen = obWs && obWs.readyState === WebSocket.OPEN;
  if (!obConnected || !isOpen) {
    if (!reconnectTimer && (!obWs || obWs.readyState !== WebSocket.CONNECTING)) {
      log('OneBot 11 WS watchdog triggering reconnect...');
      connectOneBotWs();
    }
  }
}, 20_000);

let qqOnline = null; // null = unknown, true = logged in, false = kicked/logged out
let lastOfflineAlertAt = 0;

function updateQqOnlineState(online, source = 'probe') {
  const prev = qqOnline;
  qqOnline = Boolean(online);
  const now = Date.now();
  if (prev !== false && qqOnline === false) {
    log(`QQ account offline detected via ${source}!`);
    if (now - lastOfflineAlertAt > 30 * 60 * 1000) {
      lastOfflineAlertAt = now;
      sendOwnerTelegram(
        `⚠️ 【QQ 小号掉线告警】${botSelfId || '3396782226'} 当前已下线（登录过期或被腾讯踢下线），群聊和私聊暂时都收不到消息！\n请打开 Mac mini llbot 面板重新扫码登录：\n\nhttp://192.168.1.11:3080`,
      ).catch(() => {});
    }
  } else if (prev === false && qqOnline === true) {
    log(`QQ account back online via ${source}!`);
    sendOwnerTelegram(`✅ 【QQ 小号已恢复在线】${botSelfId || '3396782226'} 重新登录成功，群聊与私聊服务已恢复！`).catch(() => {});
  }
}

setInterval(async () => {
  if (!obConnected) return;
  const st = await callOneBot('get_status');
  if (st && st.data && typeof st.data.online === 'boolean') {
    updateQqOnlineState(st.data.online, 'get_status');
  }
}, 60_000);

// =========================================================================
// Periodic Host-Side Incremental Memory Sanitizer (every 60s)
// =========================================================================
let lastSanitizeRes = null;
function runMemorySanitizer() {
  try {
    lastSanitizeRes = sanitizeNow({ hubDataDir: HUB_DATA_DIR, memoryOutDir: MEMORY_DIR });
  } catch (e) {
    log('sanitizer err: ' + ((e && e.message) || e));
  }
}
runMemorySanitizer();
setInterval(runMemorySanitizer, 60_000);

// =========================================================================
// Local Control HTTP API (`127.0.0.1:18798`) for Mac mini FishPet Hub & Fu Relay
// =========================================================================
function readBody(req) {
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', (c) => { raw += c; if (raw.length > 512_000) req.destroy(); });
    req.on('end', () => {
      try { resolve(raw ? JSON.parse(raw) : {}); } catch { resolve({}); }
    });
  });
}

const server = http.createServer(async (req, res) => {
  const send = (code, obj) => {
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(obj));
  };
  const u = new URL(req.url || '/', 'http://127.0.0.1');

  if (u.pathname === '/api/status' && req.method === 'GET') {
    return send(200, {
      ok: true,
      onebotConnected: obConnected,
      qqOnline,
      botSelfId,
      botNickname: config.botNickname,
      ownerQq: config.ownerQq,
      fuQq: config.fuQq,
      globalMuted: config.globalMuted,
      mutedGroups: config.mutedGroups,
      groupWhitelistEnabled: config.groupWhitelistEnabled,
      allowedGroups: config.allowedGroups,
      triggerAliases: config.triggerAliases,
      ambientChimeEnabled: config.ambientChimeEnabled !== false,
      ambientChimeCooldownMs: Number(config.ambientChimeCooldownMs || 60_000),
      taskPriorityFirst: true,
      activePriorityTasks,
      delayRangeMs: [config.delayMinMs, config.delayMaxMs],
      llm: llm.status(),
      modules: modules.list(),
      pendingReviews: reviewStore.listPending().length,
      fu: fuAssistant.getStatus(),
      lastMemorySync: lastSanitizeRes,
    });
  }

  if (u.pathname === '/api/restart' && req.method === 'POST') {
    const body = await readBody(req);
    const reason = String((body && body.reason) || 'api').slice(0, 60);
    const ok = triggerSelfHotRestart(reason);
    return send(200, { ok, restarting: true, reason });
  }

  if (u.pathname === '/api/group-notice' && req.method === 'GET') {
    const gid = String(u.searchParams.get('groupId') || (config.allowedGroups || [])[0] || '').trim();
    const r = await getQqGroupNotices(gid);
    return send(r.ok ? 200 : 500, r);
  }

  if (u.pathname === '/api/fu/context-db' && req.method === 'GET') {
    const auth = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
    if (!config.fuRelayToken || auth !== config.fuRelayToken) {
      return send(403, { ok: false, error: 'forbidden' });
    }
    const summary = qqUserSummaryDb.collectForUser(config.fuQq, {});
    const promptBlock = qqUserSummaryDb.formatPromptBlock(config.fuQq, {});
    return send(200, { ok: true, summary, promptBlock });
  }

  if (u.pathname === '/api/group-notice' && req.method === 'POST') {
    const body = await readBody(req);
    const gid = String((body && body.groupId) || (config.allowedGroups || [])[0] || '').trim();
    const content = String((body && body.content) || '').trim();
    const r = await sendQqGroupNotice(gid, content, {
      image: body && body.image,
      pinned: Boolean(body && body.pinned),
      confirmRequired: Boolean(body && body.confirmRequired),
      tipWindow: Boolean(body && body.tipWindow),
      sendNewMember: Boolean(body && body.sendNewMember),
    });
    return send(r.ok ? 200 : 500, r);
  }

  if (u.pathname === '/api/mute' && req.method === 'POST') {
    const body = await readBody(req);
    if (body.groupId) {
      const gid = String(body.groupId);
      if (body.muted) {
        if (!config.mutedGroups.includes(gid)) config.mutedGroups.push(gid);
        cancelAllPendingInGroup(gid);
      } else {
        config.mutedGroups = (config.mutedGroups || []).filter((x) => x !== gid);
      }
    } else {
      config.globalMuted = body.muted !== undefined ? Boolean(body.muted) : !config.globalMuted;
      if (config.globalMuted) cancelAllPendingEverywhere();
    }
    saveConfig();
    return send(200, { ok: true, globalMuted: config.globalMuted, mutedGroups: config.mutedGroups });
  }

  if (u.pathname === '/api/whitelist' && req.method === 'POST') {
    const body = await readBody(req);
    if (body.enabled !== undefined) config.groupWhitelistEnabled = Boolean(body.enabled);
    if (body.addGroup) {
      const g = String(body.addGroup).trim();
      if (g && !config.allowedGroups.includes(g)) config.allowedGroups.push(g);
    }
    if (body.removeGroup) {
      const g = String(body.removeGroup).trim();
      config.allowedGroups = (config.allowedGroups || []).filter((x) => x !== g);
    }
    saveConfig();
    return send(200, { ok: true, groupWhitelistEnabled: config.groupWhitelistEnabled, allowedGroups: config.allowedGroups });
  }

  if (u.pathname === '/api/review/action' && req.method === 'POST') {
    const body = await readBody(req);
    const out = await handleReviewDecision(body.id, body.action);
    return send(200, out);
  }

  if (u.pathname === '/api/memory/sync' && req.method === 'POST') {
    runMemorySanitizer();
    return send(200, { ok: true, result: lastSanitizeRes });
  }

  if (u.pathname === '/api/memory/group' && req.method === 'GET') {
    return send(200, { ok: true, data: readJsonSafe(path.join(MEMORY_DIR, 'group-safe-memory.json'), {}) });
  }

  if (u.pathname === '/api/fu/intro' && req.method === 'POST') {
    const body = await readBody(req);
    const out = await fuAssistant.maybeSendFriendIntro(config.fuQq, { force: Boolean(body.force) });
    return send(200, out);
  }

  // Broadcast new-feature release announcements to whitelisted QQ groups & Fu (with anti-spam guard for Fu!)
  if (u.pathname === '/api/announce' && req.method === 'POST') {
    const body = await readBody(req);
    const sentGroups = [];
    let fuSent = false;
    let fuSkippedSpam = false;
    const targets = Array.isArray(body.groups) && body.groups.length ? body.groups : (config.allowedGroups || []);
    if (body.sendToGroups !== false && body.groupText) {
      for (const gid of targets) {
        const ok = await sendQqGroup(String(gid), String(body.groupText));
        if (ok) sentGroups.push(String(gid));
      }
    }
    if (body.sendToFu !== false && body.fuText && config.fuQq) {
      const lastFuAt = Number(config.lastFuAnnounceAt || 0);
      const minGapMs = 6 * 60 * 60 * 1000; // anti-spam: at most 1 consolidated summary per 6h for Fu unless forced
      if (!body.forceFu && lastFuAt > 0 && (Date.now() - lastFuAt) < minGapMs) {
        fuSkippedSpam = true;
      } else {
        fuSent = await sendQqPrivate(String(config.fuQq), String(body.fuText));
        if (fuSent) {
          config.lastFuAnnounceAt = Date.now();
          saveConfig();
        }
      }
    }
    return send(200, { ok: sentGroups.length > 0 || fuSent, sentGroups, fuSent, fuSkippedSpam });
  }

  // Fu Desktop DSH Bridge Relay Ingestion Endpoint (requires Fu's dedicated relay token)
  if (u.pathname === '/api/fu/ingest-dsh' && req.method === 'POST') {
    const auth = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
    if (!auth || auth !== config.fuRelayToken) return send(401, { ok: false, error: 'unauthorized' });
    const body = await readBody(req);
    const out = fuAssistant.ingestDshBridgeText(body.text || '', body.source || 'fu-dsh-bridge');
    return send(200, out);
  }

  if (u.pathname === '/api/fu/ingest-mail' && req.method === 'POST') {
    const auth = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
    if (!auth || auth !== config.fuRelayToken) return send(401, { ok: false, error: 'unauthorized' });
    const body = await readBody(req);
    const out = fuAssistant.ingestMailSummary(body.items || []);
    return send(200, out);
  }

  return send(404, { ok: false, error: 'not-found' });
});

server.listen(config.controlPort, '127.0.0.1', () => {
  log(`qq-bot-brain listening on 127.0.0.1:${config.controlPort} (nickname=${config.botNickname}, owner=${config.ownerQq}, fu=${config.fuQq})`);
  connectOneBotWs();
});
