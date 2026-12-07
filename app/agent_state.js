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
// 桌宠侧的 Agent 状态机：纯函数、零依赖，可被 node 直接 require 跑单测。
// 契约见 INTERFACE.md §4（状态与播报）与 §8（P1 轨迹 stages + 一次性动作脉冲 pulse）。
'use strict';

const PHASES = Object.freeze([
  'offline',
  'unbound',
  'idle',
  'thinking',
  'streaming',
  'tool',
  'waiting_approval',
  'completed',
  'error',
]);

// 轨迹最多保留 4 段（INTERFACE.md §8.2）
const STAGE_MAX = 4;

// 工具名最长 16 字符（§8.4）
const TOOL_NAME_MAX = 16;

// 相位 → 轨迹段 kind；没有对应轨迹的相位（offline/unbound）返回 null。
const PHASE_STAGE = Object.freeze({
  thinking: 'thinking',
  streaming: 'streaming',
  tool: 'tool',
  waiting_approval: 'approval',
  completed: 'completed',
  error: 'error',
  idle: 'idle',
});

// 轨迹段文案；工具段单独拼工具名。
const STAGE_TEXT = Object.freeze({
  thinking: '思考',
  streaming: '回复',
  approval: '等待审批',
  completed: '完成',
  error: '出错',
  idle: '待机',
});

// 相位 → 一次性表演 id（§8.3）。streaming 不产生脉冲，idle 也不在表内。
const PULSE_PICKS = Object.freeze({
  thinking: 'tilt',
  tool: 'glance',
  waiting_approval: 'lean',
  completed: 'nod',
  error: 'recoil',
});

// 「忙」的相位：从这些相位回到 thinking 属于同一轮里的往返，不再给歪头，
// 否则工具来回调用会变成 歪头→看侧边→歪头→看侧边 的抽搐。
const BUSY_PHASES = Object.freeze(['tool', 'waiting_approval', 'thinking', 'streaming']);

function createAgentState() {
  return {
    phase: 'offline',
    turn: 0,
    tool: null,
    approval: null,
    lastSeq: 0,
    seen: new Set(),
    notified: new Set(),
    binding: null,
    sessionId: '',
    connected: false,
    stages: [],
    pulseKey: '',
    pulseCount: 0,
  };
}

function isObject(value) {
  return Boolean(value) && typeof value === 'object';
}

function normalizePhase(value) {
  return PHASES.indexOf(value) >= 0 ? value : null;
}

function normalizeTurn(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.floor(n);
}

function shortDetail(value) {
  const text = typeof value === 'string' ? value : '';
  return text.length > 200 ? text.slice(0, 200) : text;
}

// 工具名裁剪（§8.4）：只留最后一段 → 只保留 [A-Za-z0-9_.-] → 16 字符封顶。
// 路径、命令、参数一律不带进轨迹；空值给空串，由界面显示「工具」。
function sanitizeToolName(value) {
  if (typeof value !== 'string') return '';
  const raw = value.trim();
  if (!raw) return '';
  const segments = raw.split(/[\\/]+/).filter((segment) => segment.length > 0);
  let name = segments.length ? segments[segments.length - 1] : '';
  // 命令串按空白截到第一个词：'rm -rf /' 只会留下 'rm'，参数不外泄。
  name = (name.split(/\s+/)[0] || '').replace(/[^A-Za-z0-9_.-]/g, '');
  return name.slice(0, TOOL_NAME_MAX);
}

// 轨迹段 kind 是否属于该相位；渲染层只做映射，不另建相位机。
function phaseStage(phase) {
  const key = String(phase == null ? '' : phase);
  return Object.prototype.hasOwnProperty.call(PHASE_STAGE, key) ? PHASE_STAGE[key] : null;
}

function cloneState(state) {
  return {
    ...state,
    seen: new Set(state.seen),
    notified: new Set(state.notified),
    stages: Array.isArray(state.stages) ? state.stages.slice() : [],
  };
}

function pushNotify(state, effects, notifyKind, key, turn, detail, id) {
  if (!key || state.notified.has(key)) return;
  state.notified.add(key);
  const effect = { kind: 'notify', notifyKind, key, turn: Number(turn) || 0 };
  const text = shortDetail(detail);
  if (text) effect.detail = text;
  if (id) effect.id = String(id);
  effects.push(effect);
}

// 压一段轨迹：同 kind 连续不重复；工具段再按 name 区分（同名连续只压一次）。
// label 只在同一 kind 有两种文案时用得到（idle：待机 / 已停止）。
function pushStage(state, kind, turn, name, label) {
  if (!kind) return;
  const stages = Array.isArray(state.stages) ? state.stages : (state.stages = []);
  const safeName = kind === 'tool' ? sanitizeToolName(name) : '';
  const text = kind === 'tool'
    ? ('工具' + (safeName ? ' ' + safeName : ''))
    : (label || STAGE_TEXT[kind] || '');
  if (!text) return;
  const last = stages[stages.length - 1];
  if (
    last && last.kind === kind && last.text === text &&
    (kind !== 'tool' || (last.name || '') === safeName)
  ) {
    return;
  }
  const stage = { kind, text, turn: Number(turn) || 0 };
  if (safeName) stage.name = safeName;
  stages.push(stage);
  if (stages.length > STAGE_MAX) stages.splice(0, stages.length - STAGE_MAX);
}

function sessionOf(state, message) {
  return String((message && message.sessionId) || state.sessionId || '');
}

function turnOf(state, data) {
  const direct = normalizeTurn(state.turn);
  if (isObject(data)) {
    const fromData = normalizeTurn(data.turn);
    if (fromData != null) return fromData;
  }
  return direct == null ? 0 : direct;
}

function reasonKind(reason) {
  const raw = isObject(reason)
    ? (reason.kind ?? reason.status ?? reason.type ?? reason.reason)
    : reason;
  const value = String(raw || '').trim().toLowerCase();
  if (value === 'max_tokens') return 'max-tokens';
  return value;
}

// delta 的正文/推理分流：IPC 帧用 stream，SSE 原文用 kind；都没有按正文处理（与渲染层一致）。
function deltaStreamOf(message) {
  const raw = String(
    (message && (message.stream || message.deltaKind || message.streamKind)) || ''
  ).trim().toLowerCase();
  return raw === 'reasoning' ? 'reasoning' : 'text';
}

// 相位真的变化时产生一次性动作脉冲（§8.3）；snapshot 与 notify 一律不产生。
function applyPulse(base, next, effects, message) {
  const kind = message && message.kind;
  if (kind === 'snapshot' || kind === 'notify') return;
  if (base.phase === next.phase) return;
  const pick = PULSE_PICKS[next.phase] || '';
  if (!pick) return;
  // thinking 的歪头只代表「这一轮开始了」：工具结束、审批结束、回复中断回到思考都不再歪头。
  if (next.phase === 'thinking' && BUSY_PHASES.indexOf(base.phase) >= 0) return;
  next.pulseCount = Math.max(0, Math.floor(Number(next.pulseCount) || 0)) + 1;
  const key = String(next.sessionId || '') + ':' + (Number(next.turn) || 0) +
    ':' + next.phase + ':' + next.pulseCount;
  next.pulseKey = key;
  effects.push({ kind: 'pulse', phase: next.phase, key, pick });
}

function reduceAgentState(state, message) {
  const base = isObject(state) ? state : createAgentState();
  const result = reduceMessage(base, message);
  applyPulse(base, result.state, result.effects, message);
  return result;
}

function reduceMessage(state, message) {
  const next = cloneState(state);
  const effects = [];

  if (!isObject(message)) return { state: next, effects };

  switch (message.kind) {
    case 'connection': {
      const connected = message.connected === true;
      next.connected = connected;
      if (!connected) {
        next.phase = 'offline';
        next.tool = null;
        next.approval = null;
        return { state: next, effects };
      }
      if (next.approval) next.phase = 'waiting_approval';
      else next.phase = next.binding ? 'idle' : 'unbound';
      return { state: next, effects };
    }

    case 'snapshot': {
      // 基线：只对齐状态，不播报任何历史完成/失败/审批。
      next.connected = true;
      next.binding = isObject(message.binding) ? message.binding : null;
      next.sessionId = String(
        (next.binding && next.binding.sessionId) || message.sessionId || next.sessionId || ''
      );
      const cursor = normalizeTurn(message.cursor);
      if (cursor != null && cursor > next.lastSeq) next.lastSeq = cursor;
      const snapshotTurn = normalizeTurn(
        isObject(message.turn) ? message.turn.turn : message.turn
      );
      if (snapshotTurn != null) next.turn = snapshotTurn;
      next.approval = isObject(message.approval)
        ? {
            id: String(message.approval.id || ''),
            toolName: String(message.approval.toolName || ''),
          }
        : null;
      const phase = normalizePhase(message.phase);
      if (phase) next.phase = phase;
      else if (next.approval) next.phase = 'waiting_approval';
      else if (!next.binding) next.phase = 'unbound';
      else next.phase = 'idle';
      // 轨迹只留「当前在做什么」一项，不回填历史（§8.2）。
      next.stages = [];
      const baseline = phaseStage(next.phase);
      if (baseline) pushStage(next, baseline, next.turn);
      return { state: next, effects };
    }

    case 'state': {
      const phase = normalizePhase(message.phase);
      if (phase) next.phase = phase;
      const turn = normalizeTurn(message.turn);
      if (turn != null) next.turn = turn;
      next.tool = message.tool || null;
      return { state: next, effects };
    }

    case 'delta': {
      next.phase = 'streaming';
      // 只记正文分片；推理分片不上轨迹，且同 kind 连续不重复压。
      if (deltaStreamOf(message) === 'text') pushStage(next, 'streaming', next.turn);
      return { state: next, effects };
    }

    case 'delta-end': {
      // committed / abandoned 都只结束临时流，phase 由持久事件决定。
      return { state: next, effects };
    }

    case 'notify': {
      // 插件自己也会发 notify；记下 key，避免本地再算一次重复播报。轨迹不动。
      const key = String(message.key || '');
      if (key) next.notified.add(key);
      return { state: next, effects };
    }

    case 'event': {
      return reduceEvent(next, effects, message);
    }

    default:
      return { state: next, effects };
  }
}

function reduceEvent(next, effects, message) {
  const type = String(message.type || '');
  const data = isObject(message.data) ? message.data : {};
  const sessionId = sessionOf(next, message);
  if (!next.sessionId && sessionId) next.sessionId = sessionId;

  const seq = normalizeTurn(message.seq != null ? message.seq : data.seq);
  if (seq != null && seq > 0) {
    const dedupeKey = sessionId + ':' + seq;
    if (next.seen.has(dedupeKey)) {
      return { state: next, effects };
    }
    next.seen.add(dedupeKey);
    // snapshot 的 cursor 是基线：早于基线的事件只进 seen，不再驱动状态或播报。
    if (seq <= next.lastSeq) {
      return { state: next, effects };
    }
    next.lastSeq = seq;
  }

  const turn = turnOf(next, data);

  switch (type) {
    case 'turn/start': {
      next.turn = turn;
      next.phase = 'thinking';
      next.tool = null;
      next.approval = null;
      // 新一轮重置轨迹：先清空再压「思考」。
      next.stages = [];
      pushStage(next, 'thinking', turn);
      return { state: next, effects };
    }
    case 'tool/call':
    case 'tool/start': {
      next.turn = turn;
      next.phase = 'tool';
      const name = String(data.name || data.toolName || '');
      const callId = String(data.callId || '');
      next.tool = name || callId ? { name, callId } : next.tool;
      // 轨迹里只放裁剪后的工具名，参数路径绝不外露（§8.4）。
      pushStage(next, 'tool', turn, name);
      return { state: next, effects };
    }
    case 'tool/result':
    case 'tool/end': {
      next.turn = turn;
      next.phase = 'thinking';
      next.tool = null;
      return { state: next, effects };
    }
    case 'approval/asked': {
      const id = String(data.id || data.approvalId || '');
      next.turn = turn;
      next.approval = { id, toolName: String(data.toolName || data.name || '') };
      next.phase = 'waiting_approval';
      pushStage(next, 'approval', turn);
      if (id) {
        pushNotify(
          next,
          effects,
          'approval',
          'approval:' + sessionId + ':' + id,
          turn,
          data.detail || data.toolName || '',
          id
        );
      }
      return { state: next, effects };
    }
    case 'approval/decided': {
      const id = String(data.id || data.approvalId || '');
      if (!next.approval || !id || next.approval.id === id) {
        next.approval = null;
        next.phase = 'thinking';
      }
      return { state: next, effects };
    }
    case 'turn/end': {
      const reason = reasonKind(data.reason || data.status || data.kind);
      next.turn = turn;
      next.tool = null;
      next.approval = null;
      if (reason === 'completed' || reason === 'max-tokens') {
        next.phase = 'completed';
        pushStage(next, 'completed', turn);
        if (reason === 'max-tokens') {
          effects.push({ kind: 'truncated', turn });
        }
        pushNotify(
          next,
          effects,
          'completed',
          'turn:' + sessionId + ':' + turn + ':' + reason,
          turn,
          data.detail || data.message || ''
        );
      } else if (reason === 'error' || reason === 'blocked') {
        next.phase = 'error';
        pushStage(next, 'error', turn);
        pushNotify(
          next,
          effects,
          'error',
          'turn:' + sessionId + ':' + turn + ':' + reason,
          turn,
          data.error || data.detail || ''
        );
      } else if (reason === 'aborted' || reason === 'interrupted' || reason === 'forked') {
        next.phase = 'idle';
        // 同是 idle 段，但用户中止和「当前待机」不是一句话，这里显式给文案。
        pushStage(next, 'idle', turn, '', '已停止');
      }
      return { state: next, effects };
    }
    default: {
      return { state: next, effects };
    }
  }
}

module.exports = {
  PHASES,
  STAGE_MAX,
  createAgentState,
  reduceAgentState,
  phaseStage,
  sanitizeToolName,
};
