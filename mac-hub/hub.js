#!/usr/bin/env node
/* ===========================================================================
 * 大肥鱼桌宠 · Mac mini 24×7 永续无头家庭中枢（fishpet-hub）
 * ---------------------------------------------------------------------------
 * 纯 Node.js 常驻运行（零 Electron 依赖，~45-70 MB 内存，开机未登录也能跑）：
 * - 直接复用 ../app/ 的全部纯 Node 核心模块（行情/海外商品盯梢/二游日历/iCloud日历/
 *   Google Maps 路线规划/天气/联网速查/提醒中心/备份保险箱/MEGA/外部语音 API/AI）
 * - 新增 Mac mini 家庭中枢专属能力：
 *   1. /wol [设备]    局域网 Wake-on-LAN 一键远程唤醒家里 ASUS 台式机 + 上线探测回执
 *   2. /home & /ac    直连本机 Home Assistant（小米 Hub 蓝牙设备 + 红外老空调）
 *   3. /clip [内容]   跨端私有剪贴板同步（Telegram + macOS pbcopy/pbpaste + Tailscale HTTP API）
 *   4. /say <内容>    严格走 BreezeBlue 外部声源 API + macOS afplay 实体音箱原声播报
 *   5. /update        远程 git pull 并安全退出，交由 launchd 自动拉起新版
 *   6. HTTP API       供 iPhone 背面轻点剪贴板 & 「嘿 Siri 问大肥鱼」快捷指令调用（Bearer 鉴权）
 * =========================================================================== */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { execFile } = require('child_process');

const APP_DIR = path.resolve(__dirname, '..', 'app');
const DATA_DIR = process.env.FISHPET_HUB_DATA_DIR
  ? path.resolve(process.env.FISHPET_HUB_DATA_DIR)
  : path.join(os.homedir(), 'fishpet-hub-data');
const USER_ACCOUNTS_DIR = path.join(DATA_DIR, 'user-accounts');
const BACKUP_VAULT_DIR = path.join(DATA_DIR, 'backups');
const LOG_FILE = path.join(DATA_DIR, 'hub.log');
const HUB_CONFIG_FILE = path.join(DATA_DIR, 'hub-config.json');

fs.mkdirSync(USER_ACCOUNTS_DIR, { recursive: true });
fs.mkdirSync(BACKUP_VAULT_DIR, { recursive: true });

function log(line) {
  const ts = new Date().toISOString().slice(11, 19);
  const out = `${ts} ${String(line || '').trim()}\n`;
  try {
    fs.appendFileSync(LOG_FILE, out, 'utf8');
  } catch {}
  process.stdout.write(out);
}

// 复用 ../app/ 纯 Node.js 模块
const { createMobileNotifier } = require(path.join(APP_DIR, 'mobile_notify'));
const { createTelegramBotExt } = require(path.join(APP_DIR, 'telegram_bot_ext'));
const { createAgyBridge } = require(path.join(APP_DIR, 'agy_bridge'));
const { createQaGateService } = require(path.join(APP_DIR, 'qa_gate'));
const { createDeepSeekBalance } = require(path.join(APP_DIR, 'deepseek_balance'));
const { detectAgentHandoff, getTargetLabel, buildSwitchBackMarkup } = require(path.join(APP_DIR, 'agent_handoff'));
const careGuide = require(path.join(APP_DIR, 'care_guide'));
const { createMarketWatchService } = require(path.join(APP_DIR, 'market_watch'));
const { createPortfolioTracker, parsePortfolioChatIntent } = require(path.join(APP_DIR, 'portfolio_tracker'));
const { createProfitGuardService, parseGuardChatIntent, formatMetric: formatGuardMetric } = require(path.join(APP_DIR, 'profit_guard'));
const { createKabuGateway } = require(path.join(APP_DIR, 'kabu_gateway'));
const { createKabuAdvisor } = require(path.join(APP_DIR, 'kabu_advisor'));
const { createMarketRitualService } = require(path.join(APP_DIR, 'market_ritual'));
const docScanner = require(path.join(APP_DIR, 'doc_scanner'));
const { createMailParcelManager, parseMailParcelChatIntent } = require(path.join(APP_DIR, 'mail_parcel_manager'));
const { createPhonePcGuard } = require('./phone_pc_guard');
const homeScenarios = require('./home_scenarios');
const { createExpenseLedger, parseExpenseLedgerChatIntent } = require(path.join(APP_DIR, 'expense_ledger'));
const { createPersonaCardLoader } = require(path.join(APP_DIR, 'persona_card'));
const { createPriceWatch, parsePriceWatchChatIntent } = require(path.join(APP_DIR, 'price_watch'));
const { createGameCalendarService } = require(path.join(APP_DIR, 'game_calendar'));
const { createGameDailyTracker } = require(path.join(APP_DIR, 'game_daily_tracker'));
const { createUnifiedContextDb } = require(path.join(APP_DIR, 'unified_context_db'));
const { createReminderCenter, parseReminderText, formatHm, formatReminderWhen, matchReminderAckReply, buildRecentReminderContext } = require(path.join(APP_DIR, 'reminder_center'));
const { createSyncDiffGuard } = require(path.join(APP_DIR, 'sync_diff_guard'));
const { createBackupVault } = require(path.join(APP_DIR, 'backup_vault'));
const { createRollbackManager } = require(path.join(APP_DIR, 'rollback_manager'));
const { createMegaBackupClient } = require(path.join(APP_DIR, 'mega_backup'));
const { createVoiceTts } = require(path.join(APP_DIR, 'voice_tts'));
const { shouldWebSearch, quickWebSearch, formatWebSearchContext } = require(path.join(APP_DIR, 'web_search'));
const routePlanner = require(path.join(APP_DIR, 'route_planner'));
const weather = require(path.join(APP_DIR, 'weather'));
const calendar = require(path.join(APP_DIR, 'calendar'));
const aiService = require(path.join(APP_DIR, 'ai_service'));

const wol = require('./wol');
const { createSmartHomeClient } = require('./smart_home');
const { createPrinterController } = require('./printer');
const { createJpLifeGuard } = require('./jp_life_guard');
const { createHealthGuard } = require('./health_guard');
const { createHealthFitnessTracker } = require(path.join(APP_DIR, 'health_fitness_tracker'));
const { createMealPlanner } = require('./meal_planner');
const { createJarvisModules } = require('./jarvis_modules');

function readJsonSafe(file, fallback = {}) {
  try {
    if (fs.existsSync(file)) {
      return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) || fallback;
    }
  } catch {}
  return fallback;
}

function loadHubConfig() {
  const raw = readJsonSafe(HUB_CONFIG_FILE, {});
  let dirty = false;
  if (!raw.apiToken) {
    raw.apiToken = crypto.randomBytes(24).toString('hex');
    dirty = true;
  }
  const cfg = {
    petName: String(raw.petName || '大肥鱼'),
    mapProvider: routePlanner.normalizeProviderId(raw.mapProvider || 'google'),
    httpBind: String(raw.httpBind || '0.0.0.0'),
    httpPort: Number(raw.httpPort) || 18790,
    apiToken: String(raw.apiToken),
    subnetBroadcast: String(raw.subnetBroadcast || '192.168.1.255'),
    wolTargets: Array.isArray(raw.wolTargets) && raw.wolTargets.length
      ? raw.wolTargets
      : [{ name: 'asus', label: '主力 ASUS 台式机', mac: 'BC-FC-E7-1A-CF-F0', ip: '192.168.1.7' }],
    homeAssistant: {
      url: String((raw.homeAssistant && raw.homeAssistant.url) || 'http://127.0.0.1:8123'),
      token: String((raw.homeAssistant && raw.homeAssistant.token) || ''),
    },
    xiaoaiSpeaker: {
      enabled: Boolean(raw.xiaoaiSpeaker && raw.xiaoaiSpeaker.enabled),
      entityId: String((raw.xiaoaiSpeaker && raw.xiaoaiSpeaker.entityId) || '').trim(),
      lanIp: String((raw.xiaoaiSpeaker && raw.xiaoaiSpeaker.lanIp) || '').trim(),
      alsoPlayOnMac: !raw.xiaoaiSpeaker || raw.xiaoaiSpeaker.alsoPlayOnMac !== false,
    },
    dailyBriefCronHm: String(raw.dailyBriefCronHm || ''), // e.g. "08:00"
    telegramTarget: raw.telegramTarget === 'agy' ? 'agy' : 'chat',
    telegramPollingMode: ['active', 'standby', 'auto-failover'].includes(String(raw.telegramPollingMode || ''))
      ? String(raw.telegramPollingMode)
      : 'auto-failover',
    windowsLanBridgePort: Number(raw.windowsLanBridgePort) || 18791,
  };
  if (dirty || !fs.existsSync(HUB_CONFIG_FILE)) {
    fs.writeFileSync(HUB_CONFIG_FILE, JSON.stringify(cfg, null, 2) + '\n', 'utf8');
  }
  return cfg;
}

const hubConfig = loadHubConfig();
function saveHubConfig() {
  try {
    fs.writeFileSync(HUB_CONFIG_FILE, JSON.stringify(hubConfig, null, 2) + '\n', 'utf8');
  } catch (e) {
    log('saveHubConfig failed: ' + ((e && e.message) || e));
  }
}

// 1. AI & 外部声源初始化（严格走外部 TTS API，禁用系统机械音）
try { aiService.configure({ userDataDir: DATA_DIR }); } catch {}
const VOICE_CONFIG_FILE = path.join(DATA_DIR, 'pet-voice.json');
const DEFAULT_PET_VOICE_PRESETS = Object.freeze([
  { id: 'voc_6a9te9g736kk', name: '1号 · 软萌天然呆少女（新主声线）', short: '1号 软萌天然呆', speed: 1.18, tag: '主声线' },
  { id: 'voc_6u4ke5wq3adh', name: '2号 · 软乎乎治愈小迷糊（备用）', short: '2号 治愈小迷糊', speed: 1.15, tag: '备用' },
  { id: 'voc_fsh8r3dkxjs9', name: '3号 · 元气甜糯呆萌少女（备用）', short: '3号 元气甜糯', speed: 1.15, tag: '备用' },
  { id: 'voc_8yud7hz7c9q2', name: '旧版 · 原版经典大肥鱼（备份）', short: '旧版 原版备份', speed: 1.2, tag: '旧版备份' },
]);
const DEFAULT_ADVISOR_VOICE_PRESETS = Object.freeze([
  { id: 'voc_2msv3gywnwjj', name: '哈基米 · 小恶魔古灵精怪（主声线）', short: '小恶魔古灵精怪', speed: 1.08, tag: '主声线' },
  { id: 'voc_seewbquy8a43', name: '哈基米 · 紫毛猫微御姐（备用）', short: '紫毛猫微御姐', speed: 1.08, tag: '备用' },
]);
const voiceTts = createVoiceTts({
  configFile: VOICE_CONFIG_FILE,
  log: (m) => log('tts ' + m),
});

function readVoiceConfigRaw() {
  try {
    return JSON.parse(fs.readFileSync(VOICE_CONFIG_FILE, 'utf8'));
  } catch {
    return { provider: 'breeze', breeze: {} };
  }
}

function getVoicePresetsState() {
  const raw = readVoiceConfigRaw();
  const b = (raw && raw.breeze) || {};
  const petPresets = Array.isArray(b.voicePresets) && b.voicePresets.length ? b.voicePresets : DEFAULT_PET_VOICE_PRESETS;
  const advPresets = Array.isArray(b.advisorPresets) && b.advisorPresets.length ? b.advisorPresets : DEFAULT_ADVISOR_VOICE_PRESETS;
  const activePetId = String(b.voiceId || 'voc_6a9te9g736kk');
  const activeAdvId = String(b.advisorVoiceId || 'voc_2msv3gywnwjj');
  const activePet = petPresets.find((x) => x.id === activePetId) || { id: activePetId, name: b.voiceName || activePetId, speed: Number(b.speed) || 1.05 };
  const activeAdv = advPresets.find((x) => x.id === activeAdvId) || { id: activeAdvId, name: b.advisorVoiceName || activeAdvId, speed: Number(b.advisorSpeed) || 1.08 };
  return {
    provider: raw.provider || 'breeze',
    petVoiceId: activePet.id,
    petVoiceName: activePet.name,
    petSpeed: Number(b.speed) || activePet.speed || 1.05,
    advisorVoiceId: activeAdv.id,
    advisorVoiceName: activeAdv.name,
    advisorSpeed: Number(b.advisorSpeed) || activeAdv.speed || 1.08,
    voicePresets: petPresets,
    advisorPresets: advPresets,
  };
}

async function syncVoiceSwitchToWindowsPc(payload) {
  const target = hubConfig.wolTargets && hubConfig.wolTargets[0];
  if (!target || !target.ip) return { ok: false, reason: 'no-pc-target' };
  const port = Number(target.powerPort || hubConfig.windowsLanBridgePort || 18791);
  const token = String(target.powerToken || derivePcLanPowerToken() || '');
  if (!token) return { ok: false, reason: 'no-token' };
  try {
    const r = await fetch(`http://${target.ip}:${port}/api/pc/voice-switch`, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload || {}),
      signal: AbortSignal.timeout(2500),
    });
    if (!r.ok) return { ok: false, status: r.status };
    const j = await r.json().catch(() => ({ ok: true }));
    return { ok: Boolean(j && j.ok), synced: true };
  } catch (e) {
    return { ok: false, reason: (e && e.message) || 'pc-offline' };
  }
}

async function switchActiveVoice({ role = 'pet', voiceId, testSpeak = false } = {}) {
  const rRole = role === 'advisor' ? 'advisor' : 'pet';
  const state = getVoicePresetsState();
  const list = rRole === 'advisor' ? state.advisorPresets : state.voicePresets;
  const picked = list.find((x) => x.id === String(voiceId || '').trim());
  if (!picked) return { ok: false, error: 'unknown-voice-preset' };

  const raw = readVoiceConfigRaw();
  if (!raw.breeze || typeof raw.breeze !== 'object') raw.breeze = {};
  if (rRole === 'advisor') {
    raw.breeze.advisorVoiceId = picked.id;
    raw.breeze.advisorVoiceName = picked.name;
    raw.breeze.advisorSpeed = Number(picked.speed) || 1.08;
  } else {
    raw.breeze.voiceId = picked.id;
    raw.breeze.voiceName = picked.name;
    raw.breeze.speed = Number(picked.speed) || 1.05;
  }
  raw.breeze.voicePresets = state.voicePresets;
  raw.breeze.advisorPresets = state.advisorPresets;
  fs.writeFileSync(VOICE_CONFIG_FILE, JSON.stringify(raw, null, 2) + '\n', 'utf8');
  if (voiceTts && typeof voiceTts.reloadConfig === 'function') voiceTts.reloadConfig();

  const sampleText = rRole === 'advisor'
    ? '哈基米声线切换就位，听听这版顺不顺耳？'
    : '诶嘿嘿，主人～我换好新声音啦，听起来有没有软乎乎的呀？';
  const pcSync = await syncVoiceSwitchToWindowsPc({
    role: rRole,
    voiceId: picked.id,
    voiceName: picked.name,
    speed: picked.speed,
    voicePresets: state.voicePresets,
    advisorPresets: state.advisorPresets,
    testSpeak: Boolean(testSpeak && rRole === 'pet'),
    testText: sampleText,
  });
  if (testSpeak && (!pcSync.ok || rRole === 'advisor')) {
    try {
      const synth = await voiceTts.synthesize(sampleText, {
        enabled: true,
        voiceIdOverride: picked.id,
        speedOverride: Number(picked.speed) || 1.05,
      });
      if (synth && synth.ok && synth.audio) {
        const tmpMp3 = path.join(os.tmpdir(), 'fishpet-voice-test-' + Date.now() + '.mp3');
        fs.writeFileSync(tmpMp3, Buffer.from(synth.audio));
        spawn('afplay', [tmpMp3], { stdio: 'ignore', detached: true }).unref();
        setTimeout(() => { try { fs.unlinkSync(tmpMp3); } catch {} }, 15000);
      }
    } catch {}
  }
  return {
    ok: true,
    role: rRole,
    picked,
    pcSynced: Boolean(pcSync && pcSync.ok),
    state: getVoicePresetsState(),
  };
}

function buildVoiceCommandCard() {
  const on = mobileNotifier && mobileNotifier.config && mobileNotifier.config.telegram && mobileNotifier.config.telegram.sendVoice !== false;
  const st = getVoicePresetsState();
  const lines = [
    '🎙️ 双端声线控制中心（BreezeBlue 云端声源）',
    `• /chat 语音朗读：${on ? '🔊 已开启' : '🔇 已关闭'}（/voice_on /voice_off）`,
    `• 🐟 大肥鱼当前：${st.petVoiceName}`,
    `• 🐱 哈基米当前：${st.advisorVoiceName}`,
    '',
    '点下方按钮即可一键开关朗读或切换声线（自动 Telegram + 语音播报确认）：',
  ];
  const kb = [
    [{
      text: on ? '🔇 关闭 /chat 语音朗读' : '🔊 开启 /chat 语音朗读',
      callback_data: 'tgvoice:' + (on ? 'off' : 'on'),
    }],
  ];
  for (let i = 0; i < st.voicePresets.length; i += 2) {
    kb.push(st.voicePresets.slice(i, i + 2).map((p) => ({
      text: (p.id === st.petVoiceId ? '✅ ' : '🐟 ') + (p.short || p.name),
      callback_data: 'voicepick:pet:' + p.id,
    })));
  }
  kb.push(st.advisorPresets.map((p) => ({
    text: (p.id === st.advisorVoiceId ? '✅ ' : '🐱 ') + (p.short || p.name),
    callback_data: 'voicepick:advisor:' + p.id,
  })));
  return { text: lines.join('\n'), replyMarkup: { inline_keyboard: kb } };
}

async function applyHubChatVoiceToggle(nextOn, { chatId, notifier, messageId = 0, oldText = '', source = 'cmd' } = {}) {
  const enabled = Boolean(nextOn);
  notifier.config.telegram.sendVoice = enabled;
  notifier.saveConfig();
  const st = getVoicePresetsState();
  if (messageId) {
    const baseText = String(oldText || '').replace(/\n\n(?:🔊|🔇) 已(?:开启|关闭) \/chat 语音朗读.*$/s, '');
    await notifier.editTelegramMessageText(
      chatId,
      messageId,
      baseText + '\n\n' + (enabled ? '🔊 已开启 /chat 语音朗读（BreezeBlue 外部 API）' : '🔇 已关闭 /chat 语音朗读（仅文字）'),
      {
        inline_keyboard: [[{
          text: enabled ? '🔇 关闭 /chat 语音朗读' : '🔊 开启 /chat 语音朗读',
          callback_data: 'tgvoice:' + (enabled ? 'off' : 'on'),
        }]],
      }
    ).catch(() => {});
  }
  const spokenLine = enabled
    ? '主人，我已经打开陪聊语音朗读啦，以后聊天的每句话都会用语音说给你听哦！'
    : '收到啦主人，已经关闭陪聊语音朗读，接下来只给你发文字消息哦！';
  const voiceRes = await synthesizeExternalVoice(spokenLine, { role: 'pet' });
  let audioSent = false;
  if (voiceRes && voiceRes.audio) {
    const ar = await notifier.sendTelegramAudio(
      voiceRes.audio,
      enabled ? '大肥鱼 · 已开启语音朗读' : '大肥鱼 · 已关闭语音朗读',
      { chatId, mime: voiceRes.mime }
    );
    audioSent = Boolean(ar && ar.ok);
  }
  let speakerNote = '';
  if (!pcLastOnline) {
    speakOnMacSpeaker(spokenLine, { role: 'pet' }).catch(() => {});
    speakerNote = '\n• 🔈 Mac mini 音箱已同步语音确认';
  }
  const card = buildVoiceCommandCard();
  const srcLabel = source === 'button' ? '按钮切换' : source === 'nl' ? '口语指令' : '命令切换';
  const reportText = (enabled
    ? `🔊 【语音朗读回报】已开启 /chat 外部语音朗读（${srcLabel}）`
    : `🔇 【语音朗读回报】已关闭 /chat 外部语音朗读（${srcLabel}）`)
    + `\n• 当前声线：${st.petVoiceName}（BreezeBlue 云端 API）`
    + `\n• 语音播报回报：${audioSent ? '✅ 已发送 BreezeBlue 语音条确认' : '⚠️ 外部声源暂未返回音频，已保留文字回报'}`
    + speakerNote
    + `\n• 随时可用：/voice_on /voice_off /voice`;
  await notifier.sendTelegramMessage(reportText, { chatId, replyMarkup: card.replyMarkup });
  return { ok: true, enabled, audioSent };
}

async function synthesizeExternalVoice(text, { role = 'pet', voiceIdOverride = '', speedOverride = 0 } = {}) {
  try {
    const st = getVoicePresetsState();
    const vid = voiceIdOverride || (role === 'advisor' ? st.advisorVoiceId : '');
    const spd = speedOverride || (role === 'advisor' ? (Number(st.advisorSpeed) || 1.05) : 0);
    const opts = { enabled: true };
    if (vid) opts.voiceIdOverride = vid;
    if (spd > 0) opts.speedOverride = spd;
    const res = await voiceTts.synthesize(String(text || '').trim(), opts);
    if (res && res.ok && res.audio) return { audio: res.audio, mime: res.mime || 'audio/mpeg' };
  } catch (e) {
    log('tts synth err: ' + ((e && e.message) || e));
  }
  return null;
}

const MAC_AUDIO_PLAY_BIN = path.join(__dirname, 'bin', 'mac_audio_play');
const SPEAKER_DEVICES = Object.freeze({
  bedside: 'S5-SPEAKER',
  mr3: 'EDIFIER MR3',
  wired: '外置耳机',
});

function listMacAudioDevices() {
  return new Promise((resolve) => {
    if (process.platform !== 'darwin' || !fs.existsSync(MAC_AUDIO_PLAY_BIN)) {
      return resolve([]);
    }
    execFile(MAC_AUDIO_PLAY_BIN, ['--list'], { timeout: 5000 }, (err, stdout) => {
      if (err) return resolve([]);
      try {
        const arr = JSON.parse(String(stdout || '[]').trim());
        resolve(Array.isArray(arr) ? arr : []);
      } catch {
        resolve([]);
      }
    });
  });
}

function playMp3OnMacDevices(mp3Path, { devices = [], volume = 1.0, fallback = true, waitForEnd = false } = {}) {
  const cleanup = () => { try { fs.unlinkSync(mp3Path); } catch {} };
  const useNative = process.platform === 'darwin' && fs.existsSync(MAC_AUDIO_PLAY_BIN);

  const runExec = () => new Promise((resolve) => {
    if (!useNative) {
      execFile('/usr/bin/afplay', [mp3Path], { timeout: 60000 }, () => {
        cleanup();
        resolve({ ok: true, played: ['default-afplay'] });
      });
      return;
    }
    const args = ['--file', mp3Path, '--volume', String(Math.max(0.1, Math.min(1.0, Number(volume) || 1.0)))];
    const cleanDevs = (Array.isArray(devices) ? devices : []).map((d) => String(d || '').trim()).filter(Boolean);
    if (cleanDevs.length) args.push('--devices', cleanDevs.join(','));
    if (fallback) args.push('--fallback');
    execFile(MAC_AUDIO_PLAY_BIN, args, { timeout: 90000 }, (err, stdout) => {
      cleanup();
      try {
        const parsed = JSON.parse(String(stdout || '').trim().split(/\r?\n/).pop() || '{}');
        if (parsed && typeof parsed.ok === 'boolean') {
          return resolve(parsed);
        }
      } catch {}
      resolve({ ok: !err, played: cleanDevs, error: err ? String(err.message || err) : '' });
    });
  });

  if (waitForEnd) return runExec();
  runExec().then((r) => {
    if (r && Array.isArray(r.played) && r.played.length) {
      log(`mac_audio_play done devices=[${r.played.join(', ')}]`);
    }
  }).catch(() => {});
  return Promise.resolve({ ok: true, dispatched: true, requestedDevices: devices });
}

function isNightQuietHours(now = new Date()) {
  const hr = now.getHours();
  const min = now.getMinutes();
  return hr >= 23 || hr < 7 || (hr === 7 && min < 30);
}

const ttsClipCache = new Map(); // clipId -> { buffer, mime, expiresAt }

function getLanIpv4() {
  if (hubConfig.xiaoaiSpeaker && hubConfig.xiaoaiSpeaker.lanIp) {
    return hubConfig.xiaoaiSpeaker.lanIp;
  }
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const iface of nets[name] || []) {
      if (iface.family !== 'IPv4' || iface.internal) continue;
      const ip = String(iface.address || '');
      // 跳过 Tailscale 100.64.0.0/10，只取局域网段供小爱音箱 Wi-Fi 拉取
      if (/^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip)) return ip;
    }
  }
  return '127.0.0.1';
}

function isPrivateLanRemote(rawAddr) {
  const ip = String(rawAddr || '').replace(/^::ffff:/, '');
  if (!ip) return false;
  if (ip === '127.0.0.1' || ip === '::1') return true;
  return /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(ip);
}

function registerTtsClip(buffer, mime = 'audio/mpeg') {
  const now = Date.now();
  for (const [k, v] of ttsClipCache.entries()) {
    if (v.expiresAt <= now) ttsClipCache.delete(k);
  }
  while (ttsClipCache.size >= 20) {
    const oldestKey = ttsClipCache.keys().next().value;
    ttsClipCache.delete(oldestKey);
  }
  const clipId = crypto.randomBytes(12).toString('hex');
  ttsClipCache.set(clipId, { buffer, mime, expiresAt: now + 180000 });
  const ext = String(mime).includes('wav') ? 'wav' : 'mp3';
  const lanIp = getLanIpv4();
  const port = Number(hubConfig.httpPort) || 18790;
  return { clipId, url: `http://${lanIp}:${port}/api/tts-clip/${clipId}.${ext}` };
}

async function relaySpeakToWindowsPc(text, { urgent = false } = {}) {
  const target = hubConfig.wolTargets && hubConfig.wolTargets[0];
  if (!target || !target.ip) return { ok: false, reason: 'no-pc-target' };
  const port = Number(target.powerPort || hubConfig.windowsLanBridgePort || 18791);
  const token = String(target.powerToken || derivePcLanPowerToken() || '');
  if (!token) return { ok: false, reason: 'no-token' };
  try {
    const r = await fetch(`http://${target.ip}:${port}/api/pc/speak`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + token,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ text: String(text || ''), urgent: Boolean(urgent), source: 'mac-hub' }),
      signal: AbortSignal.timeout(1800),
    });
    if (!r.ok) return { ok: false, status: r.status };
    const j = await r.json().catch(() => ({ ok: true }));
    log(`lan speech relay -> Windows FishPet (${target.ip}:${port}) OK`);
    return { ok: Boolean(j && j.ok), relayed: true };
  } catch (e) {
    return { ok: false, reason: (e && e.message) || 'pc-offline' };
  }
}

async function queryHaEntityStateQuick(entityId) {
  const haUrl = String((hubConfig.homeAssistant && hubConfig.homeAssistant.url) || '').replace(/\/+$/, '');
  const haTok = String((hubConfig.homeAssistant && hubConfig.homeAssistant.token) || '').trim();
  if (!haUrl || !haTok || !entityId) return null;
  try {
    const r = await fetch(`${haUrl}/api/states/${encodeURIComponent(entityId)}`, {
      headers: { Authorization: 'Bearer ' + haTok },
      signal: AbortSignal.timeout(1200),
    });
    if (!r.ok) return null;
    const j = await r.json();
    return j && j.state ? String(j.state) : null;
  } catch {
    return null;
  }
}

async function speakOnMacSpeaker(text, {
  urgent = false,
  broadcastAll = false,
  waitForEnd = false,
  preferLocalOnly = false,
  includeXiaoaiNotify = false,
  target = 'auto', // 'auto' | 'bedside' | 'mr3' | 'wired' | 'array'
  role = 'pet',    // 'pet' | 'advisor'
  bypassSleepQuiet = false,
  volume = 1.0,
} = {}) {
  const isBedside = target === 'bedside';
  const isArray = Boolean(broadcastAll || target === 'array');
  const isExplicitMacDevice = target === 'bedside' || target === 'mr3' || target === 'wired' || target === 'array';
  const allowDuringQuiet = Boolean(urgent || isArray || bypassSleepQuiet);

  // 夜间 23:00–07:30 全局静音锁：除紧急警报 / 床头闹钟外不外放扰眠
  if (!allowDuringQuiet && isNightQuietHours()) {
    log('speakOnMacSpeaker suppressed during night quiet hours (23:00-07:30)');
    return { ok: true, skippedNightQuiet: true };
  }

  // 在家/书房存在感静默规则（仅针对常规非紧急播报）：
  if (!allowDuringQuiet) {
    if (typeof phonePcGuard !== 'undefined' && phonePcGuard && phonePcGuard.isQuietSleeping()) {
      log('speakOnMacSpeaker suppressed: owner is in timed sleep_guard mode');
      return { ok: true, skippedSleeping: true };
    }
    const mode = await queryHaEntityStateQuick('input_select.home_presence_mode');
    if (mode === 'away') {
      log('speakOnMacSpeaker suppressed: owner is away (phone/watch notify only)');
      return { ok: true, skippedAway: true };
    }
  }

  // 1. 局域网语音接力给在线的 Windows 台式机大肥鱼（有线 Edifier MR3 0 延迟播放 + Live2D 口型）
  //    仅在 target='auto' 或 broadcastAll 且非指定哈基米单点床头播报时走 PC 接力
  let relayedToPc = false;
  if (!preferLocalOnly && !isExplicitMacDevice && role !== 'advisor') {
    const pcRelay = await relaySpeakToWindowsPc(text, { urgent }).catch(() => ({ ok: false }));
    relayedToPc = Boolean(pcRelay && pcRelay.ok);
    if (relayedToPc && !isArray) {
      return { ok: true, played: true, relayedToPc: true, playedOnMac: false, route: 'pc-wired-mr3' };
    }
  } else if (isArray && !preferLocalOnly && role !== 'advisor') {
    const pcRelay = await relaySpeakToWindowsPc(text, { urgent: true }).catch(() => ({ ok: false }));
    relayedToPc = Boolean(pcRelay && pcRelay.ok);
  }

  // 普通自动播报未接力到台式机时：检查书房人体感应
  if (!allowDuringQuiet && !isExplicitMacDevice && !relayedToPc) {
    const studyOcc = await queryHaEntityStateQuick('binary_sensor.study_presence');
    if (studyOcc === 'off') {
      log('speakOnMacSpeaker suppressed: owner not in study (phone/watch notify only)');
      return { ok: true, skippedNotInStudy: true };
    }
  }

  // 紧急阵列表演（三语防入侵警报 / 地震速报）：同步触发小爱音箱 Play 增强版加入全屋广播阵列
  let playedOnXiaoai = false;
  if (includeXiaoaiNotify || isArray) {
    const haUrl = String((hubConfig.homeAssistant && hubConfig.homeAssistant.url) || '').replace(/\/+$/, '');
    const haTok = String((hubConfig.homeAssistant && hubConfig.homeAssistant.token) || '').trim();
    if (haUrl && haTok) {
      fetch(`${haUrl}/api/services/notify/send_message`, {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + haTok, 'Content-Type': 'application/json' },
        body: JSON.stringify({ entity_id: 'notify.xiaomi_cn_986618023_l05c_play_text_a_5_3', message: String(text || '') }),
        signal: AbortSignal.timeout(4000),
      }).then((r) => { if (r.ok) playedOnXiaoai = true; }).catch(() => {});
    }
  }

  const voiceRes = await synthesizeExternalVoice(text, { role });
  if (!voiceRes || !voiceRes.audio) {
    return relayedToPc
      ? { ok: true, played: true, relayedToPc: true, playedOnMac: false }
      : { ok: false, error: '外部声源 API 未就绪' };
  }

  // 2. 可选通过 Home Assistant media_player.play_media 推小爱音箱 Play 增强版
  const xCfg = hubConfig.xiaoaiSpeaker || {};
  if (!playedOnXiaoai && !isBedside && xCfg.enabled && xCfg.entityId && typeof smartHome !== 'undefined' && smartHome && smartHome.isConfigured()) {
    try {
      const clip = registerTtsClip(voiceRes.audio, voiceRes.mime);
      await smartHome.callService('media_player', 'play_media', {
        entity_id: xCfg.entityId,
        media_content_id: clip.url,
        media_content_type: 'music',
      });
      playedOnXiaoai = true;
      log(`xiaoai speaker pushed external TTS -> ${xCfg.entityId} (${clip.url})`);
    } catch (e) {
      log('xiaoai speaker play_media failed (fallback to Mac): ' + ((e && e.message) || e));
    }
  }

  const shouldPlayMac = isArray || isExplicitMacDevice || (xCfg.alsoPlayOnMac !== false) || !playedOnXiaoai;
  if (process.platform !== 'darwin' || !shouldPlayMac) {
    return { ok: true, played: playedOnXiaoai || relayedToPc, relayedToPc, playedOnXiaoai, skippedLocalPlay: !shouldPlayMac, audio: voiceRes.audio, mime: voiceRes.mime };
  }

  // 3. 解析 Mac mini 目标实体喇叭（使用原生 CoreAudio mac_audio_play，不改系统默认输出、不碰麦克风）
  const liveDevices = await listMacAudioDevices();
  const hasDev = (name) => liveDevices.some((d) => String(d.name || '').toLowerCase() === String(name).toLowerCase());
  let targetDevices = [];
  if (isArray) {
    // 全屋紧急警报阵列：
    // - 台式机关机(!relayedToPc)：第 0 秒直接三路齐鸣 [外置耳机, EDIFIER MR3, S5-SPEAKER]（免等 WOL）
    // - 台式机在线(relayedToPc)：有线 MR3 已 0 延迟开嗓，Mac 端补 [外置耳机, S5-SPEAKER] 防 MR3 有线+蓝牙回声
    const candidates = relayedToPc
      ? [SPEAKER_DEVICES.wired, SPEAKER_DEVICES.bedside]
      : [SPEAKER_DEVICES.wired, SPEAKER_DEVICES.mr3, SPEAKER_DEVICES.bedside];
    targetDevices = candidates.filter(hasDev);
  } else if (target === 'bedside') {
    if (hasDev(SPEAKER_DEVICES.bedside)) targetDevices = [SPEAKER_DEVICES.bedside];
    else if (hasDev(SPEAKER_DEVICES.mr3)) targetDevices = [SPEAKER_DEVICES.mr3];
    else if (hasDev(SPEAKER_DEVICES.wired)) targetDevices = [SPEAKER_DEVICES.wired];
  } else if (target === 'mr3') {
    if (hasDev(SPEAKER_DEVICES.mr3)) targetDevices = [SPEAKER_DEVICES.mr3];
    else if (hasDev(SPEAKER_DEVICES.wired)) targetDevices = [SPEAKER_DEVICES.wired];
  } else if (target === 'wired') {
    if (hasDev(SPEAKER_DEVICES.wired)) targetDevices = [SPEAKER_DEVICES.wired];
  } else {
    // target === 'auto' 且台式机离线：优先走 Mac 蓝牙 EDIFIER MR3 高音质，未连则无缝降级 3.5mm 老音箱
    if (hasDev(SPEAKER_DEVICES.mr3)) targetDevices = [SPEAKER_DEVICES.mr3];
    else if (hasDev(SPEAKER_DEVICES.wired)) targetDevices = [SPEAKER_DEVICES.wired];
  }

  const tmpMp3 = path.join(os.tmpdir(), 'fishpet-hub-say-' + Date.now() + '-' + crypto.randomBytes(2).toString('hex') + '.mp3');
  fs.writeFileSync(tmpMp3, voiceRes.audio);
  const playRes = await playMp3OnMacDevices(tmpMp3, {
    devices: targetDevices,
    volume,
    fallback: true,
    waitForEnd,
  });
  return {
    ok: true,
    played: true,
    relayedToPc,
    playedOnMac: true,
    playedOnXiaoai,
    macDevices: (playRes && playRes.played) || targetDevices,
    audio: voiceRes.audio,
    mime: voiceRes.mime,
  };
}

// 2. 日历配置加载（Apple iCloud CalDAV + ICS，强制关闭 Windows Outlook COM）
const calVault = readJsonSafe(path.join(USER_ACCOUNTS_DIR, 'apple-ics.json'), {});
calendar.configure({
  feeds: Array.isArray(calVault.feeds) ? calVault.feeds : [],
  outlookEnabled: false,
  appleCaldav: calVault.appleCaldav || {},
});
if (calendar.appleCaldav) calendar.appleCaldav.log = log;

// 3. 智能家居客户端（Home Assistant）
const smartHome = createSmartHomeClient({
  getConfig: () => hubConfig.homeAssistant,
  log,
});

const printerCtrl = createPrinterController({
  storageFile: path.join(USER_ACCOUNTS_DIR, 'printer-state.json'),
  smartHome,
  getPrinterName: () => hubConfig.printerName || '',
  log,
  onLowInkAlert: ({ summary }) => {
    const msg = `打印机墨盒余量偏低啦（${summary}），记得趁还没断墨顺手补个货哦～`;
    speakOnMacSpeaker(msg).catch(() => {});
    pushNotify({
      event: 'reminder',
      title: '🖨️ Epson EW-056A 低墨盒提醒',
      body: msg,
      priority: 'normal',
      barkCall: false,
      replyMarkup: { inline_keyboard: [[{ text: '🖨️ 查看四色墨盒', callback_data: 'ha:printer:ink' }]] },
    });
  },
  onMaintenanceDone: (res) => {
    pushNotify({
      event: 'reminder',
      title: '🖨️ 喷墨防堵头自动养护完成',
      body: `超过 10 天未打印，已自动在 ${res.printer} 打印一张 4 色防堵头养护卡～`,
      priority: 'quiet',
      barkCall: false,
    });
  },
});

const healthGuard = createHealthGuard({
  storageFile: path.join(USER_ACCOUNTS_DIR, 'health-metrics.json'),
  log,
});

const healthFitness = createHealthFitnessTracker({
  storageFile: path.join(USER_ACCOUNTS_DIR, 'health-fitness.json'),
  log,
});

const mealPlanner = createMealPlanner({
  stateFile: path.join(USER_ACCOUNTS_DIR, 'meal-planner.json'),
  getFoodLibrary: () => {
    try {
      const r = healthFitness.searchFoodLibrary({});
      return (r && (r.items || r.foods)) || [];
    } catch { return []; }
  },
  log,
});
mealPlanner.refreshJpHolidays().catch(() => {});

// 每日 08:30 JST 自动推送当日饮食规划 + 08:35 JST 自动巡检食材保质期临期提醒
setInterval(() => {
  try {
    const due = mealPlanner.checkMorningPushDue();
    if (due && due.text) {
      log(`meal-planner morning push fired day=${due.plan.dayKey} mode=${due.plan.mode}`);
      pushNotify({
        event: 'health',
        title: `🍱 今日饮食规划（${due.plan.dayKey}）`,
        body: due.text,
        priority: 'normal',
        skipPcBridge: true,
        barkCall: false,
      });
    }
    if (typeof healthFitness.listExpiringFoods === 'function') {
      const expRep = healthFitness.listExpiringFoods({ withinDays: 7 });
      const expDue = mealPlanner.checkExpiryAlertDue(expRep);
      if (expDue && expDue.text) {
        log(`pantry expiry alert fired expired=${expRep.expired.length} urgent=${expRep.urgent.length} soon=${expRep.soon.length}`);
        pushNotify({
          event: 'health',
          title: '⏰ 食材库保质期提醒',
          body: expDue.text,
          priority: expRep.expired.length || expRep.urgent.length ? 'reminder' : 'normal',
          skipPcBridge: true,
          barkCall: false,
        });
      }
    }
  } catch (e) {
    log('meal-planner tick err: ' + ((e && e.message) || e));
  }
}, 5 * 60 * 1000);

let lastHealthIcloudObservedAt = '';
function syncHealthFromIcloud({ silentAlerts = false } = {}) {
  return new Promise((resolve) => {
    const readerScript = path.join(__dirname, 'hae_icloud_reader.py');
    if (!fs.existsSync(readerScript)) return resolve({ ok: false, reason: 'no-reader' });
    execFile('/usr/bin/python3', [readerScript], { timeout: 25000, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err || !stdout) {
        log(`health icloud sync err: ${(err && err.message) || 'empty'} ${String(stderr || '').trim().slice(0, 160)}`);
        return resolve({ ok: false, error: (err && err.message) || 'empty' });
      }
      let parsed = null;
      try { parsed = JSON.parse(String(stdout).trim()); } catch {
        log('health icloud sync bad-json');
        return resolve({ ok: false, error: 'bad-json' });
      }
      if (!parsed || !parsed.ok || !parsed.metrics || !Object.keys(parsed.metrics).length) {
        log(`health icloud sync skip: ${(parsed && parsed.error) || 'no-metrics'}`);
        return resolve({ ok: false, error: (parsed && parsed.error) || 'no-metrics' });
      }
      try {
        if (Array.isArray(parsed.days)) {
          fs.writeFileSync(
            path.join(USER_ACCOUNTS_DIR, 'health-icloud-days.json'),
            JSON.stringify({
              updatedAt: new Date().toISOString(),
              observedAt: parsed.observedAt,
              days: parsed.days,
              weightHistory: Array.isArray(parsed.weightHistory) ? parsed.weightHistory : [],
              heightCm: parsed.heightCm || null,
            }, null, 2) + '\n',
            'utf8'
          );
        }
      } catch {}
      const obs = String(parsed.observedAt || '');
      const changed = obs && obs !== lastHealthIcloudObservedAt;
      const res = healthGuard.ingest({
        source: parsed.source || 'HealthAutoExport(iCloud)',
        observedAt: obs,
        metricObservedAt: parsed.metricObservedAt || {},
        metrics: parsed.metrics,
      });
      if (res && res.ok) {
        if (changed || (!res.unchanged && res.ingestedKeys && res.ingestedKeys.length)) {
          lastHealthIcloudObservedAt = obs;
          log(`health icloud sync ok keys=${(res.ingestedKeys || []).join(',')} alerts=${(res.alerts || []).length} obs=${obs}`);
        }
        if (!silentAlerts && res.alerts && res.alerts.length) {
          dispatchHealthAlerts(res.alerts, { source: res.source }).catch(() => {});
        }
      }
      resolve(res || { ok: false });
    });
  });
}

setTimeout(() => { syncHealthFromIcloud({ silentAlerts: true }).catch(() => {}); }, 6000);
setInterval(() => { syncHealthFromIcloud({ silentAlerts: false }).catch(() => {}); }, 10 * 60 * 1000).unref();

// 健康监测日常静默：除高危异常报警外，仅在每周日 21:00 JST 推送一次本周健康总结
const healthWeeklyStateFile = path.join(USER_ACCOUNTS_DIR, 'health-weekly-state.json');
function getIsoWeekKey(d = new Date()) {
  const dt = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const dayNum = dt.getUTCDay() || 7;
  dt.setUTCDate(dt.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(dt.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil((((dt - yearStart) / 86400000) + 1) / 7);
  return `${dt.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
}
async function maybeSendWeeklyHealthSummary() {
  const now = new Date();
  if (now.getDay() !== 0 || now.getHours() !== 21 || now.getMinutes() > 15) return;
  const weekKey = getIsoWeekKey(now);
  const st = readJsonSafe(healthWeeklyStateFile, {});
  if (st.lastSentWeek === weekKey) return;
  await syncHealthFromIcloud({ silentAlerts: true }).catch(() => {});
  const daysData = readJsonSafe(path.join(USER_ACCOUNTS_DIR, 'health-icloud-days.json'), null);
  const days = (daysData && Array.isArray(daysData.days)) ? daysData.days.slice(-7) : [];
  let body = '';
  if (days.length) {
    const avgOf = (k) => {
      const vals = days.map((x) => Number(x && x[k])).filter((v) => Number.isFinite(v) && v > 0);
      return vals.length ? (vals.reduce((a, b) => a + b, 0) / vals.length) : null;
    };
    const sleepAvg = avgOf('sleepHours');
    const rhrAvg = avgOf('restingHeartRate');
    const hrvAvg = avgOf('hrvAvg') ?? avgOf('hrv');
    const spo2Avg = avgOf('spo2Avg') ?? avgOf('spo2');
    const stepsAvg = avgOf('steps');
    const parts = [
      `📅 周期：近 ${days.length} 天（${days[0].day} ~ ${days[days.length - 1].day}）`,
      sleepAvg != null ? `😴 日均睡眠：${sleepAvg.toFixed(1)} h` : '',
      rhrAvg != null ? `💓 平均静息心率：${Math.round(rhrAvg)} bpm` : '',
      hrvAvg != null ? `⚡ 平均 HRV：${hrvAvg.toFixed(1)} ms` : '',
      spo2Avg != null ? `🫁 平均血氧：${spo2Avg.toFixed(1)}%` : '',
      stepsAvg != null ? `🚶 日均步数：${Math.round(stepsAvg).toLocaleString()} 步` : '',
    ].filter(Boolean);
    body = parts.join('\n');
  } else {
    body = healthGuard.formatStatusText();
  }
  try {
    fs.writeFileSync(healthWeeklyStateFile, JSON.stringify({ lastSentWeek: weekKey, sentAt: now.toISOString() }, null, 2) + '\n', 'utf8');
  } catch {}
  pushNotify({
    event: 'reminder',
    title: `🩺 本周健康体征周报（${weekKey}）`,
    body: body + '\n\n（日常保持静默，仅每周日 21:00 总结一次；体征异常照常即时报警）',
    priority: 'quiet',
  });
  log(`health weekly summary sent week=${weekKey}`);
}
setInterval(() => { maybeSendWeeklyHealthSummary().catch(() => {}); }, 5 * 60 * 1000).unref();

async function dispatchHealthAlerts(alerts, { source = '', isTest = false } = {}) {
  if (!Array.isArray(alerts) || !alerts.length) return;
  let co2Ppm = null;
  if (alerts.some((a) => a.id && a.id.startsWith('spo2'))) {
    try {
      const dash = await smartHome.buildDashboard();
      if (dash && dash.co2 && Number.isFinite(Number(dash.co2.ppm))) co2Ppm = Number(dash.co2.ppm);
    } catch {}
  }
  const formatted = healthGuard.formatAlertMessage(alerts, { source: isTest ? '安全演练' : source, co2Ppm });
  if (!formatted) return;
  speakOnMacSpeaker(formatted.voiceText, { urgent: formatted.isCritical }).catch(() => {});
  pushNotify({
    event: formatted.isHigh ? 'hardwareAlert' : 'reminder',
    title: (isTest ? '[演练] ' : '') + formatted.title,
    body: formatted.body,
    priority: formatted.isCritical ? 'urgent' : (formatted.isHigh ? 'normal' : 'quiet'),
    barkCall: formatted.isCritical && !isTest,
    replyMarkup: {
      inline_keyboard: [[
        { text: '🩺 查看最新体征', callback_data: 'ha:health:status' },
        { text: '🏠 查室内空气/CO2', callback_data: 'ha:refresh' },
      ]],
    },
  });
}

// 紧急警报（真实地震速报 / 非法入侵警报）自动 WOL 唤醒台式机：让显示器通电亮屏 + 唤醒桌面大肥鱼激活有线 Edifier MR3 语音接力阵列
async function wakePcForEmergencyAlert(reason = 'emergency', followUpText = '') {
  const target = hubConfig.wolTargets && hubConfig.wolTargets[0];
  if (!target || !target.mac) return { ok: false, reason: 'no-wol-target' };
  const port = Number(target.powerPort || hubConfig.windowsLanBridgePort || 18791);
  // 若台式机已在线直接跳过 WOL，避免无谓发包
  try {
    const alive = await fetch(`http://${target.ip}:${port}/api/pc/health`, { signal: AbortSignal.timeout(1200) });
    if (alive.ok) return { ok: true, alreadyOnline: true };
  } catch {}

  try {
    await wol.sendMagicPacket(target.mac, { subnetBroadcast: hubConfig.subnetBroadcast });
    log(`emergency WOL sent (${reason}) -> ${target.name} (${target.mac})`);
  } catch (e) {
    log(`emergency WOL failed (${reason}): ` + ((e && e.message) || e));
    return { ok: false, error: (e && e.message) || 'wol-failed' };
  }

  // 若提供跟进播报文案（如地震速报单次警报），后台轮询等待台式机大肥鱼 :18791 上线后立刻经 MR3 补播一次（最多等 45 秒）
  if (followUpText) {
    (async () => {
      const deadline = Date.now() + 45000;
      while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 3000));
        const relayed = await relaySpeakToWindowsPc(followUpText, { urgent: true }).catch(() => ({ ok: false }));
        if (relayed && relayed.ok) {
          log(`emergency WOL follow-up speech relayed to PC MR3 (${reason})`);
          return;
        }
      }
    })().catch(() => {});
  }
  return { ok: true, wolSent: true };
}

async function handleQuakeEmergency(ev) {
  if (!ev) return;
  if (ev.isEew && !ev.isTest) {
    // 真实紧急地震速报：毫秒拉满全屋应急照明 + 同步 WOL 唤醒台式机通电亮屏并准备 MR3 播报
    smartHome.triggerEmergencyLightsOn().catch(() => {});
    wakePcForEmergencyAlert('quake-eew', ev.voiceText || ev.title).catch(() => {});
  }
  speakOnMacSpeaker(ev.voiceText || ev.title, { urgent: true, broadcastAll: true }).catch(() => {});
  pushNotify({
    event: 'hardwareAlert',
    title: ev.title,
    body: ev.body,
    priority: 'urgent',
    barkCall: !ev.isTest,
    replyMarkup: { inline_keyboard: [[{ text: '🌏 查看最新地震实况', callback_data: 'ha:jp:quake' }]] },
  });
}

const jpLifeGuard = createJpLifeGuard({
  storageFile: path.join(USER_ACCOUNTS_DIR, 'jp-life-guard.json'),
  log,
  onQuakeAlert: (ev) => { handleQuakeEmergency(ev).catch(() => {}); },
  onTrainDelayAlert: (ev) => {
    speakOnMacSpeaker(ev.voiceText || ev.title, { urgent: true, broadcastAll: true }).catch(() => {});
    pushNotify({
      event: 'reminder',
      title: ev.title,
      body: ev.body,
      priority: 'urgent',
      barkCall: false,
      replyMarkup: {
        inline_keyboard: [[
          { text: '🚃 查关东全部延误', callback_data: 'ha:jp:train' },
          { text: '🌧️ 看15分雨云雷达', callback_data: 'ha:jp:rain' },
        ]],
      },
    });
  },
});

// 室内体感与 Tapo 插座主动巡检（CO2 超标原声提醒 + 洗衣机/台式机自动化）
const safetyAlertCooldown = { co2: 0 };
function startSafetyComfortWatcher() {
  // Boot-time initial iPhone guard poll so J.A.R.V.I.S. displays live iPhone network & battery immediately
  setTimeout(() => {
    if (phonePcGuard) phonePcGuard.pollOnce(Date.now()).catch(() => {});
  }, 3000);
  const timer = setInterval(async () => {
    if (!smartHome.isConfigured()) return;
    try {
      const res = await smartHome.runSafetyAndComfortAudit();
      const now = Date.now();
      const hr = new Date().getHours();
      if (hr >= 8 && hr <= 23 && res.highCo2 && res.highCo2.length && (now - safetyAlertCooldown.co2 > 2 * 3600 * 1000)) {
        safetyAlertCooldown.co2 = now;
        const c = res.highCo2[0];
        const msg = `${c.name}二氧化碳已经飙到 ${c.ppm} ppm 啦，快开窗透两分钟气，不然要犯困哦～`;
        speakOnMacSpeaker(msg).catch(() => {});
        pushNotify({
          event: 'reminder',
          title: `🌬️ 室内 CO2 偏高（${c.ppm} ppm）`,
          body: msg,
          priority: 'normal',
          barkCall: false,
        });
      }
      // 6 路 Tapo P110M 联动：洗衣机洗完自动查 4 小时雨云雷达决定晾阳台还是烘干 + 半夜台式机空转省电提醒
      const tapoRes = await smartHome.checkTapoAutomations(now);
      if (tapoRes.washerDone) {
        const rainAdvice = await jpLifeGuard.getLaundryAdvice();
        const msg = `衣服洗烘完成啦！${rainAdvice}`;
        speakOnMacSpeaker(msg).catch(() => {});
        pushNotify({
          event: 'reminder',
          title: '🧺 洗衣机完成 · 雨云晾衣建议',
          body: msg,
          priority: 'normal',
          barkCall: false,
          replyMarkup: { inline_keyboard: [[{ text: '🌧️ 看详细雨云雷达', callback_data: 'ha:jp:rain' }, { text: '⚡ 6路插座电费', callback_data: 'ha:jp:power' }]] },
        });
      }
      if (tapoRes.idlePcNight && !pcAutoSleepTimer) {
        const netAct = await checkWindowsPcActivity().catch(() => null);
        const mmAct = await checkMainModelActiveCombined(netAct).catch(() => ({ active: false }));
        if (mmAct && mmAct.active) {
          log(`idlePcNight deferred: owner actively chatting with main model (${mmAct.reason})`);
        } else if (netAct && netAct.ok && netAct.pcUserActive) {
          log(`idlePcNight deferred: PC keyboard/mouse active (idle=${netAct.idleSeconds}s)`);
        } else if (netAct && netAct.ok && netAct.busyDownloading) {
          log(`idlePcNight deferred: PC downloading/transferring (${formatSpeedKBps(netAct.downKBps)} down / ${formatSpeedKBps(netAct.upKBps)} up)`);
        } else {
          schedulePcAutoSleep(20);
          const netNote = (netAct && netAct.ok && netAct.ready)
            ? `\n📶 当前网络流量：下行 ${formatSpeedKBps(netAct.downKBps)} / 上行 ${formatSpeedKBps(netAct.upKBps)}（无下载任务）`
            : '';
          pushNotify({
            event: 'reminder',
            title: '⚡ 台式机半夜空转省电提醒（20分后自动休眠）',
            body: `ASUS 台式机已半夜空转超过 1 小时啦～${netNote}\n⏳ 若 20 分钟内未在 Telegram 或语音回复/点取消，且无新下载流量，我将自动帮你远程休眠省电！`,
            priority: 'quiet',
            barkCall: false,
            replyMarkup: {
              inline_keyboard: [
                [{ text: '✋ 别睡（取消自动休眠）', callback_data: 'ha:pc:stay_awake' }],
                [
                  { text: '😴 立即远程休眠', callback_data: 'ha:pc:sleep' },
                  { text: '⏻ 远程关机', callback_data: 'ha:pc:shutdown' },
                ],
                [{ text: '⚡ 看6路插座功耗', callback_data: 'ha:jp:power' }],
              ],
            },
          });
        }
      }
      if (tapoRes.overloadWarning) {
        const ow = tapoRes.overloadWarning;
        const msg = `⚡ 401室 40A 总负载提醒：洗衣机烘干（${ow.washerW}W）+ 台式机高载（${ow.pcW}W）+ 空调运行中，全屋负载约 ${ow.estAmp}A！此时请别同时开徕芬吹风机、微波炉或小太阳哦～`;
        speakOnMacSpeaker(`提醒一下，现在洗衣机正在烘干，台式机和空调也都开着，全屋负载约${Math.round(ow.estAmp)}安，先别同时开吹风机和微波炉哦。`).catch(() => {});
        pushNotify({
          event: 'reminder',
          title: '⚡ 401室 40A 负载防跳闸提醒',
          body: msg,
          priority: 'normal',
          barkCall: false,
          replyMarkup: { inline_keyboard: [[{ text: '💨 开启吹发护闸', callback_data: 'ha:hair:start' }, { text: '⚡ 刷新6路功耗', callback_data: 'ha:jp:power' }]] },
        });
      }
      // 米家电动牙刷刷牙结束 → 按早晚时段 + 室内湿度自动播报皮肤/头发护理步骤
      const tbRes = await smartHome.checkToothbrushFinished(now).catch(() => ({ triggered: false }));
      if (tbRes && tbRes.triggered) {
        const speech = careGuide.buildToothbrushTriggerSpeech(tbRes.period, { humidity: tbRes.humidity });
        speakOnMacSpeaker(speech).catch(() => {});
        const cardText = tbRes.period === 'morning'
          ? careGuide.formatMorningRoutine({ humidity: tbRes.humidity })
          : careGuide.formatEveningRoutine({ humidity: tbRes.humidity });
        if (mobileNotifier && mobileNotifier.telegramReady()) {
          mobileNotifier.sendTelegramMessage(`🪥 检测到刷牙完成！\n\n${cardText}`, {
            replyMarkup: { inline_keyboard: careGuide.getCareButtons() },
          }).catch(() => {});
        }
      }
      // iPhone 离家断 Wi-Fi 转蜂窝数据 > 15 分钟自动三屏息屏 + 询问关机（兼 Sleep Focus 睡眠护航）
      if (phonePcGuard) {
        await phonePcGuard.pollOnce(now).catch(() => {});
      }
    } catch {}
  }, 60 * 1000);
  if (timer && typeof timer.unref === 'function') timer.unref();
}

function getHubTelegramTarget() {
  return hubConfig.telegramTarget === 'agy' ? 'agy' : 'chat';
}
function setHubTelegramTarget(mode) {
  hubConfig.telegramTarget = mode === 'agy' ? 'agy' : 'chat';
  saveHubConfig();
  return hubConfig.telegramTarget;
}

// 3.5 Google Antigravity 首席参谋桥接（Mac mini 常驻版，含提醒/日历增删改与万能指挥桥 FISH_CMD）
async function handleHubAgyDirective(dir, ctx = {}) {
  if (!dir || !dir.type || !dir.payload) return { ok: false, summary: '指令无效' };
  const type = String(dir.type).toUpperCase();
  const p = dir.payload;
  if (type === 'FISH_SAY') {
    const raw = String(p.text || p.message || '').trim();
    if (!raw) return { ok: false, summary: '缺少 text' };
    await speakOnMacSpeaker(raw);
    return { ok: true, summary: `Mac mini 音箱播报：「${raw.slice(0, 28)}」` };
  }
  if (type === 'FISH_REMIND') {
    const action = String(p.action || 'add').toLowerCase();
    if (action === 'list') {
      const up = reminderCenter.listUpcoming().slice(0, 8);
      if (!up.length) return { ok: true, summary: '当前没有待触发的提醒' };
      return { ok: true, summary: '待触发提醒：' + up.map((it) => `${formatReminderWhen(it)}「${it.label}」`).join(' / ') };
    }
    if (action === 'remove' || action === 'delete' || action === 'del') {
      const targetId = String(p.id || '').trim();
      const kw = String(p.label || p.query || p.keyword || p.title || '').trim().toLowerCase();
      if (!targetId && !kw) return { ok: false, summary: '删除提醒缺少 id 或 label 关键词' };
      const allItems = Array.isArray(reminderCenter.items) ? [...reminderCenter.items] : reminderCenter.listUpcoming();
      const matched = allItems.filter((it) => (targetId && String(it.id) === targetId) || (kw && String(it.label || '').toLowerCase().includes(kw)));
      if (!matched.length) return { ok: false, summary: `未找到匹配「${targetId || kw}」的提醒` };
      const toDel = p.all ? matched.slice(0, 5) : [matched[0]];
      const deleted = [];
      let icloudDel = 0;
      for (const it of toDel) {
        if (reminderCenter.remove(it.id)) {
          deleted.push(it.label || it.id);
          if (it.icloudEventUrl && calendar.appleCaldav && typeof calendar.appleCaldav.deleteEvent === 'function') {
            try { const r = await calendar.appleCaldav.deleteEvent(it.icloudEventUrl); if (r && r.ok) icloudDel += 1; } catch {}
          }
        }
      }
      if (icloudDel > 0 && calendar.appleCaldav) { try { calendar.appleCaldav.clearCache(); } catch {} }
      return { ok: deleted.length > 0, summary: `已删除提醒：${deleted.map((l) => `「${l}」`).join('、')}${icloudDel > 0 ? '（已同步移除 iCloud 日程）' : ''}` };
    }
    const label = String(p.label || p.title || p.text || '').trim();
    const parsed = parseReminderText(`${p.time || ''} 提醒我 ${label}`);
    if (!label || !parsed) return { ok: false, summary: '无法解析提醒时间' };
    const item = reminderCenter.add({ at: parsed.at, label, repeat: p.repeat || parsed.repeat || 'none', urgent: Boolean(p.urgent), source: 'agy-directive' });
    return item ? { ok: true, summary: `已设提醒：${formatReminderWhen(item)}「${label}」` } : { ok: false, summary: '写入提醒失败' };
  }
  if (type === 'FISH_CAL') {
    const action = String(p.action || 'add').toLowerCase();
    if (action === 'delete' || action === 'remove' || action === 'del') {
      const kw = String(p.title || p.subject || p.query || p.keyword || '').trim().toLowerCase();
      const targetUrl = String(p.eventUrl || '').trim();
      const targetUid = String(p.uid || '').trim();
      const dateFilter = String(p.date || '').trim();
      if (!kw && !targetUrl && !targetUid) return { ok: false, summary: '删除日程缺少 title/query 或 eventUrl' };
      if (!(calendar.appleCaldav && typeof calendar.appleCaldav.deleteEvent === 'function' && calendar.appleCaldav.isConfigured())) {
        return { ok: false, summary: 'iCloud 日历未配置，无法执行云端删除' };
      }
      calendar.appleCaldav.clearCache();
      const evs = await calendar.appleCaldav.readRange(new Date(Date.now() - 24 * 3600000), new Date(Date.now() + 30 * 24 * 3600000));
      const matched = (evs || []).filter((ev) => {
        if (!ev || !ev.eventUrl) return false;
        if (targetUrl && ev.eventUrl === targetUrl) return true;
        if (targetUid && String(ev.uid || '') === targetUid) return true;
        if (dateFilter && !String(ev.start || '').startsWith(dateFilter)) return false;
        return kw && String(ev.subject || '').toLowerCase().includes(kw);
      });
      if (!matched.length) return { ok: false, summary: `iCloud 日历未找到匹配「${p.title || p.query || targetUid}」的日程` };
      const formatEvStart = (val) => {
        const dt = val instanceof Date ? val : new Date(String(val || '').replace(' ', 'T'));
        if (!isNaN(dt.getTime())) {
          const pad2 = (n) => String(n).padStart(2, '0');
          return `${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())} ${pad2(dt.getHours())}:${pad2(dt.getMinutes())}`;
        }
        return String(val || '').slice(0, 16);
      };
      const toDel = p.all ? matched.slice(0, 5) : [matched[0]];
      const removed = [];
      for (const ev of toDel) {
        const res = await calendar.appleCaldav.deleteEvent(ev.eventUrl);
        if (res && res.ok) {
          removed.push(`${formatEvStart(ev.start)}「${ev.subject}」`);
          try {
            const allRems = Array.isArray(reminderCenter.items) ? [...reminderCenter.items] : reminderCenter.listUpcoming();
            for (const rem of allRems) {
              if ((rem.icloudEventUrl && rem.icloudEventUrl === ev.eventUrl) || (ev.subject && String(rem.label || '').trim() === String(ev.subject || '').trim())) {
                reminderCenter.remove(rem.id);
              }
            }
          } catch {}
        }
      }
      if (!removed.length) return { ok: false, summary: '删除 iCloud 日程失败' };
      calendar.appleCaldav.clearCache();
      return { ok: true, summary: `已从 iCloud 日历删除：${removed.join('、')}` };
    }
    if (action === 'update' || action === 'edit') {
      const kw = String(p.query || p.keyword || p.title || p.subject || '').trim().toLowerCase();
      const targetUrl = String(p.eventUrl || '').trim();
      const targetUid = String(p.uid || '').trim();
      if (!kw && !targetUrl && !targetUid) return { ok: false, summary: '修改日程缺少匹配关键词或 eventUrl' };
      if (!(calendar.appleCaldav && typeof calendar.appleCaldav.updateEvent === 'function' && calendar.appleCaldav.isConfigured())) {
        return { ok: false, summary: 'iCloud 日历未配置' };
      }
      calendar.appleCaldav.clearCache();
      const evs = await calendar.appleCaldav.readRange(new Date(Date.now() - 24 * 3600000), new Date(Date.now() + 30 * 24 * 3600000));
      const target = (evs || []).find((ev) => ev && ev.eventUrl && ((targetUrl && ev.eventUrl === targetUrl) || (targetUid && String(ev.uid || '') === targetUid) || (kw && String(ev.subject || '').toLowerCase().includes(kw))));
      if (!target) return { ok: false, summary: `iCloud 日历未找到匹配「${p.query || p.title || targetUid}」的日程` };
      const newSubject = String(p.newTitle || p.newSubject || p.title || target.subject || '').trim();
      const parsedStart = p.start ? Date.parse(String(p.start).replace(' ', 'T')) : NaN;
      const newStart = Number.isFinite(parsedStart) ? new Date(parsedStart) : new Date(target.startMs || Date.parse(String(target.start || '').replace(' ', 'T')));
      const durMs = Math.max(30 * 60000, (Number(target.endMs) && Number(target.startMs)) ? (target.endMs - target.startMs) : 3600000);
      const parsedEnd = p.end ? Date.parse(String(p.end).replace(' ', 'T')) : NaN;
      const newEnd = (Number.isFinite(parsedEnd) && parsedEnd > newStart.getTime()) ? new Date(parsedEnd) : new Date(newStart.getTime() + durMs);
      let routeUrl = String(p.url || target.url || '').trim();
      if (p.origin && p.destination) {
        const rt = routePlanner.buildRouteUrl({ provider: hubConfig.mapProvider || 'google', origin: p.origin, destination: p.destination, time: newStart, timeMode: p.timeMode === 'depart' ? 'depart' : 'arrive', travelMode: 'transit' });
        if (rt && rt.ok && rt.url) routeUrl = rt.url;
      }
      const newNotes = [String(p.notes !== undefined ? p.notes : (target.notes || '')).trim(), routeUrl && p.origin ? `🗺 路线：${routeUrl}` : ''].filter(Boolean).join('\n');
      const r = await calendar.appleCaldav.updateEvent(target.eventUrl, { uid: target.uid, etag: target.etag, sequence: target.sequence, subject: newSubject, start: newStart, end: newEnd, notes: newNotes, url: routeUrl, location: String(p.location || p.destination || target.location || '').trim() });
      if (r && r.ok) { calendar.appleCaldav.clearCache(); return { ok: true, summary: `已修改 iCloud 日历：「${newSubject}」` }; }
      return { ok: false, summary: `修改 iCloud 日历失败：${(r && r.error) || '服务器拒绝'}` };
    }
    const title = String(p.title || '').trim();
    const startMs = Date.parse(String(p.start || '').replace(' ', 'T'));
    if (!title || !Number.isFinite(startMs)) return { ok: false, summary: '缺少标题或有效开始时间' };
    const start = new Date(startMs);
    const endMs = p.end ? Date.parse(String(p.end).replace(' ', 'T')) : (startMs + 3600000);
    const end = new Date(Number.isFinite(endMs) ? endMs : (startMs + 3600000));
    let routeUrl = '';
    if (p.origin && p.destination) {
      const rt = routePlanner.buildRouteUrl({ provider: hubConfig.mapProvider || 'google', origin: p.origin, destination: p.destination, time: start, timeMode: p.timeMode === 'depart' ? 'depart' : 'arrive', travelMode: 'transit' });
      if (rt && rt.ok && rt.url) routeUrl = rt.url;
    }
    const notes = [p.notes || '', routeUrl ? `🗺 路线：${routeUrl}` : '', '由 Mac mini 参谋写入'].filter(Boolean).join('\n');
    if (calendar.appleCaldav && typeof calendar.appleCaldav.canWrite === 'function' && calendar.appleCaldav.canWrite()) {
      const r = await calendar.appleCaldav.createEvent({ subject: title, start, end, notes, url: routeUrl });
      if (r && r.ok) return { ok: true, summary: `已写入 iCloud 日历：「${title}」` };
    }
    return { ok: false, summary: 'iCloud 日历未配置或写入失败' };
  }
  if (type === 'FISH_WATCH_MARKET') {
    const act = String(p.action || 'add').toLowerCase();
    if (act === 'add') { const r = await marketWatch.addSymbol(p.symbol, p.name || ''); return { ok: Boolean(r && r.ok), summary: `已加入自选 ${p.symbol}` }; }
    if (act === 'remove') { marketWatch.removeSymbol(p.symbol); return { ok: true, summary: `已移除自选 ${p.symbol}` }; }
    if (act === 'mute') { marketWatch.muteSymbolToday(p.symbol); return { ok: true, summary: `今日静音 ${p.symbol}` }; }
    if (act === 'unmute') { marketWatch.unmuteSymbolToday(p.symbol || 'ALL'); return { ok: true, summary: `取消静音 ${p.symbol || 'ALL'}` }; }
  }
  if (type === 'FISH_WATCH_PRICE') {
    const act = String(p.action || 'add').toLowerCase();
    if (act === 'remove') { const r = priceWatch.removeItem(p.url || p.query); return { ok: Boolean(r && r.ok), summary: '已移除商品盯梢' }; }
    const r = await priceWatch.addItem(p.url, { targetPrice: p.targetPrice });
    return { ok: Boolean(r && r.ok), summary: '已加入海外商品盯梢' };
  }
  if (type === 'FISH_PORTFOLIO') {
    const act = String(p.action || 'buy').toLowerCase();
    if (act === 'remove' || act === 'del') { const r = portfolioTracker.removeTrade(p.id || p.target || 'latest'); return { ok: Boolean(r && r.ok), summary: '已撤销交易记录' }; }
    const r = portfolioTracker.recordTrade({ side: act === 'sell' ? 'sell' : 'buy', symbol: p.symbol || p.name, name: p.name || '', price: p.price, qty: p.qty, unit: p.unit || '', note: p.note || '', source: 'agy-directive' });
    return r && r.ok ? { ok: true, summary: `已记录持仓 ${r.trade.name} ${r.trade.qty}${r.trade.unit}` } : { ok: false, summary: (r && r.error) || '持仓记录失败' };
  }
  if (type === 'FISH_GUARD') {
    const act = String(p.action || 'add').toLowerCase();
    if (act === 'remove' || act === 'del') { const r = profitGuard.removeRule(p.id || p.symbol); return { ok: Boolean(r && r.ok), summary: '已移除锁盈哨兵' }; }
    if (act === 'pause') { const r = profitGuard.pauseRule(p.id || p.symbol); return { ok: Boolean(r && r.ok), summary: '已暂停锁盈哨兵' }; }
    if (act === 'rearm') { const r = profitGuard.rearmRule(p.id || p.symbol); return { ok: Boolean(r && r.ok), summary: '已重新布防哨兵' }; }
    const r = profitGuard.addRule({ symbol: p.symbol || p.query, mode: p.mode === 'trailing' ? 'trailing' : 'fixed', metricType: p.metricType || 'pct', armValue: p.armValue, floorValue: p.floorValue, trailDrop: p.trailDrop });
    return r && r.ok ? { ok: true, summary: `已设锁盈哨兵：${r.rule.name}` } : { ok: false, summary: (r && r.error) || '设哨兵失败' };
  }
  if (type === 'FISH_PUSH') {
    pushNotify({ event: 'reminder', title: String(p.title || '参谋强提醒'), body: String(p.body || p.text || ''), priority: p.urgent ? 'urgent' : 'normal', barkCall: Boolean(p.urgent) });
    return { ok: true, summary: `已发送强提醒：「${p.title || '参谋提醒'}」` };
  }
  if (type === 'FISH_LEDGER') {
    const action = String(p.action || 'set_balance').toLowerCase();
    if (action === 'set_balance') {
      const r = expenseLedger.setBalance(p.bank || 'mufg', Number(p.amount), p.note || '参谋同步残高');
      return r.ok ? { ok: true, summary: `已同步更新 ${r.label} 残高为 ¥${r.balance.toLocaleString()}` } : { ok: false, summary: r.error || '更新残高失败' };
    }
    if (action === 'add_entry') {
      const r = expenseLedger.addEntry({ bank: p.bank || 'mufg', dir: Number(p.dir) >= 0 ? 1 : -1, amount: Number(p.amount), merchant: p.merchant || '参谋记账', at: p.at, source: 'agy-directive' });
      return r.ok ? { ok: true, summary: `已记账：${String(p.bank || 'mufg').toUpperCase()} ${Number(p.dir) >= 0 ? '+' : '-'}¥${Number(p.amount).toLocaleString()}` } : { ok: false, summary: r.error || '记账失败' };
    }
    return { ok: false, summary: `未知账本动作：${action}` };
  }
  if (type === 'FISH_CMD') {
    const cmdText = String(p.text || p.command || p.cmd || '').trim();
    if (!cmdText) return { ok: false, summary: 'FISH_CMD 缺少 text' };
    if (/^\/(?:agy(?:_[a-z]+)?|consult|work)(?:@\w+)?(?:\s|$)/i.test(cmdText)) {
      return { ok: false, summary: `FISH_CMD 已拦截递归/跨通道命令：${cmdText.slice(0, 32)}` };
    }
    if (/^\/restart(?:@\w+)?$/i.test(cmdText)) {
      return {
        ok: true,
        summary: `回复送达后等 ${hubConfig.petName} 说完语音再建回滚点热重启（约 9 秒后无缝回归）`,
        afterDeliver: () => {
          try { hubRollbackManager.createSnapshot({ reason: 'agy-bridge' }); } catch {}
          setTimeout(() => { process.exit(0); }, 9000);
        },
      };
    }
    const bridgeNotifier = (ctx && ctx.notifier) || mobileNotifier;
    const bridgeChatId = (ctx && ctx.chatId) || (bridgeNotifier && typeof bridgeNotifier.getTelegramChatId === 'function' ? bridgeNotifier.getTelegramChatId() : '');
    if (!bridgeNotifier || !bridgeChatId) return { ok: false, summary: 'FISH_CMD 缺少 Telegram 通道上下文' };
    const prevTarget = getHubTelegramTarget();
    try {
      setHubTelegramTarget('chat');
      await handleTelegramCommand({
        chatId: bridgeChatId,
        text: cmdText,
        caption: '',
        photo: null,
        document: null,
        attachments: null,
        voice: null,
        notifier: bridgeNotifier,
        _fromAgyBridge: true,
      });
      return { ok: true, summary: `已通过指挥桥交由${hubConfig.petName}执行：「${cmdText.slice(0, 48)}${cmdText.length > 48 ? '…' : ''}」` };
    } catch (e) {
      return { ok: false, summary: `指挥桥转交执行失败：${(e && e.message) || e}` };
    } finally {
      if (getHubTelegramTarget() !== prevTarget) setHubTelegramTarget(prevTarget);
    }
  }
  return { ok: false, summary: `不支持的指令：${type}` };
}

const deepSeekBalance = createDeepSeekBalance({
  configFile: path.join(USER_ACCOUNTS_DIR, 'deepseek-balance.json'),
  hostLabel: 'Mac mini 永续家庭中枢',
  log,
});

const jarvisModules = createJarvisModules({
  dataDir: DATA_DIR,
  printerCtrl,
  deepSeekBalance,
  log,
});

const qaGate = createQaGateService({
  stateFile: path.join(USER_ACCOUNTS_DIR, 'qa-gate-state.json'),
  log,
  auditWithAgy: (spec) => agyBridge.auditLocalWork(spec),
  notify: ({ text }) => {
    if (text && mobileNotifier && mobileNotifier.telegramReady()) {
      mobileNotifier.sendTelegramMessage(text, {
        replyMarkup: {
          inline_keyboard: [[
            { text: '🛡 查看门禁面板', callback_data: 'qa:status' },
            { text: '🧠 参谋状态', callback_data: 'agy:status' },
          ]],
        },
      }).catch(() => {});
    }
  },
});

const agyBridge = createAgyBridge({
  stateFile: path.join(DATA_DIR, 'agy-bridge.json'),
  hostLabel: 'Mac mini 永续家庭中枢',
  petName: hubConfig.petName,
  log,
  onDirective: async (dir, ctx) => await handleHubAgyDirective(dir, ctx),
  onTurnComplete: ({ replyText, directiveResults = [], durationSec = 0, hadExplicitSay = false, willRestart = false }) => {
    if (hadExplicitSay) return;
    const pet = hubConfig.petName || '大肥鱼';
    if (willRestart) {
      speakOnMacSpeaker(`听从哈基米指挥，${pet}建好回滚点啦，这就重启一下，马上回来！`).catch(() => {});
      return;
    }
    const okDirs = (Array.isArray(directiveResults) ? directiveResults : [])
      .filter((l) => String(l || '').startsWith('✅'))
      .map((l) => String(l).replace(/^✅\s*/, '').trim())
      .filter(Boolean);
    if (okDirs.length > 0) {
      const joined = okDirs.slice(0, 3).join('，').slice(0, 80);
      speakOnMacSpeaker(`收到哈基米指挥啦，已经帮主人办妥：${joined}`).catch(() => {});
      return;
    }
    if (Number(durationSec) >= 12) {
      const plainHead = String(replyText || '')
        .replace(/```[\s\S]*?```/g, ' ')
        .replace(/https?:\/\/\S+/g, ' ')
        .replace(/[*#_`>\[\]()]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 48);
      const line = plainHead
        ? `主人，哈基米刚才的事处理完啦，重点是：${plainHead}`
        : '主人，哈基米刚才那件事已经处理完啦，快回来看一眼吧';
      speakOnMacSpeaker(line).catch(() => {});
    }
  },
  getContextSnapshot: async () => {
    const parts = [];
    try {
      const dsLine = deepSeekBalance.formatCompactLine();
      if (dsLine) parts.push(dsLine);
    } catch {}
    try {
      if (typeof expenseLedger !== 'undefined' && expenseLedger) {
        parts.push('双银行账本快照：' + expenseLedger.formatCompactSnapshot());
      }
    } catch {}
    try {
      const up = reminderCenter.listUpcoming().slice(0, 6);
      if (up.length) parts.push('待触发提醒：\n' + up.map((r) => `- ${r.dateTimeText} ${r.label}`).join('\n'));
    } catch {}
    try {
      const mBrief = marketWatch.formatBriefText();
      if (mBrief) parts.push('自选行情：\n' + mBrief);
    } catch {}
    try {
      if (portfolioTracker && portfolioTracker.listTrades(1).length) {
        const rep = portfolioTracker.computeReport();
        const pText = portfolioTracker.formatSummaryText(rep, { compact: true });
        if (pText) parts.push('持仓与实时盈亏：\n' + pText);
      }
    } catch {}
    try {
      if (profitGuard && profitGuard.listRules().length) {
        const gText = profitGuard.formatListText({ compact: true });
        if (gText) parts.push('锁盈抛售哨兵：\n' + gText);
      }
    } catch {}
    try {
      const pBrief = priceWatch.formatBriefText();
      if (pBrief && !/暂无/.test(pBrief)) parts.push('海外商品盯梢：\n' + pBrief);
    } catch {}
    try {
      const gBrief = gameCalendar.formatBriefText();
      if (gBrief) parts.push('二游日历：\n' + gBrief.slice(0, 400));
    } catch {}
    try {
      if (smartHome.isConfigured()) {
        const dash = await smartHome.buildDashboard();
        if (dash && dash.text) parts.push('智能家居：\n' + dash.text.slice(0, 450));
      }
    } catch {}
    return parts.join('\n\n');
  },
});

// 4. 剪贴板跨端存储 + macOS pbcopy/pbpaste 联动
let clipboardStore = { text: '', updatedAt: 0, source: '' };

function writeLocalClipboard(text) {
  const val = String(text || '');
  clipboardStore = { text: val, updatedAt: Date.now(), source: 'hub' };
  if (process.platform === 'darwin') {
    try {
      const child = execFile('pbcopy');
      child.stdin.end(val, 'utf8');
    } catch {}
    try {
      const tmpClip = path.join(os.tmpdir(), 'fishpet-hub-clip.txt');
      fs.writeFileSync(tmpClip, val, 'utf8');
      const osaScript = `set the clipboard to (read POSIX file "${tmpClip.replace(/"/g, '\\"')}" as «class utf8»)`;
      execFile('osascript', ['-e', osaScript], { timeout: 3000 }, () => {});
    } catch {}
  }
  return clipboardStore;
}

function readLocalClipboard() {
  return new Promise((resolve) => {
    if (process.platform !== 'darwin') {
      resolve(clipboardStore.text || '');
      return;
    }
    execFile('pbpaste', { maxBuffer: 2 * 1024 * 1024 }, (err, stdout) => {
      if (!err && stdout) resolve(String(stdout));
      else resolve(clipboardStore.text || '');
    });
  });
}

// 5. Mac mini 电源与系统状态
const MAC_POWER_ACTIONS = {
  sleep: { label: '睡眠', tip: 'Mac mini 即将进入睡眠' },
  reboot: { label: '重启', tip: 'Mac mini 即将重启' },
  shutdown: { label: '关机', tip: 'Mac mini 即将关机' },
  lock: { label: '锁屏', tip: 'Mac mini 即将锁屏' },
};

function executeMacPowerAction(action) {
  if (process.platform !== 'darwin') {
    log('skip mac power action on non-darwin: ' + action);
    return false;
  }
  try {
    if (action === 'lock') execFile('pmset', ['displaysleepnow']);
    else if (action === 'sleep') execFile('pmset', ['sleepnow']);
    else if (action === 'reboot') execFile('osascript', ['-e', 'tell app "System Events" to restart']);
    else if (action === 'shutdown') execFile('osascript', ['-e', 'tell app "System Events" to shut down']);
    return true;
  } catch (e) {
    log('mac power action failed: ' + ((e && e.message) || e));
    return false;
  }
}

function derivePcLanPowerToken() {
  const botTok = String((mobileNotifier && mobileNotifier.config && mobileNotifier.config.telegram && mobileNotifier.config.telegram.botToken) || '').trim();
  if (!botTok) return '';
  return crypto.createHash('sha256').update('fishpet-lan-power:' + botTok).digest('hex');
}

async function fetchAllHaStatesQuick() {
  const haUrl = String((hubConfig.homeAssistant && hubConfig.homeAssistant.url) || '').replace(/\/+$/, '');
  const haTok = String((hubConfig.homeAssistant && hubConfig.homeAssistant.token) || '').trim();
  if (!haUrl || !haTok) return [];
  try {
    const r = await fetch(`${haUrl}/api/states`, {
      headers: { Authorization: 'Bearer ' + haTok },
      signal: AbortSignal.timeout(3500),
    });
    if (!r.ok) return [];
    const j = await r.json();
    return Array.isArray(j) ? j : [];
  } catch {
    return [];
  }
}

async function resolveWindowsPcIpByMac(target) {
  if (!target || !target.mac) return target && target.ip ? target.ip : '';
  const wantMac = String(target.mac).toLowerCase().replace(/-/g, ':').replace(/\b0([0-9a-f])\b/g, '$1');
  try {
    const out = await new Promise((resolve) => {
      execFile('arp', ['-a'], { timeout: 2500 }, (err, stdout) => resolve(err ? '' : String(stdout || '')));
    });
    for (const line of out.split(/\r?\n/)) {
      const m = line.match(/\((\d+\.\d+\.\d+\.\d+)\)\s+at\s+([0-9a-f:]+)/i);
      if (!m) continue;
      const normMac = m[2].toLowerCase().replace(/\b0([0-9a-f])\b/g, '$1');
      if (normMac === wantMac) {
        if (m[1] !== target.ip) {
          log(`resolved Windows PC IP via ARP (${target.mac}): ${target.ip} -> ${m[1]}`);
          target.ip = m[1];
          saveHubConfig();
        }
        return m[1];
      }
    }
  } catch {}
  return target.ip || '';
}

async function isWindowsPcOnlineQuick(targetArg) {
  const target = targetArg || (hubConfig.wolTargets && hubConfig.wolTargets[0]);
  if (!target || !target.ip) return false;
  const port = Number(target.powerPort || hubConfig.windowsLanBridgePort || 18791);
  const probe = async (ip) => {
    try {
      const r = await fetch(`http://${ip}:${port}/api/pc/health`, { signal: AbortSignal.timeout(2200) });
      return r.ok;
    } catch {
      return false;
    }
  };
  if (await probe(target.ip)) return true;
  const arpIp = await resolveWindowsPcIpByMac(target);
  if (arpIp && arpIp !== target.ip) return probe(arpIp);
  return false;
}

async function controlWindowsPc(action, targetArg) {
  const act = String(action || '').toLowerCase();
  if (!['sleep', 'shutdown', 'reboot', 'lock', 'display_off'].includes(act)) {
    return { ok: false, error: '不支持的电源动作：' + act };
  }
  const target = targetArg || (hubConfig.wolTargets && hubConfig.wolTargets[0]);
  if (!target || !target.ip) return { ok: false, error: '未配置台式机 IP（hub-config.json wolTargets）' };
  const port = Number(target.powerPort || 18791);
  const token = String(target.powerToken || derivePcLanPowerToken() || '');
  const labelMap = { sleep: '远程休眠', shutdown: '远程关机', reboot: '远程重启', lock: '远程锁屏', display_off: '三屏自动息屏' };

  const tryBridge = async (ip) => {
    const r = await fetch(`http://${ip}:${port}/api/pc/power`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + token,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ action: act }),
      signal: AbortSignal.timeout(5000),
    });
    const data = await r.json().catch(() => ({}));
    if (r.ok && data.ok) {
      return { ok: true, via: 'fishpet-lan-bridge', target, text: `✅ 已向 ${target.label || target.name}（${ip}）下发「${labelMap[act]}」（${data.tip || '马上执行'}）！` };
    }
    return null;
  };

  // 1. 首选局域网直连 Windows 大肥鱼电源桥（:18791，带 MAC ARP 动态漂移自愈）
  if (token) {
    try {
      const ok1 = await tryBridge(target.ip);
      if (ok1) return ok1;
    } catch {}
    const arpIp = await resolveWindowsPcIpByMac(target);
    if (arpIp && arpIp !== target.ip) {
      try {
        const ok2 = await tryBridge(arpIp);
        if (ok2) return ok2;
      } catch {}
    }
  }

  // 2. 备选 SSH（若 hub-config.json 的 wolTargets 配置了 sshUser）
  if (target.sshUser) {
    const remoteCmd = act === 'shutdown'
      ? 'shutdown /s /t 5'
      : act === 'reboot'
        ? 'shutdown /r /t 5'
        : act === 'display_off'
          ? 'powershell -NoProfile -Command "Add-Type -TypeDefinition \'using System; using System.Runtime.InteropServices; public class D { [DllImport(\\"user32.dll\\")] public static extern IntPtr SendMessageTimeout(IntPtr h, uint m, IntPtr w, IntPtr l, uint f, uint t, out IntPtr r); }\'; $r=[IntPtr]::Zero; [D]::SendMessageTimeout([IntPtr]0xFFFF,0x0112,[IntPtr]0xF170,[IntPtr]2,2,1000,[ref]$r)|Out-Null"'
          : 'powershell -NoProfile -Command "Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Application]::SetSuspendState(\'Suspend\', $false, $false)"';
    const sshRes = await new Promise((resolve) => {
      execFile('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=5', `${target.sshUser}@${target.ip}`, remoteCmd], { timeout: 10000 }, (err) => {
        resolve({ ok: !err, error: err ? err.message : '' });
      });
    });
    if (sshRes.ok) {
      return { ok: true, via: 'ssh', target, text: `✅ 已通过 SSH 向 ${target.label || target.name} 下发「${labelMap[act]}」！` };
    }
  }

  return {
    ok: false,
    error: `未能连上 ${target.label || target.name}（${target.ip}:${port}），请确认台式机在线且已启动新版大肥鱼。`,
  };
}

let lastOwnerInteractionAt = 0;

function markOwnerInteraction() {
  lastOwnerInteractionAt = Date.now();
}

async function checkMainModelActiveCombined(cachedPcAct = null, windowMs = 20 * 60 * 1000) {
  const now = Date.now();
  // 1) Mac mini local agy_bridge busy or recent chat
  try {
    if (typeof agyBridge !== 'undefined' && agyBridge) {
      if (typeof agyBridge.isBusy === 'function' && agyBridge.isBusy()) {
        return { active: true, reason: 'mac-agy-busy' };
      }
      if (typeof agyBridge.getState === 'function') {
        const st = agyBridge.getState();
        if (st && st.activeTurn && st.activeTurn.startedAt && (now - Number(st.activeTurn.startedAt)) < windowMs) {
          return { active: true, reason: 'mac-agy-active-turn' };
        }
      }
      if (typeof agyBridge.getChatLog === 'function') {
        const logs = agyBridge.getChatLog(1);
        const latest = Array.isArray(logs) && logs.length ? logs[logs.length - 1] : null;
        const ts = latest ? (Number(latest.at || latest.ts) || Date.parse(latest.time || '') || 0) : 0;
        if (ts > 0 && (now - ts) < windowMs) {
          return { active: true, reason: `mac-chat-${Math.round((now - ts) / 60000)}m-ago` };
        }
      }
    }
  } catch {}

  // 2) Recent owner interaction on Mac hub
  if (lastOwnerInteractionAt > 0 && (now - lastOwnerInteractionAt) < windowMs) {
    return { active: true, reason: `hub-owner-${Math.round((now - lastOwnerInteractionAt) / 60000)}m-ago` };
  }

  // 3) Windows PC agy_bridge (primary Antigravity host!) via /api/pc/activity
  try {
    const pcAct = cachedPcAct || await checkWindowsPcActivity().catch(() => null);
    if (pcAct && pcAct.ok) {
      if (pcAct.agyBusy) return { active: true, reason: 'pc-agy-busy' };
      if (pcAct.agyRecentActive) {
        const agoMin = pcAct.agyLastActiveAt ? Math.round((now - Number(pcAct.agyLastActiveAt)) / 60000) : 0;
        return { active: true, reason: `pc-agy-recent-${agoMin}m-ago` };
      }
    }
  } catch {}

  return { active: false, reason: 'idle' };
}

const phonePcGuard = createPhonePcGuard({
  stateFile: path.join(USER_ACCOUNTS_DIR, 'phone-away-pc-guard.json'),
  fetchHaStates: fetchAllHaStatesQuick,
  requestPhoneUpdate: async () => {
    try {
      const haUrl = String((hubConfig.homeAssistant && hubConfig.homeAssistant.url) || hubConfig.haUrl || 'http://127.0.0.1:8123').replace(/\/+$/, '');
      const haTok = String((hubConfig.homeAssistant && hubConfig.homeAssistant.token) || hubConfig.haToken || '');
      if (!haTok) return false;
      const r = await fetch(`${haUrl}/api/services/notify/mobile_app_yin_jie_noiphone`, {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + haTok, 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: 'request_location_update' }),
        signal: AbortSignal.timeout(6000),
      });
      return r.ok;
    } catch { return false; }
  },
  checkPcOnline: () => isWindowsPcOnlineQuick(),
  checkPcActivity: () => checkWindowsPcActivity(),
  checkMainModelActive: (pcAct) => checkMainModelActiveCombined(pcAct),
  controlPc: (act) => controlWindowsPc(act),
  notify: (payload) => pushNotify(payload),
  speakDeskNudge: async (text, opts = {}) => {
    // Desk bedtime nudge: only speaks to awake owner sitting in front of PC MR3!
    await speakOnMacSpeaker(text, { urgent: true, role: opts && opts.speaker === 'hakimi' ? 'advisor' : 'pet' }).catch(() => {});
  },
  speakBedGoodnight: async (text) => {
    // Soft goodnight whispered straight to bedside S5-SPEAKER once bed presence sensor captures owner in bed
    await speakOnMacSpeaker(text, { target: 'bedside', role: 'pet', bypassSleepQuiet: true, urgent: true, volume: 0.75 }).catch(() => {});
  },
  onUnderBedWakeUp: async ({ source, sleepInfo, entityId }) => {
    try {
      await triggerBedsideWakeBrief({ source: source || 'under-bed-sensor', sleepInfo, sendTelegramBrief: true });
      log(`under-bed-wake handled cleanly (entity=${entityId || ''})`);
    } catch (e) {
      log('under-bed-wake err: ' + ((e && e.message) || e));
    }
  },
  onGymAutoCheckin: async ({ gymId, zoneLabel, dwellMin }) => {
    try {
      const r = healthFitness.recordGymCheckin({
        gymId,
        note: `HA 电子围栏自动打卡（${zoneLabel} 停留 ${dwellMin} 分钟）`,
        source: 'ha-geofence',
      });
      log(`gym auto-checkin ok: gymId=${gymId} (${zoneLabel}) ok=${Boolean(r && r.ok)}`);
    } catch (e) {
      log('gym auto-checkin err: ' + ((e && e.message) || e));
    }
  },
  onZoneDepart: async ({ zoneId, zoneLabel, etaHomeMin, dwellMin, gymId }) => {
    try {
      const etaMs = Date.now() + Math.max(5, Number(etaHomeMin) || 20) * 60 * 1000;
      const etaClock = new Date(etaMs).toLocaleTimeString('zh-CN', { timeZone: 'Asia/Tokyo', hour12: false, hour: '2-digit', minute: '2-digit' });
      const lines = [`📍 已离开「${zoneLabel}」（停留约 ${dwellMin} 分钟），推算约 **${etaClock}**（${etaHomeMin} 分钟后）回到白井 401 室：`];

      // 1) Home arrival window weather & 15-min precipitation radar
      try {
        const hoursNeed = Math.max(4, Math.ceil((etaHomeMin + 90) / 60));
        const radar = await jpLifeGuard.fetchShortTermRainRadar(hoursNeed);
        if (radar && Array.isArray(radar.entries) && radar.entries.length) {
          const idxCenter = Math.min(radar.entries.length - 1, Math.max(0, Math.round(etaHomeMin / 15)));
          const winSlots = radar.entries.slice(Math.max(0, idxCenter - 1), Math.min(radar.entries.length, idxCenter + 3));
          const maxRain = Math.max(...winSlots.map((s) => Number(s.mm) || 0));
          const refSlot = radar.entries[idxCenter] || winSlots[0];
          const temp = refSlot && refSlot.temp != null ? `${Math.round(refSlot.temp)}°C` : '';
          const appTemp = refSlot && refSlot.feelsLike != null ? `体感 ${Math.round(refSlot.feelsLike)}°C` : '';
          const wind = refSlot && refSlot.wind != null ? `风速 ${(refSlot.wind / 3.6).toFixed(1)}m/s` : '';
          const rainHint = maxRain >= 0.2
            ? `☔ **抵达时段白井有雨（最高 ${maxRain.toFixed(1)} mm/h）**，记得备伞！`
            : '☀️ 抵达时段白井无雨，可放心步行回家。';
          lines.push(`• 天气：${rainHint}${temp ? `（${[temp, appTemp, wind].filter(Boolean).join(' · ')}）` : ''}`);
        }
      } catch {}

      // 2) Train status for school / Anytime Fitness (Shin-Kamagaya)
      if (zoneId === 'school' || zoneId === 'gym_1') {
        try {
          const delays = await jpLifeGuard.fetchKantoTrainDelays();
          const hit = (delays && Array.isArray(delays.watchedHit)) ? delays.watchedHit : [];
          const hokusoActive = delays && delays.hokuso && delays.hokuso.active;
          const microBad = (delays && Array.isArray(delays.odptLines) ? delays.odptLines : []).filter((l) => l && l.ok && l.maxDelayMin >= 5);
          if (hokusoActive || hit.length || microBad.length) {
            const parts = [];
            if (hokusoActive) parts.push(`北総鉄道：${String(delays.hokuso.message || '运行异常').slice(0, 60)}`);
            for (const x of hit) parts.push(`${x.name}（${x.status || '延误'}）`);
            for (const m of microBad) parts.push(`${m.name}微延误 +${m.maxDelayMin}分`);
            lines.push(`• 🚃 **电车延误预警**：${parts.join(' / ')}`);
          } else {
            lines.push('• 🚃 返程电车（北総線 / 都営新宿線 / 浅草線）：目前运行正常。');
          }
        } catch {}
      }

      // 3) Auto gym check-in cost recap
      if (gymId) {
        try {
          const gyms = healthFitness.listGymsWithStats();
          const g = gyms.find((x) => x.id === gymId);
          if (g && g.stats) {
            const costStr = g.stats.costPerVisitJpy ? ` · 本月单次折合 ¥${Math.round(g.stats.costPerVisitJpy).toLocaleString()}` : '';
            lines.push(`• 🏋️ 健身已自动打卡：本月第 **${g.stats.monthVisits || 1}** 次${costStr}，出汗回家注意保暖补水！`);
          }
        } catch {}
      }

      // 4) Pending / out-for-delivery parcels reminder
      try {
        const snap = mailParcel.getSnapshot();
        const activePkgs = (snap && Array.isArray(snap.parcels) ? snap.parcels : []).filter((p) => !p.done && p.status !== 'delivered');
        const outNow = activePkgs.filter((p) => p.status === 'out_for_delivery');
        if (outNow.length) {
          lines.push(`• 📦 今日派送中快递（${outNow.length}件）：${outNow.map((p) => String(p.itemName || p.trackingNo).slice(0, 24)).join(' / ')}，到楼下顺手看一眼信箱/门口。`);
        }
      } catch {}

      const buttons = [
        [
          { text: '🌧️ 看详细雨云雷达', callback_data: 'ha:jp:rain' },
          { text: '🚃 查电车实时', callback_data: 'ha:jp:train' },
        ],
        [
          { text: '🏠 智能家居/开空调', callback_data: 'ha:refresh' },
          { text: '🩺 看今日体征', callback_data: 'ha:health:status' },
        ],
      ];

      await pushNotify({
        event: 'reminder',
        title: `🏠 回家护航 · 预计 ${etaClock} 抵达白井`,
        body: lines.join('\n'),
        priority: 'normal',
        barkCall: false,
        replyMarkup: { inline_keyboard: buttons },
      });
    } catch (e) {
      log('zone depart notify err: ' + ((e && e.message) || e));
    }
  },
  log,
});

let pcAutoSleepTimer = null;
let pcAutoSleepDueAt = 0;

function cancelPcAutoSleep(reason = '') {
  if (!pcAutoSleepTimer) return false;
  clearTimeout(pcAutoSleepTimer);
  pcAutoSleepTimer = null;
  pcAutoSleepDueAt = 0;
  log('pc auto-sleep cancelled' + (reason ? ' (' + reason + ')' : ''));
  return true;
}

function formatSpeedKBps(kbps) {
  const v = Number(kbps) || 0;
  if (v >= 1024) return `${(v / 1024).toFixed(1)} MB/s`;
  return `${Math.round(v)} KB/s`;
}

async function checkWindowsPcActivity(targetArg) {
  const target = targetArg || (hubConfig.wolTargets && hubConfig.wolTargets[0]);
  if (!target || !target.ip) return { ok: false, error: 'no-target' };
  const port = Number(target.powerPort || 18791);
  const token = String(target.powerToken || derivePcLanPowerToken() || '');
  if (!token) return { ok: false, error: 'no-token' };
  try {
    const r = await fetch(`http://${target.ip}:${port}/api/pc/activity`, {
      headers: { Authorization: 'Bearer ' + token },
      signal: AbortSignal.timeout(4500),
    });
    const data = await r.json().catch(() => ({}));
    if (r.ok && data.ok) return data;
    return { ok: false, error: data.error || `http-${r.status}` };
  } catch (e) {
    return { ok: false, error: (e && e.message) || 'unreachable' };
  }
}

function schedulePcAutoSleep(delayMin = 20) {
  cancelPcAutoSleep('reschedule');
  const ms = Math.max(1, Number(delayMin) || 20) * 60 * 1000;
  pcAutoSleepDueAt = Date.now() + ms;
  log(`pc auto-sleep scheduled in ${delayMin} min`);
  pcAutoSleepTimer = setTimeout(async () => {
    pcAutoSleepTimer = null;
    pcAutoSleepDueAt = 0;
    try {
      // 保险 1：核验 Tapo #2 实时功耗（已关机 <15W 或 高负载 >180W 不休眠）
      const pwr = await smartHome.buildPowerCostReport(31).catch(() => null);
      const pcDev = pwr && Array.isArray(pwr.devices) ? pwr.devices.find((d) => /pc|台式/i.test(String(d.key || d.label || ''))) : null;
      if (pcDev && Number.isFinite(Number(pcDev.watts))) {
        const w = Number(pcDev.watts);
        if (w < 15) {
          log(`pc auto-sleep skipped: already off (${w}W)`);
          return;
        }
        if (w > 180) {
          log(`pc auto-sleep skipped: active high load (${w}W)`);
          return;
        }
      }
      // 保险 2：核验 Windows 实时网络流量、键鼠活跃度与主模型对话状态（正在和主模型对话 / 键鼠活跃 / 下载中绝不休眠！）
      const netAct = await checkWindowsPcActivity().catch(() => null);
      const mmAct = await checkMainModelActiveCombined(netAct).catch(() => ({ active: false }));
      if (mmAct && mmAct.active) {
        log(`pc auto-sleep aborted: owner actively chatting with main model (${mmAct.reason})`);
        return;
      }
      if (netAct && netAct.ok && netAct.pcUserActive) {
        log(`pc auto-sleep aborted: PC keyboard/mouse active (idle=${netAct.idleSeconds}s)`);
        return;
      }
      if (netAct && netAct.ok && netAct.busyDownloading) {
        log(`pc auto-sleep aborted: downloading (${formatSpeedKBps(netAct.downKBps)} down / ${formatSpeedKBps(netAct.upKBps)} up)`);
        pushNotify({
          event: 'reminder',
          title: '⬇️ 检测到下载流量 · 已暂缓自动休眠',
          body: `ASUS 台式机当前网络活跃（下行 ${formatSpeedKBps(netAct.downKBps)} / 上行 ${formatSpeedKBps(netAct.upKBps)}），已跳过本次自动休眠，等下完后再观察～`,
          priority: 'quiet',
          barkCall: false,
        });
        return;
      }
      const r = await controlWindowsPc('sleep');
      pushNotify({
        event: 'reminder',
        title: r.ok ? '🌙 台式机已自动远程休眠' : '⚠️ 台式机自动休眠未送达',
        body: r.ok
          ? '20 分钟未收到 Telegram/语音回应且无下载流量，已自动帮 ASUS 台式机进入休眠省电（需要时发 /wol 一键唤醒）～'
          : `20 分钟未收到回应，尝试自动休眠失败：${r.error}`,
        priority: 'quiet',
        barkCall: false,
      });
    } catch (err) {
      log('pc auto-sleep exec err: ' + ((err && err.message) || err));
    }
  }, ms);
  if (pcAutoSleepTimer.unref) pcAutoSleepTimer.unref();
}

function buildScreenMarkup() {
  return {
    inline_keyboard: [
      [
        { text: '🖥️ 截 Mac mini', callback_data: 'ha:screen:mac' },
        { text: '🪟 截 Win11 虚拟机', callback_data: 'ha:screen:vm' },
      ],
      [
        { text: '💻 截台式机', callback_data: 'ha:screen:pc' },
        { text: '📸 三端连拍', callback_data: 'ha:screen:all' },
      ],
    ],
  };
}

function resolveUtmVmIpForScreen() {
  try {
    const txt = fs.readFileSync('/var/db/dhcpd_leases', 'utf8');
    const blocks = txt.split(/\{/).slice(1);
    for (const b of blocks) {
      const m = b.match(/ip_address=([0-9.]+)/);
      if (m && m[1].startsWith('192.168.64.')) return m[1];
    }
  } catch {}
  return '192.168.64.2';
}

async function captureScreenTarget(target = 'mac') {
  const t = String(target || 'mac').toLowerCase();
  if (t === 'mac') {
    const outFile = `/tmp/hub-screen-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.jpg`;
    try {
      await new Promise((resolve, reject) => {
        execFile('/usr/sbin/screencapture', ['-x', '-t', 'jpg', outFile], { timeout: 8000 }, (err, _so, se) => {
          if (err) reject(new Error(String(se || err.message || 'screencapture-failed').trim()));
          else resolve();
        });
      });
      if (!fs.existsSync(outFile) || fs.statSync(outFile).size < 200) {
        throw new Error('macOS 屏幕录制权限未授权（请在 Mac mini 系统设置 → プライバシーとセキュリティ → 画面収録とシステムオーディオ録音 中开启 node 或终端权限）');
      }
      await new Promise((resolve) => {
        execFile('/usr/bin/sips', ['-Z', '1600', outFile], { timeout: 6000 }, () => resolve());
      });
      const buf = fs.readFileSync(outFile);
      return { ok: true, buffer: buf, label: '🖥️ Mac mini 当前桌面' };
    } catch (err) {
      const raw = String((err && err.message) || err || 'unknown');
      const hint = /could not create image|not permitted|permission/i.test(raw)
        ? 'Mac mini 尚未授予屏幕录制权限：请在 Mac mini「システム設定 → プライバシーとセキュリティ → 画面収録とシステムオーディオ録音」里把 node（/Users/jtomball/.local/bin/node）打开开关后即刻可用'
        : raw;
      return { ok: false, error: hint };
    } finally {
      try { if (fs.existsSync(outFile)) fs.unlinkSync(outFile); } catch {}
    }
  }
  if (t === 'vm') {
    const outFile = `/tmp/hub-vm-screen-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.jpg`;
    try {
      const jxa = "ObjC.import('CoreGraphics');ObjC.import('Foundation');var raw=$.CGWindowListCopyWindowInfo($.kCGWindowListOptionAll,$.kCGNullWindowID);var list=ObjC.deepUnwrap(ObjC.castRefToObject(raw));var hits=list.filter(function(w){var b=w.kCGWindowBounds||{};return String(w.kCGWindowOwnerName||'')==='UTM'&&Number(w.kCGWindowLayer)===0&&(b.Width||0)>=600&&(b.Height||0)>=400;}).sort(function(a,b){var ba=a.kCGWindowBounds||{},bb=b.kCGWindowBounds||{};return ((bb.Width||0)*(bb.Height||0))-((ba.Width||0)*(ba.Height||0));});hits.length?String(hits[0].kCGWindowNumber):'';";
      const wid = await new Promise((resolve, reject) => {
        execFile('/usr/bin/osascript', ['-l', 'JavaScript', '-e', jxa], { timeout: 5000 }, (err, so, se) => {
          if (err) reject(new Error(String(se || err.message || 'jxa-failed').trim()));
          else resolve(String(so || '').trim());
        });
      });
      if (!wid || !/^\d+$/.test(wid)) {
        return { ok: false, error: '未检测到正在运行的 UTM Win11 虚拟机窗口（请确认 UTM 虚拟机窗口已打开）' };
      }
      await new Promise((resolve, reject) => {
        execFile('/usr/sbin/screencapture', ['-x', '-o', '-l', wid, '-t', 'jpg', outFile], { timeout: 8000 }, (err, _so, se) => {
          if (err) reject(new Error(String(se || err.message || 'screencapture-vm-failed').trim()));
          else resolve();
        });
      });
      if (!fs.existsSync(outFile) || fs.statSync(outFile).size < 200) {
        throw new Error('could not create image from display');
      }
      await new Promise((resolve) => {
        execFile('/usr/bin/sips', ['-Z', '1600', outFile], { timeout: 6000 }, () => resolve());
      });
      const buf = fs.readFileSync(outFile);
      return { ok: true, buffer: buf, label: `🪟 Win11 虚拟机桌面（UTM #${wid}）` };
    } catch (err) {
      const raw = String((err && err.message) || err || 'unknown');
      const hint = /could not create image|not permitted|permission/i.test(raw)
        ? 'Mac mini 尚未授予屏幕录制权限：请在 Mac mini「システム設定 → プライバシーとセキュリティ → 画面収録とシステムオーディオ録音」里把 node（/Users/jtomball/.local/bin/node）打开开关后，Mac mini 与 Win11 虚拟机截屏将同时可用'
        : raw;
      return { ok: false, error: hint };
    } finally {
      try { if (fs.existsSync(outFile)) fs.unlinkSync(outFile); } catch {}
    }
  }
  if (t === 'pc') {
    const pcTarget = hubConfig.wolTargets && hubConfig.wolTargets[0];
    if (!pcTarget || !pcTarget.ip) return { ok: false, error: '未配置 Windows 台式机 IP' };
    const token = deriveLanPowerToken();
    const port = Number(pcTarget.powerPort || hubConfig.windowsLanBridgePort || 18791);
    try {
      const r = await fetch(`http://${pcTarget.ip}:${port}/api/pc/screen`, {
        headers: token ? { Authorization: 'Bearer ' + token } : {},
        signal: AbortSignal.timeout(9000),
      });
      const ct = String(r.headers.get('content-type') || '');
      if (!r.ok || !ct.includes('image/')) {
        const j = await r.json().catch(() => ({}));
        return { ok: false, error: (j && j.error) || `台式机截屏失败（HTTP ${r.status}）` };
      }
      const buf = Buffer.from(await r.arrayBuffer());
      return { ok: true, buffer: buf, label: `💻 台式机当前桌面（${pcTarget.ip}）` };
    } catch {
      return { ok: false, error: `台式机 ${pcTarget.ip} 当前离线/休眠中，无法截屏` };
    }
  }
  return { ok: false, error: '未知截屏目标：' + t };
}

function buildPcPowerMarkup() {
  return {
    inline_keyboard: [
      [
        { text: '⚡ 远程开机 (/wol)', callback_data: 'ha:pc:wol' },
        { text: '📸 截屏看桌面', callback_data: 'ha:screen:pc' },
      ],
      [
        { text: '🌑 三屏息屏', callback_data: 'ha:pc:display_off' },
        { text: '😴 远程休眠', callback_data: 'ha:pc:sleep' },
      ],
      [
        { text: '⏻ 远程关机', callback_data: 'ha:pc:shutdown' },
        { text: '⚡ 查6路插座功耗', callback_data: 'ha:jp:power' },
      ],
    ],
  };
}

async function formatMacHubStatus() {
  const load = os.loadavg().map((n) => n.toFixed(2)).join(' / ');
  const totalGb = (os.totalmem() / 1073741824).toFixed(1);
  const freeGb = (os.freemem() / 1073741824).toFixed(1);
  const upH = (os.uptime() / 3600).toFixed(1);
  const memMb = Math.round(process.memoryUsage().rss / 1048576);
  const lines = [
    `🍎 Mac mini 大肥鱼中枢在线（${os.hostname()}）`,
    `• 运行时长：${upH} 小时 · 负载：${load}`,
    `• 系统内存：空闲 ${freeGb} / ${totalGb} GB · 中枢占用：${memMb} MB`,
    `• 智能家居 HA：${smartHome.isConfigured() ? '已配置' : '未配置'}`,
  ];
  for (const t of hubConfig.wolTargets) {
    const up = await wol.probeHostOnline(t.ip, { timeoutMs: 1200 }).catch(() => false);
    lines.push(`• ${t.label || t.name}（${t.ip}）：${up ? '🟢 在线' : '⚪ 离线（可发 /wol 唤醒）'}`);
  }
  return lines.join('\n');
}

// 6. 业务服务初始化：备份箱 / MEGA / 提醒 / 行情 / 海外商品 / 二游日历
const backupVault = createBackupVault({ rootDir: BACKUP_VAULT_DIR, log });
const hubRollbackManager = createRollbackManager({
  rollbackRoot: path.join(DATA_DIR, 'rollbacks'),
  sourceDirs: [
    { key: 'app', dir: APP_DIR },
    { key: 'mac-hub', dir: __dirname },
  ],
  maxSnapshots: 3,
  log,
});
setTimeout(() => {
  try { hubRollbackManager.markCurrentBootHealthy(); } catch {}
}, 8000);
const megaBackup = createMegaBackupClient({
  configFile: path.join(USER_ACCOUNTS_DIR, 'mega-vault.json'),
  log,
});

let mobileNotifier = null;
let lastPcBridgeRelaySig = '';
let lastPcBridgeRelayAt = 0;
function pushNotify(payload) {
  if (!mobileNotifier) return;
  mobileNotifier.notify(payload).catch((e) => log('notify err: ' + ((e && e.message) || e)));
  // Message bridge to Windows desktop pet (when PC is online & not sleeping/quiet)
  try {
    if (payload && payload.skipPcBridge !== true && payload.priority !== 'quiet') {
      const sleeping = typeof phonePcGuard !== 'undefined' && phonePcGuard && phonePcGuard.isQuietSleeping();
      if (!sleeping) {
        const title = String(payload.title || '').trim();
        const body = String(payload.body || '').trim();
        const sig = `${title.slice(0, 40)}|${body.slice(0, 60)}`;
        const now = Date.now();
        if (sig && (sig !== lastPcBridgeRelaySig || now - lastPcBridgeRelayAt > 8000)) {
          lastPcBridgeRelaySig = sig;
          lastPcBridgeRelayAt = now;
          proxyPcEndpoint('/api/pc/notify', 'POST', {
            event: payload.event || 'general',
            title,
            body: body.slice(0, 320),
          }, 2200).catch(() => {});
        }
      }
    }
  } catch {}
}

async function proxyPcEndpoint(pathname, method = 'GET', bodyObj = null, timeoutMs = 4500) {
  const target = hubConfig.wolTargets && hubConfig.wolTargets[0];
  if (!target || !target.ip) return { ok: false, error: 'no-pc-target' };
  const port = Number(target.powerPort || hubConfig.windowsLanBridgePort || 18791);
  const token = String(target.powerToken || derivePcLanPowerToken() || '');
  if (!token) return { ok: false, error: 'no-token' };
  const callOnce = async (ip) => {
    const r = await fetch(`http://${ip}:${port}${pathname}`, {
      method,
      headers: {
        Authorization: 'Bearer ' + token,
        ...(bodyObj ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(bodyObj ? { body: JSON.stringify(bodyObj) } : {}),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const parsed = await r.json().catch(() => ({ ok: false, error: `http-${r.status}` }));
    return { ...parsed, _httpStatus: r.status };
  };
  try {
    const res = await callOnce(target.ip);
    if (res && (res.ok || res._httpStatus === 200 || res._httpStatus === 409 || res._httpStatus === 400)) return res;
  } catch {}
  const arpIp = await resolveWindowsPcIpByMac(target);
  if (arpIp && arpIp !== target.ip) {
    try {
      return await callOnce(arpIp);
    } catch {}
  }
  return { ok: false, error: 'pc-offline' };
}

const syncDiffGuard = createSyncDiffGuard({
  appDir: APP_DIR,
  dataDir: DATA_DIR,
  stateFile: path.join(USER_ACCOUNTS_DIR, 'sync-diff-state.json'),
  intervalMs: 3 * 60 * 60 * 1000,
  autoSync: true,
  fetchPcManifest: () => proxyPcEndpoint('/api/pc/sync-manifest', 'GET', null, 3500),
  pullPcModuleFile: (fn) => proxyPcEndpoint('/api/pc/sync-file?name=' + encodeURIComponent(fn), 'GET', null, 8000),
  pushPcModuleFile: (fn, content, mtimeMs) => proxyPcEndpoint('/api/pc/sync-file', 'POST', { name: fn, content, mtimeMs }, 8000),
  pullPcDataFile: (key) => proxyPcEndpoint('/api/pc/sync-data?key=' + encodeURIComponent(key), 'GET', null, 10000),
  pushPcDataFile: (key, data) => proxyPcEndpoint('/api/pc/sync-data', 'POST', { key, data }, 12000),
  onAutoSynced: async ({ autoSynced, macUpdated, pcUpdated, remainingDiffCount }) => {
    if (!Array.isArray(autoSynced) || !autoSynced.length) return;
    const summaryLines = autoSynced.map((x, i) => `${i + 1}. \`${x.file}\`（${x.direction} · ${x.reason} · ${x.fromSha}→${x.toSha}）`).join('\n');
    if (mobileNotifier && mobileNotifier.telegramReady() && remainingDiffCount === 0) {
      await mobileNotifier.sendTelegramMessage(
        `🔄 **双端巡检已自动择新对齐（0 残余差异）**\n\n${summaryLines}\n\n• 已通过 V8 语法校验与防截断门禁${macUpdated ? '，Mac 中枢 3 秒后自动热重启加载新版' : ''}`,
        { silent: true }
      );
    }
    if (macUpdated) {
      setTimeout(() => {
        try {
          const uid = typeof process.getuid === 'function' ? process.getuid() : '';
          if (uid !== '') spawn('launchctl', ['kickstart', '-k', `gui/${uid}/com.fishpet.hub`], { detached: true, stdio: 'ignore' }).unref();
        } catch {}
      }, 3000).unref?.();
    }
  },
  notifyDrift: async (res) => {
    const report = syncDiffGuard.formatReport(res);
    if (mobileNotifier && mobileNotifier.telegramReady()) {
      await mobileNotifier.sendTelegramMessage(report, {
        replyMarkup: { inline_keyboard: [[{ text: '🔄 重新比对并自动同步', callback_data: 'syncdiff:run' }]] },
      });
    }
  },
  log,
});

const reminderCenter = createReminderCenter({
  storageFile: path.join(DATA_DIR, 'pet-reminders.json'),
  log,
  readCalendarDay: (d) => calendar.readDay(d),
  calendarLeadMinutes: 10,
  onFire: async (item) => {
    const hm = formatHm(item.at);
    const msg = item.missed
      ? `刚才错过了 ${hm} 的提醒：「${item.label}」，记得处理一下哦～`
      : `「${item.label}」时间到啦，现在 ${hm} 了。`;
    const isWakeAlarm = /(?:起床|闹钟|叫醒|叫我起|醒来|床头|早安|起床提醒)/i.test(String(item.label || ''));
    const isSleeping = Boolean(typeof phonePcGuard !== 'undefined' && phonePcGuard && phonePcGuard.isQuietSleeping());
    const speakOpts = (isWakeAlarm || (isSleeping && item.urgent))
      ? { target: 'bedside', urgent: true, bypassSleepQuiet: true }
      : { urgent: item.urgent === true };
    const spoken = await speakOnMacSpeaker(msg, speakOpts);
    pushNotify({
      event: 'reminder',
      title: isWakeAlarm ? '大肥鱼 · 床头叫醒闹钟' : (item.urgent ? '大肥鱼 · 重要提醒' : '大肥鱼 · 定时提醒'),
      body: msg,
      priority: 'reminder',
      barkCall: item.urgent === true || isWakeAlarm,
      audioBytes: spoken && spoken.audio ? spoken.audio : null,
      audioMime: spoken && spoken.mime ? spoken.mime : 'audio/mpeg',
      replyMarkup: {
        inline_keyboard: [[
          { text: '✅ 知道了', callback_data: 'rem:ack:' + item.id },
          { text: '⏰ 10分钟后', callback_data: 'rem:snooze:' + item.id + ':10' },
          { text: '⏰ 30分钟后', callback_data: 'rem:snooze:' + item.id + ':30' },
        ]],
      },
    });
  },
  onFollowup: async (item) => {
    const isWakeAlarm = /(?:起床|闹钟|叫醒|叫我起|醒来|床头|早安|起床提醒)/i.test(String(item.label || ''));
    if (isWakeAlarm) {
      speakOnMacSpeaker(`再喊你一次啦！${item.label}，快睁眼起床啦，别再赖床咯！`, { target: 'bedside', role: 'advisor', urgent: true, bypassSleepQuiet: true }).catch(() => {});
    }
    pushNotify({
      event: 'reminder',
      title: '大肥鱼 · 二次追催',
      body: `再轻轻催你一次～「${item.label}」还没点确认哦！`,
      priority: 'urgent',
      barkCall: true,
      replyMarkup: {
        inline_keyboard: [[
          { text: '✅ 知道了', callback_data: 'rem:ack:' + item.id },
          { text: '⏰ 10分钟后', callback_data: 'rem:snooze:' + item.id + ':10' },
        ]],
      },
    });
  },
  onCalendarDue: async (ev) => {
    const msg = ev.minsLeft > 0
      ? `还有 ${ev.minsLeft} 分钟（${ev.timeText}）有日程：「${ev.label}」，提前准备一下哦～`
      : `日程「${ev.label}」到点了（${ev.timeText}）！`;
    speakOnMacSpeaker(msg).catch(() => {});
    pushNotify({ event: 'reminder', title: '大肥鱼 · 日程即将开始', body: msg, priority: 'reminder', barkCall: ev.urgent === true });
  },
});

const marketWatch = createMarketWatchService({
  storageFile: path.join(USER_ACCOUNTS_DIR, 'market-watch.json'),
  log,
  onUpdate: (snap) => {
    try {
      if (profitGuard) profitGuard.evaluateFromMarketSnapshot(snap);
    } catch (e) {
      log('profit-guard eval err: ' + ((e && e.message) || e));
    }
  },
  onAlert: (alert) => {
    const isBell = alert.kind === 'session_open' || alert.kind === 'session_close';
    const buttons = isBell
      ? [[{ text: '🔄 刷新全部行情', callback_data: 'mkt:refresh:ALL' }]]
      : [[
          { text: '🔄 刷新最新价', callback_data: 'mkt:refresh:' + alert.symbol },
          { text: '🔕 今日静音', callback_data: 'mkt:mute:' + alert.symbol },
        ]];
    pushNotify({
      event: 'marketAlert',
      title: alert.pushTitle,
      body: alert.pushBody,
      priority: alert.severe ? 'urgent' : 'normal',
      barkCall: false,
      replyMarkup: { inline_keyboard: buttons },
    });
  },
});

const portfolioTracker = createPortfolioTracker({
  storageFile: path.join(USER_ACCOUNTS_DIR, 'portfolio.json'),
  marketWatch,
  log,
});

async function dispatchHubProfitGuardSellAlert(ev) {
  if (!ev || !ev.rule) return;
  const rule = ev.rule;
  let spokenLine = ev.voiceFact || `${rule.name} 触发锁盈抛售警报，请立即查看！`;
  try {
    const polished = await aiService.complete({
      systemPrompt: '你是家庭智能助手「大肥鱼」（活泼傲娇又贴心的小蓝鱼）。把锁盈抛售警报改写成 90 字以内自然中文口语播报，保留真实标的、价格与回报，不要 Markdown。',
      prompt: spokenLine,
      timeoutMs: 10000,
      maxTokens: 180,
      temperature: 0.65,
    });
    if (polished && polished.ok && polished.text && polished.text.trim()) spokenLine = polished.text.trim();
  } catch {}
  speakOnMacSpeaker(spokenLine).catch(() => {});
  const tgRows = ev.isTest
    ? [[{ text: '🛡 查看全部哨兵', callback_data: 'grd:refresh' }]]
    : [
        [{ text: '✅ 我已按现价卖出（自动记账）', callback_data: 'grd:sold:' + rule.id }],
        [
          { text: '🔄 重新布防', callback_data: 'grd:rearm:' + rule.id },
          { text: '🔕 今日静默', callback_data: 'grd:mute:' + rule.id },
          { text: '🗑 移除', callback_data: 'grd:del:' + rule.id },
        ],
      ];
  pushNotify({
    event: 'marketAlert',
    title: ev.title,
    body: ev.body,
    priority: 'urgent',
    barkCall: !ev.isTest,
    replyMarkup: { inline_keyboard: tgRows },
  });
}

const profitGuard = createProfitGuardService({
  storageFile: path.join(USER_ACCOUNTS_DIR, 'profit-guards.json'),
  marketWatch,
  portfolioTracker,
  log,
  onArmed: (ev) => {
    speakOnMacSpeaker(ev.chatLine).catch(() => {});
    pushNotify({
      event: 'marketAlert',
      title: ev.title,
      body: ev.body,
      priority: 'normal',
      barkCall: false,
      replyMarkup: {
        inline_keyboard: [[
          { text: '🛡 查看全部哨兵', callback_data: 'grd:refresh' },
          { text: '🔕 今日静默', callback_data: 'grd:mute:' + ev.rule.id },
        ]],
      },
    });
  },
  onSellAlert: (ev) => {
    dispatchHubProfitGuardSellAlert(ev).catch((e) => log('hub profit-guard alert err: ' + ((e && e.message) || e)));
  },
});

const kabuGateway = createKabuGateway({
  storageFile: path.join(USER_ACCOUNTS_DIR, 'kabu-gateway.json'),
  secretDir: DATA_DIR,
  log,
});
const kabuAdvisor = createKabuAdvisor({
  storageFile: path.join(USER_ACCOUNTS_DIR, 'kabu-advisor.json'),
  kabuGateway,
  log,
  onAdvice: async (card) => {
    try {
      if (mobileNotifier && mobileNotifier.telegramReady()) {
        await mobileNotifier.sendTelegramMessage(kabuAdvisor.formatAdviceTelegramText(card), {
          replyMarkup: kabuAdvisor.buildAdviceTelegramMarkup(card),
        });
      }
    } catch (e) {
      log('kabu-advisor notify err: ' + ((e && e.message) || e));
    }
  },
});
kabuAdvisor.start();

function isMacKabuPrimary() {
  return Boolean(kabuGateway && kabuGateway.config && (kabuGateway.config.vmHost || kabuGateway.config.vmMac || kabuGateway.config.remoteBaseUrl));
}

const marketRitual = createMarketRitualService({
  storageFile: path.join(USER_ACCOUNTS_DIR, 'market-ritual.json'),
  marketWatch,
  portfolioTracker,
  profitGuard,
  kabuGateway,
  aiService,
  log,
  onDeliver: async (item) => {
    pushNotify({
      event: 'marketAlert',
      title: item.title,
      body: item.text,
      priority: 'normal',
      barkCall: false,
      replyMarkup: item.replyMarkup,
    });
  },
});

const priceWatch = createPriceWatch({
  dataFile: path.join(USER_ACCOUNTS_DIR, 'price-watch.json'),
  BrowserWindow: null, // 无头模式走 Layer 1 HTTP（0 常驻内存）
  log,
  onAlert: (alert) => {
    pushNotify({
      event: 'priceWatch',
      title: alert.pushTitle,
      body: alert.pushBody,
      priority: alert.severe ? 'urgent' : 'normal',
      barkCall: false,
      replyMarkup: {
        inline_keyboard: [
          [{ text: '🔗 打开商品页', url: alert.url }],
          [
            { text: '🔄 立即复查', callback_data: 'pw:refresh:' + (alert.item && alert.item.id ? alert.item.id : 'ALL') },
            { text: '🛑 停止盯梢', callback_data: 'pw:remove:' + (alert.item && alert.item.id ? alert.item.id : '') },
          ],
        ],
      },
    });
  },
});

const gameCalendar = createGameCalendarService({
  userDataDir: USER_ACCOUNTS_DIR,
  log: (l) => log('game-cal ' + l),
  polishVoiceText: async (rawText) => {
    const res = await aiService.complete({
      systemPrompt: '你是家庭智能助手「大肥鱼」（活泼傲娇又贴心的小蓝鱼）。把二游日程事实改写成 200 字以内自然中文口语播报，保留全部准确日期游戏名与区服，不编造、无 Markdown。',
      prompt: rawText,
      timeoutMs: 12000,
      maxTokens: 320,
      temperature: 0.65,
    });
    return (res && res.ok && res.text) ? res.text : '';
  },
  onVoiceAlert: (payload) => {
    if (!payload || !payload.text) return;
    if (payload.auto === true) {
      speakOnMacSpeaker(payload.text).catch(() => {});
      pushNotify({
        event: 'gameCalendar',
        title: '🎮 二游更新日历提醒',
        body: payload.text,
        priority: 'normal',
        barkCall: false,
        replyMarkup: { inline_keyboard: [[{ text: '🎮 查看近 14 天二游日历', callback_data: 'gc:refresh' }]] },
      });
    }
  },
});

const gameDailyTracker = createGameDailyTracker({
  stateFile: path.join(USER_ACCOUNTS_DIR, 'game-daily-tracker.json'),
  gameCalendarConfigFile: path.join(USER_ACCOUNTS_DIR, 'game-calendar-config.json'),
  gameCalendarService: gameCalendar,
  log: (l) => log('game-daily ' + l),
});

const fishPersonaCard = createPersonaCardLoader({
  cardId: 'dafeiyu',
  dataDir: DATA_DIR,
  log,
});

// 7. 扩展 Telegram 指令引擎 + 双银行记账 + 对话记忆
const expenseLedger = createExpenseLedger({
  dataFile: path.join(USER_ACCOUNTS_DIR, 'expense-ledger.json'),
  log,
});
const mailParcel = createMailParcelManager({
  dataFile: path.join(USER_ACCOUNTS_DIR, 'mail-parcel.json'),
  photoDir: path.join(USER_ACCOUNTS_DIR, 'parcel-photos'),
  aiService,
  log,
  onBankEmail: (msg) => {
    try { expenseLedger.ingestEmailMessage(msg); } catch {}
  },
  onAlert: async (alert) => {
    try {
      if (alert.speak && alert.voiceRaw) {
        speakOnMacSpeaker(alert.voiceRaw).catch(() => {});
      }
      if (alert.pushTitle && alert.pushBody) {
        const pId = alert.parcel && alert.parcel.id ? alert.parcel.id : '';
        const rows = [];
        if (pId) {
          rows.push([
            { text: '🔄 刷物流', callback_data: 'pkg:refresh:' + pId },
            { text: '✅ 标已签收', callback_data: 'pkg:done:' + pId },
          ]);
        }
        rows.push([{ text: '📦 全部快递', callback_data: 'pkg:list' }, { text: '✉️ 整理邮箱', callback_data: 'mp:clean' }]);
        if (alert.photoPath && fs.existsSync(alert.photoPath)) {
          try {
            await mobileNotifier.sendTelegramPhoto(fs.readFileSync(alert.photoPath), `${alert.pushTitle}\n${alert.pushBody}`, {
              replyMarkup: { inline_keyboard: rows },
            });
            return;
          } catch {}
        }
        await pushNotify({
          event: 'mailParcel',
          title: alert.pushTitle,
          body: alert.pushBody,
          priority: alert.kind === 'parcel_delivered' ? 'urgent' : (alert.silent ? 'quiet' : 'normal'),
          skipPcBridge: Boolean(alert.skipPcBridge || alert.kind === 'scheduled_mail_digest'),
          barkCall: false,
          replyMarkup: { inline_keyboard: rows },
        });
      }
    } catch (e) {
      log('hub mail-parcel alert err: ' + ((e && e.message) || e));
    }
  },
});
mailParcel.start();

const chatHistory = [];
const telegramBotExt = createTelegramBotExt({
  marketWatch,
  portfolioTracker,
  profitGuard,
  kabuGateway,
  kabuAdvisor,
  marketRitual,
  docScanner,
  mailParcel,
  expenseLedger,
  dispatchProfitGuardTest: async (ev) => { await dispatchHubProfitGuardSellAlert(ev); },
  getGameCalendar: () => gameCalendar,
  calendar,
  reminderCenter,
  routePlanner,
  weather,
  quickWebSearch,
  shouldWebSearch,
  formatWebSearchContext,
  aiService,
  uacWatcher: null,
  getLogFilePath: () => LOG_FILE,
  getDefaultMapProviderId: () => hubConfig.mapProvider,
  setDefaultMapProviderId: (id) => {
    hubConfig.mapProvider = routePlanner.normalizeProviderId(id);
    saveHubConfig();
  },
  getTelegramChatTarget: getHubTelegramTarget,
  powerActions: MAC_POWER_ACTIONS,
  executePowerAction: executeMacPowerAction,
  extraBriefSection: async () => {
    const parts = [];
    const pwSnap = priceWatch.getSnapshot();
    if (pwSnap && Array.isArray(pwSnap.items) && pwSnap.items.length) {
      parts.push('🛍 海外商品盯梢：\n' + priceWatch.formatBriefText());
    }
    if (smartHome.isConfigured()) {
      try {
        const dash = await smartHome.buildDashboard();
        if (dash.configured) parts.push(dash.text);
      } catch {}
    }
    return parts.join('\n\n');
  },
  log,
});

async function runCompanionChat(rawText, source = 'telegram') {
  const s = String(rawText || '').trim();
  const domainCtx = await telegramBotExt.buildChatContextForTelegram(s).catch(() => '');
  const homeCtx = smartHome.isConfigured() && /(?:家里|房间|温度|湿度|空调|灯|开关|传感|门窗|家电|扫地|机器人|回充)/.test(s)
    ? await smartHome.buildChatContext().catch(() => '')
    : '';
  const nowStr = new Date().toLocaleString('zh-CN', { hour12: false });
  const histText = chatHistory.slice(-8).map((t) => `${t.role === 'user' ? '主人' : hubConfig.petName}：${t.text}`).join('\n');
  const prompt = [
    `[当前时间：${nowStr}]`,
    domainCtx,
    homeCtx,
    histText ? `[近期对话]\n${histText}` : '',
    `[主人通过 ${source} 说]\n${s}`,
  ].filter(Boolean).join('\n\n');

  const res = await aiService.complete({
    systemPrompt: fishPersonaCard.buildSystemPrompt(
      `你是常驻在主人家里 Mac mini 上的智能助手「${hubConfig.petName}」（活泼、有一点傲娇但非常靠谱贴心的小蓝鱼女仆）。`,
      {
        charName: hubConfig.petName || '大肥鱼',
        taskInstruction: '请结合给定的真实背景参考（天气、日程、路线、二游、家居状态、联网结果）自然简洁地回复主人，不要编造未查到的数据。若需要生成路线直链，按背景协议在末尾附 [[ROUTE_PLAN ...]]。',
      }
    ),
    prompt,
    timeoutMs: 25000,
    maxTokens: 600,
    temperature: 0.7,
  });
  let reply = (res && res.ok && res.text) ? res.text.trim() : '刚刚大脑打了个盹，再问我一次吧～';
  // 解析 [[ROUTE_PLAN ...]] 转为可点击的 Google Maps 精确时间戳直链
  const routeTagRe = /\[\[ROUTE_PLAN\b([^\]]*)\]\]/gi;
  const routeLinks = [];
  for (const m of reply.matchAll(routeTagRe)) {
    const attrStr = m[1] || '';
    const pick = (k) => {
      const am = attrStr.match(new RegExp(k + '\\s*=\\s*["“]([^"”]+)["”]', 'i'));
      return am ? am[1].trim() : '';
    };
    const origin = pick('origin') || pick('from');
    const destination = pick('destination') || pick('to');
    if (origin && destination) {
      const built = routePlanner.buildRoutePlanUrl({
        provider: pick('map') || hubConfig.mapProvider,
        origin,
        destination,
        time: pick('time') || pick('arrive_by') || new Date(),
        timeMode: pick('time_mode') || 'depart',
        travelMode: pick('travel_mode') || 'transit',
      });
      if (built && built.ok && built.url) {
        routeLinks.push(`🗺️ ${built.providerName}（${built.origin} → ${built.destination}${built.timeLabel ? ' · ' + built.timeLabel : ''}）：\n${built.url}`);
      }
    }
  }
  reply = reply.replace(routeTagRe, '').trim();
  if (routeLinks.length) reply += '\n\n' + routeLinks.join('\n');
  chatHistory.push({ role: 'user', text: s.slice(0, 200) }, { role: 'assistant', text: reply.slice(0, 300) });
  if (chatHistory.length > 20) chatHistory.splice(0, chatHistory.length - 20);
  return reply;
}

function buildHairGuardButtons(active) {
  if (active) {
    return [
      [{ text: '✅ 吹完了·恢复设备', callback_data: 'ha:hair:done' }, { text: '⏱ 再延 5 分钟', callback_data: 'ha:hair:extend' }],
      [{ text: '💆‍♂️ 晚间护发步骤', callback_data: 'care:pm' }, { text: '⚡ 查6路功耗', callback_data: 'ha:jp:power' }],
    ];
  }
  return [
    [{ text: '💨 算载吹发护闸(12分)', callback_data: 'ha:hair:start' }, { text: '⚡ 查6路功耗', callback_data: 'ha:jp:power' }],
    [{ text: '💆‍♂️ 晚间护发步骤', callback_data: 'care:pm' }, { text: '🏠 智能家居面板', callback_data: 'ha:refresh' }],
  ];
}

async function executeHairGuard(action = 'start', opts = {}) {
  const act = String(action || 'start').toLowerCase();
  const chatId = opts.chatId || '';
  const notifier = opts.notifier || mobileNotifier;
  const speakLocal = opts.speakLocal !== false;

  const sendCard = async (txt, active) => {
    const markup = { inline_keyboard: buildHairGuardButtons(active) };
    if (notifier && chatId) {
      await notifier.sendTelegramMessage(txt, { chatId, replyMarkup: markup });
    } else if (notifier && typeof notifier.telegramReady === 'function' && notifier.telegramReady()) {
      await notifier.sendTelegramMessage(txt, { replyMarkup: markup });
    }
  };

  if (act === 'status') {
    const st = smartHome.getHairGuardStatus();
    const pausedAll = [
      ...(st.pausedSwitches || []).map((s) => s.name),
      ...(st.pausedClimates || []).map((c) => c.name),
    ];
    const txt = st.active
      ? `💨 吹头发动态算载护闸运行中：\n• 剩余倒计时：约 ${st.remainMin} 分钟（${st.remainSec}s）\n• 已暂停设备：${pausedAll.length ? pausedAll.join('、') : '无'}`
      : '💨 当前未开启吹发护闸模式。发 /hair 或说「我要吹头发」即可自动先算电流再按需护闸！';
    await sendCard(txt, st.active);
    return { ok: true, ...st, text: txt };
  }

  if (act === 'done' || act === 'stop' || act === 'off') {
    const res = await smartHome.restoreHairDryerGuard({ reason: 'manual' });
    if (speakLocal && res.speech) speakOnMacSpeaker(res.speech).catch(() => {});
    await sendCard(res.text, false);
    return res;
  }

  const durMin = act === 'extend'
    ? Math.max(5, (smartHome.getHairGuardStatus().remainMin || 0) + (Number(opts.durationMin) || 5))
    : (Number(opts.durationMin) || 12);
  const res = await smartHome.startHairDryerGuard({
    durationMin: durMin,
    onAutoRestore: async (autoRes) => {
      if (autoRes && autoRes.speech) speakOnMacSpeaker(autoRes.speech).catch(() => {});
      if (mobileNotifier && mobileNotifier.telegramReady()) {
        await mobileNotifier.sendTelegramMessage(autoRes.text, {
          replyMarkup: { inline_keyboard: buildHairGuardButtons(false) },
        }).catch(() => {});
      }
    },
  });
  const hr = new Date().getHours();
  const isEvening = hr >= 17 || hr < 5;
  const careHint = (isEvening && res.safeToBlow)
    ? '\n\n💡 护发提示：吹发前先把 Y-LINE 摇 10 次抹在发尾再吹哦（今晚不叠粉瓶发油）～'
    : '';
  const fullText = res.text + careHint;
  if (speakLocal && res.speech) {
    const fullSpeech = (isEvening && res.safeToBlow)
      ? `${res.speech}吹之前记得先把Y-LINE摇十次抹在发尾哦。`
      : res.speech;
    speakOnMacSpeaker(fullSpeech).catch(() => {});
  }
  await sendCard(fullText, Boolean(res.configured));
  return { ...res, text: fullText };
}

// 8. Telegram 指令与回调总路由
const hubPendingAgyAttachments = new Map();
const hubPendingAgyAttachmentNote = new Map();
async function deliverHubPendingAgyAttachment(entry, { chatId, notifier, messageId = null, origText = '' }) {
  const savedList = [];
  for (const it of entry.items) {
    const dl = await notifier.downloadTelegramFile(it.fileId);
    if (!dl || !dl.ok) continue;
    const originalName = it.isDoc ? it.originalName : path.basename(dl.filePath || it.originalName || 'photo.jpg');
    const ext = path.extname(originalName) || it.ext;
    try {
      savedList.push({ tmpPath: saveHubTempAgyAttachment(dl.buffer, originalName, ext), originalName, isDoc: it.isDoc });
    } catch {}
  }
  if (!savedList.length) {
    await notifier.sendTelegramMessage('下载或保存附件失败，无法转交参谋。', { chatId });
    return;
  }
  const notePreview = entry.capText ? `\n• 补充备注：${String(entry.capText).slice(0, 120)}` : '';
  if (messageId) {
    await notifier.editTelegramMessageText(chatId, messageId, (origText || '附件处理') + `${notePreview}\n\n🧠 已一次性转交 ${savedList.length} 份给哈基米统一分析`).catch(() => {});
  }
  const prompt = savedList.length === 1
    ? `[主人通过 Telegram 发来一张/一份${savedList[0].isDoc ? '文件' : '图片'}，已临时保存在本机路径：${savedList[0].tmpPath}，请先用 read_file 读取后再回复]${entry.capText ? '\n主人附言：' + entry.capText : ''}`
    : `[主人通过 Telegram 组团发来共 ${savedList.length} 份图片/附件，已临时保存在以下本机路径，请并行用 read_file 一次性读取全部文件并统一分析回复]\n${savedList.map((s, i) => `${i + 1}. ${s.tmpPath}`).join('\n')}${entry.capText ? '\n主人附言：' + entry.capText : ''}`;
  await agyBridge.runAndDeliver({ chatId, prompt, notifier, isLocked: getHubTelegramTarget() === 'agy' });
}
function saveHubTempAgyAttachment(buffer, originalName, ext) {
  const inboxDir = path.join(os.tmpdir(), 'fishpet-agy-inbox');
  fs.mkdirSync(inboxDir, { recursive: true });
  const safeBase = path.basename(String(originalName || 'file')).replace(/[^\w.\-]/g, '_');
  const finalName = `${Date.now()}-${safeBase.endsWith(ext) ? safeBase : safeBase + (ext || '.jpg')}`;
  const fullPath = path.join(inboxDir, finalName);
  fs.writeFileSync(fullPath, buffer);
  return fullPath;
}

async function transcribeVoiceViaMlx(audioPath) {
  const asrUrl = String(process.env.FISHPET_ASR_URL || 'http://127.0.0.1:18796/transcribe');
  try {
    const res = await fetch(asrUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        audio_path: audioPath,
        language: 'auto',
        initial_prompt: '以下是中文、日语或英文的日常语音对话或智能家居与大肥鱼指令。',
      }),
      signal: AbortSignal.timeout(45000),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) {
      return { ok: false, error: data.error || `asr-http-${res.status}` };
    }
    return {
      ok: true,
      text: String(data.text || '').trim(),
      silent: Boolean(data.silent),
      elapsedMs: Number(data.elapsedMs) || 0,
    };
  } catch (e) {
    return { ok: false, error: (e && e.message) || 'mlx-asr-unreachable' };
  }
}

async function handleTelegramCommand({ chatId, text, caption, photo, document, attachments, voice, notifier, _fromAgyBridge = false }) {
  const trimmed = String(text || '').trim();
  const capText = String(caption || '').trim();
  // 只要主人在 Telegram 有任何互动，说明未睡着/已联络，自动取消待执行的 20 分钟空转自动休眠
  if (pcAutoSleepTimer) cancelPcAutoSleep('telegram-activity');

  // Telegram 语音条直连 Mac mini 本地 mlx-whisper（0 费用，中/日/英自动识别后转交全指令与对话路由）
  if (voice && voice.file_id && !trimmed && !photo && !document && !(Array.isArray(attachments) && attachments.length)) {
    const dl = await notifier.downloadTelegramFile(voice.file_id);
    if (!dl || !dl.ok || !dl.buffer) {
      await notifier.sendTelegramMessage('🎙️ 下载这条语音失败了，麻烦重发一下哦～', { chatId });
      return;
    }
    const ext = path.extname(String(dl.filePath || '')) || '.ogg';
    const tmpAudio = path.join(os.tmpdir(), `fishpet-tg-voice-${Date.now()}-${crypto.randomBytes(3).toString('hex')}${ext}`);
    fs.writeFileSync(tmpAudio, dl.buffer);
    let asr;
    try {
      asr = await transcribeVoiceViaMlx(tmpAudio);
    } finally {
      try { fs.unlinkSync(tmpAudio); } catch {}
    }
    if (!asr || !asr.ok) {
      await notifier.sendTelegramMessage(
        `🎙️ 收到语音啦，但 Mac mini 本地 mlx-whisper 语音引擎暂未就绪（${(asr && asr.error) || '离线'}）。确认 com.fishpet.lecture 启动后即可自动转文字哦～`,
        { chatId }
      );
      return;
    }
    if (!asr.text || asr.silent) {
      await notifier.sendTelegramMessage('🎙️ 这条语音声音太轻或全是静音，没听清，麻烦靠近麦再说一遍～', { chatId });
      return;
    }
    const secStr = asr.elapsedMs > 0 ? ` · ${(asr.elapsedMs / 1000).toFixed(1)}s` : '';
    await notifier.sendTelegramMessage(`🎙️ 已识别语音${secStr}：「${asr.text}」`, { chatId, silent: true });
    await handleTelegramCommand({
      chatId,
      text: asr.text,
      caption: '',
      photo: null,
      document: null,
      attachments: null,
      voice: null,
      notifier,
    });
    return;
  }

  // 若主人刚点了附件截停卡的「✍️ 添加备注再发」，自动把下一条文字/语音转写拼到附件上一起发给哈基米
  if (trimmed && !photo && !document && !(Array.isArray(attachments) && attachments.length)) {
    const waitNote = hubPendingAgyAttachmentNote.get(String(chatId));
    if (waitNote) {
      if (waitNote.expiresAt < Date.now()) {
        hubPendingAgyAttachmentNote.delete(String(chatId));
      } else if (/^\/(?:cancel|取消)$/i.test(trimmed)) {
        hubPendingAgyAttachmentNote.delete(String(chatId));
        await notifier.sendTelegramMessage('已取消补充备注，附件仍保留在原确认卡中。', { chatId });
        return;
      } else if (!trimmed.startsWith('/')) {
        hubPendingAgyAttachmentNote.delete(String(chatId));
        const attEntry = hubPendingAgyAttachments.get(waitNote.token);
        if (attEntry && attEntry.chatId === String(chatId)) {
          hubPendingAgyAttachments.delete(waitNote.token);
          attEntry.capText = attEntry.capText ? `${attEntry.capText}\n${trimmed}` : trimmed;
          await notifier.sendTelegramMessage('✍️ 已附加上备注并连同附件一起交给哈基米查看～', { chatId, silent: true });
          await deliverHubPendingAgyAttachment(attEntry, {
            chatId,
            notifier,
            messageId: waitNote.messageId,
            origText: waitNote.origText,
          });
          return;
        }
      }
    }
  }

  // 附件自动备份 / 单据识别 / 组团多图一次确认（支持 media_group_id）
  if (photo || document || (Array.isArray(attachments) && attachments.length)) {
    const items = (Array.isArray(attachments) && attachments.length)
      ? attachments.map((it) => ({
          isDoc: Boolean(it.isDoc || it.document),
          fileId: it.fileId || (it.document ? it.document.file_id : (it.photo && it.photo.file_id)),
          originalName: it.rawName || (it.document ? String(it.document.file_name || 'document.bin') : 'photo.jpg'),
          ext: path.extname(it.rawName || (it.document ? String(it.document.file_name || '') : '')) || ((it.isDoc || it.document) ? '.bin' : '.jpg'),
          mime: it.mime || (it.document ? String(it.document.mime_type || 'application/octet-stream') : 'image/jpeg'),
          fileSize: Number(it.fileSize || 0),
        })).filter((it) => it.fileId)
      : [{
          isDoc: Boolean(document),
          fileId: document ? document.file_id : photo.file_id,
          originalName: document ? String(document.file_name || 'document.bin') : 'photo.jpg',
          ext: path.extname(document ? String(document.file_name || '') : '') || (document ? '.bin' : '.jpg'),
          mime: document ? String(document.mime_type || 'application/octet-stream') : 'image/jpeg',
          fileSize: document ? Number(document.file_size || 0) : Number(photo.file_size || 0),
        }];
    if (!items.length) return;
    const isBatch = items.length > 1;
    const first = items[0];
    const isDoc = first.isDoc;

    // 统一智能发图路由菜单：
    // - 处于 /agy 模式时：所有图片与文件均隔离询问；
    // - 处于 /chat 模式时：凡发来图片（非显式打印/课本/单据/快递附言），也弹出选人菜单并支持一键自动切换对象！
    const isImageItem = items.some((it) => !it.isDoc || /^image\//i.test(String(it.mime || '')));
    const explicitSpecialCap = capText && /(?:打印|印一下|打出来|\/print|课本|教材|讲义|教科書|\/lecture|置き配|放哪|门口|邮箱|郵便受け|快递柜|宅配ボックス|定位|快递照|识别|扫描|单据|入日历|写日历|\/scan)/i.test(capText);
    if ((getHubTelegramTarget() === 'agy' || isImageItem) && !explicitSpecialCap) {
      const nowMs = Date.now();
      for (const [k, v] of hubPendingAgyAttachments.entries()) {
        if (!v || v.expiresAt < nowMs) hubPendingAgyAttachments.delete(k);
      }
      const token = crypto.randomBytes(4).toString('hex');
      hubPendingAgyAttachments.set(token, {
        chatId: String(chatId),
        items,
        capText,
        expiresAt: nowMs + 10 * 60 * 1000,
      });
      const kindLabel = isBatch ? `一组共 ${items.length} 份图片/附件` : (isDoc ? `文件「${first.originalName}」` : '图片');
      const curTargetLabel = getHubTelegramTarget() === 'agy' ? '🧠 哈基米（/agy）' : '🐟 大肥鱼闲聊（/chat）';
      const capLine = capText ? `\n• 附言：${capText.slice(0, 120)}` : '';
      const hubAttKeyboard = {
        inline_keyboard: [
          [
            { text: isBatch ? `🧠 发哈基米·切/agy（${items.length}份）` : '🧠 发哈基米（切 /agy）', callback_data: 'hubagyfile:send:' + token },
            { text: isBatch ? `✍️ 补备注发哈基米（${items.length}份）` : '✍️ 补备注发哈基米', callback_data: 'hubagyfile:note:' + token },
          ],
          [
            { text: '🐟 大肥鱼闲聊（切 /chat）', callback_data: 'hubagyfile:chat:' + token },
            ...(!isDoc ? [{ text: '🍱 记饮食/算热量', callback_data: 'hubagyfile:meal:' + token }] : []),
          ],
          [
            ...(!isDoc ? [{ text: '📄 识别单据入日历', callback_data: 'hubagyfile:scan:' + token }] : []),
            { text: isBatch ? `📦 仅存备份箱（${items.length}份）` : '📦 仅存备份箱', callback_data: 'hubagyfile:backup:' + token },
            { text: '❌ 取消丢弃', callback_data: 'hubagyfile:cancel:' + token },
          ],
        ],
      };
      await notifier.sendTelegramMessage(
        `📎 已暂存${isBatch ? '这组附件' : '这份附件'}（未擅自上传备份，点选后自动切换对应对象）\n• 当前对象：${curTargetLabel}\n• 附件：${kindLabel}${capLine}\n\n请问要发给谁处理？（10 分钟内有效，90 秒未点选会轻轻提醒你一次）`,
        { chatId, replyMarkup: hubAttKeyboard }
      );
      setTimeout(() => {
        const still = hubPendingAgyAttachments.get(token);
        if (!still || still.expiresAt <= Date.now()) return;
        const waitingNote = hubPendingAgyAttachmentNote.get(String(chatId));
        if (waitingNote && waitingNote.token === token) return;
        notifier.sendTelegramMessage(
          `⏰ 轻提醒一下：你刚才发来的「${kindLabel}」还没点选去向哦（已等待 90 秒），要发给哈基米、大肥鱼闲聊还是存备份箱？点下方按钮即可 👇`,
          { chatId, replyMarkup: hubAttKeyboard }
        ).catch(() => {});
      }, 90_000).unref?.();
      return;
    }

    if (isBatch && !explicitSpecialCap) {
      let okCount = 0;
      const savedNames = [];
      for (const it of items) {
        const dl = await notifier.downloadTelegramFile(it.fileId);
        if (!dl || !dl.ok) continue;
        const originalName = it.isDoc ? it.originalName : path.basename(dl.filePath || it.originalName || 'photo.jpg');
        const rec = backupVault.saveBuffer({
          buffer: dl.buffer,
          kind: it.isDoc ? 'file' : 'photo',
          label: capText,
          caption: capText,
          originalName,
          ext: path.extname(originalName) || it.ext,
          mime: it.mime,
        });
        if (rec) {
          okCount += 1;
          savedNames.push(rec.fileName);
          if (megaBackup.isConfigured()) {
            const up = await megaBackup.uploadBuffer({ relPath: rec.relPath, fileName: rec.fileName, buffer: dl.buffer }).catch(() => null);
            if (up && up.ok) backupVault.setMegaInfo(rec.id, { nodeId: up.nodeId, remotePath: up.remotePath });
          }
        }
      }
      await notifier.sendTelegramMessage(`✅ 已批量安全备份 ${okCount}/${items.length} 份附件到 Mac mini 保险箱！\n• 文件：${savedNames.slice(0, 6).join('、')}${savedNames.length > 6 ? ' 等' : ''}`, { chatId });
      return;
    }

    const dl = await notifier.downloadTelegramFile(first.fileId);
    if (!dl || !dl.ok) {
      await notifier.sendTelegramMessage('下载附件失败：' + ((dl && dl.error) || '未知错误'), { chatId });
      return;
    }
    const originalName = isDoc ? String(document.file_name || '') : path.basename(dl.filePath || 'photo.jpg');
    const mime = isDoc ? String(document.mime_type || '') : 'image/jpeg';
    if (!isDoc && capText && /(?:置き配|放哪|门口|邮箱|郵便受け|快递柜|宅配ボックス|定位|快递照)/i.test(capText)) {
      await telegramBotExt.handleDeliveryPhotoMessage({ chatId, buffer: dl.buffer, mime, caption: capText, notifier });
      return;
    }
    if (!isDoc && capText && /(?:识别|扫描|单据|入日历|写日历|粗大|不在票|快递单|账单|预约单|换机|通知单|\/scan)/i.test(capText)) {
      await telegramBotExt.handleScannedImage({ chatId, buffer: dl.buffer, mime, caption: capText, notifier });
      return;
    }
    if (capText && /(?:打印|印一下|打出来|\/print)/i.test(capText)) {
      const pRes = await printerCtrl.printBuffer(dl.buffer, path.extname(originalName) || (isDoc ? '.pdf' : '.jpg'), { title: originalName });
      await notifier.sendTelegramMessage(
        pRes.ok ? `🖨️ 已送到 ${pRes.printer} 开始打印「${originalName}」啦！（${pRes.jobInfo || '已入队列'}）` : `⚠️ 远程打印失败：${pRes.error}`,
        { chatId }
      );
      return;
    }
    const isPdfDoc = isDoc && (/\.pdf$/i.test(originalName) || /application\/pdf/i.test(mime));
    const isCsvDoc = isDoc && (/\.csv$/i.test(originalName) || /text\/csv/i.test(mime));
    if (isCsvDoc && expenseLedger) {
      const csvMod = require(path.join(APP_DIR, 'paypay_csv'));
      const looksPayPay = /(?:paypay|ペイペイ|取引履歴|明细|账单|记账|对账)/i.test(originalName + ' ' + capText)
        || csvMod.isPayPayCsvText(csvMod.decodeCsvBuffer(dl.buffer));
      if (looksPayPay) {
        const ppRes = expenseLedger.importPayPayCsvBuffer(dl.buffer, { fileName: originalName || 'paypay.csv' });
        await notifier.sendTelegramMessage(expenseLedger.formatPayPayImportReport(ppRes), { chatId });
        return;
      }
    }
    if (isPdfDoc && (/(?:入出金|明細|明细|通帳|通帐|三菱|mufg|ufj|smbc|三井住友|statement|bank)/i.test(originalName) || /(?:对账|理账|平账|记账|账单|明细|入出金|mufg|ufj|smbc)/i.test(capText))) {
      await telegramBotExt.handleBankPdfMessage({
        chatId,
        buffer: dl.buffer,
        fileName: originalName || 'bank-statement.pdf',
        caption: capText,
        notifier,
        onArchiveBackup: async () => {
          const recBk = backupVault.saveBuffer({
            buffer: dl.buffer,
            kind: 'file',
            label: capText || originalName,
            caption: capText,
            originalName,
            ext: '.pdf',
            mime,
          });
          await notifier.sendTelegramMessage(`✅ 已同时存档到 Mac mini 保险箱：${recBk.fileName}（${recBk.sizeText}）`, { chatId });
        },
      });
      return;
    }
    if (isDoc && /\.pdf$/i.test(originalName) && capText && /(?:课本|教材|讲义|教科書|\/lecture)/i.test(capText)) {
      const lecPort = Number(process.env.LECTURE_HTTP_PORT) || 18795;
      try {
        const cleanTitle = capText.replace(/\/lecture|课本|教材|讲义|教科書/gi, '').trim() || originalName.replace(/\.pdf$/i, '');
        const upRes = await fetch(`http://127.0.0.1:${lecPort}/api/books/upload`, {
          method: 'POST',
          headers: {
            Authorization: 'Bearer ' + hubConfig.apiToken,
            'Content-Type': 'application/pdf',
            'X-File-Name': encodeURIComponent(originalName),
            'X-Book-Title': encodeURIComponent(cleanTitle),
          },
          body: dl.buffer,
          signal: AbortSignal.timeout(90000),
        });
        const upData = await upRes.json().catch(() => ({}));
        if (upRes.ok && upData.ok && upData.book) {
          const b = upData.book;
          await notifier.sendTelegramMessage(
            `📚 PDF 课本已自动录入 M4 课堂副驾驶！\n• 书名：${b.title}\n• 页数：${b.pageCount} 页${b.ocrPendingPages ? `（扫描页后台 OCR 中：${b.ocrPendingPages} 页）` : ''}\n• 提取日语术语：${(b.glossary || []).length} 个\n\n现在在 iPad「大肥鱼课堂」选这本书就能直接上课啦～`,
            { chatId }
          );
        } else {
          await notifier.sendTelegramMessage(`⚠️ 课本录入失败：${upData.error || ('HTTP ' + upRes.status)}`, { chatId });
        }
      } catch (e) {
        await notifier.sendTelegramMessage(`⚠️ 课堂副驾驶服务（:${lecPort}）未运行：${(e && e.message) || e}`, { chatId });
      }
      return;
    }
    const rec = backupVault.saveBuffer({
      buffer: dl.buffer,
      kind: isDoc ? 'file' : 'photo',
      label: capText,
      caption: capText,
      originalName,
      ext: path.extname(originalName) || (isDoc ? '.bin' : '.jpg'),
      mime,
    });
    let megaLine = '';
    if (megaBackup.isConfigured()) {
      const up = await megaBackup.uploadBuffer({ relPath: rec.relPath, fileName: rec.fileName, buffer: dl.buffer });
      if (up && up.ok) {
        backupVault.setMegaInfo(rec.id, { nodeId: up.nodeId, remotePath: up.remotePath });
        megaLine = `\n• ☁️ MEGA 双重备份：${up.remotePath}`;
      }
    }
    await notifier.sendTelegramMessage(`✅ 已安全备份到 Mac mini 保险箱！\n• 文件：${rec.fileName}（${rec.sizeText}）${megaLine}`, { chatId });
    if (!isDoc) {
      const scanTok = telegramBotExt.registerPendingScanBuffer({ chatId, buffer: dl.buffer, mime, caption: capText });
      if (scanTok) {
        await notifier.sendTelegramMessage('💡 如是生活单据/通知单/不在票，可点下方一键识别入日历：', {
          chatId,
          silent: true,
          replyMarkup: { inline_keyboard: [[{ text: '📄 识别单据入日历/提醒', callback_data: 'scan:run:' + scanTok }]] },
        });
      }
    } else if (isPdfDoc) {
      const pdfTok = telegramBotExt.registerPendingPdfBuffer({ chatId, buffer: dl.buffer, fileName: originalName || 'statement.pdf', caption: capText });
      if (pdfTok) {
        await notifier.sendTelegramMessage('💡 如是银行入出金明细 PDF（MUFG / SMBC），点下方可一键自动平账对账：', {
          chatId,
          silent: true,
          replyMarkup: { inline_keyboard: [[{ text: '🧾 银行明细自动对账', callback_data: 'ldg:reconcile:' + pdfTok }]] },
        });
      }
    }
    return;
  }

  // /lecture（含 /lecture_books /lecture_finish）M4 日语课堂实时副驾驶
  if (/^\/lecture(?:_(books|finish))?(@\w+)?(?:\s+([\s\S]+))?$/i.test(trimmed)) {
    const m = trimmed.match(/^\/lecture(?:_(books|finish))?(@\w+)?(?:\s+([\s\S]+))?$/i);
    const sub = String((m && m[1]) || '').toLowerCase();
    const lecPort = Number(process.env.LECTURE_HTTP_PORT) || 18795;
    const lecBase = `http://127.0.0.1:${lecPort}`;
    const authHdr = { Authorization: 'Bearer ' + hubConfig.apiToken };
    try {
      if (sub === 'books') {
        const r = await fetch(lecBase + '/api/books', { headers: authHdr, signal: AbortSignal.timeout(8000) }).then((x) => x.json());
        const list = (r && r.books) || [];
        if (!list.length) {
          await notifier.sendTelegramMessage('📚 还没有上传任何 PDF 课本哦～\n直接把 PDF 发给我并在附言里写「课本」，或在 iPad 课堂 App 点右上角「传课本」即可入库！', { chatId });
        } else {
          const lines = list.slice(0, 12).map((b, i) => `${i + 1}. 《${b.title}》— ${b.pageCount} 页 · ${b.glossaryCount} 术语`);
          await notifier.sendTelegramMessage(`📚 已建索引的 PDF 课本（共 ${list.length} 本）：\n${lines.join('\n')}`, { chatId });
        }
        return;
      }
      if (sub === 'finish') {
        const h = await fetch(lecBase + '/api/health', { signal: AbortSignal.timeout(5000) }).then((x) => x.json());
        const active = h && h.activeSession;
        if (!active) {
          await notifier.sendTelegramMessage('ℹ️ 当前没有正在录制中的课堂会话。', { chatId });
          return;
        }
        await notifier.sendTelegramMessage(`⏳ 正在结束《${active.title}》并整理完整对照课本精讲笔记…`, { chatId });
        const fRes = await fetch(`${lecBase}/api/sessions/${encodeURIComponent(active.id)}/finish`, {
          method: 'POST',
          headers: { ...authHdr, 'Content-Type': 'application/json' },
          body: '{}',
          signal: AbortSignal.timeout(120000),
        }).then((x) => x.json());
        if (!fRes.ok) {
          await notifier.sendTelegramMessage(`⚠️ 整理失败：${fRes.error || '未知错误'}`, { chatId });
        }
        return;
      }
      const h = await fetch(lecBase + '/api/health', { signal: AbortSignal.timeout(5000) }).then((x) => x.json());
      const asrLine = (h.asr && h.asr.ready)
        ? `🟢 M4 MLX 就绪（${String(h.asr.model || '').split('/').pop()}）`
        : `🟡 ${(h.asr && (h.asr.error || h.asr.mode)) || '预热中'}`;
      const activeLine = h.activeSession
        ? `🔴 正在上课：《${h.activeSession.title}》（${h.activeSession.currentPage ? 'P.' + h.activeSession.currentPage : '定位中'} · ${h.activeSession.entryCount} 要点）`
        : '⚪ 当前空闲（在 iPad「大肥鱼课堂」点开始即可后台录制）';
      await notifier.sendTelegramMessage(
        `🎓 M4 日语课堂实时副驾驶\n• 语音引擎：${asrLine}\n• 当前状态：${activeLine}\n• 课本库：${h.booksCount || 0} 本 ｜ 历史课堂：${h.sessionsCount || 0} 节\n• 快捷操作：直接发 PDF + 附言「课本」即可入库；/lecture_books 查课本；/lecture_finish 远程下课出笔记`,
        { chatId }
      );
    } catch (e) {
      await notifier.sendTelegramMessage(`⚠️ 课堂副驾驶服务（:${lecPort}）尚未启动，可在 Mac mini 运行：\nbash ~/fishpet-hub/mac-hub/lecture-copilot/setup-lecture-copilot.sh`, { chatId });
    }
    return;
  }

  // /health（含 /health_test）身体体征看板与异常警报演练（B+C 双路同步）
  if (/^\/health(?:_(test))?(@\w+)?$/i.test(trimmed)) {
    const m = trimmed.match(/^\/health(?:_(test))?(@\w+)?$/i);
    const sub = String((m && m[1]) || '').toLowerCase();
    if (sub === 'test') {
      const simAlerts = [{
        id: 'rhr_high',
        severity: 'high',
        title: '❤️ 静息心率过高警告（108 bpm）',
        detail: '模拟演练：静息心率达到 108 bpm（高于平时基线 +20 bpm）',
        advice: '请立即停酒、小口喝常温水或电解质饮料、安静坐卧观察 15 分钟；若伴胸闷气短请拨 #7119 或 119。',
      }];
      await dispatchHealthAlerts(simAlerts, { source: '安全演练', isTest: true });
      await notifier.sendTelegramMessage('✅ 已完成一次「身体异常警告」安全演练（Telegram + 音箱外放）！', { chatId });
      return;
    }
    await syncHealthFromIcloud({ silentAlerts: true }).catch(() => {});
    await notifier.sendTelegramMessage(healthGuard.formatStatusText(), {
      chatId,
      replyMarkup: {
        inline_keyboard: [[
          { text: '🔄 刷新体征看板', callback_data: 'ha:health:status' },
          { text: '🚨 演练异常警报', callback_data: 'ha:health:test' },
        ]],
      },
    });
    return;
  }

  // /screen（含 /screen_mac /screen_vm /screen_pc /screen_all 及自然口语）三端桌面远程截屏发图
  const screenCmdMatch = trimmed.match(/^\/screen(?:_(mac|vm|pc|all))?(@\w+)?(?:\s+(mac|vm|pc|all|桌面|虚拟机|台式机|全部))?$/i);
  const screenNlMatch = (!screenCmdMatch && getHubTelegramTarget() === 'chat')
    ? trimmed.match(/^(?:请|麻烦|帮我)?(?:看看|发张|截一下|截个?|截取)(?:当前|家里)?(mac(?:\s*mini)?|苹果|虚拟机|win11|vm|台式机|家里电脑|电脑|全部|三端)?(?:的)?(?:桌面|屏幕|截屏|截图)(?:发给我|看看|给我)?[吧呀呢哦？?。]*$/i)
    : null;
  if (screenCmdMatch || screenNlMatch) {
    const rawT = String((screenCmdMatch && (screenCmdMatch[1] || screenCmdMatch[3])) || (screenNlMatch && screenNlMatch[1]) || '').trim().toLowerCase();
    const normTarget = !rawT
      ? 'mac'
      : (/vm|虚拟|win11/.test(rawT) ? 'vm' : (/pc|台式|家里电脑/.test(rawT) ? 'pc' : (/all|全部|三端/.test(rawT) ? 'all' : 'mac')));
    const targets = normTarget === 'all' ? ['mac', 'vm', 'pc'] : [normTarget];
    const nowTag = new Date().toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });
    for (let i = 0; i < targets.length; i++) {
      const t = targets[i];
      const opts = i === targets.length - 1 ? { chatId, replyMarkup: buildScreenMarkup() } : { chatId };
      const res = await captureScreenTarget(t);
      if (res.ok && res.buffer) {
        await notifier.sendTelegramPhoto(res.buffer, `${res.label}（${nowTag}）`, opts);
      } else {
        await notifier.sendTelegramMessage(`⚠️ 截屏失败（${t}）：${res.error || '未知错误'}`, opts);
      }
    }
    return;
  }

  // /pc（含 /pc_sleep /pc_shutdown）台式机远程电源控制面板（开机/休眠/关机）
  if (/^\/pc(?:_(sleep|shutdown|wol))?(@\w+)?(?:\s+(.+))?$/i.test(trimmed)) {
    const m = trimmed.match(/^\/pc(?:_(sleep|shutdown|wol))?(@\w+)?(?:\s+(.+))?$/i);
    const sub = String((m && m[1]) || '').toLowerCase();
    const target = hubConfig.wolTargets && hubConfig.wolTargets[0];
    if (sub === 'sleep') {
      const r = await controlWindowsPc('sleep', target);
      await notifier.sendTelegramMessage(r.ok ? r.text : `⚠️ ${r.error}`, { chatId });
      return;
    }
    if (sub === 'shutdown') {
      await notifier.sendTelegramMessage(
        `⚠️ 确认要立即远程关闭 ${target ? (target.label || target.name) : 'ASUS 台式机'} 吗？（未保存的游戏/文档可能丢失，如只需省电建议点「😴 远程休眠」）`,
        {
          chatId,
          replyMarkup: {
            inline_keyboard: [[
              { text: '✅ 确认立即关机', callback_data: 'ha:pc:shutdown_confirm' },
              { text: '😴 改为远程休眠', callback_data: 'ha:pc:sleep' },
              { text: '❌ 取消', callback_data: 'ha:pc:cancel' },
            ]],
          },
        }
      );
      return;
    }
    const up = target ? await wol.probeHostOnline(target.ip, { timeoutMs: 1200 }).catch(() => false) : false;
    const netAct = up ? await checkWindowsPcActivity(target).catch(() => null) : null;
    const netLine = (netAct && netAct.ok && netAct.ready)
      ? `\n• 实时流量：下行 ${formatSpeedKBps(netAct.downKBps)} / 上行 ${formatSpeedKBps(netAct.upKBps)}${netAct.busyDownloading ? '（⬇️ 下载/传输中，禁止自动休眠）' : '（空闲）'}`
      : '';
    await notifier.sendTelegramMessage(
      `🖥️ 主力台式机远程电源面板\n• 主机：${target ? `${target.label || target.name}（${target.ip}）` : '未配置'}\n• 状态：${up ? '🟢 在线' : '⚪ 离线/休眠中'}${netLine}\n• 快捷命令：/wol 开机 ｜ /pc_sleep 远程休眠 ｜ /pc_shutdown 远程关机`,
      { chatId, replyMarkup: buildPcPowerMarkup() }
    );
    return;
  }

  // /wol 远程唤醒台式电脑
  if (/^\/wol(@\w+)?(?:\s+(.+))?$/i.test(trimmed)) {
    const m = trimmed.match(/^\/wol(@\w+)?(?:\s+(.+))?$/i);
    const q = String((m && m[2]) || '').trim().toLowerCase();
    const target = q
      ? hubConfig.wolTargets.find((t) => String(t.name).toLowerCase() === q || String(t.label || '').toLowerCase().includes(q))
      : hubConfig.wolTargets[0];
    if (!target) {
      await notifier.sendTelegramMessage('未找到对应主机，当前可唤醒列表：' + hubConfig.wolTargets.map((t) => t.name).join('、'), { chatId });
      return;
    }
    try {
      await notifier.sendTelegramMessage(`⚡ 正在通过局域网向「${target.label || target.name}」（${target.mac}）发送魔术包，开机后自动通知你…`, { chatId });
      const res = await wol.wakeAndWait({
        mac: target.mac,
        ip: target.ip,
        subnetBroadcast: hubConfig.subnetBroadcast,
        maxWaitSec: 75,
        intervalSec: 5,
      });
      await notifier.sendTelegramMessage(
        res.online
          ? `✅ 「${target.label || target.name}」（${target.ip}）已成功开机上线（耗时约 ${res.waitedSec} 秒）！`
          : `⚠️ 已发送魔术包（${res.sentCount} 次），但 75 秒内未探测到 ${target.ip} 上线。请确认 ASUS BIOS 已开启 Power On By PCI-E 且网线已接通。`,
        { chatId }
      );
    } catch (err) {
      await notifier.sendTelegramMessage('发送唤醒包失败：' + ((err && err.message) || err), { chatId });
    }
    return;
  }

  // 喊错人自动交接（支持 大肥鱼 <-> 哈基米）
  if (!_fromAgyBridge && !/^\//.test(trimmed)) {
    const handoff = detectAgentHandoff(trimmed, getHubTelegramTarget(), hubConfig.petName);
    if (handoff && (handoff.toTarget === 'chat' || handoff.toTarget === 'agy')) {
      const fromLabel = getTargetLabel(handoff.fromTarget, hubConfig.petName);
      const toLabel = getTargetLabel(handoff.toTarget, hubConfig.petName);
      setHubTelegramTarget(handoff.toTarget);
      const switchBackMarkup = buildSwitchBackMarkup(handoff.fromTarget, hubConfig.petName);
      if (handoff.switchOnly) {
        await notifier.sendTelegramMessage(`🔀 已自动从 ${fromLabel} 交接给 ${toLabel}～`, { chatId, replyMarkup: switchBackMarkup });
        return;
      }
      await notifier.sendTelegramMessage(
        `🔀 检测到你在喊「${handoff.calledAlias}」，已自动从 ${fromLabel} 交接给 ${toLabel} 并转达～`,
        { chatId, silent: true, replyMarkup: switchBackMarkup }
      );
      await handleTelegramCommand({ chatId, text: handoff.forwardedText, caption: '', photo: null, document: null, voice: null, notifier });
      return;
    }
  }

  // /agy（含 /agy_* 下级分支补全）与 /consult 反重力首席参谋（Mac mini 永续常驻）
  if (/^\/(?:agy(?:_[a-z]+)?|consult)(?:@\w+)?(?:\s|$)/i.test(trimmed)) {
    const handled = await agyBridge.handleTelegramCommand({
      chatId,
      text: trimmed,
      notifier,
      getTarget: getHubTelegramTarget,
      setTarget: setHubTelegramTarget,
    });
    if (handled) return;
  }

  // /qa 四段式质量门禁（先本地 → 哈基米审 → DSH修1次 → 复查通过后直走本地/DSH）
  if (/^\/qa(?:_(pass|reset|list|status))?(?:@\w+)?(?:\s+([\s\S]+))?$/i.test(trimmed)) {
    const qm = trimmed.match(/^\/qa(?:_(pass|reset|list|status))?(?:@\w+)?(?:\s+([\s\S]+))?$/i);
    const subCmd = String((qm && qm[1]) || '').toLowerCase();
    const restArg = String((qm && qm[2]) || '').trim();
    const markup = {
      inline_keyboard: [[
        { text: '🔄 刷新门禁面板', callback_data: 'qa:status' },
        { text: '🧠 参谋状态', callback_data: 'agy:status' },
      ]],
    };
    const [firstTok, ...otherToks] = restArg.split(/\s+/).filter(Boolean);
    const effectiveSub = subCmd || (/^(pass|reset|list|status)$/i.test(firstTok || '') ? firstTok.toLowerCase() : '');
    const targetKey = subCmd ? restArg : otherToks.join(' ').trim();
    if (effectiveSub === 'pass') {
      if (!targetKey) {
        await notifier.sendTelegramMessage('用法：/qa_pass <任务key>\n示例：/qa_pass game_cal:silverpalace', { chatId, replyMarkup: markup });
        return;
      }
      const r = qaGate.certify(targetKey, { note: '主人通过 /qa_pass 手动过审，以后直走本地/DSH' });
      await notifier.sendTelegramMessage(`✅ 已将 [${r.record.key}] 标记为过审白名单，以后直走本地 / DSH！`, { chatId, replyMarkup: markup });
      return;
    }
    if (effectiveSub === 'reset') {
      if (!targetKey) {
        await notifier.sendTelegramMessage('用法：/qa_reset <任务key>\n示例：/qa_reset game_cal:silverpalace', { chatId, replyMarkup: markup });
        return;
      }
      const r = qaGate.revoke(targetKey, '主人通过 /qa_reset 重置，下次执行将重新走哈基米审核');
      await notifier.sendTelegramMessage(`🔄 已重置 [${r.record.key}] 为未过审，下次执行将重新走「先本地 → 哈基米审核」流程。`, { chatId, replyMarkup: markup });
      return;
    }
    await notifier.sendTelegramMessage(qaGate.formatStatusText(), { chatId, replyMarkup: markup });
    return;
  }

  // /watch Apple Watch 原生快捷指令对讲网关状态（Mac mini 永续版）
  if (/^\/watch(?:@\w+)?(?:\s+.*)?$/i.test(trimmed)) {
    const port = Number(hubConfig.httpPort || hubConfig.port || 18790);
    const masked = hubConfig.apiToken ? `${hubConfig.apiToken.slice(0, 4)}…${hubConfig.apiToken.slice(-4)}` : '未配置';
    const msg = [
      '⌚ Apple Watch 原生快捷指令对讲网关（Mac mini 永续中枢）',
      `• 当前接听对象：${watchVoiceTarget === 'agy' ? '🧠 哈基米（喊「大肥鱼…」可随时切 0 消耗）' : `🐟 ${hubConfig.petName}（喊「哈基米…」可随时切换）`}`,
      `• 异步防超时接口（推荐）：POST http://<Mac mini IP>:${port}/api/watch/coach?async=1`,
      `• 同步原声对讲接口（短答）：POST http://<Mac mini IP>:${port}/api/watch/coach`,
      `• 直连哈基米接口：POST http://<Mac mini IP>:${port}/api/agy?async=1`,
      `• Bearer 令牌：${masked}（存在 Mac mini ~/fishpet-hub-data/hub-config.json）`,
    ].join('\n');
    await notifier.sendTelegramMessage(msg, { chatId });
    return;
  }

  // /balance（/dsh_balance）DeepSeek / DSH 实时余额与一键充值入口（口语仅 /chat 模式生效且绝不抢银行残高）
  if (await deepSeekBalance.handleTelegramCommand({ chatId, text: trimmed, notifier, allowNatural: getHubTelegramTarget() === 'chat' })) {
    return;
  }

  // /chat 模式：双银行记账/残高/查退款 + 口语查提醒/查备份（0 Token 本地直出）
  if (getHubTelegramTarget() === 'chat' && !/^\//.test(trimmed)) {
    const ldgIntent = parseExpenseLedgerChatIntent(trimmed);
    if (ldgIntent) {
      const ldgMarkup = telegramBotExt.buildLedgerReplyMarkup();
      if (ldgIntent.action === 'set_balance') {
        const r = expenseLedger.setBalance(ldgIntent.bank, ldgIntent.amount, 'Mac mini 口语更新残高');
        await notifier.sendTelegramMessage(r.ok ? `✅ 记好啦！${r.label} 残高已更新为 ¥${r.balance.toLocaleString()}\n\n${expenseLedger.formatCompactSnapshot()}` : `⚠️ ${r.error}`, { chatId, replyMarkup: ldgMarkup });
        return;
      }
      if (ldgIntent.action === 'add_entry') {
        const r = expenseLedger.addEntry({ bank: ldgIntent.bank, dir: ldgIntent.dir, amount: ldgIntent.amount, merchant: ldgIntent.merchant, source: 'hub-chat' });
        await notifier.sendTelegramMessage(r.ok ? `✅ 已记入 ${ldgIntent.bank.toUpperCase()}：${ldgIntent.dir > 0 ? '+' : '-'}¥${ldgIntent.amount.toLocaleString()}｜${ldgIntent.merchant}` : `⚠️ ${r.error}`, { chatId, replyMarkup: ldgMarkup });
        return;
      }
      if (ldgIntent.action === 'bills') {
        await notifier.sendTelegramMessage(expenseLedger.formatPendingBillsText(), { chatId, replyMarkup: ldgMarkup });
        return;
      }
      if (ldgIntent.action === 'recent') {
        await notifier.sendTelegramMessage(expenseLedger.formatRecentEntriesText({ bank: ldgIntent.bank, limit: 12 }), { chatId, replyMarkup: ldgMarkup });
        return;
      }
      if (ldgIntent.action === 'search') {
        const sr = expenseLedger.searchTransactions({ query: ldgIntent.query, amount: ldgIntent.amount });
        await notifier.sendTelegramMessage(expenseLedger.formatSearchReply(sr, { includeRefundFocus: Boolean(ldgIntent.includeRefundFocus) }), { chatId, replyMarkup: ldgMarkup });
        return;
      }
      await notifier.sendTelegramMessage(expenseLedger.formatSummaryText({ bank: ldgIntent.bank || '', monthHint: ldgIntent.monthHint || 'current' }), { chatId, replyMarkup: ldgMarkup });
      return;
    }
  }

  // /chat 切回大肥鱼陪聊模式
  if (/^\/chat(@\w+)?$/i.test(trimmed)) {
    setHubTelegramTarget('chat');
    const on = notifier.config.telegram.sendVoice !== false;
    await notifier.sendTelegramMessage(`💬 已切回 Mac mini 大肥鱼陪聊模式（${on ? '🔊 外部语音：已开启' : '🔇 仅文字'}，随时发 /agy 切回反重力参谋）`, { chatId });
    return;
  }

  // /clip 跨端剪贴板共享
  if (/^\/clip(@\w+)?(?:\s+([\s\S]+))?$/i.test(trimmed)) {
    const m = trimmed.match(/^\/clip(@\w+)?(?:\s+([\s\S]+))?$/i);
    const content = String((m && m[2]) || '').trim();
    if (!content) {
      const cur = await readLocalClipboard();
      await notifier.sendTelegramMessage(
        cur ? `📋 Mac mini 当前剪贴板：\n${cur.slice(0, 3500)}` : '📋 当前剪贴板为空。发 /clip 内容 可直接写入 Mac mini 剪贴板。',
        { chatId }
      );
      return;
    }
    writeLocalClipboard(content);
    await notifier.sendTelegramMessage(`📋 已同步写入 Mac mini 剪贴板（${content.length} 字），可直接 Cmd+V 粘贴～`, { chatId });
    return;
  }

  // /home & /ac 智能家居控制（Home Assistant / 小米 Hub）
  if (/^\/home(@\w+)?(?:\s+([\s\S]+))?$/i.test(trimmed)) {
    const m = trimmed.match(/^\/home(@\w+)?(?:\s+([\s\S]+))?$/i);
    const arg = String((m && m[2]) || '').trim();
    try {
      if (!arg) {
        const dash = await smartHome.buildDashboard();
        await notifier.sendTelegramMessage(dash.text, {
          chatId,
          replyMarkup: dash.buttons.length ? { inline_keyboard: dash.buttons } : undefined,
        });
        return;
      }
      const actM = arg.match(/^(.+?)\s+(on|off|toggle|开|关|切换)$/i);
      const query = actM ? actM[1].trim() : arg;
      const rawAct = actM ? actM[2].toLowerCase() : 'toggle';
      const act = (rawAct === 'on' || rawAct === '开') ? 'on' : ((rawAct === 'off' || rawAct === '关') ? 'off' : 'toggle');
      const r = await smartHome.toggleOrSet(query, act);
      await notifier.sendTelegramMessage(
        r.ok ? `🏠 ${r.actionText}「${(r.entity.attributes && r.entity.attributes.friendly_name) || r.entity.entity_id}」` : `⚠️ ${r.error}`,
        { chatId }
      );
    } catch (err) {
      await notifier.sendTelegramMessage('智能家居请求失败：' + ((err && err.message) || err), { chatId });
    }
    return;
  }

  if (/^\/ac(@\w+)?(?:\s+([\s\S]+))?$/i.test(trimmed)) {
    const m = trimmed.match(/^\/ac(@\w+)?(?:\s+([\s\S]+))?$/i);
    const arg = String((m && m[2]) || '').trim();
    try {
      const r = await smartHome.controlClimate(arg);
      await notifier.sendTelegramMessage(r.ok ? r.text : `⚠️ ${r.error}`, { chatId });
    } catch (err) {
      await notifier.sendTelegramMessage('调节空调失败：' + ((err && err.message) || err), { chatId });
    }
    return;
  }

  // /quake（含 /quake_test）日本地震速报实况与全屋避险演练
  if (/^\/quake(?:_(test))?(@\w+)?(?:\s+([\s\S]+))?$/i.test(trimmed)) {
    const m = trimmed.match(/^\/quake(?:_(test))?(@\w+)?(?:\s+([\s\S]+))?$/i);
    const sub = String((m && m[1]) || '').toLowerCase();
    const arg = String((m && m[3]) || '').trim().toLowerCase();
    if (sub === 'test' || arg === 'test') {
      await handleQuakeEmergency(jpLifeGuard.buildTestQuakeAlert());
      return;
    }
    try {
      const txt = await jpLifeGuard.fetchRecentQuakes(4);
      await notifier.sendTelegramMessage(txt, {
        chatId,
        replyMarkup: { inline_keyboard: [[{ text: '🚨 演练地震避险播报', callback_data: 'ha:jp:quake_test' }, { text: '🚃 查关东电车', callback_data: 'ha:jp:train' }]] },
      });
    } catch (e) {
      await notifier.sendTelegramMessage('查询日本地震实况失败：' + ((e && e.message) || e), { chatId });
    }
    return;
  }

  // /train（含 /train_watch）东京/关东电车延误守门员
  if (/^\/train(?:_(watch))?(@\w+)?(?:\s+([\s\S]+))?$/i.test(trimmed)) {
    const m = trimmed.match(/^\/train(?:_(watch))?(@\w+)?(?:\s+([\s\S]+))?$/i);
    const sub = String((m && m[1]) || '').toLowerCase();
    const arg = String((m && m[3]) || '').trim();
    if (sub === 'watch' || /^watch\s+/i.test(arg)) {
      const lineQ = sub === 'watch' ? arg : arg.replace(/^watch\s+/i, '').trim();
      const r = jpLifeGuard.toggleWatchLine(lineQ);
      await notifier.sendTelegramMessage(
        r.ok
          ? `🚃 已${r.action === 'added' ? '新增' : '移除'}重点关注线路「${r.line}」\n当前关注：${r.watchLines.join('、') || '无'}`
          : `⚠️ ${r.error}`,
        { chatId }
      );
      return;
    }
    try {
      const txt = await jpLifeGuard.formatTrainStatusText();
      await notifier.sendTelegramMessage(txt, {
        chatId,
        replyMarkup: { inline_keyboard: [[{ text: '🔄 刷新电车状态', callback_data: 'ha:jp:train' }, { text: '🌧️ 看15分雨云', callback_data: 'ha:jp:rain' }]] },
      });
    } catch (e) {
      await notifier.sendTelegramMessage('拉取关东电车状态失败：' + ((e && e.message) || e), { chatId });
    }
    return;
  }

  // /rain 15 分钟级双点雨云雷达（白井出发 + 神保町/水道桥抵达时段天气推算 & 晾衣/带伞决策）
  if (/^\/rain(@\w+)?(?:\s+([\s\S]*))?$/i.test(trimmed)) {
    const m = trimmed.match(/^\/rain(@\w+)?(?:\s+([\s\S]*))?$/i);
    const etaArg = String((m && m[2]) || '').trim();
    try {
      const txt = await jpLifeGuard.formatRainRadarText(etaArg);
      await notifier.sendTelegramMessage(txt, {
        chatId,
        replyMarkup: { inline_keyboard: [[{ text: '🔄 刷新双点雷达', callback_data: 'ha:jp:rain' }, { text: '🚃 查通勤主干线', callback_data: 'ha:jp:train' }]] },
      });
    } catch (e) {
      await notifier.sendTelegramMessage('拉取雨云雷达失败：' + ((e && e.message) || e), { chatId });
    }
    return;
  }

  // /power 6 路 Tapo P110M 功耗与日本电费看板
  if (/^\/power(@\w+)?(?:\s+[\s\S]*)?$/i.test(trimmed)) {
    const r = await smartHome.buildPowerCostReport(31);
    await notifier.sendTelegramMessage(r.text, {
      chatId,
      replyMarkup: {
        inline_keyboard: [
          [{ text: '🔄 刷新6路功耗', callback_data: 'ha:jp:power' }, { text: '💨 吹发护闸', callback_data: 'ha:hair:start' }],
          [{ text: '🏠 智能家居面板', callback_data: 'ha:refresh' }],
        ],
      },
    });
    return;
  }

  // /hair（含 /hair_done /hair_status）401 室吹头发动态算载 40A 护闸模式
  if (/^\/hair(?:_(done|status|extend))?(@\w+)?(?:\s+([\s\S]+))?$/i.test(trimmed)) {
    const m = trimmed.match(/^\/hair(?:_(done|status|extend))?(@\w+)?(?:\s+([\s\S]+))?$/i);
    const sub = String((m && m[1]) || '').toLowerCase();
    const arg = String((m && m[3]) || '').trim();
    let act = sub || 'start';
    let durMin = 12;
    if (!sub && /^(?:done|off|stop|end|恢复|结束|完了)$/i.test(arg)) act = 'done';
    else if (!sub && /^(?:status|状态|查看)$/i.test(arg)) act = 'status';
    else if (/^\d{1,2}$/.test(arg)) durMin = Number(arg);
    await executeHairGuard(act, { durationMin: durMin, speakLocal: true, chatId, notifier });
    return;
  }

  // 口语触发吹头发护闸模式 / 吹完恢复空调（Telegram 陪聊态生效）
  if (getHubTelegramTarget() === 'chat' && !trimmed.startsWith('/')) {
    if (/(?:我要|准备|打算|去|开始|马上)?(?:吹|烘干|烘一下|吹干)(?:个|一下)?头发|开吹风机|吹发护闸/i.test(trimmed)) {
      const minM = trimmed.match(/(\d{1,2})\s*(?:分钟|分)/);
      await executeHairGuard('start', { durationMin: minM ? Number(minM[1]) : 12, speakLocal: true, chatId, notifier });
      return;
    }
    const hgSt = smartHome.getHairGuardStatus();
    if (/(?:头发)?(?:吹|烘)完(?:了|啦)?|关吹风机|(?:吹完|护闸)恢复空调/i.test(trimmed) && (hgSt.active || /头发|吹风机|护闸/.test(trimmed))) {
      await executeHairGuard('done', { speakLocal: true, chatId, notifier });
      return;
    }
  }

  // /print（含 /print_ink /print_clean）Epson EW-056A 远程打印与墨盒监控
  if (/^\/print(?:_(ink|clean))?(@\w+)?(?:\s+([\s\S]+))?$/i.test(trimmed)) {
    const m = trimmed.match(/^\/print(?:_(ink|clean))?(@\w+)?(?:\s+([\s\S]+))?$/i);
    const sub = String((m && m[1]) || '').toLowerCase();
    const arg = String((m && m[3]) || '').trim();
    const kb = [[
      { text: '🖨️ 刷新墨盒余量', callback_data: 'ha:printer:ink' },
      { text: '🧹 4色防堵头养护', callback_data: 'ha:printer:clean' },
    ]];
    if (sub === 'clean' || /^clean|养护|洗头$/i.test(arg)) {
      const r = await printerCtrl.printNozzleMaintenancePage();
      await notifier.sendTelegramMessage(r.ok ? `🧹 已下发 4 色防堵头养护单到 ${r.printer}！` : `⚠️ ${r.error}`, { chatId });
      return;
    }
    if (sub === 'ink' || !arg || /^ink|status|墨盒$/i.test(arg)) {
      await notifier.sendTelegramMessage(await printerCtrl.formatStatusText(), { chatId, replyMarkup: { inline_keyboard: kb } });
      return;
    }
    const r = await printerCtrl.printTextNote(arg, '大肥鱼远程打印');
    await notifier.sendTelegramMessage(r.ok ? `🖨️ 已发送文本到 ${r.printer} 打印啦！` : `⚠️ ${r.error}`, { chatId });
    return;
  }

  // /xbox（含 /xbox_on /xbox_off）Xbox Series X 远程控制
  if (/^\/xbox(?:_(on|off|status))?(@\w+)?(?:\s+([\s\S]+))?$/i.test(trimmed)) {
    const m = trimmed.match(/^\/xbox(?:_(on|off|status))?(@\w+)?(?:\s+([\s\S]+))?$/i);
    const sub = String((m && m[1]) || '').toLowerCase();
    const arg = String((m && m[3]) || '').trim();
    const act = sub || arg || 'status';
    const r = await smartHome.controlXbox(act);
    await notifier.sendTelegramMessage(r.ok ? r.text : `⚠️ ${r.error}`, {
      chatId,
      replyMarkup: r.buttons ? { inline_keyboard: r.buttons } : undefined,
    });
    return;
  }

  // /ns2 Nintendo Switch 2 底座功耗状态感知
  if (/^\/ns2(@\w+)?(?:\s+([\s\S]+))?$/i.test(trimmed)) {
    const r = await smartHome.controlNs2();
    await notifier.sendTelegramMessage(r.ok ? r.text : `⚠️ ${r.error}`, { chatId });
    return;
  }

  // /clean 扫地机器人控制（小米扫地机 / HA vacuum）
  if (/^\/clean(@\w+)?(?:\s+([\s\S]+))?$/i.test(trimmed)) {
    const m = trimmed.match(/^\/clean(@\w+)?(?:\s+([\s\S]+))?$/i);
    const arg = String((m && m[2]) || '').trim();
    try {
      const r = await smartHome.controlVacuum(arg);
      await notifier.sendTelegramMessage(r.ok ? r.text : `⚠️ ${r.error}`, {
        chatId,
        replyMarkup: r.buttons ? { inline_keyboard: r.buttons } : undefined,
      });
    } catch (err) {
      await notifier.sendTelegramMessage('控制扫地机器人失败：' + ((err && err.message) || err), { chatId });
    }
    return;
  }

  // /status Mac mini 状态 + 台式机在线检测
  if (await gameDailyTracker.handleTelegramCommand({ chatId, text: trimmed, notifier })) return;
  if (/^\/sync_diff(@\w+)?$/i.test(trimmed)) {
    const r = await syncDiffGuard.runCheck({ manual: true });
    await notifier.sendTelegramMessage(syncDiffGuard.formatReport(r), {
      chatId,
      replyMarkup: { inline_keyboard: [[{ text: '🔄 重新比对', callback_data: 'syncdiff:run' }]] },
    });
    return;
  }
  if (/^\/status(@\w+)?$/i.test(trimmed)) {
    await notifier.sendTelegramMessage(await formatMacHubStatus(), { chatId });
    return;
  }

  if (/^\/meal_?plan(@\w+)?(?:\s+(\d{4}-\d{2}-\d{2}))?$/i.test(trimmed)) {
    const m = trimmed.match(/(\d{4}-\d{2}-\d{2})/);
    const plan = mealPlanner.generateDayPlan(m ? m[1] : undefined);
    await notifier.sendTelegramMessage(mealPlanner.formatPlanMessage(plan), { chatId });
    return;
  }
  if (/^\/pantry_?expiry(@\w+)?$/i.test(trimmed)) {
    const rep = healthFitness.listExpiringFoods({ withinDays: 30 });
    const txt = mealPlanner.formatExpiryAlert(rep) || `✅ 已登记保质期的 ${rep.totalTracked} 样食材目前均距到期 30 天以上，非常安全！`;
    await notifier.sendTelegramMessage(txt, { chatId });
    return;
  }

  // /say 外部声源 API + 多音箱分场景路由（支持 /say 床头|mr3|阵列|哈基米 <文案>）
  if (/^\/say(@\w+)?\s+([\s\S]+)/i.test(trimmed)) {
    let sentence = trimmed.replace(/^\/say(@\w+)?\s+/i, '').trim();
    let target = 'auto';
    let role = 'pet';
    let broadcastAll = false;
    let bypassSleepQuiet = false;
    if (/^(?:床头|s5|bedside)\s+/i.test(sentence)) {
      target = 'bedside';
      bypassSleepQuiet = true;
      sentence = sentence.replace(/^(?:床头|s5|bedside)\s+/i, '').trim();
    } else if (/^(?:阵列|全屋|array)\s+/i.test(sentence)) {
      target = 'array';
      broadcastAll = true;
      bypassSleepQuiet = true;
      sentence = sentence.replace(/^(?:阵列|全屋|array)\s+/i, '').trim();
    } else if (/^(?:mr3|漫步者)\s+/i.test(sentence)) {
      target = 'mr3';
      sentence = sentence.replace(/^(?:mr3|漫步者)\s+/i, '').trim();
    } else if (/^(?:老音箱|3\.5|wired)\s+/i.test(sentence)) {
      target = 'wired';
      sentence = sentence.replace(/^(?:老音箱|3\.5|wired)\s+/i, '').trim();
    }
    if (/^(?:哈基米|参谋|hakimi)\s+/i.test(sentence)) {
      role = 'advisor';
      sentence = sentence.replace(/^(?:哈基米|参谋|hakimi)\s+/i, '').trim();
    }
    const res = await speakOnMacSpeaker(sentence, { target, role, broadcastAll, bypassSleepQuiet, urgent: bypassSleepQuiet });
    const devLabel = Array.isArray(res.macDevices) && res.macDevices.length ? `（${res.macDevices.join(' + ')}）` : (res.relayedToPc ? '（台式机有线 MR3）' : '');
    await notifier.sendTelegramMessage(
      res.ok ? `🔊 已通过外部声源播报${devLabel}：「${sentence}」` : `⚠️ 播报失败：${res.error}`,
      { chatId }
    );
    return;
  }

  // /update 远程 git pull + 重启（交由 launchd KeepAlive 自动拉起）
  if (/^\/update(@\w+)?$/i.test(trimmed)) {
    await notifier.sendTelegramMessage('🔄 正在拉取最新代码并重启 Mac mini 大肥鱼中枢…', { chatId });
    execFile('git', ['pull', '--ff-only'], { cwd: path.resolve(__dirname, '..'), timeout: 20000 }, async (err, stdout, stderr) => {
      if (err) {
        await notifier.sendTelegramMessage('⚠️ git pull 失败：' + ((stderr || err.message || '').slice(0, 300)), { chatId });
        return;
      }
      await notifier.sendTelegramMessage('✅ 代码更新完成：\n' + String(stdout || 'Already up to date.').trim().slice(0, 400) + '\n即将重启恢复服务～', { chatId });
      setTimeout(() => process.exit(0), 800);
    });
    return;
  }

  if (/^\/restart(@\w+)?$/i.test(trimmed)) {
    try { hubRollbackManager.createSnapshot({ reason: 'telegram' }); } catch {}
    await notifier.sendTelegramMessage('收到，Mac mini 大肥鱼中枢已建好回滚点，这就重启，10 秒内自动恢复～', { chatId });
    setTimeout(() => process.exit(0), 700);
    return;
  }
  const rbHubM = trimmed.match(/^\/rollback(?:@\w+)?(?:\s+(.*))?$/i);
  if (rbHubM) {
    const arg = String(rbHubM[1] || '').trim();
    if (!arg || /^(list|ls|状态|列表)$/i.test(arg)) {
      const card = hubRollbackManager.formatListCard(hubConfig.petName);
      await notifier.sendTelegramMessage(card.text, { chatId, replyMarkup: card.replyMarkup || undefined });
      return;
    }
    const r = hubRollbackManager.restoreSnapshot(arg);
    if (!r || !r.ok) {
      await notifier.sendTelegramMessage(`⚠️ 回滚失败：${(r && r.error) || '未知错误'}`, { chatId });
      return;
    }
    await notifier.sendTelegramMessage(`⏪ 已恢复回滚点「${r.id}」（${r.restoredCount} 个文件），正在热重启 Mac mini 中枢…`, { chatId });
    setTimeout(() => process.exit(0), 700);
    return;
  }

  // /price 海外商品盯梢
  if (/^\/price(@\w+)?(?:\s+([\s\S]+))?$/i.test(trimmed)) {
    const pm = trimmed.match(/^\/price(@\w+)?(?:\s+([\s\S]+))?$/i);
    const pArg = String((pm && pm[2]) || '').trim();
    if (!pArg || /^list|列表$/i.test(pArg)) {
      const snap = priceWatch.getSnapshot();
      const rows = snap.items.length ? [[{ text: '🔄 全部立即复查', callback_data: 'pw:refresh:ALL' }]] : [];
      await notifier.sendTelegramMessage('🛍 海外商品盯梢：\n' + priceWatch.formatBriefText() + '\n\n用法：/price add <链接> [目标价] · /price refresh · /price del <序号>', {
        chatId,
        replyMarkup: rows.length ? { inline_keyboard: rows } : undefined,
      });
      return;
    }
    if (/^(?:refresh|刷新|复查)$/i.test(pArg)) {
      await priceWatch.refreshAll({ emitAlerts: false });
      await notifier.sendTelegramMessage('🛍 复查完成：\n' + priceWatch.formatBriefText(), { chatId });
      return;
    }
    const addM = pArg.match(/^(?:add\s+)?(https?:\/\/\S+)(?:\s+[¥￥$£€]?(\d+(?:\.\d{1,2})?))?/i);
    if (addM) {
      const res = await priceWatch.addItem({ url: addM[1].trim(), targetPrice: addM[2] ? Number(addM[2]) : null });
      await notifier.sendTelegramMessage(res.ok ? '✅ 已加入海外商品盯梢：\n' + priceWatch.formatItemSummary(res.item) : '⚠️ ' + (res.message || '添加失败'), { chatId });
      return;
    }
    const delM = pArg.match(/^(?:del|rm|remove|delete|删除|取消)\s+(.+)$/i);
    if (delM) {
      const r = priceWatch.removeItem(delM[1].trim());
      await notifier.sendTelegramMessage(r.ok ? '🛑 已停止盯梢：' + priceWatch.formatItemSummary(r.removed) : '未找到对应商品。', { chatId });
      return;
    }
  }

  if (getHubTelegramTarget() === 'chat' && /^https?:\/\//i.test(trimmed)) {
    const pwIntent = parsePriceWatchChatIntent(trimmed);
    if (pwIntent && pwIntent.action === 'add' && pwIntent.url) {
      const res = await priceWatch.addItem({ url: pwIntent.url, targetPrice: pwIntent.targetPrice });
      await notifier.sendTelegramMessage(res.ok ? '✅ 已加入海外商品盯梢：\n' + priceWatch.formatItemSummary(res.item) : '⚠️ ' + (res.message || '暂不支持'), { chatId });
      return;
    }
  }

  // /reminders & /remind
  if (/^\/reminders(@\w+)?$/i.test(trimmed) || (getHubTelegramTarget() === 'chat' && /^(?:看看|查一下|查看)?(?:我的|还有(?:哪些|啥)|我设了哪些)?(?:待办)?提醒(?:列表|事项)?[吗呢呀？?。]*$/i.test(trimmed))) {
    const list = reminderCenter.listUpcoming();
    if (!list.length) {
      await notifier.sendTelegramMessage('目前没有待触发的提醒～发 /remind 18:30 买牛奶 新建。', { chatId });
      return;
    }
    const lines = list.map((r, i) => `${i + 1}. ${r.dateTimeText} — ${r.label}`);
    const buttons = list.slice(0, 8).map((r, i) => ([{ text: `🗑 取消 #${i + 1}`, callback_data: 'rem:del:' + r.id }]));
    await notifier.sendTelegramMessage('当前待触发提醒：\n' + lines.join('\n'), { chatId, replyMarkup: { inline_keyboard: buttons } });
    return;
  }

  const parsedRem = (getHubTelegramTarget() === 'chat' || /^\/remind\b/i.test(trimmed))
    ? parseReminderText(trimmed, Date.now(), hubConfig.petName)
    : null;
  if (parsedRem) {
    const item = reminderCenter.add({ ...parsedRem, source: 'telegram-hub' });
    if (item) {
      await notifier.sendTelegramMessage(`⏰ 记好啦～会在 ${formatReminderWhen(item)} 提醒你：「${item.label}」`, {
        chatId,
        replyMarkup: { inline_keyboard: [[{ text: '🗑 撤销这条提醒', callback_data: 'rem:del:' + item.id }]] },
      });
      return;
    }
  }

  // /backups & /find & /backup
  if (/^\/backups(@\w+)?$/i.test(trimmed)) {
    const list = backupVault.list(10);
    await notifier.sendTelegramMessage(
      list.length ? '📦 Mac mini 最近备份：\n' + list.map((it, i) => `${i + 1}. [${it.timeText}] ${it.label}（${it.sizeText}）`).join('\n') : '📦 备份保险箱为空。',
      { chatId }
    );
    return;
  }
  const findM = trimmed.match(/^\/find(?:@\w+)?\s+(.+)$/i);
  if (findM) {
    const hits = backupVault.search(findM[1].trim(), 8);
    if (!hits.length) {
      await notifier.sendTelegramMessage('没找到相关备份哦～', { chatId });
      return;
    }
    const loaded = backupVault.readFile(hits[0].id);
    if (loaded) {
      const cap = `📦 ${loaded.record.label}（${loaded.record.timeText}）`;
      if (loaded.record.kind === 'photo') await notifier.sendTelegramPhoto(loaded.buffer, cap, { chatId });
      else await notifier.sendTelegramDocument(loaded.buffer, loaded.record.fileName, cap, { chatId });
    }
    return;
  }
  const bkM = trimmed.match(/^\/backup(?:@\w+)?\s+([\s\S]+)$/i);
  if (bkM) {
    const rec = backupVault.saveTextNote(bkM[1].trim());
    await notifier.sendTelegramMessage(`✅ 文字已备份到 Mac mini 保险箱：${rec.fileName}（${rec.sizeText}）`, { chatId });
    return;
  }

  // 统一扩展指令（/brief /market /game /today /cal /route /weather /search /sleep /shutdown /notify /logs /voice条）
  try {
    if (await telegramBotExt.handleCommand({ chatId, text: trimmed, voice, notifier })) {
      return;
    }
  } catch (extErr) {
    log('telegramBotExt.handleCommand error: ' + ((extErr && extErr.stack) || (extErr && extErr.message) || extErr));
    if (/^\//.test(trimmed)) {
      await notifier.sendTelegramMessage('扩展指令执行出错：' + ((extErr && extErr.message) || 'unknown'), { chatId });
      return;
    }
  }

  // /qq_* + 自然语言热重启 Mac mini 隔离 QQ 机器人（状态、热重启、急停、白名单、记忆查看与 Fu 介绍）
  const RESTART_QQ_BOT_RE = /^(?:(?:大肥鱼|小肥鱼|哈基米|你)[,，\s]*)?(?:请|帮我|麻烦|赶紧|快)?(?:把)?(?:(?:QQ|qq)\s*(?:沙盒)?(?:机器人|大肥鱼|小号|bot)|(?:群|QQ群|qq群)\s*(?:机器人|bot))(?:卡住了|卡了|抽风了|有点卡)?(?:给我|帮我)?(?:热重启|重启|重新启动|重开|刷新)(?:一下|下|吧)?[吧呀呢哦~～!！。.]*$|^(?:(?:大肥鱼|小肥鱼|哈基米|你)[,，\s]*)?(?:请|帮我|麻烦|赶紧|快)?(?:热重启|重启|重新启动|重开)(?:一下|下)?(?:那个|一下)?(?:(?:QQ|qq)\s*(?:沙盒)?(?:机器人|大肥鱼|小号|bot)|(?:群|QQ群|qq群)\s*(?:机器人|bot))[吧呀呢哦~～!！。.]*$/i;
  if (/^\/qq_(status|mute|allow|mem|fu_intro|restart)(?:@\w+)?(?:\s+([\s\S]+))?$/i.test(trimmed) || RESTART_QQ_BOT_RE.test(trimmed)) {
    const qm = trimmed.match(/^\/qq_(status|mute|allow|mem|fu_intro|restart)(?:@\w+)?(?:\s+([\s\S]+))?$/i);
    const sub = qm ? String(qm[1] || '').toLowerCase() : 'restart';
    const arg = qm ? String(qm[2] || '').trim() : '';
    const callQq = async (p, method = 'GET', body = null) => {
      try {
        const res = await fetch(`http://127.0.0.1:18798${p}`, {
          method,
          headers: body ? { 'Content-Type': 'application/json' } : undefined,
          body: body ? JSON.stringify(body) : undefined,
          signal: AbortSignal.timeout(8000),
        });
        return await res.json();
      } catch (e) {
        return { ok: false, error: (e && e.message) || 'qq-brain-offline' };
      }
    };
    const qqMarkup = {
      inline_keyboard: [
        [
          { text: '♻️ 热重启 QQ 机器人', callback_data: 'qq:restart' },
          { text: '🔇/🔊 切换全局急停', callback_data: 'qq:mute' },
        ],
        [
          { text: '🔄 强刷脱敏记忆', callback_data: 'qq:sync_mem' },
          { text: '📊 刷新 QQ 状态', callback_data: 'qq:status' },
        ],
        [
          { text: '🤝 发 Fu 自我介绍', callback_data: 'qq:fu_intro' },
        ],
      ],
    };
    if (sub === 'restart') {
      try {
        const uid = typeof process.getuid === 'function' ? process.getuid() : 501;
        await new Promise((resolve, reject) => {
          execFile('launchctl', ['kickstart', '-k', `gui/${uid}/com.fishpet.qqbot`], { timeout: 10000 }, (err) => {
            if (err) reject(err);
            else resolve();
          });
        });
        await notifier.sendTelegramMessage('♻️ 已向 Mac mini 发出 **QQ 沙盒机器人热重启** 指令（`com.fishpet.qqbot`），约 2~3 秒后自动重连上线并回报状态～', { chatId, replyMarkup: qqMarkup });
      } catch (e) {
        await notifier.sendTelegramMessage(`⚠️ 热重启 QQ 机器人失败：${(e && e.message) || e}`, { chatId, replyMarkup: qqMarkup });
      }
      return;
    }
    if (sub === 'mute') {
      const r = await callQq('/api/mute', 'POST', arg ? { groupId: arg, muted: true } : {});
      await notifier.sendTelegramMessage(
        r.ok
          ? (arg ? `🔇 QQ 群 ${arg} 已静音急停` : (r.globalMuted ? '🔇 QQ 机器人已全局急停静音' : '🔊 QQ 机器人已解除全局静音'))
          : `⚠️ QQ 机器人未响应：${r.error || '离线'}`,
        { chatId, replyMarkup: qqMarkup },
      );
      return;
    }
    if (sub === 'allow') {
      if (!arg) {
        await notifier.sendTelegramMessage('用法：`/qq_allow 群号`（加入白名单）或 `/qq_allow del 群号`（移出白名单）', { chatId });
        return;
      }
      const isDel = /^(?:del|rm|remove|-)\s+/i.test(arg);
      const gid = arg.replace(/^(?:del|rm|remove|-)\s+/i, '').trim();
      const r = await callQq('/api/whitelist', 'POST', isDel ? { removeGroup: gid } : { addGroup: gid });
      await notifier.sendTelegramMessage(
        r.ok ? `✅ QQ 群白名单已更新：${(r.allowedGroups || []).join(', ') || '（空）'}` : `⚠️ 操作失败：${r.error}`,
        { chatId, replyMarkup: qqMarkup },
      );
      return;
    }
    if (sub === 'mem') {
      const r = await callQq('/api/memory/group', 'GET');
      const list = (r && r.data && r.data.memories) || [];
      const body = list.length
        ? `🧠 QQ 群脱敏公共记忆池（共 ${list.length} 条，更新时间 ${(r.data.updatedAt || '').slice(0, 19)}）：\n` + list.slice(-10).map((x, i) => `${i + 1}. ${x}`).join('\n')
        : '🧠 当前群脱敏记忆池为空。';
      await notifier.sendTelegramMessage(body.slice(0, 3800), { chatId, replyMarkup: qqMarkup });
      return;
    }
    if (sub === 'fu_intro') {
      const r = await callQq('/api/fu/intro', 'POST', { force: true });
      await notifier.sendTelegramMessage(r.ok ? '🤝 已向 fu 发送大肥鱼 QQ 功能自我介绍！' : `⚠️ 发送失败（请确认小号已登录并加上 fu 好友）：${r.error || ''}`, { chatId });
      return;
    }
    const st = await callQq('/api/status', 'GET');
    if (!st.ok) {
      await notifier.sendTelegramMessage(`⚠️ QQ 机器人大脑暂未响应：${st.error || '离线'}`, { chatId });
      return;
    }
    const textOut = [
      `🐧 QQ 沙盒机器人「${st.botNickname}」状态面板`,
      `• 协议连接：${st.onebotConnected ? `在线 ✅（小号 ${st.botSelfId || '已连'}）` : '等待扫码登录 ⏳（http://192.168.1.11:3080/）'}`,
      `• 模型链路：Gemini(${st.llm && st.llm.geminiMode}) → DeepSeek(${st.llm && st.llm.deepseekReady ? '✅' : '—'}) → GLM(${st.llm && st.llm.glmReady ? '✅' : '—'})`,
      `• 静音状态：${st.globalMuted ? '全局急停中 🔇' : '正常响应 🔊'}${st.mutedGroups && st.mutedGroups.length ? `（单群静音：${st.mutedGroups.join(',')}）` : ''}`,
      `• 群白名单：${st.groupWhitelistEnabled ? `开启（${(st.allowedGroups || []).join(', ') || '暂未添加群'}）` : '开放'}`,
      `• 待审超限内容：${st.pendingReviews || 0} 条｜脱敏记忆：群 ${st.lastMemorySync ? st.lastMemorySync.groupCount : 0} 条 / 主人私聊 ${st.lastMemorySync ? st.lastMemorySync.ownerCount : 0} 条`,
      `• Fu 专属助手：提醒 ${st.fu ? st.fu.activeReminders : 0}｜快递 ${st.fu ? st.fu.activeParcels : 0}｜已自我介绍 ${st.fu && st.fu.introSentAt ? '✅' : '待加好友自动发'}`,
    ].join('\n');
    await notifier.sendTelegramMessage(textOut, { chatId, replyMarkup: qqMarkup });
    return;
  }

  // /smoke 吸烟记录与控烟统计（支持 /smoke、/smoke +1、/smoke 品牌、/smoke undo）
  if (/^\/smoke(?:@\w+)?(?:\s+([\s\S]+))?$/i.test(trimmed)) {
    const sm = trimmed.match(/^\/smoke(?:@\w+)?(?:\s+([\s\S]+))?$/i);
    const arg = String((sm && sm[1]) || '').trim();
    const smokeMarkup = {
      inline_keyboard: [[
        { text: '🚬 +1 支（中南海 8mg）', callback_data: 'ha:smoke:add' },
        { text: '↩️ 撤销上一支', callback_data: 'ha:smoke:undo' },
      ]],
    };
    if (/^(undo|撤销|取消|-1)$/i.test(arg)) {
      const r = healthFitness.undoLastSmoke();
      await notifier.sendTelegramMessage(r.ok ? `↩️ 已撤销上一支记录，今日剩余 **${r.summary.todayCount} 支**。` : `⚠️ ${r.error}`, { chatId, replyMarkup: smokeMarkup });
      return;
    }
    if (/^(\+?\d+|1|记|抽|来一支)/i.test(arg) || (arg && !/^(stat|status|查|看|统计)$/i.test(arg))) {
      const cntM = arg.match(/^\+?(\d+)\s*(.*)$/);
      const cnt = cntM ? Number(cntM[1]) : 1;
      const brand = (cntM ? cntM[2] : arg).replace(/^(\+?1|记|抽|来一支|支|本)\s*/i, '').trim() || '中南海 8mg';
      const r = healthFitness.logSmoke({ count: cnt, brand, source: 'telegram' });
      const s = r.summary;
      const times = (s.todayLogs || []).map((x, i) => `#${i + 1} ${x.hm}${x.gapMin != null ? `(+${x.gapMin >= 60 ? Math.floor(x.gapMin / 60) + 'h' + (x.gapMin % 60) + 'm' : x.gapMin + 'm'})` : ''}`).join(' · ');
      await notifier.sendTelegramMessage(`🚬 已记下今日第 **${s.todayCount} 支**（${brand}）\n• 今日时间线：${times}\n• 近7日日均：${s.weekAvg} 支/天`, { chatId, replyMarkup: smokeMarkup });
      return;
    }
    const s = healthFitness.getSmokingSummary();
    const times = (s.todayLogs || []).length
      ? s.todayLogs.map((x, i) => `• #${i + 1} ${x.hm} · ${x.brand}${x.tarMg != null ? `（T:${x.tarMg}mg${x.nicotineMg != null ? `/N:${x.nicotineMg}mg` : ''}）` : ''}${x.gapMin != null ? ` · 间隔 ${x.gapMin >= 60 ? Math.floor(x.gapMin / 60) + '小时' + (x.gapMin % 60) + '分' : x.gapMin + '分钟'}` : ''}`).join('\n')
      : '• 今日暂无吸烟记录';
    const tnLine = s.todayTarMg > 0 ? `\n• 今日累计摄入：タール **${s.todayTarMg} mg** ｜ ニコチン **${s.todayNicotineMg} mg**` : '';
    await notifier.sendTelegramMessage(`🚬 今日吸烟记录（${s.today}）：共 **${s.todayCount} 支**${tnLine}\n${times}\n• 近7日累计：${s.weekCount} 支（日均 ${s.weekAvg} 支）`, { chatId, replyMarkup: smokeMarkup });
    return;
  }

  // /food 检索常吃食物与调料营养数据库
  if (/^\/food(?:@\w+)?(?:\s+([\s\S]+))?$/i.test(trimmed)) {
    const fm = trimmed.match(/^\/food(?:@\w+)?(?:\s+([\s\S]+))?$/i);
    const q = String((fm && fm[1]) || '').trim();
    const res = healthFitness.searchFoodLibrary({ query: q });
    if (!res.items.length) {
      await notifier.sendTelegramMessage(q ? `📚 食物库里暂未搜到「${q}」，把营养表拍给我就能立刻建档哦～` : '📚 食物库还是空的，发包装营养表照片给我即可建档！', { chatId });
      return;
    }
    const lines = [`📚 常吃食物与调料营养库（共命中 ${res.items.length} 条${q ? ` · 关键词「${q}」` : ''}）`];
    for (const it of res.items.slice(0, 12)) {
      const saltTxt = it.saltG != null ? ` · 盐 ${it.saltG}g` : '';
      const sugarTxt = it.sugarG != null ? ` · 糖 ${it.sugarG}g` : '';
      lines.push(`• [${it.category}] ${it.name}${it.brand ? `（${it.brand}）` : ''} — ${it.servingLabel}：${it.kcalPerServing} kcal（P ${it.proteinG}g / C ${it.carbsG}g / F ${it.fatG}g${sugarTxt}${saltTxt}）`);
    }
    lines.push('', '💡 在 J.A.R.V.I.S.「🩺 健康管理」分页可按分类筛选、检索并一键按份数记入今日饮食！');
    await notifier.sendTelegramMessage(lines.join('\n'), { chatId });
    return;
  }

  // /jarvis 快速打开 J.A.R.V.I.S. 控制台入口
  if (/^\/jarvis(?:@\w+)?(?:\s+.*)?$/i.test(trimmed)) {
    const on = notifier.config.telegram.sendVoice !== false;
    await notifier.sendTelegramMessage(
      `⚡ J.A.R.V.I.S. 全屋智能控制中枢在线\n`
      + `• 外网 / Tailscale：https://ajaymac-mini.tail0429d3.ts.net/\n`
      + `• 局域网直连：http://192.168.1.11:18790/\n`
      + `• /chat 语音朗读：${on ? '🔊 已开启' : '🔇 已关闭'}（/voice_on /voice_off）`,
      {
        chatId,
        noJarvisBtn: true,
        replyMarkup: {
          inline_keyboard: [
            [{ text: '⚡ 进入 J.A.R.V.I.S.（Tailscale）↗', url: 'https://ajaymac-mini.tail0429d3.ts.net/' }],
            [{
              text: on ? '🔇 关闭 /chat 语音朗读' : '🔊 开启 /chat 语音朗读',
              callback_data: 'tgvoice:' + (on ? 'off' : 'on'),
            }],
          ],
        },
      }
    );
    return;
  }

  // /voice /voice_on /voice_off /chat_voice 开关 & 声线切换控制中心（含 Telegram + 语音播报双回报）
  if (/^\/(?:voice|chat_voice)(?:_(on|off))?(?:@\w+)?(?:\s+(.*))?$/i.test(trimmed)) {
    const vm = trimmed.match(/^\/(?:voice|chat_voice)(?:_(on|off))?(?:@\w+)?(?:\s+(.*))?$/i);
    const sub = String((vm && vm[1]) || '').trim().toLowerCase();
    const arg = String((vm && vm[2]) || '').trim().toLowerCase();
    if (sub === 'on' || /^(on|true|open|enable|开|开启|打开)$/i.test(arg)) {
      await applyHubChatVoiceToggle(true, { chatId, notifier, source: 'cmd' });
      return;
    }
    if (sub === 'off' || /^(off|0|false|close|disable|关|关闭|静音)$/i.test(arg)) {
      await applyHubChatVoiceToggle(false, { chatId, notifier, source: 'cmd' });
      return;
    }
    if (/^(1|2|3|old|旧|旧版)$/i.test(arg)) {
      const idxMap = { '1': 0, '2': 1, '3': 2, old: 3, '旧': 3, '旧版': 3 };
      const st = getVoicePresetsState();
      const target = st.voicePresets[idxMap[arg]];
      if (target) {
        const res = await switchActiveVoice({ role: 'pet', voiceId: target.id, testSpeak: true });
        const card = buildVoiceCommandCard();
        await notifier.sendTelegramMessage(
          `✅ 大肥鱼已切到：${target.name}${res.pcSynced ? '（双端已热同步）' : '（Mac 已生效，台式机离线）'}\n\n` + card.text,
          { chatId, replyMarkup: card.replyMarkup }
        );
        return;
      }
    }
    const card = buildVoiceCommandCard();
    await notifier.sendTelegramMessage(card.text, { chatId, replyMarkup: card.replyMarkup });
    return;
  }

  // 口语触发开关 /chat 语音朗读
  if (/^(?:帮我|请)?(?:开启|打开|恢复|启用)(?:一下)?(?:\s*\/chat\s*)?(?:陪聊)?语音朗读[吧啊呀哦~～]*$/i.test(trimmed)) {
    await applyHubChatVoiceToggle(true, { chatId, notifier, source: 'nl' });
    return;
  }
  if (/^(?:帮我|请)?(?:关闭|关掉|停用|静音)(?:一下)?(?:\s*\/chat\s*)?(?:陪聊)?语音朗读[吧啊呀哦~～]*$/i.test(trimmed)) {
    await applyHubChatVoiceToggle(false, { chatId, notifier, source: 'nl' });
    return;
  }

  // 《鸣潮》周年庆 648 双倍购买确认 & 状态查询（一次确认即永久终止本周期全部提醒）
  if (/^(?:\/wuwa648(?:_done|_reset)?(?:@\w+)?|(?:我)?(?:已经|已)?买(?:了|完)?鸣潮\s*648\s*双倍(?:了)?|鸣潮\s*648\s*双倍(?:已经|已)?买(?:了|完)?|鸣潮双倍(?:已经|已)?买(?:了|完)?|648\s*双倍(?:已经|已)?买(?:了|完)?|查鸣潮\s*648\s*(?:双倍)?提醒)[！!~～。.]*$/i.test(trimmed)) {
    if (/^\/wuwa648_reset/i.test(trimmed)) {
      const st = resetWuwaDouble648Watch();
      await notifier.sendTelegramMessage(`🔄 已重新开启《鸣潮》${st.cycle} 周年庆 648 双倍提醒（前瞻 + 实装前），确认买了就自动终止。`, { chatId });
      return;
    }
    if (/^\/wuwa648(?:@\w+)?$|^查鸣潮/i.test(trimmed)) {
      const st = loadWuwaDouble648Watch();
      const statusText = st.purchased
        ? `✅ 《鸣潮》648 双倍提醒已终止（已于 ${new Date(st.purchasedAt).toLocaleString('zh-CN', { timeZone: 'Asia/Tokyo' })} 确认购买）。`
        : [
            `💎 《鸣潮》周年庆 648 双倍提醒（守护中 · ${st.cycle}）`,
            `• 状态：未购买，持续监听《鸣潮》周年庆前瞻与实装公告`,
            `• 兜底节点：前瞻期（${st.fallbackDates.livestream.join(' / ')}）+ 实装前（${st.fallbackDates.preRelease.join(' / ')}）`,
            `• 只要确认买过一次，点击下方按钮或直接说「鸣潮648双倍买了」即永久终止本轮提醒～`,
          ].join('\n');
      const markup = st.purchased ? undefined : {
        inline_keyboard: [[{ text: '✅ 我已买鸣潮648双倍（永久终止提醒）', callback_data: 'wuwa648:bought' }]],
      };
      await notifier.sendTelegramMessage(statusText, { chatId, replyMarkup: markup });
      return;
    }
    markWuwaDouble648Purchased('telegram-text');
    await notifier.sendTelegramMessage('✅ 收到！已记录你买完《鸣潮》648 双倍（月相×6480），本周期周年庆前瞻与实装前提醒已全部永久终止～', { chatId });
    return;
  }

  // 常驻反重力首席参谋模式：普通文字直达 Mac mini 上的 Antigravity
  if (!_fromAgyBridge && getHubTelegramTarget() === 'agy') {
    await agyBridge.runAndDeliver({
      chatId,
      prompt: trimmed,
      notifier,
      isLocked: true,
    });
    return;
  }

  // 普通自然语言陪聊（内置口语邮箱/快递 + 护理手册 + 持仓/锁盈哨兵 + 提醒确认 + 全域智能上下文 + 外部声源语音）
  const mpIntent = parseMailParcelChatIntent(trimmed);
  if (mpIntent && mailParcel) {
    if (mpIntent.domain === 'parcel' && mpIntent.action === 'done') {
      const r = mailParcel.markParcelDone(mpIntent.query, true);
      await notifier.sendTelegramMessage(r.ok ? `✅ 已标记签收完成：${r.parcel.itemName}（${r.parcel.trackingNo}）` : '⚠️ 没找到对应在途快递，发 /pkg 看序号吧～', { chatId });
      return;
    }
    if (mpIntent.domain === 'parcel' && (mpIntent.action === 'list' || mpIntent.action === 'list_detailed')) {
      await mailParcel.hydrateParcelSummaries();
      await notifier.sendTelegramMessage('📦 在途快递追踪：\n\n' + mailParcel.formatParcelsBriefText(), { chatId, replyMarkup: { inline_keyboard: [[{ text: '🔄 刷新全部物流', callback_data: 'pkg:refresh:ALL' }, { text: '✉️ 扫 Gmail', callback_data: 'mp:clean' }]] } });
      return;
    }
    if (mpIntent.domain === 'parcel' && mpIntent.action === 'refresh') {
      await mailParcel.refreshAllParcels({ emitAlerts: false });
      await notifier.sendTelegramMessage('📦 快递最新状态：\n' + mailParcel.formatParcelsBriefText(), { chatId });
      return;
    }
    if (mpIntent.domain === 'parcel' && mpIntent.action === 'add') {
      const r = await mailParcel.addParcel({ trackingNo: mpIntent.trackingNo, carrier: mpIntent.carrier, itemName: mpIntent.itemName, source: 'manual', emitVoice: true });
      await notifier.sendTelegramMessage(r && r.ok ? (r.duplicate ? `💡 已自动去重：\n${r.duplicateVoice}\n${mailParcel.formatParcelLine(r.parcel)}` : `✅ 已加入快递追踪：\n${mailParcel.formatParcelLine(r.parcel)}`) : `⚠️ ${(r && r.error) || '录入失败'}`, { chatId });
      return;
    }
    if (mpIntent.domain === 'mail') {
      if (mpIntent.action === 'digest') {
        const r = mailParcel.flushMailDigestNow({ slotLabel: '手动提前汇报', emitAlert: false, clearQueue: true });
        await notifier.sendTelegramMessage(r.text, { chatId });
        return;
      }
      const r = await mailParcel.scanGmailInbox({ days: 10, maxMessages: 25, createArchivePlan: true, emitAlerts: true });
      await notifier.sendTelegramMessage(mailParcel.formatArchivePreviewText(r), { chatId });
      return;
    }
  }
  if (/^(?:帮我|请)?(?:看看|发一下|查一下|打开)?(?:我的)?(?:早间|早上|晚间|晚上|睡前|洗完澡|每日)?(?:护肤|护发|洗护|造型|护理)(?:手册|步骤|流程|顺序|指南)$|^(?:认一下?瓶子|瓶身对照|防混对照|哪个瓶子是干嘛的)[吗呢呀？?。]*$/i.test(trimmed)) {
    const msg = /早|早上|出门/.test(trimmed)
      ? careGuide.formatMorningRoutine()
      : (/晚|睡前|洗澡/.test(trimmed) ? careGuide.formatEveningRoutine() : (/瓶|防混/.test(trimmed) ? careGuide.formatBottlesCheatsheet() : careGuide.formatAutoRoutine()));
    await notifier.sendTelegramMessage(msg, { chatId, replyMarkup: { inline_keyboard: careGuide.getCareButtons() } });
    return;
  }
  const pfIntent = parsePortfolioChatIntent(trimmed);
  if (pfIntent) {
    if (pfIntent.action === 'summary') {
      const qInfo = await portfolioTracker.ensureLiveQuotes({ forceFresh: true, symbolFilter: pfIntent.query });
      const rep = portfolioTracker.computeReport({ quotesMap: qInfo.map, jpyCnyRate: qInfo.jpyCnyRate, symbolFilter: pfIntent.query });
      await notifier.sendTelegramMessage('💰 持仓与实时收益：\n\n' + portfolioTracker.formatSummaryText(rep), { chatId });
      return;
    }
    if (pfIntent.action === 'trade') {
      const rec = portfolioTracker.recordTrade({ side: pfIntent.side, symbol: pfIntent.query, price: pfIntent.price, qty: pfIntent.qty, unit: pfIntent.unit, at: pfIntent.at, source: 'hub-chat' });
      await notifier.sendTelegramMessage(rec.ok ? `✅ 已记录：${rec.trade.name} ${rec.trade.qty}${rec.trade.unit} @ ${rec.trade.price}` : `⚠️ ${rec.error}`, { chatId });
      return;
    }
  }
  const grdIntent = parseGuardChatIntent(trimmed);
  if (grdIntent) {
    if (grdIntent.action === 'list') { await notifier.sendTelegramMessage('🛡 当前锁盈哨兵：\n\n' + profitGuard.formatListText(), { chatId }); return; }
    if (grdIntent.action === 'add') {
      const r = profitGuard.addRule(grdIntent);
      await notifier.sendTelegramMessage(r.ok ? `🛡 已开启 ${r.rule.name} 锁盈哨兵（激活 ${formatGuardMetric(r.rule.armValue, r.rule.metricType, r.rule.currency)}）` : `⚠️ ${r.error}`, { chatId });
      return;
    }
    if (grdIntent.action === 'remove') { const r = profitGuard.removeRule(grdIntent.query); await notifier.sendTelegramMessage(r.ok ? `🗑 已移除 ${r.removed.name} 哨兵` : `⚠️ ${r.error}`, { chatId }); return; }
    if (grdIntent.action === 'pause') { const r = profitGuard.pauseRule(grdIntent.query); await notifier.sendTelegramMessage(r.ok ? `⏸ 已暂停 ${r.rule.name} 哨兵` : `⚠️ ${r.error}`, { chatId }); return; }
    if (grdIntent.action === 'rearm') { const r = profitGuard.rearmRule(grdIntent.query); await notifier.sendTelegramMessage(r.ok ? `🔄 已重防 ${r.rule.name} 哨兵` : `⚠️ ${r.error}`, { chatId }); return; }
  }

  try {
    const pendingRems = reminderCenter.listPendingAck();
    const ack = matchReminderAckReply(trimmed, pendingRems, hubConfig.petName);
    if (ack && ack.matched && ack.items.length) {
      for (const it of ack.items) { reminderCenter.confirm(it.id); reminderCenter.acknowledge(it.id); }
      await notifier.sendTelegramMessage('好哒～已帮你确认「' + ack.items.map((x) => x.label).join('、') + '」啦！', { chatId });
      return;
    }
  } catch {}

  const reply = await runCompanionChat(trimmed, 'Telegram');
  await notifier.sendTelegramMessage(reply, { chatId });
  if (notifier.config.telegram.sendVoice !== false) {
    const audioRes = await synthesizeExternalVoice(reply);
    if (audioRes && audioRes.audio) {
      await notifier.sendTelegramAudio(audioRes.audio, hubConfig.petName + '回复', { chatId, mime: audioRes.mime });
    }
  }
}

async function handleTelegramCallback({ chatId, messageId, text, callbackQueryId, data, notifier }) {
  if (String(data || '') === 'wuwa648:bought') {
    const st = markWuwaDouble648Purchased('telegram-button');
    await notifier.answerCallbackQuery(callbackQueryId, '已确认购买，提醒已永久终止 ✅');
    await notifier.sendTelegramMessage(
      `✅ 已确认购买《鸣潮》648 双倍（${st.cycle}）！后续周年庆前瞻与实装前的所有提醒已全部永久终止～`,
      { chatId }
    );
    return;
  }
  if (String(data || '').startsWith('qqrev:')) {
    const [, act, revId] = String(data || '').split(':');
    try {
      const res = await fetch('http://127.0.0.1:18798/api/review/action', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: revId, action: act }),
        signal: AbortSignal.timeout(8000),
      });
      const r = await res.json();
      await notifier.answerCallbackQuery(callbackQueryId, (r && r.message) ? r.message.slice(0, 120) : '已处理');
      await notifier.sendTelegramMessage((r && r.message) || '已处理审核条目', { chatId });
    } catch (e) {
      await notifier.answerCallbackQuery(callbackQueryId, 'QQ 机器人暂不可达');
    }
    return;
  }
  if (String(data || '').startsWith('qq:')) {
    const sub = String(data || '').slice(3);
    if (sub === 'restart') {
      await notifier.answerCallbackQuery(callbackQueryId, '正在热重启 QQ 机器人…');
      await handleTelegramCommand({ chatId, text: '/qq_restart', notifier });
      return;
    }
    if (sub === 'mute') {
      await notifier.answerCallbackQuery(callbackQueryId, '正在切换 QQ 急停状态…');
      await handleTelegramCommand({ chatId, text: '/qq_mute', notifier });
      return;
    }
    if (sub === 'sync_mem') {
      try {
        await fetch('http://127.0.0.1:18798/api/memory/sync', { method: 'POST', signal: AbortSignal.timeout(8000) });
      } catch {}
      await notifier.answerCallbackQuery(callbackQueryId, '已刷新脱敏记忆池 ✅');
      await handleTelegramCommand({ chatId, text: '/qq_status', notifier });
      return;
    }
    if (sub === 'fu_intro') {
      await notifier.answerCallbackQuery(callbackQueryId, '正在向 fu 发送介绍…');
      await handleTelegramCommand({ chatId, text: '/qq_fu_intro', notifier });
      return;
    }
    await notifier.answerCallbackQuery(callbackQueryId, '已刷新 QQ 状态');
    await handleTelegramCommand({ chatId, text: '/qq_status', notifier });
    return;
  }
  if (String(data || '').startsWith('rb:')) {
    const snapId = String(data || '').slice(3).trim();
    const r = hubRollbackManager.restoreSnapshot(snapId);
    if (!r || !r.ok) {
      await notifier.answerCallbackQuery(callbackQueryId, (r && r.error) || '回滚失败');
      return;
    }
    await notifier.answerCallbackQuery(callbackQueryId, `已恢复 ${r.id}，正在重启…`);
    await notifier.sendTelegramMessage(`⏪ 已一键恢复回滚点「${r.id}」（${r.restoredCount} 个文件），正在热重启 Mac mini 中枢…`, { chatId });
    setTimeout(() => process.exit(0), 700);
    return;
  }
  if (data === 'qa:status') {
    await notifier.answerCallbackQuery(callbackQueryId, '已刷新质量门禁面板');
    await notifier.sendTelegramMessage(qaGate.formatStatusText(), {
      chatId,
      replyMarkup: {
        inline_keyboard: [[
          { text: '🔄 刷新门禁面板', callback_data: 'qa:status' },
          { text: '🧠 参谋状态', callback_data: 'agy:status' },
        ]],
      },
    });
    return;
  }

  if (await agyBridge.handleTelegramCallback({
    chatId,
    messageId,
    text,
    callbackQueryId,
    data,
    notifier,
    getTarget: getHubTelegramTarget,
    setTarget: setHubTelegramTarget,
    onSwitchChat: async () => {
      setHubTelegramTarget('chat');
      await notifier.sendTelegramMessage('💬 已切回 Mac mini 大肥鱼陪聊模式～', { chatId });
    },
  })) {
    return;
  }
  if (await deepSeekBalance.handleTelegramCallback({ chatId, callbackQueryId, data, notifier })) return;
  if (await telegramBotExt.handleCallback({ chatId, messageId, text, callbackQueryId, data, notifier })) return;
  if (await gameDailyTracker.handleTelegramCallback({ chatId, messageId, callbackQueryId, data, notifier })) return;
  const parts = String(data || '').split(':');

  if (parts[0] === 'syncdiff' && parts[1] === 'run') {
    await notifier.answerCallbackQuery(callbackQueryId, '🔄 正在比对 Mac ↔ 台式机…');
    const r = await syncDiffGuard.runCheck({ manual: true });
    await notifier.sendTelegramMessage(syncDiffGuard.formatReport(r), {
      chatId,
      replyMarkup: { inline_keyboard: [[{ text: '🔄 重新比对', callback_data: 'syncdiff:run' }]] },
    });
    return;
  }

  if (parts[0] === 'tgvoice') {
    const nextOn = parts[1] === 'on';
    await notifier.answerCallbackQuery(callbackQueryId, nextOn ? '已开启 /chat 语音朗读 🔊' : '已关闭 /chat 语音朗读 🔇');
    await applyHubChatVoiceToggle(nextOn, { chatId, notifier, messageId, oldText: text, source: 'button' });
    return;
  }

  if (parts[0] === 'voicepick') {
    const role = parts[1] === 'advisor' ? 'advisor' : 'pet';
    const voiceId = parts[2] || '';
    const res = await switchActiveVoice({ role, voiceId, testSpeak: true });
    if (res && res.ok) {
      await notifier.answerCallbackQuery(callbackQueryId, `已切换：${res.picked.short || res.picked.name}`);
      const card = buildVoiceCommandCard();
      await notifier.sendTelegramMessage(
        `✅ ${role === 'advisor' ? '🐱 哈基米' : '🐟 大肥鱼'}声线已切换为「${res.picked.name}」${res.pcSynced ? '（Mac + 台式机已同步生效）' : '（Mac 已生效）'}\n\n` + card.text,
        { chatId, replyMarkup: card.replyMarkup }
      );
    } else {
      await notifier.answerCallbackQuery(callbackQueryId, '切换失败，请重试');
    }
    return;
  }

  if (parts[0] === 'hubagyfile') {
    const act = parts[1] || '';
    const tok = parts[2] || '';
    const entry = hubPendingAgyAttachments.get(tok);
    if (!entry || entry.chatId !== String(chatId)) {
      await notifier.answerCallbackQuery(callbackQueryId, '该附件选择已过期或已处理 ⌛');
      return;
    }
    if (act === 'note') {
      if (getHubTelegramTarget() !== 'agy') setHubTelegramTarget('agy');
      entry.expiresAt = Date.now() + 10 * 60 * 1000;
      hubPendingAgyAttachmentNote.set(String(chatId), {
        token: tok,
        messageId: messageId || null,
        origText: text || '附件处理',
        expiresAt: entry.expiresAt,
      });
      await notifier.answerCallbackQuery(callbackQueryId, '✍️ 已切给哈基米，请直接发送备注（支持语音）');
      await notifier.sendTelegramMessage(
        '✍️ 已自动切至 🧠 哈基米（/agy）——请直接回复你要补充的备注或问题（文字或语音条均可，会自动附在这份附件上一起发给哈基米；发送 /cancel 可取消）：',
        {
          chatId,
          replyMarkup: {
            inline_keyboard: [[
              { text: '🧠 不加备注直接发', callback_data: 'hubagyfile:send:' + tok },
              { text: '❌ 取消丢弃', callback_data: 'hubagyfile:cancel:' + tok },
            ]],
          },
        }
      );
      return;
    }
    const existingWait = hubPendingAgyAttachmentNote.get(String(chatId));
    if (existingWait && existingWait.token === tok) hubPendingAgyAttachmentNote.delete(String(chatId));
    hubPendingAgyAttachments.delete(tok);
    if (act === 'cancel') {
      await notifier.answerCallbackQuery(callbackQueryId, '已取消');
      if (messageId) await notifier.editTelegramMessageText(chatId, messageId, (text || '附件处理') + '\n\n❌ 已取消丢弃').catch(() => {});
      return;
    }
    if (act === 'backup') {
      await notifier.answerCallbackQuery(callbackQueryId, `📦 正在批量存档（${entry.items.length} 份）…`);
      let okCount = 0;
      const savedNames = [];
      for (const it of entry.items) {
        const dl = await notifier.downloadTelegramFile(it.fileId);
        if (!dl || !dl.ok) continue;
        const originalName = it.isDoc ? it.originalName : path.basename(dl.filePath || it.originalName || 'photo.jpg');
        const rec = backupVault.saveBuffer({
          buffer: dl.buffer,
          kind: it.isDoc ? 'file' : 'photo',
          label: entry.capText,
          caption: entry.capText,
          originalName,
          ext: path.extname(originalName) || it.ext,
          mime: it.mime,
        });
        if (rec) {
          okCount += 1;
          savedNames.push(rec.fileName);
          if (megaBackup.isConfigured()) {
            const up = await megaBackup.uploadBuffer({ relPath: rec.relPath, fileName: rec.fileName, buffer: dl.buffer }).catch(() => null);
            if (up && up.ok) backupVault.setMegaInfo(rec.id, { nodeId: up.nodeId, remotePath: up.remotePath });
          }
        }
      }
      if (messageId) await notifier.editTelegramMessageText(chatId, messageId, (text || '附件处理') + `\n\n📦 已批量归档 ${okCount}/${entry.items.length} 份`).catch(() => {});
      await notifier.sendTelegramMessage(`✅ 已批量安全备份 ${okCount}/${entry.items.length} 份附件到 Mac mini 保险箱！\n• 文件：${savedNames.slice(0, 6).join('、')}`, { chatId });
      return;
    }
    if (act === 'meal') {
      await notifier.answerCallbackQuery(callbackQueryId, '🍱 正在估算食物热量…');
      const firstIt = entry.items[0];
      const dl = firstIt ? await notifier.downloadTelegramFile(firstIt.fileId) : null;
      if (!dl || !dl.ok) {
        await notifier.sendTelegramMessage('下载食物照片失败，请重试。', { chatId });
        return;
      }
      if (messageId) await notifier.editTelegramMessageText(chatId, messageId, (text || '附件处理') + '\n\n🍱 正在识别食物热量…').catch(() => {});
      const r = await healthFitness.addMealFromPhoto({
        imageBase64: dl.buffer.toString('base64'),
        mime: firstIt.mime || 'image/jpeg',
        caption: entry.capText || '',
      }).catch((e) => ({ ok: false, error: (e && e.message) || 'meal-failed' }));
      if (r && r.ok && r.meal) {
        await notifier.sendTelegramMessage(healthFitness.formatMealTelegramText(r.meal), { chatId });
      } else {
        await notifier.sendTelegramMessage('⚠️ 饮食热量识别失败：' + ((r && r.error) || '请附一句菜品描述重试'), { chatId });
      }
      return;
    }
    if (act === 'scan') {
      await notifier.answerCallbackQuery(callbackQueryId, '📄 正在识别生活单据…');
      const firstIt = entry.items[0];
      const dl = firstIt ? await notifier.downloadTelegramFile(firstIt.fileId) : null;
      if (!dl || !dl.ok) {
        await notifier.sendTelegramMessage('下载单据照片失败，请重试。', { chatId });
        return;
      }
      if (messageId) await notifier.editTelegramMessageText(chatId, messageId, (text || '附件处理') + '\n\n📄 正在识别单据入日历…').catch(() => {});
      await telegramBotExt.handleScannedImage({
        chatId,
        buffer: dl.buffer,
        mime: firstIt.mime || 'image/jpeg',
        caption: entry.capText,
        notifier,
      });
      return;
    }
    if (act === 'chat') {
      setHubTelegramTarget('chat');
      await notifier.answerCallbackQuery(callbackQueryId, '🐟 已切至大肥鱼闲聊（/chat）并转交');
      if (messageId) await notifier.editTelegramMessageText(chatId, messageId, (text || '附件处理') + '\n\n🔀 已自动切至 🐟 大肥鱼闲聊（/chat）').catch(() => {});
      const capStr = String(entry.capText || '').trim();
      const chatPrompt = capStr
        ? `主人刚给你发了 ${entry.items.length} 张图片，并说：${capStr}`
        : `主人刚给你发了 ${entry.items.length} 张图片（无附言），请自然亲切地问问主人这张图是想聊什么或需要什么帮忙～`;
      await handleTelegramCommand({ chatId, text: chatPrompt, notifier });
      return;
    }
    if (act === 'send') {
      const prev = getHubTelegramTarget();
      if (prev !== 'agy') setHubTelegramTarget('agy');
      await notifier.answerCallbackQuery(callbackQueryId, `🧠 已切至 /agy，正在转交 ${entry.items.length} 份给哈基米…`);
      await deliverHubPendingAgyAttachment(entry, {
        chatId,
        notifier,
        messageId,
        origText: (text || '附件处理') + (prev !== 'agy' ? '\n🔀 已自动切至 🧠 哈基米（/agy）' : ''),
      });
      return;
    }
  }

  if (parts[0] === 'ha') {
    if (parts[1] === 'sec' && parts[2] === 'dismiss') {
      stopIntruderSirenLoop();
      const haUrl = String((hubConfig.homeAssistant && hubConfig.homeAssistant.url) || '').replace(/\/+$/, '');
      const haTok = String((hubConfig.homeAssistant && hubConfig.homeAssistant.token) || '').trim();
      if (haUrl && haTok) {
        await fetch(`${haUrl}/api/services/input_select/select_option`, {
          method: 'POST',
          headers: { Authorization: 'Bearer ' + haTok, 'Content-Type': 'application/json' },
          body: JSON.stringify({ entity_id: 'input_select.home_presence_mode', option: 'home' }),
          signal: AbortSignal.timeout(5000),
        }).catch(() => {});
      }
      speakOnMacSpeaker('已收到主人确认，入侵警报已解除，欢迎回家。').catch(() => {});
      await notifier.answerCallbackQuery(callbackQueryId, '✅ 已解除警报并切回在家模式');
      if (messageId) {
        await notifier.editTelegramMessageText(chatId, messageId, (text || '安防警报') + '\n\n✅ 已由主人一键解除警报，切回「在家」模式。').catch(() => {});
      }
      return;
    }
    if (parts[1] === 'jp') {
      const act = parts[2] || '';
      if (act === 'quake') {
        await notifier.answerCallbackQuery(callbackQueryId, '🌏 正在拉取日本最新地震…');
        await notifier.sendTelegramMessage(await jpLifeGuard.fetchRecentQuakes(4), { chatId });
        return;
      }
      if (act === 'quake_test') {
        await notifier.answerCallbackQuery(callbackQueryId, '🚨 正在演练地震避险播报…');
        await handleQuakeEmergency(jpLifeGuard.buildTestQuakeAlert());
        return;
      }
      if (act === 'train') {
        await notifier.answerCallbackQuery(callbackQueryId, '🚃 正在刷新关东电车状态…');
        await notifier.sendTelegramMessage(await jpLifeGuard.formatTrainStatusText(), { chatId });
        return;
      }
      if (act === 'rain') {
        await notifier.answerCallbackQuery(callbackQueryId, '🌧️ 正在刷新 15 分钟雨云雷达…');
        await notifier.sendTelegramMessage(await jpLifeGuard.formatRainRadarText(), { chatId });
        return;
      }
      if (act === 'power') {
        await notifier.answerCallbackQuery(callbackQueryId, '⚡ 正在读取 4 路 Tapo 功耗…');
        const r = await smartHome.buildPowerCostReport(31);
        await notifier.sendTelegramMessage(r.text, {
          chatId,
          replyMarkup: {
            inline_keyboard: [
              [{ text: '🔄 刷新4路功耗', callback_data: 'ha:jp:power' }, { text: '💨 吹发护闸', callback_data: 'ha:hair:start' }],
              [{ text: '🏠 智能家居面板', callback_data: 'ha:refresh' }],
            ],
          },
        });
        return;
      }
    }
    if (parts[1] === 'health') {
      const hAct = parts[2] || 'status';
      if (hAct === 'test') {
        await notifier.answerCallbackQuery(callbackQueryId, '🚨 正在演练身体异常警报…');
        await dispatchHealthAlerts([{
          id: 'rhr_high',
          severity: 'high',
          title: '❤️ 静息心率过高警告（108 bpm）',
          detail: '模拟演练：静息心率达到 108 bpm',
          advice: '请立即停酒、喝常温水坐卧休息观察；如伴胸闷气短请拨 #7119 或 119。',
        }], { source: '安全演练', isTest: true });
        return;
      }
      await notifier.answerCallbackQuery(callbackQueryId, '🩺 正在刷新体征看板…');
      await syncHealthFromIcloud({ silentAlerts: true }).catch(() => {});
      await notifier.sendTelegramMessage(healthGuard.formatStatusText(), { chatId });
      return;
    }
    if (parts[1] === 'smoke') {
      const sAct = parts[2] || 'add';
      const smokeMarkup = {
        inline_keyboard: [[
          { text: '🚬 +1 支（中南海 8mg）', callback_data: 'ha:smoke:add' },
          { text: '↩️ 撤销上一支', callback_data: 'ha:smoke:undo' },
        ]],
      };
      if (sAct === 'undo') {
        const r = healthFitness.undoLastSmoke();
        await notifier.answerCallbackQuery(callbackQueryId, r.ok ? `已撤销，今日 ${r.summary.todayCount} 支` : (r.error || '无可撤销'));
        await notifier.sendTelegramMessage(r.ok ? `↩️ 已撤销上一支，今日累计 **${r.summary.todayCount} 支**。` : `⚠️ ${r.error}`, { chatId, replyMarkup: smokeMarkup });
        return;
      }
      const r = healthFitness.logSmoke({ count: 1, brand: '中南海 8mg', source: 'telegram-btn' });
      const s = r.summary;
      const times = (s.todayLogs || []).map((x, i) => `#${i + 1} ${x.hm}`).join(' / ');
      await notifier.answerCallbackQuery(callbackQueryId, `🚬 已记今日第 ${s.todayCount} 支`);
      await notifier.sendTelegramMessage(`🚬 已记下今日第 **${s.todayCount} 支**（中南海 8mg）\n• 今日时间点：${times}`, { chatId, replyMarkup: smokeMarkup });
      return;
    }
    if (parts[1] === 'pc') {
      const pAct = parts[2] || '';
      const target = hubConfig.wolTargets && hubConfig.wolTargets[0];
      if (pAct === 'stay_awake') {
        const had = cancelPcAutoSleep('button-stay-awake');
        await notifier.answerCallbackQuery(callbackQueryId, had ? '✋ 已取消自动休眠' : '当前无待执行休眠');
        await notifier.sendTelegramMessage(had ? '✋ 收到！已取消本次 20 分钟自动休眠，台式机保持运行～' : '当前没有正在倒计时的自动休眠任务。', { chatId });
        return;
      }
      if (pAct === 'cancel') {
        await notifier.answerCallbackQuery(callbackQueryId, '已取消操作');
        if (messageId) await notifier.editTelegramMessageText(chatId, messageId, '已取消台式机远程关机操作。').catch(() => {});
        return;
      }
      if (pAct === 'wol') {
        cancelPcAutoSleep('button-wol');
        await notifier.answerCallbackQuery(callbackQueryId, '⚡ 正在发送 WoL 唤醒包…');
        if (!target) {
          await notifier.sendTelegramMessage('未配置台式机 WoL 目标。', { chatId });
          return;
        }
        const res = await wol.wakeAndWait({ mac: target.mac, broadcast: hubConfig.subnetBroadcast, ip: target.ip, timeoutMs: 60000 });
        await notifier.sendTelegramMessage(
          res.online ? `✅ ${target.label || target.name} 已远程开机上线（${res.elapsedSec} 秒）！` : `⚡ 已发送魔术包，等待上线中（可稍后 /pc 查看状态）。`,
          { chatId, replyMarkup: buildPcPowerMarkup() }
        );
        return;
      }
      if (pAct === 'display_off') {
        await notifier.answerCallbackQuery(callbackQueryId, '🌑 正在关闭台式机三块屏幕…');
        const r = await controlWindowsPc('display_off', target);
        await notifier.sendTelegramMessage(r.ok ? r.text : `⚠️ ${r.error}`, { chatId });
        return;
      }
      if (pAct === 'sleep') {
        cancelPcAutoSleep('button-sleep');
        await notifier.answerCallbackQuery(callbackQueryId, '😴 正在远程休眠台式机…');
        const r = await controlWindowsPc('sleep', target);
        await notifier.sendTelegramMessage(r.ok ? r.text : `⚠️ ${r.error}`, { chatId });
        return;
      }
      if (pAct === 'shutdown') {
        cancelPcAutoSleep('button-shutdown');
        await notifier.answerCallbackQuery(callbackQueryId, '请二次确认远程关机');
        await notifier.sendTelegramMessage(
          `⚠️ 确认要立即远程关闭 ${target ? (target.label || target.name) : 'ASUS 台式机'} 吗？`,
          {
            chatId,
            replyMarkup: {
              inline_keyboard: [[
                { text: '✅ 确认立即关机', callback_data: 'ha:pc:shutdown_confirm' },
                { text: '😴 改为远程休眠', callback_data: 'ha:pc:sleep' },
                { text: '❌ 取消', callback_data: 'ha:pc:cancel' },
              ]],
            },
          }
        );
        return;
      }
      if (pAct === 'shutdown_confirm') {
        cancelPcAutoSleep('button-shutdown-confirm');
        await notifier.answerCallbackQuery(callbackQueryId, '⏻ 正在远程关闭台式机…');
        const r = await controlWindowsPc('shutdown', target);
        await notifier.sendTelegramMessage(r.ok ? r.text : `⚠️ ${r.error}`, { chatId });
        return;
      }
    }
    if (parts[1] === 'screen') {
      const sTarget = String(parts[2] || 'mac').toLowerCase();
      await notifier.answerCallbackQuery(callbackQueryId, `📸 正在截取 ${sTarget === 'all' ? '三端桌面' : sTarget.toUpperCase()}…`);
      await handleTelegramCommand({ chatId, text: sTarget === 'all' ? '/screen_all' : `/screen_${sTarget}`, notifier });
      return;
    }
    if (parts[1] === 'hair') {
      const hAct = parts[2] || 'start';
      await notifier.answerCallbackQuery(callbackQueryId, hAct === 'done' ? '❄️ 正在恢复空调…' : '💨 正在执行吹发护闸…');
      await executeHairGuard(hAct, { durationMin: hAct === 'extend' ? 5 : 10, speakLocal: true, chatId, notifier });
      return;
    }
    if (parts[1] === 'xbox') {
      const r = await smartHome.controlXbox(parts[2] || 'status');
      await notifier.answerCallbackQuery(callbackQueryId, r.ok ? '🎮 已执行' : '执行失败');
      await notifier.sendTelegramMessage(r.ok ? r.text : `⚠️ ${r.error}`, { chatId });
      return;
    }
    if (parts[1] === 'printer') {
      if (parts[2] === 'clean') {
        const r = await printerCtrl.printNozzleMaintenancePage();
        await notifier.answerCallbackQuery(callbackQueryId, r.ok ? '🧹 已发养护单' : '打印失败');
        await notifier.sendTelegramMessage(r.ok ? `🧹 已向 ${r.printer} 发送 4 色防堵头养护页！` : `⚠️ ${r.error}`, { chatId });
        return;
      }
      await notifier.answerCallbackQuery(callbackQueryId, '🖨️ 正在读取四色墨盒…');
      await notifier.sendTelegramMessage(await printerCtrl.formatStatusText(), { chatId });
      return;
    }
    if (parts[1] === 'refresh') {
      await notifier.answerCallbackQuery(callbackQueryId, '正在刷新家居状态…');
      const dash = await smartHome.buildDashboard();
      if (messageId) await notifier.editTelegramMessageText(chatId, messageId, dash.text, { inline_keyboard: dash.buttons });
      return;
    }
    if (parts[1] === 'vac') {
      const vacAct = parts[2] || 'status';
      try {
        const r = await smartHome.controlVacuum(vacAct);
        await notifier.answerCallbackQuery(callbackQueryId, r.ok ? '指令已下发 ✅' : '执行失败');
        await notifier.sendTelegramMessage(r.ok ? r.text : `⚠️ ${r.error}`, {
          chatId,
          replyMarkup: r.buttons ? { inline_keyboard: r.buttons } : undefined,
        });
      } catch (err) {
        await notifier.answerCallbackQuery(callbackQueryId, '操作失败：' + ((err && err.message) || ''));
      }
      return;
    }
    if (parts[1] === 'tog') {
      const entityId = parts.slice(2).join(':');
      try {
        await smartHome.toggleOrSet(entityId, 'toggle');
        await notifier.answerCallbackQuery(callbackQueryId, '已切换 ✅');
        const dash = await smartHome.buildDashboard();
        if (messageId) await notifier.editTelegramMessageText(chatId, messageId, dash.text, { inline_keyboard: dash.buttons });
      } catch (err) {
        await notifier.answerCallbackQuery(callbackQueryId, '操作失败：' + ((err && err.message) || ''));
      }
      return;
    }
  }

  if (parts[0] === 'pw') {
    const pwId = parts.slice(2).join(':');
    if (parts[1] === 'refresh') {
      await notifier.answerCallbackQuery(callbackQueryId, '正在复查商品…');
      if (pwId && pwId !== 'ALL') {
        const r = await priceWatch.checkOne(pwId, { emitAlerts: false });
        await notifier.sendTelegramMessage('🛍 复查结果：\n' + (r && r.item ? priceWatch.formatItemSummary(r.item) : '已不在列表'), { chatId });
      } else {
        await priceWatch.refreshAll({ emitAlerts: false });
        await notifier.sendTelegramMessage('🛍 全部盯梢商品：\n' + priceWatch.formatBriefText(), { chatId });
      }
      return;
    }
    if (parts[1] === 'remove' && pwId) {
      const r = priceWatch.removeItem(pwId);
      await notifier.answerCallbackQuery(callbackQueryId, r.ok ? '已停止盯梢 🛑' : '已不在列表');
      return;
    }
  }

  if (parts[0] === 'rem') {
    const remId = parts[2] || '';
    if (parts[1] === 'ack') {
      reminderCenter.acknowledge(remId);
      await notifier.answerCallbackQuery(callbackQueryId, '已确认 ✅');
      if (messageId) await notifier.editTelegramMessageText(chatId, messageId, (text || '提醒') + '\n\n✅ 已确认');
      return;
    }
    if (parts[1] === 'snooze') {
      const mins = Math.max(1, Number(parts[3]) || 10);
      reminderCenter.snooze(remId, mins);
      await notifier.answerCallbackQuery(callbackQueryId, `已延后 ${mins} 分钟 ⏰`);
      return;
    }
    if (parts[1] === 'del') {
      reminderCenter.remove(remId);
      await notifier.answerCallbackQuery(callbackQueryId, '已取消提醒 🗑');
      if (messageId) await notifier.editTelegramMessageText(chatId, messageId, (text || '提醒') + '\n\n🗑 已取消');
      return;
    }
  }

  await notifier.answerCallbackQuery(callbackQueryId);
}

// 401 室防入侵三语循环广播（严格按 日 -> 英 -> 中 顺序播报，门磁合上+室内无人 5 分钟或主人解除时立即停止，硬上限 15 分钟防扰民）
let intruderSirenSessionId = 0;
const INTRUDER_TRILINGUAL_WARNINGS = [
  { lang: 'ja', pauseAfterMs: 1200, text: '不審者の侵入を確認！現在、映像はクラウドへ自動録画中であり、警察および所有者に即時通報した。直ちに立ち去れ！' },
  { lang: 'en', pauseAfterMs: 1200, text: 'Intruder detected! Video is currently being recorded to the cloud, and both the police and the owner have been notified immediately. Leave the premises at once!' },
  { lang: 'zh', pauseAfterMs: 4000, text: '检测到非法入侵！当前画面正在自动云端录像，并已立即通知警方与屋主，请立刻离开！' },
];

function stopIntruderSirenLoop() {
  intruderSirenSessionId += 1;
}

function startIntruderSirenLoop() {
  stopIntruderSirenLoop();
  const mySession = intruderSirenSessionId;
  const startedAt = Date.now();
  (async () => {
    let idx = 0;
    while (intruderSirenSessionId === mySession && (Date.now() - startedAt) < 15 * 60 * 1000) {
      const item = INTRUDER_TRILINGUAL_WARNINGS[idx % INTRUDER_TRILINGUAL_WARNINGS.length];
      idx += 1;
      try {
        await speakOnMacSpeaker(item.text, { urgent: true, broadcastAll: true, waitForEnd: true });
      } catch {}
      if (intruderSirenSessionId !== mySession) break;
      await new Promise((resolve) => setTimeout(resolve, item.pauseAfterMs));
    }
  })().catch(() => {});
}

async function buildWakeupSpeechText({ role = 'pet', customText = '', sleepInfo = null } = {}) {
  const custom = String(customText || '').trim();
  if (custom) return custom;

  const jstHour = Number(new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Tokyo', hour: '2-digit', hourCycle: 'h23' }).format(new Date())) % 24;
  const greet = jstHour < 11 ? '主人早上好呀' : (jstHour < 17 ? '主人午休睡醒啦' : '主人睡醒啦');
  const pStatus = phonePcGuard.getStatus();
  const ss = pStatus && pStatus.sleepSession;
  let sleptMins = 0;
  if (sleepInfo && Number(sleepInfo.sleptMin) > 0) {
    sleptMins = Number(sleepInfo.sleptMin);
  } else if (ss && ss.active && ss.startedAt) {
    sleptMins = Math.max(1, Math.round((Date.now() - ss.startedAt) / 60000));
  }
  let sleptPhrase = '';
  if (sleptMins > 0) {
    const h = Math.floor(sleptMins / 60);
    const m = sleptMins % 60;
    sleptPhrase = h > 0 ? `这次一共睡了${h}小时${m}分钟。` : `这次小憩了${m}分钟。`;
  }

  const [haStates, wxRes] = await Promise.all([
    fetchAllHaStatesQuick().catch(() => []),
    weather && typeof weather.fetchWeather === 'function'
      ? Promise.race([weather.fetchWeather('白井市').catch(() => null), new Promise((r) => setTimeout(() => r(null), 2500))])
      : Promise.resolve(null),
  ]);
  const airflow = homeScenarios.computeAirflowAdvice(haStates);
  let roomPhrase = '';
  if (airflow && Number.isFinite(airflow.indoorTemp)) {
    roomPhrase = `房间里现在${Math.round(airflow.indoorTemp)}度${Number.isFinite(airflow.indoorHum) ? `，湿度百分之${Math.round(airflow.indoorHum)}` : ''}。`;
  }
  let wxPhrase = '';
  if (wxRes && wxRes.ok && wxRes.summary) {
    wxPhrase = `外面天气${String(wxRes.summary).replace(/\s+/g, ' ').slice(0, 36)}。`;
  }
  const parcelRaw = readJsonSafe(path.join(USER_ACCOUNTS_DIR, 'mail-parcel.json'), { parcels: [] });
  const activeParcels = ((parcelRaw && parcelRaw.parcels) || []).filter((p) => !p.done).length;
  const parcelPhrase = activeParcels > 0 ? `目前还有${activeParcels}个快递在路上。` : '';

  const rawFacts = `${greet}！${sleptPhrase}${roomPhrase}${wxPhrase}${parcelPhrase}伸个懒腰，慢慢起床喝口水哦！`;
  let spokenText = rawFacts;
  if (aiService && typeof aiService.askText === 'function') {
    try {
      const persona = role === 'advisor'
        ? '你是紫毛猫参谋哈基米，自然利落带温度地把下面事实改写成40到65字的床头起床播报台词，不要用标点符号堆砌、不要数字粘连。'
        : '你是软萌贴心的桌宠大肥鱼，用自然可爱口语把下面事实改写成40到65字的床头起床播报台词，保留真实温度、时长与快递数字，不要表情符号。';
      const polished = await Promise.race([
        aiService.askText(`${persona}\n事实：${rawFacts}`, { maxTokens: 140 }),
        new Promise((r) => setTimeout(() => r(''), 4000)),
      ]);
      if (polished && String(polished).trim().length >= 12) {
        spokenText = String(polished).replace(/[\r\n*#`~]+/g, ' ').trim().slice(0, 140);
      }
    } catch {}
  }
  return spokenText;
}

async function triggerBedsideWakeBrief({ source = 'sleep-off', sleepInfo = null, role = 'pet', force = false, sendTelegramBrief = false } = {}) {
  if (!force && !phonePcGuard.canFireWakeBrief()) {
    log(`bedside-wake-brief skipped (dedup within 20m) source=${source}`);
    return { ok: true, skippedDedup: true };
  }
  phonePcGuard.markWakeBriefFired();
  const spokenText = await buildWakeupSpeechText({ role, sleepInfo });
  const speakRes = await speakOnMacSpeaker(spokenText, {
    target: 'bedside',
    role,
    urgent: true,
    bypassSleepQuiet: true,
    volume: 0.92,
  });
  log(`bedside-wake-brief fired source=${source} devices=${JSON.stringify((speakRes && speakRes.macDevices) || [])}`);
  if (sendTelegramBrief && mobileNotifier && mobileNotifier.telegramReady()) {
    const [haStates, lectureSnap] = await Promise.all([
      fetchAllHaStatesQuick().catch(() => []),
      homeScenarios.fetchLectureWatchdogSnapshot({
        baseUrl: `http://127.0.0.1:${Number(hubConfig.lecturePort || 18795)}`,
        token: hubConfig.apiToken || '',
      }).catch(() => ({ ok: false, sessions: [] })),
    ]);
    const airflow = homeScenarios.computeAirflowAdvice(haStates);
    const parcelRaw = readJsonSafe(path.join(USER_ACCOUNTS_DIR, 'mail-parcel.json'), { parcels: [] });
    const briefText = homeScenarios.buildWakeUpBriefText({
      sleepInfo: sleepInfo || { wasSleeping: true, sleptMin: 0 },
      lectureSnap,
      parcels: (parcelRaw && parcelRaw.parcels) || [],
      airflow,
      phoneStatus: phonePcGuard.getStatus(),
    });
    mobileNotifier.sendTelegramMessage(`🛏 【床下人感触发自动起床播报】\n${briefText}`).catch(() => {});
  }
  return { ok: true, spokenText, speakRes };
}

// 9. 本机 / Tailscale HTTP API（iPhone 背面轻点剪贴板 + 嘿 Siri 问大肥鱼 + 快捷 WoL）
function readJsonBody(req, maxBytes = 1024 * 1024) {
  return new Promise((resolve) => {
    const chunks = [];
    let total = 0;
    req.on('data', (c) => {
      total += c.length;
      if (total <= maxBytes) chunks.push(c);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      try { resolve(JSON.parse(raw || '{}')); } catch { resolve({ text: raw }); }
    });
    req.on('error', () => resolve({}));
  });
}

let watchVoiceTarget = 'agy'; // Apple Watch Ultra 2 对讲机默认直连哈基米，喊「大肥鱼 / 哈基米」无缝交接棒

function resolveWatchHandoff(rawText, petName = '大肥鱼') {
  const s = String(rawText || '').trim();
  const std = detectAgentHandoff(s, watchVoiceTarget, petName);
  if (std && (std.toTarget === 'agy' || std.toTarget === 'chat')) {
    return std;
  }
  // 额外兼容对讲机口语切换：「换大肥鱼 / 叫大肥鱼 / 切大肥鱼 / 换哈基米 / 叫哈基米 / 切哈基米」
  const swChat = s.match(/^(?:换|切|切回|叫|转|交给|让)(?:一下)?(?:大肥鱼|小肥鱼|肥鱼|鱼鱼)(?:来|吧|说话|接棒)?[，,。！!\s]*([\s\S]*)$/i);
  if (swChat) {
    const rest = String(swChat[1] || '').trim();
    return { fromTarget: watchVoiceTarget, toTarget: 'chat', calledAlias: petName, switchOnly: !rest, forwardedText: rest };
  }
  const swAgy = s.match(/^(?:换|切|切回|叫|转|交给|让)(?:一下)?(?:哈基米|反重力|参谋|紫毛猫)(?:来|吧|说话|接棒)?[，,。！!\s]*([\s\S]*)$/i);
  if (swAgy) {
    const rest = String(swAgy[1] || '').trim();
    return { fromTarget: watchVoiceTarget, toTarget: 'agy', calledAlias: '哈基米', switchOnly: !rest, forwardedText: rest };
  }
  return null;
}

const telegramFailoverState = {
  mode: hubConfig.telegramPollingMode || 'auto-failover',
  pollingActive: false,
  windowsAlive: null,
  consecutiveDown: 0,
  lastProbeAt: 0,
  conflictYieldUntil: 0,
  winTarget: '',
};

function probeWindowsAlive(host, port, timeoutMs = 2000) {
  return new Promise((resolve) => {
    // 优先用系统签名 /usr/bin/curl 探测，避开 macOS launchd 下非签名二进制局域网隐私拦截
    execFile('/usr/bin/curl', ['-sS', '--max-time', String(Math.max(1, Math.ceil(timeoutMs / 1000))), '-o', '/dev/null', '-w', '%{http_code}', `http://${host}:${port}/api/ping`], { timeout: timeoutMs + 800 }, (err, stdout) => {
      const code = Number(String(stdout || '').trim());
      if (!err && Number.isFinite(code) && code >= 100) {
        return resolve(true);
      }
      const net = require('net');
      let settled = false;
      const sock = net.createConnection({ host, port });
      const done = (ok) => {
        if (settled) return;
        settled = true;
        try { sock.destroy(); } catch {}
        resolve(ok);
      };
      sock.setTimeout(timeoutMs);
      sock.once('connect', () => done(true));
      sock.once('timeout', () => done(false));
      sock.once('error', () => done(false));
    });
  });
}

function proxyHttpToLocal(req, res, targetPort, targetPath) {
  const headers = { ...req.headers };
  delete headers.host;
  const proxyReq = http.request({
    hostname: '127.0.0.1',
    port: targetPort,
    path: targetPath,
    method: req.method,
    headers,
  }, (proxyRes) => {
    const outHeaders = { ...proxyRes.headers };
    outHeaders['Access-Control-Allow-Origin'] = req.headers.origin || '*';
    outHeaders['Access-Control-Allow-Headers'] = 'Authorization, Content-Type, X-FishPet-Token';
    outHeaders['Access-Control-Allow-Methods'] = 'GET, POST, PUT, DELETE, OPTIONS';
    outHeaders['Access-Control-Allow-Private-Network'] = 'true';
    res.writeHead(proxyRes.statusCode || 502, outHeaders);
    proxyRes.pipe(res);
  });
  proxyReq.on('error', (err) => {
    if (!res.headersSent) {
      res.writeHead(502, {
        'Content-Type': 'application/json; charset=utf-8',
        'Access-Control-Allow-Origin': req.headers.origin || '*',
      });
      res.end(JSON.stringify({ ok: false, error: 'proxy-upstream-error: ' + ((err && err.message) || 'offline') }));
    }
  });
  req.pipe(proxyReq);
}

async function fetchLiveHaStatesForJarvis() {
  const haUrl = String((hubConfig.homeAssistant && hubConfig.homeAssistant.url) || '').replace(/\/+$/, '');
  const haTok = String((hubConfig.homeAssistant && hubConfig.homeAssistant.token) || '').trim();
  if (!haUrl || !haTok) return { ok: false, configured: false, entities: [], sensors: [], controls: [], nightlights: [], speakers: [] };
  try {
    const r = await fetch(haUrl + '/api/states', {
      headers: { Authorization: 'Bearer ' + haTok },
      signal: AbortSignal.timeout(5000),
    });
    if (!r.ok) return { ok: false, configured: true, error: 'HTTP ' + r.status, entities: [], sensors: [], controls: [], nightlights: [], speakers: [] };
    const states = await r.json();
    const climateSensors = [];
    const nightlights = [];
    const controls = [];
    const speakers = [];
    const seenNightlights = new Map();

    for (const s of (Array.isArray(states) ? states : [])) {
      const eid = String(s.entity_id || '');
      const st = String(s.state || '');
      const attrs = s.attributes || {};
      const name = String(attrs.friendly_name || eid);
      const unit = String(attrs.unit_of_measurement || '');
      const domain = eid.split('.')[0];

      if (domain === 'sensor' && (attrs.device_class === 'temperature' || attrs.device_class === 'humidity' || /temperature|humidity/i.test(eid))) {
        const isTemp = attrs.device_class === 'temperature' || /°?C/i.test(unit) || /temperature/i.test(eid);
        const deviceKey = eid.replace(/_(?:temperature|relative_humidity|humidity)[^.]*$/i, '');
        climateSensors.push({
          entityId: eid,
          deviceKey,
          name: name.replace(/\s+温湿度传感器\s*/g, ' ').replace(/\s*(?:相对湿度|湿度|温度)\s*$/g, '').trim() || name,
          state: st,
          unit,
          kind: isTemp ? 'temperature' : 'humidity',
          updatedAt: s.last_updated || '',
        });
      }
      if (/yeelink.*nl1|夜灯/i.test(eid + name)) {
        const key = name.split(/\s+/)[0] + ' ' + (name.split(/\s+/)[1] || '');
        const cleanKey = key.trim() || eid;
        if (!seenNightlights.has(cleanKey)) {
          seenNightlights.set(cleanKey, { name: cleanKey, battery: null, lux: null, lastMotion: null });
        }
        const nl = seenNightlights.get(cleanKey);
        if (/battery/i.test(eid)) nl.battery = st;
        else if (/illumination/i.test(eid)) nl.lux = st;
        else if (/motion_detected/i.test(eid)) nl.lastMotion = st;
      }
      if (['light', 'switch', 'fan', 'climate', 'vacuum'].includes(domain)) {
        if (!/update|debug|mute|alarm|闹钟|静音/i.test(eid + name) || domain === 'light' || domain === 'fan' || domain === 'climate' || domain === 'vacuum') {
          controls.push({
            entityId: eid,
            domain,
            name,
            state: st,
            temp: attrs.current_temperature ?? null,
            targetTemp: attrs.temperature ?? null,
          });
        }
      }
      if (/l05c.*play_text/i.test(eid)) {
        speakers.push({ entityId: eid, name: '小爱音箱 Play 增强版' });
      }
    }
    return {
      ok: true,
      configured: true,
      totalEntities: Array.isArray(states) ? states.length : 0,
      climateSensors,
      nightlights: Array.from(seenNightlights.values()),
      controls: controls.slice(0, 40),
      speakers,
      xbox: (Array.isArray(states) ? states : []).filter((s) => /xbox/i.test(String(s.entity_id || '') + String((s.attributes && s.attributes.friendly_name) || ''))).map((s) => ({
        entityId: s.entity_id,
        name: (s.attributes && s.attributes.friendly_name) || s.entity_id,
        state: s.state,
        mediaTitle: (s.attributes && (s.attributes.media_title || s.attributes.app_name)) || '',
      })),
      _rawStates: Array.isArray(states) ? states : [],
    };
  } catch (e) {
    return { ok: false, configured: true, error: (e && e.message) || 'ha-unreachable', entities: [], climateSensors: [], controls: [], nightlights: [], speakers: [], xbox: [], _rawStates: [] };
  }
}

function getMealPlanBundle() {
  try {
    const nowMs = Date.now();
    const toJstKey = (ms) => {
      const d = new Date(ms + 9 * 3600 * 1000);
      return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
    };
    const todayKey = toJstKey(nowMs);
    const tomorrowKey = toJstKey(nowMs + 86400000);
    return {
      today: mealPlanner.generateDayPlan(todayKey),
      tomorrow: mealPlanner.generateDayPlan(tomorrowKey),
    };
  } catch {
    return null;
  }
}

async function buildJarvisOverview() {
  const now = Date.now();
  const [ha, lecHealth, calEvents, rainText, trainText, quakeText, printerStatus] = await Promise.all([
    fetchLiveHaStatesForJarvis(),
    fetch('http://127.0.0.1:18795/api/health', { signal: AbortSignal.timeout(2500) }).then((r) => r.json()).catch(() => ({ ok: false })),
    (async () => {
      try {
        if (calendar && calendar.appleCaldav && calendar.appleCaldav.isConfigured()) {
          const evs = await calendar.appleCaldav.readRange(new Date(now - 6 * 3600000), new Date(now + 7 * 24 * 3600000));
          return (Array.isArray(evs) ? evs : []).slice(0, 15).map((e) => ({
            subject: e.subject || '',
            start: e.start instanceof Date ? e.start.toISOString() : String(e.start || ''),
            end: e.end instanceof Date ? e.end.toISOString() : String(e.end || ''),
            location: e.location || '',
          }));
        }
      } catch {}
      return [];
    })(),
    jpLifeGuard.formatRainRadarText ? jpLifeGuard.formatRainRadarText().catch(() => '') : Promise.resolve(''),
    jpLifeGuard.formatTrainStatusText ? jpLifeGuard.formatTrainStatusText().catch(() => '') : Promise.resolve(''),
    jpLifeGuard.formatQuakeStatusText ? jpLifeGuard.formatQuakeStatusText().catch(() => '') : Promise.resolve(''),
    jarvisModules.getPrinterStatus().catch(() => ({ ok: false, printers: [] })),
  ]);

  let parcels = [];
  try {
    const mpSnap = mailParcel.getSnapshot();
    parcels = (mpSnap.parcels || []).filter((p) => !p.done && !p.archived).slice(0, 15).map((p) => ({
      id: p.id,
      trackingNo: p.trackingNo || '',
      carrier: p.carrier || 'other',
      status: p.status || 'pending',
      statusText: p.statusText || '',
      item: p.cargoSummary || p.itemName || '包裹',
      etaDate: p.etaDate || '',
    }));
  } catch {}

  let ledger = { recent: [], summaryText: '', monthTotals: { mufg: 0, smbc: 0 } };
  try {
    if (typeof expenseLedger.reloadIfDiskChanged === 'function') expenseLedger.reloadIfDiskChanged();
    const entries = Array.isArray(expenseLedger.data && expenseLedger.data.entries) ? expenseLedger.data.entries : [];
    const ym = new Date().toISOString().slice(0, 7);
    let mufgOut = 0;
    let smbcOut = 0;
    for (const e of entries) {
      if (String(e.at || '').startsWith(ym) && Number(e.dir) < 0) {
        if (e.bank === 'smbc') smbcOut += Number(e.amount || 0);
        else mufgOut += Number(e.amount || 0);
      }
    }
    ledger = {
      month: ym,
      monthTotals: { mufg: mufgOut, smbc: smbcOut, total: mufgOut + smbcOut },
      recent: entries.slice(-8).reverse().map((e) => ({
        at: e.at, bank: e.bank, dir: e.dir, amount: e.amount, merchant: e.merchant, category: e.category,
      })),
    };
  } catch {}

  let reminders = [];
  try {
    reminders = (reminderCenter.listUpcoming ? reminderCenter.listUpcoming() : []).slice(0, 10).map((r) => ({
      id: r.id, at: r.at, label: r.label, repeat: r.repeat || 'none',
    }));
  } catch {}

  let finance = { positions: [], guards: [], watches: [], totalsByCurrency: {}, summary: null, jpyCnyRate: 0 };
  try {
    const qInfo = portfolioTracker && portfolioTracker.getQuotesMap ? portfolioTracker.getQuotesMap() : { map: new Map(), jpyCnyRate: 0 };
    const rep = portfolioTracker && portfolioTracker.computeReport
      ? portfolioTracker.computeReport({ quotesMap: qInfo.map, jpyCnyRate: qInfo.jpyCnyRate })
      : null;
    const guards = profitGuard && profitGuard.listRules ? profitGuard.listRules() : [];
    const mw = marketWatch && marketWatch.getSnapshot ? marketWatch.getSnapshot() : {};
    const jpyTot = (rep && rep.totalsByCurrency && rep.totalsByCurrency.JPY) || null;
    const usdTot = (rep && rep.totalsByCurrency && rep.totalsByCurrency.USD) || null;
    const primaryTot = jpyTot || usdTot || null;
    const totalPct = primaryTot && primaryTot.costBasis > 0
      ? Number(((primaryTot.unrealizedPnl / primaryTot.costBasis) * 100).toFixed(2))
      : null;
    finance = {
      positions: (rep && Array.isArray(rep.positions) ? rep.positions : []).slice(0, 12).map((p) => ({
        symbol: p.symbol,
        name: p.name,
        currency: p.currency,
        unit: p.unit,
        qty: p.qty,
        avgCost: p.avgCost,
        livePrice: p.livePrice,
        marketValue: p.marketValue,
        unrealizedPnl: p.unrealizedPnl,
        unrealizedPct: p.unrealizedPct,
        dayPnl: p.dayPnl,
        changePct: p.changePct,
        marketPhaseLabel: p.marketPhaseLabel || '',
        cnyPnl: p.cnyPnl,
      })),
      totalsByCurrency: (rep && rep.totalsByCurrency) || {},
      jpyCnyRate: (rep && rep.jpyCnyRate) || 0,
      summary: primaryTot ? {
        currency: primaryTot.currency,
        dayPnl: Number(primaryTot.dayPnl || 0),
        unrealizedPnl: Number(primaryTot.unrealizedPnl || 0),
        realizedPnl: Number(primaryTot.realizedPnl || 0),
        marketValue: Number(primaryTot.marketValue || 0),
        costBasis: Number(primaryTot.costBasis || 0),
        unrealizedPct: totalPct,
        hasLive: Boolean(primaryTot.hasLive),
      } : null,
      guards: guards.slice(0, 12).map((g) => ({
        id: g.id,
        symbol: g.symbol,
        name: g.name,
        mode: g.mode,
        state: g.state,
        armValue: g.armValue,
        trailDrop: g.trailDrop,
        floorValue: profitGuard.computeEffectiveFloor ? profitGuard.computeEffectiveFloor(g) : g.floorValue,
        lastMetric: g.lastMetric,
        lastPrice: g.lastPrice,
        metricType: g.metricType,
      })),
      watches: (mw.items || mw.symbols || []).slice(0, 12),
    };
  } catch {}

  let health = {};
  try {
    health = {
      summary: healthGuard.formatCompactBriefLine(),
      snapshot: healthGuard.getSnapshot(),
    };
  } catch {}

  let agyQuota = null;
  try {
    const ab = readJsonSafe(path.join(DATA_DIR, 'agy-bridge.json'), {});
    agyQuota = (ab.usageWatch && ab.usageWatch.pendingResets) || null;
  } catch {}

  const rawStates = ha._rawStates || [];
  const publicHa = { ...ha };
  delete publicHa._rawStates;

  const power = jarvisModules.extractPowerAndWasher(rawStates, rainText);
  const energy = jarvisModules.buildKeiyoDualSeries();
  const floorplan = jarvisModules.buildFloorplan401(publicHa);
  const study = jarvisModules.getStudySnapshot();
  const sentinel = await jarvisModules.getSentinelSnapshot(agyQuota).catch(() => ({ subscriptions: [], monthlyFixedYen: 0 }));

  return {
    ok: true,
    ts: now,
    system: {
      hostname: os.hostname(),
      uptimeSec: Math.round(process.uptime()),
      loadAvg: os.loadavg().map((n) => Number(n.toFixed(2))),
      freeMemGb: Number((os.freemem() / 1073741824).toFixed(1)),
      totalMemGb: Number((os.totalmem() / 1073741824).toFixed(1)),
      windowsAlive: Boolean(telegramFailoverState.windowsAlive),
      telegramPollingActive: Boolean(telegramFailoverState.pollingActive),
      wolTargets: hubConfig.wolTargets || [],
      lectureCopilot: lecHealth,
      agyQuota,
    },
    home: publicHa,
    power,
    energy,
    floorplan,
    printers: printerStatus,
    downloads: jarvisModules.getDownloads(),
    study,
    sentinel,
    parcels,
    ledger,
    calendar: calEvents,
    reminders,
    finance,
    health,
    mealPlan: getMealPlanBundle(),
    jpLife: {
      rain: String(rainText || '').slice(0, 420),
      train: String(trainText || '').slice(0, 420),
      quake: String(quakeText || '').slice(0, 420),
    },
  };
}

function startHubHttpServer() {
  const jarvisUiDir = path.join(__dirname, 'jarvis-ui');
  const srv = http.createServer(async (req, res) => {
    const origin = req.headers.origin || '*';
    const corsHeaders = {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Headers': 'Authorization, Content-Type, X-FishPet-Token',
      'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
      'Access-Control-Allow-Private-Network': 'true',
    };
    if (req.method === 'OPTIONS') {
      res.writeHead(204, corsHeaders);
      res.end();
      return;
    }
    const send = (code, obj) => {
      res.writeHead(code, { ...corsHeaders, 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(obj));
    };
    const u = new URL(req.url || '/', 'http://127.0.0.1');

    // 0) Unified Reverse Proxy: /lecture/* -> local Lecture Copilot (:18795)
    if (u.pathname === '/lecture') {
      res.writeHead(302, { Location: '/lecture/' + (u.search || '') });
      res.end();
      return;
    }
    if (u.pathname.startsWith('/lecture/')) {
      const stripped = u.pathname.slice('/lecture'.length) + (u.search || '');
      proxyHttpToLocal(req, res, 18795, stripped || '/');
      return;
    }

    // 0.5) Serve J.A.R.V.I.S. Mobile PWA HUD static shell (no secrets in HTML; API still requires apiToken!)
    if (req.method === 'GET' && (u.pathname === '/' || u.pathname === '/jarvis' || u.pathname === '/jarvis/' || u.pathname === '/index.html' || u.pathname === '/manifest.json')) {
      const fileName = u.pathname === '/manifest.json' ? 'manifest.json' : 'index.html';
      const fp = path.join(jarvisUiDir, fileName);
      if (fs.existsSync(fp)) {
        const ct = fileName.endsWith('.json') ? 'application/manifest+json; charset=utf-8' : 'text/html; charset=utf-8';
        res.writeHead(200, { ...corsHeaders, 'Content-Type': ct, 'Cache-Control': 'no-cache' });
        res.end(fs.readFileSync(fp));
        return;
      }
    }

    if (u.pathname === '/api/health') {
      return send(200, {
        ok: true,
        mode: 'mac-hub',
        uptimeSec: Math.round(process.uptime()),
        hostname: os.hostname(),
        telegramFailover: { ...telegramFailoverState },
      });
    }
    // 局域网专属临时大肥鱼原声音频流端点（供小爱音箱 Play 增强版通过 Wi-Fi play_media 拉取播放，3 分钟自动过期）
    const clipMatch = u.pathname.match(/^\/api\/tts-clip\/([a-f0-9]{24})\.(?:mp3|wav)$/i);
    if (clipMatch && req.method === 'GET') {
      if (!isPrivateLanRemote(req.socket && req.socket.remoteAddress)) {
        return send(403, { ok: false, error: 'lan-only' });
      }
      const entry = ttsClipCache.get(clipMatch[1].toLowerCase());
      if (!entry || entry.expiresAt <= Date.now()) {
        return send(404, { ok: false, error: 'clip-expired' });
      }
      res.writeHead(200, {
        'Content-Type': entry.mime || 'audio/mpeg',
        'Content-Length': entry.buffer.length,
        'Cache-Control': 'no-store',
      });
      res.end(entry.buffer);
      return;
    }
    const auth = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim()
      || String(req.headers['x-fishpet-token'] || '').trim()
      || String(u.searchParams.get('token') || '');
    if (u.pathname === '/api/hakimi/mirror' && req.method === 'POST') {
      const lanTok = derivePcLanPowerToken();
      const okAuth = (hubConfig.apiToken && auth === hubConfig.apiToken)
        || (lanTok && auth === lanTok && isPrivateLanRemote(req.socket && req.socket.remoteAddress));
      if (!okAuth) return send(401, { ok: false, error: 'unauthorized' });
      try {
        const body = await readJsonBody(req, 6 * 1024 * 1024);
        const mirrorFile = path.join(USER_ACCOUNTS_DIR, 'hakimi-chat-log.json');
        const prev = readJsonSafe(mirrorFile, { items: [] });
        const byId = new Map();
        for (const it of (Array.isArray(prev.items) ? prev.items : [])) {
          if (it && it.id) byId.set(it.id, it);
        }
        for (const it of (Array.isArray(body.items) ? body.items : [])) {
          if (it && it.id) byId.set(it.id, it);
        }
        const merged = [...byId.values()]
          .map((it) => ({ ...it, at: new Date(Date.parse(it.at || '') || 0).toISOString() }))
          .sort((a, b) => (Date.parse(a.at || '') || 0) - (Date.parse(b.at || '') || 0))
          .slice(-120);
        fs.writeFileSync(mirrorFile, JSON.stringify({
          version: 1,
          updatedAt: new Date().toISOString(),
          conversationId: body.conversationId || prev.conversationId || '',
          items: merged,
        }, null, 2) + '\n', 'utf8');
        return send(200, { ok: true, count: merged.length });
      } catch (e) {
        return send(400, { ok: false, error: (e && e.message) || 'bad-mirror' });
      }
    }
    if ((u.pathname === '/api/health/theater-context' || u.pathname === '/api/health/dsh-context') && req.method === 'GET') {
      const lanTok = derivePcLanPowerToken();
      const isTrustedLan = isPrivateLanRemote(req.socket && req.socket.remoteAddress);
      const okAuth = isTrustedLan
        || (hubConfig.apiToken && auth === hubConfig.apiToken)
        || (lanTok && auth === lanTok);
      if (!okAuth) return send(401, { ok: false, error: 'unauthorized' });
      const snap = healthGuard.getSnapshot();
      const latest = (snap && snap.latest) || {};
      const daysFile = readJsonSafe(path.join(USER_ACCOUNTS_DIR, 'health-icloud-days.json'), null);
      const days = (daysFile && Array.isArray(daysFile.days)) ? daysFile.days : [];
      const now = Date.now();
      let wakeAt = '';
      let sleepFrom = '';
      let sleepTo = '';
      let awakeHours = null;
      let recentSleepHours = Number(latest.sleepHours || 0);
      if (days.length) {
        const lastDay = days[days.length - 1];
        const prevDay = days.length >= 2 ? days[days.length - 2] : null;
        const sleepDet = (lastDay && lastDay.sleepDetail) || (prevDay && prevDay.sleepDetail) || null;
        if (sleepDet) {
          sleepFrom = String(sleepDet.from || '');
          sleepTo = String(sleepDet.to || '');
        }
        if (sleepDet && sleepDet.to) {
          const m = String(sleepDet.to).match(/(\d{2})\/(\d{2})\s+(\d{2}):(\d{2})/);
          if (m) {
            let yr = new Date().getFullYear();
            let wakeMs = Date.parse(`${yr}-${m[1]}-${m[2]}T${m[3]}:${m[4]}:00+09:00`);
            if (Number.isFinite(wakeMs) && wakeMs > now + 86400000 * 180) {
              yr -= 1;
              wakeMs = Date.parse(`${yr}-${m[1]}-${m[2]}T${m[3]}:${m[4]}:00+09:00`);
            }
            if (Number.isFinite(wakeMs) && wakeMs <= now + 3600000) {
              wakeAt = `${m[3]}:${m[4]}`;
              awakeHours = Number(Math.max(0, (now - wakeMs) / 3600000).toFixed(1));
            }
          }
        }
        const sLast = Number((lastDay && lastDay.sleepHours) || 0);
        const sPrev = Number((prevDay && prevDay.sleepHours) || 0);
        if (sLast > 0 && sLast < 4 && sPrev > 0) {
          recentSleepHours = Number((sLast + sPrev).toFixed(1));
          if (prevDay && prevDay.sleepDetail && prevDay.sleepDetail.from) {
            sleepFrom = String(prevDay.sleepDetail.from);
          }
        } else if (sLast > 0) recentSleepHours = Number(sLast.toFixed(1));
        else if (sPrev > 0) recentSleepHours = Number(sPrev.toFixed(1));
      }
      const pickDayMetric = (k) => {
        for (let i = days.length - 1; i >= 0; i--) {
          const v = days[i] && days[i][k];
          if (v !== undefined && v !== null && Number.isFinite(Number(v))) return Number(v);
        }
        return null;
      };
      const valOf = (x) => (x && typeof x === 'object' ? Number(x.value) : Number(x));
      const hrv = Number.isFinite(valOf(latest.hrv)) ? valOf(latest.hrv) : pickDayMetric('hrv');
      const rhr = Number.isFinite(valOf(latest.restingHeartRate)) ? valOf(latest.restingHeartRate) : pickDayMetric('restingHeartRate');
      const hr = Number.isFinite(valOf(latest.heartRate)) ? valOf(latest.heartRate) : pickDayMetric('heartRate');
      const spo2 = Number.isFinite(valOf(latest.spo2)) ? valOf(latest.spo2) : pickDayMetric('spo2');
      const respiratoryRate = Number.isFinite(valOf(latest.respiratoryRate)) ? valOf(latest.respiratoryRate) : pickDayMetric('respiratoryRate');
      const wristTemp = Number.isFinite(valOf(latest.bodyTemp))
        ? valOf(latest.bodyTemp)
        : (Number.isFinite(valOf(latest.wristTemp)) ? valOf(latest.wristTemp) : pickDayMetric('bodyTemp'));
      const steps = Number.isFinite(valOf(latest.steps)) ? valOf(latest.steps) : pickDayMetric('steps');
      const justWokeUp = awakeHours !== null && awakeHours <= 6.0 && recentSleepHours >= 5.0;
      const isSleepDeprived = !justWokeUp && ((recentSleepHours > 0 && recentSleepHours < 5.0 && (awakeHours === null || awakeHours >= 10)) || (hrv !== null && hrv < 28));
      const isFreshRecovery = !isSleepDeprived && hrv !== null && hrv >= 55 && recentSleepHours >= 7.0;
      const realObsAt = (latest.heartRate && latest.heartRate.observedAt)
        || (daysFile && daysFile.observedAt)
        || (snap && snap.updatedAt)
        || '';
      const staleMinutes = realObsAt && Number.isFinite(Date.parse(realObsAt))
        ? Math.max(0, Math.round((now - Date.parse(realObsAt)) / 60000))
        : null;
      return send(200, {
        ok: true,
        observedAt: realObsAt,
        staleMinutes,
        heartRate: hr,
        restingHeartRate: rhr,
        hrv,
        spo2,
        respiratoryRate,
        wristTemp,
        steps,
        sleepHours: recentSleepHours || null,
        sleepFrom,
        sleepTo,
        wakeAt,
        awakeHours,
        justWokeUp,
        isSleepDeprived,
        isFreshRecovery,
      });
    }
    const isTrustedClient = isPrivateLanRemote(req.socket && req.socket.remoteAddress);
    if (!isTrustedClient && (!hubConfig.apiToken || auth !== hubConfig.apiToken)) {
      return send(401, { ok: false, error: 'unauthorized' });
    }
    try {
      if (u.pathname === '/api/clip' && req.method === 'GET') {
        const text = await readLocalClipboard();
        return send(200, { ok: true, text, updatedAt: clipboardStore.updatedAt });
      }
      if (u.pathname === '/api/clip' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const st = writeLocalClipboard(body.text || '');
        return send(200, { ok: true, length: st.text.length, updatedAt: st.updatedAt });
      }
      if (u.pathname === '/api/wol' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const t = (body.name && hubConfig.wolTargets.find((x) => x.name === body.name)) || hubConfig.wolTargets[0];
        if (!t) return send(404, { ok: false, error: 'no-wol-target' });
        const r = await wol.sendMagicPacket(t.mac, { subnetBroadcast: hubConfig.subnetBroadcast });
        return send(200, { ok: true, target: t.name, ...r });
      }
      if (u.pathname === '/api/health/ingest' && req.method === 'POST') {
        const body = await readJsonBody(req, 15 * 1024 * 1024);
        const res = healthGuard.ingest(body);
        if (!res.ok) return send(400, res);
        log(`health ingest ok source=${res.source} keys=${res.ingestedKeys.join(',')} alerts=${res.alerts.length}`);
        if (res.alerts.length) {
          dispatchHealthAlerts(res.alerts, { source: res.source }).catch(() => {});
        }
        return send(200, res);
      }
      if (u.pathname === '/api/health/metrics' && req.method === 'GET') {
        return send(200, {
          ok: true,
          summary: healthGuard.formatCompactBriefLine(),
          text: healthGuard.formatStatusText(),
          snapshot: healthGuard.getSnapshot(),
        });
      }
      if (u.pathname === '/api/pc/power' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const t = (body.name && hubConfig.wolTargets.find((x) => x.name === body.name)) || hubConfig.wolTargets[0];
        const r = await controlWindowsPc(body.action || 'sleep', t);
        return send(r.ok ? 200 : 502, r);
      }
      if (u.pathname === '/api/scene' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const scene = String(body.scene || '').trim().toLowerCase();
        const extra = String(body.extra || '').trim();
        if (scene === 'leave_home') {
          const [trainTxt, rainTxt] = await Promise.all([
            jpLifeGuard.formatTrainStatusText().catch(() => ''),
            jpLifeGuard.formatRainRadarText().catch(() => ''),
          ]);
          const msg = `🚪 已确认外出并切入离家安防模式！顺手给你报一下今日通勤与抵达天气：\n\n${rainTxt}\n\n${trainTxt.slice(0, 900)}`;
          if (mobileNotifier && mobileNotifier.telegramReady()) {
            mobileNotifier.sendTelegramMessage(msg).catch(() => {});
          }
          speakOnMacSpeaker('一路顺风！已切入离家安防模式，空调和小太阳已检查关闭。').catch(() => {});
          return send(200, { ok: true, scene });
        }
        if (scene === 'welcome_home') {
          stopIntruderSirenLoop();
          let activeParcels = 0;
          try {
            const snap = mailParcel.getSnapshot();
            activeParcels = (snap.parcels || []).filter((p) => !p.done && !p.archived).length;
          } catch {}
          const parcelTip = activeParcels > 0 ? `目前还有 ${activeParcels} 件在途快递。` : '';
          speakOnMacSpeaker(`欢迎回家！身份核验通过，安防已解除。${parcelTip}屋里灯光已经帮你亮起啦，辛苦啦！`).catch(() => {});
          if (mobileNotifier && mobileNotifier.telegramReady()) {
            mobileNotifier.sendTelegramMessage(`🏠 欢迎回家！iPhone 位置 + 家庭 Wi-Fi 核验通过（PASS），已切回在家模式并解除布防。${parcelTip}`).catch(() => {});
          }
          return send(200, { ok: true, scene });
        }
        if (scene === 'intruder_alert') {
          const tsStr = new Date().toLocaleString('zh-CN', { hour12: false });
          const reason = extra || '离家状态下大门门磁触发，且未核验到主人 iPhone 位置与家庭 Wi-Fi';
          const alertText = `🚨【401 室入侵者最高级警报】\n• 触发时间：${tsStr}\n• 判定依据：${reason}\n• 现场处置：已拉满室内强光 + WOL 唤醒台式机亮屏接力 MR3 + 启动 Mac mini 日/英/中三语循环威慑广播（门磁合上且室内连续 5 分钟无移动将自动停警并恢复布防）\n\n如果只是手机没电/忘连 Wi-Fi 导致误报，请点下方按钮 1 秒解除：`;
          wakePcForEmergencyAlert('intruder-alert').catch(() => {});
          startIntruderSirenLoop();
          pushNotify({
            event: 'hardwareAlert',
            title: '🚨 401室入侵者警报！大门异常开启',
            body: alertText,
            priority: 'urgent',
            barkCall: true,
            replyMarkup: {
              inline_keyboard: [[
                { text: '✅ 是我自己（立即解除警报）', callback_data: 'ha:sec:dismiss' },
                { text: '🏠 查看家居实况', callback_data: 'ha:refresh' },
              ]],
            },
          });
          return send(200, { ok: true, scene, alerted: true });
        }
        if (scene === 'intruder_cleared') {
          stopIntruderSirenLoop();
          if (mobileNotifier && mobileNotifier.telegramReady()) {
            mobileNotifier.sendTelegramMessage(
              '🟢 401 室警报已自动停止：大门门磁已合上且室内人体感应连续 5 分钟无反应，已关闭威慑强光与三语循环广播，并自动恢复「离家布防」状态。'
            ).catch(() => {});
          }
          return send(200, { ok: true, scene, cleared: true });
        }
        if (scene === 'intruder_dismiss') {
          stopIntruderSirenLoop();
          const haUrl = String((hubConfig.homeAssistant && hubConfig.homeAssistant.url) || '').replace(/\/+$/, '');
          const haTok = String((hubConfig.homeAssistant && hubConfig.homeAssistant.token) || '').trim();
          if (haUrl && haTok) {
            fetch(`${haUrl}/api/services/input_select/select_option`, {
              method: 'POST',
              headers: { Authorization: 'Bearer ' + haTok, 'Content-Type': 'application/json' },
              body: JSON.stringify({ entity_id: 'input_select.home_presence_mode', option: 'home' }),
              signal: AbortSignal.timeout(5000),
            }).catch(() => {});
          }
          speakOnMacSpeaker('已收到主人确认，入侵警报已解除，欢迎回家。').catch(() => {});
          return send(200, { ok: true, scene });
        }
        if (scene === 'bath_fan_started') {
          speakOnMacSpeaker('洗完澡啦！脱衣室小循环扇已经自动开启吹干浴室。千万别让手臂自然风干，直接用手掌刮掉明水，趁微湿三分钟内把白底蓝标圆罐 CeraVe 抹匀大小臂锁水哦！').catch(() => {});
          if (mobileNotifier && mobileNotifier.telegramReady()) {
            mobileNotifier.sendTelegramMessage(
              '🛁 浴室自动吹干循环扇（PCF-MKM15N）已开启！\n'
              + '🚫 **严禁自然风干 & 严禁毛巾搓澡**（风干会反向抽干角质水分加重鸡皮肤）！\n'
              + '✨ **10 秒懒人湿涂法**：关花洒直接用手掌刮掉大小臂明水（或浴巾轻按不摩擦），趁微湿 3 分钟内涂匀 **白底蓝标圆罐 CeraVe SA**（或处方尿素 20% 软膏）把水汽直接锁进皮肤里～'
            ).catch(() => {});
          }
          return send(200, { ok: true, scene });
        }
        if (scene === 'laundry_check') {
          const advice = await jpLifeGuard.getLaundryAdvice();
          speakOnMacSpeaker(`查好白井未来四小时雨云雷达啦：${advice}`).catch(() => {});
          if (mobileNotifier && mobileNotifier.telegramReady()) {
            mobileNotifier.sendTelegramMessage(`🧺 洗衣问天决策：\n${advice}`).catch(() => {});
          }
          return send(200, { ok: true, scene, advice });
        }
        if (scene === 'study_game') {
          const t = hubConfig.wolTargets && hubConfig.wolTargets[0];
          if (t) wol.sendMagicPacket(t.mac, { subnetBroadcast: hubConfig.subnetBroadcast }).catch(() => {});
          speakOnMacSpeaker('游戏模式已就位，正在帮你唤醒台式机啦！').catch(() => {});
          return send(200, { ok: true, scene });
        }
        if (scene === 'xbox_cinema') {
          smartHome.controlXbox('on').catch(() => {});
          speakOnMacSpeaker('客厅 Xbox 影院模式开启，玩得开心哦！').catch(() => {});
          return send(200, { ok: true, scene });
        }
        if (scene === 'weigh_in' || scene === 'morning_brief') {
          const [rainTxt, trainTxt] = await Promise.all([
            jpLifeGuard.formatRainRadarText().catch(() => ''),
            jpLifeGuard.formatTrainStatusText().catch(() => ''),
          ]);
          const tempTip = extra && !Number.isNaN(Number(extra))
            ? `阳台实测室外温度 ${Number(extra).toFixed(1)} 度，`
            : '';
          speakOnMacSpeaker(`早安！${tempTip}我已经把白井出发和神保町抵达天气还有电车状态发到你手机啦，出门顺顺利利哦！`).catch(() => {});
          if (mobileNotifier && mobileNotifier.telegramReady()) {
            mobileNotifier.sendTelegramMessage(`🌅 ${scene === 'weigh_in' ? '上秤早安简报' : '早安通勤简报'}\n\n${rainTxt}\n\n${trainTxt.slice(0, 700)}`).catch(() => {});
          }
          return send(200, { ok: true, scene });
        }
        return send(400, { ok: false, error: 'unknown-scene' });
      }
      if (u.pathname === '/api/ask' && req.method === 'POST') {
        if (pcAutoSleepTimer) cancelPcAutoSleep('voice-or-siri-activity');
        const body = await readJsonBody(req);
        const q = String(body.text || '').trim();
        if (!q) return send(400, { ok: false, error: 'empty-text' });
        if (/(?:我要|准备|打算|去|开始|马上)?(?:吹|烘干|烘一下|吹干)(?:个|一下)?头发|开吹风机|吹发护闸/i.test(q)) {
          const minM = q.match(/(\d{1,2})\s*(?:分钟|分)/);
          const hRes = await executeHairGuard('start', { durationMin: minM ? Number(minM[1]) : 10, speakLocal: body.speakLocal !== false });
          return send(200, { ok: true, action: 'hair_guard_start', text: hRes.speech || hRes.text, detail: hRes.text });
        }
        if (/(?:头发)?(?:吹|烘)完(?:了|啦)?|关吹风机|(?:吹完|护闸)恢复空调/i.test(q)) {
          const hRes = await executeHairGuard('done', { speakLocal: body.speakLocal !== false });
          return send(200, { ok: true, action: 'hair_guard_done', text: hRes.speech || hRes.text, detail: hRes.text });
        }
        const wantAudio = body.returnAudio === true || u.searchParams.get('audio') === '1';
        const coachStyle = body.mode === 'coach' || String(body.source || '').toLowerCase().includes('watch');
        const effectiveQ = coachStyle
          ? `[来自 Apple Watch 实时语音求助：请直接给出简洁清晰的口语化步骤指导，控制在 2-4 句以内，方便手表扬声器朗读]\n${q}`
          : q;
        const answer = await runCompanionChat(effectiveQ, body.source || 'Siri');
        if (body.speakLocal === true) speakOnMacSpeaker(answer).catch(() => {});
        if (wantAudio) {
          const voiceRes = await synthesizeExternalVoice(answer);
          if (voiceRes && voiceRes.audio) {
            res.writeHead(200, {
              'Content-Type': voiceRes.mime || 'audio/mpeg',
              'Content-Length': voiceRes.audio.length,
              'X-FishPet-Text': encodeURIComponent(String(answer || '').slice(0, 600)),
              'Cache-Control': 'no-store',
            });
            res.end(voiceRes.audio);
            return;
          }
        }
        let audioUrl = '';
        if (body.includeAudioUrl === true) {
          const voiceRes = await synthesizeExternalVoice(answer);
          if (voiceRes && voiceRes.audio) {
            audioUrl = registerTtsClip(voiceRes.audio, voiceRes.mime).url;
          }
        }
        return send(200, { ok: true, text: answer, ...(audioUrl ? { audioUrl } : {}) });
      }
      if (u.pathname === '/api/hair' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const act = String(body.action || 'start').toLowerCase();
        const durMin = Number(body.durationMin) || 10;
        const hRes = await executeHairGuard(act, { durationMin: durMin, speakLocal: body.speakLocal !== false });
        return send(200, { ok: true, ...hRes });
      }
      if (u.pathname === '/api/watch/coach' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const rawQ = String(body.text || '').trim();
        if (!rawQ) return send(400, { ok: false, error: 'empty-text' });

        if (body.target === 'agy' || body.target === 'chat') {
          watchVoiceTarget = body.target;
        }
        const handoff = resolveWatchHandoff(rawQ, hubConfig.petName);
        let handoffPrefix = '';
        let activeQ = rawQ;
        const sendWatchAudioOrJson = async (text, { handoffFlag = false } = {}) => {
          const wantAudioReply = body.returnAudio !== false && u.searchParams.get('json') !== '1';
          if (body.speakLocal === true) speakOnMacSpeaker(text).catch(() => {});
          if (wantAudioReply) {
            const voiceRes = await synthesizeExternalVoice(text);
            if (voiceRes && voiceRes.audio) {
              res.writeHead(200, {
                'Content-Type': voiceRes.mime || 'audio/mpeg',
                'Content-Length': voiceRes.audio.length,
                'X-FishPet-Target': watchVoiceTarget,
                'X-FishPet-Text': encodeURIComponent(String(text || '').slice(0, 600)),
                'Cache-Control': 'no-store',
              });
              res.end(voiceRes.audio);
              return;
            }
          }
          return send(200, { ok: true, target: watchVoiceTarget, handoff: handoffFlag, text });
        };

        if (handoff) {
          const switched = handoff.toTarget !== watchVoiceTarget;
          watchVoiceTarget = handoff.toTarget;
          if (handoff.switchOnly) {
            const ack = switched
              ? (watchVoiceTarget === 'chat'
                ? `${hubConfig.petName}接棒啦！现在归我听你指挥，不花哈基米额度，直接说事儿吧！`
                : '哈基米接棒就位！我在听，直接说下一步想干嘛！')
              : (watchVoiceTarget === 'chat'
                ? `${hubConfig.petName}本来就在接听啦，直接说事儿吧！`
                : '哈基米本来就在听着呢，直接说下一步！');
            return await sendWatchAudioOrJson(ack, { handoffFlag: switched });
          }
          if (switched) {
            handoffPrefix = watchVoiceTarget === 'chat' ? `${hubConfig.petName}接棒！` : '哈基米接棒！';
          }
          activeQ = handoff.forwardedText || rawQ;
        }

        const isAsync = body.async === true || u.searchParams.get('async') === '1';
        if (isAsync) {
          const targetNow = watchVoiceTarget;
          const ackLine = handoffPrefix
            ? `${handoffPrefix}收到啦，我正在后台处理，弄完立刻推你手表通知！`
            : (targetNow === 'chat'
              ? `收到啦，${hubConfig.petName}正在后台帮你查，弄完马上推通知给你！`
              : '收到！哈基米正在后台处理，弄完立刻把结论推回你手表！');
          // 后台异步执行并在完成后通过 Telegram + Bark（及可选本机音箱）回推，彻底避开 Apple Watch Shortcuts 30s 超时
          (async () => {
            try {
              let bgReply = '';
              if (targetNow === 'chat') {
                const promptFish = `[来自 Apple Watch 后台对讲任务：请简洁清晰回复]\n${activeQ}`;
                bgReply = await runCompanionChat(promptFish, 'AppleWatch');
              } else {
                const promptAgy = `[主人通过 Apple Watch 语音对讲发起后台任务，完成后将直接推送到手表通知，请给出清晰结论与关键步骤]\n${activeQ}`;
                const resAgy = await agyBridge.ask(promptAgy, {
                  forceNew: body.forceNew === true,
                  includeContext: body.includeContext !== false,
                });
                bgReply = resAgy.ok ? resAgy.text : `⚠️ 哈基米后台处理未完成：${resAgy.error || '未知错误'}`;
              }
              if (bgReply) {
                const head = targetNow === 'chat' ? `⌚ ${hubConfig.petName}回信` : '⌚ 🧠 哈基米回信';
                const fullMsg = `${head}（问：${activeQ.slice(0, 36)}${activeQ.length > 36 ? '…' : ''}）\n\n${bgReply}`;
                if (mobileNotifier && mobileNotifier.telegramReady()) {
                  await mobileNotifier.sendTelegramMessage(fullMsg.slice(0, 3900)).catch(() => {});
                }
                if (mobileNotifier && typeof mobileNotifier.sendBark === 'function') {
                  await mobileNotifier.sendBark(head, bgReply.slice(0, 240)).catch(() => {});
                }
                if (body.speakLocal === true) speakOnMacSpeaker(bgReply.slice(0, 260)).catch(() => {});
              }
            } catch (bgErr) {
              log('watch/coach async err: ' + ((bgErr && bgErr.message) || bgErr));
            }
          })();
          return await sendWatchAudioOrJson(ackLine, { handoffFlag: Boolean(handoffPrefix) });
        }

        let finalReply = '';
        if (watchVoiceTarget === 'chat') {
          // 大肥鱼接棒：0 消耗哈基米额度，原生直通吹发护闸 / 空调扫地机实控 / 陪聊
          if (/(?:我要|准备|打算|去|开始|马上)?(?:吹|烘干|烘一下|吹干)(?:个|一下)?头发|开吹风机|吹发护闸/i.test(activeQ)) {
            const minM = activeQ.match(/(\d{1,2})\s*(?:分钟|分)/);
            const hRes = await executeHairGuard('start', { durationMin: minM ? Number(minM[1]) : 10, speakLocal: false });
            finalReply = hRes.speech || hRes.text;
          } else if (/(?:头发)?(?:吹|烘)完(?:了|啦)?|关吹风机|(?:吹完|护闸)恢复空调/i.test(activeQ)) {
            const hRes = await executeHairGuard('done', { speakLocal: false });
            finalReply = hRes.speech || hRes.text;
          } else if (smartHome.isConfigured() && /(?:开|关|关闭|打开|调|设|定).*空调|空调.*(?:开|关|度|制冷|制热|暖气|冷气|除湿|送风|自动)/i.test(activeQ)) {
            const acRes = await smartHome.controlClimate(activeQ).catch((e) => ({ ok: false, error: (e && e.message) || String(e) }));
            finalReply = acRes.ok ? acRes.text : `空调控制有点小状况：${acRes.error}`;
          } else if (smartHome.isConfigured() && /(?:扫地|扫地机|扫地机器人).*(?:开始|清扫|扫|停|暂停|回充|回家)|(?:开始|去|暂停)扫地|扫地机回充/i.test(activeQ)) {
            const vacArg = /回充|回家/.test(activeQ) ? 'dock' : (/停|暂停/.test(activeQ) ? 'pause' : 'start');
            const vRes = await smartHome.controlVacuum(vacArg).catch((e) => ({ ok: false, error: (e && e.message) || String(e) }));
            finalReply = vRes.ok ? vRes.text : `扫地机控制失败：${vRes.error}`;
          } else {
            const promptFish = `[来自 Apple Watch 实时对讲机：请用2到4句简洁口语化中文直接回复，不要带Markdown符号，方便手表播报]\n${activeQ}`;
            finalReply = await runCompanionChat(promptFish, 'AppleWatch');
          }
        } else {
          // 哈基米接棒（默认）：直连反重力参谋，附带大肥鱼实时情报快照
          const promptAgy = `[主人正通过 Apple Watch Ultra 2 实时语音对讲机求助，双手正在干活！请用简洁口语化中文直接给当前这一步的操作指导（2到4句，不要长篇大论和Markdown符号）]\n${activeQ}`;
          const resAgy = await agyBridge.ask(promptAgy, {
            forceNew: body.forceNew === true,
            includeContext: body.includeContext !== false,
          });
          if (!resAgy.ok) return send(500, resAgy);
          finalReply = resAgy.text;
        }

        const spokenText = handoffPrefix ? `${handoffPrefix}${finalReply}` : finalReply;
        return await sendWatchAudioOrJson(spokenText, { handoffFlag: Boolean(handoffPrefix) });
      }
      if (u.pathname === '/api/agy' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const q = String(body.text || '').trim();
        if (!q) return send(400, { ok: false, error: 'empty-text' });
        const wantAudio = body.returnAudio === true || u.searchParams.get('audio') === '1';
        const isAsync = body.async === true || u.searchParams.get('async') === '1';
        if (isAsync) {
          const ackText = '收到！哈基米已在后台接单处理，弄完立刻推你手表通知！';
          (async () => {
            try {
              const resAgy = await agyBridge.ask(q, {
                forceNew: body.forceNew === true,
                includeContext: body.includeContext !== false,
              });
              const replyText = resAgy.ok ? resAgy.text : `⚠️ 哈基米后台任务未完成：${resAgy.error || '未知错误'}`;
              const fullMsg = `⌚ 🧠 哈基米回信（问：${q.slice(0, 36)}${q.length > 36 ? '…' : ''}）\n\n${replyText}`;
              if (mobileNotifier && mobileNotifier.telegramReady()) {
                await mobileNotifier.sendTelegramMessage(fullMsg.slice(0, 3900)).catch(() => {});
              }
              if (mobileNotifier && typeof mobileNotifier.sendBark === 'function') {
                await mobileNotifier.sendBark('⌚ 🧠 哈基米回信', replyText.slice(0, 240)).catch(() => {});
              }
              if (resAgy.ok && body.speakLocal === true) speakOnMacSpeaker(replyText.slice(0, 260)).catch(() => {});
            } catch (bgErr) {
              log('api/agy async err: ' + ((bgErr && bgErr.message) || bgErr));
            }
          })();
          if (wantAudio) {
            const voiceRes = await synthesizeExternalVoice(ackText);
            if (voiceRes && voiceRes.audio) {
              res.writeHead(202, {
                'Content-Type': voiceRes.mime || 'audio/mpeg',
                'Content-Length': voiceRes.audio.length,
                'X-FishPet-Text': encodeURIComponent(ackText),
                'X-FishPet-Async': '1',
                'Cache-Control': 'no-store',
              });
              res.end(voiceRes.audio);
              return;
            }
          }
          return send(202, { ok: true, accepted: true, async: true, text: ackText });
        }
        const resAgy = await agyBridge.ask(q, {
          forceNew: body.forceNew === true,
          includeContext: body.includeContext === true,
        });
        if (resAgy.ok && body.speakLocal === true) speakOnMacSpeaker(resAgy.text).catch(() => {});
        if (resAgy.ok && wantAudio) {
          const voiceRes = await synthesizeExternalVoice(resAgy.text);
          if (voiceRes && voiceRes.audio) {
            res.writeHead(200, {
              'Content-Type': voiceRes.mime || 'audio/mpeg',
              'Content-Length': voiceRes.audio.length,
              'X-FishPet-Text': encodeURIComponent(String(resAgy.text || '').slice(0, 600)),
              'Cache-Control': 'no-store',
            });
            res.end(voiceRes.audio);
            return;
          }
        }
        return send(resAgy.ok ? 200 : 500, resAgy);
      }
      if (u.pathname === '/api/agy/usage' && req.method === 'GET') {
        const uRes = await agyBridge.fetchUsage();
        return send(uRes.ok ? 200 : 500, { ...uRes, text: agyBridge.formatUsageText(uRes) });
      }
      if (u.pathname === '/api/home' && req.method === 'GET') {
        return send(200, { ok: true, ...(await smartHome.buildDashboard()) });
      }
      if (u.pathname === '/api/jarvis/overview' && req.method === 'GET') {
        const overview = await buildJarvisOverview();
        return send(200, overview);
      }
      if (u.pathname === '/api/jarvis/ha-call' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const domain = String(body.domain || '').replace(/[^a-z0-9_]/gi, '');
        const service = String(body.service || '').replace(/[^a-z0-9_]/gi, '');
        const serviceData = (body.data && typeof body.data === 'object') ? body.data : {};
        if (!domain || !service) return send(400, { ok: false, error: 'missing-domain-or-service' });
        const haUrl = String((hubConfig.homeAssistant && hubConfig.homeAssistant.url) || '').replace(/\/+$/, '');
        const haTok = String((hubConfig.homeAssistant && hubConfig.homeAssistant.token) || '').trim();
        if (!haUrl || !haTok) return send(503, { ok: false, error: 'ha-not-configured' });
        const r = await fetch(`${haUrl}/api/services/${domain}/${service}`, {
          method: 'POST',
          headers: { Authorization: 'Bearer ' + haTok, 'Content-Type': 'application/json' },
          body: JSON.stringify(serviceData),
          signal: AbortSignal.timeout(8000),
        });
        const txt = await r.text().catch(() => '');
        return send(r.ok ? 200 : 502, { ok: r.ok, status: r.status, response: txt.slice(0, 300) });
      }
      if (u.pathname === '/api/jarvis/quick' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const action = String(body.action || '').trim();
        if (action === 'refresh_parcels') {
          const r = await mailParcel.refreshAllParcels({ force: true }).catch((e) => ({ ok: false, error: e.message }));
          return send(200, { ok: true, action, result: r });
        }
        if (action === 'refresh_market') {
          const r = await marketWatch.refreshAll({ emitAlerts: false, forceFresh: true }).catch((e) => ({ ok: false, error: e.message }));
          return send(200, { ok: true, action, result: r });
        }
        if (action === 'restart_sunshine') {
          execFile('bash', ['-lc', 'pkill -9 -i sunshine 2>/dev/null || true; sleep 1; open -a /Applications/Sunshine.app'], () => {});
          return send(200, { ok: true, action, message: 'Sunshine 正在重启' });
        }
        if (action === 'xiaoai_say') {
          const text = String(body.text || '').trim();
          if (!text) return send(400, { ok: false, error: 'empty-text' });
          const haUrl = String((hubConfig.homeAssistant && hubConfig.homeAssistant.url) || '').replace(/\/+$/, '');
          const haTok = String((hubConfig.homeAssistant && hubConfig.homeAssistant.token) || '').trim();
          if (!haUrl || !haTok) return send(503, { ok: false, error: 'ha-not-configured' });
          const r = await fetch(`${haUrl}/api/services/notify/send_message`, {
            method: 'POST',
            headers: { Authorization: 'Bearer ' + haTok, 'Content-Type': 'application/json' },
            body: JSON.stringify({ entity_id: 'notify.xiaomi_cn_986618023_l05c_play_text_a_5_3', message: text }),
            signal: AbortSignal.timeout(8000),
          });
          return send(r.ok ? 200 : 502, { ok: r.ok, action, status: r.status });
        }
        if (action === 'add_ledger') {
          const r = expenseLedger.addEntry({
            bank: body.bank || 'mufg',
            kind: 'debit',
            dir: Number(body.dir) > 0 ? 1 : -1,
            amount: Number(body.amount || 0),
            merchant: String(body.merchant || '手动记账').trim(),
            category: String(body.category || '📌 其他').trim(),
            source: 'jarvis-ui',
          });
          return send(r && r.ok ? 200 : 400, r || { ok: false });
        }
        return send(400, { ok: false, error: 'unknown-quick-action' });
      }
      // --- J.A.R.V.I.S. 2.0 Extended Module APIs ---
      if (u.pathname === '/api/jarvis/energy/series' && req.method === 'GET') {
        const month = String(u.searchParams.get('month') || '');
        return send(200, { ok: true, energy: jarvisModules.buildKeiyoDualSeries(month) });
      }
      if (u.pathname === '/api/jarvis/energy/reading' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const r = jarvisModules.addEnergyReading(body);
        return send(r.ok ? 200 : 400, { ...r, energy: jarvisModules.buildKeiyoDualSeries(body.month || '') });
      }
      if (u.pathname === '/api/jarvis/energy/import-csv' && req.method === 'POST') {
        const body = await readJsonBody(req, 4 * 1024 * 1024);
        const r = jarvisModules.importEnergyCsv(body);
        return send(r.ok ? 200 : 400, { ...r, energy: jarvisModules.buildKeiyoDualSeries(body.month || '') });
      }
      if (u.pathname === '/api/jarvis/energy/config' && req.method === 'POST') {
        const body = await readJsonBody(req);
        return send(200, jarvisModules.updateEnergyConfig(body));
      }
      if (u.pathname === '/api/jarvis/washer' && req.method === 'POST') {
        const body = await readJsonBody(req);
        return send(200, jarvisModules.setWasherManualStage(body.stage || 'idle'));
      }
      if (u.pathname === '/api/jarvis/print/file' && req.method === 'POST') {
        const body = await readJsonBody(req, 25 * 1024 * 1024);
        const mode = String(body.mode || 'text');
        if (mode === 'clean') {
          const r = await printerCtrl.printNozzleMaintenancePage();
          return send(r.ok ? 200 : 400, r);
        }
        if (mode === 'file' && body.base64) {
          const cleanB64 = String(body.base64).replace(/^data:[^;]+;base64,/, '');
          const buf = Buffer.from(cleanB64, 'base64');
          const ext = path.extname(String(body.filename || '.pdf')) || '.pdf';
          const r = await printerCtrl.printBuffer(buf, ext, { copies: Number(body.copies) || 1, title: body.filename || 'JARVIS-Print' });
          return send(r.ok ? 200 : 400, r);
        }
        const text = String(body.text || '').trim();
        if (!text) return send(400, { ok: false, error: '打印内容为空' });
        const r = await printerCtrl.printTextNote(text, body.title || 'JARVIS-Note');
        return send(r.ok ? 200 : 400, r);
      }
      if (u.pathname === '/api/jarvis/print/daily-receipt' && req.method === 'POST') {
        const ov = await buildJarvisOverview();
        const r = await jarvisModules.printDailyActionReceipt({
          calendarEvents: ov.calendar || [],
          parcels: ov.parcels || [],
          rainText: (ov.jpLife && ov.jpLife.rain) || '',
          energyPredYen: (ov.energy && ov.energy.combinedMonthPredYen) || 0,
        });
        return send(200, r);
      }
      if (u.pathname === '/api/jarvis/downloads' && req.method === 'GET') {
        return send(200, { ok: true, downloads: jarvisModules.getDownloads() });
      }
      if (u.pathname === '/api/jarvis/downloads/add' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const r = jarvisModules.enqueueDownload(body);
        return send(r.ok ? 200 : 400, r);
      }
      if (u.pathname === '/api/jarvis/downloads/cancel' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const r = jarvisModules.cancelDownload(body.id);
        return send(r.ok ? 200 : 400, r);
      }
      if (u.pathname === '/api/jarvis/parcel/done' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const q = String(body.id || body.trackingNo || body.query || '').trim();
        if (!q) return send(400, { ok: false, error: 'missing-parcel-id' });
        const r = mailParcel.markParcelDone(q, true);
        return send(r && r.ok ? 200 : 400, r || { ok: false });
      }
      if (u.pathname === '/api/jarvis/doc/scan' && req.method === 'POST') {
        const body = await readJsonBody(req, 16 * 1024 * 1024);
        const b64 = String(body.imageBase64 || '').replace(/^data:[^;]+;base64,/, '');
        if (!b64) return send(400, { ok: false, error: '图片数据为空' });
        const buf = Buffer.from(b64, 'base64');
        const scanRes = await docScanner.scanLifeDocumentImage({
          aiService,
          buffer: buf,
          mime: String(body.mime || 'image/jpeg'),
          caption: String(body.caption || ''),
        });
        return send(scanRes && scanRes.ok ? 200 : 400, scanRes || { ok: false, error: 'scan-failed' });
      }
      if (u.pathname === '/api/jarvis/doc/commit' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const out = { ok: true, calendar: null, ledger: null };
        if (body.addToCalendar && calendar && calendar.appleCaldav && calendar.appleCaldav.isConfigured()) {
          const startDate = new Date(body.startIso || `${body.date}T${body.time || '09:00'}:00+09:00`);
          const endDate = new Date(startDate.getTime() + (Number(body.durationMin) || 60) * 60000);
          if (!Number.isNaN(startDate.getTime())) {
            out.calendar = await calendar.appleCaldav.createEvent({
              subject: String(body.title || '单据事项').trim(),
              start: startDate,
              end: endDate,
              location: String(body.location || ''),
              notes: String(body.notes || '通过 J.A.R.V.I.S. 单据拍照录入'),
            }).catch((e) => ({ ok: false, error: e.message }));
          }
        }
        if (body.addToLedger && Number(body.amount) > 0) {
          out.ledger = expenseLedger.addEntry({
            bank: body.bank || 'mufg',
            kind: 'debit',
            dir: -1,
            amount: Number(body.amount),
            merchant: String(body.title || '单据账单').trim(),
            category: String(body.category || '📄 单据缴费').trim(),
            source: 'jarvis-doc-scan',
          });
        }
        return send(200, out);
      }
      if (u.pathname === '/api/jarvis/study/search' && req.method === 'GET') {
        const q = String(u.searchParams.get('q') || '');
        return send(200, jarvisModules.searchLectureKnowledge(q));
      }
      if (u.pathname === '/api/jarvis/study/action' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const r = jarvisModules.handleStudyAction(body);
        return send(r.ok ? 200 : 400, r);
      }
      if (u.pathname === '/api/jarvis/floorplan/bind' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const r = jarvisModules.bindFloorplanDevice(body.deviceKey, body.roomId);
        return send(r.ok ? 200 : 400, r);
      }
      if (u.pathname === '/api/jarvis/goodnight' && req.method === 'POST') {
        const r = await jarvisModules.executeGoodnight({
          haUrl: String((hubConfig.homeAssistant && hubConfig.homeAssistant.url) || '').replace(/\/+$/, ''),
          haToken: String((hubConfig.homeAssistant && hubConfig.homeAssistant.token) || '').trim(),
          controlWindowsPc,
          wolTargets: hubConfig.wolTargets || [],
          speakOnMacSpeaker,
        });
        return send(200, r);
      }
      if (u.pathname === '/api/jarvis/xbox' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const act = String(body.action || 'status').toLowerCase();
        const r = await smartHome.controlXbox(act).catch((e) => ({ ok: false, error: e.message }));
        return send(r && r.ok ? 200 : 400, r || { ok: false });
      }
      if (u.pathname === '/api/jarvis/subscriptions' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const r = jarvisModules.handleSubscriptionAction(body);
        return send(r.ok ? 200 : 400, r);
      }

function loadMergedHakimiLog(extraItems = []) {
  const mirrorFile = path.join(USER_ACCOUNTS_DIR, 'hakimi-chat-log.json');
  const mirror = readJsonSafe(mirrorFile, { items: [] });
  const localLog = agyBridge && typeof agyBridge.getChatLog === 'function' ? agyBridge.getChatLog(80) : { items: [] };
  // Prefer fresh extraItems (from live PC transcript+log); merge mirror/local without duplicating same reply
  const out = [];
  const seenIds = new Set();
  const seenReplyKeys = new Set();
  const addList = (list) => {
    if (!Array.isArray(list)) return;
    for (const raw of list) {
      if (!raw || !raw.id) continue;
      const ts = Date.parse(raw.at || '') || 0;
      const norm = { ...raw, at: ts ? new Date(ts).toISOString() : new Date().toISOString() };
      if (seenIds.has(norm.id)) continue;
      const rKey = String(norm.reply || '').replace(/\s+/g, '').slice(0, 44);
      if (rKey && seenReplyKeys.has(rKey)) continue;
      seenIds.add(norm.id);
      if (rKey) seenReplyKeys.add(rKey);
      out.push(norm);
    }
  };
  addList(extraItems);
  addList(localLog.items);
  addList(mirror.items);
  const items = out
    .sort((a, b) => (Date.parse(a.at || '') || 0) - (Date.parse(b.at || '') || 0))
    .slice(-120);
  if (extraItems && extraItems.length) {
    try {
      fs.writeFileSync(mirrorFile, JSON.stringify({ version: 1, updatedAt: new Date().toISOString(), items }, null, 2) + '\n', 'utf8');
    } catch {}
  }
  return items;
}

      const macJarvisQueue = global.__macJarvisQueue || (global.__macJarvisQueue = []);
      const isExplicitMacBackupIntent = (rawText) => {
        const t = String(rawText || '').trim();
        if (!t) return false;
        if (/(?:不要|不用|别|无需|不需要)\s*(?:备份|归档|留档|存保险箱)/i.test(t)) return false;
        return /(?:备份|存进?保险箱|放进?保险箱|归档留档|留档|存个?档|存个?备份|大肥鱼备份|交给大肥鱼|backup)/i.test(t);
      };
      const runMacJarvisJob = (job) => {
        if (!agyBridge || !job) return;
        if (typeof agyBridge.setLiveRunMeta === 'function') {
          agyBridge.setLiveRunMeta({
            runId: job.id,
            source: 'jarvis-mac',
            prompt: job.displayPrompt,
            attachments: job.attNames || [],
            startedAt: Date.now(),
          });
        }
        agyBridge.ask(job.promptForAgy, {
          source: 'jarvis-mac',
          displayPrompt: job.displayPrompt,
          attachments: job.attNames || [],
          includeContext: Boolean(job.includeContext),
        }).then((res) => {
          if (typeof agyBridge.setLiveRunMeta === 'function') agyBridge.setLiveRunMeta(null);
          if (res && !res.ok && typeof agyBridge.appendChatLog === 'function') {
            agyBridge.appendChatLog({
              source: 'jarvis-mac',
              prompt: job.displayPrompt,
              reply: res.error || '⚠️ 执行失败',
              attachments: job.attNames || [],
              ok: false,
            });
          }
          loadMergedHakimiLog(agyBridge.getChatLog(80).items);
        }).catch(() => {
          if (typeof agyBridge.setLiveRunMeta === 'function') agyBridge.setLiveRunMeta(null);
        }).finally(() => {
          setTimeout(() => {
            if (macJarvisQueue.length && agyBridge && !agyBridge.isBusy()) {
              runMacJarvisJob(macJarvisQueue.shift());
            }
          }, 220);
        });
      };

      if (u.pathname === '/api/hakimi/chat' && req.method === 'GET') {
        const pcRes = await proxyPcEndpoint('/api/pc/agy/history', 'GET', null, 2600);
        const pcOnline = Boolean(pcRes && pcRes.ok);
        const items = loadMergedHakimiLog(pcOnline ? (pcRes.items || []) : []);
        const macState = agyBridge && typeof agyBridge.getChatLog === 'function' ? agyBridge.getChatLog(10) : { busy: false, workState: 'idle' };
        const accFile = path.join(USER_ACCOUNTS_DIR, 'hakimi-accomplishments.json');
        const accomplishments = readJsonSafe(accFile, null);
        const pcQueueItems = (pcOnline && Array.isArray(pcRes.queueItems)) ? pcRes.queueItems : [];
        const macQItems = macJarvisQueue.map((q) => ({
          id: q.id,
          source: 'jarvis-mac',
          prompt: String(q.displayPrompt || '').slice(0, 48),
          attachments: q.attNames || [],
          queuedAt: q.queuedAt,
        }));
        const queueItems = [...pcQueueItems, ...macQItems];
        const busy = Boolean((pcOnline && pcRes.busy) || macState.busy);
        const workState = (pcOnline && pcRes.busy)
          ? (pcRes.workState || 'working')
          : (macState.busy ? (macState.workState || 'working') : 'idle');
        return send(200, {
          ok: true,
          pcOnline,
          backend: pcOnline ? 'windows-pc' : 'mac-mini',
          workState,
          busy,
          liveRun: (pcOnline && pcRes.liveRun) || macState.liveRun || null,
          queueCount: queueItems.length,
          queueItems,
          conversationId: (pcOnline && pcRes.conversationId) || macState.conversationId || '',
          mode: (pcOnline && pcRes.mode) || macState.mode || 'advisor',
          total: items.length,
          items,
          accomplishments,
        });
      }
      if (u.pathname === '/api/hakimi/queue/clear' && req.method === 'POST') {
        const pcRes = await proxyPcEndpoint('/api/pc/agy/queue/clear', 'POST', {}, 2500);
        const macCleared = macJarvisQueue.length;
        macJarvisQueue.length = 0;
        return send(200, { ok: true, cleared: Number((pcRes && pcRes.cleared) || 0) + macCleared, queueCount: 0 });
      }
      if (u.pathname === '/api/hakimi/abort' && req.method === 'POST') {
        const pcRes = await proxyPcEndpoint('/api/pc/agy/abort', 'POST', {}, 2500);
        const macStopped = agyBridge && typeof agyBridge.stop === 'function' ? agyBridge.stop() : false;
        if (agyBridge && typeof agyBridge.setLiveRunMeta === 'function') agyBridge.setLiveRunMeta(null);
        return send(200, { ok: true, stopped: Boolean((pcRes && pcRes.stopped) || macStopped) });
      }
      if (u.pathname === '/api/hakimi/send' && req.method === 'POST') {
        const body = await readJsonBody(req, 18 * 1024 * 1024);
        const rawText = String(body.text || '').trim();
        const atts = Array.isArray(body.attachments) ? body.attachments : [];
        if (!rawText && !atts.length) return send(400, { ok: false, error: 'empty-text' });

        // Prefer Windows PC active Hakimi session when PC bridge is online
        const pcRes = await proxyPcEndpoint('/api/pc/agy/send', 'POST', {
          text: rawText,
          attachments: atts,
          includeContext: Boolean(body.includeContext),
        }, 10000);
        if (pcRes && pcRes.ok) {
          return send(200, { ...pcRes, backend: 'windows-pc' });
        }
        if (pcRes && pcRes._httpStatus === 409) {
          return send(409, pcRes);
        }

        // Mac mini offline fallback: honor explicit backup routing first
        if (atts.length > 0 && isExplicitMacBackupIntent(rawText)) {
          const vaultDir = path.join(USER_ACCOUNTS_DIR, 'backup-vault');
          fs.mkdirSync(vaultDir, { recursive: true });
          const savedNames = [];
          for (const a of atts.slice(0, 6)) {
            if (!a || !a.base64) continue;
            const safeName = String(a.name || 'backup.bin').replace(/[^\w.\-\u4e00-\u9fff]/g, '_').slice(0, 80);
            const fullPath = path.join(vaultDir, `${Date.now()}-${safeName}`);
            const b64 = String(a.base64).replace(/^data:[^;]+;base64,/, '');
            fs.writeFileSync(fullPath, Buffer.from(b64, 'base64'));
            savedNames.push(safeName);
          }
          if (agyBridge && typeof agyBridge.appendChatLog === 'function') {
            agyBridge.appendChatLog({
              source: 'jarvis-backup',
              prompt: rawText,
              reply: `🐟 Windows 主机当前离线，已由 Mac mini 大肥鱼备份库暂存归档（${savedNames.length} 份）：${savedNames.join('、')}`,
              attachments: savedNames,
              ok: true,
            });
            loadMergedHakimiLog(agyBridge.getChatLog(80).items);
          }
          return send(200, { ok: true, routedTo: 'fishpet-backup', savedCount: savedNames.length, savedNames, backend: 'mac-mini' });
        }

        // Seamless fallback to Mac mini local agyBridge (with queue support)
        if (!agyBridge) return send(503, { ok: false, error: 'agy-unavailable' });
        const savedPaths = [];
        const attNames = [];
        if (atts.length) {
          const inboxDir = path.join(os.tmpdir(), 'fishpet-agy-inbox');
          fs.mkdirSync(inboxDir, { recursive: true });
          for (const a of atts.slice(0, 4)) {
            if (!a || !a.base64) continue;
            const safeName = String(a.name || 'upload.bin').replace(/[^\w.\-\u4e00-\u9fff]/g, '_').slice(0, 80);
            const fullPath = path.join(inboxDir, `${Date.now()}-${safeName}`);
            const b64 = String(a.base64).replace(/^data:[^;]+;base64,/, '');
            fs.writeFileSync(fullPath, Buffer.from(b64, 'base64'));
            savedPaths.push(fullPath);
            attNames.push(safeName);
          }
        }
        let promptForAgy = rawText;
        if (savedPaths.length === 1) {
          promptForAgy = `[主人通过 J.A.R.V.I.S. 网页端发来一份图片/附件，已保存在 Mac mini 路径：${savedPaths[0]}，请先用 read_file 查看再回复]${rawText ? '\n主人附言：' + rawText : ''}`;
        } else if (savedPaths.length > 1) {
          promptForAgy = `[主人通过 J.A.R.V.I.S. 网页端发来 ${savedPaths.length} 份图片/附件，已保存在 Mac mini 路径：\n${savedPaths.map((p, i) => `${i + 1}. ${p}`).join('\n')}${rawText ? '\n主人附言：' + rawText : ''}`;
        }
        const job = {
          id: 'macjarvis_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 5),
          promptForAgy,
          displayPrompt: rawText || `[附件: ${attNames.join(', ')}]`,
          attNames,
          includeContext: Boolean(body.includeContext),
          queuedAt: Date.now(),
        };
        if (agyBridge.isBusy() || macJarvisQueue.length > 0) {
          if (macJarvisQueue.length >= 12) macJarvisQueue.shift();
          macJarvisQueue.push(job);
          return send(200, { ok: true, accepted: true, queued: true, runId: job.id, queuePosition: macJarvisQueue.length, queueCount: macJarvisQueue.length, backend: 'mac-mini' });
        }
        send(200, { ok: true, accepted: true, queued: false, runId: job.id, queueCount: 0, backend: 'mac-mini' });
        runMacJarvisJob(job);
        return;
      }

async function proxyPcTheater(method = 'GET', bodyObj = null) {
  const target = hubConfig.wolTargets && hubConfig.wolTargets[0];
  if (!target || !target.ip) return { ok: false, error: 'no-pc-target' };
  const port = Number(target.powerPort || hubConfig.windowsLanBridgePort || 18791);
  const token = String(target.powerToken || derivePcLanPowerToken() || '');
  if (!token) return { ok: false, error: 'no-token' };
  const callOnce = async (ip) => {
    const r = await fetch(`http://${ip}:${port}/api/pc/theater`, {
      method,
      headers: {
        Authorization: 'Bearer ' + token,
        ...(bodyObj ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(bodyObj ? { body: JSON.stringify(bodyObj) } : {}),
      signal: AbortSignal.timeout(4500),
    });
    return r.json().catch(() => ({ ok: false, error: `http-${r.status}` }));
  };
  try {
    const res = await callOnce(target.ip);
    if (res && res.ok) return res;
  } catch {}
  const arpIp = await resolveWindowsPcIpByMac(target);
  if (arpIp && arpIp !== target.ip) {
    try {
      return await callOnce(arpIp);
    } catch {}
  }
  return { ok: false, error: 'pc-offline' };
}

      if (u.pathname === '/api/jarvis/balance/refresh' && req.method === 'POST') {
        const r = await jarvisModules.refreshDeepSeekBalance();
        return send(r && r.ok ? 200 : 400, r || { ok: false });
      }
      if (u.pathname === '/api/jarvis/scenarios' && req.method === 'GET') {
        const [haStates, lectureWatchdog, pcOnline, theaterRes] = await Promise.all([
          fetchAllHaStatesQuick().catch(() => []),
          homeScenarios.fetchLectureWatchdogSnapshot({
            baseUrl: `http://127.0.0.1:${Number(hubConfig.lecturePort || 18795)}`,
            token: hubConfig.apiToken || '',
          }).catch(() => ({ ok: false, sessions: [] })),
          isWindowsPcOnlineQuick().catch(() => false),
          proxyPcTheater('GET').catch(() => ({ ok: false })),
        ]);
        const airflow = homeScenarios.computeAirflowAdvice(haStates);
        return send(200, {
          ok: true,
          phoneGuard: phonePcGuard ? phonePcGuard.getStatus() : null,
          airflow,
          lectureWatchdog,
          pcOnline: Boolean(pcOnline),
          theater: (theaterRes && theaterRes.ok) ? theaterRes.theater : null,
        });
      }
      if (u.pathname === '/api/jarvis/sleep' && (req.method === 'POST' || req.method === 'GET')) {
        const body = req.method === 'POST' ? await readJsonBody(req) : {};
        const delaySec = body.delaySec != null ? Number(body.delaySec) : (u.searchParams.get('delay') != null ? Number(u.searchParams.get('delay')) : 30);
        const durationMin = body.durationMin != null ? Number(body.durationMin) : (u.searchParams.get('duration') != null ? Number(u.searchParams.get('duration')) : 480);
        const source = body.source || u.searchParams.get('source') || 'jarvis';
        const silent = body.silent === true || u.searchParams.get('silent') !== '0';
        const r = await phonePcGuard.startSleepMode({ delaySec, durationMin, source, silent });
        return send(200, r);
      }
      if (u.pathname === '/api/jarvis/wake' && (req.method === 'POST' || req.method === 'GET')) {
        const body = req.method === 'POST' ? await readJsonBody(req) : {};
        const sleepInfo = phonePcGuard.endSleepMode(body.source || u.searchParams.get('source') || 'jarvis-wake');
        const [haStates, lectureSnap] = await Promise.all([
          fetchAllHaStatesQuick().catch(() => []),
          homeScenarios.fetchLectureWatchdogSnapshot({
            baseUrl: `http://127.0.0.1:${Number(hubConfig.lecturePort || 18795)}`,
            token: hubConfig.apiToken || '',
          }).catch(() => ({ ok: false, sessions: [] })),
        ]);
        const airflow = homeScenarios.computeAirflowAdvice(haStates);
        const parcelRaw = readJsonSafe(path.join(USER_ACCOUNTS_DIR, 'mail-parcel.json'), { parcels: [] });
        const briefText = homeScenarios.buildWakeUpBriefText({
          sleepInfo,
          lectureSnap,
          parcels: (parcelRaw && parcelRaw.parcels) || [],
          airflow,
          phoneStatus: phonePcGuard.getStatus(),
        });
        const shouldPush = body.pushTelegram === true || u.searchParams.get('push') === '1' || u.searchParams.get('push') === 'true';
        if (shouldPush && mobileNotifier && mobileNotifier.telegramReady()) {
          mobileNotifier.sendTelegramMessage(briefText).catch(() => {});
        }
        // 睡眠模式关闭 -> 联动床头 S5-SPEAKER 自动语音起床播报（20 分钟防重，避免与床下人感/手动快捷指令重复播）
        const skipAudio = u.searchParams.get('silent') === '1' || body.silent === true;
        if (!skipAudio) {
          triggerBedsideWakeBrief({
            source: body.source || u.searchParams.get('source') || 'sleep-focus-off',
            sleepInfo,
            role: u.searchParams.get('role') === 'advisor' ? 'advisor' : 'pet',
          }).catch((e) => log('wake bedside brief err: ' + ((e && e.message) || e)));
        }
        return send(200, { ok: true, sleepInfo, airflow, lectureSnap, briefText, bedsideAudioTriggered: !skipAudio });
      }
      if (u.pathname === '/api/jarvis/wakeup-audio.mp3' && req.method === 'GET') {
        try {
          const role = u.searchParams.get('role') === 'advisor' ? 'advisor' : 'pet';
          const customText = String(u.searchParams.get('text') || '').trim();
          const st = getVoicePresetsState();
          const voiceId = role === 'advisor' ? st.advisorVoiceId : st.petVoiceId;
          const speed = role === 'advisor' ? (Number(st.advisorSpeed) || 1.05) : (Number(st.petSpeed) || 1.05);

          phonePcGuard.markWakeBriefFired();
          const spokenText = await buildWakeupSpeechText({ role, customText });
          const synth = await voiceTts.synthesize(spokenText, {
            enabled: true,
            voiceIdOverride: voiceId,
            speedOverride: speed,
          });
          if (!synth || !synth.ok || !synth.audio) {
            return send(502, { ok: false, error: (synth && synth.error) || 'tts-failed' });
          }
          const audioBuf = Buffer.from(synth.audio);
          res.writeHead(200, {
            'Content-Type': 'audio/mpeg',
            'Content-Length': audioBuf.length,
            'Cache-Control': 'no-store',
            'Content-Disposition': 'inline; filename="wakeup.mp3"',
          });
          res.end(audioBuf);
          log(`wakeup-audio.mp3 served role=${role} bytes=${audioBuf.length}`);
          return;
        } catch (e) {
          return send(500, { ok: false, error: (e && e.message) || 'wakeup-audio-err' });
        }
      }
      if (u.pathname === '/api/audio/devices' && req.method === 'GET') {
        const devices = await listMacAudioDevices();
        return send(200, { ok: true, devices, presets: SPEAKER_DEVICES });
      }
      if (u.pathname === '/api/audio/speak' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const txt = String((body && body.text) || '').trim();
        if (!txt) return send(400, { ok: false, error: 'missing-text' });
        const r = await speakOnMacSpeaker(txt, {
          target: String((body && body.target) || 'auto'),
          role: body && body.role === 'advisor' ? 'advisor' : 'pet',
          urgent: Boolean(body && body.urgent),
          broadcastAll: Boolean(body && body.broadcastAll),
          bypassSleepQuiet: Boolean(body && body.bypassSleepQuiet),
          waitForEnd: Boolean(body && body.waitForEnd),
          volume: body && body.volume != null ? Number(body.volume) : 1.0,
        });
        return send(200, {
          ok: Boolean(r && r.ok),
          played: Boolean(r && r.played),
          relayedToPc: Boolean(r && r.relayedToPc),
          playedOnMac: Boolean(r && r.playedOnMac),
          playedOnXiaoai: Boolean(r && r.playedOnXiaoai),
          macDevices: (r && r.macDevices) || [],
          error: (r && r.error) || '',
        });
      }
      if (u.pathname === '/api/jarvis/bedtime-sensors' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const r = phonePcGuard.setBedtimeSensors({
          deskEntityId: body && body.deskEntityId,
          bedEntityId: body && body.bedEntityId,
          bedFloorEntityId: body && body.bedFloorEntityId,
        });
        return send(200, r);
      }
      if (u.pathname === '/api/jarvis/phone-refresh' && (req.method === 'POST' || req.method === 'GET')) {
        const pg = await phonePcGuard.triggerPhoneRefresh();
        return send(200, { ok: true, phoneGuard: pg });
      }
      if (u.pathname === '/api/reminders/action' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const action = String((body && body.action) || '').trim();
        const remId = String((body && body.id) || '').trim();
        if (!remId) return send(400, { ok: false, error: 'missing-id' });
        if (action === 'ack') {
          if (typeof reminderCenter.confirm === 'function') reminderCenter.confirm(remId);
          reminderCenter.acknowledge(remId);
          log(`reminder synced from PC -> ack id=${remId}`);
          return send(200, { ok: true, action: 'ack', id: remId });
        }
        if (action === 'snooze') {
          const mins = Math.max(1, Number(body && body.mins) || 10);
          const next = reminderCenter.snooze(remId, mins);
          log(`reminder synced from PC -> snooze id=${remId} mins=${mins}`);
          return send(200, { ok: true, action: 'snooze', id: remId, next });
        }
        if (action === 'del') {
          const ok = reminderCenter.remove(remId);
          log(`reminder synced from PC -> del id=${remId} ok=${ok}`);
          return send(200, { ok: true, action: 'del', id: remId, removed: ok });
        }
        return send(400, { ok: false, error: 'unknown-action' });
      }
      if (u.pathname === '/api/jarvis/pc-display-off' && req.method === 'POST') {
        const r = await controlWindowsPc('display_off');
        return send(r && r.ok ? 200 : 400, r || { ok: false });
      }
      if (u.pathname === '/api/jarvis/theater' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const r = await proxyPcTheater('POST', body);
        return send(r && r.ok ? 200 : 503, r || { ok: false, error: 'pc-offline' });
      }
      if (u.pathname === '/api/jarvis/chat-voice' && req.method === 'POST') {
        const body = await readJsonBody(req);
        if (typeof body.sendVoice === 'boolean' && mobileNotifier && mobileNotifier.config && mobileNotifier.config.telegram) {
          mobileNotifier.config.telegram.sendVoice = body.sendVoice;
          mobileNotifier.saveConfig();
        }
        return send(200, { ok: true, sendVoice: Boolean(mobileNotifier && mobileNotifier.config && mobileNotifier.config.telegram && mobileNotifier.config.telegram.sendVoice !== false) });
      }
      if (u.pathname === '/api/wuwa648' && req.method === 'GET') {
        return send(200, { ok: true, state: loadWuwaDouble648Watch() });
      }
      if (u.pathname === '/api/wuwa648' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const act = String((body && body.action) || 'bought').toLowerCase();
        const st = act === 'reset'
          ? resetWuwaDouble648Watch()
          : markWuwaDouble648Purchased(String((body && body.source) || 'pc-bridge'));
        return send(200, { ok: true, state: st });
      }
      if (u.pathname === '/api/jarvis/context-db' && req.method === 'GET') {
        const force = u.searchParams.get('refresh') === '1';
        const snap = getHubUnifiedContextDb().buildSnapshot({ force });
        return send(200, { ok: true, db: snap });
      }
      if (u.pathname === '/api/jarvis/chat-context' && req.method === 'GET') {
        const q = String(u.searchParams.get('q') || '').trim();
        const maxChars = Math.min(4500, Math.max(800, Number(u.searchParams.get('maxChars')) || 2800));
        const db = getHubUnifiedContextDb();
        const brief = db.formatChatContext(q, { maxChars });
        const snap = db.buildSnapshot();
        return send(200, {
          ok: true,
          today: snap.today,
          updatedAt: snap.updatedAt,
          pantryCount: (snap.healthPantry && snap.healthPantry.pantryCount) || 0,
          brief,
        });
      }
      if (u.pathname === '/api/jarvis/voices' && req.method === 'GET') {
        return send(200, { ok: true, ...getVoicePresetsState() });
      }
      if (u.pathname === '/api/jarvis/voices/select' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const r = await switchActiveVoice({
          role: body.role === 'advisor' ? 'advisor' : 'pet',
          voiceId: String(body.voiceId || '').trim(),
          testSpeak: Boolean(body.testSpeak),
        });
        return send(r && r.ok ? 200 : 400, r || { ok: false });
      }
      if (u.pathname === '/api/jarvis/ledger/paypay-csv' && req.method === 'POST') {
        const body = await readJsonBody(req, 10 * 1024 * 1024);
        const rawB64 = String(body.csvBase64 || '').replace(/^data:[^;]+;base64,/, '');
        const buf = rawB64 ? Buffer.from(rawB64, 'base64') : Buffer.from(String(body.csvText || ''), 'utf8');
        if (!buf.length) return send(400, { ok: false, error: 'empty-csv' });
        const ppRes = expenseLedger.importPayPayCsvBuffer(buf, { fileName: String(body.fileName || 'paypay.csv') });
        return send(ppRes && ppRes.ok ? 200 : 400, { ...ppRes, report: expenseLedger.formatPayPayImportReport(ppRes) });
      }
      if (u.pathname === '/api/games/daily' && req.method === 'GET') {
        const snap = gameCalendar && typeof gameCalendar.getSnapshot === 'function' ? gameCalendar.getSnapshot() : {};
        const todayStr = new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10);
        const endStr = new Date(Date.now() + 9 * 3600 * 1000 + 21 * 86400000).toISOString().slice(0, 10);
        const enabledGames = (snap && snap.config && snap.config.enabledGames) || {};
        const catalogRaw = Array.isArray(snap && snap.catalog) ? snap.catalog : [];
        const catMap = new Map(catalogRaw.map((g) => [g.id, g]));
        const allEnabledEvents = (Array.isArray(snap && snap.events) ? snap.events : [])
          .filter((e) => e && enabledGames[e.gameId] && e.date)
          .map((e) => {
            const g = catMap.get(e.gameId) || {};
            return {
              id: e.id,
              gameId: e.gameId,
              gameName: g.shortName || g.name || e.gameId,
              color: g.color || '#3b82f6',
              date: e.date,
              endDate: e.endDate || null,
              title: e.title,
              category: e.category || 'event',
              estimated: Boolean(e.estimated),
              url: e.url || '',
            };
          })
          .sort((a, b) => String(a.date).localeCompare(String(b.date)));
        const upcomingEvents = allEnabledEvents
          .filter((e) => e.date >= todayStr && e.date <= endStr)
          .slice(0, 30);
        const catalog = catalogRaw.map((g) => ({
          id: g.id,
          name: g.name,
          shortName: g.shortName || g.name,
          color: g.color || '#3b82f6',
          status: g.status || 'live',
          enabled: Boolean(enabledGames[g.id]),
          region: (snap.config && snap.config.regions && snap.config.regions[g.id] && snap.config.regions[g.id][0]) || g.defaultRegion || 'sync',
        }));
        return send(200, {
          ok: true,
          todayJst: todayStr,
          daily: gameDailyTracker.getDailyStatus(),
          pass: gameDailyTracker.getPassSummary(),
          upcomingEvents,
          calendarEvents: allEnabledEvents,
          catalog,
        });
      }
      if (u.pathname === '/api/games/calendar/toggle' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const gid = String((body && body.gameId) || '').trim();
        if (!gid || !gameCalendar || typeof gameCalendar.updateConfig !== 'function') {
          return send(400, { ok: false, error: 'bad-game-id' });
        }
        const snap = gameCalendar.getSnapshot();
        const nextEnabled = { ...((snap && snap.config && snap.config.enabledGames) || {}), [gid]: Boolean(body.enabled) };
        gameCalendar.updateConfig({ enabledGames: nextEnabled });
        return send(200, {
          ok: true,
          gameId: gid,
          enabled: Boolean(body.enabled),
          daily: gameDailyTracker.getDailyStatus(),
          pass: gameDailyTracker.getPassSummary(),
        });
      }
      if (u.pathname === '/api/games/ap-guide' && req.method === 'GET') {
        return send(200, { ok: true, ...getGameGuideRefreshSchedule('azurpromilia') });
      }
      if (u.pathname === '/api/games/guide-refresh' && req.method === 'GET') {
        return send(200, {
          ok: true,
          games: {
            azurpromilia: getGameGuideRefreshSchedule('azurpromilia'),
            silverpalace: getGameGuideRefreshSchedule('silverpalace'),
          },
        });
      }
      if (u.pathname === '/api/games/daily/action' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const act = String((body && body.action) || '').toLowerCase();
        let res = { ok: false, error: 'unknown-action' };
        if (act === 'toggle' && body.gameId) {
          res = gameDailyTracker.toggleDone(body.gameId);
        } else if (act === 'mark' && body.gameId) {
          res = gameDailyTracker.markDone(body.gameId, { done: body.done !== false, by: body.by || 'manual' });
        } else if (act === 'all_done') {
          res = gameDailyTracker.markDone('all', { done: true, by: 'manual' });
        } else if (act === 'mp' && body.gameId) {
          res = gameDailyTracker.setMonthlyPass(body.gameId, Number(body.days) || 30, {
            extend: Boolean(body.extend),
            billingCurrency: body.billingCurrency || '',
          });
        } else if (act === 'mp_ext' && body.gameId) {
          res = gameDailyTracker.setMonthlyPass(body.gameId, 30, { extend: true });
        } else if (act === 'bp' && body.gameId) {
          res = gameDailyTracker.setBattlePass(body.gameId, {
            endsOn: body.endsOn || '',
            daysLeft: body.days != null ? Number(body.days) : null,
            purchased: body.purchased !== false,
            billingCurrency: body.billingCurrency || '',
          });
        }
        if (res && res.ok && !body.fromPc) {
          // Two-way mirror to Windows Desktop FishPet (non-blocking)
          const mirrorPayload = act === 'toggle'
            ? { action: 'mark', gameId: res.gameId, done: res.done, fromMac: true }
            : { ...body, fromMac: true };
          proxyPcEndpoint('/api/pc/game-daily/action', 'POST', mirrorPayload, 2500).catch(() => {});
        }
        return send(res && res.ok ? 200 : 400, {
          ...res,
          daily: gameDailyTracker.getDailyStatus(),
          pass: gameDailyTracker.getPassSummary(),
        });
      }
      if (u.pathname === '/api/games/daily/trigger' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const reason = String((body && body.reason) || 'desk_presence');
        const force = Boolean(body && body.force);
        // Prefer triggering Windows desktop FishPet so desktop bubble + MR3 voice + Telegram fire together
        const pcRes = await proxyPcEndpoint('/api/pc/desk-presence', 'POST', { reason, force }, 4000);
        if (pcRes && pcRes.ok) {
          return send(200, { ok: true, backend: 'windows-pc', ...pcRes });
        }
        const localRes = gameDailyTracker.evaluateTrigger(reason, { force });
        if (localRes && localRes.shouldNotify && mobileNotifier && mobileNotifier.telegramReady()) {
          await mobileNotifier.sendTelegramMessage(localRes.cardText, { replyMarkup: localRes.replyMarkup }).catch(() => {});
        }
        return send(200, { ok: true, backend: 'mac-mini', triggered: Boolean(localRes && localRes.shouldNotify), reason: (localRes && localRes.reason) || 'notified' });
      }
      if (u.pathname === '/api/kabu/vm-proxy.ps1' && req.method === 'GET') {
        const psCandidates = [
          path.join(path.dirname(APP_DIR), 'scripts', 'kabu-vm-proxy.ps1'),
          path.join(DATA_DIR, 'kabu-vm-proxy.ps1'),
        ];
        const found = psCandidates.find((p) => fs.existsSync(p));
        if (!found) return send(404, { ok: false, error: 'proxy-script-not-found' });
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end(fs.readFileSync(found, 'utf8'));
        return;
      }
      if (u.pathname === '/api/kabu/dashboard' && req.method === 'GET') {
        const env = u.searchParams.get('env') === 'sim' ? 'sim' : 'live';
        if (isMacKabuPrimary()) {
          const vmRes = await kabuGateway.fetchDashboard(env);
          if (vmRes && typeof vmRes === 'object') {
            return send(200, { ...vmRes, backend: 'mac-utm-vm', vmBaseUrl: kabuGateway.getBaseUrl(env) });
          }
        }
        const pcRes = await proxyPcEndpoint(`/api/pc/kabu/dashboard?env=${encodeURIComponent(env)}`, 'GET', null, 11000);
        if (pcRes && typeof pcRes === 'object' && ('ports' in pcRes || 'summary' in pcRes || pcRes.offline)) {
          return send(200, { ...pcRes, backend: 'windows-pc' });
        }
        return send(200, {
          ok: false,
          pcOffline: true,
          env,
          fetchedAt: Date.now(),
          error: (pcRes && pcRes.error) || 'Mac mini UTM 虚拟机内的 kabu-vm-proxy 尚未启动（请先在 Win11 虚机启动 kabuステーション 与代理）',
          ports: { live: false, sim: false },
          guard: {
            allowRealOrder: Boolean(kabuGateway && kabuGateway.config && kabuGateway.config.allowRealOrder),
            frozen: Boolean(kabuGateway && kabuGateway.config && kabuGateway.config.frozen),
            maxOrderJpy: Number(kabuGateway && kabuGateway.config && kabuGateway.config.maxOrderJpy) || 1000000,
            maxDailyJpy: Number(kabuGateway && kabuGateway.config && kabuGateway.config.maxDailyJpy) || 2000000,
            dailyUsed: (kabuGateway && kabuGateway.config && kabuGateway.config.dailyUsed) || { amountJpy: 0, orderCount: 0 },
            whitelist: (kabuGateway && kabuGateway.config && kabuGateway.config.whitelist) || [],
          },
          proposals: [],
          auditLog: [],
        });
      }
      if (u.pathname === '/api/kabu/board' && req.method === 'GET') {
        const sym = u.searchParams.get('symbol') || '1346';
        const env = u.searchParams.get('env') === 'sim' ? 'sim' : 'live';
        if (isMacKabuPrimary()) {
          const vmRes = await kabuGateway.fetchBoard(sym, env);
          return send(vmRes && vmRes.ok ? 200 : 502, { ...(vmRes || { ok: false }), backend: 'mac-utm-vm' });
        }
        const pcRes = await proxyPcEndpoint(`/api/pc/kabu/board?symbol=${encodeURIComponent(sym)}&env=${encodeURIComponent(env)}`, 'GET', null, 8500);
        return send(pcRes && pcRes.ok ? 200 : 502, pcRes || { ok: false, error: '台式机离线' });
      }
      if (u.pathname === '/api/kabu/proposal' && req.method === 'POST') {
        const body = await readJsonBody(req);
        if (isMacKabuPrimary()) {
          const r = kabuGateway.createOrderProposal(body || {});
          return send(r && r.ok ? 200 : 400, { ...r, proposals: kabuGateway.getPendingProposals(), backend: 'mac-utm-vm' });
        }
        const pcRes = await proxyPcEndpoint('/api/pc/kabu/proposal', 'POST', body || {}, 6000);
        return send(pcRes && pcRes.ok ? 200 : 400, pcRes || { ok: false, error: '台式机离线' });
      }
      if (u.pathname === '/api/kabu/confirm' && req.method === 'POST') {
        const body = await readJsonBody(req);
        if (isMacKabuPrimary()) {
          const r = await kabuGateway.confirmAndSendOrder(body && body.token);
          return send(r && r.ok ? 200 : 400, { ...r, proposals: kabuGateway.getPendingProposals(), backend: 'mac-utm-vm' });
        }
        const pcRes = await proxyPcEndpoint('/api/pc/kabu/confirm', 'POST', body || {}, 10000);
        return send(pcRes && pcRes.ok ? 200 : 400, pcRes || { ok: false, error: '台式机离线' });
      }
      if (u.pathname === '/api/kabu/cancel' && req.method === 'POST') {
        const body = await readJsonBody(req);
        if (isMacKabuPrimary()) {
          const r = kabuGateway.cancelProposal(body && body.token);
          return send(r && r.ok ? 200 : 400, { ...r, proposals: kabuGateway.getPendingProposals(), backend: 'mac-utm-vm' });
        }
        const pcRes = await proxyPcEndpoint('/api/pc/kabu/cancel', 'POST', body || {}, 5000);
        return send(pcRes && pcRes.ok ? 200 : 400, pcRes || { ok: false, error: '台式机离线' });
      }
      if (u.pathname === '/api/kabu/control' && req.method === 'POST') {
        const body = await readJsonBody(req);
        if (isMacKabuPrimary()) {
          const act = String((body && body.action) || '').toLowerCase();
          if (act === 'freeze') return send(200, await kabuGateway.emergencyStop());
          if (act === 'unfreeze') return send(200, kabuGateway.unfreeze());
          return send(200, { ok: true, backend: 'mac-utm-vm', note: 'kabu 运行在 Mac mini UTM 虚拟机后台，无需桌面窗口操作' });
        }
        const pcRes = await proxyPcEndpoint('/api/pc/kabu/control', 'POST', body || {}, 7000);
        return send(pcRes && pcRes.ok ? 200 : 400, pcRes || { ok: false, error: '台式机离线' });
      }
      if (u.pathname === '/api/kabu/advisor' && req.method === 'GET') {
        if (isMacKabuPrimary()) return send(200, { ...kabuAdvisor.getState(), backend: 'mac-utm-vm' });
        const pcRes = await proxyPcEndpoint('/api/pc/kabu/advisor', 'GET', null, 5000);
        return send(200, pcRes && pcRes.ok ? pcRes : { ok: false, pcOffline: true, advisoryOnly: true, adviceCards: [], error: (pcRes && pcRes.error) || '台式机离线' });
      }
      if (u.pathname === '/api/kabu/advisor/scan' && req.method === 'POST') {
        const body = await readJsonBody(req);
        if (isMacKabuPrimary()) {
          const r = await kabuAdvisor.runScan({ env: body && body.env === 'sim' ? 'sim' : 'live', manual: true, includeDrill: body && body.includeDrill !== false });
          return send(200, { ...r, backend: 'mac-utm-vm' });
        }
        const pcRes = await proxyPcEndpoint('/api/pc/kabu/advisor/scan', 'POST', body || {}, 12000);
        return send(pcRes && pcRes.ok ? 200 : 400, pcRes || { ok: false, error: '台式机离线' });
      }
      if (u.pathname === '/api/kabu/advisor/config' && req.method === 'POST') {
        const body = await readJsonBody(req);
        if (isMacKabuPrimary()) return send(200, kabuAdvisor.updateConfig(body || {}));
        const pcRes = await proxyPcEndpoint('/api/pc/kabu/advisor/config', 'POST', body || {}, 5000);
        return send(pcRes && pcRes.ok ? 200 : 400, pcRes || { ok: false, error: '台式机离线' });
      }
      if (u.pathname === '/api/kabu/advisor/dismiss' && req.method === 'POST') {
        const body = await readJsonBody(req);
        if (isMacKabuPrimary()) return send(200, kabuAdvisor.dismissAdvice(body || {}));
        const pcRes = await proxyPcEndpoint('/api/pc/kabu/advisor/dismiss', 'POST', body || {}, 5000);
        return send(pcRes && pcRes.ok ? 200 : 400, pcRes || { ok: false, error: '台式机离线' });
      }
      if (u.pathname === '/api/kabu/advisor/draft' && req.method === 'POST') {
        const body = await readJsonBody(req);
        if (isMacKabuPrimary()) return send(200, kabuAdvisor.createDraftFromAdvice(body || {}));
        const pcRes = await proxyPcEndpoint('/api/pc/kabu/advisor/draft', 'POST', body || {}, 6000);
        return send(pcRes && pcRes.ok ? 200 : 400, pcRes || { ok: false, error: '台式机离线' });
      }
      if (u.pathname === '/api/kabu/kline' && req.method === 'GET') {
        try {
          const rawSym = String(u.searchParams.get('symbol') || '1346.T').trim().toUpperCase();
          const range = String(u.searchParams.get('range') || '3mo').trim();
          const interval = String(u.searchParams.get('interval') || '1d').trim();
          const yfSym = /^[0-9A-Z]{4}$/.test(rawSym) ? `${rawSym}.T` : rawSym;
          const allowedRange = new Set(['1d', '5d', '1mo', '3mo', '6mo', '1y', '2y']);
          const allowedInt = new Set(['5m', '15m', '30m', '1h', '1d', '1wk']);
          const rParam = allowedRange.has(range) ? range : '3mo';
          const iParam = allowedInt.has(interval) ? interval : '1d';
          const yfUrl = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(yfSym)}?range=${rParam}&interval=${iParam}&includePrePost=false`;
          const resp = await fetch(yfUrl, {
            headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)' },
            signal: AbortSignal.timeout(8000),
          });
          if (!resp.ok) return send(502, { ok: false, error: `yahoo-http-${resp.status}` });
          const j = await resp.json();
          const res0 = j && j.chart && Array.isArray(j.chart.result) && j.chart.result[0];
          if (!res0) return send(404, { ok: false, error: 'no-chart-data' });
          const tsArr = res0.timestamp || [];
          const q0 = (res0.indicators && res0.indicators.quote && res0.indicators.quote[0]) || {};
          const candles = [];
          for (let i = 0; i < tsArr.length; i++) {
            const o = q0.open && q0.open[i];
            const h = q0.high && q0.high[i];
            const l = q0.low && q0.low[i];
            const c = q0.close && q0.close[i];
            const v = (q0.volume && q0.volume[i]) || 0;
            if ([o, h, l, c].every((x) => x != null && Number.isFinite(Number(x)))) {
              candles.push({ t: tsArr[i] * 1000, o: Number(o), h: Number(h), l: Number(l), c: Number(c), v: Number(v) || 0 });
            }
          }
          return send(200, {
            ok: true,
            symbol: yfSym,
            shortName: (res0.meta && (res0.meta.shortName || res0.meta.longName || res0.meta.symbol)) || yfSym,
            currency: (res0.meta && res0.meta.currency) || 'JPY',
            regularMarketPrice: res0.meta && res0.meta.regularMarketPrice,
            previousClose: res0.meta && (res0.meta.chartPreviousClose || res0.meta.previousClose),
            range: rParam,
            interval: iParam,
            candles: candles.slice(-140),
          });
        } catch (err) {
          return send(500, { ok: false, error: (err && err.message) || 'kline-fetch-failed' });
        }
      }
      if (u.pathname === '/api/kabu/guards' && req.method === 'GET') {
        const fresh = u.searchParams.get('fresh') === '1' ? '?fresh=1' : '';
        const pcRes = await proxyPcEndpoint('/api/pc/kabu/guards' + fresh, 'GET', null, 6000);
        if (pcRes && pcRes.ok && Array.isArray(pcRes.guards)) {
          return send(200, { ...pcRes, backend: 'windows-pc' });
        }
        // Fallback to Mac mini local profitGuard if PC offline
        const qInfo = portfolioTracker.getQuotesMap();
        const rep = portfolioTracker.computeReport({ quotesMap: qInfo.map, jpyCnyRate: qInfo.jpyCnyRate });
        const guards = profitGuard.listRules().map((r) => {
          const pos = rep.positions.find((p) => p.symbol === r.symbol && p.qty > 0) || null;
          const quote = qInfo.map.get(r.symbol) || null;
          const livePrice = quote && Number(quote.price) > 0 ? Number(quote.price) : r.lastPrice;
          const curMetric = livePrice ? profitGuard._computeCurrentMetric(r, livePrice, pos) : r.lastMetric;
          const floor = profitGuard.computeEffectiveFloor(r);
          let progressPct = 0;
          if (r.state === 'armed' || r.state === 'confirm' || r.state === 'triggered') progressPct = 100;
          else if (Number.isFinite(curMetric) && Number.isFinite(r.armValue) && r.armValue > 0) {
            progressPct = Math.max(0, Math.min(100, (curMetric / r.armValue) * 100));
          }
          return {
            id: r.id, symbol: r.symbol, name: r.name, mode: r.mode,
            metricType: r.metricType || 'pct', armValue: r.armValue, floorValue: r.floorValue, trailDrop: r.trailDrop, effectiveFloor: floor,
            state: r.state,
            curText: formatGuardMetric(curMetric, r.metricType, r.currency),
            armText: formatGuardMetric(r.armValue, r.metricType, r.currency),
            floorText: formatGuardMetric(floor, r.metricType, r.currency),
            progressPct: Math.round(progressPct),
          };
        });
        return send(200, { ok: true, backend: 'mac-mini', guards, positions: rep.positions });
      }
      if (u.pathname === '/api/kabu/guards/add' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const pcRes = await proxyPcEndpoint('/api/pc/kabu/guards/add', 'POST', body || {}, 6000);
        try { profitGuard.addRule(body || {}); } catch {}
        if (pcRes && pcRes.ok) return send(200, pcRes);
        return send(200, { ok: true, backend: 'mac-mini' });
      }
      if (u.pathname === '/api/kabu/guards/action' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const pcRes = await proxyPcEndpoint('/api/pc/kabu/guards/action', 'POST', body || {}, 7000);
        const act = String((body && body.action) || '').toLowerCase();
        const id = body && body.id;
        try {
          if (act === 'rearm') profitGuard.rearmRule(id);
          else if (act === 'pause') profitGuard.pauseRule(id);
          else if (act === 'del') profitGuard.removeRule(id);
          else if (act === 'update') profitGuard.updateRule(id, (body && body.patch) || body || {});
        } catch {}
        if (pcRes && pcRes.ok) return send(200, pcRes);
        let r = { ok: false };
        if (act === 'rearm') r = profitGuard.rearmRule(id);
        else if (act === 'pause') r = profitGuard.pauseRule(id);
        else if (act === 'del') r = profitGuard.removeRule(id);
        else if (act === 'update') r = profitGuard.updateRule(id, (body && body.patch) || body || {});
        else if (act === 'test') {
          const ev = profitGuard.buildTestAlert(id);
          if (ev) await dispatchHubProfitGuardSellAlert(ev);
          r = { ok: Boolean(ev) };
        }
        return send(r && r.ok ? 200 : 400, r);
      }
      // ==================== 🍎 Apple Health 编号化一键导入 + 防二次点击 ====================
      const HEALTH_TICKETS_FILE = path.join(USER_ACCOUNTS_DIR, 'health-import-tickets.json');
      const HEALTH_METRIC_KEYS = ['kcal', 'protein', 'carbs', 'fat', 'sodium', 'sugar', 'fiber', 'water'];
      const loadHealthTickets = () => {
        const d = readJsonSafe(HEALTH_TICKETS_FILE, null);
        if (d && typeof d === 'object') {
          if (!d.daySeq || typeof d.daySeq !== 'object') d.daySeq = {};
          if (!d.daySynced || typeof d.daySynced !== 'object') d.daySynced = {};
          if (!d.tickets || typeof d.tickets !== 'object') d.tickets = {};
          return d;
        }
        return { daySeq: {}, daySynced: {}, tickets: {} };
      };
      const saveHealthTickets = (st) => {
        // Keep last 200 tickets
        const keys = Object.keys(st.tickets || {});
        if (keys.length > 200) {
          keys.sort((a, b) => ((st.tickets[a] && st.tickets[a].createdAt) || 0) - ((st.tickets[b] && st.tickets[b].createdAt) || 0));
          for (const k of keys.slice(0, keys.length - 200)) delete st.tickets[k];
        }
        const tmp = HEALTH_TICKETS_FILE + '.tmp';
        fs.writeFileSync(tmp, JSON.stringify(st, null, 2), 'utf8');
        fs.renameSync(tmp, HEALTH_TICKETS_FILE);
      };
      const getJstDayStr = (ms = Date.now()) => {
        const d = new Date(ms + 9 * 3600 * 1000);
        return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
      };
      const fmtJstClock = (ms) => {
        if (!ms) return '';
        const d = new Date(ms + 9 * 3600 * 1000);
        return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}:${String(d.getUTCSeconds()).padStart(2, '0')}`;
      };
      const sanitizeHealthPayload = (raw = {}) => {
        const limits = { kcal: 10000, protein: 500, carbs: 1500, fat: 500, sodium: 25000, sugar: 500, fiber: 200, water: 10000 };
        const out = {};
        for (const k of HEALTH_METRIC_KEYS) {
          const n = Number(raw[k]);
          if (Number.isFinite(n) && n > 0 && n <= limits[k]) {
            out[k] = k === 'fiber' ? Math.round(n * 10) / 10 : Math.round(n);
          }
        }
        if (!out.sodium && raw.salt != null) {
          const sg = Number(raw.salt);
          if (Number.isFinite(sg) && sg > 0 && sg <= 50) out.sodium = Math.round(sg * 393.4);
        }
        return out;
      };
      const mintHealthTicket = ({ payload, label = '', day = '', source = 'manual', reuseUnused = false } = {}) => {
        const clean = sanitizeHealthPayload(payload);
        const dayStr = /^\d{4}-\d{2}-\d{2}$/.test(String(day || '')) ? String(day) : getJstDayStr();
        const st = loadHealthTickets();
        const sig = JSON.stringify(clean);
        if (reuseUnused) {
          const existing = Object.values(st.tickets).find((t) =>
            t && !t.used && t.day === dayStr && JSON.stringify(t.payload || {}) === sig
          );
          if (existing) return existing;
        }
        const nextSeq = Number(st.daySeq[dayStr] || 0) + 1;
        st.daySeq[dayStr] = nextSeq;
        const compactDay = dayStr.replace(/-/g, '');
        const id = `H-${compactDay}-${String(nextSeq).padStart(3, '0')}`;
        const ticket = {
          id,
          day: dayStr,
          label: String(label || '').slice(0, 80),
          source: String(source || 'manual'),
          payload: clean,
          createdAt: Date.now(),
          used: false,
          usedAt: null,
          usedCount: 0,
        };
        st.tickets[id] = ticket;
        saveHealthTickets(st);
        return ticket;
      };
      const renderHealthTicketHtml = ({ ticket, emptyReason = '', alreadySyncedToday = null } = {}) => {
        const escHtml = (s) => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
        if (!ticket) {
          const syncedChips = alreadySyncedToday
            ? [
                alreadySyncedToday.kcal ? `🔥 热量 ${alreadySyncedToday.kcal} kcal` : '',
                alreadySyncedToday.protein ? `🥩 蛋白 ${alreadySyncedToday.protein} g` : '',
                alreadySyncedToday.carbs ? `🍚 碳水 ${alreadySyncedToday.carbs} g` : '',
                alreadySyncedToday.fat ? `🥑 脂肪 ${alreadySyncedToday.fat} g` : '',
                alreadySyncedToday.sodium ? `🧂 钠 ${alreadySyncedToday.sodium} mg` : '',
                alreadySyncedToday.sugar ? `🍬 糖 ${alreadySyncedToday.sugar} g` : '',
                alreadySyncedToday.water ? `💧 水 ${alreadySyncedToday.water} mL` : '',
              ].filter(Boolean).map((t) => `<span style="display:inline-block;margin:4px;padding:5px 11px;border-radius:999px;background:#1e293b;border:1px solid #334155;font-size:12.5px;">${escHtml(t)}</span>`).join('')
            : '';
          return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Apple 健康同步 · 防重复拦截</title></head><body style="margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#0f172a;color:#f8fafc;font-family:-apple-system,sans-serif;text-align:center;padding:24px;"><div style="max-width:460px;background:#111827;border:1px solid #1f2937;border-radius:18px;padding:26px 22px;"><div style="font-size:44px;margin-bottom:10px;">🛡️</div><h2 style="margin:0 0 10px;color:#34d399;">无需重复写入</h2><p style="color:#cbd5e1;font-size:14px;line-height:1.65;margin:0 0 14px;">${escHtml(emptyReason || '今日已记数据均已同步至 Apple 健康，暂无新增未导入数据。')}</p>${syncedChips ? `<div style="margin:12px 0 4px;font-size:12px;color:#94a3b8;">今日已同步累计：</div><div style="line-height:1.8;">${syncedChips}</div>` : ''}</div></body></html>`;
        }
        const p = ticket.payload || {};
        const labels = [
          p.kcal ? `🔥 热量 ${p.kcal} kcal` : '',
          p.protein ? `🥩 蛋白质 ${p.protein} g` : '',
          p.carbs ? `🍚 碳水 ${p.carbs} g` : '',
          p.fat ? `🥑 总脂肪 ${p.fat} g` : '',
          p.sodium ? `🧂 钠 ${p.sodium} mg（≈盐 ${(p.sodium / 393.4).toFixed(1)}g）` : '',
          p.sugar ? `🍬 糖分 ${p.sugar} g` : '',
          p.fiber ? `🥬 膳食纤维 ${p.fiber} g` : '',
          p.water ? `💧 水分 ${p.water} mL` : '',
        ].filter(Boolean);
        const chipsHtml = labels.map((t) => `<span style="display:inline-block;margin:4px;padding:6px 12px;border-radius:999px;background:#1e293b;border:1px solid #334155;font-size:13px;">${escHtml(t)}</span>`).join('');
        const target = `shortcuts://run-shortcut?name=LogHealth&input=text&text=${encodeURIComponent(JSON.stringify(p))}`;
        const usedTime = ticket.usedAt ? fmtJstClock(ticket.usedAt) : '';
        const isUsed = Boolean(ticket.used);
        return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>写入 Apple 健康 · ${escHtml(ticket.id)}</title></head><body style="margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#0f172a;color:#f8fafc;font-family:-apple-system,sans-serif;text-align:center;padding:20px;"><div style="max-width:460px;width:100%;background:#111827;border:1px solid ${isUsed ? '#f59e0b55' : '#10b98155'};border-radius:18px;padding:24px 20px;box-sizing:border-box;"><div style="display:inline-block;padding:4px 12px;border-radius:999px;background:${isUsed ? '#451a03' : '#052e16'};color:${isUsed ? '#fbbf24' : '#34d399'};border:1px solid ${isUsed ? '#f59e0b66' : '#10b98166'};font-size:12.5px;font-weight:700;letter-spacing:0.04em;margin-bottom:12px;">🎫 导入编号 #${escHtml(ticket.id)} · ${isUsed ? '已使用（防重复锁定）' : '待导入（单次有效）'}</div><div style="font-size:40px;margin-bottom:8px;">${isUsed ? '🛡️' : '🍎'}</div><h2 style="margin:0 0 8px;">${isUsed ? '已拦截重复点击' : '写入 Apple 健康'}</h2>${ticket.label ? `<div style="font-size:13px;color:#94a3b8;margin-bottom:10px;">${escHtml(ticket.label)}</div>` : ''}<div style="margin:0 0 18px;line-height:1.85;">${chipsHtml || '<span style="color:#94a3b8;">无有效指标</span>'}</div>${isUsed
          ? `<div style="padding:12px 14px;border-radius:12px;background:#1c1917;border:1px solid #f59e0b55;color:#fcd34d;font-size:13.5px;line-height:1.6;margin-bottom:14px;">该编号已于 <b>${escHtml(usedTime || '稍早')}</b> 完成同步，系统已自动锁止，防止重复叠加数据。</div><button disabled style="width:100%;padding:13px 20px;border-radius:12px;border:none;background:#334155;color:#94a3b8;font-weight:700;font-size:15px;cursor:not-allowed;">✅ 已写入 · 防二次点击已锁定</button><details style="margin-top:14px;text-align:left;"><summary style="cursor:pointer;font-size:12px;color:#64748b;text-align:center;">若刚才快捷指令异常中断、确认未真正写入，点此解锁</summary><div style="margin-top:10px;text-align:center;"><button id="btnUnlock" onclick="unlockTicket()" style="padding:8px 16px;border-radius:10px;border:1px solid #f59e0b88;background:transparent;color:#fbbf24;font-size:12.5px;cursor:pointer;">🔓 确认未写入，解锁本编号重传</button></div></details>`
          : `<div id="deskWarn" style="display:none;padding:10px 12px;border-radius:10px;background:#1e293b;color:#fbbf24;font-size:12.5px;margin-bottom:12px;">📱 检测到当前不是 iPhone/iPad，请用手机打开此编号链接（桌面打开不会消耗次数）</div><button id="btnSync" onclick="doSync()" style="width:100%;padding:14px 20px;border-radius:12px;border:none;background:#10b981;color:#fff;font-weight:700;font-size:15.5px;cursor:pointer;">🍎 确认一键写入（#${escHtml(ticket.id)}）</button><div id="syncMsg" style="font-size:12.5px;color:#94a3b8;margin-top:10px;">单次确认后即自动锁定，二次误点不会重复记账</div>`
        }<div style="font-size:11.5px;color:#64748b;margin-top:14px;">首次使用可下载快捷指令：<a href="/api/health/shortcut/LogHealth.shortcut" style="color:#38bdf8;">LogHealth.shortcut</a></div></div><script>
const TID = ${JSON.stringify(ticket.id)};
const TARGET = ${JSON.stringify(target)};
const IS_IOS = /iPhone|iPad|iPod/i.test(navigator.userAgent || '');
if (!IS_IOS) { const w = document.getElementById('deskWarn'); if (w) w.style.display = 'block'; }
let busy = false;
async function doSync() {
  if (busy) return;
  if (!IS_IOS && !confirm('当前似乎不是 iPhone，仍要继续并锁定编号 #' + TID + ' 吗？')) return;
  busy = true;
  const btn = document.getElementById('btnSync');
  const msg = document.getElementById('syncMsg');
  if (btn) { btn.disabled = true; btn.style.background = '#334155'; btn.style.color = '#94a3b8'; btn.textContent = '⏳ 正在锁定编号并唤起快捷指令…'; }
  try {
    const r = await fetch('/api/health/import-ticket/consume', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: TID }),
      keepalive: true,
    });
    const j = await r.json();
    if (!j || !j.ok || j.alreadyUsed) {
      if (btn) btn.textContent = '🛡️ 已拦截：该编号已被使用过';
      if (msg) msg.textContent = '检测到本编号已同步过，已取消重复写入。';
      return;
    }
    if (btn) btn.textContent = '✅ 已写入并锁定（#' + TID + '）';
    if (msg) msg.textContent = '编号 #' + TID + ' 已锁定防重复，正在跳转到 Apple 快捷指令…';
    window.location.href = TARGET;
  } catch (e) {
    busy = false;
    if (btn) { btn.disabled = false; btn.style.background = '#10b981'; btn.style.color = '#fff'; btn.textContent = '🍎 确认一键写入（#' + TID + '）'; }
    if (msg) msg.textContent = '网络请求失败，编号未消耗，请重试：' + (e.message || e);
  }
}
async function unlockTicket() {
  if (!confirm('确认刚才 Apple 健康里确实没有写入 #' + TID + '，需要解锁重传吗？')) return;
  const r = await fetch('/api/health/import-ticket/reset', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: TID }),
  });
  const j = await r.json();
  if (j && j.ok) location.reload();
  else alert('解锁失败：' + ((j && j.error) || '未知错误'));
}
</script></body></html>`;
      };

      if (u.pathname === '/api/screen/capture' && req.method === 'GET') {
        const target = String(u.searchParams.get('target') || 'mac').toLowerCase();
        const r = await captureScreenTarget(target);
        if (!r.ok || !r.buffer) return send(502, { ok: false, error: r.error || 'capture-failed' });
        res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': r.buffer.length, 'Cache-Control': 'no-store' });
        res.end(r.buffer);
        return;
      }
      if (u.pathname === '/api/health/import-tickets' && req.method === 'GET') {
        const st = loadHealthTickets();
        const list = Object.values(st.tickets || {}).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)).slice(0, 40);
        return send(200, { ok: true, today: getJstDayStr(), daySynced: st.daySynced[getJstDayStr()] || {}, tickets: list });
      }
      if (u.pathname === '/api/health/import-ticket' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const clean = sanitizeHealthPayload((body && body.payload) || body || {});
        if (!Object.keys(clean).length) return send(400, { ok: false, error: '没有可写入的正数健康指标' });
        const ticket = mintHealthTicket({
          payload: clean,
          label: (body && body.label) || '',
          day: (body && body.day) || '',
          source: (body && body.source) || 'api',
          reuseUnused: Boolean(body && body.reuseUnused),
        });
        const hubPort = Number(hubConfig.httpPort || hubConfig.port || 18790);
        return send(200, {
          ok: true,
          ticket,
          lanUrl: `http://192.168.1.11:${hubPort}/go/health?tid=${encodeURIComponent(ticket.id)}`,
          tailscaleUrl: `http://100.120.43.7:${hubPort}/go/health?tid=${encodeURIComponent(ticket.id)}`,
        });
      }
      if (u.pathname === '/api/health/import-ticket/consume' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const id = String((body && body.id) || '').trim();
        const st = loadHealthTickets();
        const ticket = st.tickets[id];
        if (!ticket) return send(404, { ok: false, error: '编号不存在' });
        if (ticket.used) {
          return send(200, { ok: true, alreadyUsed: true, ticket });
        }
        ticket.used = true;
        ticket.usedAt = Date.now();
        ticket.usedCount = Number(ticket.usedCount || 0) + 1;
        const dk = ticket.day || getJstDayStr();
        if (!st.daySynced[dk] || typeof st.daySynced[dk] !== 'object') st.daySynced[dk] = {};
        for (const k of HEALTH_METRIC_KEYS) {
          const add = Number(ticket.payload && ticket.payload[k]) || 0;
          if (add > 0) {
            const cur = Number(st.daySynced[dk][k]) || 0;
            st.daySynced[dk][k] = k === 'fiber' ? Math.round((cur + add) * 10) / 10 : Math.round(cur + add);
          }
        }
        saveHealthTickets(st);
        return send(200, { ok: true, alreadyUsed: false, ticket });
      }
      if (u.pathname === '/api/health/import-ticket/reset' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const id = String((body && body.id) || '').trim();
        const st = loadHealthTickets();
        const ticket = st.tickets[id];
        if (!ticket) return send(404, { ok: false, error: '编号不存在' });
        if (ticket.used) {
          const dk = ticket.day || getJstDayStr();
          if (st.daySynced[dk] && typeof st.daySynced[dk] === 'object') {
            for (const k of HEALTH_METRIC_KEYS) {
              const sub = Number(ticket.payload && ticket.payload[k]) || 0;
              if (sub > 0) {
                const cur = Number(st.daySynced[dk][k]) || 0;
                st.daySynced[dk][k] = Math.max(0, k === 'fiber' ? Math.round((cur - sub) * 10) / 10 : Math.round(cur - sub));
              }
            }
          }
          ticket.used = false;
          ticket.usedAt = null;
          saveHealthTickets(st);
        }
        return send(200, { ok: true, ticket });
      }
      if (u.pathname === '/go/water' && req.method === 'GET') {
        const tid = String(u.searchParams.get('tid') || '').trim();
        let ticket = null;
        if (tid) {
          ticket = loadHealthTickets().tickets[tid] || null;
        } else {
          const ml = Math.max(1, Math.min(5000, Math.round(Number(u.searchParams.get('ml') || 250))));
          ticket = mintHealthTicket({ payload: { water: ml }, label: `饮水 ${ml} mL`, source: 'go_water', reuseUnused: true });
        }
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(renderHealthTicketHtml({ ticket, emptyReason: '未找到该饮水导入编号。' }));
        return;
      }
      if (u.pathname === '/api/health/shortcut/LogHealth.shortcut' && req.method === 'GET') {
        const scFile = path.join(__dirname, 'scripts', 'LogHealth.shortcut');
        if (!fs.existsSync(scFile)) return send(404, { ok: false, error: 'LogHealth.shortcut not found' });
        const buf = fs.readFileSync(scFile);
        res.writeHead(200, {
          'Content-Type': 'application/octet-stream',
          'Content-Disposition': 'attachment; filename="LogHealth.shortcut"',
          'Content-Length': buf.length,
        });
        res.end(buf);
        return;
      }
      if (u.pathname === '/go/health' && req.method === 'GET') {
        const tid = String(u.searchParams.get('tid') || '').trim();
        if (tid) {
          const st = loadHealthTickets();
          const ticket = st.tickets[tid] || null;
          res.writeHead(ticket ? 200 : 404, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(renderHealthTicketHtml({ ticket, emptyReason: `未找到编号 #${tid}（可能已过期或编号拼写错误）。` }));
          return;
        }
        const useToday = u.searchParams.get('today') === '1' || u.searchParams.get('today') === 'true';
        const st = loadHealthTickets();
        const todayStr = getJstDayStr();
        const payload = {};
        if (useToday) {
          const icloudData = readJsonSafe(path.join(USER_ACCOUNTS_DIR, 'health-icloud-days.json'), null);
          const hmLatest = (healthGuard && healthGuard.state && healthGuard.state.latest) || {};
          const dash = healthFitness.buildDashboard({ icloudData, healthMetrics: hmLatest });
          const ts = (dash && dash.todaySummary) || {};
          const synced = (st.daySynced && st.daySynced[todayStr]) || {};
          const rawToday = {
            kcal: Math.round(Number(ts.intakeKcal) || 0),
            protein: Math.round(Number(ts.proteinG) || 0),
            carbs: Math.round(Number(ts.carbsG) || 0),
            fat: Math.round(Number(ts.fatG) || 0),
            sodium: Math.round(Number(ts.sodiumMg) || 0),
            sugar: Math.round(Number(ts.sugarG) || 0),
            fiber: Math.round((Number(ts.fiberG) || 0) * 10) / 10,
            water: u.searchParams.get('skipWater') === '1' ? 0 : Math.round(Number(ts.waterMl) || 0),
          };
          for (const k of HEALTH_METRIC_KEYS) {
            const diff = rawToday[k] - (Number(synced[k]) || 0);
            if (diff > 0.05) payload[k] = k === 'fiber' ? Math.round(diff * 10) / 10 : Math.round(diff);
          }
        }
        const readPos = (key, max) => {
          const v = u.searchParams.get(key);
          if (v == null || v === '') return;
          const n = Number(v);
          if (Number.isFinite(n) && n > 0 && n <= max) payload[key] = key === 'fiber' ? Math.round(n * 10) / 10 : Math.round(n);
        };
        readPos('kcal', 10000);
        readPos('protein', 500);
        readPos('carbs', 1500);
        readPos('fat', 500);
        readPos('sodium', 25000);
        readPos('sugar', 500);
        readPos('fiber', 200);
        readPos('water', 10000);
        if (u.searchParams.get('salt') && !payload.sodium) {
          const sg = Number(u.searchParams.get('salt'));
          if (Number.isFinite(sg) && sg > 0 && sg <= 50) payload.sodium = Math.round(sg * 393.4);
        }
        if (u.searchParams.get('water') === '0') delete payload.water;
        const clean = sanitizeHealthPayload(payload);
        if (!Object.keys(clean).length) {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(renderHealthTicketHtml({
            ticket: null,
            emptyReason: useToday ? '今日已记数据已全部写入 Apple 健康（无新增差额），系统已自动拦截防重复！' : '未提供有效健康数据。',
            alreadySyncedToday: (st.daySynced && st.daySynced[todayStr]) || null,
          }));
          return;
        }
        const ticket = mintHealthTicket({
          payload: clean,
          label: String(u.searchParams.get('label') || (useToday ? '今日新增营养与水分' : '单次健康数据导入')),
          source: useToday ? 'today_delta' : 'go_health',
          reuseUnused: true,
        });
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(renderHealthTicketHtml({ ticket }));
        return;
      }
      if (u.pathname === '/api/health/fitness/dashboard' && req.method === 'GET') {
        const icloudData = readJsonSafe(path.join(USER_ACCOUNTS_DIR, 'health-icloud-days.json'), null);
        const hmLatest = (healthGuard && healthGuard.state && healthGuard.state.latest) || {};
        const dash = healthFitness.buildDashboard({ icloudData, healthMetrics: hmLatest });
        return send(200, { ...dash, mealPlan: getMealPlanBundle() });
      }
      if (u.pathname === '/api/health/fitness/meal/photo' && req.method === 'POST') {
        const body = await readJsonBody(req, 12 * 1024 * 1024);
        const r = await healthFitness.estimateMealFromPhoto({
          imageBase64: body && body.imageBase64,
          mime: (body && body.mime) || 'image/jpeg',
          caption: (body && body.caption) || '',
          day: (body && body.day) || '',
          aiService,
        });
        return send(r && r.ok ? 200 : 400, r);
      }
      if (u.pathname === '/api/health/fitness/meal/text' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const r = await healthFitness.estimateMealFromText({
          text: (body && body.text) || '',
          day: (body && body.day) || '',
          manualKcal: Number(body && body.manualKcal) || 0,
          aiService,
        });
        return send(r && r.ok ? 200 : 400, r);
      }
      if (u.pathname === '/api/health/fitness/meal/revise' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const r = await healthFitness.reviseMeal({
          mealId: body && body.mealId,
          userNote: (body && body.userNote) || '',
          manualKcal: Number(body && body.manualKcal) || 0,
          aiService,
        });
        return send(r && r.ok ? 200 : 400, r);
      }
      if (u.pathname === '/api/health/fitness/meal/delete' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const r = healthFitness.deleteMeal(body && body.mealId);
        return send(r && r.ok ? 200 : 400, r);
      }
      if (u.pathname === '/api/health/fitness/weight' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const r = healthFitness.logWeight(body || {});
        return send(r && r.ok ? 200 : 400, r);
      }
      if (u.pathname === '/api/health/fitness/workout' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const r = healthFitness.logWorkout(body || {});
        return send(r && r.ok ? 200 : 400, r);
      }
      if (u.pathname === '/api/health/fitness/profile' && req.method === 'POST') {
        const body = await readJsonBody(req);
        return send(200, { ok: true, profile: healthFitness.updateProfile(body || {}) });
      }
      if (u.pathname === '/api/health/fitness/foods' && req.method === 'GET') {
        const q = u.searchParams.get('q') || '';
        const cat = u.searchParams.get('category') || '';
        return send(200, healthFitness.searchFoodLibrary({ query: q, category: cat }));
      }
      if (u.pathname === '/api/health/fitness/foods' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const r = healthFitness.upsertFoodItem(body || {});
        return send(r && r.ok ? 200 : 400, r);
      }
      if (u.pathname === '/api/health/fitness/foods/delete' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const r = healthFitness.deleteFoodItem(body && body.id);
        return send(r && r.ok ? 200 : 400, r);
      }
      if (u.pathname === '/api/health/fitness/foods/log' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const r = healthFitness.logMealFromFoodLibrary({
          foodId: body && body.foodId,
          multiplier: Number(body && body.multiplier) || 1,
          note: (body && body.note) || '',
          day: (body && body.day) || '',
        });
        return send(r && r.ok ? 200 : 400, r);
      }
      if (u.pathname === '/api/health/meal-plan' && req.method === 'GET') {
        const day = u.searchParams.get('day') || undefined;
        const plan = mealPlanner.generateDayPlan(day);
        return send(200, { ok: true, plan, message: mealPlanner.formatPlanMessage(plan), status: mealPlanner.getStatus() });
      }
      if (u.pathname === '/api/health/meal-plan/adjust-dinner' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const r = mealPlanner.replanDinnerAfterLunch({
          dayKey: (body && body.day) || undefined,
          lunchKcal: body && body.lunchKcal,
          lunchNote: (body && body.lunchNote) || '',
        });
        if (!r || !r.ok) return send(400, r || { ok: false, error: 'adjust-failed' });
        return send(200, { ...r, message: mealPlanner.formatPlanMessage(r.plan) });
      }
      if (u.pathname === '/api/health/pantry/expiring' && req.method === 'GET') {
        const days = Number(u.searchParams.get('days')) || 14;
        const rep = healthFitness.listExpiringFoods({ withinDays: days });
        return send(200, { ...rep, message: mealPlanner.formatExpiryAlert(rep) });
      }
      if (u.pathname === '/api/health/meal-plan/holiday' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const r = mealPlanner.addSpecialHoliday(body && body.day, (body && body.label) || '特别休校');
        return send(r && r.ok ? 200 : 400, r && r.ok ? { ...r, message: mealPlanner.formatPlanMessage(r.plan) } : (r || { ok: false }));
      }
      if (u.pathname === '/api/health/gyms' && req.method === 'GET') {
        return send(200, { ok: true, gyms: healthFitness.listGymsWithStats() });
      }
      if (u.pathname === '/api/health/gyms/save' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const r = healthFitness.saveGymMembership(body || {});
        return send(r && r.ok ? 200 : 400, r);
      }
      if (u.pathname === '/api/health/gyms/checkin' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const r = healthFitness.recordGymCheckin(body || {});
        return send(r && r.ok ? 200 : 400, r);
      }
      if (u.pathname === '/api/qq/tts-egg' && req.method === 'POST') {
        const remote = String((req.socket && req.socket.remoteAddress) || '');
        if (!/^(?:127\.0\.0\.1|::1|::ffff:127\.0\.0\.1)$/.test(remote)) {
          return send(403, { ok: false, error: 'localhost-only' });
        }
        const body = await readJsonBody(req);
        const line = String(body.text || '').trim().slice(0, 80);
        if (!line) return send(400, { ok: false, error: 'empty-text' });
        const voiceRes = await synthesizeExternalVoice(line, { role: 'pet' });
        if (!voiceRes || !voiceRes.audio) {
          return send(503, { ok: false, error: 'tts-unavailable' });
        }
        res.writeHead(200, {
          'Content-Type': voiceRes.mime || 'audio/mpeg',
          'Content-Length': voiceRes.audio.length,
        });
        res.end(voiceRes.audio);
        return;
      }
      if (u.pathname === '/api/qq/restart' && req.method === 'POST') {
        try {
          const uid = typeof process.getuid === 'function' ? process.getuid() : 501;
          await new Promise((resolve, reject) => {
            execFile('launchctl', ['kickstart', '-k', `gui/${uid}/com.fishpet.qqbot`], { timeout: 10000 }, (err) => {
              if (err) reject(err);
              else resolve();
            });
          });
          return send(200, { ok: true, restarted: true, service: 'com.fishpet.qqbot' });
        } catch (e) {
          return send(500, { ok: false, error: (e && e.message) || String(e) });
        }
      }
      if (u.pathname.startsWith('/api/qq/')) {
        const subPath = u.pathname.replace(/^\/api\/qq/, '/api');
        const body = req.method === 'POST' ? await readJsonBody(req) : null;
        try {
          const r = await fetch(`http://127.0.0.1:18798${subPath}`, {
            method: req.method,
            headers: body ? { 'Content-Type': 'application/json' } : undefined,
            body: body ? JSON.stringify(body) : undefined,
            signal: AbortSignal.timeout(10000),
          });
          const data = await r.json();
          return send(r.status, data);
        } catch (e) {
          return send(502, { ok: false, error: (e && e.message) || 'qq-brain-unreachable' });
        }
      }
      if (u.pathname === '/api/health/fitness/smoke' && req.method === 'GET') {
        return send(200, { ok: true, smokingSummary: healthFitness.getSmokingSummary() });
      }
      if (u.pathname === '/api/health/fitness/smoke' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const r = healthFitness.logSmoke(body || {});
        return send(r && r.ok ? 200 : 400, r);
      }
      if (u.pathname === '/api/health/fitness/smoke/undo' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const r = healthFitness.undoLastSmoke((body && body.day) || '');
        return send(r && r.ok ? 200 : 400, r);
      }
      if (u.pathname === '/api/health/fitness/tobacco' && req.method === 'GET') {
        return send(200, { ok: true, items: healthFitness.state.tobaccoLibrary || [] });
      }
      if (u.pathname === '/api/health/fitness/tobacco' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const r = healthFitness.upsertTobaccoBrand(body || {});
        return send(r && r.ok ? 200 : 400, r);
      }
      if (u.pathname === '/api/health/fitness/tobacco/delete' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const r = healthFitness.deleteTobaccoBrand(body && body.id);
        return send(r && r.ok ? 200 : 400, r);
      }
      if (u.pathname === '/api/sync/diff' && req.method === 'GET') {
        return send(200, { ok: true, ...syncDiffGuard.getStatus() });
      }
      if (u.pathname === '/api/sync/diff/run' && req.method === 'POST') {
        const res = await syncDiffGuard.runCheck({ manual: true });
        return send(200, { ...res, report: syncDiffGuard.formatReport(res) });
      }
      // Authoritative state sync bundle for Windows desktop FishPet (strictly excludes credentials/tokens)
      if (u.pathname === '/api/sync/bundle' && req.method === 'GET') {
        const safeRead = (rel) => readJsonSafe(path.join(DATA_DIR, rel), null);
        const rawMailParcel = safeRead('user-accounts/mail-parcel.json');
        let sanitizedMailParcel = null;
        if (rawMailParcel && typeof rawMailParcel === 'object') {
          sanitizedMailParcel = { ...rawMailParcel };
          if (sanitizedMailParcel.config && typeof sanitizedMailParcel.config === 'object') {
            const cfgCopy = { ...sanitizedMailParcel.config };
            delete cfgCopy.gmailAccounts;
            sanitizedMailParcel.config = cfgCopy;
          }
        }
        return send(200, {
          ok: true,
          ts: Date.now(),
          hostname: os.hostname(),
          files: {
            'pet-reminders.json': safeRead('pet-reminders.json'),
            'user-accounts/expense-ledger.json': safeRead('user-accounts/expense-ledger.json'),
            'user-accounts/mail-parcel.json': sanitizedMailParcel,
            'user-accounts/profit-guards.json': safeRead('user-accounts/profit-guards.json'),
            'user-accounts/portfolio.json': safeRead('user-accounts/portfolio.json'),
            'user-accounts/market-watch.json': safeRead('user-accounts/market-watch.json'),
            'user-accounts/price-watch.json': safeRead('user-accounts/price-watch.json'),
            'user-accounts/market-ritual.json': safeRead('user-accounts/market-ritual.json'),
            'user-accounts/game-calendar-config.json': safeRead('user-accounts/game-calendar-config.json'),
          },
        });
      }
      send(404, { ok: false, error: 'not-found' });
    } catch (err) {
      send(500, { ok: false, error: (err && err.message) || 'internal-error' });
    }
  });
  srv.listen(hubConfig.httpPort, hubConfig.httpBind, () => {
    log(`fishpet-hub http api listening on ${hubConfig.httpBind}:${hubConfig.httpPort}`);
  });
  return srv;
}

function boot() {
  mobileNotifier = createMobileNotifier({
    configFile: path.join(DATA_DIR, 'pet-notify.json'),
    getIdleSeconds: () => 99999,
    log: (msg) => {
      log(msg);
      if (
        hubConfig.telegramPollingMode === 'auto-failover'
        && /Conflict:\s*terminated by other getUpdates/i.test(String(msg || ''))
      ) {
        telegramFailoverState.conflictYieldUntil = Date.now() + 90_000;
        if (telegramFailoverState.pollingActive) {
          try { mobileNotifier.stopPolling(); } catch {}
          telegramFailoverState.pollingActive = false;
          telegramFailoverState.windowsAlive = true;
          log('telegram failover: detected 409 Conflict from active Windows instance -> immediately yielded to hot-standby for 90s');
        }
      }
    },
    onTelegramCommand: handleTelegramCommand,
    onTelegramCallback: handleTelegramCallback,
  });
  mobileNotifier.customCommands = [
    { command: 'agy', description: '反重力首席参谋（无参常驻，/agy_help 看全部分支）' },
    { command: 'consult', description: '带全屋实时情报请反重力参谋会诊' },
    { command: 'agy_status', description: '参谋状态面板（CLI/模式/20分阶梯守护/额度）' },
    { command: 'agy_mode', description: '切换参谋权限模式（首席参谋/实战编辑/全权委托）' },
    { command: 'agy_usage', description: '查看反重力剩余额度与重置倒计时（0消耗）' },
    { command: 'balance', description: '查询 DeepSeek/DSH 实时余额与低余额充值预警（0消耗）' },
    { command: 'agy_new', description: '清空上下文，新开一段参谋话题' },
    { command: 'agy_stop', description: '中断当前正在执行的反重力任务' },
    { command: 'agy_help', description: '查看 /agy 全部下级指令与隐藏指令桥说明' },
    { command: 'qa', description: '四段式质量门禁面板（/qa_pass /qa_reset）' },
    { command: 'watch', description: 'Apple Watch 原生快捷指令对讲网关状态与接口' },
    { command: 'chat', description: '切回 Mac mini 大肥鱼陪聊模式（附语音朗读开关）' },
    { command: 'voice', description: '开关 /chat 语音朗读与声线切换（/voice_on /voice_off）' },
    { command: 'voice_on', description: '开启 /chat 语音朗读（Telegram 回报 + BreezeBlue 语音播报）' },
    { command: 'voice_off', description: '关闭 /chat 语音朗读（Telegram 回报 + 语音确认）' },
    { command: 'jarvis', description: '打开 J.A.R.V.I.S. 控制台直达入口（外网/局域网）' },
    { command: 'brief', description: '今日综合简报（天气/日程/行情/持仓/哨兵/二游/家居）' },
    { command: 'wol', description: '局域网一键远程开机家里 ASUS 台式机' },
    { command: 'pc', description: '台式机远程电源面板（/pc_sleep /pc_shutdown）' },
    { command: 'pc_sleep', description: '一键远程休眠家里 ASUS 台式机' },
    { command: 'screen', description: '远程截屏（/screen_mac /screen_vm /screen_pc /screen_all）' },
    { command: 'screen_pc', description: '远程截取 ASUS 台式机当前桌面发图' },
    { command: 'screen_all', description: '三端连拍（Mac mini + 虚拟机 + 台式机）' },
    { command: 'home', description: '智能家居状态与开关（小米 Hub / HA）' },
    { command: 'ac', description: '调节老式空调（/ac 制热 24 或 /ac 关）' },
    { command: 'clean', description: '控制小米扫地机器人（/clean start|pause|dock|locate）' },
    { command: 'xbox', description: 'Xbox Series X 状态与开关（/xbox_on /xbox_off）' },
    { command: 'ns2', description: 'Nintendo Switch 2 底座功耗状态检测' },
    { command: 'print', description: 'Epson EW-056A 远程打印与墨盒（/print_ink /print_clean）' },
    { command: 'lecture', description: 'M4 日语课堂实时副驾驶（/lecture_books /lecture_finish）' },
    { command: 'quake', description: '日本实时地震情报与全屋避险守护（/quake_test 演练）' },
    { command: 'train', description: '通勤主干线守门员（/train_watch 增删路线）' },
    { command: 'rain', description: '白井+神保町/水道桥双点15分雨云雷达与抵达天气推算' },
    { command: 'health', description: '身体体征看板与异常警告状态（/health_test 演练）' },
    { command: 'power', description: '4路 Tapo 插座实时功耗与电费（洗衣机/PC/Xbox/NS2）' },
    { command: 'hair', description: '吹头发护闸模式（/hair_done 恢复 /hair_status 倒计时）' },
    { command: 'hair_done', description: '吹完头发：立即恢复被暂停的空调' },
    { command: 'clip', description: '跨端同步剪贴板（/clip 内容 或无参读取）' },
    { command: 'market', description: '自选行情、单股查询与增删（/market NVDA）' },
    { command: 'pos', description: '持仓与实时收益面板（/pos_buy /pos_sell /pos_history）' },
    { command: 'pos_buy', description: '记录买入持仓（/pos_buy MX225 59480 10）' },
    { command: 'pos_sell', description: '记录卖出持仓（/pos_sell MX225 65000 5）' },
    { command: 'guard', description: '锁盈抛售哨兵面板（/guard_add /guard_trail /guard_edit）' },
    { command: 'guard_add', description: '固定门槛锁盈（/guard_add MX225 10% 9.5%）' },
    { command: 'guard_trail', description: '移动追踪止盈（/guard_trail MX225 8% 1.5%）' },
    { command: 'guard_test', description: '演练三联抛售警报（Telegram+Bark+音箱语音）' },
    { command: 'kabu', description: 'UFJ kabuステーション 网关状态与风控笼子' },
    { command: 'kabu_sync', description: '同步 UFJ 真实持仓、买力与委托' },
    { command: 'kabu_scan', description: '运行 kabu 策略顾问体检与做空对冲建议（只给建议）' },
    { command: 'kabu_short', description: '生成手动信用做空 3 分钟确认草案（默认 18081 模拟）' },
    { command: 'kabu_cover', description: '生成手动信用平空(返済買)确认草案' },
    { command: 'kabu_stop', description: 'UFJ 网关一键紧急熔断' },
    { command: 'meal', description: '记录饮食并由 AI 估算热量（支持拍照/文字/口味修正）' },
    { command: 'weight', description: '记录今日体重与体脂（/weight 68.5）' },
    { command: 'workout', description: '记录今日运动或健身房训练（/workout 跑步 35 280）' },
    { command: 'gym', description: '查看或打卡两个健身房会员槽位' },
    { command: 'food', description: '检索已拍照建档的常吃食物/调料营养数据库' },
    { command: 'smoke', description: '记录/查看今日吸烟次数、间隔与控烟统计' },
    { command: 'ritual', description: '盘前 08:45 / 收盘 15:40 每日战报（/ritual_pre /ritual_post）' },
    { command: 'scan', description: '日本生活单据拍照一键识别入日历/提醒' },
    { command: 'mail', description: 'Gmail 邮箱管家（/mail_digest /mail_clean /mail_setup）' },
    { command: 'mail_digest', description: '提前查看待汇报的新邮件归档摘要（定时 12:40 / 18:00）' },
    { command: 'mail_clean', description: '巡检 Gmail 抓快递并预览安全分类归档' },
    { command: 'pkg', description: '在途快递追踪卡片（/pkg_list /pkg_add /pkg_refresh /pkg_done）' },
    { command: 'pkg_list', description: '查询已拉取快递详单（含发出方与邮件货物摘要）' },
    { command: 'pkg_add', description: '手动录入快递单号（已自动抓过触发语音吐槽防重）' },
    { command: 'pkg_refresh', description: '刷新黑猫/佐川/日本郵便最新物流节点' },
    { command: 'pkg_done', description: '标记快递已签收完成（/pkg_done 1）' },
    { command: 'ledger', description: 'MUFG/SMBC 双银行账本总览（/ledger_mufg /ledger_smbc /ledger_bills）' },
    { command: 'ledger_mufg', description: '查看三菱UFJ (MUFG) 残高与最近刷卡流水' },
    { command: 'ledger_smbc', description: '查看三井住友 (SMBC) 残高与最近流水' },
    { command: 'ledger_set', description: '更新银行残高（/ledger_set mufg 588386）' },
    { command: 'ledger_find', description: '按商户或金额核查消费与退款（/ledger_find じゃんぱら）' },
    { command: 'care', description: '每日护肤/护发/造型手册（/care_am /care_pm /care_bottles）' },
    { command: 'price', description: '海外商品盯梢（/price add 链接）' },
    { command: 'game', description: '二游更新日历与维护倒计时' },
    { command: 'daily', description: '今日二游日课清单（/daily_done /daily_mp /daily_bp /daily_pass）' },
    { command: 'daily_done', description: '标记二游日课完成（/daily_done 原神 或 all）' },
    { command: 'daily_pass', description: '查看全部月卡与战令到期状态' },
    { command: 'today', description: '今日日程与待办提醒' },
    { command: 'cal', description: '近7天日程或新建（/cal add 明天 14:30 标题）' },
    { command: 'route', description: '出行路线规划（默认Google Maps，支持到达反推）' },
    { command: 'weather', description: '实时天气与未来3天预报' },
    { command: 'search', description: '联网实时速查' },
    { command: 'reminders', description: '查看/取消待触发提醒' },
    { command: 'remind', description: '新建提醒（/remind 18:30 买牛奶）' },
    { command: 'backups', description: '查看 Mac mini 备份保险箱列表' },
    { command: 'find', description: '搜索并取回备份原件' },
    { command: 'backup', description: '保存文字到备份保险箱' },
    { command: 'status', description: 'Mac mini 状态与台式机在线检测' },
    { command: 'sync_diff', description: '立即比对 Mac 与台式机代码/数据差异（每3h自动巡检）' },
    { command: 'say', description: '通过外部声源在 Mac mini 音箱播报' },
    { command: 'qq_status', description: 'QQ 沙盒机器人状态面板、待审与记忆池' },
    { command: 'qq_restart', description: '一键热重启 Mac mini QQ 沙盒机器人' },
    { command: 'qq_mute', description: 'QQ 机器人一键全局急停或单群静音' },
    { command: 'notify', description: '远程开关推送与策略' },
    { command: 'logs', description: '查看最近脱敏运行日志' },
    { command: 'restart', description: '重启 Mac mini 大肥鱼中枢（自动建回滚点）' },
    { command: 'rollback', description: '查看或回滚最近3次重启快照' },
  ];
  mobileNotifier.helpTextBuilder = () => (
    '🍎 大肥鱼 Mac mini 永续家庭助手在线！\n'
    + '🧠 首席参谋与门禁：/agy [问题|new|mode|cwd|status|stop] 直连反重力；/consult 带实时情报会诊；/qa [/qa_pass /qa_reset] 四段式质量门禁；/chat 切回陪聊；/voice [/voice_on /voice_off] 开关语音朗读与声线；/jarvis 控制台直达\n'
    + '⚡ 台式机 & 截屏 & 剪贴板：/screen [/screen_mac /screen_vm /screen_pc /screen_all] 三端桌面截屏发图；/wol 唤醒台式机；/pc [/pc_sleep /pc_shutdown] 远程休眠与关机；/clip [文字] 读写跨端剪贴板；/sync_diff 立即比对 Mac↔台式机双端差异（每3h自动巡检，台式机离线静默pass）\n'
    + '🏠 智能家居与主机：/home 面板；/ac 调空调；/hair [/hair_done /hair_status] 吹头发40A护闸；/clean 扫地机；/xbox [/xbox_on /xbox_off]；/ns2 底座功耗；/print [/print_ink /print_clean] 远程打印与墨盒；/power 4路Tapo电费\n'
    + '🇯🇵 日本生活守护：/quake [/quake_test] 地震速报全屋避险；/train [/train_watch] 白井↔神保町通勤守门；/rain [分钟或HH:MM] 白井+神保町/水道桥双点雷达与抵达天气推算；/health [/health_test] 身体体征异常警告\n'
    + '📋 简报与信息：/brief 综合简报；/weather [城市]；/search 关键词\n'
    + '📊 行情与持仓：/market [代码|add|del|unmute]；/pos [/pos_buy /pos_sell /pos_history] 持仓收益；/guard [/guard_add /guard_trail /guard_edit /guard_test] 锁盈抛售哨兵；/price [add 链接|refresh|del]\n'
    + '💳 双银行记账对账：/ledger [/ledger_mufg /ledger_smbc /ledger_set /ledger_find /ledger_bills] MUFG/SMBC 分账、邮件自动记账、发银行明细 PDF 自动平账\n'
    + '📅 日程与护理：/today /cal [add 日期时间 标题]；/route 起点 到 终点 [时间/几点前到]；/care [/care_am /care_pm /care_bottles] 护肤护发手册；/game 二游日历\n'
    + '🎓 日语课堂：/lecture [/lecture_books /lecture_finish] M4实时课堂副驾驶（发PDF附言「课本」自动建索引）\n'
    + '⏰ 提醒与备份：/remind /reminders；发图/文件自动备份，/backups /find /backup\n'
    + '🛠 运维：/status 查状态；/say 音箱播报；/notify 切推送；/logs 查日志；/update 热更新；/restart 重启（自动建回滚点）；/rollback 查看/回滚最近3次快照'
  );

  reminderCenter.start();
  marketWatch.start();
  profitGuard.start();
  marketRitual.start();
  priceWatch.start();
  gameCalendar.start();
  startGameGuideRefreshWatcher();
  printerCtrl.start();
  jpLifeGuard.start();
  startSafetyComfortWatcher();
  deepSeekBalance.startWatcher({
    onLowAlert: async (ev) => {
      try {
        if (mobileNotifier && mobileNotifier.telegramReady()) {
          await mobileNotifier.sendTelegramMessage(ev.text, { replyMarkup: ev.replyMarkup });
        }
      } catch (e) {
        log('deepseek low-balance telegram push err: ' + ((e && e.message) || e));
      }
      try {
        if (mobileNotifier && mobileNotifier.barkConfigured()) {
          await mobileNotifier.sendBark({
            title: ev.title,
            body: ev.summary,
            priority: 'high',
            url: ev.topUpUrl || mobileNotifier.barkTapUrl(),
          });
        }
      } catch (e) {
        log('deepseek low-balance bark push err: ' + ((e && e.message) || e));
      }
    },
  });
  agyBridge.startUsageWatcher({
    onResetAlert: async (ev) => {
      const pctStr = ev.newPct != null ? `${ev.newPct.toFixed(ev.newPct % 1 === 0 ? 0 : 1)}%` : '100%';
      const title = '🔋 反重力额度已满血重置！';
      const summary = `${ev.groupLabel} · ${ev.windowLabel}已重置（当前剩余 ${pctStr}），随时可以找 Mac mini 参谋开干啦～`;
      try {
        if (mobileNotifier && mobileNotifier.telegramReady()) {
          await mobileNotifier.sendTelegramMessage(
            `${title}\n${summary}\n\n${ev.fullUsageText || ''}`.trim(),
            {
              replyMarkup: {
                inline_keyboard: [[
                  { text: '📊 查最新额度', callback_data: 'agy:usage' },
                  { text: '🧠 锁定参谋对话', callback_data: 'agy:lock' },
                ]],
              },
            }
          );
        }
      } catch (e) {
        log('agy reset telegram push err: ' + ((e && e.message) || e));
      }
      try {
        if (mobileNotifier && mobileNotifier.barkConfigured()) {
          await mobileNotifier.sendBark({
            title,
            body: summary,
            priority: 'normal',
            url: mobileNotifier.barkTapUrl(),
          });
        }
      } catch (e) {
        log('agy reset bark push err: ' + ((e && e.message) || e));
      }
    },
  });
  let failoverTimer = null;
  let failoverInitialized = false;
  async function syncTelegramFailover() {
    if (!mobileNotifier.telegramConfigured()) return;
    const mode = hubConfig.telegramPollingMode || 'auto-failover';
    telegramFailoverState.mode = mode;
    if (mode === 'standby') {
      if (telegramFailoverState.pollingActive) {
        mobileNotifier.stopPolling();
        telegramFailoverState.pollingActive = false;
        log('telegram failover: forced standby (polling stopped)');
      }
      return;
    }
    if (mode === 'active') {
      if (!telegramFailoverState.pollingActive) {
        mobileNotifier.setCommands().catch(() => {});
        mobileNotifier.startPolling();
        telegramFailoverState.pollingActive = true;
        log('telegram failover: forced active (polling started)');
      }
      return;
    }
    // auto-failover: probe Windows FishPet LAN bridge (:18791)
    if (Date.now() < telegramFailoverState.conflictYieldUntil) {
      if (telegramFailoverState.pollingActive) {
        mobileNotifier.stopPolling();
        telegramFailoverState.pollingActive = false;
      }
      return;
    }
    const winIp = String((hubConfig.wolTargets && hubConfig.wolTargets[0] && hubConfig.wolTargets[0].ip) || '').trim();
    const winPort = Number(hubConfig.windowsLanBridgePort) || 18791;
    telegramFailoverState.winTarget = winIp ? `${winIp}:${winPort}` : '';
    const alive = winIp ? await probeWindowsAlive(winIp, winPort, 2000) : false;
    telegramFailoverState.windowsAlive = alive;
    telegramFailoverState.lastProbeAt = Date.now();
    if (alive) {
      telegramFailoverState.consecutiveDown = 0;
      if (telegramFailoverState.pollingActive) {
        mobileNotifier.stopPolling();
        telegramFailoverState.pollingActive = false;
        log(`telegram failover: Windows FishPet (${winIp}:${winPort}) back online -> Mac hub yielded to standby`);
      } else if (!failoverInitialized) {
        log(`telegram failover: Windows FishPet (${winIp}:${winPort}) online -> Mac hub starting in hot-standby (zero 409 conflict)`);
      }
    } else {
      telegramFailoverState.consecutiveDown += 1;
      const threshold = failoverInitialized ? 2 : 1;
      if (!telegramFailoverState.pollingActive && telegramFailoverState.consecutiveDown >= threshold) {
        mobileNotifier.setCommands().catch(() => {});
        mobileNotifier.startPolling();
        telegramFailoverState.pollingActive = true;
        log(`telegram failover: Windows FishPet (${winIp}:${winPort}) offline -> Mac hub ACTIVATED Telegram polling!`);
        if (failoverInitialized && mobileNotifier.telegramReady()) {
          mobileNotifier.sendTelegramMessage('🖥️ 主力 ASUS 台式机已离线，Mac mini 永续中枢已自动无缝接管 Telegram 与 24h 守护～需要远程开机时随时发 /wol 即可！').catch(() => {});
        }
        setTimeout(() => {
          try { agyBridge.resumeDeferredInterjections({ notifier: mobileNotifier }); } catch {}
        }, 2800);
      }
    }
    failoverInitialized = true;
  }

  if (mobileNotifier.telegramConfigured()) {
    syncTelegramFailover().catch(() => {});
    failoverTimer = setInterval(() => { syncTelegramFailover().catch(() => {}); }, 12000);
  } else {
    log('WARN: Telegram botToken not configured yet in ' + path.join(DATA_DIR, 'pet-notify.json'));
  }

  // 可选每日定时晨报推送（例如 hubConfig.dailyBriefCronHm = "08:00"，仅在当前由 Mac mini 接管时触发避免重复）
  let lastBriefDay = '';
  const briefTimer = setInterval(() => {
    if (!hubConfig.dailyBriefCronHm || !mobileNotifier.telegramReady() || !telegramFailoverState.pollingActive) return;
    const now = new Date();
    const hm = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    const day = `${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}`;
    if (hm === hubConfig.dailyBriefCronHm && lastBriefDay !== day) {
      lastBriefDay = day;
      telegramBotExt.handleCommand({ chatId: mobileNotifier.config.telegram.chatId, text: '/brief', notifier: mobileNotifier }).catch(() => {});
    }
  }, 30000);

  const httpServer = startHubHttpServer();
  syncDiffGuard.start();

  const shutdown = () => {
    log('fishpet-hub shutting down...');
    try { syncDiffGuard.stop(); } catch {}
    if (failoverTimer) clearInterval(failoverTimer);
    clearInterval(briefTimer);
    try { httpServer.close(); } catch {}
    try { mobileNotifier.dispose(); } catch {}
    try { reminderCenter.stop(); } catch {}
    try { marketWatch.stop(); } catch {}
    try { priceWatch.stop(); } catch {}
    try { gameCalendar.stop(); } catch {}
    try { agyBridge.stopUsageWatcher(); } catch {}
    try { deepSeekBalance.stopWatcher(); } catch {}
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  log('fishpet-hub booted OK! dataDir=' + DATA_DIR);
}

const GAME_GUIDE_DEFS = {
  azurpromilia: {
    file: path.join(USER_ACCOUNTS_DIR, 'ap-box-guide.json'),
    gameId: 'azurpromilia',
    gameName: '蓝色星原：旅谣',
    trackCategories: ['version'],
    refreshOffsetsDays: [3, 5],
    updatedAt: '2026-12-29',
    ownedCount: 19,
    totalCount: 24,
    extraHint: '结合新版本攻略与契约精灵（奇波）推荐重绘高清带头像一图流',
    box: [
      { name: '涂山小玉', star: 5, lv: 80, elem: '风/光', qibo: '森彩灵蝶' },
      { name: '枫糖', star: 4, lv: 80, elem: '光/木', qibo: '绒心布里尼' },
      { name: '星临者', star: 4, lv: 79, elem: '无', qibo: '音霸蛙' },
      { name: '源千代', star: 5, lv: 80, elem: '暗', qibo: '星云伊欧/怯影之翼' },
      { name: '璐璐卡', star: 5, lv: 80, elem: '水/冰', qibo: '阿玛尔蒂亚' },
      { name: '红宝石', star: 5, lv: 70, elem: '火/雷', qibo: '燎焰炽龙' },
      { name: '米砂', star: 5, lv: 70, elem: '木/风', qibo: '摩空球' },
      { name: '寒悠悠', star: 4, lv: 70, elem: '火/木', qibo: '梦华九尾' },
      { name: '艾妮丝', star: 4, lv: 70, elem: '光/地', qibo: '驮驮龙' },
      { name: '忒拉拉', star: 4, lv: 30, elem: '火/风' },
      { name: '佩佩', star: 5, lv: 1, elem: '地/光' },
      { name: '末音', star: 5, lv: 1, elem: '雷/风', qibo: '电锯螳' },
      { name: '法兰塔', star: 5, lv: 1, elem: '风/雷', qibo: '电锯螳/霆羽兽' },
      { name: '莉莉', star: 4, lv: 1, elem: '风' },
      { name: '西芙莉雅', star: 4, lv: 1, elem: '风/木' },
      { name: '诺诺', star: 4, lv: 1, elem: '地' },
      { name: '米蒂', star: 4, lv: 1, elem: '雷', qibo: '电音花' },
      { name: '芃芃', star: 4, lv: 1, elem: '火/地' },
      { name: '卡塔露', star: 4, lv: 1, elem: '地/火' },
    ],
  },
  silverpalace: {
    file: path.join(USER_ACCOUNTS_DIR, 'silverpalace-box-guide.json'),
    gameId: 'silverpalace',
    gameName: '白银之城',
    trackCategories: ['version', 'banner'],
    bannerTitleRegex: /下半|卡池|红蔷薇|概率提升|版本/,
    refreshOffsetsDays: [3, 5],
    updatedAt: '2026-12-29',
    ownedCount: 16,
    totalCount: 21,
    plannedPulls: ['红蔷薇'],
    extraHint: '实测最新卡池与版本榜单，查询编队最优解并重绘带头像一图流',
    box: [
      { name: '厄什栗（灰姑娘）', star: 5, lv: 30, elem: '燃烧' },
      { name: '汀思黎', star: 5, lv: 20, elem: '纯化' },
      { name: '馨西亚二世', star: 5, lv: 20, elem: '纯化' },
      { name: '侦探', star: 5, lv: 20, elem: '重力' },
      { name: '阿芙', star: 4, lv: 20, elem: '燃烧' },
      { name: '摩戈', star: 5, lv: 1, elem: '腐化' },
      { name: '库拉蒂', star: 5, lv: 1, elem: '凝结' },
      { name: '古科', star: 4, lv: 1, elem: '纯化' },
      { name: '梭闪', star: 4, lv: 1, elem: '重力' },
      { name: '考狄莱', star: 4, lv: 1, elem: '燃烧' },
      { name: '咯噔队长', star: 4, lv: 1, elem: '辐射' },
      { name: '边沁', star: 4, lv: 1, elem: '凝结' },
      { name: '尔阁', star: 4, lv: 1, elem: '凝结' },
      { name: '劳伦', star: 4, lv: 1, elem: '电激' },
      { name: '格林', star: 4, lv: 1, elem: '电激' },
      { name: '法索', star: 4, lv: 1, elem: '辐射' },
    ],
  },
};

function loadGameBoxGuideState(gameId) {
  const def = GAME_GUIDE_DEFS[gameId];
  if (!def) return null;
  const base = {
    gameId: def.gameId,
    gameName: def.gameName,
    trackCategories: def.trackCategories,
    refreshOffsetsDays: def.refreshOffsetsDays,
    updatedAt: def.updatedAt,
    ownedCount: def.ownedCount,
    totalCount: def.totalCount,
    plannedPulls: def.plannedPulls || [],
    box: def.box,
    triggered: {},
  };
  const saved = readJsonSafe(def.file, null);
  if (!saved || typeof saved !== 'object' || !Array.isArray(saved.box)) {
    try { fs.writeFileSync(def.file, JSON.stringify(base, null, 2), 'utf8'); } catch {}
    return base;
  }
  return { ...base, ...saved, triggered: { ...(saved.triggered || {}) } };
}

function saveGameBoxGuideState(gameId, st) {
  const def = GAME_GUIDE_DEFS[gameId];
  if (!def) return;
  try {
    fs.mkdirSync(path.dirname(def.file), { recursive: true });
    fs.writeFileSync(def.file, JSON.stringify(st, null, 2), 'utf8');
  } catch (e) {
    log(`game-box-guide(${gameId}) save err: ` + ((e && e.message) || e));
  }
}

function addDaysYmd(ymd, deltaDays) {
  const m = String(ymd || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return '';
  const dt = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + Number(deltaDays || 0)));
  return dt.toISOString().slice(0, 10);
}

function getGameGuideRefreshSchedule(gameId) {
  const def = GAME_GUIDE_DEFS[gameId];
  const st = loadGameBoxGuideState(gameId);
  if (!def || !st) return { ok: false, error: 'unknown-game' };
  const snap = gameCalendar && typeof gameCalendar.getSnapshot === 'function' ? gameCalendar.getSnapshot() : {};
  const offsets = Array.isArray(st.refreshOffsetsDays) && st.refreshOffsetsDays.length ? st.refreshOffsetsDays : [3, 5];
  const cats = Array.isArray(st.trackCategories) && st.trackCategories.length ? st.trackCategories : ['version'];
  const todayJst = new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10);
  const seenAnchorDate = new Set();
  const events = (Array.isArray(snap.events) ? snap.events : [])
    .filter((e) => {
      if (!e || e.gameId !== st.gameId || !e.date || !cats.includes(e.category)) return false;
      if (e.category === 'banner' && def.bannerTitleRegex && !def.bannerTitleRegex.test(String(e.title || ''))) return false;
      if (e.date < '2026-12-30') return false;
      const dedup = `${e.category}:${e.date}`;
      if (seenAnchorDate.has(dedup)) return false;
      seenAnchorDate.add(dedup);
      return true;
    })
    .sort((a, b) => (a.date < b.date ? -1 : 1));
  const milestones = [];
  for (const ev of events) {
    for (const off of offsets) {
      const targetDate = addDaysYmd(ev.date, off);
      if (!targetDate || targetDate < '2026-12-30') continue;
      const key = `${st.gameId}:${ev.category}:${ev.date}+${off}d`;
      milestones.push({
        key,
        category: ev.category,
        eventTitle: ev.title,
        eventDate: ev.date,
        offsetDays: off,
        refreshDate: targetDate,
        stageLabel: off <= 3 ? '初版榜单沉淀刷新' : '深度稳态最优解刷新',
        triggeredAt: Number((st.triggered && st.triggered[key]) || 0),
        dueToday: targetDate === todayJst,
      });
    }
  }
  return {
    gameId: st.gameId,
    gameName: st.gameName,
    todayJst,
    trackCategories: cats,
    refreshOffsetsDays: offsets,
    ownedCount: st.ownedCount,
    totalCount: st.totalCount,
    upcoming: milestones.filter((m) => m.refreshDate >= todayJst).slice(0, 8),
  };
}

const WUWA_648_FILE = path.join(USER_ACCOUNTS_DIR, 'wuwa-double648-watch.json');

function defaultWuwaDouble648Watch() {
  return {
    cycle: '2027-3rd-anniv',
    active: true,
    purchased: false,
    purchasedAt: 0,
    purchasedSource: '',
    createdAt: Date.now(),
    fallbackDates: {
      livestream: ['2027-04-25', '2027-05-05'],
      preRelease: ['2027-05-15', '2027-05-19', '2027-05-21'],
    },
    triggered: {},
  };
}

function loadWuwaDouble648Watch() {
  const base = defaultWuwaDouble648Watch();
  const saved = readJsonSafe(WUWA_648_FILE, null);
  if (!saved || typeof saved !== 'object') {
    try {
      fs.mkdirSync(path.dirname(WUWA_648_FILE), { recursive: true });
      fs.writeFileSync(WUWA_648_FILE, JSON.stringify(base, null, 2), 'utf8');
    } catch {}
    return base;
  }
  return {
    ...base,
    ...saved,
    fallbackDates: { ...base.fallbackDates, ...(saved.fallbackDates || {}) },
    triggered: { ...(saved.triggered || {}) },
  };
}

function saveWuwaDouble648Watch(st) {
  try {
    fs.mkdirSync(path.dirname(WUWA_648_FILE), { recursive: true });
    fs.writeFileSync(WUWA_648_FILE, JSON.stringify(st, null, 2), 'utf8');
  } catch (e) {
    log('wuwa-double648 save err: ' + ((e && e.message) || e));
  }
}

function markWuwaDouble648Purchased(source = 'manual') {
  const st = loadWuwaDouble648Watch();
  st.active = false;
  st.purchased = true;
  st.purchasedAt = Date.now();
  st.purchasedSource = String(source || 'manual');
  saveWuwaDouble648Watch(st);
  log(`wuwa-double648 marked purchased via ${st.purchasedSource}; all future alerts terminated.`);
  return st;
}

function resetWuwaDouble648Watch() {
  const st = defaultWuwaDouble648Watch();
  saveWuwaDouble648Watch(st);
  log('wuwa-double648 watch reset & re-armed');
  return st;
}

async function checkWuwaDouble648WatchOnce(now, todayJst) {
  const st = loadWuwaDouble648Watch();
  if (!st.active || st.purchased) return;

  const dueAlerts = [];
  // Layer 1: Dynamic match against gameCalendar official WuWa anniversary livestream & version release
  const snap = gameCalendar && typeof gameCalendar.getSnapshot === 'function' ? gameCalendar.getSnapshot() : {};
  const wuwaEvs = (Array.isArray(snap.events) ? snap.events : []).filter((e) => {
    if (!e || e.gameId !== 'wuwa' || !e.date) return false;
    const title = String(e.title || '');
    const inAnnivSeason = e.date >= '2027-04-01' && e.date <= '2027-06-15';
    const hasAnnivKw = /周年|anniversary|首充|双倍/i.test(title);
    return inAnnivSeason || hasAnnivKw;
  });

  for (const ev of wuwaEvs) {
    const title = String(ev.title || '');
    const isLivestream = ev.category === 'livestream' || /前瞻|直播|特别节目/i.test(title);
    const isVersion = ev.category === 'version' || /版本|更新|上线|实装|公测|周年/i.test(title);
    if (isLivestream) {
      for (const off of [-1, 0]) {
        const d = addDaysYmd(ev.date, off);
        if (d === todayJst) {
          dueAlerts.push({
            key: `dyn:livestream:${ev.date}:${off}`,
            stage: off === 0 ? '周年庆版本前瞻当天' : '周年庆版本前瞻前1天',
            detail: `检测到《鸣潮》前瞻节点「${title}」（${ev.date}）`,
          });
        }
      }
    } else if (isVersion) {
      for (const off of [-3, -1, 0]) {
        const d = addDaysYmd(ev.date, off);
        if (d === todayJst) {
          dueAlerts.push({
            key: `dyn:version:${ev.date}:${off}`,
            stage: off === 0 ? '周年庆版本实装当天（最后机会！）' : `周年庆版本实装前 ${Math.abs(off)} 天`,
            detail: `检测到《鸣潮》版本实装节点「${title}」（${ev.date}）`,
          });
        }
      }
    }
  }

  // Layer 2: Hard fallback calendar dates around WuWa 3rd Anniversary (May 23, 2027)
  if (!dueAlerts.length) {
    if ((st.fallbackDates.livestream || []).includes(todayJst)) {
      dueAlerts.push({
        key: `fb:livestream:${todayJst}`,
        stage: '三周年版本前瞻窗口提醒',
        detail: '《鸣潮》三周年（5月23日）临近，周年庆前瞻即将官宣首充双倍重置',
      });
    }
    if ((st.fallbackDates.preRelease || []).includes(todayJst)) {
      dueAlerts.push({
        key: `fb:prerelease:${todayJst}`,
        stage: '三周年版本实装前冲刺提醒',
        detail: '《鸣潮》三周年版本即将实装并重置首充双倍，未买的 648 双倍再不买就会被覆盖！',
      });
    }
  }

  const fresh = dueAlerts.filter((a) => !st.triggered[a.key]);
  if (!fresh.length) return;

  const picked = fresh[0];
  st.triggered[picked.key] = now;
  saveWuwaDouble648Watch(st);

  const msgText = [
    `💎 【鸣潮 648 双倍防错过提醒 · ${picked.stage}】`,
    `${picked.detail}！`,
    `你的「月相×6480（¥648 ✦ 双倍 6480）」还没买，记得赶在周年庆版本重置首充双倍前拿下～`,
    `👉 买完点下面按钮（或直接回我「鸣潮648双倍买了」），本提醒就会立刻永久终止！`,
  ].join('\n');

  const markup = {
    inline_keyboard: [[{ text: '✅ 我已买鸣潮648双倍（永久终止提醒）', callback_data: 'wuwa648:bought' }]],
  };

  try {
    if (mobileNotifier && typeof mobileNotifier.sendTelegramMessage === 'function') {
      await mobileNotifier.sendTelegramMessage(msgText, { replyMarkup: markup });
    }
    if (mobileNotifier && typeof mobileNotifier.sendBark === 'function') {
      await mobileNotifier.sendBark('💎 鸣潮 648 双倍防错过提醒', `${picked.stage}：记得在周年庆重置前把 ¥648 双倍买了！`, { level: 'timeSensitive' });
    }
    log(`wuwa-double648 reminder pushed: ${picked.key}`);
  } catch (e) {
    log('wuwa-double648 push err: ' + ((e && e.message) || e));
  }
}

let _hubUnifiedContextDb = null;
function getHubUnifiedContextDb() {
  if (!_hubUnifiedContextDb) {
    _hubUnifiedContextDb = createUnifiedContextDb({
      dataDir: DATA_DIR,
      userAccountsDir: USER_ACCOUNTS_DIR,
      edition: 'owner',
      providers: {
        getParcels: () => (typeof mailParcel !== 'undefined' && mailParcel && typeof mailParcel.formatBriefText === 'function' ? mailParcel.formatBriefText() : ''),
        getGames: () => (typeof gameCalendar !== 'undefined' && gameCalendar && typeof gameCalendar.formatBriefText === 'function' ? gameCalendar.formatBriefText() : ''),
        getPortfolio: () => {
          if (typeof portfolioTracker !== 'undefined' && portfolioTracker && typeof portfolioTracker.computeReport === 'function') {
            try { return portfolioTracker.formatSummaryText(portfolioTracker.computeReport({})); } catch {}
          }
          return '';
        },
        getMarket: () => (typeof marketWatch !== 'undefined' && marketWatch && typeof marketWatch.formatBriefText === 'function' ? marketWatch.formatBriefText() : ''),
        getPriceWatch: () => (typeof priceWatch !== 'undefined' && priceWatch && typeof priceWatch.formatBriefText === 'function' ? priceWatch.formatBriefText() : ''),
      },
      log: (line) => log('[context-db] ' + line),
    });
  }
  return _hubUnifiedContextDb;
}

function startGameGuideRefreshWatcher() {
  const checkOnce = async () => {
    try {
      const now = Date.now();
      const jst = new Date(now + 9 * 3600 * 1000);
      const hr = jst.getUTCHours();
      if (hr < 10 || hr > 22) return;
      const todayJst = jst.toISOString().slice(0, 10);
      await checkWuwaDouble648WatchOnce(now, todayJst);
      for (const gameId of Object.keys(GAME_GUIDE_DEFS)) {
        const def = GAME_GUIDE_DEFS[gameId];
        const sched = getGameGuideRefreshSchedule(gameId);
        const due = (sched.upcoming || []).filter((m) => m.dueToday && !m.triggeredAt);
        if (!due.length) continue;
        const st = loadGameBoxGuideState(gameId);
        for (const m of due) {
          st.triggered[m.key] = now;
          saveGameBoxGuideState(gameId, st);
          const kindLabel = m.category === 'banner' ? '卡池刷新' : '大更';
          const body = [
            `今天是《${sched.gameName}》${kindLabel}「${m.eventTitle}」（${m.eventDate}）后的 **第 ${m.offsetDays} 天（${m.stageLabel}）**！`,
            `如果抽到了新角色或拉高了练度，把最新角色列表发我就行；没变动也可以直接回复「刷新${sched.gameName}一图流」，我立刻${def.extraHint}～`,
          ].join('\n');
          await pushNotify({
            event: 'reminder',
            title: `🎮 《${sched.gameName}》${kindLabel} +${m.offsetDays}天 编队最优解刷新`,
            body,
            priority: 'normal',
            barkCall: false,
          });
          log(`game-guide-refresh pushed: ${m.key} (${m.eventTitle})`);
        }
      }
    } catch (e) {
      log('game-guide-refresh check err: ' + ((e && e.message) || e));
    }
  };
  loadWuwaDouble648Watch();
  try { getHubUnifiedContextDb().buildSnapshot({ force: true }); } catch {}
  const ctxTimer = setInterval(() => {
    try { getHubUnifiedContextDb().buildSnapshot({ force: true }); } catch {}
  }, 60_000);
  if (ctxTimer.unref) ctxTimer.unref();
  setTimeout(checkOnce, 25000);
  const t = setInterval(checkOnce, 30 * 60 * 1000);
  if (t.unref) t.unref();
}

if (require.main === module) {
  boot();
}

module.exports = { boot, loadHubConfig };
