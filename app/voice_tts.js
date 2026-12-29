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
'use strict';

// Cloud-only speech synthesis. Secrets and provider requests stay in the main
// process; the renderer only receives finished audio bytes.
const fs = require('fs');
const crypto = require('crypto');
let WebSocket = null;
try {
  WebSocket = require('./vendor/ws');
} catch (error) {
  WebSocket = null;
}

const CACHE_LIMIT = 24;
const MAX_AUDIO_BYTES = 12 * 1024 * 1024;
const EDGE_TRUSTED_CLIENT_TOKEN = '6A5AA1D4EAFF4E9FB37E23D68491D6F4';
const EDGE_SPEECH_VERSION = '2-143.0.3650.96';
const EDGE_OUTPUT_FORMAT = 'audio-24khz-48kbitrate-mono-mp3';

const DEFAULT_CONFIG = Object.freeze({
  provider: 'breeze',
  voice: 'zh-CN-XiaoyiNeural',
  voiceJa: 'ja-JP-NanamiNeural',
  rate: '+8%',
  pitch: '+18Hz',
  volume: '+0%',
  timeoutMs: 12000,
  maxChars: 900,
  emotionProsody: true,
  edge: {
    speechVersion: EDGE_SPEECH_VERSION,
    outputFormat: EDGE_OUTPUT_FORMAT,
  },
  azure: {
    endpoint: '',
    apiKey: '',
    outputFormat: EDGE_OUTPUT_FORMAT,
  },
  openai: {
    endpoint: '',
    apiKey: '',
    model: 'gpt-4o-mini-tts',
    voice: 'alloy',
    format: 'mp3',
    extraHeaders: {},
  },
  breeze: {
    endpoint: 'https://api.breeze.blue',
    apiKey: '',
    voiceId: 'voc_6a9te9g736kk',
    voiceName: '大肥鱼·软萌天然呆少女（1号）',
    languageCode: 'zh',
    modelId: '',
    speed: 1.18,
    volume: 1.35,
    advisorVoiceId: 'voc_2msv3gywnwjj',
    advisorVoiceName: '哈基米参谋（小恶魔古灵精怪版）',
    advisorSpeed: 1.08,
    voicePresets: [],
    advisorPresets: [],
  },
});

const EMOTION_PROSODY = Object.freeze({
  angry: { rate: 5, pitch: 2 },
  annoyed: { rate: 3, pitch: 0 },
  sad: { rate: -6, pitch: -4 },
  hurt: { rate: -7, pitch: -5 },
  helpless: { rate: -4, pitch: -3 },
  weary: { rate: -8, pitch: -5 },
  tired: { rate: -9, pitch: -5 },
  sleepy: { rate: -10, pitch: -6 },
  happy: { rate: 4, pitch: 4 },
  excited: { rate: 7, pitch: 6 },
  affectionate: { rate: -2, pitch: 4 },
  love: { rate: -2, pitch: 5 },
  shy: { rate: -2, pitch: 3 },
  surprised: { rate: 6, pitch: 5 },
  fear: { rate: 3, pitch: 2 },
});

function text(value, fallback = '') {
  return typeof value === 'string' ? value.trim() : fallback;
}

function object(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function integer(value, minimum, maximum, fallback) {
  const number = Math.round(Number(value));
  if (!Number.isFinite(number)) return fallback;
  return Math.max(minimum, Math.min(maximum, number));
}

function readJson(file) {
  if (!file) return {};
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) || {};
  } catch (error) {
    return {};
  }
}

function normalizeProvider(value) {
  const provider = text(value).toLowerCase();
  if (provider === 'openai-compatible') return 'openai';
  return ['edge', 'azure', 'openai', 'breeze'].includes(provider) ? provider : 'edge';
}

function normalizeConfig(rawValue, envValue = process.env) {
  const raw = object(rawValue);
  const env = object(envValue);
  const rawEdge = object(raw.edge);
  const rawAzure = object(raw.azure);
  const rawOpenAI = object(raw.openai);
  const rawBreeze = object(raw.breeze);
  return {
    provider: normalizeProvider(env.PET_TTS_PROVIDER || raw.provider),
    voice: text(env.PET_TTS_VOICE || raw.voice, DEFAULT_CONFIG.voice),
    voiceJa: text(
      env.PET_TTS_VOICE_JA || raw.voiceJa,
      DEFAULT_CONFIG.voiceJa
    ),
    rate: text(env.PET_TTS_RATE || raw.rate, DEFAULT_CONFIG.rate),
    pitch: text(env.PET_TTS_PITCH || raw.pitch, DEFAULT_CONFIG.pitch),
    volume: text(env.PET_TTS_VOLUME || raw.volume, DEFAULT_CONFIG.volume),
    timeoutMs: integer(
      env.PET_TTS_TIMEOUT_MS || raw.timeoutMs,
      3000,
      30000,
      DEFAULT_CONFIG.timeoutMs
    ),
    maxChars: integer(
      env.PET_TTS_MAX_CHARS || raw.maxChars,
      80,
      2000,
      DEFAULT_CONFIG.maxChars
    ),
    emotionProsody: raw.emotionProsody !== false,
    edge: {
      speechVersion: text(
        rawEdge.speechVersion,
        DEFAULT_CONFIG.edge.speechVersion
      ),
      outputFormat: text(
        rawEdge.outputFormat,
        DEFAULT_CONFIG.edge.outputFormat
      ),
    },
    azure: {
      endpoint: text(env.PET_TTS_ENDPOINT || rawAzure.endpoint),
      apiKey: text(env.PET_TTS_API_KEY || rawAzure.apiKey),
      outputFormat: text(
        rawAzure.outputFormat,
        DEFAULT_CONFIG.azure.outputFormat
      ),
    },
    openai: {
      endpoint: text(env.PET_TTS_ENDPOINT || rawOpenAI.endpoint),
      apiKey: text(env.PET_TTS_API_KEY || rawOpenAI.apiKey),
      model: text(
        env.PET_TTS_MODEL || rawOpenAI.model,
        DEFAULT_CONFIG.openai.model
      ),
      voice: text(
        env.PET_TTS_CLOUD_VOICE || rawOpenAI.voice,
        rawOpenAI.voice || DEFAULT_CONFIG.openai.voice
      ),
      format: text(rawOpenAI.format, DEFAULT_CONFIG.openai.format),
      extraHeaders: object(rawOpenAI.extraHeaders),
    },
    breeze: {
      endpoint: text(
        env.PET_TTS_ENDPOINT || rawBreeze.endpoint,
        DEFAULT_CONFIG.breeze.endpoint
      ),
      apiKey: text(env.PET_TTS_API_KEY || rawBreeze.apiKey),
      voiceId: text(
        rawBreeze.voiceId || raw.voice,
        DEFAULT_CONFIG.breeze.voiceId
      ),
      voiceName: text(
        rawBreeze.voiceName,
        DEFAULT_CONFIG.breeze.voiceName
      ),
      languageCode: text(
        rawBreeze.languageCode,
        DEFAULT_CONFIG.breeze.languageCode
      ),
      modelId: text(rawBreeze.modelId),
      speed: (() => {
        const value = Number(rawBreeze.speed);
        if (!Number.isFinite(value)) return DEFAULT_CONFIG.breeze.speed;
        return Math.max(0.5, Math.min(2, value));
      })(),
      volume: (() => {
        const value = Number(rawBreeze.volume);
        if (!Number.isFinite(value)) return DEFAULT_CONFIG.breeze.volume;
        return Math.max(0.1, Math.min(2, value));
      })(),
      advisorVoiceId: text(
        rawBreeze.advisorVoiceId,
        DEFAULT_CONFIG.breeze.advisorVoiceId
      ),
      advisorVoiceName: text(
        rawBreeze.advisorVoiceName,
        DEFAULT_CONFIG.breeze.advisorVoiceName
      ),
      advisorSpeed: (() => {
        const value = Number(rawBreeze.advisorSpeed);
        if (!Number.isFinite(value)) return DEFAULT_CONFIG.breeze.advisorSpeed;
        return Math.max(0.5, Math.min(2, value));
      })(),
      voicePresets: Array.isArray(rawBreeze.voicePresets) ? rawBreeze.voicePresets : [],
      advisorPresets: Array.isArray(rawBreeze.advisorPresets) ? rawBreeze.advisorPresets : [],
    },
  };
}

function xmlEscape(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function voiceLocale(voice) {
  const match = String(voice || '').match(/\b([a-z]{2,3}-[A-Z]{2})\b/);
  return match ? match[1] : 'zh-CN';
}

// Detect the dominant spoken language of the reply so the pet can switch
// between the Chinese and Japanese Edge voices automatically.
function detectSpeechLocale(speech) {
  const value = String(speech || '');
  // Kana present -> Japanese (kanji also appear in Japanese, so check first).
  if (/[\u3040-\u309F\u30A0-\u30FF]/.test(value)) return 'ja-JP';
  if (/[\u4E00-\u9FFF]/.test(value)) return 'zh-CN';
  return '';
}

function resolveVoice(config, speech) {
  const base = config.voice || DEFAULT_CONFIG.voice;
  const locale = detectSpeechLocale(speech);
  if (locale === 'ja-JP' && voiceLocale(base) !== 'ja-JP') {
    return config.voiceJa || DEFAULT_CONFIG.voiceJa;
  }
  return base;
}

function parseSignedNumber(value, suffix) {
  const match = String(value || '').trim().match(
    new RegExp('^([+-]?\\d+(?:\\.\\d+)?)\\s*' + suffix + '$', 'i')
  );
  return match ? Number(match[1]) : 0;
}

function signedPercent(value) {
  const number = Math.max(-30, Math.min(30, Math.round(Number(value) || 0)));
  return (number >= 0 ? '+' : '') + number + '%';
}

function signedHertz(value) {
  const number = Math.max(-20, Math.min(20, Math.round(Number(value) || 0)));
  return (number >= 0 ? '+' : '') + number + 'Hz';
}

function prosody(config, emotion) {
  const shape = config.emotionProsody
    ? (EMOTION_PROSODY[text(emotion).toLowerCase()] || null)
    : null;
  const baseRate = parseSignedNumber(config.rate, '%');
  const basePitch = parseSignedNumber(config.pitch, 'Hz');
  return {
    rate: signedPercent(baseRate + (shape ? shape.rate : 0)),
    pitch: signedHertz(basePitch + (shape ? shape.pitch : 0)),
    volume: config.volume || '+0%',
  };
}

function ssmlFor(config, speech, emotion) {
  const voice = resolveVoice(config, speech);
  const shape = prosody(config, emotion);
  return [
    `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="${voiceLocale(voice)}">`,
    `<voice name="${xmlEscape(voice)}">`,
    `<prosody pitch="${xmlEscape(shape.pitch)}" rate="${xmlEscape(shape.rate)}" volume="${xmlEscape(shape.volume)}">`,
    xmlEscape(speech),
    '</prosody></voice></speak>',
  ].join('');
}

function trimSpeech(value, maxChars) {
  const speech = String(value || '').trim();
  if (speech.length <= maxChars) return { speech, truncated: false };
  const candidate = speech.slice(0, maxChars);
  const cutAt = Math.max(
    candidate.lastIndexOf('。'),
    candidate.lastIndexOf('！'),
    candidate.lastIndexOf('？'),
    candidate.lastIndexOf('；'),
    candidate.lastIndexOf('. '),
    candidate.lastIndexOf('! '),
    candidate.lastIndexOf('? ')
  );
  const end = cutAt >= Math.floor(maxChars * 0.55) ? cutAt + 1 : maxChars;
  return {
    speech: candidate.slice(0, end).trim().replace(/[，,、；;：:\s]+$/g, '') + '……',
    truncated: true,
  };
}

function cleanSpeechText(value, maxChars) {
  const cleaned = String(value == null ? '' : value)
    .replace(/\r\n?/g, '\n')
    .replace(/\[\[(?:CAL_(?:UPDATE|DELETE|CREATE)|ROUTE_PLAN|LEDGER_ADD|REMIND_ADD|MAIL_ARCHIVE_EXEC)\b[^\]]*\]\]/gi, ' ')
    .replace(/<[｜|\s]+DSML[｜|\s]+(?:function_)?calls\b[^>]*>[\s\S]*?<\/[｜|\s]+DSML[｜|\s]+(?:function_)?calls>/gi, ' ')
    .replace(/<[｜|\s]+DSML[｜|\s]+(?:function_)?calls\b[\s\S]*$/gi, ' ')
    .replace(/<[｜|\s]+DSML[｜|\s]+invoke\b[^>]*>[\s\S]*?<\/[｜|\s]+DSML[｜|\s]+invoke>/gi, ' ')
    .replace(/<[｜|\s]+DSML[｜|\s]+invoke\b[\s\S]*$/gi, ' ')
    .replace(/<\/?[｜|\s]+DSML[｜|\s]+[^>]*>/gi, ' ')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/^\s*>\s?/gm, '')
    .replace(/\*\*([^*\n]+)\*\*/g, '$1')
    .replace(/__([^_\n]+)__/g, '$1')
    .replace(/\*([^*\n]+)\*/g, '$1')
    .replace(/[（(][^（）()\n]{1,160}[）)]/g, ' ')
    .replace(/[\u{1F000}-\u{1FAFF}\u2600-\u27BF]/gu, ' ')
    .replace(/(\d)\s*(?:℃|°C|°c)/g, '$1度')
    .replace(/℃|°C|°c/g, '度')
    .replace(/\b(20\d{2})-(\d{1,2})-(\d{1,2})\b/g, (_, y, mo, dy) => `${y}年${Number(mo)}月${Number(dy)}日`)
    .replace(/(?<![0-9-])(0?[1-9]|1[0-2])-(0?[1-9]|[12][0-9]|3[01])(?![0-9-])/g, (_, mo, dy) => `${Number(mo)}月${Number(dy)}日`)
    .replace(/(?<![0-9:])([01]?\d|2[0-3]):([0-5]\d)(?![0-9:])/g, (_, hh, mm) => (mm === '00' ? `${Number(hh)}点` : `${Number(hh)}点${Number(mm)}分`))
    .replace(/(\d\s*)(GB|MB|KB|TB)\b/gi, (_, pre, u) => pre.trimEnd() + ' ' + u[0].toUpperCase() + ' ' + u[1].toUpperCase())
    .replace(/(^|[\s，,。；;：:])(GB|MB|KB|TB)(?=[\s，,。；;：:了的啦哦呢~～!！?？]|$)/gi, (_, pre, u) => pre + u[0].toUpperCase() + ' ' + u[1].toUpperCase())
    .replace(/[ \t]+/g, ' ')
    .replace(/\s*\n+\s*/g, '。')
    .replace(/。{2,}/g, '。')
    .replace(/^[，,、；;：:\s]+/, '')
    .trim();
  return trimSpeech(cleaned, maxChars);
}

function toUpperHex(bytes) {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase();
}

// Sec-MS-GEC v2 derivation adapted from the MIT-licensed msedge-tts 2.1.1
// package. It keeps the credential/clock derivation local while the speech
// itself is synthesized by Microsoft's online service.
const EDGE_COPYRIGHT = 'Copyright (C) Microsoft Corporation. All rights reserved.';
const SWAP_FIRST_WORD = {
  swappedWord: 0xEF0569FB,
  swappedSum: 0x76F50F34,
  swappedProduct: 0xC3EFEA97,
};
const SWAP_SECOND_WORD = {
  swappedWord: 0xC31713DB,
  swappedSum: 0x1881CE3C,
  swappedProduct: 0x35BD1EC9,
};
const MIX_FIRST_WORD = [0xCF98B111, 0x87085B9F, 0x12CEB96D, 0x257E1D83];
const MIX_SECOND_WORD = [0xA27416F5, 0xD38396FF, 0x7C932B89, 0xBFA49F69];

function swapHalves(value) {
  return ((value << 16) | (value >>> 16)) >>> 0;
}

function swapTerm(word, key, multipliers) {
  const sum = Math.imul(word, key) +
    Math.imul(swapHalves(word), multipliers.swappedWord);
  const product = Math.imul(swapHalves(sum), multipliers.swappedSum) >>> 0;
  return (
    Math.imul(swapHalves(product), multipliers.swappedProduct) + product
  ) >>> 0;
}

function swapAndMultiply(value, multipliers) {
  let next = value;
  for (const multiplier of multipliers) {
    next = Math.imul(swapHalves(next), multiplier) >>> 0;
  }
  return next;
}

function hashSecMsGecV2(ticksAndToken) {
  const message = Buffer.from(EDGE_COPYRIGHT + ticksAndToken, 'utf8');
  const digest = crypto.createHash('sha256').update(message).digest();
  const digestView = new DataView(
    digest.buffer,
    digest.byteOffset,
    digest.byteLength
  );
  const firstKey = (digestView.getUint32(0, true) | 1) >>> 0;
  const secondKey = (digestView.getUint32(4, true) | 1) >>> 0;
  const padded = new Uint8Array(Math.ceil(message.length / 8) * 8);
  padded.set(message);
  const words = new DataView(padded.buffer);
  let swapSum = 0;
  let lastSwap = 0;
  let mix = 0;
  let mixSum = 0;
  for (let offset = 0; offset < padded.length; offset += 8) {
    const firstWord = words.getUint32(offset, true);
    const secondWord = words.getUint32(offset + 4, true);
    const firstSwap = swapTerm(firstWord, firstKey, SWAP_FIRST_WORD);
    lastSwap = swapTerm(secondWord, secondKey, SWAP_SECOND_WORD);
    swapSum = (swapSum + firstSwap + lastSwap) >>> 0;
    mix = swapAndMultiply(
      Math.imul(mix + firstWord, firstKey),
      MIX_FIRST_WORD
    );
    mixSum = (mixSum + mix) >>> 0;
    mix = swapAndMultiply(
      Math.imul(mix + secondWord, secondKey),
      MIX_SECOND_WORD
    );
    mixSum = (mixSum + mix) >>> 0;
  }
  const checksum = new Uint8Array(8);
  const checksumView = new DataView(checksum.buffer);
  checksumView.setUint32(0, lastSwap ^ mix, true);
  checksumView.setUint32(4, swapSum ^ mixSum, true);
  return toUpperHex(checksum) + '-' + toUpperHex(digest);
}

function edgeSynthesisUrl(speechVersion) {
  const seconds = Math.floor(Date.now() / 1000) + 11644473600;
  const rounded = seconds - (seconds % 300);
  const windowsTicks = rounded * 10000000;
  const token = hashSecMsGecV2(
    String(windowsTicks) + EDGE_TRUSTED_CLIENT_TOKEN
  );
  const query = new URLSearchParams({
    TrustedClientToken: EDGE_TRUSTED_CLIENT_TOKEN,
    'Sec-MS-GEC': token,
    'Sec-MS-GEC-Version': speechVersion,
    ConnectionId: crypto.randomUUID(),
  });
  return 'wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1?' +
    query.toString();
}

function synthesizeEdge(config, speech, emotion) {
  if (!WebSocket) {
    return Promise.reject(new Error('cloud voice transport unavailable'));
  }
  return new Promise((resolve, reject) => {
    const requestId = crypto.randomUUID().replace(/-/g, '');
    const audioParts = [];
    let audioBytes = 0;
    let settled = false;
    let ended = false;
    let socket = null;
    const timer = setTimeout(() => {
      fail(new Error('cloud voice timed out'));
    }, config.timeoutMs);

    function closeSocket() {
      if (!socket) return;
      try {
        if (socket.readyState === WebSocket.OPEN) socket.close();
        else if (socket.readyState !== WebSocket.CLOSED) socket.terminate();
      } catch (error) {}
    }

    function fail(error) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      closeSocket();
      reject(error);
    }

    function finish() {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const audio = Buffer.concat(audioParts, audioBytes);
      closeSocket();
      if (!audio.length) {
        reject(new Error('cloud voice returned no audio'));
        return;
      }
      if (audio.length > MAX_AUDIO_BYTES) {
        reject(new Error('cloud voice returned oversized audio'));
        return;
      }
      resolve({
        audio,
        mime: 'audio/mpeg',
        format: 'mp3',
      });
    }

    try {
      socket = new WebSocket(
        edgeSynthesisUrl(config.edge.speechVersion),
        {
          headers: {
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) ' +
              'AppleWebKit/537.36 (KHTML, like Gecko) ' +
              'Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0',
            Origin: 'chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold',
          },
        }
      );
      socket.binaryType = 'arraybuffer';
      socket.on('open', () => {
        const timestamp = new Date().toString();
        socket.send(
          'X-Timestamp:' + timestamp + '\r\n' +
          'Content-Type:application/json; charset=utf-8\r\n' +
          'Path:speech.config\r\n\r\n' +
          JSON.stringify({
            context: {
              synthesis: {
                audio: {
                  metadataoptions: {
                    sentenceBoundaryEnabled: 'false',
                    wordBoundaryEnabled: 'false',
                  },
                  outputFormat: config.edge.outputFormat,
                },
              },
            },
          })
        );
        socket.send(
          'X-RequestId:' + requestId + '\r\n' +
          'Content-Type:application/ssml+xml\r\n' +
          'X-Timestamp:' + timestamp + '\r\n' +
          'Path:ssml\r\n\r\n' +
          ssmlFor(config, speech, emotion)
        );
      });
      socket.on('message', (data) => {
        if (settled) return;
        const buffer = Buffer.from(data);
        if (buffer.includes(Buffer.from('Path:audio\r\n'))) {
          const marker = Buffer.from('Path:audio\r\n');
          const start = buffer.indexOf(marker) + marker.length;
          const chunk = buffer.subarray(start);
          if (chunk.length) {
            audioParts.push(chunk);
            audioBytes += chunk.length;
            if (audioBytes > MAX_AUDIO_BYTES) {
              fail(new Error('cloud voice returned oversized audio'));
            }
          }
          return;
        }
        const body = buffer.toString('utf8');
        if (body.includes('Path:turn.end')) {
          ended = true;
          finish();
        }
      });
      socket.on('unexpected-response', (_request, response) => {
        fail(new Error('cloud voice HTTP ' + response.statusCode));
        try { response.resume(); } catch (error) {}
      });
      socket.on('error', (error) => {
        fail(error instanceof Error ? error : new Error('cloud voice socket error'));
      });
      socket.on('close', () => {
        if (!settled && ended) finish();
        else if (!settled) fail(new Error('cloud voice connection closed'));
      });
    } catch (error) {
      fail(error);
    }
  });
}

function httpsEndpoint(value, label) {
  let parsed = null;
  try {
    parsed = new URL(value);
  } catch (error) {
    throw new Error(label + ' endpoint is invalid');
  }
  if (parsed.protocol !== 'https:') {
    throw new Error(label + ' endpoint must use HTTPS');
  }
  return parsed.toString();
}

async function responseAudio(response, fallbackFormat) {
  const contentType = String(response.headers.get('content-type') || '').toLowerCase();
  if (contentType.includes('application/json')) {
    const json = await response.json();
    const base64 = json && (
      json.audio_base64 ||
      json.audioBase64 ||
      json.audio ||
      (json.data && json.data.audio)
    );
    if (typeof base64 !== 'string' || !base64.trim()) {
      throw new Error('cloud voice JSON contained no audio');
    }
    return {
      audio: Buffer.from(base64.replace(/^data:[^,]+,/, ''), 'base64'),
      mime: 'audio/' + fallbackFormat,
      format: fallbackFormat,
    };
  }
  const audio = Buffer.from(await response.arrayBuffer());
  const format = contentType.includes('wav')
    ? 'wav'
    : contentType.includes('ogg')
      ? 'ogg'
      : fallbackFormat;
  return {
    audio,
    mime: contentType || ('audio/' + format),
    format,
  };
}

async function synthesizeAzure(config, speech, emotion) {
  if (!config.azure.endpoint || !config.azure.apiKey) {
    throw new Error('Azure Speech is not configured');
  }
  const endpoint = httpsEndpoint(config.azure.endpoint, 'Azure Speech');
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/ssml+xml',
      'Ocp-Apim-Subscription-Key': config.azure.apiKey,
      'X-Microsoft-OutputFormat': config.azure.outputFormat,
      'User-Agent': 'fishpet-cloud-voice',
    },
    body: ssmlFor(config, speech, emotion),
    signal: AbortSignal.timeout(config.timeoutMs),
  });
  if (!response.ok) {
    throw new Error('Azure Speech HTTP ' + response.status);
  }
  return responseAudio(response, 'mp3');
}

// 仅针对日语多语种模型容易读错的特定地名/专有汉字做精准假名纠偏（如千叶「白井」读 しろい 而非 しらい）；
// 常规日语汉字词（東京駅、営業所、本年も大変お世話になりました、明けましておめでとうございます 等）保留原汉字交给 breeze-tts-2-multilingual 原生日语引擎，音调更自然不断句！
const JP_OVERRIDE_READINGS = [
  ['千葉ニュータウン中央', 'ちばニュータウン中央'],
  ['印旛日本医大', 'いんばにほんいだい'],
  ['新鎌ヶ谷', 'しんかまがや'],
  ['京成高砂', 'けいせいたかさご'],
  ['船橋日大前', 'ふなばしにちだいまえ'],
  ['西白井', 'にししろい'],
  ['東松戸', 'ひがしまつど'],
  ['東村山', 'ひがしむらやま'],
  ['松飛台', 'まつひだい'],
  ['北国分', 'きたこくぶん'],
  ['北総線', 'ほくそうせん'],
  ['北総鉄道', 'ほくそうてつどう'],
  ['北総', 'ほくそう'],
  ['白井', 'しろい'],
  ['小室', 'こむろ'],
  ['矢切', 'やぎり'],
  ['青砥', 'あおと'],
  ['押上', 'おしあげ'],
  ['御茶ノ水', 'おちゃのみず'],
  ['高田馬場', 'たかだのばば'],
  ['表参道', 'おもてさんどう'],
  ['日比谷', 'ひびや'],
  ['大手町', 'おおてまち'],
  ['秋葉原', 'あきはばら'],
  ['浅草', 'あさくさ'],
  ['神保町', 'じんぼうちょう'],
  ['日本橋', 'にほんばし'],
  ['東船橋', 'ひがしふなばし'],
  ['西船橋', 'にしふなばし'],
  ['船橋', 'ふなばし'],
  ['良いお年を', 'よいおとしを'],
  ['置き配', 'おきはい'],
  ['不在票', 'ふざいひょう'],
];

// 严格日语专属词（含日式汉字/假名/日本机构专称，即便句子其余部分为中文也明确归入 ja 段）
const JP_STRICT_KANJI_WORDS = [
  '東京スカイツリー', '東京ディズニー', '千葉ニュータウン中央', '印旛日本医大',
  '上野東京ライン', '湘南新宿ライン', '京成押上線', '都営浅草線', '総武快速',
  '北総鉄道', '北総線', '山手線', '中央線', '京葉線', '総武線', '浅草線',
  '東西線', '銀座線', '丸ノ内線', '日比谷線', '京成線', '新幹線',
  '成田空港', '羽田空港', '関西空港',
  '新鎌ヶ谷駅', '京成高砂駅', '船橋日大前', '西船橋駅', '東船橋駅', '西白井駅',
  '東松戸駅', '秋葉原駅', '大手町駅', '東京駅', '新宿駅', '渋谷駅', '池袋駅',
  '品川駅', '上野駅', '横浜駅', '大宮駅', '千葉駅', '船橋駅', '白井駅', '小室駅',
  '大町駅', '秋山駅', '松飛台', '北国分', '矢切駅',
  '白井営業所', '船橋法人営業支店', '京都法人営業支店', '白井郵便局',
  'ヤマト運輸', '佐川急便', '日本郵便', '宅急便', '乗換案内', '乗り換え',
  '配達日・時間帯指定', '時間帯指定', '配達完了', '配達中', '不在票', '置き配',
  '宅配ボックス', '郵便受け', '玄関ドア前', '粗大ごみ',
].sort((a, b) => b.length - a.length);

// 中日共用汉字地名：仅当整句已处于日语/中日混排语境（含假名或严格日语专词）且后面未紧跟简体中文机构词（如「白井邮局」）时才归入 ja 段，
// 防止纯中文播报（如「白井邮局今天上午签收的」）被腰斩成孤立 3 字日语「しろい」+ 中文「邮局」导致云端语音割裂抽搐！
const JP_SHARED_PLACE_WORDS = [
  '東村山市', '東村山', '西船橋', '東船橋', '東松戸', '大手町', '秋葉原',
  '表参道', '六本木', '高田馬場', '新鎌ヶ谷', '京成高砂', '押上', '青砥',
  '新宿', '渋谷', '池袋', '品川', '上野', '横浜', '大宮', '千葉', '船橋', '白井',
  '鎌倉', '箱根', '札幌', '博多', '仙台', '沖縄', '日本橋',
].sort((a, b) => b.length - a.length);

const KANA_CHAR_RE = /[\u3040-\u309F\u30A0-\u30FF\u31F0-\u31FF\uFF65-\uFF9F]/;
// 仅在中文语境中高频出现的虚词/动词边界字（用于截断引号外日语短语的前后边界）
const ZH_BOUNDARY_CHAR_CLASS = '的了吗呢吧哦喔呀啦哈嘛啊在去到是从和跟与或把被让给看写说发叫改换删查坐走乘搭来回很要能会想这那们么什没个件封条块买订收扫记设';
// 严格简体/中文专属提示字（绝不含日语常用汉字如「来/年/見/会/発/要」），用于判断「...」引号内是否为完整日语短语
const ZH_QUOTE_BLOCK_RE = /[这那们么什没给把被很请帮您咱哪谁怎吗呢吧哦喔呀啦哈嘛的了和跟与或个件封条块买订收扫记设]/;

const JP_KANJI_NO_BOUNDARY = `(?:(?![${ZH_BOUNDARY_CHAR_CLASS}])[\\u4E00-\\u9FFF々ヶ])`;
const JP_STRICT_KANJI_RE = new RegExp(
  '(?:' +
  JP_STRICT_KANJI_WORDS.map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') +
  `|${JP_KANJI_NO_BOUNDARY}{1,5}(?:営業所|営業支店|郵便局|駅|線|空港|新幹線|宅急便|運輸|急便)` +
  ')',
  'g'
);
const JP_UNAMBIGUOUS_KANJI_RE = new RegExp(
  '(?:' +
  JP_STRICT_KANJI_WORDS.map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') +
  `|${JP_KANJI_NO_BOUNDARY}{1,5}(?:営業所|営業支店|郵便局|駅|線|空港|新幹線|宅急便|運輸|急便)` +
  '|(?:' + JP_SHARED_PLACE_WORDS.map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')(?![邮站市县区省的寄发到这那])' +
  ')',
  'g'
);

function applyJapaneseReadingDict(jpSpan) {
  let out = String(jpSpan || '');
  for (const [kanji, kana] of JP_OVERRIDE_READINGS) {
    if (out.includes(kanji)) {
      out = out.split(kanji).join(kana);
    }
  }
  return out;
}

function hasSpokenContent(str) {
  return /[A-Za-z0-9\u4E00-\u9FFF\u3040-\u309F\u30A0-\u30FF]/.test(String(str || ''));
}

// 规则：
// 1. 「...」/『...』引号内若含假名且无中文虚词特征，整体锁为完整 ja 段（避免「本年｜も大変…」被腰斩）；
// 2. 数字、拉丁字母、中文日期时间（如 iCloud、PC、12月10日、7点40分）严格按中文规则走 zh 段；
// 3. 引号外日语片段允许携带前置日语汉字（如「明けまして」「良いお年を」「お疲れ様です」），遇中文虚词/连接词（和/的/了/说/发等）立即截断；
// 4. 严禁发出孤立标点（如「・」「，」）或纯符号段；两个日语段中间的「的/和/→/、」平滑合并为「の/と/から/、」，消除单字中文段抽搐！
function splitBreezeMixedSegments(speech) {
  const raw = String(speech || '').trim();
  if (!raw) return [];

  // 第一步：提取含假名的完整日式引号短语「...」/『...』为锁定 ja 段
  const quoteParts = [];
  const quoteRe = /[「『]([^「」『』]{2,80})[」』]/g;
  let qPos = 0;
  let qm;
  while ((qm = quoteRe.exec(raw)) !== null) {
    if (qm.index > qPos) quoteParts.push({ lockedJa: false, text: raw.slice(qPos, qm.index) });
    const inner = qm[1].trim();
    if (KANA_CHAR_RE.test(inner) && !ZH_QUOTE_BLOCK_RE.test(inner)) {
      quoteParts.push({ lockedJa: true, text: inner });
    } else {
      quoteParts.push({ lockedJa: false, text: inner });
    }
    qPos = qm.index + qm[0].length;
  }
  if (qPos < raw.length) quoteParts.push({ lockedJa: false, text: raw.slice(qPos) });

  // 第二步：把数字/字母/中文日期时间切为强制中文锚点
  const alnumZhRe = /(?:\d{4}年)?\d{1,2}月\d{1,2}日(?:\s*\d{1,2}点(?:\d{1,2}分)?)?|\d{1,2}点(?:\d{1,2}分)?|[A-Za-z0-9]+(?:[._:/+-][A-Za-z0-9]+)*/g;
  const coarseParts = [];
  for (const qp of quoteParts) {
    if (qp.lockedJa) {
      coarseParts.push({ lockedJa: true, forceZh: false, text: qp.text });
      continue;
    }
    alnumZhRe.lastIndex = 0;
    let cPos = 0;
    let cm;
    while ((cm = alnumZhRe.exec(qp.text)) !== null) {
      if (cm.index > cPos) coarseParts.push({ lockedJa: false, forceZh: false, text: qp.text.slice(cPos, cm.index) });
      coarseParts.push({ lockedJa: false, forceZh: true, text: cm[0] });
      cPos = cm.index + cm[0].length;
    }
    if (cPos < qp.text.length) coarseParts.push({ lockedJa: false, forceZh: false, text: qp.text.slice(cPos) });
  }

  // 第三步：精准匹配引号外的日语假名短语
  // 核心语言学规则：
  // - 片假名外来词（ヨドバシ、スカイライナー）绝不向前吞汉字；
  // - 敬语前缀「お/ご」（お疲れ様、おはよう、ご不在）绝不向前吞汉字；
  // - 仅允许已知日语训读/常见起头汉字（明けまして、良いお年を、本年も、来年も、大変お世話、行き、食べ 等）或 1~2 个紧接送假名的非中文边界汉字附着在平假名前！
  const jpKanjiChar = `(?:(?![${ZH_BOUNDARY_CHAR_CLASS}刚才能得朋友递都快件扫看问说发给帮请])[\\u4E00-\\u9FFF々ヶ])`;
  const jpKnownLeadKanji = '(?:明けまして|良い|本年|来年|今年|大変|大変お世話|お世話|お疲れ様|お願い|宜しく|頑張|有難う|申し訳|失礼|大丈夫|本当|気をつけ|行っ|行き|行く|帰っ|帰り|帰る|食べ|飲み|買い|買う|見|待っ|着い|乗っ|降り)';
  const kanaPhraseRe = new RegExp(
    `(?:(?:${jpKnownLeadKanji}|${jpKanjiChar}{1,2}(?=[ぁ-ん](?!お|ご))(?<![${ZH_BOUNDARY_CHAR_CLASS}刚才能得朋友递都快件扫看问说发给帮请]))?[\\u3040-\\u309F](?:[\\u3040-\\u309F\\u30A0-\\u30FFー]|${jpKanjiChar}(?=[\\u3040-\\u309F\\u30A0-\\u30FF々ヶ様駅線]|$))*|[\\u30A0-\\u30FF][\\u30A0-\\u30FF\\u3040-\\u309Fー・]*)`,
    'g'
  );

  const rawSegs = [];
  const emitSubChunk = (sub) => {
    kanaPhraseRe.lastIndex = 0;
    let cur = 0;
    let km;
    while ((km = kanaPhraseRe.exec(sub)) !== null) {
      let sIdx = km.index;
      let jpText = km[0].replace(/^[ー・]+|[・]+$/g, '');
      const leadTrim = km[0].length - km[0].replace(/^[ー・]+/, '').length;
      sIdx += leadTrim;
      // 若短语末尾带出无假名的单个中文句末字，交回中文段
      const tailZh = jpText.match(/^([\s\S]*[\u3040-\u309F\u30A0-\u30FFー])([\u4E00-\u9FFF]{1,2})$/);
      let consumedEnd = km.index + km[0].length;
      if (tailZh && !/(?:駅|線|様|年|日|時|分|人|社|店|所|局|市|県|都|府|区|町|村|中|済|完|了|前|後|内|外|上|下)$/.test(tailZh[2])) {
        jpText = tailZh[1];
        consumedEnd -= tailZh[2].length;
      }
      if (sIdx > cur) rawSegs.push({ lang: 'zh', text: sub.slice(cur, sIdx) });
      if (jpText && KANA_CHAR_RE.test(jpText)) {
        rawSegs.push({ lang: 'ja', text: applyJapaneseReadingDict(jpText).trim() });
      } else if (jpText) {
        rawSegs.push({ lang: 'zh', text: jpText });
      }
      cur = consumedEnd;
    }
    if (cur < sub.length) rawSegs.push({ lang: 'zh', text: sub.slice(cur) });
  };

  const hasJaContext = KANA_CHAR_RE.test(raw) || (JP_STRICT_KANJI_RE.lastIndex = 0, JP_STRICT_KANJI_RE.test(raw));
  const activeKanjiRe = hasJaContext ? JP_UNAMBIGUOUS_KANJI_RE : JP_STRICT_KANJI_RE;

  for (const part of coarseParts) {
    if (part.lockedJa) {
      const jpReadable = applyJapaneseReadingDict(part.text).trim();
      if (hasSpokenContent(jpReadable)) rawSegs.push({ lang: 'ja', text: jpReadable });
      continue;
    }
    if (part.forceZh) {
      rawSegs.push({ lang: 'zh', text: part.text });
      continue;
    }
    const chunk = part.text;
    activeKanjiRe.lastIndex = 0;
    let cursor = 0;
    let m;
    while ((m = activeKanjiRe.exec(chunk)) !== null) {
      if (m.index > cursor) emitSubChunk(chunk.slice(cursor, m.index));
      const jpReadable = applyJapaneseReadingDict(m[0]).trim();
      if (hasSpokenContent(jpReadable)) rawSegs.push({ lang: 'ja', text: jpReadable });
      cursor = m.index + m[0].length;
    }
    if (cursor < chunk.length) emitSubChunk(chunk.slice(cursor));
  }

  // 第四步：平滑桥接 & 彻底清除孤立标点/无声段
  const merged = [];
  for (let i = 0; i < rawSegs.length; i += 1) {
    const seg = rawSegs[i];
    const nextSeg = i + 1 < rawSegs.length ? rawSegs[i + 1] : null;
    const prevIsJa = merged.length > 0 && merged[merged.length - 1].lang === 'ja';
    const nextIsJa = Boolean(nextSeg && nextSeg.lang === 'ja');

    if (seg.lang === 'zh' && prevIsJa && nextIsJa) {
      const mid = seg.text.trim();
      if (/^(?:→|->|➡|⇒)$/.test(mid)) {
        merged[merged.length - 1].text += 'から' + nextSeg.text;
        i += 1;
        continue;
      }
      if (/^[，,、・\s]+$/.test(mid) || mid === '') {
        merged[merged.length - 1].text += '、' + nextSeg.text;
        i += 1;
        continue;
      }
      if (/^的$/.test(mid)) {
        merged[merged.length - 1].text += 'の' + nextSeg.text;
        i += 1;
        continue;
      }
      if (/^(?:和|跟|与)$/.test(mid)) {
        merged[merged.length - 1].text += 'と' + nextSeg.text;
        i += 1;
        continue;
      }
    }

    let cleaned = seg.text
      .replace(/[「」『』]/g, ' ')
      .replace(/(?:→|->|➡|⇒)/g, seg.lang === 'ja' ? 'から' : '到')
      .replace(/\s+/g, ' ')
      .trim();
    cleaned = cleaned.replace(/^[，,。；;：:、・\s]+|[，,；;：:、・\s]+$/g, '').trim();
    if (!hasSpokenContent(cleaned)) continue;

    if (merged.length && merged[merged.length - 1].lang === seg.lang) {
      const prev = merged[merged.length - 1].text;
      const sep = seg.lang === 'ja'
        ? (/[。！？]$/.test(prev) ? '' : '、')
        : (/[A-Za-z0-9]$/.test(prev) || /^[A-Za-z0-9]/.test(cleaned) ? ' ' : '');
      merged[merged.length - 1].text = prev + sep + cleaned;
    } else {
      merged.push({ lang: seg.lang, text: cleaned });
    }
  }

  // 若末尾孤零零挂着一个单字中文语气词（如「哦！」紧跟日语短语之后），避免单独发 1 字给 TTS 抽搐
  if (merged.length > 1) {
    const tail = merged[merged.length - 1];
    if (tail.lang === 'zh' && /^[哦喔吧呀啦呢哈啊嘛][！!。.~～]*$/.test(tail.text)) {
      merged.pop();
    }
  }

  return merged.length ? merged : [{ lang: 'zh', text: raw.replace(/(?:→|->)/g, '到') }];
}

function stripMp3Id3Header(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 10) return buf;
  if (buf[0] === 0x49 && buf[1] === 0x44 && buf[2] === 0x33) {
    const size = ((buf[6] & 0x7f) << 21) | ((buf[7] & 0x7f) << 14) | ((buf[8] & 0x7f) << 7) | (buf[9] & 0x7f);
    const offset = 10 + size;
    if (offset > 10 && offset < buf.length) return buf.subarray(offset);
  }
  return buf;
}

function resolveBreezeRouting(config, speech) {
  const breezeCfg = (config && config.breeze) || {};
  const customModel = text(breezeCfg.modelId);
  const segs = splitBreezeMixedSegments(speech);
  const hasJa = segs.some((s) => s.lang === 'ja');
  const hasZh = segs.some((s) => s.lang === 'zh');
  if (!hasJa) {
    return {
      mode: 'zh',
      languageCode: breezeCfg.languageCode || 'zh',
      modelId: customModel,
    };
  }
  if (!hasZh) {
    return {
      mode: 'ja',
      languageCode: 'ja',
      modelId: customModel || 'breeze-tts-2-multilingual',
    };
  }
  // 中日混排：双语均统一走 breeze-tts-2-multilingual，保证音色、采样率与码率完全一致
  return {
    mode: 'mixed-ja',
    languageCode: '',
    modelId: customModel || 'breeze-tts-2-multilingual',
  };
}

async function synthesizeBreeze(config, speech, emotion) {
  if (!config.breeze.apiKey) {
    throw new Error('BreezeBlue voice is not configured');
  }
  const voiceId = config.breeze.voiceId || DEFAULT_CONFIG.breeze.voiceId;
  const endpoint = String(config.breeze.endpoint || DEFAULT_CONFIG.breeze.endpoint)
    .replace(/\/+$/, '') + '/v1/text-to-speech/' + encodeURIComponent(voiceId);
  const routing = resolveBreezeRouting(config, speech);
  const sendOnce = async (textToSpeak, langCode, modelId) => {
    const body = { text: textToSpeak };
    if (langCode) body.language_code = langCode;
    if (modelId) body.model_id = modelId;
    const vs = {};
    if (config.breeze.speed && config.breeze.speed !== 1) vs.speed = config.breeze.speed;
    if (config.breeze.volume && config.breeze.volume !== 1) vs.volume = config.breeze.volume;
    if (Object.keys(vs).length) body.voice_settings = vs;
    return fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'xi-api-key': config.breeze.apiKey,
        'User-Agent': 'fishpet-cloud-voice',
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(config.timeoutMs),
    });
  };

  // 中日混排：统一 breeze-tts-2-multilingual 分段合成并无缝拼接 MP3（段数 <= 16）
  if (routing.mode === 'mixed-ja') {
    const segs = splitBreezeMixedSegments(speech);
    const hasJaSeg = segs.some((s) => s.lang === 'ja');
    const hasZhSeg = segs.some((s) => s.lang === 'zh');
    if (hasJaSeg && hasZhSeg && segs.length <= 16) {
      const multiModel = routing.modelId || 'breeze-tts-2-multilingual';
      const chunks = [];
      for (let i = 0; i < segs.length; i += 1) {
        if (i > 0) await new Promise((r) => setTimeout(r, 120));
        const seg = segs[i];
        const segLang = seg.lang === 'ja' ? 'ja' : (config.breeze.languageCode || 'zh');
        // 极短日语段末尾补轻量句读停顿防吞音；已带句末标点则保持原样
        const segText = seg.lang === 'ja' && !/[。！？!?、]$/.test(seg.text) && seg.text.length >= 4
          ? (seg.text + '。')
          : seg.text;
        let resp = await sendOnce(segText, segLang, multiModel);
        if (resp.status === 429) {
          await new Promise((r) => setTimeout(r, 600));
          resp = await sendOnce(segText, segLang, multiModel);
        }
        if (!resp.ok) throw new Error('BreezeBlue voice HTTP ' + resp.status);
        const part = await responseAudio(resp, 'mp3');
        const buf = Buffer.isBuffer(part.audio) ? part.audio : Buffer.from(part.audio);
        chunks.push(i === 0 ? buf : stripMp3Id3Header(buf));
      }
      return { audio: Buffer.concat(chunks), mime: 'audio/mpeg', format: 'mp3' };
    }
  }

  const finalText = routing.mode === 'ja' ? applyJapaneseReadingDict(speech) : speech;
  const fallbackModel = routing.mode !== 'zh' ? (routing.modelId || 'breeze-tts-2-multilingual') : routing.modelId;
  let response = await sendOnce(finalText, routing.languageCode, fallbackModel);
  if ((response.status === 400 || response.status === 422) && routing.mode !== 'zh') {
    const fallbackLang = routing.mode === 'ja' ? 'ja' : (config.breeze.languageCode || 'zh');
    response = await sendOnce(finalText, fallbackLang, 'breeze-tts-2-multilingual');
  }
  if (!response.ok) {
    throw new Error('BreezeBlue voice HTTP ' + response.status);
  }
  return responseAudio(response, 'mp3');
}

async function synthesizeOpenAI(config, speech, emotion) {
  if (!config.openai.endpoint || !config.openai.apiKey) {
    throw new Error('OpenAI-compatible voice is not configured');
  }
  const endpoint = httpsEndpoint(
    config.openai.endpoint,
    'OpenAI-compatible voice'
  );
  const headers = {
    ...config.openai.extraHeaders,
    'Content-Type': 'application/json',
    Authorization: 'Bearer ' + config.openai.apiKey,
  };
  const body = {
    model: config.openai.model,
    input: speech,
    voice: config.openai.voice,
    response_format: config.openai.format,
  };
  if (emotion) body.emotion = text(emotion);
  const response = await fetch(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(config.timeoutMs),
  });
  if (!response.ok) {
    throw new Error('OpenAI-compatible voice HTTP ' + response.status);
  }
  return responseAudio(response, config.openai.format);
}

function safeError(error) {
  const message = String((error && (error.code || error.message)) || error || '');
  return message
    .replace(/https?:\/\/[^\s]+/gi, '[cloud endpoint]')
    .replace(/Bearer\s+\S+/gi, 'Bearer [redacted]')
    .slice(0, 180);
}

class VoiceTts {
  constructor(options = {}) {
    this.configFile = options.configFile || '';
    this.env = options.env || process.env;
    this.log = typeof options.log === 'function' ? options.log : () => {};
    this.config = normalizeConfig(
      readJson(this.configFile),
      this.env
    );
    this.cache = new Map();
  }

  reloadConfig() {
    this.config = normalizeConfig(
      readJson(this.configFile),
      this.env
    );
    this.cache.clear();
    return this.config;
  }

  providerConfigured() {
    if (this.config.provider === 'edge') return Boolean(WebSocket);
    if (this.config.provider === 'azure') {
      return Boolean(this.config.azure.endpoint && this.config.azure.apiKey);
    }
    if (this.config.provider === 'breeze') {
      return Boolean(this.config.breeze.apiKey);
    }
    return Boolean(this.config.openai.endpoint && this.config.openai.apiKey);
  }

  providerLabel() {
    if (this.config.provider === 'edge') return '微软云端语音';
    if (this.config.provider === 'azure') return 'Azure 云端语音';
    if (this.config.provider === 'breeze') return 'BreezeBlue 大肥鱼语音';
    return '自定义云端语音';
  }

  activeVoice() {
    if (this.config.provider === 'openai') return this.config.openai.voice;
    if (this.config.provider === 'breeze') return this.config.breeze.voiceId;
    return this.config.voice;
  }

  status(enabled) {
    return {
      enabled: enabled !== false,
      available: this.providerConfigured(),
      cloud: true,
      provider: this.config.provider,
      providerLabel: this.providerLabel(),
      voice: this.activeVoice(),
      configFile: this.configFile,
    };
  }

  cacheGet(key) {
    const result = this.cache.get(key);
    if (!result) return null;
    this.cache.delete(key);
    this.cache.set(key, result);
    return {
      ...result,
      audio: new Uint8Array(result.audio),
    };
  }

  cacheSet(key, result) {
    this.cache.set(key, {
      ...result,
      audio: Buffer.from(result.audio),
    });
    while (this.cache.size > CACHE_LIMIT) {
      const oldest = this.cache.keys().next().value;
      this.cache.delete(oldest);
    }
  }

  async synthesize(value, options = {}) {
    if (options.enabled === false) {
      return { ok: false, reason: 'disabled' };
    }
    const cleaned = cleanSpeechText(value, this.config.maxChars);
    if (!cleaned.speech) {
      return { ok: false, reason: 'empty' };
    }
    const emotion = text(options.emotion).toLowerCase();
    const voiceIdOverride = text(options.voiceIdOverride);
    const speedOverrideNum = Number(options.speedOverride);
    const hasSpeedOverride = Number.isFinite(speedOverrideNum) && speedOverrideNum >= 0.6 && speedOverrideNum <= 2.0;
    const effConfig = (voiceIdOverride || hasSpeedOverride) && this.config.provider === 'breeze'
      ? {
          ...this.config,
          breeze: {
            ...this.config.breeze,
            voiceId: voiceIdOverride || this.config.breeze.voiceId,
            speed: hasSpeedOverride ? speedOverrideNum : this.config.breeze.speed,
          },
        }
      : this.config;
    const effVoice = voiceIdOverride || this.activeVoice();
    const breezeMode = effConfig.provider === 'breeze'
      ? resolveBreezeRouting(effConfig, cleaned.speech).mode
      : '';
    const cacheKey = crypto.createHash('sha256').update(JSON.stringify({
      provider: effConfig.provider,
      voice: effVoice,
      speed: effConfig.breeze ? effConfig.breeze.speed : '',
      volume: effConfig.breeze ? effConfig.breeze.volume : '',
      text: cleaned.speech,
      emotion: effConfig.emotionProsody ? emotion : '',
      rate: effConfig.rate,
      pitch: effConfig.pitch,
      model: effConfig.openai.model,
      breezeMode,
    })).digest('hex');
    const cached = this.cacheGet(cacheKey);
    if (cached) return cached;

    try {
      let result = null;
      if (effConfig.provider === 'edge') {
        result = await synthesizeEdge(effConfig, cleaned.speech, emotion);
      } else if (effConfig.provider === 'azure') {
        result = await synthesizeAzure(effConfig, cleaned.speech, emotion);
      } else if (effConfig.provider === 'breeze') {
        result = await synthesizeBreeze(effConfig, cleaned.speech, emotion);
      } else {
        result = await synthesizeOpenAI(effConfig, cleaned.speech, emotion);
      }
      if (!result || !result.audio || !result.audio.length) {
        throw new Error('cloud voice returned no audio');
      }
      if (result.audio.length > MAX_AUDIO_BYTES) {
        throw new Error('cloud voice returned oversized audio');
      }
      const response = {
        ok: true,
        audio: new Uint8Array(result.audio),
        mime: result.mime || 'audio/mpeg',
        format: result.format || 'mp3',
        provider: effConfig.provider,
        voice: effVoice,
        truncated: cleaned.truncated,
        durationEstimate: Math.max(0.55, cleaned.speech.length / 4.2),
      };
      this.cacheSet(cacheKey, response);
      return response;
    } catch (error) {
      const detail = safeError(error);
      this.log(
        'cloud voice failed provider=' + this.config.provider +
        ' detail=' + detail
      );
      // BreezeBlue 会突发限流或瞬时网关抖动（HTTP 429/502/503/504）：
      // 等一会儿用原音源重试一次，绝不回退到 Edge 语音，若仍失败则安静跳过。
      if (/HTTP (?:429|502|503|504)/.test(detail) && !options._transientRetry) {
        const waitMs = /HTTP 429/.test(detail) ? 1600 : 1200;
        await new Promise((resolve) => setTimeout(resolve, waitMs));
        return this.synthesize(value, { ...options, _transientRetry: true });
      }
      return {
        ok: false,
        reason: 'cloud-unavailable',
        provider: this.config.provider,
      };
    }
  }
}

function createVoiceTts(options) {
  return new VoiceTts(options);
}

module.exports = {
  createVoiceTts,
  cleanSpeechText,
  normalizeConfig,
  resolveBreezeRouting,
  splitBreezeMixedSegments,
  applyJapaneseReadingDict,
  VoiceTts,
};
