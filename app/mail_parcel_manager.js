/* ===========================================================================
 * 大肥鱼桌宠 —— 多账号 Gmail 整理归档 × 快递双路追踪 × 置き配识图定位 统一管理器
 * (mail_parcel_manager.js)
 * ---------------------------------------------------------------------------
 * 负责：
 *  1) 支持同时绑定多个 Gmail 账号（各账号独立 16 位应用专用密码、独立已处理 UID 记录、绝不互相覆盖）；
 *  2) 定时静默巡检全部已启用 Gmail：自动跨账号抓快递单号并统一去重建卡 + 自动识别置き配派送照片定位；
 *  3) 按账号分组生成归档预览，确认后逐账号安全移动归档（CREATE 层级标签 + UID MOVE，绝不删信/不发信）；
 *  4) 手动/自动双路录入快递 + 跨账号防重（Gmail 已自动录入后再手动录入，自动合并并触发大肥鱼语音吐槽！）；
 *  5) 定时刷日本主流快递（黑猫/佐川/日本郵便）状态，派送中/到货时推送 Telegram + 大肥鱼口癖语音播报。
 * =========================================================================== */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const {
  DEFAULT_LABELS,
  resolveImapPreset,
  SimpleImapClient,
  classifyEmailRule,
} = require('./gmail_imap');
const {
  normalizeTrackingNo,
  detectCarrier,
  getCarrierInfo,
  statusLabel,
  extractCargoSummaryFromEmail,
  extractOrderNumberFromEmail,
  isGenericParcelItemName,
  extractParcelFromEmailRule,
  extractParcelWithAi,
  queryCarrierLive,
  analyzeDeliveryPhoto,
  parseMailParcelChatIntent,
} = require('./parcel_tracker');

const DEFAULT_CONFIG = {
  gmailEnabled: true,
  gmailAccounts: [], // [{ id, alias, email, appPassword, enabled, lastCheckAt, lastError }]
  mailIntervalMinutes: 5,     // 5 分钟轻量新邮件探针
  parcelIntervalMinutes: 30,
  voiceOnNewAuto: true,       // A+1+2: 新快递自动入库也播报
  voiceOnDuplicate: true,     // A+1+2: 重复手动录入语音吐槽
  voiceOnDelivery: true,      // A+1+2: 派送中/到货/识图定位播报
  autoArchivePromo: false,    // 纯促销批量自动归档开关
  autoOrganizeNewMail: false, // 新邮件到达探针即时分类移动（仅 UID MOVE / 标星，绝不删除）
  markNewMailRead: true,      // 探针扫到的新邮件直接标为已读（\Seen）
  archiveAllScanned: true,    // 开启即时归档时，连同账单(加星)/日程(加星)/常规邮件一并移入对应归档标签
  reportNewMailDigest: true,  // 向主人汇报新邮件摘要与最终去向
  digestScheduleEnabled: true,// true=按固定时间点汇总汇报避免刷屏；false=每次探针即时推送
  digestTimes: ['12:40', '18:00'], // 每日定时邮件归档汇报时刻（本地时间 HH:MM）
  homeSceneHint: '千葉県白井市 401室 UR団地：常见放置点为 401 玄関ドア前（门外走廊地面）或 1楼郵便受け（一楼信箱）',
  labels: { ...DEFAULT_LABELS },
};

function summarizeEmailSnippet(msg) {
  const raw = String((msg && msg.text) || '')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/[ \t\r]+/g, ' ')
    .replace(/\n+/g, ' ')
    .replace(/[-=_*#]{4,}/g, ' ')
    .trim();
  if (!raw) return '（无正文预览）';
  return raw.length > 72 ? (raw.slice(0, 72) + '…') : raw;
}

function cleanSenderDisplay(from) {
  const s = String(from || '').trim();
  const m = s.match(/^"?([^"<]+?)"?\s*<[^>]+>/);
  return (m && m[1] ? m[1].trim() : s.replace(/<[^>]+>/g, '').trim() || '未知发件人').slice(0, 26);
}

function normEmail(raw) {
  return String(raw || '').trim().toLowerCase();
}

function maskPassword(pw) {
  const s = String(pw || '');
  if (!s) return '';
  return s.length <= 4 ? '****' : ('****' + s.slice(-4));
}

function createMailParcelManager(options = {}) {
  const dataFile = String(options.dataFile || '');
  const photoDir = String(options.photoDir || (dataFile ? path.join(path.dirname(dataFile), 'parcel-photos') : ''));
  const aiService = options.aiService || null;
  const log = typeof options.log === 'function' ? options.log : () => {};
  const onUpdate = typeof options.onUpdate === 'function' ? options.onUpdate : () => {};
  const onAlert = typeof options.onAlert === 'function' ? options.onAlert : () => {};
  const onBankEmail = typeof options.onBankEmail === 'function' ? options.onBankEmail : null;

  let state = {
    config: { ...DEFAULT_CONFIG, gmailAccounts: [], labels: { ...DEFAULT_LABELS } },
    parcels: [],
    processedUidsByEmail: {}, // { [email]: number[] }
    pendingMailDigest: [],    // 待定时汇总汇报的新邮件队列 [{ ts, email, uid, alias, from, subject, snippet, category, destination, star }]
    lastDigestSlots: {},      // { 'YYYY-MM-DD@12:40': timestamp } 防重复推送
    lastMailCheckAt: 0,
    lastMailError: '',
    lastMailSummary: null,
  };

  const pendingArchivePlans = new Map(); // planId -> { createdAt, accounts: [{ email, alias, items }] }
  let mailTimer = null;
  let parcelTimer = null;
  let digestTimer = null;
  let checkingMail = false;
  let checkingParcels = false;
  let lastLoadedMtimeMs = 0;

  function load() {
    try {
      if (dataFile && fs.existsSync(dataFile)) {
        try { lastLoadedMtimeMs = fs.statSync(dataFile).mtimeMs || 0; } catch {}
        const j = JSON.parse(fs.readFileSync(dataFile, 'utf8').replace(/^\uFEFF/, '')) || {};
        const rawCfg = j.config || {};
        let accounts = Array.isArray(rawCfg.gmailAccounts) ? rawCfg.gmailAccounts.map((a) => ({
          id: String(a.id || ('gm_' + crypto.randomBytes(3).toString('hex'))),
          alias: String(a.alias || '').trim(),
          email: normEmail(a.email),
          appPassword: String(a.appPassword || '').replace(/\s+/g, ''),
          imapHost: String(a.imapHost || '').trim(),
          imapPort: Number(a.imapPort) > 0 ? Number(a.imapPort) : 0,
          enabled: a.enabled !== false,
          lastCheckAt: Number(a.lastCheckAt) || 0,
          lastError: String(a.lastError || ''),
        })).filter((a) => a.email) : [];

        // Backward-compat migrate legacy single gmailEmail/gmailAppPassword
        if (!accounts.length && rawCfg.gmailEmail && rawCfg.gmailAppPassword) {
          accounts.push({
            id: 'gm_' + crypto.randomBytes(3).toString('hex'),
            alias: '主邮箱',
            email: normEmail(rawCfg.gmailEmail),
            appPassword: String(rawCfg.gmailAppPassword).replace(/\s+/g, ''),
            enabled: true,
            lastCheckAt: Number(j.lastMailCheckAt) || 0,
            lastError: String(j.lastMailError || ''),
          });
        }

        const uidMap = (j.processedUidsByEmail && typeof j.processedUidsByEmail === 'object')
          ? { ...j.processedUidsByEmail }
          : {};
        if (Array.isArray(j.processedMailUids) && j.processedMailUids.length && accounts[0]) {
          uidMap[accounts[0].email] = j.processedMailUids.slice(-300);
        }

        state = {
          config: {
            ...DEFAULT_CONFIG,
            ...rawCfg,
            gmailAccounts: accounts,
            digestTimes: Array.isArray(rawCfg.digestTimes) && rawCfg.digestTimes.length
              ? rawCfg.digestTimes.map((t) => String(t || '').trim()).filter((t) => /^\d{1,2}:\d{2}$/.test(t))
              : [...DEFAULT_CONFIG.digestTimes],
            labels: { ...DEFAULT_LABELS, ...(rawCfg.labels || {}) },
          },
          parcels: Array.isArray(j.parcels) ? j.parcels : [],
          processedUidsByEmail: uidMap,
          pendingMailDigest: Array.isArray(j.pendingMailDigest) ? j.pendingMailDigest.slice(-500) : [],
          lastDigestSlots: (j.lastDigestSlots && typeof j.lastDigestSlots === 'object') ? { ...j.lastDigestSlots } : {},
          lastMailCheckAt: Number(j.lastMailCheckAt) || 0,
          lastMailError: String(j.lastMailError || ''),
          lastMailSummary: j.lastMailSummary || null,
        };
      }
    } catch (e) {
      log('mail-parcel load err: ' + ((e && e.message) || e));
    }
  }

  function save() {
    if (!dataFile) return;
    try {
      fs.mkdirSync(path.dirname(dataFile), { recursive: true });
      for (const k of Object.keys(state.processedUidsByEmail || {})) {
        if (Array.isArray(state.processedUidsByEmail[k])) {
          state.processedUidsByEmail[k] = state.processedUidsByEmail[k].slice(-300);
        }
      }
      fs.writeFileSync(dataFile, JSON.stringify(state, null, 2) + '\n', 'utf8');
      try { lastLoadedMtimeMs = fs.statSync(dataFile).mtimeMs || Date.now(); } catch {}
    } catch (e) {
      log('mail-parcel save err: ' + ((e && e.message) || e));
    }
  }

  function reloadIfDiskChanged() {
    if (!dataFile) return;
    try {
      if (!fs.existsSync(dataFile)) return;
      const mt = fs.statSync(dataFile).mtimeMs || 0;
      if (mt > lastLoadedMtimeMs + 50) {
        load();
      }
    } catch {}
  }

  load();

  function getActiveAccounts() {
    reloadIfDiskChanged();
    return (state.config.gmailAccounts || []).filter((a) => a.email && a.appPassword && a.enabled !== false);
  }

  function isGmailConfigured() {
    return getActiveAccounts().length > 0;
  }

  function findAccount(query) {
    const q = String(query || '').trim();
    const list = state.config.gmailAccounts || [];
    if (!q) return null;
    const ql = q.toLowerCase();
    const exact = list.find((a) => a.id === q || a.email === ql || (a.alias && a.alias.toLowerCase() === ql));
    if (exact) return exact;
    const numM = q.match(/^(?:第)?\s*(\d+)\s*(?:个|号)?$/);
    if (numM) {
      const idx = Number(numM[1]) - 1;
      if (idx >= 0 && idx < list.length) return list[idx];
    }
    return list.find((a) => a.email.includes(ql) || (a.alias && a.alias.toLowerCase().includes(ql))) || null;
  }

  function addOrUpdateGmailAccount({ email, appPassword = '', alias = '', imapHost = '', imapPort = 0, enabled = true } = {}) {
    const em = normEmail(email);
    if (!em || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(em)) {
      return { ok: false, error: '请输入有效的邮箱地址（支持 Gmail / QQ / 163 / 126 / iCloud / Yahoo JP 及自定义 IMAP）' };
    }
    const preset = resolveImapPreset(em, imapHost, imapPort);
    if (preset.unsupportedBasicAuth) {
      return { ok: false, error: preset.warning };
    }
    const cleanPw = String(appPassword || '').replace(/\s+/g, '');
    const list = state.config.gmailAccounts || [];
    const existing = list.find((a) => a.email === em);
    if (existing) {
      if (cleanPw) existing.appPassword = cleanPw;
      if (alias) existing.alias = String(alias).trim().slice(0, 24);
      if (imapHost) existing.imapHost = String(imapHost).trim();
      if (Number(imapPort) > 0) existing.imapPort = Number(imapPort);
      existing.enabled = enabled !== false;
      state.config.gmailEnabled = true;
      save();
      onUpdate(getSnapshot());
      scheduleTimers();
      return { ok: true, updated: true, provider: preset.provider, imapHost: preset.host, imapPort: preset.port, account: { ...existing, appPassword: '', maskedPassword: maskPassword(existing.appPassword) }, total: list.length };
    }
    if (!cleanPw || cleanPw.length < 6) {
      return { ok: false, error: '首次添加账号需要填写邮箱 IMAP 授权码或应用专用密码' };
    }
    const acc = {
      id: 'gm_' + crypto.randomBytes(3).toString('hex'),
      alias: String(alias || (list.length === 0 ? preset.provider : `${preset.provider}${list.length + 1}`)).trim().slice(0, 24),
      email: em,
      appPassword: cleanPw,
      imapHost: String(imapHost || '').trim(),
      imapPort: Number(imapPort) > 0 ? Number(imapPort) : 0,
      enabled: enabled !== false,
      lastCheckAt: 0,
      lastError: '',
    };
    list.push(acc);
    state.config.gmailAccounts = list;
    state.config.gmailEnabled = true;
    save();
    onUpdate(getSnapshot());
    scheduleTimers();
    return { ok: true, updated: false, provider: preset.provider, imapHost: preset.host, imapPort: preset.port, account: { ...acc, appPassword: '', maskedPassword: maskPassword(acc.appPassword) }, total: list.length };
  }

  function removeGmailAccount(query) {
    const acc = findAccount(query);
    if (!acc) return { ok: false, error: '未找到对应的已绑定邮箱' };
    state.config.gmailAccounts = (state.config.gmailAccounts || []).filter((a) => a.id !== acc.id);
    delete state.processedUidsByEmail[acc.email];
    save();
    onUpdate(getSnapshot());
    scheduleTimers();
    return { ok: true, removed: { email: acc.email, alias: acc.alias }, remaining: state.config.gmailAccounts.length };
  }

  function savePhotoBuffer(buf, ext = 'jpg', prefix = 'drop') {
    if (!photoDir || !buf || !buf.length) return '';
    try {
      fs.mkdirSync(photoDir, { recursive: true });
      const file = path.join(photoDir, `${prefix}_${Date.now()}_${crypto.randomBytes(3).toString('hex')}.${ext}`);
      fs.writeFileSync(file, buf);
      return file;
    } catch {
      return '';
    }
  }

  function getSnapshot() {
    reloadIfDiskChanged();
    const active = state.parcels.filter((p) => !p.done);
    const done = state.parcels.filter((p) => p.done).slice(0, 12);
    const safeAccounts = (state.config.gmailAccounts || []).map((a) => ({
      id: a.id,
      alias: a.alias || a.email.split('@')[0],
      email: a.email,
      enabled: a.enabled !== false,
      hasAppPassword: Boolean(a.appPassword),
      maskedPassword: maskPassword(a.appPassword),
      lastCheckAt: a.lastCheckAt || 0,
      lastError: a.lastError || '',
    }));
    const firstAcc = safeAccounts[0] || null;
    return {
      config: {
        ...state.config,
        gmailAccounts: safeAccounts,
        gmailEmail: firstAcc ? firstAcc.email : '',
        gmailAppPassword: '', // never expose raw password to renderer UI
        hasAppPassword: safeAccounts.some((a) => a.hasAppPassword),
        maskedPassword: firstAcc ? firstAcc.maskedPassword : '',
        gmailConfigured: isGmailConfigured(),
        accountCount: safeAccounts.length,
      },
      parcels: [...active, ...done].map((p) => ({
        ...p,
        carrierLabel: getCarrierInfo(p.carrier).label,
        statusLabel: statusLabel(p.status),
        trackUrl: getCarrierInfo(p.carrier).trackUrl(p.trackingNo),
      })),
      activeCount: active.length,
      pendingDigestCount: Array.isArray(state.pendingMailDigest) ? state.pendingMailDigest.length : 0,
      lastMailCheckAt: state.lastMailCheckAt,
      lastMailError: state.lastMailError,
      lastMailSummary: state.lastMailSummary,
    };
  }

  function saveConfig(patch = {}) {
    const next = {
      ...state.config,
      gmailAccounts: [...(state.config.gmailAccounts || [])],
      labels: { ...state.config.labels },
    };
    if (typeof patch.gmailEnabled === 'boolean') next.gmailEnabled = patch.gmailEnabled;
    if (typeof patch.voiceOnNewAuto === 'boolean') next.voiceOnNewAuto = patch.voiceOnNewAuto;
    if (typeof patch.voiceOnDuplicate === 'boolean') next.voiceOnDuplicate = patch.voiceOnDuplicate;
    if (typeof patch.voiceOnDelivery === 'boolean') next.voiceOnDelivery = patch.voiceOnDelivery;
    if (typeof patch.autoArchivePromo === 'boolean') next.autoArchivePromo = patch.autoArchivePromo;
    if (typeof patch.autoOrganizeNewMail === 'boolean') next.autoOrganizeNewMail = patch.autoOrganizeNewMail;
    if (typeof patch.markNewMailRead === 'boolean') next.markNewMailRead = patch.markNewMailRead;
    if (typeof patch.archiveAllScanned === 'boolean') next.archiveAllScanned = patch.archiveAllScanned;
    if (typeof patch.reportNewMailDigest === 'boolean') next.reportNewMailDigest = patch.reportNewMailDigest;
    if (typeof patch.digestScheduleEnabled === 'boolean') next.digestScheduleEnabled = patch.digestScheduleEnabled;
    if (Array.isArray(patch.digestTimes)) {
      const cleaned = patch.digestTimes.map((t) => String(t || '').trim()).filter((t) => /^\d{1,2}:\d{2}$/.test(t));
      if (cleaned.length) next.digestTimes = cleaned;
    }
    if (patch.homeSceneHint != null) next.homeSceneHint = String(patch.homeSceneHint).trim().slice(0, 200);
    if (patch.mailIntervalMinutes != null) {
      next.mailIntervalMinutes = Math.max(5, Math.min(180, Math.round(Number(patch.mailIntervalMinutes) || 15)));
    }
    if (patch.parcelIntervalMinutes != null) {
      next.parcelIntervalMinutes = Math.max(10, Math.min(240, Math.round(Number(patch.parcelIntervalMinutes) || 30)));
    }
    state.config = next;

    // Convenience: if caller passed gmailEmail (+ optional gmailAppPassword/gmailAlias), add or update that account!
    if (patch.gmailEmail && String(patch.gmailEmail).trim()) {
      addOrUpdateGmailAccount({
        email: patch.gmailEmail,
        appPassword: patch.gmailAppPassword || '',
        alias: patch.gmailAlias || '',
      });
      return getSnapshot();
    }

    save();
    onUpdate(getSnapshot());
    scheduleTimers();
    return getSnapshot();
  }

  function buildImapClient(acc, timeoutMs = 20000) {
    return new SimpleImapClient({
      host: acc.imapHost || '',
      port: acc.imapPort || 0,
      user: acc.email,
      password: acc.appPassword,
      timeoutMs,
    });
  }

  async function testSingleAccount(acc) {
    const client = buildImapClient(acc, 18000);
    try {
      await client.connect();
      await client.login();
      await client.selectBox('INBOX');
      const uids = await client.searchRecentUids(7);
      acc.lastError = '';
      return { ok: true, email: acc.email, alias: acc.alias, recentCount: uids.length };
    } catch (e) {
      const msg = (e && e.message) || '连接失败';
      acc.lastError = msg;
      return { ok: false, email: acc.email, alias: acc.alias, error: msg };
    } finally {
      await client.logout();
    }
  }

  async function testGmailConnection(targetQuery = '') {
    const targets = targetQuery
      ? [findAccount(targetQuery)].filter(Boolean)
      : getActiveAccounts();
    if (!targets.length) {
      return { ok: false, error: '尚未绑定任何 Gmail 邮箱与应用专用密码' };
    }
    const results = [];
    for (const acc of targets) {
      results.push(await testSingleAccount(acc));
    }
    const allOk = results.every((r) => r.ok);
    const firstErr = results.find((r) => !r.ok);
    state.lastMailError = firstErr ? `${firstErr.email}: ${firstErr.error}` : '';
    save();
    onUpdate(getSnapshot());
    if (results.length === 1) {
      return { ...results[0], results };
    }
    return {
      ok: allOk,
      results,
      email: results.map((r) => r.email).join(', '),
      recentCount: results.reduce((s, r) => s + (r.recentCount || 0), 0),
      error: firstErr ? `${firstErr.email} 连接失败：${firstErr.error}` : '',
    };
  }

  async function lookupParcelGoodsAcrossMailboxes({ preferredEmail = '', orderNo = '', trackingNo = '', senderName = '' } = {}) {
    const accounts = getActiveAccounts();
    if (!accounts.length) return null;
    const orderedAccounts = preferredEmail
      ? [...accounts.filter((a) => a.email === normEmail(preferredEmail)), ...accounts.filter((a) => a.email !== normEmail(preferredEmail))]
      : accounts;

    const cleanOrder = String(orderNo || '').trim();
    const cleanTrack = normalizeTrackingNo(trackingNo);
    const cleanSender = String(senderName || '').replace(/[^\p{L}\p{N}\u3040-\u30ff\u4e00-\u9fff\s-]/gu, '').trim().slice(0, 24);
    const isRealSummary = (sum) => Boolean(sum && !/未列品名/.test(sum) && !isGenericParcelItemName(sum));

    for (const acc of orderedAccounts) {
      const client = buildImapClient(acc, 16000);
      try {
        await client.connect();
        await client.login();
        const isGmail = /imap\.gmail\.com/i.test(client.host);
        let searchBox = 'INBOX';
        if (isGmail) {
          const boxes = await client.listBoxes().catch(() => []);
          const allBox = boxes.find((b) => /\\All\b/i.test(b.flags || ''));
          if (allBox && allBox.name) searchBox = allBox.name;
        }
        const candidateBoxes = isGmail
          ? [searchBox]
          : [
              (state.config.labels && state.config.labels.order) || DEFAULT_LABELS.order,
              'INBOX',
              (state.config.labels && state.config.labels.parcel) || DEFAULT_LABELS.parcel,
            ];

        const searchTerms = [
          cleanOrder ? { key: 'order', val: cleanOrder } : null,
          cleanTrack && cleanTrack.length >= 10 ? { key: 'track', val: cleanTrack } : null,
          cleanSender && cleanSender.length >= 2 && !/ヤマト|佐川|日本郵便|ラストワンマイル/.test(cleanSender)
            ? { key: 'sender', val: cleanSender }
            : null,
        ].filter(Boolean);

        for (const box of candidateBoxes) {
          try { await client.selectBox(box); } catch { continue; }
          for (const term of searchTerms) {
            let uids = [];
            try {
              const rawQ = isGmail
                ? (term.key === 'sender' ? `newer_than:21d "${term.val}" (注文 OR 確認 OR 購入 OR order)` : `"${term.val}"`)
                : term.val;
              const cmd = isGmail
                ? `UID SEARCH X-GM-RAW ${JSON.stringify(rawQ)}`
                : `UID SEARCH TEXT ${JSON.stringify(term.val)}`;
              const sr = await client.command(cmd, 'GOODS_SEARCH');
              for (const ln of sr.lines) {
                if (/^\*\s+SEARCH\b/i.test(ln)) {
                  uids.push(...ln.replace(/^\*\s+SEARCH\s*/i, '').trim().split(/\s+/).filter(Boolean).map(Number).filter(Number.isFinite));
                }
              }
            } catch {}
            if (!uids.length) continue;
            // Check earliest + latest matches (order confirmation is usually older than shipping notice!)
            const uniq = Array.from(new Set(uids)).sort((a, b) => a - b);
            const picks = uniq.length <= 4 ? uniq : [uniq[0], uniq[1], uniq[uniq.length - 2], uniq[uniq.length - 1]];
            for (const uid of picks) {
              try {
                const m = await client.fetchMessageByUid(uid);
                const sum = extractCargoSummaryFromEmail(m);
                if (isRealSummary(sum)) {
                  const firstGood = sum.split(' ／ ')[0].trim().slice(0, 48);
                  return {
                    cargoSummary: sum,
                    itemName: firstGood || sum.slice(0, 48),
                    matchedBy: term.key,
                    matchedEmail: acc.email,
                  };
                }
              } catch {}
            }
          }
        }
      } catch (e) {
        log(`lookupParcelGoods[${acc.email}] err: ${(e && e.message) || e}`);
      } finally {
        await client.logout();
      }
    }
    return null;
  }

  async function ensureParcelGoodsSummary(parcel, { orderNo = '' } = {}) {
    if (!parcel) return false;
    const needSummary = !parcel.cargoSummary || /未列品名/.test(parcel.cargoSummary);
    const needName = isGenericParcelItemName(parcel.itemName);
    if (!needSummary && !needName) return false;
    const resolvedOrder = orderNo || extractOrderNumberFromEmail({
      subject: parcel.gmailSubject || '',
      text: parcel.gmailSnippet || '',
    });
    const found = await lookupParcelGoodsAcrossMailboxes({
      preferredEmail: parcel.gmailAccount || '',
      orderNo: resolvedOrder,
      trackingNo: parcel.trackingNo || '',
      senderName: parcel.senderName || '',
    });
    if (!found) return false;
    if (found.cargoSummary && needSummary) parcel.cargoSummary = found.cargoSummary.slice(0, 180);
    if (found.itemName && needName) parcel.itemName = found.itemName.slice(0, 48);
    parcel.updatedAt = Date.now();
    save();
    onUpdate(getSnapshot());
    return true;
  }

  // ---------------- Parcel Management + Duplicate Roast ----------------
  function findParcelByTracking(trackingNo) {
    const no = normalizeTrackingNo(trackingNo);
    if (!no) return null;
    return state.parcels.find((p) => normalizeTrackingNo(p.trackingNo) === no) || null;
  }

  function findParcelByQuery(q) {
    const s = String(q || '').trim();
    if (!s) return null;
    const byId = state.parcels.find((p) => p.id === s);
    if (byId) return byId;
    const norm = normalizeTrackingNo(s);
    if (norm.length >= 6) {
      const byNo = state.parcels.find((p) => normalizeTrackingNo(p.trackingNo).includes(norm));
      if (byNo) return byNo;
    }
    const numM = s.match(/^(?:第)?\s*(\d+)\s*(?:个|件|条)?$/);
    if (numM) {
      const active = state.parcels.filter((p) => !p.done);
      const idx = Number(numM[1]) - 1;
      if (idx >= 0 && idx < active.length) return active[idx];
    }
    const low = s.toLowerCase();
    return state.parcels.find((p) => !p.done && (p.itemName || '').toLowerCase().includes(low)) || null;
  }

  async function addParcel({
    trackingNo = '',
    carrier = '',
    senderName = '',
    itemName = '',
    cargoSummary = '',
    etaDate = '',
    etaWindow = '',
    source = 'manual',
    gmailAccount = '',
    gmailUid = 0,
    gmailSubject = '',
    gmailFrom = '',
    gmailDate = '',
    gmailSnippet = '',
    dropLocation = '',
    dropPhotoPath = '',
    isDelivered = false,
    isOutForDelivery = false,
    skipLiveQuery = false,
    emitVoice = true,
  } = {}) {
    const no = normalizeTrackingNo(trackingNo);
    if (!no || no.length < 8) {
      return { ok: false, error: '无效单号，请输入至少 8 位字母或数字的快递追踪号。' };
    }

    const existing = findParcelByTracking(no);
    if (existing) {
      if (senderName && (!existing.senderName || /ヤマト運輸株式会社|佐川急便|日本郵便/.test(existing.senderName))) {
        existing.senderName = String(senderName).trim().slice(0, 36);
      }
      if (itemName && (!existing.itemName || /包裹$|お届け完了/.test(existing.itemName))) {
        existing.itemName = String(itemName).trim().slice(0, 48);
      }
      if (cargoSummary && (!existing.cargoSummary || /未列品名/.test(existing.cargoSummary))) {
        existing.cargoSummary = String(cargoSummary).trim().slice(0, 180);
      }
      if (etaDate && !existing.etaDate) existing.etaDate = String(etaDate).trim();
      if (etaWindow && !existing.etaWindow) existing.etaWindow = String(etaWindow).trim();
      if (dropLocation) existing.dropLocation = String(dropLocation).trim();
      if (dropPhotoPath) existing.dropPhotoPath = String(dropPhotoPath).trim();
      if (isDelivered) {
        existing.status = 'delivered';
        if (!existing.statusText) existing.statusText = '配達完了（邮件确认）';
      }
      if (gmailUid && !existing.gmailUid) existing.gmailUid = Number(gmailUid);
      if (gmailAccount && !existing.gmailAccount) existing.gmailAccount = String(gmailAccount).trim();
      if (gmailFrom && !existing.gmailFrom) existing.gmailFrom = String(gmailFrom).trim().slice(0, 80);
      if (gmailDate && !existing.gmailDate) existing.gmailDate = String(gmailDate).trim().slice(0, 60);
      if (gmailSnippet && !existing.gmailSnippet) existing.gmailSnippet = String(gmailSnippet).trim().slice(0, 1100);
      existing.updatedAt = Date.now();
      save();
      onUpdate(getSnapshot());

      const tail4 = no.slice(-4);
      const cLabel = getCarrierInfo(existing.carrier).label;
      let duplicateVoice = '';
      if (source === 'manual') {
        const acctHint = existing.gmailAccount ? `（${existing.gmailAccount.split('@')[0]}邮箱）` : '';
        if (existing.source === 'gmail_auto') {
          duplicateVoice = `主人～这个${cLabel}尾号${tail4}的「${existing.itemName}」我早就从你的 Gmail${acctHint} 里自动加进快递卡片啦！目前状态是${existing.statusText || statusLabel(existing.status)}，不用重复录入咯～`;
        } else {
          duplicateVoice = `主人，这个${cLabel}尾号${tail4}的「${existing.itemName}」你之前已经手动录过啦，我顺手帮你更新了备注，当前状态是${existing.statusText || statusLabel(existing.status)}～`;
        }
        if (emitVoice && state.config.voiceOnDuplicate) {
          onAlert({
            kind: 'parcel_duplicate',
            speak: true,
            voiceRaw: duplicateVoice,
            parcel: { ...existing },
          });
        }
      }
      return {
        ok: true,
        duplicate: true,
        existedSource: existing.source,
        duplicateVoice,
        parcel: { ...existing, carrierLabel: cLabel, statusLabel: statusLabel(existing.status), trackUrl: getCarrierInfo(existing.carrier).trackUrl(no) },
      };
    }

    const resolvedCarrier = (carrier && carrier !== 'auto') ? carrier : detectCarrier(no, `${itemName} ${gmailSubject}`);
    const cInfo = getCarrierInfo(resolvedCarrier);
    const parcel = {
      id: 'pkg_' + crypto.randomBytes(4).toString('hex'),
      trackingNo: no,
      carrier: resolvedCarrier,
      senderName: String(senderName || '').trim().slice(0, 36),
      itemName: String(itemName || (senderName ? `${senderName}包裹` : `${cInfo.label}包裹`)).trim().slice(0, 48),
      cargoSummary: String(cargoSummary || '').trim().slice(0, 180),
      source: source === 'gmail_auto' ? 'gmail_auto' : 'manual',
      gmailAccount: String(gmailAccount || '').trim(),
      status: isDelivered ? 'delivered' : (isOutForDelivery ? 'out_for_delivery' : 'pending'),
      statusText: isDelivered ? '配達完了（邮件通知）' : (isOutForDelivery ? '配達中（邮件通知）' : '已建档，等待物流刷新'),
      etaDate: String(etaDate || '').trim(),
      etaWindow: String(etaWindow || '').trim(),
      dropLocation: String(dropLocation || '').trim(),
      dropPhotoPath: String(dropPhotoPath || '').trim(),
      gmailUid: Number(gmailUid) || 0,
      gmailSubject: String(gmailSubject || '').slice(0, 90),
      gmailFrom: String(gmailFrom || '').slice(0, 80),
      gmailDate: String(gmailDate || '').slice(0, 60),
      gmailSnippet: String(gmailSnippet || '').slice(0, 1100),
      calendarSynced: false,
      done: false,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      lastTrackedAt: 0,
    };

    if (!skipLiveQuery && !isDelivered) {
      const live = await queryCarrierLive(resolvedCarrier, no);
      if (live && live.ok) {
        parcel.status = live.status;
        parcel.statusText = live.statusText;
        parcel.lastTrackedAt = Date.now();
      }
    }

    state.parcels.unshift(parcel);
    save();
    onUpdate(getSnapshot());

    // 规则 #14：推送快递通知前，若未拿到明确商品名/摘要，先反查邮箱补齐商品摘要再推送！
    if (emitVoice && (source === 'gmail_auto' || isGenericParcelItemName(parcel.itemName) || !parcel.cargoSummary)) {
      await ensureParcelGoodsSummary(parcel).catch(() => {});
    }

    if (emitVoice && source === 'gmail_auto' && state.config.voiceOnNewAuto) {
      const etaPart = parcel.etaDate ? `，预计${parcel.etaDate}${parcel.etaWindow ? ' ' + parcel.etaWindow : ''}送达` : '';
      const locPart = parcel.dropLocation ? `，${parcel.dropLocation}` : '';
      const fromPart = parcel.senderName ? `由${parcel.senderName}寄出的` : '';
      onAlert({
        kind: isDelivered ? 'parcel_delivered' : 'parcel_new_auto',
        speak: true,
        voiceRaw: isDelivered
          ? `主人！${fromPart}${cInfo.label}快递「${parcel.itemName}」已经送到啦${locPart}，快去看看吧！`
          : `主人～我刚从 Gmail 里自动抓到一个新快递：${fromPart}${cInfo.label}「${parcel.itemName}」${etaPart}，已经帮你加进快递卡片啦！`,
        pushTitle: isDelivered ? `📦 快递已送达 · ${parcel.itemName}` : `📦 自动抓到新快递 · ${parcel.itemName}`,
        pushBody: formatParcelLine(parcel),
        photoPath: parcel.dropPhotoPath || '',
        parcel: { ...parcel },
      });
    }

    return {
      ok: true,
      duplicate: false,
      parcel: { ...parcel, carrierLabel: cInfo.label, statusLabel: statusLabel(parcel.status), trackUrl: cInfo.trackUrl(no) },
    };
  }

  async function refreshParcel(idOrQuery, { emitAlerts = true } = {}) {
    const p = findParcelByQuery(idOrQuery);
    if (!p) return { ok: false, error: '未找到对应快递单号' };
    const prevStatus = p.status;
    const live = await queryCarrierLive(p.carrier, p.trackingNo);
    p.lastTrackedAt = Date.now();
    if (live && live.ok) {
      p.status = live.status;
      p.statusText = live.statusText;
      p.updatedAt = Date.now();
      save();
      onUpdate(getSnapshot());

      if (emitAlerts && prevStatus !== p.status && (p.status === 'out_for_delivery' || p.status === 'delivered' || p.status === 'exception')) {
        // 规则 #14：状态变更推送前先核验并反查邮箱补齐商品摘要
        await ensureParcelGoodsSummary(p).catch(() => {});
        const cLabel = getCarrierInfo(p.carrier).label;
        const msg = p.status === 'out_for_delivery'
          ? `主人注意！${cLabel}的「${p.itemName}」正在派送中（${p.statusText}），今天记得留意门铃或邮箱哦～`
          : p.status === 'delivered'
            ? `主人！${cLabel}的「${p.itemName}」显示已投递完成（${p.statusText}）${p.dropLocation ? '，推测位置：' + p.dropLocation : ''}，快去拿吧！`
            : `主人！${cLabel}的「${p.itemName}」投递异常（${p.statusText}），可能需要约再配达哦！`;
        onAlert({
          kind: p.status === 'delivered' ? 'parcel_delivered' : 'parcel_status',
          speak: Boolean(state.config.voiceOnDelivery),
          voiceRaw: msg,
          pushTitle: `📦 快递状态更新 · ${p.itemName}`,
          pushBody: formatParcelLine(p),
          parcel: { ...p },
        });
      }
      return { ok: true, parcel: { ...p, carrierLabel: getCarrierInfo(p.carrier).label, statusLabel: statusLabel(p.status), trackUrl: getCarrierInfo(p.carrier).trackUrl(p.trackingNo) } };
    }
    save();
    return { ok: false, reason: (live && live.reason) || '暂不支持自动查单或网络波动', parcel: p };
  }

  async function refreshAllParcels({ emitAlerts = true } = {}) {
    if (checkingParcels) return { ok: true, skipped: true, snapshot: getSnapshot() };
    checkingParcels = true;
    try {
      const targets = state.parcels.filter((p) => !p.done && p.status !== 'delivered');
      for (const p of targets) {
        await refreshParcel(p.id, { emitAlerts });
        await new Promise((r) => setTimeout(r, 900));
      }
      return { ok: true, count: targets.length, snapshot: getSnapshot() };
    } finally {
      checkingParcels = false;
    }
  }

  function markParcelDone(idOrQuery, done = true) {
    const p = findParcelByQuery(idOrQuery);
    if (!p) return { ok: false, error: '未找到对应快递' };
    p.done = Boolean(done);
    if (done && p.status !== 'delivered') p.status = 'delivered';
    p.updatedAt = Date.now();
    save();
    onUpdate(getSnapshot());
    return { ok: true, parcel: p };
  }

  function removeParcel(idOrQuery) {
    const p = findParcelByQuery(idOrQuery);
    if (!p) return { ok: false, error: '未找到对应快递' };
    state.parcels = state.parcels.filter((x) => x.id !== p.id);
    save();
    onUpdate(getSnapshot());
    return { ok: true, removed: p };
  }

  async function locateDeliveryPhoto({ buffer, mime = 'image/jpeg', parcelQuery = '', caption = '', emitVoice = true } = {}) {
    const vis = await analyzeDeliveryPhoto({
      aiService,
      buffer,
      mime,
      homeHint: state.config.homeSceneHint,
      emailText: caption,
    });
    if (!vis.ok) return vis;

    const ext = /png/i.test(mime) ? 'png' : /webp/i.test(mime) ? 'webp' : 'jpg';
    const savedPath = savePhotoBuffer(buffer, ext, 'drop');
    const locLine = `📍 ${vis.spot}（置信度${vis.confidence} · 约${vis.boxCount}件）：${vis.detail}`;

    let matched = parcelQuery ? findParcelByQuery(parcelQuery) : null;
    if (!matched) {
      matched = state.parcels.find((p) => !p.done && !p.dropLocation) || state.parcels.find((p) => !p.done) || null;
    }
    if (matched) {
      matched.dropLocation = locLine;
      if (savedPath) matched.dropPhotoPath = savedPath;
      matched.status = 'delivered';
      matched.updatedAt = Date.now();
      save();
      onUpdate(getSnapshot());
    }

    if (emitVoice && state.config.voiceOnDelivery) {
      const targetName = matched ? `「${matched.itemName}」` : '这个快递';
      onAlert({
        kind: 'parcel_photo_located',
        speak: true,
        voiceRaw: `主人～我看过快递员拍的照啦！${targetName}${vis.spokenSummary}，${vis.detail}`,
        parcel: matched ? { ...matched } : null,
      });
    }
    return { ok: true, ...vis, locLine, savedPath, matched };
  }

  // ---------------- Multi-Provider IMAP Inbox Scan + Archive Preview & Execute ----------------
  async function scanOneAccount(acc, { days = 10, maxMessages = 20, emitAlerts = true } = {}) {
    const client = buildImapClient(acc, 22000);
    const uidBucket = Array.isArray(state.processedUidsByEmail[acc.email]) ? state.processedUidsByEmail[acc.email] : [];
    state.processedUidsByEmail[acc.email] = uidBucket;

    try {
      await client.connect();
      await client.login();
      await client.selectBox('INBOX');
      const allUids = await client.searchRecentUids(days);
      const uids = allUids.slice(0, maxMessages);

      const planItems = [];
      const counts = { parcel: 0, order: 0, ticket: 0, bill: 0, schedule: 0, promo: 0, keep: 0 };
      const newParcels = [];
      const importantMailLines = [];
      const newMailReports = [];
      const isInitialBaseline = uidBucket.length === 0;

      for (const uid of uids) {
        let msg;
        try {
          msg = await client.fetchMessageByUid(uid);
        } catch (e) {
          log(`gmail[${acc.email}] fetch uid=${uid} err: ${(e && e.message) || e}`);
          continue;
        }
        const cls = classifyEmailRule(msg);
        counts[cls.category] = (counts[cls.category] || 0) + 1;
        if (onBankEmail) {
          try { onBankEmail(msg); } catch {}
        }

        const isNewUid = !uidBucket.includes(uid);
        if (isNewUid) uidBucket.push(uid);

        if (cls.category === 'parcel') {
          const ruleRes = extractParcelFromEmailRule(msg);
          const ext = await extractParcelWithAi({ aiService, msg, ruleRes });

          let dropLocation = ext.textDropSpot || '';
          let dropPhotoPath = '';

          if (cls.isDeliveryDone || ext.isDelivered) {
            let photoBuf = null;
            let photoMime = 'image/jpeg';
            if (msg.images && msg.images.length) {
              const bestImg = msg.images.slice().sort((a, b) => b.buffer.length - a.buffer.length)[0];
              if (bestImg && bestImg.buffer) {
                photoBuf = bestImg.buffer;
                photoMime = bestImg.mime || 'image/jpeg';
              }
            } else if (msg.imageUrls && msg.imageUrls.length) {
              for (const imgUrl of msg.imageUrls.slice(0, 4)) {
                if (/banner|campaign|app_|kuroneko|push|footer|header|promo/i.test(imgUrl)) continue;
                try {
                  const rImg = await fetch(imgUrl, { signal: AbortSignal.timeout(8000) });
                  if (!rImg.ok) continue;
                  const ct = String(rImg.headers.get('content-type') || '');
                  if (!/^image\//i.test(ct)) continue;
                  const buf = Buffer.from(await rImg.arrayBuffer());
                  if (buf.length >= 16384 && buf.length <= 5 * 1024 * 1024) {
                    photoBuf = buf;
                    photoMime = ct.split(';')[0].trim();
                    break;
                  }
                } catch {}
              }
            }
            if (photoBuf) {
              const loc = await analyzeDeliveryPhoto({
                aiService,
                buffer: photoBuf,
                mime: photoMime,
                homeHint: state.config.homeSceneHint,
                emailText: `${msg.subject}\n${(msg.text || '').slice(0, 400)}`,
              });
              if (loc && loc.ok && loc.isDeliveryPhoto) {
                dropLocation = `📍 ${loc.spot}（${loc.confidence}置信度）：${loc.detail}`;
                dropPhotoPath = savePhotoBuffer(photoBuf, /png/i.test(photoMime) ? 'png' : 'jpg', 'gmail_drop');
              }
            }
          }

          if (ext.found && ext.trackingNo) {
            const cleanSnippet = String(msg.text || '')
              .replace(/https?:\/\/\S{60,}/g, '[链接已省略]')
              .replace(/\r/g, '')
              .replace(/\n{3,}/g, '\n\n')
              .trim()
              .slice(0, 1000);
            const addRes = await addParcel({
              trackingNo: ext.trackingNo,
              carrier: ext.carrier,
              senderName: ext.senderName,
              itemName: ext.itemName,
              cargoSummary: ext.cargoSummary,
              etaDate: ext.etaDate,
              etaWindow: ext.etaWindow,
              source: 'gmail_auto',
              gmailAccount: acc.email,
              gmailUid: uid,
              gmailSubject: msg.subject,
              gmailFrom: msg.from,
              gmailDate: msg.date,
              gmailSnippet: cleanSnippet,
              dropLocation,
              dropPhotoPath,
              isDelivered: Boolean(cls.isDeliveryDone || ext.isDelivered),
              isOutForDelivery: Boolean(ext.isOutForDelivery),
              skipLiveQuery: false,
              emitVoice: Boolean(emitAlerts && isNewUid),
            });
            if (addRes.ok && !addRes.duplicate) newParcels.push(addRes.parcel);
          } else if (dropLocation && (cls.isDeliveryDone || ext.isDelivered) && isNewUid && emitAlerts) {
            onAlert({
              kind: 'parcel_delivered',
              speak: Boolean(state.config.voiceOnDelivery),
              voiceRaw: `主人！刚在${acc.alias || 'Gmail'}收到派送完成邮件「${(ext.itemName || msg.subject).slice(0, 20)}」，看图推测${dropLocation}`,
              pushTitle: `📦 快递已送达（识图定位）`,
              pushBody: `[${acc.alias || acc.email}] ${msg.subject}\n${dropLocation}`,
              photoPath: dropPhotoPath,
            });
          }
        }

        if (cls.category === 'bill' || cls.category === 'schedule' || cls.category === 'ticket') {
          importantMailLines.push(`⭐ [${acc.alias || acc.email.split('@')[0]} · ${cls.category === 'bill' ? '账单/官方' : '预约日程'}] ${(msg.subject || '(无主题)').slice(0, 44)}`);
        }

        // eBay 官方 Watchlist 异动邮件即时秒推（降价 / 卖家发 Offer / 即将结拍 / 已售罄下架，绕过 12:40/18:00 汇总延迟）
        if (isNewUid && !isInitialBaseline && emitAlerts && /@[^\s>]*ebay\./i.test(String(msg.from || ''))) {
          const ebSubj = String(msg.subject || '').trim();
          const ebBody = String(msg.text || '');
          const ebBlob = `${ebSubj}\n${ebBody.slice(0, 1200)}`;
          const isEbayWatchEvent = /(?:price\s*drop|lowered\s*the\s*price|sent\s*you\s*an\s*offer|special\s*offer|offer\s*from|ending\s*soon|item\s*you(?:'re|\s*are)\s*watching|out\s*of\s*stock|sold\s*out|has\s*ended|relisted|値下げ|オファー|ウォッチ|まもなく終了|終了しました|売り切れ)/i.test(ebBlob);
          if (isEbayWatchEvent) {
            const ebUrlM = ebBody.match(/https?:\/\/(?:www\.)?ebay\.[a-z.]+\/itm\/[^\s"'<>)]+/i);
            const ebPriceM = ebBlob.match(/(?:US\s*\$|\$|¥|￥|GBP\s*£|£|EUR\s*€|€)\s*[\d,]+(?:\.\d{1,2})?/i);
            const ebTag = /offer|オファー/i.test(ebBlob)
              ? '💸 卖家发来专属 Offer'
              : (/price\s*drop|lowered|値下げ/i.test(ebBlob)
                ? '📉 官方降价提醒'
                : (/sold|ended|out\s*of\s*stock|終了|売り切れ/i.test(ebBlob)
                  ? '🔴 商品已售罄/结拍'
                  : '⏳ 关注商品即将结拍'));
            onAlert({
              kind: 'ebay_watchlist_mail',
              speak: false,
              pushTitle: `🛍️ eBay 官方邮件盯梢 · ${ebTag}`,
              pushBody: `[${acc.alias || acc.email}] ${ebSubj}${ebPriceM ? `\n💰 邮件提及价格：${ebPriceM[0]}` : ''}\n${summarizeEmailSnippet(msg)}${ebUrlM ? `\n\n${ebUrlM[0]}` : ''}`,
            });
          }
        }

        const customLabel = (state.config.labels && state.config.labels[cls.category]) || cls.label;
        const accAlias = acc.alias || acc.email.split('@')[0];
        if (!cls.keepInInbox && customLabel) {
          planItems.push({
            uid,
            isNewUid,
            email: acc.email,
            alias: accAlias,
            subject: (msg.subject || '(无主题)').slice(0, 60),
            from: (msg.from || '').slice(0, 45),
            category: cls.category,
            label: customLabel,
            markSeen: cls.markSeen,
            star: cls.star,
          });
        } else if (cls.star) {
          planItems.push({
            uid,
            isNewUid,
            email: acc.email,
            alias: accAlias,
            subject: (msg.subject || '(无主题)').slice(0, 60),
            from: (msg.from || '').slice(0, 45),
            category: cls.category,
            label: '',
            markSeen: false,
            star: true,
          });
        }

        // 记录本轮探针发现的全新邮件（首次初始化建基线时不刷屏旧邮件）
        if (isNewUid && !isInitialBaseline) {
          const allArchiveLabel = customLabel || (state.config.labels && state.config.labels.other) || DEFAULT_LABELS.other;
          newMailReports.push({
            ts: Date.now(),
            email: acc.email,
            uid,
            alias: accAlias,
            from: cleanSenderDisplay(msg.from),
            subject: String(msg.subject || '(无主题)').slice(0, 54),
            snippet: summarizeEmailSnippet(msg),
            category: cls.category,
            targetLabel: (!cls.keepInInbox && customLabel) ? customLabel : (state.config.archiveAllScanned !== false ? allArchiveLabel : ''),
            markSeen: Boolean(state.config.markNewMailRead !== false || cls.markSeen),
            star: Boolean(cls.star),
            destination: '📥 保留在「收件箱」',
          });
        }
      }

      const movedUids = new Set();
      let autoArchivedPromo = 0;

      // 1) 新邮件即时变已读 + 安全分类移动归档（严格仅 UID STORE \Seen / \Flagged + UID MOVE，绝不删邮件！）
      if (state.config.autoOrganizeNewMail && newMailReports.length) {
        const moveGroups = new Map(); // label|markSeen|star -> { label, markSeen, star, uids: [] }
        const flagOnlyGroups = new Map(); // markSeen|star -> { markSeen, star, uids: [] }
        for (const item of newMailReports) {
          const shouldMove = Boolean(item.targetLabel) && (
            state.config.archiveAllScanned !== false || ['promo', 'parcel', 'order', 'ticket'].includes(item.category)
          );
          if (shouldMove) {
            const gk = `${item.targetLabel}|${item.markSeen ? '1' : '0'}|${item.star ? '1' : '0'}`;
            if (!moveGroups.has(gk)) moveGroups.set(gk, { label: item.targetLabel, markSeen: item.markSeen, star: item.star, uids: [] });
            moveGroups.get(gk).uids.push(item.uid);
          } else if (item.markSeen || item.star) {
            const fk = `${item.markSeen ? '1' : '0'}|${item.star ? '1' : '0'}`;
            if (!flagOnlyGroups.has(fk)) flagOnlyGroups.set(fk, { markSeen: item.markSeen, star: item.star, uids: [] });
            flagOnlyGroups.get(fk).uids.push(item.uid);
          }
        }
        for (const grp of moveGroups.values()) {
          if (!grp.uids.length) continue;
          try {
            await client.archiveMoveUids(grp.uids, grp.label, { markSeen: grp.markSeen, addStar: grp.star });
            for (const u of grp.uids) movedUids.add(u);
          } catch (e) {
            log(`gmail[${acc.email}] autoOrganize move ${grp.label} err: ${(e && e.message) || e}`);
          }
        }
        for (const fgrp of flagOnlyGroups.values()) {
          if (!fgrp.uids.length) continue;
          try {
            await client.archiveMoveUids(fgrp.uids, '', { markSeen: fgrp.markSeen, addStar: fgrp.star });
          } catch (e) {
            log(`gmail[${acc.email}] autoOrganize flag err: ${(e && e.message) || e}`);
          }
        }
        for (const item of newMailReports) {
          const flagsTag = [item.markSeen ? '已读' : '', item.star ? '⭐' : ''].filter(Boolean).join('');
          if (movedUids.has(item.uid)) {
            item.destination = `📁 移入「${item.targetLabel}」${flagsTag ? '（' + flagsTag + '）' : ''}`;
            if (item.category === 'promo') autoArchivedPromo += 1;
          } else if (item.star) {
            item.destination = `⭐ 保留在「收件箱（${flagsTag || '已标星'}）」`;
          } else if (item.markSeen) {
            item.destination = '📥 保留在「收件箱（已读）」';
          } else {
            item.destination = '📥 保留在「收件箱」';
          }
        }
      }

      // 2) 兼容纯促销批量自动归档开关（针对历史残留未移动的促销邮件）
      if (state.config.autoArchivePromo) {
        const promoUids = planItems.filter((x) => x.category === 'promo' && !movedUids.has(x.uid)).map((x) => x.uid);
        if (promoUids.length) {
          await client.archiveMoveUids(promoUids, state.config.labels.promo || DEFAULT_LABELS.promo, { markSeen: true });
          for (const u of promoUids) movedUids.add(u);
          autoArchivedPromo += promoUids.length;
        }
      }

      acc.lastCheckAt = Date.now();
      acc.lastError = '';
      const actionable = planItems.filter((x) => !movedUids.has(x.uid));
      return {
        ok: true,
        email: acc.email,
        alias: acc.alias || acc.email.split('@')[0],
        scanned: uids.length,
        counts,
        newParcels,
        importantMailLines,
        newMailReports,
        planItems: actionable,
        autoArchivedPromo,
      };
    } catch (e) {
      const msg = (e && e.message) || '连接失败';
      acc.lastError = msg;
      return { ok: false, email: acc.email, alias: acc.alias || acc.email.split('@')[0], error: msg, scanned: 0, newParcels: [], importantMailLines: [], newMailReports: [], planItems: [], autoArchivedPromo: 0 };
    } finally {
      await client.logout();
    }
  }

  async function scanGmailInbox({ targetEmail = '', days = 10, maxMessages = 20, createArchivePlan = true, emitAlerts = true } = {}) {
    const accounts = targetEmail
      ? [findAccount(targetEmail)].filter(Boolean)
      : getActiveAccounts();
    if (!accounts.length) {
      return { ok: false, notConfigured: true, error: '尚未绑定 Gmail 邮箱与 16 位应用专用密码。请先用 /mail_setup <邮箱> <16位密码> [别名] 添加（支持绑定多个 Gmail）。' };
    }
    if (checkingMail) return { ok: false, error: '正在巡检邮箱中，请稍候片刻～' };
    checkingMail = true;
    try {
      const accountReports = [];
      let totalScanned = 0;
      const allNewParcels = [];
      const allImportant = [];
      const allNewMailReports = [];
      const allPlanItems = [];
      let totalAutoPromo = 0;

      for (const acc of accounts) {
        const rep = await scanOneAccount(acc, { days, maxMessages, emitAlerts });
        accountReports.push(rep);
        totalScanned += rep.scanned || 0;
        allNewParcels.push(...(rep.newParcels || []));
        allImportant.push(...(rep.importantMailLines || []));
        allNewMailReports.push(...(rep.newMailReports || []));
        allPlanItems.push(...(rep.planItems || []));
        totalAutoPromo += rep.autoArchivedPromo || 0;
      }

      // 新邮件摘要汇报：定时汇总模式（默认 12:40 & 18:00 两次汇报防刷屏）或即时推送模式
      if (emitAlerts && state.config.reportNewMailDigest !== false && allNewMailReports.length > 0) {
        if (state.config.digestScheduleEnabled !== false) {
          if (!Array.isArray(state.pendingMailDigest)) state.pendingMailDigest = [];
          const existingKeys = new Set(state.pendingMailDigest.map((x) => `${x.email || x.alias}:${x.uid}`));
          for (const item of allNewMailReports) {
            const k = `${item.email || item.alias}:${item.uid}`;
            if (existingKeys.has(k)) continue;
            existingKeys.add(k);
            state.pendingMailDigest.push({
              ts: item.ts || Date.now(),
              email: item.email || '',
              uid: item.uid,
              alias: item.alias,
              from: item.from,
              subject: item.subject,
              snippet: item.snippet,
              category: item.category,
              destination: item.destination,
              star: Boolean(item.star),
            });
          }
          if (state.pendingMailDigest.length > 500) {
            state.pendingMailDigest = state.pendingMailDigest.slice(-500);
          }
          log(`mail-parcel queued ${allNewMailReports.length} new mail(s) for scheduled digest (pending=${state.pendingMailDigest.length})`);
        } else {
          const capped = allNewMailReports.slice(0, 8);
          const allPromoOnly = allNewMailReports.every((m) => m.category === 'promo');
          const lines = capped.map((m, idx) => (
            `${idx + 1}. [${m.alias}] ${m.from} — ${m.subject}\n`
            + `   摘要：${m.snippet}\n`
            + `   去向：${m.destination}`
          ));
          if (allNewMailReports.length > capped.length) {
            lines.push(`…其余 ${allNewMailReports.length - capped.length} 封新邮件已按同样规则分类处理。`);
          }
          try {
            onAlert({
              kind: 'new_mail_digest',
              speak: false,
              silent: allPromoOnly,
              pushTitle: `📬 收到 ${allNewMailReports.length} 封新邮件 · 已自动分类整理（0 删除）`,
              pushBody: lines.join('\n\n'),
            });
          } catch {}
        }
      }

      const anyOk = accountReports.some((r) => r.ok);
      const errors = accountReports.filter((r) => !r.ok).map((r) => `${r.email}: ${r.error}`);

      let planId = '';
      if (createArchivePlan && allPlanItems.length) {
        planId = 'mp_' + crypto.randomBytes(4).toString('hex');
        pendingArchivePlans.set(planId, {
          planId,
          createdAt: Date.now(),
          items: allPlanItems,
        });
        for (const [k, v] of pendingArchivePlans.entries()) {
          if (Date.now() - v.createdAt > 45 * 60 * 1000) pendingArchivePlans.delete(k);
        }
      }

      state.lastMailCheckAt = Date.now();
      state.lastMailError = errors.join('；');
      state.lastMailSummary = {
        accountCount: accounts.length,
        scanned: totalScanned,
        newParcelCount: allNewParcels.length,
        importantCount: allImportant.length,
        autoArchivedPromo: totalAutoPromo,
      };
      save();
      onUpdate(getSnapshot());

      return {
        ok: anyOk,
        error: anyOk ? '' : (errors.join('；') || '巡检失败'),
        accountReports,
        scanned: totalScanned,
        newParcels: allNewParcels,
        importantMailLines: allImportant.slice(0, 10),
        planId,
        planItems: allPlanItems,
        autoArchivedPromo: totalAutoPromo,
      };
    } finally {
      checkingMail = false;
    }
  }

  async function executeArchivePlan(planId) {
    const plan = pendingArchivePlans.get(String(planId || ''));
    if (!plan) return { ok: false, error: '该归档预览已过期或已执行，请重新发 /mail_clean 生成最新预览～' };

    const byEmail = new Map();
    for (const it of plan.items) {
      const em = normEmail(it.email);
      if (!byEmail.has(em)) byEmail.set(em, []);
      byEmail.get(em).push(it);
    }

    let totalMoved = 0;
    let totalStar = 0;
    const details = [];
    const errors = [];

    for (const [em, items] of byEmail.entries()) {
      const acc = findAccount(em);
      if (!acc || !acc.appPassword) {
        errors.push(`${em}: 账号已移除`);
        continue;
      }
      const client = buildImapClient(acc, 25000);
      try {
        await client.connect();
        await client.login();
        await client.selectBox('INBOX');

        const byLabel = new Map();
        const starOnly = [];
        for (const it of items) {
          if (it.label) {
            const key = `${it.label}::${it.markSeen ? '1' : '0'}`;
            if (!byLabel.has(key)) byLabel.set(key, { label: it.label, markSeen: it.markSeen, uids: [] });
            byLabel.get(key).uids.push(it.uid);
          } else if (it.star) {
            starOnly.push(it.uid);
          }
        }

        const header = byEmail.size > 1 ? `📧 ${acc.alias || acc.email}：` : '';
        if (header) details.push(header);
        for (const grp of byLabel.values()) {
          await client.archiveMoveUids(grp.uids, grp.label, { markSeen: grp.markSeen });
          totalMoved += grp.uids.length;
          details.push(`• ${grp.label}：${grp.uids.length} 封`);
        }
        if (starOnly.length) {
          await client.archiveMoveUids(starOnly, '', { addStar: true });
          totalStar += starOnly.length;
          details.push(`• ⭐ 留收件箱加星重要邮件：${starOnly.length} 封`);
        }
      } catch (e) {
        errors.push(`${em}: ${(e && e.message) || '归档失败'}`);
      } finally {
        await client.logout();
      }
    }

    pendingArchivePlans.delete(planId);
    onUpdate(getSnapshot());
    if (errors.length && !totalMoved && !totalStar) {
      return { ok: false, error: errors.join('；') };
    }
    return { ok: true, totalMoved, starCount: totalStar, details, warnings: errors };
  }

  function cancelArchivePlan(planId) {
    const existed = pendingArchivePlans.delete(String(planId || ''));
    return { ok: true, existed };
  }

  function getArchivePlanSnapshot(planId) {
    const plan = pendingArchivePlans.get(String(planId || ''));
    if (!plan) return { ok: false, error: '该归档预览已过期或已执行，请重新发 /mail_clean 生成最新预览～' };
    const lines = ['📋 本次待整理邮件快照明细（尚未执行移动）：'];
    const byAcct = new Map();
    for (const it of plan.items) {
      const k = `${it.alias || it.email}（${it.email}）`;
      if (!byAcct.has(k)) byAcct.set(k, []);
      byAcct.get(k).push(it);
    }
    for (const [acctTitle, items] of byAcct.entries()) {
      lines.push(`\n📧 ${acctTitle}`);
      items.slice(0, 22).forEach((it, idx) => {
        const dst = it.label ? `→ ${it.label.replace(/^大肥鱼归档\//, '')}` : '→ ⭐留收件箱加星';
        const sender = String(it.from || '').replace(/<[^>]+>/g, '').replace(/["']/g, '').trim().slice(0, 24);
        lines.push(`${idx + 1}. ${it.subject || '(无主题)'}\n   发件：${sender || '未知'} ｜ ${dst}`);
      });
      if (items.length > 22) lines.push(`…其余 ${items.length - 22} 封略`);
    }
    return { ok: true, text: lines.join('\n'), count: plan.items.length };
  }

  async function getParcelEmailSnapshot(idOrQuery) {
    reloadIfDiskChanged();
    const p = findParcelByQuery(idOrQuery);
    if (!p) return { ok: false, error: '未找到对应快递记录' };
    if (!p.gmailSnippet && p.gmailAccount && p.gmailUid) {
      const acc = findAccount(p.gmailAccount);
      if (acc && acc.appPassword) {
        const client = buildImapClient(acc, 18000);
        try {
          await client.connect();
          await client.login();
          const boxesToTry = ['INBOX', (state.config.labels && state.config.labels.parcel) || DEFAULT_LABELS.parcel];
          let fetched = null;
          for (const bx of boxesToTry) {
            try {
              await client.selectBox(bx);
              const m = await client.fetchMessageByUid(p.gmailUid);
              if (m && (m.subject || m.text)) { fetched = m; break; }
            } catch {}
          }
          if (fetched) {
            p.gmailSubject = p.gmailSubject || String(fetched.subject || '').slice(0, 90);
            p.gmailFrom = p.gmailFrom || String(fetched.from || '').slice(0, 80);
            p.gmailDate = p.gmailDate || String(fetched.date || '').slice(0, 60);
            p.gmailSnippet = String(fetched.text || '')
              .replace(/https?:\/\/\S{60,}/g, '[链接已省略]')
              .replace(/\r/g, '')
              .replace(/\n{3,}/g, '\n\n')
              .trim()
              .slice(0, 1000);
            save();
            onUpdate(getSnapshot());
          }
        } catch (e) {
          log('parcel email snapshot fetch err: ' + ((e && e.message) || e));
        } finally {
          await client.logout();
        }
      }
    }
    if (!p.gmailSnippet && !p.gmailSubject) {
      return { ok: false, error: '该快递是手动录入的，没有关联的 Gmail 原邮件哦～' };
    }
    const headerLines = [
      `📄 原邮件快照｜${p.senderName ? '【' + p.senderName + '】' : ''}${p.itemName}（${p.trackingNo}）`,
      p.gmailAccount ? `• 收件邮箱：${p.gmailAccount}` : '',
      p.gmailFrom ? `• 发件人：${p.gmailFrom}` : '',
      p.gmailSubject ? `• 主题：${p.gmailSubject}` : '',
      p.gmailDate ? `• 时间：${p.gmailDate}` : '',
    ].filter(Boolean);
    const body = p.gmailSnippet ? `\n────────────\n${p.gmailSnippet}` : '\n（原邮件已被移出或暂无正文缓存）';
    return { ok: true, text: headerLines.join('\n') + body, parcel: p };
  }

  async function hydrateParcelSummaries() {
    reloadIfDiskChanged();
    const need = state.parcels.filter((p) => !p.done && (!p.cargoSummary || !p.senderName) && p.gmailAccount && p.gmailUid);
    if (!need.length) return 0;
    let updated = 0;
    const byAcct = new Map();
    for (const p of need) {
      if (!byAcct.has(p.gmailAccount)) byAcct.set(p.gmailAccount, []);
      byAcct.get(p.gmailAccount).push(p);
    }
    for (const [em, list] of byAcct.entries()) {
      const acc = findAccount(em);
      if (!acc || !acc.appPassword) continue;
      const client = buildImapClient(acc, 18000);
      try {
        await client.connect();
        await client.login();
        const boxes = ['INBOX', (state.config.labels && state.config.labels.parcel) || DEFAULT_LABELS.parcel];
        for (const p of list) {
          let fetched = null;
          for (const bx of boxes) {
            try {
              await client.selectBox(bx);
              const m = await client.fetchMessageByUid(p.gmailUid);
              if (m && (m.subject || m.text)) { fetched = m; break; }
            } catch {}
          }
          if (fetched) {
            const rule = extractParcelFromEmailRule(fetched);
            const sum = extractCargoSummaryFromEmail(fetched);
            if (rule.senderName && (!p.senderName || /ヤマト運輸株式会社/.test(p.senderName))) p.senderName = rule.senderName;
            if (!p.senderName && fetched.from) p.senderName = String(fetched.from).replace(/<[^>]+>/g, '').replace(/["']/g, '').trim().slice(0, 36);
            if (sum) {
              p.cargoSummary = sum;
              if (!p.itemName || /^(?:の商品が発送されました|商品発送の|お荷物お届け完了|ヨドバシ・ドット・コム：商品出荷)/.test(p.itemName)) {
                const firstGood = sum.split(' ／ ')[0].replace(/\s*×\d+$/, '').trim();
                if (firstGood && !/未列品名/.test(firstGood)) p.itemName = firstGood.slice(0, 42);
              }
            }
            if (!p.gmailFrom && fetched.from) p.gmailFrom = String(fetched.from).slice(0, 80);
            if (!p.gmailDate && fetched.date) p.gmailDate = String(fetched.date).slice(0, 60);
            if (!p.gmailSnippet && fetched.text) {
              p.gmailSnippet = String(fetched.text).replace(/https?:\/\/\S{60,}/g, '[链接已省略]').replace(/\r/g, '').replace(/\n{3,}/g, '\n\n').trim().slice(0, 1000);
            }
            p.updatedAt = Date.now();
            updated++;
          }
        }
      } catch (e) {
        log('hydrateParcelSummaries err: ' + ((e && e.message) || e));
      } finally {
        await client.logout();
      }
    }
    if (updated > 0) {
      save();
      onUpdate(getSnapshot());
    }
    return updated;
  }

  // ---------------- Formatters ----------------
  function resolveOrderGroupKey(p) {
    if (!p || typeof p !== 'object') return '';
    const direct = String(p.orderNo || p.orderGroup || '').trim();
    if (direct) return direct.toUpperCase();
    const blob = `${p.itemName || ''} ${p.gmailSubject || ''} ${p.cargoSummary || ''}`;
    const mHash = blob.match(/#[A-Z]{2,10}\d{3,12}/i);
    if (mHash) return mHash[0].toUpperCase();
    const mAmz = blob.match(/\b\d{3}-\d{7}-\d{7}\b/);
    if (mAmz) return mAmz[0];
    const mRak = blob.match(/\b\d{6}-\d{8}-\d{10}\b/);
    if (mRak) return mRak[0];
    return '';
  }

  function formatParcelLine(p, idx = null) {
    const cLabel = getCarrierInfo(p.carrier).label;
    const st = p.statusText || statusLabel(p.status);
    const srcTag = p.source === 'gmail_auto' ? '✉️自动' : '✍️手动';
    const sender = p.senderName ? p.senderName : (p.gmailFrom ? String(p.gmailFrom).replace(/<[^>]+>/g, '').replace(/["']/g, '').trim().slice(0, 28) : '未标注');
    const eta = p.etaDate ? `｜预计 ${p.etaDate}${p.etaWindow ? ' ' + p.etaWindow : ''}` : '';
    const cargo = p.cargoSummary ? `\n   货物摘要：${p.cargoSummary}` : '';
    const loc = p.dropLocation ? `\n   ${p.dropLocation}` : '';
    const prefix = idx != null ? `${idx + 1}. ` : '• ';
    return `${prefix}[${cLabel} · ${srcTag}] ${p.itemName}（${p.trackingNo}）\n   发出方：${sender} ｜ 状态：${st}${eta}${cargo}${loc}`;
  }

  function formatParcelsBriefText({ includeDone = false } = {}) {
    reloadIfDiskChanged();
    const list = includeDone ? state.parcels : state.parcels.filter((p) => !p.done);
    if (!list.length) {
      return '当前没有已拉取的在途快递。\n• 手动录入：/pkg_add <单号> [商品名]\n• 自动抓单：发 /mail_clean 或等待每 15 分钟自动扫 Gmail 发货邮件！';
    }

    // Group split-shipment sub-packages sharing the same order number into one visual Order Collection!
    const keyCounts = new Map();
    for (const p of list) {
      const k = resolveOrderGroupKey(p);
      if (k) keyCounts.set(k, (keyCounts.get(k) || 0) + 1);
    }

    const blocks = [];
    const emittedGroups = new Set();
    let displayIdx = 0;

    for (const p of list) {
      const k = resolveOrderGroupKey(p);
      if (k && (keyCounts.get(k) || 0) >= 2) {
        if (emittedGroups.has(k)) continue;
        emittedGroups.add(k);
        const members = list.filter((x) => resolveOrderGroupKey(x) === k);
        const firstSender = members.find((x) => x.senderName)?.senderName || '同一订单分箱';
        const delivCnt = members.filter((x) => x.status === 'delivered' || x.done).length;
        const transitCnt = members.length - delivCnt;
        const progParts = [];
        if (delivCnt > 0) progParts.push(`${delivCnt} 箱已达`);
        if (transitCnt > 0) progParts.push(`${transitCnt} 箱在途/待发`);
        const lines = [`${displayIdx + 1}. 📦 集合订单 ${k}（${firstSender} · 共 ${members.length} 箱：${progParts.join(' / ')}）`];
        members.forEach((m, mi) => {
          const branch = mi === members.length - 1 ? '└─' : '├─';
          const cont = mi === members.length - 1 ? '   ' : '│  ';
          const cLabel = getCarrierInfo(m.carrier).label;
          const st = m.statusText || statusLabel(m.status);
          const eta = m.etaDate ? `｜预计 ${m.etaDate}` : '';
          lines.push(`   ${branch} [箱 ${mi + 1}/${members.length} · ${cLabel}] ${m.itemName}（${m.trackingNo}）`);
          lines.push(`   ${cont}状态：${st}${eta}`);
        });
        blocks.push(lines.join('\n'));
        displayIdx += 1;
      } else {
        blocks.push(formatParcelLine(p, displayIdx));
        displayIdx += 1;
      }
    }
    return blocks.join('\n\n');
  }

  function formatArchivePreviewText(scanRes) {
    if (!scanRes || !scanRes.ok) return `⚠️ Gmail 巡检失败：${(scanRes && scanRes.error) || '未知错误'}`;
    const reports = Array.isArray(scanRes.accountReports) ? scanRes.accountReports : [];
    const acctHead = reports.length > 1
      ? `✉️ 已同时巡检 ${reports.length} 个 Gmail 邮箱（共扫描 ${scanRes.scanned} 封）：\n`
        + reports.map((r) => `• ${r.alias}（${r.email}）：${r.ok ? `${r.scanned} 封` : `⚠️ ${r.error}`}`).join('\n')
      : `✉️ Gmail 收件箱巡检完成（近 10 天共扫描 ${scanRes.scanned} 封）`;

    const lines = [acctHead];
    if (scanRes.newParcels && scanRes.newParcels.length) {
      lines.push(`\n📦 新自动抓入快递卡片 ${scanRes.newParcels.length} 件：`);
      scanRes.newParcels.forEach((p) => lines.push(`• ${p.senderName ? '【' + p.senderName + '】' : ''}${p.itemName}（${getCarrierInfo(p.carrier).label} ${p.trackingNo}${p.etaDate ? ' · 预计' + p.etaDate : ''}）`));
    }
    if (scanRes.importantMailLines && scanRes.importantMailLines.length) {
      lines.push('\n⭐ 重要邮件（保留在收件箱）：');
      lines.push(...scanRes.importantMailLines);
    }

    const toMove = (scanRes.planItems || []).filter((x) => x.label);
    if (toMove.length) {
      lines.push('\n🗂 建议新建/移入归档文件夹（安全移出收件箱，绝不删除）：');
      if (reports.length > 1) {
        const byAcct = new Map();
        for (const it of toMove) {
          const k = `${it.alias}（${it.email}）`;
          if (!byAcct.has(k)) byAcct.set(k, {});
          const m = byAcct.get(k);
          m[it.label] = (m[it.label] || 0) + 1;
        }
        for (const [acctTitle, lblMap] of byAcct.entries()) {
          lines.push(`📧 ${acctTitle}`);
          for (const [lbl, cnt] of Object.entries(lblMap)) {
            lines.push(`  • ${lbl}：${cnt} 封`);
          }
        }
      } else {
        const byLbl = {};
        for (const it of toMove) byLbl[it.label] = (byLbl[it.label] || 0) + 1;
        for (const [lbl, cnt] of Object.entries(byLbl)) {
          lines.push(`• ${lbl}：${cnt} 封`);
        }
      }
      lines.push('\n点击下方「✅ 确认一键归档」即刻整理，点「❌ 取消」则保持原样。');
    } else {
      lines.push('\n✨ 收件箱已经很干净，暂无需要归档的推广/历史邮件！');
    }
    return lines.join('\n');
  }

  // ---------------- Scheduled Mail Digest (e.g. 12:40 & 18:00) ----------------
  function isCriticalDigestItem(it) {
    if (!it) return false;
    if (it.category === 'bill' || it.category === 'ticket') return true;
    const blob = `${it.subject || ''} ${it.snippet || ''} ${it.from || ''}`;
    return /重要|緊急|至急|未納|引き落とし不可|引き落とし失敗|不正アクセス|ロック|利用停止|利用制限|期限|催促|督促|異常|請求書|パスポート|ビザ|在留|税金|納税|確定申告|面接|合格|欠航|運休|返金不可|セキュリティ警告|security alert|action required|overdue|suspended/i.test(blob);
  }

  function formatScheduledDigestReport(items, slotLabel = '') {
    const list = Array.isArray(items) ? items : [];
    if (!list.length) return { title: '', body: '', allPromoOnly: true, criticalItems: [], criticalVoice: '', shortCounts: '' };

    const catOrder = ['bill', 'ticket', 'schedule', 'parcel', 'order', 'keep', 'promo'];
    const catNames = { bill: '💳账单/重要', ticket: '🚄车票行程', schedule: '📅日程', parcel: '📦快递', order: '🛒订单', keep: '🗂常规', promo: '📢推广' };
    const counts = {};
    for (const it of list) {
      const c = catNames[it.category] ? it.category : 'keep';
      counts[c] = (counts[c] || 0) + 1;
    }
    const statBar = catOrder.filter((c) => counts[c] > 0).map((c) => `${catNames[c]} ${counts[c]} 封`).join(' · ');

    const criticalItems = list.filter((it) => it.category !== 'promo' && isCriticalDigestItem(it));
    const regularNonPromo = list.filter((it) => it.category !== 'promo' && !isCriticalDigestItem(it));
    const promos = list.filter((it) => it.category === 'promo');

    const countParts = [];
    if (criticalItems.length) countParts.push(`特别重要 ${criticalItems.length} 封`);
    if (regularNonPromo.length) countParts.push(`常规/业务 ${regularNonPromo.length} 封`);
    if (promos.length) countParts.push(`推广/通知 ${promos.length} 封`);
    const shortCounts = countParts.join('、') || `共 ${list.length} 封`;

    const lines = [
      `📊 简报：${shortCounts}（共 ${list.length} 封，已全部已读归档，0 删除）`,
      `🗂 明细分类：${statBar}`,
    ];

    // Only expand details for truly critical/urgent emails; keep regular & promo strictly as counts!
    if (criticalItems.length) {
      lines.push('');
      lines.push('🚨 特别重要邮件（建议留意）：');
      criticalItems.slice(0, 6).forEach((m, idx) => {
        lines.push(`${idx + 1}. [${m.alias}] ${m.from} — ${m.subject}${m.snippet ? `\n   摘要：${String(m.snippet).slice(0, 90)}` : ''}`);
      });
      if (criticalItems.length > 6) {
        lines.push(`…其余 ${criticalItems.length - 6} 封重要邮件请打开邮箱查看。`);
      }
    } else {
      lines.push('✨ 本次无特别重要邮件，就不念长列表打扰你啦～');
    }

    const slotTag = slotLabel ? `（${slotLabel}）` : '';
    const title = `📬 邮件归档简报${slotTag} · ${shortCounts}`;

    let criticalVoice = '';
    if (criticalItems.length > 0) {
      const first = criticalItems[0];
      const subj = String(first.subject || '').replace(/【[^】]*】/g, '').trim().slice(0, 26);
      criticalVoice = criticalItems.length === 1
        ? `主人，刚归档了${shortCounts}，其中有一封特别重要的邮件，${first.from || '发件人'}发来的${subj}，记得看一下哦。`
        : `主人，刚归档了${shortCounts}，其中有${criticalItems.length}封特别重要的邮件，第一封是${first.from || '发件人'}的${subj}，详情已经发你手机了。`;
    }

    return {
      title,
      body: lines.join('\n'),
      allPromoOnly: criticalItems.length === 0,
      criticalItems,
      criticalVoice,
      shortCounts,
    };
  }

  function flushMailDigestNow({ slotLabel = '', emitAlert = true, clearQueue = true } = {}) {
    reloadIfDiskChanged();
    const pending = Array.isArray(state.pendingMailDigest) ? state.pendingMailDigest.slice() : [];
    if (!pending.length) {
      return { ok: true, count: 0, text: '📭 自上次汇报以来暂无新邮件入库，收件箱保持清爽 0 未读～' };
    }
    const rep = formatScheduledDigestReport(pending, slotLabel);
    if (clearQueue) {
      state.pendingMailDigest = [];
      save();
      onUpdate(getSnapshot());
    }
    if (emitAlert) {
      try {
        const hasCritical = rep.criticalItems && rep.criticalItems.length > 0;
        onAlert({
          kind: 'scheduled_mail_digest',
          // Never read regular mail summaries aloud; only speak a 1-sentence alert if truly critical!
          speak: hasCritical,
          voiceRaw: hasCritical ? rep.criticalVoice : '',
          skipPcBridge: true,
          silent: !hasCritical,
          pushTitle: rep.title,
          pushBody: rep.body,
        });
      } catch (e) {
        log('flushMailDigestNow alert err: ' + ((e && e.message) || e));
      }
    }
    return { ok: true, count: pending.length, title: rep.title, body: rep.body, text: `${rep.title}\n\n${rep.body}` };
  }

  function checkScheduledMailDigest(now = new Date()) {
    reloadIfDiskChanged();
    if (!state.config.gmailEnabled || !isGmailConfigured()) return false;
    if (state.config.reportNewMailDigest === false || state.config.digestScheduleEnabled === false) return false;
    const times = Array.isArray(state.config.digestTimes) && state.config.digestTimes.length
      ? state.config.digestTimes
      : DEFAULT_CONFIG.digestTimes;

    const yyyy = now.getFullYear();
    const mm = String(now.getMonth() + 1).padStart(2, '0');
    const dd = String(now.getDate()).padStart(2, '0');
    const dayStr = `${yyyy}-${mm}-${dd}`;
    const nowMin = now.getHours() * 60 + now.getMinutes();

    if (!state.lastDigestSlots || typeof state.lastDigestSlots !== 'object') state.lastDigestSlots = {};
    // Prune slot keys older than 7 days
    const cutoffMs = now.getTime() - 7 * 24 * 3600 * 1000;
    for (const k of Object.keys(state.lastDigestSlots)) {
      if ((Number(state.lastDigestSlots[k]) || 0) < cutoffMs) delete state.lastDigestSlots[k];
    }

    for (const tStr of times) {
      const m = String(tStr || '').match(/^(\d{1,2}):(\d{2})$/);
      if (!m) continue;
      const hh = Number(m[1]);
      const mi = Number(m[2]);
      const slotMin = hh * 60 + mi;
      // 15-minute catch-up window after scheduled time so brief sleep/restart never misses a report
      if (nowMin >= slotMin && nowMin <= slotMin + 15) {
        const normSlot = `${String(hh).padStart(2, '0')}:${String(mi).padStart(2, '0')}`;
        const slotKey = `${dayStr}@${normSlot}`;
        if (state.lastDigestSlots[slotKey]) continue;
        state.lastDigestSlots[slotKey] = now.getTime();
        const pendingCount = Array.isArray(state.pendingMailDigest) ? state.pendingMailDigest.length : 0;
        if (pendingCount > 0) {
          const periodName = hh < 15 ? `午间 ${normSlot}` : `晚间 ${normSlot}`;
          flushMailDigestNow({ slotLabel: periodName, emitAlert: true, clearQueue: true });
          log(`scheduled mail digest fired slot=${slotKey} count=${pendingCount}`);
          return true;
        }
        save();
      }
    }
    return false;
  }

  // ---------------- Background Timers ----------------
  function scheduleTimers() {
    if (mailTimer) { clearInterval(mailTimer); mailTimer = null; }
    if (parcelTimer) { clearInterval(parcelTimer); parcelTimer = null; }
    if (digestTimer) { clearInterval(digestTimer); digestTimer = null; }

    if (state.config.gmailEnabled && isGmailConfigured()) {
      const ms = Math.max(5, Number(state.config.mailIntervalMinutes) || 15) * 60 * 1000;
      mailTimer = setInterval(() => {
        scanGmailInbox({ days: 7, maxMessages: 20, createArchivePlan: false, emitAlerts: true }).catch(() => {});
      }, ms);
      if (mailTimer.unref) mailTimer.unref();

      digestTimer = setInterval(() => {
        try { checkScheduledMailDigest(new Date()); } catch {}
      }, 30 * 1000);
      if (digestTimer.unref) digestTimer.unref();
    }

    const pMs = Math.max(10, Number(state.config.parcelIntervalMinutes) || 30) * 60 * 1000;
    parcelTimer = setInterval(() => {
      if (state.parcels.some((p) => !p.done && p.status !== 'delivered')) {
        refreshAllParcels({ emitAlerts: true }).catch(() => {});
      }
    }, pMs);
    if (parcelTimer.unref) parcelTimer.unref();
  }

  async function searchRecentMailsForChat(userQuery = '', { days = 5, maxPerAccount = 15, liveScan = true } = {}) {
    const qStr = String(userQuery || '').trim();
    const stopRe = /^(?:你|我|帮我|请|扫|扫一下|查|查一下|看看|看|一下|新邮件|邮件|邮箱|好像|是不是|有没有|刚才|今天|昨天|最近|发来|那封|里|的|了|吗|呢|吧|又|时间|内容|写了|啥|什么)$/i;
    const rawTokens = qStr
      .replace(/[，。！？、；：""''「」『』（）()\[\].,!?;:\s]+/g, ' ')
      .split(' ')
      .flatMap((seg) => {
        const out = [seg];
        const mAscii = seg.match(/[A-Za-z0-9]{2,}/g);
        if (mAscii) out.push(...mAscii);
        // Extract meaningful CJK phrases after stripping common Chinese filler verbs
        const stripped = seg.replace(/(?:你|我|帮我|请|扫一下|查一下|看看|新邮件|邮件|邮箱|好像|是不是|有没有|刚才|今天|发来的|那封|延迟|改时间|改到几点|时间了|的|了|吗|呢|吧)/g, ' ').trim();
        if (stripped) out.push(...stripped.split(/\s+/));
        return out;
      })
      .map((t) => t.trim())
      .filter((t) => t.length >= 2 && !stopRe.test(t));
    const keywords = [...new Set(rawTokens)].slice(0, 8);

    const collected = [];
    const seenKeys = new Set();
    const pushItem = (it) => {
      const k = `${it.account || ''}|${it.uid || ''}|${(it.subject || '').slice(0, 48)}`;
      if (seenKeys.has(k)) return;
      seenKeys.add(k);
      collected.push(it);
    };

    const accounts = getActiveAccounts();
    if (liveScan && accounts.length) {
      for (const acc of accounts) {
        const client = buildImapClient(acc, 16000);
        try {
          await client.connect();
          await client.login();
          await client.selectBox('INBOX');
          const allUids = await client.searchRecentUids(days);
          const uids = allUids.slice(-maxPerAccount).reverse();
          for (const uid of uids) {
            const m = await client.fetchMessageByUid(uid).catch(() => null);
            if (!m) continue;
            const cleanBody = String(m.text || '').replace(/\r/g, '').replace(/[ \t]+/g, ' ').replace(/\n{2,}/g, '\n').trim();
            pushItem({
              ts: m.date ? (Date.parse(m.date) || Date.now()) : Date.now(),
              dateText: String(m.date || '').slice(0, 25),
              account: acc.alias || acc.email.split('@')[0],
              uid: m.uid || uid,
              from: String(m.from || '').replace(/<[^>]+>/g, '').replace(/"/g, '').trim().slice(0, 40),
              subject: String(m.subject || '(无主题)').trim().slice(0, 110),
              snippet: cleanBody.slice(0, 360),
            });
          }
        } catch (err) {
          log('searchRecentMailsForChat fetch err: ' + ((err && err.message) || err));
        } finally {
          try { await client.close(); } catch {}
        }
      }
    }

    // Merge local digest buffer as instant backup
    const pending = Array.isArray(state.pendingMailDigest) ? state.pendingMailDigest : [];
    for (const p of pending.slice(-30).reverse()) {
      pushItem({
        ts: Number(p.ts) || 0,
        dateText: p.ts ? new Date(p.ts).toLocaleString('zh-CN', { hour12: false }) : '',
        account: p.alias || (p.email ? p.email.split('@')[0] : ''),
        uid: p.uid || '',
        from: String(p.from || '').slice(0, 40),
        subject: String(p.subject || '(无主题)').slice(0, 110),
        snippet: String(p.snippet || '').slice(0, 260),
      });
    }

    if (!collected.length) {
      return { ok: false, text: '', count: 0 };
    }

    // Score by keyword hits + recency
    const scored = collected.map((it) => {
      const hay = `${it.from} ${it.subject} ${it.snippet}`.toLowerCase();
      let hits = 0;
      for (const kw of keywords) {
        if (hay.includes(kw.toLowerCase())) hits += 1;
      }
      return { it, hits };
    });
    scored.sort((a, b) => (b.hits - a.hits) || ((b.it.ts || 0) - (a.it.ts || 0)));

    const matched = scored.filter((x) => x.hits > 0).slice(0, 5).map((x) => x.it);
    const recentFallback = scored.filter((x) => x.hits === 0).slice(0, matched.length ? 3 : 6).map((x) => x.it);
    const finalItems = [...matched, ...recentFallback];
    const lines = finalItems.map((it, idx) => (
      `${idx + 1}. [${it.account}${it.dateText ? ' · ' + it.dateText : ''}] 发件人：${it.from || '未知'}｜主题：${it.subject}\n   正文摘要：${it.snippet.replace(/\n+/g, ' ')}`
    ));
    return {
      ok: true,
      count: finalItems.length,
      matchedCount: matched.length,
      keywords,
      text: lines.join('\n'),
    };
  }

  function start() {
    scheduleTimers();
    log(`mail-parcel started accounts=${getActiveAccounts().length} activeParcels=${state.parcels.filter((p) => !p.done).length} digestTimes=${(state.config.digestTimes || []).join(',')}`);
  }

  function stop() {
    if (mailTimer) { clearInterval(mailTimer); mailTimer = null; }
    if (parcelTimer) { clearInterval(parcelTimer); parcelTimer = null; }
    if (digestTimer) { clearInterval(digestTimer); digestTimer = null; }
  }

  return {
    start,
    stop,
    getSnapshot,
    saveConfig,
    addOrUpdateGmailAccount,
    removeGmailAccount,
    findAccount,
    isGmailConfigured,
    testGmailConnection,
    scanGmailInbox,
    searchRecentMailsForChat,
    flushMailDigestNow,
    checkScheduledMailDigest,
    executeArchivePlan,
    cancelArchivePlan,
    getArchivePlanSnapshot,
    getParcelEmailSnapshot,
    hydrateParcelSummaries,
    addParcel,
    refreshParcel,
    refreshAllParcels,
    markParcelDone,
    removeParcel,
    findParcelByQuery,
    locateDeliveryPhoto,
    formatParcelLine,
    formatParcelsBriefText,
    formatArchivePreviewText,
    parseMailParcelChatIntent,
  };
}

module.exports = {
  createMailParcelManager,
  parseMailParcelChatIntent,
};
