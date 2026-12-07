/* ===========================================================================
 * 大肥鱼桌宠（自用版专属）—— Telegram 备份保险箱回路（BackupVault）
 * ---------------------------------------------------------------------------
 * 仅在本地落盘归档（默认 %USERPROFILE%\Documents\FishPet-Vault\），
 * 绝不把图片/文件发给任何外部 LLM 或视觉接口，绝不进入 app/ 或 GitHub。
 * 支持：图片原图归档、任意文件归档、纯文字笔记归档、SHA-256 校验、
 *       关键词检索、原件发回手机、删除清理。
 * =========================================================================== */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const SENSITIVE_HINT_RE = /(救援码|恢复码|recovery|backup\s*code|密码|口令|password|passkey|秘钥|密钥|token|key|助记词|seed|身份证|银行卡|护照)/i;
const MAX_INDEX_ITEMS = 500;

function pad2(n) {
  return String(Math.floor(Number(n) || 0)).padStart(2, '0');
}

function formatStamp(d = new Date()) {
  return (
    d.getFullYear()
    + pad2(d.getMonth() + 1)
    + pad2(d.getDate())
    + '-'
    + pad2(d.getHours())
    + pad2(d.getMinutes())
    + pad2(d.getSeconds())
  );
}

function formatMonth(d = new Date()) {
  return d.getFullYear() + '-' + pad2(d.getMonth() + 1);
}

function formatDisplayTime(ts) {
  const d = new Date(ts);
  return `${d.getMonth() + 1}/${d.getDate()} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function formatSize(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
  return (n / (1024 * 1024)).toFixed(2) + ' MB';
}

function sanitizeName(raw, fallback = 'item') {
  const cleaned = String(raw || '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/\s+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^[_.\s]+|[_.\s]+$/g, '')
    .slice(0, 42);
  return cleaned || fallback;
}

function cleanLabelFromCaption(caption) {
  return String(caption || '')
    .replace(/^\/backup(?:@\w+)?\s*/i, '')
    .replace(/(?:请|麻烦|帮我|帮忙)?(?:看|顺便|顺手)?(?:备份|保存|存|留档|归档)(?:一下|下|起来|好)?[。！!~～\s]*$/g, '')
    .replace(/^(?:请|麻烦|帮我|帮忙)?(?:看|顺便|顺手)?(?:备份|保存|存|留档|归档)(?:一下|下)?[：:\s，,]*/g, '')
    .trim();
}

class BackupVault {
  constructor(options = {}) {
    this.rootDir = path.resolve(String(options.rootDir || ''));
    this.log = typeof options.log === 'function' ? options.log : () => {};
    this.indexFile = path.join(this.rootDir, 'vault-index.json');
    this.items = [];
    this.load();
  }

  ensureRoot() {
    fs.mkdirSync(this.rootDir, { recursive: true, mode: 0o700 });
  }

  load() {
    try {
      if (!fs.existsSync(this.indexFile)) {
        this.items = [];
        return;
      }
      const raw = JSON.parse(fs.readFileSync(this.indexFile, 'utf8').replace(/^\uFEFF/, ''));
      this.items = Array.isArray(raw && raw.items) ? raw.items : [];
    } catch (error) {
      this.items = [];
      this.log('backup vault load failed: ' + ((error && error.message) || 'unknown'));
    }
  }

  saveIndex() {
    try {
      this.ensureRoot();
      const payload = {
        version: 1,
        updatedAt: Date.now(),
        items: this.items.slice(0, MAX_INDEX_ITEMS),
      };
      fs.writeFileSync(this.indexFile, JSON.stringify(payload, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
    } catch (error) {
      this.log('backup vault saveIndex failed: ' + ((error && error.message) || 'unknown'));
    }
  }

  saveBuffer({ buffer, kind = 'file', label = '', originalName = '', ext = '', mime = '', caption = '' }) {
    const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || []);
    if (!buf.length) throw new Error('empty-backup-payload');

    const now = new Date();
    const id = 'bk-' + now.getTime().toString(36) + '-' + Math.random().toString(36).slice(2, 6);
    const derivedLabel = cleanLabelFromCaption(label || caption) || path.parse(originalName || '').name || (kind === 'photo' ? '图片备份' : kind === 'note' ? '文字备忘' : '文件备份');
    const sensitive = SENSITIVE_HINT_RE.test(derivedLabel + ' ' + originalName + ' ' + caption);

    const subDir = sensitive
      ? path.join(this.rootDir, 'sensitive', formatMonth(now))
      : path.join(this.rootDir, formatMonth(now));
    fs.mkdirSync(subDir, { recursive: true, mode: 0o700 });

    let safeExt = String(ext || path.extname(originalName || '') || (kind === 'photo' ? '.jpg' : kind === 'note' ? '.txt' : '.bin')).toLowerCase();
    if (!safeExt.startsWith('.')) safeExt = '.' + safeExt;
    safeExt = safeExt.replace(/[^.a-z0-9]/g, '') || '.bin';

    const fileName = `${formatStamp(now)}_${sanitizeName(derivedLabel, kind)}${safeExt}`;
    const fullPath = path.join(subDir, fileName);
    fs.writeFileSync(fullPath, buf, { mode: 0o600 });

    const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
    const relPath = path.relative(this.rootDir, fullPath);
    const record = {
      id,
      kind,
      label: derivedLabel,
      caption: String(caption || '').trim(),
      originalName: String(originalName || ''),
      fileName,
      relPath,
      fullPath,
      size: buf.length,
      sizeText: formatSize(buf.length),
      mime: String(mime || ''),
      sha256,
      sensitive,
      megaNodeId: '',
      megaRemotePath: '',
      createdAt: now.getTime(),
      timeText: formatDisplayTime(now.getTime()),
    };

    this.items.unshift(record);
    if (this.items.length > MAX_INDEX_ITEMS) this.items.length = MAX_INDEX_ITEMS;
    this.saveIndex();
    this.log('backup saved id=' + id + ' kind=' + kind + ' sensitive=' + sensitive + ' size=' + buf.length);
    return record;
  }

  setMegaInfo(id, { nodeId = '', remotePath = '' }) {
    const rec = this.get(id);
    if (!rec) return false;
    if (nodeId) rec.megaNodeId = String(nodeId);
    if (remotePath) rec.megaRemotePath = String(remotePath);
    this.saveIndex();
    return true;
  }

  saveTextNote(text, label = '') {
    const cleanText = String(text || '').trim();
    if (!cleanText) throw new Error('empty-note');
    const headerLabel = cleanLabelFromCaption(label) || cleanText.slice(0, 24);
    const content = `备份时间：${new Date().toLocaleString('zh-CN')}\n标签：${headerLabel}\n\n${cleanText}\n`;
    return this.saveBuffer({
      buffer: Buffer.from(content, 'utf8'),
      kind: 'note',
      label: headerLabel,
      ext: '.txt',
      mime: 'text/plain; charset=utf-8',
      caption: cleanText,
    });
  }

  list(limit = 10) {
    return this.items.slice(0, Math.max(1, Math.min(30, Number(limit) || 10)));
  }

  search(keyword, limit = 8) {
    const q = String(keyword || '').trim().toLowerCase();
    if (!q) return this.list(limit);
    const tokens = q.split(/\s+/).filter(Boolean);
    return this.items.filter((it) => {
      const hay = `${it.label} ${it.caption} ${it.fileName} ${it.originalName} ${it.relPath}`.toLowerCase();
      return tokens.every((t) => hay.includes(t));
    }).slice(0, limit);
  }

  get(id) {
    return this.items.find((it) => it.id === String(id || '')) || null;
  }

  readFile(id) {
    const rec = this.get(id);
    if (!rec) return null;
    const target = rec.fullPath || path.join(this.rootDir, rec.relPath);
    if (!fs.existsSync(target)) return null;
    return { record: rec, buffer: fs.readFileSync(target) };
  }

  remove(id) {
    const idx = this.items.findIndex((it) => it.id === String(id || ''));
    if (idx < 0) return false;
    const [rec] = this.items.splice(idx, 1);
    const target = rec.fullPath || path.join(this.rootDir, rec.relPath);
    try {
      if (fs.existsSync(target)) fs.unlinkSync(target);
    } catch {}
    this.saveIndex();
    this.log('backup removed id=' + rec.id);
    return true;
  }
}

function createBackupVault(options) {
  return new BackupVault(options);
}

module.exports = {
  createBackupVault,
  cleanLabelFromCaption,
  formatSize,
  BackupVault,
};
