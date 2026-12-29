'use strict';

/**
 * Sandboxed Public Price & Restock Watcher for QQ Groups / DMs (Section 一 · Item 6)
 * ----------------------------------------------------------------------------------
 * Completely isolated inside `~/qq-bot-stack/data/group-price-watch.json`.
 * Each group/DM bucket manages ONLY its own public product URLs; NEVER touches
 * Owner's private `fishpet-hub-data/price-watch.json`.
 *
 * Strictly respects anti-bot / CAPTCHA pages (reports honestly, never bypasses).
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

function readJsonSafe(p, fallback) {
  try { if (fs.existsSync(p)) return JSON.parse(fs.readFileSync(p, 'utf8')); } catch {}
  return fallback;
}

function writeJsonAtomic(p, obj) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = `${p}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, p);
}

async function fetchPublicProductSnapshot(url) {
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': UA, 'Accept-Language': 'ja,zh-CN;q=0.9,en;q=0.8' },
      redirect: 'follow',
      signal: AbortSignal.timeout(15000),
    });
    const html = await res.text();
    if (res.status === 403 || res.status === 429 || /captcha|robot check|verify you are human|cf-turnstile/i.test(html.slice(0, 6000))) {
      return { ok: false, blocked: true, error: '目标站点触发反爬/人机验证（按规矩不强绕）' };
    }
    const titleM = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    const title = titleM ? titleM[1].replace(/\s+/g, ' ').trim().slice(0, 80) : '';

    // Parse JSON-LD Product Offer price & availability first
    let price = null;
    let currency = '';
    let inStock = null;
    const ldRe = /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
    let lm;
    while ((lm = ldRe.exec(html)) !== null) {
      try {
        const obj = JSON.parse(lm[1]);
        const arr = Array.isArray(obj) ? obj : (Array.isArray(obj['@graph']) ? obj['@graph'] : [obj]);
        for (const node of arr) {
          if (!node || typeof node !== 'object') continue;
          const offers = node.offers ? (Array.isArray(node.offers) ? node.offers[0] : node.offers) : null;
          if (offers && (offers.price != null || offers.lowPrice != null)) {
            const p = Number(offers.price != null ? offers.price : offers.lowPrice);
            if (Number.isFinite(p) && p > 0) {
              price = p;
              currency = String(offers.priceCurrency || '').toUpperCase();
            }
          }
          if (offers && offers.availability) {
            if (/InStock/i.test(offers.availability)) inStock = true;
            else if (/OutOfStock|SoldOut/i.test(offers.availability)) inStock = false;
          }
        }
      } catch {}
    }

    if (price == null) {
      const pm = html.match(/(?:¥|￥|JPY\s*)([0-9]{1,3}(?:,[0-9]{3})+|[0-9]{3,7})/i);
      if (pm) {
        price = Number(pm[1].replace(/,/g, ''));
        currency = 'JPY';
      }
    }
    if (inStock === null) {
      if (/売り切れ|在庫切れ|品切れ|sold out|out of stock|缺货|已售罄/i.test(html)) inStock = false;
      else if (/カートに入れる|在庫あり|add to cart|in stock|加入购物车/i.test(html)) inStock = true;
    }

    return { ok: true, title, price, currency: currency || 'JPY', inStock };
  } catch (e) {
    return { ok: false, error: (e && e.message) || 'fetch-failed' };
  }
}

function createGroupPriceWatchModule({ dataDir, sendQqGroup, sendQqPrivate, log = () => {} } = {}) {
  const storeFile = path.join(dataDir, 'group-price-watch.json');
  const store = readJsonSafe(storeFile, { items: [] });
  if (!Array.isArray(store.items)) store.items = [];

  function save() { writeJsonAtomic(storeFile, store); }

  function formatItem(it, idx) {
    const pStr = it.lastPrice != null ? `${it.lastPrice.toLocaleString()} ${it.currency || 'JPY'}` : '待识别价格';
    const sStr = it.inStock === true ? '✅ 有货' : (it.inStock === false ? '⛔ 缺货/售罄' : '⚪ 库存未知');
    return `${idx + 1}. ${it.name || it.title || '商品'}｜${pStr}｜${sStr}\n   ${it.url}`;
  }

  async function refreshBucket(bucketKey, { emitAlerts = false } = {}) {
    const list = store.items.filter((x) => !bucketKey || x.bucketKey === bucketKey);
    const changes = [];
    for (const it of list) {
      const snap = await fetchPublicProductSnapshot(it.url);
      it.lastCheckedAt = Date.now();
      if (!snap.ok) {
        it.lastError = snap.error || '';
        continue;
      }
      it.lastError = '';
      if (snap.title && !it.name) it.name = snap.title;
      const oldPrice = it.lastPrice;
      const oldStock = it.inStock;
      if (snap.price != null) it.lastPrice = snap.price;
      if (snap.currency) it.currency = snap.currency;
      if (snap.inStock !== null) it.inStock = snap.inStock;

      const alerts = [];
      if (oldPrice != null && snap.price != null && snap.price < oldPrice) {
        alerts.push(`📉 降价啦：${oldPrice.toLocaleString()} → **${snap.price.toLocaleString()} ${it.currency}**`);
      }
      if (oldStock === false && snap.inStock === true) {
        alerts.push('🎉 补货上架啦（现已有货）！');
      }
      if (alerts.length) {
        changes.push({ item: it, alerts });
        if (emitAlerts) {
          const msg = `🛍️ 【公共商品盯梢提醒】${it.name || '商品'}\n${alerts.join('\n')}\n\n${it.url}`;
          if (it.scope === 'group' && it.groupId && sendQqGroup) await sendQqGroup(it.groupId, msg).catch(() => {});
          else if (it.senderQq && sendQqPrivate) await sendQqPrivate(it.senderQq, msg).catch(() => {});
        }
      }
    }
    save();
    return changes;
  }

  // 30-min background check
  const timer = setInterval(() => {
    if (store.items.length) refreshBucket('', { emitAlerts: true }).catch(() => {});
  }, 30 * 60 * 1000);
  timer.unref?.();

  return {
    id: 'group_price_watch',
    name: '群友公共商品补货降价盯梢',
    scope: ['group', 'owner_dm', 'fu_dm'],
    match: ({ cleanText }) => {
      const t = String(cleanText || '').trim();
      return /^(?:帮我|请)?(?:盯梢|商品盯梢|查盯梢|盯梢列表|刷新盯梢|取消盯梢|删盯梢|蹲货|蹲补货)/i.test(t);
    },
    run: async ({ cleanText, scope, groupId, senderQq }) => {
      const bucketKey = scope === 'group' ? `g:${groupId}` : `u:${senderQq}`;
      const t = String(cleanText || '').trim();
      const myItems = store.items.filter((x) => x.bucketKey === bucketKey);

      if (/^(?:帮我|请)?(?:查盯梢|盯梢列表|看看盯梢)$/i.test(t)) {
        if (!myItems.length) return { text: '🛍️ 当前还没有盯梢商品哦～发 `盯梢 商品链接 商品名` 就能每 30 分钟自动帮你蹲降价和补货！' };
        return { text: `🛍️ 当前盯梢清单（共 ${myItems.length} 件，每 30 分钟巡检）：\n${myItems.map(formatItem).join('\n')}` };
      }

      if (/^(?:帮我|请)?刷新盯梢$/i.test(t)) {
        if (!myItems.length) return { text: '🛍️ 盯梢清单还是空的～' };
        await refreshBucket(bucketKey, { emitAlerts: false });
        const latest = store.items.filter((x) => x.bucketKey === bucketKey);
        return { text: `🔄 已刷新全部盯梢商品：\n${latest.map(formatItem).join('\n')}` };
      }

      const delM = t.match(/^(?:帮我|请)?(?:取消盯梢|删盯梢)\s+(.+)$/i);
      if (delM) {
        const q = delM[1].trim();
        const idx = myItems.findIndex((x, i) => String(i + 1) === q || (x.name && x.name.includes(q)) || x.url.includes(q));
        if (idx < 0) return { text: `没找到匹配「${q}」的盯梢项，发「查盯梢」看序号吧～` };
        const target = myItems[idx];
        store.items = store.items.filter((x) => x.id !== target.id);
        save();
        return { text: `✅ 已停止盯梢：${target.name || target.url}` };
      }

      const urlM = t.match(/https?:\/\/\S+/i);
      if (!urlM) {
        return { text: '🛍️ 请带上商品链接哦！例如：`盯梢 https://... 手办名`（每 30 分钟自动查降价/补货）' };
      }
      if (myItems.length >= 12) return { text: '🛍️ 当前会话盯梢上限 12 件，先「取消盯梢 序号」腾个位置吧～' };
      const url = urlM[0];
      const customName = t.replace(/^(?:帮我|请)?(?:盯梢|商品盯梢|蹲货|蹲补货)\s*/i, '').replace(url, '').trim();
      const snap = await fetchPublicProductSnapshot(url);
      const rec = {
        id: 'gpw_' + crypto.randomBytes(4).toString('hex'),
        bucketKey,
        scope,
        groupId: groupId || '',
        senderQq: String(senderQq || ''),
        url,
        name: customName || (snap.ok && snap.title) || '未命名商品',
        lastPrice: snap.ok ? snap.price : null,
        currency: snap.ok ? snap.currency : 'JPY',
        inStock: snap.ok ? snap.inStock : null,
        lastCheckedAt: Date.now(),
        createdAt: Date.now(),
      };
      store.items.push(rec);
      save();
      const warn = !snap.ok ? `\n⚠️ 首次探测提示：${snap.error}` : '';
      return {
        text: `✅ 已加入公共盯梢（每 30 分钟巡检降价与补货）：\n${formatItem(rec, myItems.length)}${warn}`,
      };
    },
  };
}

module.exports = { createGroupPriceWatchModule };
