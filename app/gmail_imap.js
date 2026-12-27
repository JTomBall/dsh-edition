/* ===========================================================================
 * 大肥鱼桌宠 —— Gmail IMAP 安全只读/分类归档客户端 (gmail_imap.js)
 * ---------------------------------------------------------------------------
 * - 零外部 npm 依赖：纯 Node.js tls 实现 IMAP4rev1 客户端（适配 Windows/Mac）
 * - 支持 Google 应用专用密码（App Password）直连 imap.gmail.com:993
 * - 完整支持 IMAP Modified UTF-7 编解码（支持中文/Emoji 标签目录如「大肥鱼归档/📦快递物流」）
 * - 安全红线硬锁死：
 *     1) 不含任何 SMTP 发信代码；
 *     2) 不含永久删除/移入垃圾桶操作；
 *     3) 归档仅执行 CREATE 标签 + UID MOVE（或 COPY 后仅移出 INBOX），邮件永留「所有邮件」与对应标签。
 * - 内置 MIME 解析器：RFC2047 标题解码、Base64/QP 正文解码、提取派送(置き配)内嵌/附件图片。
 * =========================================================================== */
'use strict';

const tls = require('tls');

const DEFAULT_ARCHIVE_ROOT = '大肥鱼归档';
const DEFAULT_LABELS = {
  parcel: `${DEFAULT_ARCHIVE_ROOT}/📦快递物流`,
  order: `${DEFAULT_ARCHIVE_ROOT}/🛒电商订单`,
  ticket: `${DEFAULT_ARCHIVE_ROOT}/🚄车票行程`,
  bill: `${DEFAULT_ARCHIVE_ROOT}/💳账单缴费`,
  schedule: `${DEFAULT_ARCHIVE_ROOT}/📅预约日程`,
  promo: `${DEFAULT_ARCHIVE_ROOT}/📢促销通知`,
  other: `${DEFAULT_ARCHIVE_ROOT}/🗂已读归档`,
};

const IMAP_PROVIDER_PRESETS = {
  'gmail.com':      { provider: 'Gmail',      host: 'imap.gmail.com',        port: 993, needsImapId: false },
  'googlemail.com': { provider: 'Gmail',      host: 'imap.gmail.com',        port: 993, needsImapId: false },
  'qq.com':         { provider: 'QQ邮箱',     host: 'imap.qq.com',           port: 993, needsImapId: false },
  'vip.qq.com':     { provider: 'QQ邮箱',     host: 'imap.qq.com',           port: 993, needsImapId: false },
  'foxmail.com':    { provider: 'Foxmail',    host: 'imap.qq.com',           port: 993, needsImapId: false },
  '163.com':        { provider: '网易163',    host: 'imap.163.com',          port: 993, needsImapId: true },
  '126.com':        { provider: '网易126',    host: 'imap.126.com',          port: 993, needsImapId: true },
  'yeah.net':       { provider: '网易Yeah',   host: 'imap.yeah.net',         port: 993, needsImapId: true },
  'icloud.com':     { provider: 'iCloud',     host: 'imap.mail.me.com',      port: 993, needsImapId: false },
  'me.com':         { provider: 'iCloud',     host: 'imap.mail.me.com',      port: 993, needsImapId: false },
  'mac.com':        { provider: 'iCloud',     host: 'imap.mail.me.com',      port: 993, needsImapId: false },
  'yahoo.co.jp':    { provider: 'Yahoo!JP',   host: 'imap.mail.yahoo.co.jp', port: 993, needsImapId: false },
  'yahoo.com':      { provider: 'Yahoo',      host: 'imap.mail.yahoo.com',   port: 993, needsImapId: false },
  'aliyun.com':     { provider: '阿里邮箱',   host: 'imap.aliyun.com',       port: 993, needsImapId: false },
  'sina.com':       { provider: '新浪邮箱',   host: 'imap.sina.com',         port: 993, needsImapId: false },
  'sina.cn':        { provider: '新浪邮箱',   host: 'imap.sina.com',         port: 993, needsImapId: false },
  'sohu.com':       { provider: '搜狐邮箱',   host: 'imap.sohu.com',         port: 993, needsImapId: false },
  'fastmail.com':   { provider: 'Fastmail',   host: 'imap.fastmail.com',     port: 993, needsImapId: false },
  'fastmail.fm':    { provider: 'Fastmail',   host: 'imap.fastmail.com',     port: 993, needsImapId: false },
};

function resolveImapPreset(email, customHost = '', customPort = 0) {
  const em = String(email || '').trim().toLowerCase();
  const domain = em.includes('@') ? em.split('@')[1].trim() : '';
  const ch = String(customHost || '').trim();
  const cp = Number(customPort) > 0 ? Number(customPort) : 993;

  if (ch) {
    const needsId = /(?:163\.com|126\.com|yeah\.net)$/i.test(ch);
    return { provider: ch, host: ch, port: cp, needsImapId: needsId, unsupportedBasicAuth: false };
  }
  if (/^(?:outlook|hotmail|live|msn)\./i.test(domain)) {
    return {
      provider: 'Outlook/Hotmail',
      host: 'outlook.office365.com',
      port: 993,
      needsImapId: false,
      unsupportedBasicAuth: true,
      warning: '微软已停用个人版 Outlook/Hotmail 的传统应用密码 IMAP 登录（需 OAuth2），暂不支持密码直连；推荐使用 Gmail / QQ / 163 / iCloud / Yahoo JP 或自建域名邮箱。',
    };
  }
  if (IMAP_PROVIDER_PRESETS[domain]) {
    return { ...IMAP_PROVIDER_PRESETS[domain], unsupportedBasicAuth: false };
  }
  if (domain) {
    return {
      provider: domain,
      host: `imap.${domain}`,
      port: cp,
      needsImapId: false,
      unsupportedBasicAuth: false,
    };
  }
  return { provider: 'Gmail', host: 'imap.gmail.com', port: 993, needsImapId: false, unsupportedBasicAuth: false };
}

// ---------------- IMAP Modified UTF-7 (RFC 3501 §5.1.3) ----------------
function encodeImapUtf7(str) {
  const s = String(str || '');
  let out = '';
  let buf = '';
  const flush = () => {
    if (!buf) return;
    const u16 = Buffer.alloc(buf.length * 2);
    for (let i = 0; i < buf.length; i++) {
      u16.writeUInt16BE(buf.charCodeAt(i), i * 2);
    }
    const b64 = u16.toString('base64').replace(/=+$/, '').replace(/\//g, ',');
    out += '&' + b64 + '-';
    buf = '';
  };
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (code >= 0x20 && code <= 0x7e) {
      flush();
      out += (code === 0x26) ? '&-' : s[i];
    } else {
      buf += s[i];
    }
  }
  flush();
  return out;
}

function decodeImapUtf7(str) {
  return String(str || '').replace(/&([^-]*)-/g, (_, b64) => {
    if (!b64) return '&';
    const std = b64.replace(/,/g, '/');
    const pad = std.length % 4 ? '='.repeat(4 - (std.length % 4)) : '';
    const raw = Buffer.from(std + pad, 'base64');
    let res = '';
    for (let i = 0; i + 1 < raw.length; i += 2) {
      res += String.fromCharCode(raw.readUInt16BE(i));
    }
    return res;
  });
}

function quoteImap(str) {
  return '"' + String(str || '').replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
}

// ---------------- MIME / Header Decoding ----------------
function normalizeCharset(cs) {
  const s = String(cs || '').trim().toLowerCase();
  if (!s || s === 'utf8' || s === 'utf-8') return 'utf-8';
  if (/^(?:iso-2022-jp|csiso2022jp)$/.test(s)) return 'iso-2022-jp';
  if (/^(?:shift[-_]?jis|sjis|x-sjis|cp932|windows-31j|ms932)$/.test(s)) return 'shift_jis';
  if (/^(?:euc[-_]?jp)$/.test(s)) return 'euc-jp';
  if (/^(?:gb2312|gbk|gb18030)$/.test(s)) return 'gb18030';
  if (/^(?:iso-8859-1|latin1|us-ascii|ascii)$/.test(s)) return 'latin1';
  return s;
}

function decodeBytes(buf, charset = 'utf-8') {
  const enc = normalizeCharset(charset);
  try {
    return new TextDecoder(enc, { fatal: false }).decode(buf);
  } catch {
    try { return buf.toString('utf8'); } catch { return buf.toString('latin1'); }
  }
}

function decodeQuotedPrintable(str, charset = 'utf-8') {
  const cleaned = String(str || '').replace(/=\r?\n/g, '');
  const bytes = [];
  for (let i = 0; i < cleaned.length; i++) {
    if (cleaned[i] === '=' && i + 2 < cleaned.length && /^[0-9A-Fa-f]{2}$/.test(cleaned.slice(i + 1, i + 3))) {
      bytes.push(parseInt(cleaned.slice(i + 1, i + 3), 16));
      i += 2;
    } else {
      bytes.push(cleaned.charCodeAt(i) & 0xff);
    }
  }
  return decodeBytes(Buffer.from(bytes), charset);
}

function decodeMimeWords(raw) {
  const unfolded = String(raw || '').replace(/\r?\n[ \t]+/g, ' ').replace(/\?=\s+=\?/g, '?==?');
  return unfolded.replace(/=\?([^?]+)\?([BbQq])\?([^?]*)\?=/g, (_, cs, enc, text) => {
    try {
      if (enc.toUpperCase() === 'B') {
        return decodeBytes(Buffer.from(text, 'base64'), cs);
      }
      return decodeQuotedPrintable(text.replace(/_/g, ' '), cs);
    } catch {
      return text;
    }
  }).trim();
}

function parseHeaders(headerBlock) {
  const lines = String(headerBlock || '').split(/\r?\n/);
  const map = {};
  let curKey = '';
  for (const line of lines) {
    if (/^[ \t]/.test(line) && curKey) {
      map[curKey] += ' ' + line.trim();
    } else {
      const idx = line.indexOf(':');
      if (idx > 0) {
        curKey = line.slice(0, idx).trim().toLowerCase();
        const val = line.slice(idx + 1).trim();
        map[curKey] = map[curKey] ? (map[curKey] + '\n' + val) : val;
      }
    }
  }
  return map;
}

function stripHtmlToText(html) {
  return String(html || '')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|tr|li|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function extractImageUrlsFromHtml(html) {
  const urls = [];
  const seen = new Set();
  const re = /<img[^>]+src=["'](https?:\/\/[^"']+)["'][^>]*>/gi;
  let m;
  while ((m = re.exec(String(html || ''))) !== null) {
    const u = m[1].replace(/&amp;/g, '&').trim();
    if (seen.has(u)) continue;
    // Skip obvious tracking pixels & tiny brand icons
    if (/pixel|beacon|track|spacer|logo|icon|badge|facebook|twitter|instagram|line\.me|youtube|unsub/i.test(u)) continue;
    if (/width=["']?(?:1|2|16|20|24)["']?/i.test(m[0])) continue;
    seen.add(u);
    urls.push(u);
    if (urls.length >= 6) break;
  }
  return urls;
}

function parseMimeMessage(rawStr) {
  const s = String(rawStr || '');
  const sep = s.search(/\r?\n\r?\n/);
  const headStr = sep >= 0 ? s.slice(0, sep) : s;
  const bodyStr = sep >= 0 ? s.slice(sep).replace(/^\r?\n\r?\n/, '') : '';
  const headers = parseHeaders(headStr);

  const out = {
    subject: decodeMimeWords(headers['subject'] || ''),
    from: decodeMimeWords(headers['from'] || ''),
    to: decodeMimeWords(headers['to'] || ''),
    date: headers['date'] || '',
    messageId: (headers['message-id'] || '').trim(),
    listUnsubscribe: headers['list-unsubscribe'] || '',
    text: '',
    html: '',
    images: [], // { filename, mime, contentId, buffer }
    imageUrls: [],
  };

  function walkPart(partHeaders, partBody, depth = 0) {
    if (depth > 6) return;
    const ct = String(partHeaders['content-type'] || 'text/plain; charset=utf-8');
    const cte = String(partHeaders['content-transfer-encoding'] || '').trim().toLowerCase();
    const cd = String(partHeaders['content-disposition'] || '');
    const cid = String(partHeaders['content-id'] || '').replace(/[<>]/g, '').trim();
    const mimeMatch = ct.match(/^([^;\s]+)/i);
    const mime = (mimeMatch ? mimeMatch[1] : 'text/plain').toLowerCase();
    const csMatch = ct.match(/charset=["']?([^"';\s]+)/i);
    const charset = csMatch ? csMatch[1] : 'utf-8';

    if (mime.startsWith('multipart/')) {
      const bMatch = ct.match(/boundary=["']?([^"';\r\n]+)["']?/i);
      if (!bMatch) return;
      const boundary = bMatch[1].trim();
      const esc = boundary.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const chunks = partBody.split(new RegExp(`--${esc}(?:--)?\\r?\\n?`));
      for (let i = 1; i < chunks.length; i++) {
        const ch = chunks[i];
        if (!ch || ch.trim() === '--') continue;
        const pSep = ch.search(/\r?\n\r?\n/);
        if (pSep < 0) continue;
        const pHead = parseHeaders(ch.slice(0, pSep));
        const pBody = ch.slice(pSep).replace(/^\r?\n\r?\n/, '').replace(/\r?\n$/, '');
        walkPart(pHead, pBody, depth + 1);
      }
      return;
    }

    if (mime.startsWith('image/')) {
      if (cte === 'base64') {
        try {
          const cleanB64 = partBody.replace(/\s+/g, '');
          const buf = Buffer.from(cleanB64, 'base64');
          // Keep real photos (>= 6 KB, <= 6 MB), ignore tiny tracking/logo sprites
          if (buf.length >= 6144 && buf.length <= 6 * 1024 * 1024 && out.images.length < 4) {
            const fnM = cd.match(/filename\*?=["']?([^"';\r\n]+)/i) || ct.match(/name=["']?([^"';\r\n]+)/i);
            out.images.push({
              filename: fnM ? decodeMimeWords(fnM[1]) : `inline_${out.images.length + 1}.jpg`,
              mime,
              contentId: cid,
              buffer: buf,
            });
          }
        } catch {}
      }
      return;
    }

    if (mime === 'text/plain' || mime === 'text/html') {
      let decoded = '';
      if (cte === 'base64') {
        decoded = decodeBytes(Buffer.from(partBody.replace(/\s+/g, ''), 'base64'), charset);
      } else if (cte === 'quoted-printable') {
        decoded = decodeQuotedPrintable(partBody, charset);
      } else {
        decoded = decodeBytes(Buffer.from(partBody, 'latin1'), charset);
      }
      if (mime === 'text/plain' && !out.text) {
        out.text = decoded.trim();
      } else if (mime === 'text/html' && !out.html) {
        out.html = decoded;
        out.imageUrls = extractImageUrlsFromHtml(decoded);
      }
    }
  }

  walkPart(headers, bodyStr, 0);
  if (!out.text && out.html) {
    out.text = stripHtmlToText(out.html);
  }
  return out;
}

// ---------------- Pure Node TLS IMAP4rev1 Client ----------------
class SimpleImapClient {
  constructor({ host = '', port = 0, user = '', password = '', needsImapId = null, timeoutMs = 20000 } = {}) {
    const preset = resolveImapPreset(user, host, port);
    this.host = preset.host || 'imap.gmail.com';
    this.port = Number(preset.port) || 993;
    this.provider = preset.provider || 'IMAP';
    this.needsImapId = needsImapId != null ? Boolean(needsImapId) : Boolean(preset.needsImapId);
    this.delimiter = '/';
    this.delimiterChecked = false;
    this.user = String(user || '').trim();
    this.password = String(password || '').replace(/\s+/g, '');
    this.timeoutMs = timeoutMs;
    this.socket = null;
    this.tagSeq = 0;
    this.buf = Buffer.alloc(0);
    this.queue = [];
    this.current = null;
    this.greetingResolve = null;
    this.greetingReject = null;
  }

  connect() {
    return new Promise((resolve, reject) => {
      let settled = false;
      const done = (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (err) reject(err); else resolve();
      };
      const timer = setTimeout(() => {
        try { this.socket && this.socket.destroy(); } catch {}
        done(new Error(`IMAP 连接超时（请检查网络是否可连 ${this.host}:${this.port}）`));
      }, this.timeoutMs);

      this.greetingResolve = () => done();
      this.greetingReject = (e) => done(e);

      this.socket = tls.connect({
        host: this.host,
        port: this.port,
        servername: this.host,
        rejectUnauthorized: true,
      });

      this.socket.on('data', (chunk) => this._onData(chunk));
      this.socket.on('error', (err) => {
        done(err);
        this._failAll(err);
      });
      this.socket.on('close', () => {
        this._failAll(new Error('IMAP 连接已断开'));
      });
    });
  }

  _failAll(err) {
    if (this.current) {
      const c = this.current;
      this.current = null;
      clearTimeout(c.timer);
      c.reject(err);
    }
    while (this.queue.length) {
      const q = this.queue.shift();
      clearTimeout(q.timer);
      q.reject(err);
    }
  }

  _onData(chunk) {
    this.buf = Buffer.concat([this.buf, chunk]);
    this._drain();
  }

  _drain() {
    while (this.buf.length > 0) {
      // Waiting for exact literal bytes?
      if (this.current && this.current.expectLiteral > 0) {
        if (this.buf.length < this.current.expectLiteral) return;
        const lit = this.buf.subarray(0, this.current.expectLiteral);
        this.buf = this.buf.subarray(this.current.expectLiteral);
        this.current.literals.push(lit);
        this.current.expectLiteral = 0;
        continue;
      }

      const idx = this.buf.indexOf('\r\n');
      if (idx < 0) return;
      const line = this.buf.subarray(0, idx).toString('utf8');
      this.buf = this.buf.subarray(idx + 2);

      // Server greeting before first command
      if (this.greetingResolve) {
        const res = this.greetingResolve;
        const rej = this.greetingReject;
        this.greetingResolve = null;
        this.greetingReject = null;
        if (/^\*\s+OK/i.test(line)) res();
        else rej(new Error('IMAP 握手失败: ' + line));
        continue;
      }

      if (!this.current) continue;
      const cur = this.current;

      // Check tagged completion: "<tag> OK|NO|BAD ..."
      if (line.startsWith(cur.tag + ' ')) {
        const rest = line.slice(cur.tag.length + 1);
        this.current = null;
        clearTimeout(cur.timer);
        if (/^OK\b/i.test(rest)) {
          cur.resolve({ status: 'OK', text: rest, lines: cur.lines, literals: cur.literals });
        } else {
          cur.reject(new Error(`IMAP ${cur.cmdName} 失败: ${rest}`));
        }
        this._pump();
        continue;
      }

      cur.lines.push(line);
      // Detect IMAP literal suffix "{12345}"
      const litM = line.match(/\{(\d+)\}$/);
      if (litM) {
        cur.expectLiteral = Number(litM[1]) || 0;
      }
    }
  }

  command(cmdStr, cmdName = 'CMD') {
    return new Promise((resolve, reject) => {
      const tag = 'A' + String(++this.tagSeq).padStart(4, '0');
      const item = {
        tag,
        cmdStr,
        cmdName,
        lines: [],
        literals: [],
        expectLiteral: 0,
        resolve,
        reject,
        timer: null,
      };
      this.queue.push(item);
      this._pump();
    });
  }

  _pump() {
    if (this.current || !this.queue.length || !this.socket || this.socket.destroyed) return;
    const item = this.queue.shift();
    this.current = item;
    item.timer = setTimeout(() => {
      if (this.current === item) {
        this.current = null;
        item.reject(new Error(`IMAP ${item.cmdName} 响应超时`));
        this._pump();
      }
    }, this.timeoutMs);
    this.socket.write(`${item.tag} ${item.cmdStr}\r\n`);
  }

  async login() {
    if (!this.user || !this.password) {
      throw new Error('请先填写邮箱地址与 IMAP 授权码 / 应用专用密码');
    }
    await this.command(`LOGIN ${quoteImap(this.user)} ${quoteImap(this.password)}`, 'LOGIN');
    // 网易 163 / 126 / yeah 等邮箱强制要求登录前或登录后上报 RFC 2971 客户端 ID，否则报 Unsafe Login
    if (this.needsImapId) {
      try {
        await this.command('ID ("name" "FishPet" "version" "1.19" "vendor" "FishPet")', 'ID');
      } catch {}
    }
  }

  async detectDelimiter() {
    if (this.delimiterChecked) return this.delimiter;
    this.delimiterChecked = true;
    try {
      const r = await this.command('LIST "" ""', 'LIST_DELIM');
      for (const ln of r.lines) {
        const m = ln.match(/^\*\s+LIST\s+\([^)]*\)\s+"([^"]+)"/i);
        if (m && m[1]) {
          this.delimiter = m[1];
          break;
        }
      }
    } catch {}
    return this.delimiter;
  }

  normalizeMailboxPath(labelName) {
    const s = String(labelName || '').trim();
    if (!s) return '';
    return this.delimiter && this.delimiter !== '/' ? s.replace(/\//g, this.delimiter) : s;
  }

  async selectBox(mailbox = 'INBOX') {
    const target = mailbox === 'INBOX' ? 'INBOX' : this.normalizeMailboxPath(mailbox);
    return this.command(`SELECT ${quoteImap(encodeImapUtf7(target))}`, 'SELECT');
  }

  async listBoxes() {
    const r = await this.command('LIST "" "*"', 'LIST');
    const boxes = [];
    for (const ln of r.lines) {
      const m = ln.match(/^\*\s+LIST\s+\(([^)]*)\)\s+"([^"]*)"\s+(?:"([^"]+)"|(\S+))/i);
      if (m) {
        if (m[2] && !this.delimiterChecked) {
          this.delimiter = m[2];
          this.delimiterChecked = true;
        }
        boxes.push({ flags: m[1], name: decodeImapUtf7(m[3] || m[4] || '') });
      }
    }
    return boxes;
  }

  async ensureMailbox(labelName) {
    await this.detectDelimiter();
    const norm = this.normalizeMailboxPath(labelName);
    const encoded = encodeImapUtf7(norm);
    try {
      await this.command(`CREATE ${quoteImap(encoded)}`, 'CREATE');
    } catch (e) {
      if (!/ALREADYEXISTS|already exists|exists/i.test(String(e && e.message))) {
        throw e;
      }
    }
    return norm;
  }

  async searchRecentUids(days = 14) {
    const d = new Date(Date.now() - Math.max(1, Number(days) || 14) * 86400000);
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const since = `${String(d.getDate()).padStart(2, '0')}-${months[d.getMonth()]}-${d.getFullYear()}`;
    const r = await this.command(`UID SEARCH SINCE ${since}`, 'SEARCH');
    const uids = [];
    for (const ln of r.lines) {
      if (/^\*\s+SEARCH\b/i.test(ln)) {
        const nums = ln.replace(/^\*\s+SEARCH\s*/i, '').trim().split(/\s+/).filter(Boolean).map(Number).filter(Number.isFinite);
        uids.push(...nums);
      }
    }
    return uids.sort((a, b) => b - a); // newest first
  }

  async fetchMessageByUid(uid) {
    const r = await this.command(`UID FETCH ${uid} (UID FLAGS BODY.PEEK[])`, 'FETCH');
    const rawBuf = r.literals.length ? r.literals[0] : Buffer.alloc(0);
    const flagsLine = r.lines.find((l) => /FLAGS\s*\(/i.test(l)) || '';
    const flagsM = flagsLine.match(/FLAGS\s*\(([^)]*)\)/i);
    const flags = flagsM ? flagsM[1].split(/\s+/).filter(Boolean) : [];
    const parsed = parseMimeMessage(rawBuf.toString('latin1'));
    return { uid: Number(uid), flags, ...parsed };
  }

  /**
   * 安全归档移动：将指定 UID 从 INBOX 移动到目标 Gmail 标签文件夹。
   * 仅作用于 INBOX，绝不移入垃圾桶、绝不永久删除邮件。
   */
  async archiveMoveUids(uids, targetLabel, { markSeen = false, addStar = false } = {}) {
    const list = (Array.isArray(uids) ? uids : [uids]).map(Number).filter(Number.isFinite);
    if (!list.length) return { moved: 0 };
    const seq = list.join(',');
    if (addStar) {
      await this.command(`UID STORE ${seq} +FLAGS.SILENT (\\Flagged)`, 'STAR');
    }
    if (markSeen) {
      await this.command(`UID STORE ${seq} +FLAGS.SILENT (\\Seen)`, 'SEEN');
    }
    if (!targetLabel) return { moved: 0, flagged: list.length };

    const normTarget = await this.ensureMailbox(targetLabel);
    const encoded = encodeImapUtf7(normTarget);
    try {
      // RFC 6851 UID MOVE（Gmail / iCloud / QQ / Fastmail 等主流服务器原生支持）
      await this.command(`UID MOVE ${seq} ${quoteImap(encoded)}`, 'MOVE');
    } catch {
      // 安全降级：先 COPY 到归档文件夹，再仅从 INBOX 移除（绝不进垃圾箱）
      await this.command(`UID COPY ${seq} ${quoteImap(encoded)}`, 'COPY');
      await this.command(`UID STORE ${seq} +FLAGS.SILENT (\\Deleted)`, 'ARCHIVE_FLAG');
      await this.command('EXPUNGE', 'ARCHIVE_EXPUNGE');
    }
    return { moved: list.length, label: normTarget };
  }

  async logout() {
    try {
      if (this.socket && !this.socket.destroyed) {
        await this.command('LOGOUT', 'LOGOUT').catch(() => {});
      }
    } catch {}
    try { this.socket && this.socket.destroy(); } catch {}
  }
}

// ---------------- Smart Mail Categorizer ----------------
function classifyEmailRule(msg) {
  const subj = String((msg && msg.subject) || '');
  const from = String((msg && msg.from) || '');
  const text = String((msg && msg.text) || '').slice(0, 1800);
  const blob = `${subj}\n${from}\n${text}`;

  // 1. Parcel / Shipping / Delivery notifications (JP + CN + International)
  const isDeliveryDone = /配達完了|お届け完了|お荷物の配達を完了|置き配(?:で|にて|により)?(?:配達|お届け|投函)?完了|置き配しました|投函完了|お届けいたしました|玄関(?:ドア前)?に配達|郵便受けに配達|宅配ボックスに配達|已签收|已投递|已送达|驿站取件|丰巢取件|delivered|left near/i.test(blob);
  const isParcel = isDeliveryDone
    || /発送完了|発送のお知らせ|発送のご案内|商品が発送されました|出荷完了|出荷のお知らせ|出荷のご連絡|商品出荷|配送のお知らせ|お届けのご案内|お荷物お届けのご案内|お荷物.*お届け予定|配送状況|追跡番号|伝票番号|配送伝票番号|お問い合わせ番号|お問合せ番号|お問合わせ番号|不在連絡票|ご不在連絡|ヤマト運輸|クロネコヤマト|らくらくメルカリ便|佐川急便|日本郵便|ゆうパック|ゆうゆうメルカリ便|クリックポスト|已发货|运单号|快递单号|顺丰速运|京东物流|中通快递|圆通速递|韵达快递|申通快递|菜鸟驿站|tracking number|shipped|out for delivery/i.test(blob);
  if (isParcel) {
    return {
      category: 'parcel',
      label: DEFAULT_LABELS.parcel,
      isDeliveryDone,
      keepInInbox: false,
      markSeen: false,
      star: false,
      reason: isDeliveryDone ? '快递送达/置き配通知' : '快递发货/物流更新',
    };
  }

  // 2. Clear promo / newsletter cues in SUBJECT (before body-level payment keywords like footer "お支払い方法")
  const subjPromo = /セール|SALE|キャンペーン|クーポン|ポイント\d+倍|最大\d+%|割引|限定価格|お買い得|値下げ|アンケート回答|プレゼント|フェス|ニュースレター|おすすめ商品|タイムセール/i.test(subj);
  if (subjPromo && !/ご利用のお知らせ|ご請求|引き落とし|口座振替|セキュリティ|認証コード|発送|配達|予約/i.test(subj)) {
    return {
      category: 'promo',
      label: DEFAULT_LABELS.promo,
      isDeliveryDone: false,
      keepInInbox: false,
      markSeen: true,
      star: false,
      reason: '营销/促销/活动推送',
    };
  }

  // 2.5. Transit / Train / Flight / Express Tickets (Skyliner, Shinkansen, JAL/ANA, 12306, bus, etc. -> star + archive)
  const isTicket = /スカイライナー|ライナー券|skyliner\.ec\.keisei|京成電鉄.*ライナー|えきねっと|eki-net|スマートEX|エクスプレス予約|新幹線eチケット|e5489|特急券|乗車券|指定席券|チケットレス(?:特急|ライナー|乗車)|成田エクスプレス|N'EX|高速バス(?:予約)?|航空券|搭乗案内|搭乗手続き|eチケットお客様控|JAL.*予約|ANA.*予約|ZIPAIR|Peach.*予約|Jetstar.*予約|12306|火车票|高铁票|动车票|机票预订|行程单|登机牌|boarding\s*pass|e-ticket|itinerary\s*receipt/i.test(blob);
  if (isTicket && !/セール|キャンペーン|メルマガ|お知らせメール|会員規約/i.test(subj)) {
    return {
      category: 'ticket',
      label: DEFAULT_LABELS.ticket,
      isDeliveryDone: false,
      keepInInbox: false,
      markSeen: false,
      star: true,
      reason: '车票/机票/交通行程凭证（加星归档）',
    };
  }

  // 3. E-commerce order confirmation / receipts in SUBJECT (avoid misclassifying as bank bill due to "お支払い方法" in body)
  if (/ご注文ありがとう|注文確認|ご注文内容|お買い上げありがとう|購入履歴|オーダー確認|订单确认|购买成功|下单成功|电子发票|order confirmation|receipt from/i.test(subj)) {
    return {
      category: 'order',
      label: DEFAULT_LABELS.order,
      isDeliveryDone: false,
      keepInInbox: false,
      markSeen: false,
      star: false,
      reason: '电商订单/购物确认',
    };
  }

  // 4. Important bills / security / banking / government (keep in inbox + star)
  if (/ご利用のお知らせ|ご請求|引き落とし|口座振替|ご利用明細|公共料金|ガス料金|電気料金|水道料金|UR都市機構|市役所|年金事務所|運転免許|税務署|ログイン通知|セキュリティ警告|確認コード|認証コード|信用卡账单|电子账单|还款提醒|扣款通知|验证码|安全提醒|异地登录|verification code/i.test(blob)) {
    return {
      category: 'bill',
      label: DEFAULT_LABELS.bill,
      isDeliveryDone: false,
      keepInInbox: true,
      markSeen: false,
      star: true,
      reason: '账单/银行/官方重要通知（加星重点标注）',
    };
  }

  // 5. Appointments / schedules / reservations / calendar invite updates (keep in inbox + star)
  if (/予約確認|予約完了|ご予約ありがとう|予約内容|予約変更|日時変更|招待状の更新|予定は更新されました|変更あり:\s*時間|PC訪問|来院|診療予約|粗大ごみ|受付番号|搭乗|航空券|新幹線|ホテル予約|行程单|机票预订|火车票|12306|酒店预订|面试通知|会议邀请/i.test(blob)) {
    return {
      category: 'schedule',
      label: DEFAULT_LABELS.schedule,
      isDeliveryDone: false,
      keepInInbox: true,
      markSeen: false,
      star: true,
      reason: '预约/日程确认（留收件箱加星）',
    };
  }

  // 6. E-commerce receipts matched in body
  if (/領収書|ご注文ありがとう|注文確認|order confirmation/i.test(blob)) {
    return {
      category: 'order',
      label: DEFAULT_LABELS.order,
      isDeliveryDone: false,
      keepInInbox: false,
      markSeen: false,
      star: false,
      reason: '电商订单/购物收据',
    };
  }

  // 7. Marketing / Promo / Newsletters in body or List-Unsubscribe
  const hasUnsub = Boolean(msg && msg.listUnsubscribe) || /配信停止|メルマガ解除|メールマガジン|unsubscribe|opt[- ]?out/i.test(blob);
  const hasPromoCue = /セール|SALE|キャンペーン|クーポン|ポイント\d+倍|最大\d+%|割引|限定価格|お買い得|値下げ|新着情報|ニュースレター|おすすめ商品|タイムセール/i.test(subj + ' ' + text.slice(0, 600));
  if (hasPromoCue || (hasUnsub && !/請求|支払|発送|配達|予約|認証|パスワード/i.test(subj))) {
    return {
      category: 'promo',
      label: DEFAULT_LABELS.promo,
      isDeliveryDone: false,
      keepInInbox: false,
      markSeen: true,
      star: false,
      reason: '营销/促销/订阅推送',
    };
  }

  // 6. Default: keep safely in inbox (never mistakenly archive personal emails)
  return {
    category: 'keep',
    label: '',
    isDeliveryDone: false,
    keepInInbox: true,
    markSeen: false,
    star: false,
    reason: '常规邮件（安全保留在收件箱）',
  };
}

module.exports = {
  DEFAULT_ARCHIVE_ROOT,
  DEFAULT_LABELS,
  IMAP_PROVIDER_PRESETS,
  resolveImapPreset,
  encodeImapUtf7,
  decodeImapUtf7,
  decodeMimeWords,
  parseMimeMessage,
  stripHtmlToText,
  SimpleImapClient,
  classifyEmailRule,
};
