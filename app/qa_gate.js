/* ===========================================================================
 * 大肥鱼自用版 · 四段式质量门禁引擎（Rule #15）
 * ---------------------------------------------------------------------------
 * 规矩：先本地 → 哈基米审核 → 发现明显错误则 DSH 处理一次 → 再交哈基米复查
 *       → 复查通过后记入过审白名单，以后同类常规任务只走本地或 DSH（0 哈基米消耗）
 * =========================================================================== */
'use strict';

const fs = require('fs');
const path = require('path');

function readJsonSafe(file, fallback) {
  try {
    if (file && fs.existsSync(file)) {
      return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) || fallback;
    }
  } catch {}
  return fallback;
}

function writeJsonSafe(file, data) {
  if (!file) return false;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n', 'utf8');
    return true;
  } catch {
    return false;
  }
}

function normalizeTaskKey(raw) {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9:_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64) || 'general_task';
}

function formatShortTime(ts) {
  if (!ts) return '-';
  const d = new Date(Number(ts));
  if (!Number.isFinite(d.getTime())) return '-';
  const mo = String(d.getMonth() + 1).padStart(2, '0');
  const da = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return `${mo}-${da} ${hh}:${mi}`;
}

function createQaGateService({
  stateFile,
  log = () => {},
  auditWithAgy = null,
  fixWithDsh = null,
  notify = () => {},
} = {}) {
  const defaultState = () => ({
    version: 1,
    tasks: {},
  });

  let state = readJsonSafe(stateFile, defaultState());
  if (!state || typeof state !== 'object' || !state.tasks || typeof state.tasks !== 'object') {
    state = defaultState();
  }

  const activeKeys = new Set();

  function save() {
    writeJsonSafe(stateFile, state);
  }

  function ensureRecord(taskKey, title = '') {
    const key = normalizeTaskKey(taskKey);
    if (!state.tasks[key]) {
      state.tasks[key] = {
        key,
        title: String(title || key).trim(),
        status: 'unverified', // unverified | auditing | dsh_fixing | rechecking | certified | needs_manual
        certifiedAt: 0,
        lastCheckedAt: 0,
        lastAuditVerdict: '',
        lastAuditSummary: '',
        lastFixSummary: '',
        auditCount: 0,
        fixCount: 0,
        history: [],
      };
    } else if (title && !state.tasks[key].title) {
      state.tasks[key].title = String(title).trim();
    }
    return state.tasks[key];
  }

  function pushHistory(rec, stage, summary) {
    if (!Array.isArray(rec.history)) rec.history = [];
    rec.history.push({
      at: Date.now(),
      stage: String(stage || ''),
      summary: String(summary || '').slice(0, 220),
    });
    if (rec.history.length > 16) {
      rec.history = rec.history.slice(-16);
    }
  }

  function isCertified(taskKey) {
    const key = normalizeTaskKey(taskKey);
    return Boolean(state.tasks[key] && state.tasks[key].status === 'certified');
  }

  function certify(taskKey, { title = '', note = '人工/复查验收通过' } = {}) {
    const rec = ensureRecord(taskKey, title);
    rec.status = 'certified';
    rec.certifiedAt = Date.now();
    rec.lastCheckedAt = rec.certifiedAt;
    rec.lastAuditVerdict = 'PASS';
    rec.lastAuditSummary = String(note || '已通过').slice(0, 260);
    pushHistory(rec, 'certified', rec.lastAuditSummary);
    save();
    return { ok: true, record: { ...rec } };
  }

  function revoke(taskKey, reason = '人工重置待重审') {
    const key = normalizeTaskKey(taskKey);
    const rec = ensureRecord(key);
    rec.status = 'unverified';
    rec.certifiedAt = 0;
    pushHistory(rec, 'revoked', reason);
    save();
    return { ok: true, record: { ...rec } };
  }

  /**
   * 执行四段式门禁：
   * 0. 已过审（certified 且非 forceRecheck）→ 立即直通本地/DSH，0 消耗跳过哈基米
   * 1. 未过审 → 哈基米首审（auditWithAgy）
   * 2. 若首审发现明显错误（FAIL）→ DSH 处理一次（fixWithDsh）
   * 3. DSH 处理完 → 哈基米复查（auditWithAgy, isRecheck: true）
   * 4. 通过即写入 certified 永久过审，以后同类任务只走本地/DSH；仍失败则停机报人工（不死循环）
   */
  async function runGate({
    taskKey,
    title = '',
    localSummary = '',
    evidence = '',
    forceRecheck = false,
    runAudit = auditWithAgy,
    runDshFix = fixWithDsh,
    onStage = null,
    silentFastPath = true,
  } = {}) {
    const key = normalizeTaskKey(taskKey);
    const rec = ensureRecord(key, title || key);
    const emitStage = (stage, msg) => {
      try { if (typeof onStage === 'function') onStage({ key, stage, message: msg }); } catch {}
    };

    // Stage 0: 已过审直通
    if (!forceRecheck && rec.status === 'certified') {
      log(`qa_gate fast-path certified key=${key}`);
      if (!silentFastPath) {
        emitStage('fast_path', `✅「${rec.title}」已过审，直走本地/DSH（免惊动哈基米）`);
      }
      return {
        ok: true,
        certified: true,
        fastPath: true,
        stage: 'certified',
        record: { ...rec },
      };
    }

    if (activeKeys.has(key)) {
      return { ok: false, busy: true, stage: rec.status, error: `「${rec.title}」正在审核流程中` };
    }
    if (typeof runAudit !== 'function') {
      return { ok: false, error: '未配置哈基米审核器（auditWithAgy）' };
    }

    activeKeys.add(key);
    try {
      // Stage 1: 哈基米初审
      rec.status = 'auditing';
      rec.auditCount = (Number(rec.auditCount) || 0) + 1;
      rec.lastCheckedAt = Date.now();
      pushHistory(rec, 'agy_audit_start', localSummary || '开始初审');
      save();
      emitStage('auditing', `🔎 本地执行完成，正在提交哈基米首审「${rec.title}」…`);

      const firstAudit = await runAudit({
        taskKey: key,
        title: rec.title,
        localSummary,
        evidence,
        isRecheck: false,
      });

      if (!firstAudit || !firstAudit.ok) {
        const err = (firstAudit && (firstAudit.error || firstAudit.skipped)) || '审核未返回结果';
        rec.status = 'unverified';
        rec.lastAuditVerdict = 'SKIP';
        rec.lastAuditSummary = `初审跳过/异常：${err}`;
        pushHistory(rec, 'agy_audit_skip', rec.lastAuditSummary);
        save();
        log(`qa_gate audit skipped key=${key} err=${err}`);
        return { ok: false, skipped: true, stage: 'unverified', error: err, record: { ...rec } };
      }

      if (firstAudit.verdict === 'PASS') {
        rec.status = 'certified';
        rec.certifiedAt = Date.now();
        rec.lastAuditVerdict = 'PASS';
        rec.lastAuditSummary = String(firstAudit.summary || '无明显错误，初审通过').slice(0, 300);
        pushHistory(rec, 'certified_first_pass', rec.lastAuditSummary);
        save();
        const msg = `✅ 质量门禁初审通过 ·「${rec.title}」\n• 哈基米审核结论：${rec.lastAuditSummary}\n• 已写入过审白名单，以后此类任务直走本地 / DSH，不再打扰哈基米。`;
        emitStage('certified', msg);
        try { notify({ level: 'pass', key, title: rec.title, text: msg }); } catch {}
        return { ok: true, certified: true, fastPath: false, stage: 'certified', audit: firstAudit, record: { ...rec } };
      }

      // Stage 2: 发现明显错误 → DSH 处理一次
      const issuesText = String(firstAudit.issues || firstAudit.summary || '发现明显错误').trim();
      const fixGuide = String(firstAudit.fixInstruction || issuesText).trim();
      rec.status = 'dsh_fixing';
      rec.lastAuditVerdict = 'FAIL';
      rec.lastAuditSummary = issuesText.slice(0, 300);
      rec.fixCount = (Number(rec.fixCount) || 0) + 1;
      pushHistory(rec, 'agy_audit_fail', issuesText);
      save();

      emitStage('dsh_fixing', `⚠️ 哈基米初审发现明显错误（${issuesText.slice(0, 80)}），正在交由 DSH 处理一次…`);

      let dshFixRes = { ok: false, summary: '未配置 DSH 纠偏处理器' };
      if (typeof runDshFix === 'function') {
        try {
          dshFixRes = await runDshFix({
            taskKey: key,
            title: rec.title,
            localSummary,
            evidence,
            issues: issuesText,
            fixInstruction: fixGuide,
          });
        } catch (e) {
          dshFixRes = { ok: false, summary: `DSH 纠偏异常：${(e && e.message) || e}` };
        }
      }
      const dshFixSummary = String((dshFixRes && dshFixRes.summary) || '').trim() || 'DSH 已尝试处理';
      const updatedEvidence = String((dshFixRes && dshFixRes.evidence) || evidence || '').trim();
      rec.lastFixSummary = dshFixSummary.slice(0, 300);
      pushHistory(rec, 'dsh_fix_done', dshFixSummary);
      save();

      // Stage 3: DSH 处理后 → 再交哈基米复查一次
      rec.status = 'rechecking';
      rec.auditCount = (Number(rec.auditCount) || 0) + 1;
      rec.lastCheckedAt = Date.now();
      save();
      emitStage('rechecking', `🔁 DSH 已处理完成，正在交回哈基米复查「${rec.title}」…`);

      const recheck = await runAudit({
        taskKey: key,
        title: rec.title,
        localSummary,
        evidence: updatedEvidence,
        isRecheck: true,
        previousIssues: issuesText,
        dshFixSummary,
      });

      if (recheck && recheck.ok && recheck.verdict === 'PASS') {
        rec.status = 'certified';
        rec.certifiedAt = Date.now();
        rec.lastAuditVerdict = 'PASS';
        rec.lastAuditSummary = String(recheck.summary || 'DSH 纠偏后复查通过').slice(0, 300);
        pushHistory(rec, 'certified_after_dsh_fix', rec.lastAuditSummary);
        save();
        const msg = [
          `✅ 质量门禁复查通过 ·「${rec.title}」`,
          `• 初审问题：${issuesText.slice(0, 120)}`,
          `• DSH 纠偏：${dshFixSummary.slice(0, 140)}`,
          `• 哈基米复查：${rec.lastAuditSummary}`,
          `• 已写入过审白名单，以后此类任务直走本地 / DSH！`,
        ].join('\n');
        emitStage('certified', msg);
        try { notify({ level: 'pass_after_fix', key, title: rec.title, text: msg }); } catch {}
        return {
          ok: true,
          certified: true,
          fixedByDsh: true,
          stage: 'certified',
          firstAudit,
          dshFix: dshFixRes,
          recheck,
          record: { ...rec },
        };
      }

      // 复查仍未通过 → 停止自动循环，报人工介入
      const remainIssues = String((recheck && (recheck.issues || recheck.summary || recheck.error)) || '复查仍未通过').trim();
      rec.status = 'needs_manual';
      rec.lastAuditVerdict = 'FAIL';
      rec.lastAuditSummary = remainIssues.slice(0, 300);
      pushHistory(rec, 'recheck_failed', remainIssues);
      save();
      const warnMsg = [
        `🚨 质量门禁复查未通过（已停止循环，待主人/哈基米介入）·「${rec.title}」`,
        `• 初审问题：${issuesText.slice(0, 120)}`,
        `• DSH 纠偏：${dshFixSummary.slice(0, 120)}`,
        `• 复查结论：${remainIssues.slice(0, 140)}`,
      ].join('\n');
      emitStage('needs_manual', warnMsg);
      try { notify({ level: 'fail', key, title: rec.title, text: warnMsg }); } catch {}
      return {
        ok: false,
        certified: false,
        stage: 'needs_manual',
        firstAudit,
        dshFix: dshFixRes,
        recheck,
        record: { ...rec },
      };
    } finally {
      activeKeys.delete(key);
    }
  }

  function listRecords() {
    return Object.values(state.tasks || {}).sort((a, b) => (b.lastCheckedAt || 0) - (a.lastCheckedAt || 0));
  }

  function formatStatusText() {
    const items = listRecords();
    const certifiedCount = items.filter((x) => x.status === 'certified').length;
    const lines = [
      '🛡 四段式质量门禁面板（先本地 → 哈基米审 → DSH修1次 → 哈基米复查 → 过审直通）',
      `• 过审白名单：${certifiedCount} 项（以后直走本地 / DSH，0 哈基米消耗）｜总登记：${items.length} 项`,
    ];
    if (!items.length) {
      lines.push('• 暂无登记任务（首次执行新能力时会自动走一遍审核并归档）');
    } else {
      lines.push('');
      for (const item of items.slice(0, 15)) {
        const icon = item.status === 'certified'
          ? '✅'
          : (item.status === 'needs_manual' ? '🚨' : (item.status === 'unverified' ? '⏳' : '🔎'));
        const tag = item.status === 'certified'
          ? `已过审（${formatShortTime(item.certifiedAt)}）`
          : (item.status === 'needs_manual' ? '待人工' : item.status);
        lines.push(`${icon} [${item.key}] ${item.title} — ${tag}`);
        if (item.lastAuditSummary) {
          lines.push(`   └ ${item.lastAuditSummary.slice(0, 72)}`);
        }
      }
    }
    lines.push('');
    lines.push('💡 指令：/qa 查看面板｜/qa_pass <key> 手动过审｜/qa_reset <key> 重置待重审');
    return lines.join('\n');
  }

  return {
    normalizeTaskKey,
    isCertified,
    certify,
    revoke,
    runGate,
    listRecords,
    formatStatusText,
    getState: () => ({ ...state, tasks: { ...state.tasks } }),
  };
}

module.exports = {
  createQaGateService,
  normalizeTaskKey,
};
