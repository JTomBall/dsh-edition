'use strict';

/**
 * Sandboxed Multi-User Unified Summary Database & Numbered Member Dossiers ("记仇小本本")
 * ---------------------------------------------------------------------------------------
 * Strictly isolated inside `~/qq-bot-stack/data/` (ZERO reads of owner's private
 * `fishpet-hub-data`).
 *
 * Features:
 *   1. Deterministic Member Dossier Codes (`MEM-001`, `MEM-002`, ...) persisted in
 *      `~/qq-bot-stack/data/member-dossiers.json`, storing each group member's QQ nick,
 *      concise 1-line profile summary, and timestamped "记仇小本本" notes (preferences,
 *      gaming habits, funny flags, gacha salt — strictly ZERO real PII/secrets).
 *   2. Unified per-QQ module aggregation (`unified-user-db.json`): game calendar/passes/
 *      double-topup watches, daily checklist, SLG servers, meals, parcels, expenses,
 *      group price watch, and Fu reminders.
 *   3. Two-Tier Chat Context Injection:
 *      - Lightweight roster index (always-on, compact)
 *      - Deep personal dossier + notebook reverse-lookup triggered automatically when a
 *        member asks a personal question OR mentions another member (`@qq` / `MEM-xxx` / nick)!
 *   4. Hidden-tag auto-capture (`[[DOSSIER_NOTE code="MEM-xxx" tag="..." note="..."]]`)
 *      so the bot can silently jot down fun group preferences & flags during natural chat.
 */

const fs = require('node:fs');
const path = require('node:path');

function readJsonSafe(p, fallback = null) {
  try {
    if (!p || !fs.existsSync(p)) return fallback;
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(p, obj) {
  try {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    const tmp = `${p}.tmp.${process.pid}.${Date.now()}`;
    fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n', 'utf8');
    fs.renameSync(tmp, p);
  } catch {}
}

function jstTodayYmd(nowMs = Date.now()) {
  return new Date(nowMs + 9 * 3600 * 1000).toISOString().slice(0, 10);
}

function diffDaysYmd(targetYmd, baseYmd) {
  const a = Date.parse(`${targetYmd}T00:00:00Z`);
  const b = Date.parse(`${baseYmd}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.round((a - b) / 86400000);
}

const PERSONAL_TRIGGER_RE = /(?:我平时|我以前|我之前|我上次|我说过|我立过|我喜欢|我讨厌|我不吃|我爱吃|我玩啥|我玩什么|我抽啥|我歪了|我欧|我非|给我推荐|帮我选|帮我挑|适合我|了解我|记不记得|你还记得|印象|小本本|记仇|打脸|他平时|她平时|他喜欢|她喜欢|他玩啥|她玩啥|他之前|她之前|谁之前|谁说过|我的月卡|我的日课|我的区服|我的账单|我的快递|我吃了|吃超标|MEM-\d{3})/i;

// Basic PII guard so notebook never stores real phone/bank/address/secret tokens
const NOTEBOOK_PII_RE = /(?:1[3-9]\d{9}|\d{16,19}|sk-[A-Za-z0-9]{16,}|密码|住址|身份证|银行卡|手机号)/;

function formatCode(num) {
  return `MEM-${String(num).padStart(3, '0')}`;
}

function createQqUserSummaryDb({ stackDir, ownerQq = '', fuQq = '', log = () => {} } = {}) {
  const dataDir = path.join(stackDir, 'data');
  const memoryDir = path.join(stackDir, 'memory');
  const outFile = path.join(dataDir, 'unified-user-db.json');
  const dossierFile = path.join(dataDir, 'member-dossiers.json');

  function loadDossiers() {
    const def = { nextSeq: 1, byQq: {}, codeToQq: {} };
    const saved = readJsonSafe(dossierFile, null);
    if (!saved || typeof saved !== 'object') return def;
    return {
      nextSeq: Number(saved.nextSeq || 1),
      byQq: saved.byQq && typeof saved.byQq === 'object' ? saved.byQq : {},
      codeToQq: saved.codeToQq && typeof saved.codeToQq === 'object' ? saved.codeToQq : {},
    };
  }

  function saveDossiers(store) {
    writeJsonAtomic(dossierFile, store);
  }

  // Pre-seed deterministic IDs for Owner (MEM-001) & Fu (MEM-002) if store is fresh
  (function initSeed() {
    const store = loadDossiers();
    let dirty = false;
    const seedOne = (qq, defaultNick) => {
      const uid = String(qq || '').trim();
      if (!uid || store.byQq[uid]) return;
      const code = formatCode(store.nextSeq++);
      store.byQq[uid] = {
        memberCode: code,
        qq: uid,
        qqNick: defaultNick,
        aliases: [defaultNick],
        firstSeenAt: Date.now(),
        lastSeenAt: Date.now(),
        messageCount: 0,
        summary: '',
        notebook: [],
      };
      store.codeToQq[code] = uid;
      dirty = true;
    };
    if (ownerQq) seedOne(ownerQq, 'Atetrice');
    if (fuQq) seedOne(fuQq, 'Fu');
    if (dirty) saveDossiers(store);
  })();

  function touchMember(qq, qqNick = '', { incrementMsg = false } = {}) {
    const uid = String(qq || '').trim();
    if (!uid) return null;
    const store = loadDossiers();
    let rec = store.byQq[uid];
    const cleanNick = String(qqNick || '').trim().slice(0, 32);
    const now = Date.now();
    if (!rec) {
      const code = formatCode(store.nextSeq++);
      rec = {
        memberCode: code,
        qq: uid,
        qqNick: cleanNick || uid,
        aliases: cleanNick ? [cleanNick] : [],
        firstSeenAt: now,
        lastSeenAt: now,
        messageCount: incrementMsg ? 1 : 0,
        summary: '',
        notebook: [],
      };
      store.byQq[uid] = rec;
      store.codeToQq[code] = uid;
    } else {
      rec.lastSeenAt = now;
      if (incrementMsg) rec.messageCount = Number(rec.messageCount || 0) + 1;
      if (cleanNick && cleanNick !== uid) {
        rec.qqNick = cleanNick;
        if (!Array.isArray(rec.aliases)) rec.aliases = [];
        if (!rec.aliases.includes(cleanNick)) {
          rec.aliases.push(cleanNick);
          if (rec.aliases.length > 6) rec.aliases.shift();
        }
      }
    }
    saveDossiers(store);
    return rec;
  }

  function rebuildAutoSummary(rec, modSummary) {
    const parts = [];
    if (modSummary && modSummary.subscribedGames && modSummary.subscribedGames.length) {
      parts.push(`常玩:${modSummary.subscribedGames.slice(0, 4).join('/')}`);
    }
    if (modSummary && modSummary.slgServers && modSummary.slgServers.length) {
      parts.push(`SLG:${modSummary.slgServers[0].slice(0, 18)}`);
    }
    const notes = Array.isArray(rec.notebook) ? rec.notebook : [];
    if (notes.length) {
      const recentBits = notes.slice(-3).map((n) => `${n.tag ? `[${n.tag}]` : ''}${String(n.text || '').slice(0, 22)}`);
      parts.push(recentBits.join('；'));
    }
    return parts.join(' ｜ ').slice(0, 120);
  }

  function addNotebookNote({ qq = '', memberCode = '', qqNick = '', tag = '记仇', text = '', authorQq = '' } = {}) {
    const cleanText = String(text || '').trim().slice(0, 160);
    if (!cleanText) return { ok: false, error: '内容为空' };
    if (NOTEBOOK_PII_RE.test(cleanText)) {
      return { ok: false, error: '为保护隐私，小本本不记录手机号/银行卡/密码/真实住址哦～' };
    }
    const store = loadDossiers();
    let uid = String(qq || '').trim();
    if (!uid && memberCode) {
      uid = store.codeToQq[String(memberCode).trim().toUpperCase()] || '';
    }
    if (!uid) return { ok: false, error: '未找到对应群友编号' };
    if (!store.byQq[uid]) {
      touchMember(uid, qqNick || uid);
    }
    const freshStore = loadDossiers();
    const rec = freshStore.byQq[uid];
    if (!Array.isArray(rec.notebook)) rec.notebook = [];

    // Deduplicate identical recent note
    const dup = rec.notebook.find((n) => String(n.text || '').trim() === cleanText);
    if (dup) {
      return { ok: true, duplicate: true, memberCode: rec.memberCode, qqNick: rec.qqNick, note: dup };
    }

    const note = {
      id: `nb_${Date.now().toString(36)}`,
      at: Date.now(),
      day: jstTodayYmd(),
      tag: String(tag || '记仇').trim().slice(0, 12),
      text: cleanText,
      by: String(authorQq || ''),
    };
    rec.notebook.push(note);
    if (rec.notebook.length > 30) rec.notebook = rec.notebook.slice(-30);
    rec.summary = rebuildAutoSummary(rec, null);
    saveDossiers(freshStore);
    log(`dossier note added code=${rec.memberCode} qq=${uid} tag=${note.tag}`);
    return { ok: true, memberCode: rec.memberCode, qqNick: rec.qqNick, note, totalNotes: rec.notebook.length };
  }

  function deleteNotebookNote({ memberCode = '', qq = '', index1Based = 0, clearAll = false } = {}) {
    const store = loadDossiers();
    const uid = String(qq || '').trim() || store.codeToQq[String(memberCode || '').trim().toUpperCase()] || '';
    const rec = uid ? store.byQq[uid] : null;
    if (!rec) return { ok: false, error: '没找到该编号档案' };
    if (!Array.isArray(rec.notebook)) rec.notebook = [];
    if (clearAll) {
      const n = rec.notebook.length;
      rec.notebook = [];
      rec.summary = '';
      saveDossiers(store);
      return { ok: true, memberCode: rec.memberCode, removedCount: n };
    }
    const idx = Number(index1Based) - 1;
    if (!Number.isInteger(idx) || idx < 0 || idx >= rec.notebook.length) {
      return { ok: false, error: `序号超出范围（当前共 ${rec.notebook.length} 条）` };
    }
    const [removed] = rec.notebook.splice(idx, 1);
    rec.summary = rebuildAutoSummary(rec, null);
    saveDossiers(store);
    return { ok: true, memberCode: rec.memberCode, removed };
  }

  function extractAndApplyDossierTags(replyText, fallbackSenderQq = '') {
    const raw = String(replyText || '');
    const tagRe = /\[\[DOSSIER_NOTE\s+([^\]]+)\]\]/gi;
    const applied = [];
    let m;
    while ((m = tagRe.exec(raw)) !== null) {
      const attrs = m[1];
      const getAttr = (k) => {
        const am = attrs.match(new RegExp(`${k}\\s*=\\s*"([^"]+)"`, 'i')) || attrs.match(new RegExp(`${k}\\s*=\\s*'([^']+)'`, 'i'));
        return am ? am[1].trim() : '';
      };
      const code = getAttr('code');
      const tag = getAttr('tag') || '小本本';
      const note = getAttr('note') || getAttr('text');
      if (note) {
        const r = addNotebookNote({
          memberCode: code,
          qq: code ? '' : fallbackSenderQq,
          tag,
          text: note,
          authorQq: 'bot-auto',
        });
        if (r && r.ok && !r.duplicate) applied.push(r);
      }
    }
    const cleaned = raw.replace(tagRe, '').replace(/\n{3,}/g, '\n\n').trim();
    return { cleaned, applied };
  }

  function updatePetSummary(qq, payload) {
    const uid = String(qq || '').trim();
    if (!uid || !payload) return false;
    touchMember(uid, '', { incrementMsg: false });
    const store = loadDossiers();
    const rec = store.byQq[uid];
    if (!rec) return false;
    rec.petSummary = {
      tags: Array.isArray(payload.tags) ? payload.tags.slice(0, 10) : [],
      games: Array.isArray(payload.games) ? payload.games.slice(0, 12) : [],
      summary: String(payload.summary || '').slice(0, 240),
      mood: String(payload.mood || '').slice(0, 24),
      shareInGroup: Boolean(payload.shareInGroup),
      updatedAt: Number(payload.updatedAt || Date.now()),
    };
    saveDossiers(store);
    return true;
  }

  function clearPetSummary(qq) {
    const uid = String(qq || '').trim();
    if (!uid) return false;
    const store = loadDossiers();
    if (store.byQq[uid]) {
      delete store.byQq[uid].petSummary;
      saveDossiers(store);
    }
    return true;
  }

  function collectForUser(senderQq, { groupId = '', qqNick = '' } = {}) {
    const uid = String(senderQq || '').trim();
    if (!uid) return null;
    const dossier = touchMember(uid, qqNick, { incrementMsg: false });
    const today = jstTodayYmd();

    // 1. Game calendar, monthly/battle passes, anniversary double-topup watches
    const gcProf = readJsonSafe(path.join(dataDir, 'game-calendar', `user-${uid.replace(/[^0-9a-zA-Z_-]/g, '')}.json`), null);
    const passes = [];
    if (gcProf && gcProf.monthlyPasses) {
      for (const r of Object.values(gcProf.monthlyPasses)) {
        if (r && r.expiresOn) passes.push(`${r.gameName}(小月卡剩${diffDaysYmd(r.expiresOn, today)}天)`);
      }
    }
    const doubleWatches = [];
    if (gcProf && gcProf.doubleTopups) {
      for (const w of Object.values(gcProf.doubleTopups)) {
        if (w) doubleWatches.push(`${w.gameName}${w.tierLabel || '双倍'}(${w.purchased ? '已买终止' : `守护中·${w.nextAnnivDate || '待定'}`})`);
      }
    }

    // 2. Game daily checklist
    const gdAll = readJsonSafe(path.join(dataDir, 'game-daily.json'), null);
    const gdUser = gdAll && gdAll.users && gdAll.users[uid];
    const dailyList = [];
    if (gdUser && Array.isArray(gdUser.games)) {
      const doneMap = (gdUser.doneDay === today && gdUser.done) ? gdUser.done : {};
      for (const g of gdUser.games) {
        dailyList.push(`${g}${doneMap[g] ? '✅' : '⬜'}`);
      }
    }

    // 3. SLG (三谋 / 率土) independent servers
    const slgAll = readJsonSafe(path.join(dataDir, 'slg-tracker.json'), null);
    const slgUser = slgAll && slgAll.users && slgAll.users[uid];
    const slgServers = [];
    if (slgUser && slgUser.servers && typeof slgUser.servers === 'object') {
      for (const sv of Object.values(slgUser.servers)) {
        if (sv) slgServers.push(`${sv.gameName || sv.game} ${sv.serverName}(${sv.season || '未知赛季'}${slgUser.activeServerId === sv.id ? '·当前锁定' : ''})`);
      }
    }

    // 4. Personal life: meals, parcels, lightweight expense notepad
    const plAll = readJsonSafe(path.join(dataDir, 'personal-life.json'), null);
    const plUser = plAll && plAll.users && plAll.users[uid];
    const todayMeals = (plUser && Array.isArray(plUser.meals) ? plUser.meals : []).filter((m) => m && m.day === today);
    const todayKcal = Math.round(todayMeals.reduce((s, m) => s + Number(m.kcal || 0), 0));
    const activeParcels = (plUser && Array.isArray(plUser.parcels) ? plUser.parcels : []).filter((p) => p && !p.delivered);
    const monthPrefix = today.slice(0, 7);
    const monthExpenses = (plUser && Array.isArray(plUser.expenses) ? plUser.expenses : []).filter((e) => e && String(e.day || '').startsWith(monthPrefix));
    const monthExpenseSum = Math.round(monthExpenses.reduce((s, e) => s + Number(e.amount || 0), 0) * 100) / 100;

    // 5. Group/personal public price watches
    const pwAll = readJsonSafe(path.join(dataDir, 'group-price-watch.json'), null);
    const bucketKey = groupId ? `g:${groupId}` : `u:${uid}`;
    const pwItems = (pwAll && pwAll.buckets && Array.isArray(pwAll.buckets[bucketKey])) ? pwAll.buckets[bucketKey] : [];

    // 6. Fu-exclusive reminders (strictly only when uid === fuQq)
    let fuReminders = [];
    if (fuQq && uid === String(fuQq)) {
      const fuMem = readJsonSafe(path.join(memoryDir, 'fu-memory.json'), null);
      if (fuMem && Array.isArray(fuMem.reminders)) {
        fuReminders = fuMem.reminders.filter((r) => r && !r.fired).slice(0, 8).map((r) => `${r.text}(${r.timeText || r.dueAt || ''})`);
      }
    }

    const summary = {
      memberCode: dossier ? dossier.memberCode : '',
      qq: uid,
      qqNick: dossier ? dossier.qqNick : uid,
      today,
      updatedAt: Date.now(),
      subscribedGames: (gcProf && Array.isArray(gcProf.subscribedGames)) ? gcProf.subscribedGames : [],
      passes,
      doubleWatches,
      dailyList,
      slgServers,
      todayMealsCount: todayMeals.length,
      todayKcal,
      activeParcels: activeParcels.map((p) => `${p.label || p.trackingNo}(${p.lastStatus || '运输中'})`),
      monthExpenseCount: monthExpenses.length,
      monthExpenseSum,
      priceWatchCount: pwItems.length,
      priceWatchTitles: pwItems.slice(0, 5).map((x) => x.title || x.url),
      fuReminders,
      notebook: dossier && Array.isArray(dossier.notebook) ? dossier.notebook : [],
      petSummary: dossier && dossier.petSummary ? dossier.petSummary : null,
    };

    // Keep dossier's 1-line summary fresh
    try {
      const store = loadDossiers();
      if (store.byQq[uid]) {
        const nextAuto = rebuildAutoSummary(store.byQq[uid], summary);
        if (nextAuto && nextAuto !== store.byQq[uid].summary) {
          store.byQq[uid].summary = nextAuto;
          saveDossiers(store);
        }
      }
    } catch {}

    // Persist into unified-user-db.json index (strictly partitioned by QQ user ID)
    try {
      const idx = readJsonSafe(outFile, { updatedAt: 0, users: {} });
      idx.updatedAt = Date.now();
      idx.users = idx.users || {};
      idx.users[uid] = summary;
      writeJsonAtomic(outFile, idx);
    } catch {}

    return summary;
  }

  // Resolve target members mentioned in text (by @qq, MEM-xxx code, or known QQ nick/alias)
  function findReferencedQqs(text = '', mentionedQqs = [], excludeQq = '') {
    const store = loadDossiers();
    const out = [];
    const pushUid = (uid) => {
      const s = String(uid || '').trim();
      if (s && s !== String(excludeQq || '') && !out.includes(s)) out.push(s);
    };
    for (const q of (Array.isArray(mentionedQqs) ? mentionedQqs : [])) {
      pushUid(q);
    }
    const raw = String(text || '');
    for (const m of raw.matchAll(/\b(MEM-\d{3})\b/gi)) {
      const uid = store.codeToQq[m[1].toUpperCase()];
      if (uid) pushUid(uid);
    }
    if (raw.length >= 2) {
      for (const [uid, rec] of Object.entries(store.byQq)) {
        if (uid === String(excludeQq || '')) continue;
        const names = [rec.qqNick, ...(Array.isArray(rec.aliases) ? rec.aliases : [])].filter((x) => x && x.length >= 2 && x !== uid);
        if (names.some((n) => raw.includes(n))) {
          pushUid(uid);
        }
      }
    }
    return out.slice(0, 3);
  }

  function formatSingleDossierLines(s, { includeNotebook = true, isGroupContext = false } = {}) {
    if (!s) return [];
    const lines = [];
    if (includeNotebook && Array.isArray(s.notebook) && s.notebook.length) {
      lines.push(`• 📒 记仇/偏好小本本（${s.notebook.length}条）：` + s.notebook.slice(-8).map((n) => `[${n.day || ''}·${n.tag}]${n.text}`).join('；'));
    }
    if (s.petSummary && (!isGroupContext || s.petSummary.shareInGroup)) {
      const ps = s.petSummary;
      const bits = [];
      if (ps.games && ps.games.length) bits.push(`常玩:${ps.games.slice(0, 6).join('/')}`);
      if (ps.tags && ps.tags.length) bits.push(`标签:${ps.tags.slice(0, 6).join('/')}`);
      if (ps.summary) bits.push(ps.summary);
      if (bits.length) lines.push(`• 🐾 桌宠自愿同步印象：${bits.join(' ｜ ')}`);
    }
    if (s.dailyList.length) lines.push(`• 今日二游日课：${s.dailyList.join(' ')}`);
    if (s.passes.length) lines.push(`• 月卡倒计时：${s.passes.join('、')}`);
    if (s.doubleWatches.length) lines.push(`• 周年庆首充双倍提醒：${s.doubleWatches.join('、')}`);
    if (s.slgServers.length) lines.push(`• 三谋/率土绑定区服：${s.slgServers.join('；')}`);
    if (s.todayMealsCount > 0) lines.push(`• 今日饮食记录：${s.todayMealsCount} 顿，合计约 ${s.todayKcal} kcal`);
    if (s.activeParcels.length) lines.push(`• 在途快递：${s.activeParcels.join('、')}`);
    if (s.monthExpenseCount > 0) lines.push(`• 本月独立小账本：${s.monthExpenseCount} 笔，合计 ¥${s.monthExpenseSum}`);
    if (s.priceWatchTitles.length) lines.push(`• 当前盯梢商品（${s.priceWatchCount}）：${s.priceWatchTitles.join('、')}`);
    if (s.fuReminders.length) lines.push(`• 待触发定时提醒：${s.fuReminders.join('、')}`);
    return lines;
  }

  function formatRosterDigest(limit = 16) {
    const store = loadDossiers();
    const list = Object.values(store.byQq)
      .sort((a, b) => Number(b.lastSeenAt || 0) - Number(a.lastSeenAt || 0))
      .slice(0, limit);
    if (!list.length) return '';
    return list.map((r) => {
      const noteCnt = Array.isArray(r.notebook) ? r.notebook.length : 0;
      const brief = r.summary ? `:${r.summary.slice(0, 36)}` : '';
      return `${r.memberCode}(${r.qqNick}${noteCnt ? `·小本本${noteCnt}条` : ''}${brief})`;
    }).join(' ｜ ');
  }

  function formatPromptBlock(senderQq, { groupId = '', qqNick = '', text = '', mentionedQqs = [] } = {}) {
    const self = collectForUser(senderQq, { groupId, qqNick });
    if (!self) return '';

    const isPersonalQuery = PERSONAL_TRIGGER_RE.test(String(text || ''));
    const referencedQqs = findReferencedQqs(text, mentionedQqs, senderQq);
    const sections = [];

    // 1. Compact roster digest in groups so bot always knows member codes (MEM-xxx)
    if (groupId) {
      const roster = formatRosterDigest(14);
      if (roster) sections.push(`【群友编号名录（用于识别编号与反查小本本）】\n${roster}`);
    }

    // 2. Speaker's own dossier + module summary (always concise; expanded with full notebook when personal query or has notes)
    const selfLines = formatSingleDossierLines(self, {
      includeNotebook: isPersonalQuery || (self.notebook && self.notebook.length > 0),
      isGroupContext: Boolean(groupId),
    });
    if (selfLines.length || isPersonalQuery) {
      sections.push(
        `【当前说话人专属档案：${self.memberCode}（${self.qqNick}）${isPersonalQuery ? ' · 已触发个人向反查' : ''}】\n`
        + (selfLines.length ? selfLines.join('\n') : '• 该群友的小本本与模块暂未录入记录，可顺口自然聊天并按需帮他记下来～')
      );
    }

    // 3. Reverse-lookup for ANY OTHER mentioned group member(s) in this message!
    for (const refQq of referencedQqs) {
      const target = collectForUser(refQq, { groupId });
      if (!target) continue;
      const tLines = formatSingleDossierLines(target, { includeNotebook: true, isGroupContext: Boolean(groupId) });
      sections.push(
        `【反查被提及群友档案：${target.memberCode}（${target.qqNick}）】\n`
        + (tLines.length ? tLines.join('\n') : '• 他的小本本里暂时还是空白哦～')
      );
    }

    if (!sections.length) return '';
    return `[群友编号汇总数据库（${self.today} · 沙盒隔离，仅供聊天自然引用或翻小本本吐槽，绝不编造未记录项）：\n${sections.join('\n\n')}\n]`;
  }

  function formatDossierViewText(targetQqOrCode, { groupId = '' } = {}) {
    const store = loadDossiers();
    const raw = String(targetQqOrCode || '').trim();
    const uid = /^MEM-\d{3}$/i.test(raw) ? (store.codeToQq[raw.toUpperCase()] || '') : raw;
    if (!uid || !store.byQq[uid]) return `📒 没找到「${raw}」对应的群友编号档案哦～`;
    const s = collectForUser(uid, { groupId });
    const lines = [`📒 【群友档案 · ${s.memberCode}（${s.qqNick}）】`];
    if (s.notebook && s.notebook.length) {
      lines.push('\n【记仇 / 偏好小本本】');
      s.notebook.forEach((n, i) => {
        lines.push(`${i + 1}. [${n.day || ''} · ${n.tag}] ${n.text}`);
      });
    } else {
      lines.push('\n【记仇 / 偏好小本本】\n• 还是清清白白的一页空白呢～（发「记小本本 内容」就能记上一笔！）');
    }
    const modLines = formatSingleDossierLines(s, { includeNotebook: false });
    if (modLines.length) {
      lines.push('\n【模块汇总数据】');
      lines.push(...modLines);
    }
    return lines.join('\n');
  }

  function formatAllDossiersListText() {
    const store = loadDossiers();
    const list = Object.values(store.byQq).sort((a, b) => a.memberCode.localeCompare(b.memberCode));
    if (!list.length) return '📒 群友编号目录暂时为空哦～';
    const lines = [`📒 群友编号小本本总目录（共 ${list.length} 人）：`];
    for (const r of list.slice(0, 30)) {
      const cnt = Array.isArray(r.notebook) ? r.notebook.length : 0;
      lines.push(`• ${r.memberCode}｜${r.qqNick}（小本本 ${cnt} 条${r.summary ? ` · ${r.summary.slice(0, 42)}` : ''}）`);
    }
    lines.push('\n💡 用法：「记小本本 内容」「@某人 记小本本 内容」「翻小本本」「查 MEM-003」');
    return lines.join('\n');
  }

  return {
    outFile,
    dossierFile,
    touchMember,
    addNotebookNote,
    deleteNotebookNote,
    updatePetSummary,
    clearPetSummary,
    extractAndApplyDossierTags,
    collectForUser,
    findReferencedQqs,
    formatPromptBlock,
    formatDossierViewText,
    formatAllDossiersListText,
  };
}

module.exports = { createQqUserSummaryDb };
