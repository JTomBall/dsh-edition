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
    voiceId: 'voc_8yud7hz7c9q2',
    languageCode: 'zh',
    modelId: '',
    speed: 1.2,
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
    .replace(/<[｜|\s]+DSML[｜|\s]+calls>[\s\S]*?<\/[｜|\s]+DSML[｜|\s]+calls>/gi, ' ')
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

async function synthesizeBreeze(config, speech, emotion) {
  if (!config.breeze.apiKey) {
    throw new Error('BreezeBlue voice is not configured');
  }
  const voiceId = config.breeze.voiceId || DEFAULT_CONFIG.breeze.voiceId;
  const endpoint = String(config.breeze.endpoint || DEFAULT_CONFIG.breeze.endpoint)
    .replace(/\/+$/, '') + '/v1/text-to-speech/' + encodeURIComponent(voiceId);
  const body = { text: speech };
  if (config.breeze.languageCode) body.language_code = config.breeze.languageCode;
  if (config.breeze.modelId) body.model_id = config.breeze.modelId;
  if (config.breeze.speed && config.breeze.speed !== 1) {
    body.voice_settings = { speed: config.breeze.speed };
  }
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'xi-api-key': config.breeze.apiKey,
      'User-Agent': 'fishpet-cloud-voice',
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(config.timeoutMs),
  });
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
    this.log = typeof options.log === 'function' ? options.log : () => {};
    this.config = normalizeConfig(
      readJson(this.configFile),
      options.env || process.env
    );
    this.cache = new Map();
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
    const cacheKey = crypto.createHash('sha256').update(JSON.stringify({
      provider: this.config.provider,
      voice: this.activeVoice(),
      text: cleaned.speech,
      emotion: this.config.emotionProsody ? emotion : '',
      rate: this.config.rate,
      pitch: this.config.pitch,
      model: this.config.openai.model,
    })).digest('hex');
    const cached = this.cacheGet(cacheKey);
    if (cached) return cached;

    try {
      let result = null;
      if (this.config.provider === 'edge') {
        result = await synthesizeEdge(this.config, cleaned.speech, emotion);
      } else if (this.config.provider === 'azure') {
        result = await synthesizeAzure(this.config, cleaned.speech, emotion);
      } else if (this.config.provider === 'breeze') {
        result = await synthesizeBreeze(this.config, cleaned.speech, emotion);
      } else {
        result = await synthesizeOpenAI(this.config, cleaned.speech, emotion);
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
        provider: this.config.provider,
        voice: this.activeVoice(),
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
  VoiceTts,
};
