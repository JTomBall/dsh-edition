/* ===========================================================================
 * 大肥鱼桌宠（自用版专属）—— MEGA 端到端加密双重备份模块
 * ---------------------------------------------------------------------------
 * 依赖自用版独立安装的 vendor/megajs-pkg（不污染公开版与本地 GLM 版）。
 * 账号密码经 Electron safeStorage（Windows DPAPI）加密保存在本机隔离区
 * %APPDATA%\fishpet\user-accounts\mega-vault.json，绝不落明文、不进 GitHub。
 * =========================================================================== */
'use strict';

const path = require('path');

let megajs = null;
try {
  megajs = require('./vendor/megajs-pkg/node_modules/megajs');
} catch {
  megajs = null;
}

const REMOTE_ROOT_NAME = 'FishPet-Vault';

function findChildFolder(parent, name) {
  if (!parent || !Array.isArray(parent.children)) return null;
  const target = String(name || '').trim();
  return parent.children.find((c) => c && c.directory && c.name === target) || null;
}

async function ensureFolderTree(storage, segments) {
  let cur = storage.root;
  for (const seg of segments) {
    const clean = String(seg || '').trim();
    if (!clean || clean === '.' || clean === '..') continue;
    let next = findChildFolder(cur, clean);
    if (!next) {
      next = await cur.mkdir(clean);
    }
    cur = next;
  }
  return cur;
}

function formatGB(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n < 0) return '0.0';
  return (n / (1024 * 1024 * 1024)).toFixed(2);
}

class MegaBackupClient {
  constructor(options = {}) {
    this.log = typeof options.log === 'function' ? options.log : () => {};
    this.config = {
      enabled: false,
      email: '',
      password: '',
      remoteRoot: REMOTE_ROOT_NAME,
    };
    this.storage = null;
    this.connecting = null;
  }

  available() {
    return Boolean(megajs && megajs.Storage);
  }

  isConfigured() {
    return Boolean(this.available() && this.config.enabled && this.config.email && this.config.password);
  }

  configure(next = {}) {
    const v = next && typeof next === 'object' ? next : {};
    const email = String(v.email || '').trim();
    const password = String(v.password || '').trim();
    const changed = email !== this.config.email || password !== this.config.password || (v.enabled === true) !== this.config.enabled;
    this.config = {
      enabled: v.enabled === true,
      email,
      password,
      remoteRoot: String(v.remoteRoot || REMOTE_ROOT_NAME).trim() || REMOTE_ROOT_NAME,
    };
    if (changed) this.close();
  }

  close() {
    if (this.storage) {
      try { this.storage.close(); } catch {}
      this.storage = null;
    }
    this.connecting = null;
  }

  async connect(emailOverride, passwordOverride, { cacheSession = true } = {}) {
    if (!this.available()) throw new Error('megajs 模块未加载');
    const email = String(emailOverride || this.config.email || '').trim();
    const password = String(passwordOverride || this.config.password || '').trim();
    if (!email || !password) throw new Error('未配置 MEGA 邮箱或密码');

    if (cacheSession && this.storage && !emailOverride && !passwordOverride) {
      return this.storage;
    }
    if (cacheSession && this.connecting && !emailOverride && !passwordOverride) {
      return this.connecting;
    }

    const p = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        try { st && st.close(); } catch {}
        reject(new Error('连接 MEGA 超时（25s）'));
      }, 25000);
      let st = null;
      try {
        st = new megajs.Storage({
          email,
          password,
          keepalive: false,
          userAgent: 'FishPet-Vault/1.0',
        }, (err) => {
          clearTimeout(timer);
          if (err) {
            try { st && st.close(); } catch {}
            reject(err);
            return;
          }
          resolve(st);
        });
      } catch (err) {
        clearTimeout(timer);
        reject(err);
      }
    });

    if (cacheSession && !emailOverride && !passwordOverride) {
      this.connecting = p;
      try {
        this.storage = await p;
        return this.storage;
      } finally {
        this.connecting = null;
      }
    }
    return p;
  }

  async testConnection(emailOverride, passwordOverride) {
    const email = String(emailOverride !== undefined ? emailOverride : (this.config.email || '')).trim();
    const password = String(passwordOverride !== undefined ? passwordOverride : (this.config.password || '')).trim();
    if (!email || !password) {
      return {
        ok: false,
        errorCode: 'ERR_FIELD_EMPTY',
        error: 'MEGA 邮箱和密码均不能为空',
        detail: 'email or password is empty',
      };
    }
    let st = null;
    try {
      st = await this.connect(email, password, { cacheSession: false });
      await ensureFolderTree(st, [this.config.remoteRoot || REMOTE_ROOT_NAME]);
      let usedGB = '';
      let totalGB = '';
      try {
        const info = await st.getAccountInfo();
        if (info && Number.isFinite(Number(info.spaceTotal))) {
          usedGB = formatGB(info.spaceUsed || 0);
          totalGB = formatGB(info.spaceTotal);
        }
      } catch {}
      try { st.close(); } catch {}
      return {
        ok: true,
        usedGB,
        totalGB,
        remoteRoot: '/' + (this.config.remoteRoot || REMOTE_ROOT_NAME),
      };
    } catch (error) {
      if (st) { try { st.close(); } catch {} }
      const rawMsg = String((error && error.message) || error || '连接失败');
      if (/ENOENT|EACCESS|wrong|invalid|EMFAO|two-factor|2FA|EBAD|auth|login/i.test(rawMsg)) {
        const friendly = /EMFAO|two-factor|2FA/i.test(rawMsg)
          ? '该 MEGA 账号开启了 2FA 两步验证，暂不支持直连密码登录'
          : 'MEGA 邮箱或密码不匹配，请核对后重试';
        return { ok: false, errorCode: 'ERR_AUTH_MISMATCH', error: friendly, detail: rawMsg };
      }
      if (/超时|timeout|ETIMEDOUT|ENOTFOUND|ECONN|EAI_AGAIN|fetch failed|network|socket|TLS|CERT|EHOSTUNREACH/i.test(rawMsg)) {
        return { ok: false, errorCode: 'ERR_NETWORK', error: '无法连接到 MEGA 服务器或请求超时', detail: rawMsg };
      }
      return { ok: false, errorCode: 'ERR_UNKNOWN', error: rawMsg, detail: rawMsg };
    }
  }

  async uploadBuffer({ relPath, fileName, buffer }) {
    if (!this.isConfigured()) return { ok: false, skipped: 'mega-not-configured' };
    const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || []);
    if (!buf.length) return { ok: false, error: 'empty-buffer' };

    try {
      const st = await this.connect();
      const relDir = path.dirname(String(relPath || '')).replace(/\\/g, '/');
      const segs = [this.config.remoteRoot || REMOTE_ROOT_NAME];
      if (relDir && relDir !== '.') {
        for (const s of relDir.split('/')) {
          if (s && s !== '.') segs.push(s);
        }
      }
      const folder = await ensureFolderTree(st, segs);
      const uploaded = await folder.upload({
        name: String(fileName || 'backup.bin'),
        size: buf.length,
      }, buf).complete;

      const remotePath = '/' + segs.join('/') + '/' + String(fileName || 'backup.bin');
      this.log('mega dual-backup uploaded -> ' + remotePath + ' nodeId=' + (uploaded && uploaded.nodeId));
      return {
        ok: true,
        nodeId: uploaded && uploaded.nodeId ? String(uploaded.nodeId) : '',
        remotePath,
      };
    } catch (error) {
      // 重置坏连接，下次自动重连
      this.close();
      const msg = String((error && error.message) || error || 'upload-failed');
      this.log('mega dual-backup failed: ' + msg);
      return { ok: false, error: msg };
    }
  }

  async deleteNode(nodeId) {
    if (!this.isConfigured() || !nodeId) return { ok: false };
    try {
      const st = await this.connect();
      const node = st.files && st.files[String(nodeId)];
      if (!node) return { ok: true, missing: true };
      await node.delete(true);
      this.log('mega deleted nodeId=' + nodeId);
      return { ok: true };
    } catch (error) {
      this.close();
      this.log('mega delete failed: ' + ((error && error.message) || 'unknown'));
      return { ok: false, error: (error && error.message) || 'delete-failed' };
    }
  }

  dispose() {
    this.close();
  }
}

function createMegaBackupClient(options) {
  return new MegaBackupClient(options);
}

module.exports = {
  createMegaBackupClient,
  MegaBackupClient,
};
