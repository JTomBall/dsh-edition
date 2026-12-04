/* ===========================================================================
 * 大肥鱼桌宠（本地 GLM 版）—— 本地情绪引擎
 * ---------------------------------------------------------------------------
 * 使用 GLM 模型在每轮对话后异步判读六轴情绪与 Live2D 表情动作，
 * 持久化到 %APPDATA%\FishPet-GLM\emotion-state.json，
 * 并输出完全兼容 emotion_dashboard.js 与 emotion_visuals.js 的看板快照。
 * =========================================================================== */
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const VALID_FACES = new Set([
  '平静', '微笑', '开心', '生气', '哭', '难过',
  '发晕', '得意', '害羞', '紧张', '发愣',
]);

const VALID_CUES = new Set([
  '低头', '抬头', '点头', '摇头', '歪头左', '歪头右',
  '看左', '看右', '看屏幕', '看鼠标', '闭眼', '眨眼',
  '笑', '害羞', '惊讶', '放松', '凑近', '退开',
  '左重心', '右重心', '前倾', '后仰', '晃身', '裙摆',
]);

const VALID_SIZES = new Set(['小', '中', '大']);
const VALID_PACES = new Set(['慢', '自然', '快']);

const AXIS_DEFS = Object.freeze([
  { key: 'valence', name: '心情', range: [-100, 100], center: 0, baseline: 22, note: '整体开心或低落的程度' },
  { key: 'energy', name: '精力', range: [0, 100], center: null, baseline: 76, note: '精神头与活跃程度' },
  { key: 'arousal', name: '唤醒', range: [0, 100], center: null, baseline: 42, note: '情绪起伏与兴奋程度' },
  { key: 'dominance', name: '底气', range: [-100, 100], center: 0, baseline: 12, note: '面对主人时的从容与主动感' },
  { key: 'clinginess', name: '黏人', range: [0, 100], center: null, baseline: 38, note: '想贴近主人的程度' },
  { key: 'trust', name: '信任', range: [0, 100], center: null, baseline: 68, note: '对主人的安心感与亲近度' },
]);

const MAX_ROUNDS = 40;
const MAX_POINTS = 400;
const RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const CIRCUIT_FAILURE_LIMIT = 5;
const CIRCUIT_COOLDOWN_MS = 5 * 60 * 1000;

function clamp(value, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return min;
  return Math.max(min, Math.min(max, n));
}

function round1(value) {
  return Math.round(Number(value || 0) * 10) / 10;
}

function todayKey(ms = Date.now()) {
  const d = new Date(ms);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function axisLabel(key, value) {
  const v = Number(value) || 0;
  switch (key) {
    case 'valence':
      if (v >= 55) return '超开心';
      if (v >= 20) return '心情不错';
      if (v > -15) return '平平稳稳';
      if (v > -45) return '有点低落';
      return '很委屈';
    case 'energy':
      if (v >= 80) return '元气满满';
      if (v >= 50) return '精神还行';
      if (v >= 25) return '有点犯困';
      return '快没电了';
    case 'arousal':
      if (v >= 72) return '很激动';
      if (v >= 45) return '挺活跃';
      if (v >= 22) return '安安静静';
      return '放空中';
    case 'dominance':
      if (v >= 45) return '很笃定';
      if (v >= 10) return '挺从容';
      if (v > -20) return '随和';
      return '有点小怂';
    case 'clinginess':
      if (v >= 75) return '超想黏着';
      if (v >= 45) return '有点想贴贴';
      if (v >= 20) return '保持陪伴';
      return '独立待机';
    case 'trust':
      if (v >= 80) return '特别安心';
      if (v >= 55) return '很信任';
      if (v >= 30) return '慢慢熟络';
      return '小心翼翼';
    default:
      return '平稳';
  }
}

function spiritLabel(energy) {
  const v = Number(energy) || 0;
  if (v >= 80) return '精神饱满';
  if (v >= 55) return '状态不错';
  if (v >= 30) return '有点累了';
  if (v >= 12) return '困困的';
  return '快睡着了';
}

function formatDisplayValue(def, value) {
  const rounded = round1(value);
  if (def.center != null) {
    return (rounded > 0 ? '+' : '') + rounded.toFixed(1);
  }
  return rounded.toFixed(1);
}

function defaultAxes() {
  const out = {};
  for (const def of AXIS_DEFS) out[def.key] = def.baseline;
  return out;
}

function defaultState() {
  const now = Date.now();
  return {
    schemaVersion: 'glm-1',
    updatedAt: now,
    totalTurns: 0,
    axes: defaultAxes(),
    feelings: ['放松', '乖巧'],
    lastFace: '微笑',
    lastRound: null,
    rounds: [],
    points: [{ at: now, axes: defaultAxes() }],
    usage: {
      judged: 0,
      failed: 0,
      degraded: 0,
      lastJudgeAt: 0,
      totalTokens: 0,
      reportedRounds: 0,
    },
    budget: {
      day: todayKey(now),
      calls: 0,
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      reportedRounds: 0,
      consecutiveFailures: 0,
      circuitOpenUntil: 0,
    },
  };
}

function extractJsonObject(text) {
  const raw = String(text || '').trim();
  if (!raw) return null;
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : raw;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(candidate.slice(start, end + 1));
  } catch {
    return null;
  }
}

function buildJudgePrompt(userText, replyText, axes) {
  const axisLine = AXIS_DEFS.map((d) => `${d.key}=${round1(axes[d.key])}`).join(', ');
  return [
    '你是「大肥鱼（小肥鱼）」的本地情绪判读器。请根据刚刚这一轮对话，判断她的情绪变化与 Live2D 表情动作。',
    '只输出一个合法 JSON 对象，不要输出任何额外解释或 markdown 标记。',
    `当前六轴：${axisLine}`,
    `主人说：${String(userText || '').slice(0, 300)}`,
    `大肥鱼回：${String(replyText || '').slice(0, 300)}`,
    'JSON 字段规范：',
    '- feelings: 1~3个简短中文情绪词数组（如 ["开心","有点害羞"]）',
    '- face: 必须从 ["平静","微笑","开心","生气","哭","难过","发晕","得意","害羞","紧张","发愣"] 选一个',
    '- cues: 0~2个动作数组，每项 {"do":动作名,"at":0到1小数,"size":"小|中|大","pace":"慢|自然|快"}，动作名仅限 ["低头","抬头","点头","摇头","歪头左","歪头右","看左","看右","看屏幕","看鼠标","闭眼","眨眼","笑","害羞","惊讶","放松","凑近","退开","左重心","右重心","前倾","后仰","晃身","裙摆"]',
    '- read: 一句话（<=30字）她怎么理解主人这句',
    '- monologue: 一句话（<=36字）她的简短内心独白',
    '- action: 简短动作/神态描述（<=16字）',
    '- delta: 对象，含 valence/energy/arousal/dominance/clinginess/trust 六个数字，每项范围 -12 到 12（日常闲聊通常在 -4 到 +6）',
    '- summary: 简短情绪总结（<=14字）',
  ].join('\n');
}

class GlmEmotionEngine {
  constructor(options = {}) {
    this.stateFile = options.stateFile || path.join(process.env.APPDATA || '', 'FishPet-GLM', 'emotion-state.json');
    this.getGlmConfig = typeof options.getGlmConfig === 'function' ? options.getGlmConfig : () => null;
    this.log = typeof options.log === 'function' ? options.log : () => {};
    this.sessionStats = { judged: 0, failed: 0, duplicate: 0, retried: 0 };
    this.inFlight = false;
    this.state = this.load();
  }

  load() {
    const base = defaultState();
    try {
      if (!fs.existsSync(this.stateFile)) return base;
      const raw = fs.readFileSync(this.stateFile, 'utf8').replace(/^\uFEFF/, '');
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return base;
      const axes = defaultAxes();
      if (parsed.axes && typeof parsed.axes === 'object') {
        for (const def of AXIS_DEFS) {
          if (Number.isFinite(Number(parsed.axes[def.key]))) {
            axes[def.key] = clamp(parsed.axes[def.key], def.range[0], def.range[1]);
          }
        }
      }
      return {
        ...base,
        ...parsed,
        axes,
        feelings: Array.isArray(parsed.feelings) && parsed.feelings.length ? parsed.feelings.slice(0, 4) : base.feelings,
        rounds: Array.isArray(parsed.rounds) ? parsed.rounds.slice(0, MAX_ROUNDS) : [],
        points: Array.isArray(parsed.points) && parsed.points.length ? parsed.points.slice(-MAX_POINTS) : base.points,
        usage: { ...base.usage, ...(parsed.usage || {}) },
        budget: { ...base.budget, ...(parsed.budget || {}) },
      };
    } catch (error) {
      this.log('glm emotion load failed: ' + ((error && error.message) || 'unknown'));
      return base;
    }
  }

  save() {
    try {
      fs.mkdirSync(path.dirname(this.stateFile), { recursive: true });
      const tmp = this.stateFile + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2), 'utf8');
      fs.renameSync(tmp, this.stateFile);
    } catch (error) {
      this.log('glm emotion save failed: ' + ((error && error.message) || 'unknown'));
    }
  }

  rollBudgetDay(now = Date.now()) {
    const key = todayKey(now);
    if (this.state.budget.day !== key) {
      this.state.budget = {
        day: key,
        calls: 0,
        inputTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        reportedRounds: 0,
        consecutiveFailures: 0,
        circuitOpenUntil: 0,
      };
    }
  }

  applyDecay(now = Date.now()) {
    const elapsedMs = Math.max(0, now - (Number(this.state.updatedAt) || now));
    if (elapsedMs < 60_000) return;
    const hours = elapsedMs / 3_600_000;
    const factor = Math.min(0.65, 1 - Math.exp(-hours / 6));
    let changed = false;
    for (const def of AXIS_DEFS) {
      const current = Number(this.state.axes[def.key]);
      if (!Number.isFinite(current)) continue;
      const next = round1(clamp(current + (def.baseline - current) * factor, def.range[0], def.range[1]));
      if (Math.abs(next - current) >= 0.1) {
        this.state.axes[def.key] = next;
        changed = true;
      }
    }
    if (changed) this.state.updatedAt = now;
  }

  async judgeTurn({ turn, userText, replyText, replyUsage, onEmotionEvent }) {
    const cfg = this.getGlmConfig();
    if (!cfg || !cfg.apiKey) return null;
    const now = Date.now();
    this.rollBudgetDay(now);
    if (this.state.budget.circuitOpenUntil > now) {
      this.log('glm emotion judge skipped (circuit open)');
      return null;
    }

    this.applyDecay(now);
    const axesBefore = { ...this.state.axes };
    const url = String(cfg.endpoint || 'https://open.bigmodel.cn/api/paas/v4/chat/completions');
    const primaryModel = String(cfg.emotionModel || cfg.model || 'glm-4.5-flash');
    const modelChain = [];
    for (const m of [primaryModel, 'glm-4-flash-250414', 'glm-4-flash']) {
      if (m && !modelChain.includes(m)) modelChain.push(m);
    }
    const prompt = buildJudgePrompt(userText, replyText, axesBefore);
    this.inFlight = true;

    try {
      let response = null;
      let model = modelChain[0];
      for (let i = 0; i < modelChain.length; i += 1) {
        model = modelChain[i];
        const reqBody = JSON.stringify({
          model,
          messages: [{ role: 'user', content: prompt }],
          stream: false,
          temperature: 0.3,
          max_tokens: 320,
          ...(model.includes('glm-4.5') ? { thinking: { type: 'disabled' } } : {}),
        });
        response = await fetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer ' + cfg.apiKey,
          },
          body: reqBody,
          signal: AbortSignal.timeout(30_000),
        });
        if (response.ok) break;
        if ((response.status === 429 || response.status === 503) && i < modelChain.length - 1) {
          this.log(`glm emotion ${model} hit HTTP ${response.status}, trying ${modelChain[i + 1]}`);
          continue;
        }
        throw new Error('GLM emotion HTTP ' + response.status);
      }
      if (!response || !response.ok) throw new Error('GLM emotion HTTP ' + (response ? response.status : 0));
      const data = await response.json();
      const content = data?.choices?.[0]?.message?.content || '';
      const parsed = extractJsonObject(content);
      if (!parsed || typeof parsed !== 'object') {
        throw new Error('glm-emotion-bad-json');
      }

      const rawUsage = data?.usage || {};
      const inputTokens = Number(rawUsage.prompt_tokens) || 0;
      const outputTokens = Number(rawUsage.completion_tokens) || 0;
      const totalTokens = Number(rawUsage.total_tokens) || (inputTokens + outputTokens);

      const rawDelta = parsed.delta && typeof parsed.delta === 'object' ? parsed.delta : {};
      const proposedDelta = {};
      const appliedDelta = {};
      const axesAfter = {};

      for (const def of AXIS_DEFS) {
        const dRaw = Number(rawDelta[def.key] ?? (def.key === 'clinginess' ? rawDelta.clingy : 0));
        const dClamped = Number.isFinite(dRaw) ? round1(clamp(dRaw, -15, 15)) : 0;
        proposedDelta[def.key === 'clinginess' ? 'clingy' : def.key] = dClamped;
        const nextVal = round1(clamp((Number(axesBefore[def.key]) || def.baseline) + dClamped, def.range[0], def.range[1]));
        axesAfter[def.key] = nextVal;
        appliedDelta[def.key] = round1(nextVal - (Number(axesBefore[def.key]) || def.baseline));
      }

      const feelings = Array.isArray(parsed.feelings)
        ? parsed.feelings.map((w) => String(w || '').trim()).filter(Boolean).slice(0, 4)
        : [];
      const face = VALID_FACES.has(String(parsed.face || '').trim())
        ? String(parsed.face).trim()
        : (axesAfter.valence >= 40 ? '开心' : axesAfter.valence >= 10 ? '微笑' : axesAfter.valence <= -20 ? '难过' : '平静');

      const cues = [];
      if (Array.isArray(parsed.cues)) {
        for (const item of parsed.cues.slice(0, 3)) {
          if (!item || typeof item !== 'object') continue;
          const action = String(item.do || '').trim();
          if (!VALID_CUES.has(action)) continue;
          cues.push({
            at: round1(clamp(Number(item.at) || 0.2, 0, 1)),
            do: action,
            size: VALID_SIZES.has(String(item.size || '')) ? String(item.size) : '中',
            pace: VALID_PACES.has(String(item.pace || '')) ? String(item.pace) : '自然',
          });
        }
      }

      const doneAt = Date.now();
      const eventId = 'glm-emo-' + doneAt.toString(36) + '-' + String(turn || 0);
      const summary = String(parsed.summary || feelings[0] || face).trim().slice(0, 24);
      const roundRecord = {
        id: eventId,
        turn: Number(turn) || (this.state.totalTurns + 1),
        at: doneAt,
        status: 'ok',
        attempts: 1,
        user: String(userText || '').slice(0, 400),
        reply: {
          text: String(replyText || '').slice(0, 600),
          at: doneAt,
          source: 'glm-direct',
        },
        read: { text: String(parsed.read || '').trim().slice(0, 120) },
        monologue: { text: String(parsed.monologue || '').trim().slice(0, 160) },
        feeling: {
          words: feelings.length ? feelings : [face],
          carry: '变了',
        },
        action: {
          final: String(parsed.action || face).trim().slice(0, 40),
          reason: summary,
          changed: false,
        },
        delta: appliedDelta,
        axesBefore,
        axesAfter,
        calculation: {
          proposedDelta,
          before: { ...axesBefore, clingy: axesBefore.clinginess },
          after: { ...axesAfter, clingy: axesAfter.clinginess },
        },
        usage: { calls: 1, inputTokens, outputTokens, totalTokens },
        modelCosts: {
          judge: { status: 'estimated', cost: 0, symbol: '¥', usage: { inputTokens, outputTokens, totalTokens }, reason: model },
          reply: {
            status: replyUsage && replyUsage.totalTokens ? 'estimated' : 'unavailable',
            cost: 0,
            symbol: '¥',
            usage: replyUsage || {},
            reason: String(cfg.model || 'glm-4.5-flash'),
          },
          totalCny: 0,
          symbol: '¥',
        },
      };

      this.state.axes = axesAfter;
      this.state.feelings = feelings.length ? feelings : [face];
      this.state.lastFace = face;
      this.state.totalTurns = (Number(this.state.totalTurns) || 0) + 1;
      this.state.updatedAt = doneAt;
      this.state.lastRound = roundRecord;
      this.state.rounds.unshift(roundRecord);
      if (this.state.rounds.length > MAX_ROUNDS) this.state.rounds.length = MAX_ROUNDS;

      this.state.points.push({ at: doneAt, axes: { ...axesAfter } });
      const cutoff = doneAt - RETENTION_MS;
      this.state.points = this.state.points.filter((p) => Number(p.at) >= cutoff).slice(-MAX_POINTS);

      this.state.usage.judged += 1;
      this.state.usage.lastJudgeAt = doneAt;
      this.state.usage.totalTokens += totalTokens;
      this.state.usage.reportedRounds += 1;

      this.state.budget.calls += 1;
      this.state.budget.inputTokens += inputTokens;
      this.state.budget.outputTokens += outputTokens;
      this.state.budget.totalTokens += totalTokens;
      this.state.budget.reportedRounds += 1;
      this.state.budget.consecutiveFailures = 0;
      this.state.budget.circuitOpenUntil = 0;
      this.sessionStats.judged += 1;

      this.save();
      this.log(`glm emotion judged face=${face} feelings=${this.state.feelings.join('/')} tok=${totalTokens}`);

      const emotionEvent = {
        kind: 'emotion',
        channel: 'chat',
        eventId,
        sessionId: 'glm-local',
        turn: roundRecord.turn,
        at: doneAt,
        seq: eventId,
        face,
        live2d: cues,
        summary,
      };
      if (typeof onEmotionEvent === 'function') {
        try { onEmotionEvent(emotionEvent); } catch {}
      }
      return emotionEvent;
    } catch (error) {
      const errMsg = (error && error.message) || 'emotion-judge-failed';
      this.state.usage.failed += 1;
      this.sessionStats.failed += 1;
      this.state.budget.consecutiveFailures += 1;
      if (this.state.budget.consecutiveFailures >= CIRCUIT_FAILURE_LIMIT) {
        this.state.budget.circuitOpenUntil = Date.now() + CIRCUIT_COOLDOWN_MS;
      }
      this.save();
      this.log('glm emotion judge failed: ' + errMsg);
      return null;
    } finally {
      this.inFlight = false;
    }
  }

  promptSummary() {
    this.applyDecay(Date.now());
    const feelings = (Array.isArray(this.state.feelings) && this.state.feelings.length)
      ? this.state.feelings.join('、')
      : (this.state.lastFace || '平静');
    const a = this.state.axes || defaultAxes();
    const energy = Math.round(clamp(a.energy, 0, 100));
    const valence = round1(clamp(a.valence, -100, 100));
    const valenceSign = valence > 0 ? '+' + valence : String(valence);
    return `情绪词：${feelings}（心情 ${valenceSign}「${axisLabel('valence', valence)}」，精力 ${energy}/100「${spiritLabel(energy)}」，黏人 ${Math.round(clamp(a.clinginess, 0, 100))}，信任 ${Math.round(clamp(a.trust, 0, 100))}）`;
  }

  dashboardSnapshot(activityInfo = null) {
    const now = Date.now();
    this.rollBudgetDay(now);
    this.applyDecay(now);
    const cfg = this.getGlmConfig() || {};
    const axes = AXIS_DEFS.map((def) => {
      const val = round1(clamp(this.state.axes[def.key], def.range[0], def.range[1]));
      return {
        key: def.key,
        name: def.name,
        range: def.range,
        center: def.center,
        value: val,
        displayValue: formatDisplayValue(def, val),
        label: axisLabel(def.key, val),
        note: def.note,
      };
    });

    const energy = round1(clamp(this.state.axes.energy, 0, 100));
    const actKind = activityInfo && activityInfo.state === 'away'
      ? 'away'
      : energy <= 8
        ? 'sleeping'
        : 'chat';
    const actLabel = actKind === 'away'
      ? '等你回来'
      : actKind === 'sleeping'
        ? '困困的想打盹'
        : this.state.totalTurns > 0
          ? '正在陪你聊天'
          : '等你开口';

    const rounds = this.state.rounds || [];
    const points = this.state.points || [];
    const earliestAt = points.length ? points[0].at : 0;
    const latestAt = points.length ? points[points.length - 1].at : 0;
    const budget = this.state.budget;
    const circuitOpen = Boolean(budget.circuitOpenUntil && budget.circuitOpenUntil > now);

    return {
      ok: true,
      value: {
        generatedAt: now,
        her: {
          totalTurns: Number(this.state.totalTurns) || 0,
        },
        activity: {
          kind: actKind,
          label: actLabel,
          ageSeconds: this.state.updatedAt ? Math.max(0, Math.round((now - this.state.updatedAt) / 1000)) : 0,
        },
        now: {
          feelings: this.state.feelings || [],
          emo: (this.state.feelings && this.state.feelings[0]) || this.state.lastFace || '平静',
          extreme: { items: [] },
          spirit: {
            value: energy,
            label: spiritLabel(energy),
            note: '随聊天互动与时间自然波动',
          },
        },
        axes,
        currentRound: this.state.lastRound || (rounds[0] || {}),
        rounds,
        history: {
          status: {
            available: true,
            records: rounds.length,
            earliestAt,
            latestAt,
            retentionDays: 7,
            lastError: '',
          },
          points,
        },
        episodes: { openCount: 0, open: [], good: [] },
        inner: { gaps: [], scars: [], coreMemory: [] },
        background: {
          lastPassAt: Math.floor(now / 1000),
          localActivity: {
            text: activityInfo && activityInfo.summary ? String(activityInfo.summary) : '乖乖待在桌面上陪着你',
            kind: actKind,
            level: 1,
            startedAt: Math.floor((this.state.updatedAt || now) / 1000),
            seenAt: Math.floor(now / 1000),
          },
        },
        runtime: {
          ready: true,
          readonly: false,
          lastUpdatedAt: this.state.updatedAt || now,
          dataDirName: 'FishPet-GLM',
          schemaVersion: 'glm-1',
          llm: {
            available: Boolean(cfg.apiKey),
            provider: 'GLM (智谱开放平台)',
            model: String(cfg.emotionModel || cfg.model || 'glm-4.5-flash'),
            route: 'glm-direct',
            reason: cfg.apiKey ? '' : '未配置 API Key',
          },
          background: {
            started: true,
            busy: this.inFlight,
            intervalMs: 60_000,
          },
          budget: {
            day: budget.day,
            calls: budget.calls,
            inputTokens: budget.inputTokens,
            outputTokens: budget.outputTokens,
            totalTokens: budget.totalTokens,
            consecutiveFailures: budget.consecutiveFailures,
            circuitOpen,
            circuitOpenUntil: circuitOpen ? budget.circuitOpenUntil : 0,
            warnings: [],
            limits: {
              dailyCallLimit: 0,
              dailyTokenLimit: 0,
              consecutiveFailureLimit: CIRCUIT_FAILURE_LIMIT,
              circuitCooldownMs: CIRCUIT_COOLDOWN_MS,
            },
          },
          usage: { ...this.state.usage },
          stats: { ...this.sessionStats },
          observedUsage: {
            reportedRounds: this.state.usage.reportedRounds || 0,
            totalTokens: this.state.usage.totalTokens || 0,
            cacheHitRate: null,
            today: {
              reportedRounds: budget.reportedRounds || 0,
              calls: budget.calls || 0,
              inputTokens: budget.inputTokens || 0,
              outputTokens: budget.outputTokens || 0,
              totalTokens: budget.totalTokens || 0,
              cacheHitRate: null,
            },
          },
          limitations: [
            '本情绪看板由本地 GLM 模型直连判读，不依赖 DSH 桥接。',
            '每轮聊天后异步做一次轻量六轴判读，并同步驱动 Live2D 表情与动作。',
          ],
        },
      },
    };
  }
}

module.exports = {
  GlmEmotionEngine,
  AXIS_DEFS,
  VALID_FACES,
  VALID_CUES,
};
