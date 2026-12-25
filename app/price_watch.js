/* ===========================================================================
 * 大肥鱼桌宠（自用版 / 给fu的专属版）—— 海外商品盯梢模块（Layer 1 HTTP + Layer 2 按需渲染）
 * ---------------------------------------------------------------------------
 * - 支持海外站点：eBay / Amazon（美日欧等）/ Mercari / Yahoo Auctions / Rakuten / Suruga-ya / 通用独立站
 * - Layer 1：轻量 fetch（自动继承 electron.net.fetch 系统代理），解析 JSON-LD + OpenGraph + 站点规则（0 MB 常驻）
 * - Layer 2：按需拉起隐藏 Electron BrowserWindow（独立 persist:pricewatch，禁用图片，读完即 destroy 归零内存）
 * - 严守合规边界：遇验证码/反爬拦截绝不尝试绕过，标记 blocked 并温和提醒用户
 * - 监控事件：售罄/被买走（sold_out）、补货上架（restock）、触达目标价（target_hit）、降价/涨价
 * =========================================================================== */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DEFAULT_CONFIG = {
  enabled: true,
  intervalMinutes: 15,
  useLayer2: true,
  minDropPct: 1.0,
  minRisePct: 2.0,
  maxItems: 20,
};

const DOMESTIC_BLOCKED_HOSTS = [
  /(?:^|\.)taobao\.com$/i,
  /(?:^|\.)tmall\.com$/i,
  /(?:^|\.)tmall\.hk$/i,
  /(?:^|\.)jd\.com$/i,
  /(?:^|\.)jd\.hk$/i,
  /(?:^|\.)pinduoduo\.com$/i,
  /(?:^|\.)yangkeduo\.com$/i,
  /(?:^|\.)1688\.com$/i,
];

const CAPTCHA_RE = /Pardon Our Interruption|Enter the characters you see below|Type the characters you see in this image|Verify you are human|Checking if the site connection is secure|Just a moment\.\.\.|cf-challenge|are you a robot|Robot Check|Access Denied.*Reference #|unusual traffic from your computer|\/splashui\/captcha|hcaptcha|g-recaptcha/i;

function detectSite(rawUrl) {
  let u;
  try { u = new URL(String(rawUrl || '').trim()); } catch { return { id: 'invalid', label: '无效链接', host: '', blockedDomestic: false }; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    return { id: 'invalid', label: '仅支持 http/https', host: u.hostname, blockedDomestic: false };
  }
  const host = u.hostname.toLowerCase();
  for (const re of DOMESTIC_BLOCKED_HOSTS) {
    if (re.test(host)) {
      return { id: 'domestic_unsupported', label: '国内站点', host, blockedDomestic: true };
    }
  }
  if (/(?:^|\.)ebay\.[a-z.]+$/i.test(host)) return { id: 'ebay', label: 'eBay', host, blockedDomestic: false };
  if (/(?:^|\.)amazon\.[a-z.]+$/i.test(host) || /(?:^|\.)amzn\.to$/i.test(host)) return { id: 'amazon', label: 'Amazon', host, blockedDomestic: false };
  if (/(?:^|\.)mercari\.(?:com|jp)$/i.test(host)) return { id: 'mercari', label: 'Mercari', host, blockedDomestic: false };
  if (/auctions\.yahoo\.co\.jp$/i.test(host)) return { id: 'yahoo_auction', label: 'Yahoo拍卖', host, blockedDomestic: false };
  if (/(?:^|\.)rakuten\.co\.jp$/i.test(host)) return { id: 'rakuten', label: '乐天', host, blockedDomestic: false };
  if (/(?:^|\.)suruga-ya\.(?:jp|com)$/i.test(host)) return { id: 'surugaya', label: '骏河屋', host, blockedDomestic: false };
  if (/(?:^|\.)amiami\.(?:com|jp)$/i.test(host)) return { id: 'amiami', label: 'AmiAmi', host, blockedDomestic: false };
  return { id: 'generic', label: host.replace(/^www\./, ''), host, blockedDomestic: false };
}

function normalizeUrl(rawUrl) {
  const u = new URL(String(rawUrl || '').trim());
  // Strip noisy tracking params while preserving essential item identity params
  const dropPrefix = ['utm_', 'fbclid', 'gclid', 'mkcid', 'mkrid', 'campid', 'toolid', 'customid', '_trkparms', '_trksid', 'hash', 'ref_'];
  for (const k of [...u.searchParams.keys()]) {
    if (dropPrefix.some((p) => k.toLowerCase().startsWith(p))) u.searchParams.delete(k);
  }
  // Canonicalize eBay /itm/slug/123456789 -> /itm/123456789
  if (/(?:^|\.)ebay\.[a-z.]+$/i.test(u.hostname)) {
    const m = u.pathname.match(/\/itm\/(?:[^/]+\/)?(\d{8,16})/);
    if (m) return `${u.protocol}//${u.hostname}/itm/${m[1]}`;
  }
  // Canonicalize Amazon /.../dp/ASIN -> /dp/ASIN
  if (/(?:^|\.)amazon\.[a-z.]+$/i.test(u.hostname)) {
    const m = u.pathname.match(/\/(?:dp|gp\/product)\/([A-Z0-9]{10})/i);
    if (m) return `${u.protocol}//${u.hostname}/dp/${m[1].toUpperCase()}`;
  }
  return u.toString();
}

function decodeHtmlEntities(str) {
  return String(str || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => { try { return String.fromCodePoint(parseInt(h, 16)); } catch { return ''; } })
    .replace(/&#(\d+);/g, (_, d) => { try { return String.fromCodePoint(parseInt(d, 10)); } catch { return ''; } })
    .replace(/\s+/g, ' ')
    .trim();
}

function parseNumericPrice(raw) {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) return raw;
  const s = String(raw || '').trim();
  if (!s) return null;
  // Detect currency symbol if present
  const m = s.match(/(\d{1,3}(?:[,\s]\d{3})+(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)/);
  if (!m) return null;
  const n = Number(m[1].replace(/[,\s]/g, ''));
  return Number.isFinite(n) && n > 0 ? n : null;
}

function detectCurrency(raw, host = '') {
  const s = String(raw || '').toUpperCase();
  if (/\bJPY\b|JP\s*[¥￥]|[¥￥]|円/.test(s)) return 'JPY';
  if (/\bCAD\b|C\s*\$|CA\s*\$/.test(s)) return 'CAD';
  if (/\bAUD\b|AU\s*\$|A\s*\$/.test(s)) return 'AUD';
  if (/\bHKD\b|HK\s*\$/.test(s)) return 'HKD';
  if (/\bGBP\b|£/.test(s)) return 'GBP';
  if (/\bEUR\b|€/.test(s)) return 'EUR';
  if (/\bCNY\b|\bRMB\b/.test(s)) return 'CNY';
  if (/\bUSD\b|US\s*\$|\$/.test(s)) return 'USD';
  if (/\.co\.jp$|\.jp$/i.test(host)) return 'JPY';
  if (/\.co\.uk$/i.test(host)) return 'GBP';
  if (/\.de$|\.fr$|\.it$|\.es$/i.test(host)) return 'EUR';
  if (/\.com\.au$/i.test(host)) return 'AUD';
  if (/\.ca$/i.test(host)) return 'CAD';
  return 'USD';
}

function formatPriceText(price, currency) {
  if (!Number.isFinite(price) || price <= 0) return '未知价格';
  const cur = String(currency || '').toUpperCase();
  const sym = cur === 'JPY' ? '¥' : cur === 'USD' ? '$' : cur === 'GBP' ? '£' : cur === 'EUR' ? '€' : (cur ? cur + ' ' : '');
  const digits = cur === 'JPY' ? 0 : 2;
  return sym + price.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

function normalizeAvailability(raw) {
  const s = String(raw || '').toLowerCase();
  if (!s) return 'unknown';
  if (/outofstock|soldout|sold_out|discontinued|ended|unavailable|no longer available|売り切れ|在庫切れ|在庫なし|終了|販売終了|已售罄|已下架|无货/.test(s)) {
    return /ended|終了/.test(s) ? 'ended' : 'out_of_stock';
  }
  if (/instock|in_stock|limitedavailability|preorder|onlineonly|available|在庫あり|購入手続きへ|buy it now|add to cart|add to basket|カートに入れる/.test(s)) {
    return 'in_stock';
  }
  return 'unknown';
}

function availabilityLabel(av) {
  if (av === 'in_stock') return '有货';
  if (av === 'out_of_stock') return '已售罄/缺货';
  if (av === 'ended') return '已结束/下架';
  if (av === 'blocked') return '需人工验证';
  return '状态未知';
}

function extractFromJsonLd(html, host) {
  const blocks = [...String(html || '').matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)];
  let title = '';
  let price = null;
  let currency = '';
  let availability = 'unknown';

  function visit(node) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach(visit); return; }
    if (Array.isArray(node['@graph'])) visit(node['@graph']);
    const t = String(node['@type'] || '').toLowerCase();
    if (t.includes('product')) {
      if (!title && node.name) title = decodeHtmlEntities(node.name);
      if (node.offers) visit(node.offers);
    }
    if (t.includes('offer') || node.price != null || node.lowPrice != null) {
      if (price == null) {
        const p = parseNumericPrice(node.price != null ? node.price : node.lowPrice);
        if (p != null) price = p;
      }
      if (!currency && node.priceCurrency) currency = String(node.priceCurrency).trim().toUpperCase();
      if (availability === 'unknown' && node.availability) {
        availability = normalizeAvailability(node.availability);
      }
      if (Array.isArray(node.offers)) visit(node.offers);
    }
  }

  for (const m of blocks) {
    try {
      const parsed = JSON.parse(m[1].trim());
      visit(parsed);
    } catch {}
  }
  if (price != null && !currency) currency = detectCurrency('', host);
  return { title, price, currency, availability };
}

function extractMetaTag(html, key) {
  const re1 = new RegExp('<meta[^>]+(?:property|name)=["\']' + key + '["\'][^>]+content=["\']([^"\']+)["\']', 'i');
  const re2 = new RegExp('<meta[^>]+content=["\']([^"\']+)["\'][^>]+(?:property|name)=["\']' + key + '["\']', 'i');
  const m = html.match(re1) || html.match(re2);
  return m ? decodeHtmlEntities(m[1]) : '';
}

function normalizeCharsetName(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (!s) return '';
  if (/^(?:shift[-_]?jis|sjis|x-sjis|cp932|windows-31j|ms932)$/.test(s)) return 'shift_jis';
  if (/^(?:euc[-_]?jp|x-euc-jp)$/.test(s)) return 'euc-jp';
  if (/^(?:gbk|gb2312|gb18030)$/.test(s)) return 'gb18030';
  if (/^(?:utf[-_]?8)$/.test(s)) return 'utf-8';
  return s;
}

async function decodeResponseHtml(res, host = '') {
  const buf = Buffer.from(await res.arrayBuffer());
  const ct = String((res.headers && res.headers.get && res.headers.get('content-type')) || '');
  const ctMatch = ct.match(/charset\s*=\s*["']?([a-zA-Z0-9_-]+)/i);
  const headAscii = buf.subarray(0, Math.min(buf.length, 4096)).toString('latin1');
  const metaMatch = headAscii.match(/<meta[^>]+charset\s*=\s*["']?([a-zA-Z0-9_-]+)/i)
    || headAscii.match(/<meta[^>]+content\s*=\s*["'][^"']*charset\s*=\s*([a-zA-Z0-9_-]+)/i);
  const declared = normalizeCharsetName((ctMatch && ctMatch[1]) || (metaMatch && metaMatch[1]) || '');
  const tryDecode = (enc) => {
    try { return new TextDecoder(enc, { fatal: false }).decode(buf); } catch { return null; }
  };
  if (declared && declared !== 'utf-8') {
    const dec = tryDecode(declared);
    if (dec != null) return dec;
  }
  const utf8 = tryDecode('utf-8') || buf.toString('utf8');
  // Fallback auto-detection when Japanese site omits charset header/meta
  const badUtf8 = (utf8.match(/\uFFFD/g) || []).length;
  if (badUtf8 >= 4 && /\.jp$/i.test(String(host || ''))) {
    let best = utf8;
    let bestBad = badUtf8;
    for (const enc of ['shift_jis', 'euc-jp']) {
      const cand = tryDecode(enc);
      if (!cand) continue;
      const bad = (cand.match(/\uFFFD/g) || []).length;
      if (bad < bestBad) { best = cand; bestBad = bad; }
    }
    return best;
  }
  return utf8;
}
function parseHtmlLayer1(html, url, site) {
  const s = String(html || '');
  if (!s || s.length < 200) return { ok: false, reason: 'empty_html', layer: 1 };
  if (CAPTCHA_RE.test(s)) {
    return { ok: false, blocked: true, reason: 'captcha_or_challenge', layer: 1 };
  }

  const ld = extractFromJsonLd(s, site.host);
  let title = ld.title || extractMetaTag(s, 'og:title') || decodeHtmlEntities((s.match(/<title[^>]*>([^<]+)<\/title>/i) || [])[1] || '');
  let price = ld.price;
  let currency = ld.currency;
  let availability = ld.availability;
  let qtyNote = '';

  // OpenGraph / Meta fallback
  if (price == null) {
    const mp = extractMetaTag(s, 'product:price:amount') || extractMetaTag(s, 'og:price:amount');
    if (mp) {
      price = parseNumericPrice(mp);
      currency = extractMetaTag(s, 'product:price:currency') || extractMetaTag(s, 'og:price:currency') || detectCurrency(mp, site.host);
    }
  }
  if (availability === 'unknown') {
    const ma = extractMetaTag(s, 'product:availability') || extractMetaTag(s, 'og:availability');
    if (ma) availability = normalizeAvailability(ma);
  }

  // Site-specific refinements
  if (site.id === 'ebay') {
    title = title.replace(/\s*\|\s*eBay\s*$/i, '').trim();
    const hasBuyCue = /binBtn_btn|atcBtn_btn|x-bin-action|x-atc-action/i.test(s);
    const qm = s.match(/(\d+)\s+available|Last one/i);
    if (qm) qtyNote = /last one/i.test(qm[0]) ? '仅剩 1 件' : ('剩余 ' + qm[1] + ' 件');
    const hasPositiveStock = hasBuyCue || Boolean(qtyNote);
    if (!hasPositiveStock && /This listing has ended|Bidding has ended|The listing you(?:'|&#39;)re looking for has ended|This listing was ended by the seller|This item is out of stock/i.test(s)) {
      availability = /out of stock/i.test(s) ? 'out_of_stock' : 'ended';
    } else if (hasPositiveStock && availability !== 'in_stock') {
      availability = 'in_stock';
    }
    if (price == null) {
      const mPrice = s.match(/class="x-price-primary"[^>]*>[\s\S]{0,300}?<span[^>]*>([^<]+)<\/span>/i)
        || s.match(/"price"\s*:\s*\{\s*"value"\s*:\s*"?([\d.]+)"?\s*,\s*"currency"\s*:\s*"([A-Z]{3})"/i)
        || s.match(/"convertedFromValue"\s*:\s*([\d.]+)/i);
      if (mPrice) {
        price = parseNumericPrice(mPrice[1]);
        currency = mPrice[2] || detectCurrency(mPrice[1], site.host);
      }
    }
  } else if (site.id === 'amazon') {
    const tAmz = s.match(/id="productTitle"[^>]*>([\s\S]*?)<\/span>/i);
    if (tAmz) title = decodeHtmlEntities(tAmz[1]);
    title = title.replace(/^Amazon\.[^:]+:\s*/i, '').trim();
    if (/Currently unavailable|現在在庫切れです|一時的に在庫切れ|We don't know when or if this item will be back/i.test(s)) {
      availability = 'out_of_stock';
    } else if (/id="add-to-cart-button"|In Stock\.|在庫あり|Only \d+ left in stock|残り\d+点/i.test(s)) {
      availability = 'in_stock';
    }
    if (price == null) {
      const mAmt = s.match(/"priceAmount"\s*:\s*([\d.]+)/i)
        || s.match(/corePriceDisplay_desktop_feature_div[\s\S]{0,1200}?class="a-offscreen"[^>]*>([^<]+)<\/span>/i)
        || s.match(/class="a-price[^"]*"[^>]*>\s*<span class="a-offscreen"[^>]*>([^<]+)<\/span>/i);
      if (mAmt) {
        price = parseNumericPrice(mAmt[1]);
        currency = detectCurrency(mAmt[1], site.host);
      }
    }
    const qm = s.match(/Only\s+(\d+)\s+left in stock|残り(\d+)点/i);
    if (qm) qtyNote = '仅剩 ' + (qm[1] || qm[2]) + ' 件';
  } else {
    // 通用海外 / 日站（Mercari / 雅虎拍卖 / 乐天 / 骏河屋 / 日系官网如 FutureShop 等）库存识别
    const hasCartBtn = /カートに入れる|買い物かごに入れる|購入手続きへ|今すぐ購入|Add to Cart|Add to Bag|Buy Now/i.test(s);
    const hasSoldOut = /売り切れました|この商品は売り切れ|品切れ中|SOLD\s*OUT|完売しました|このオークションは終了しています|販売終了|在庫切れ|在庫なし|Out of Stock|Currently Unavailable/i.test(s);
    if (availability === 'unknown') {
      if (hasCartBtn) availability = 'in_stock';
      else if (hasSoldOut) availability = /終了/.test(s) ? 'ended' : 'out_of_stock';
    }
  }

  if (price != null && !currency) currency = detectCurrency('', site.host);

  const gotUseful = price != null || availability !== 'unknown';
  return {
    ok: gotUseful,
    blocked: false,
    layer: 1,
    title: title.slice(0, 90),
    price,
    currency: currency || detectCurrency('', site.host),
    availability,
    qtyNote,
    reason: gotUseful ? '' : 'incomplete_layer1',
  };
}

// Script injected into hidden Layer 2 BrowserWindow (read-only DOM extraction, zero clicks/bypass)
const LAYER2_EXTRACT_JS = `(() => {
  const bodyText = (document.body && document.body.innerText) ? document.body.innerText : '';
  const title = (document.title || '').trim();
  const captchaRe = /Pardon Our Interruption|Enter the characters you see below|Type the characters you see in this image|Verify you are human|Checking if the site connection is secure|Just a moment\\.\\.\\.|are you a robot|Robot Check|unusual traffic from your computer/i;
  if (captchaRe.test(title) || captchaRe.test(bodyText.slice(0, 2500)) || document.querySelector('iframe[src*="captcha"], iframe[src*="hcaptcha"], #captcha-form')) {
    return { blocked: true, title };
  }
  const ldScripts = Array.from(document.querySelectorAll('script[type="application/ld+json"]')).map(s => s.textContent || '');
  const getText = (sel) => {
    const el = document.querySelector(sel);
    return el ? (el.textContent || '').replace(/\\s+/g, ' ').trim() : '';
  };
  const host = (location.hostname || '').toLowerCase();
  const out = {
    blocked: false,
    host,
    finalUrl: location.href,
    title,
    h1: getText('h1'),
    ogTitle: (document.querySelector('meta[property="og:title"]') || {}).content || '',
    ldScripts: ldScripts.slice(0, 6),
    priceCandidates: [],
    statusText: '',
    hasBuyButton: false,
    qtyText: '',
  };
  const pushPrice = (txt) => {
    const t = String(txt || '').replace(/\\s+/g, ' ').trim();
    if (t && t.length <= 60) out.priceCandidates.push(t);
  };
  if (host.includes('ebay.')) {
    out.title = getText('h1.x-item-title__mainTitle') || out.h1 || out.title;
    // Prefer exact primary price span, skipping converted/approx currency hints
    const primaryEl = document.querySelector('.x-price-primary .ux-textspans, [data-testid="x-price-primary"] .ux-textspans, .x-price-primary, [data-testid="x-price-primary"]');
    const primaryTxt = primaryEl ? (primaryEl.textContent || '').replace(/\\s+/g, ' ').trim() : '';
    if (primaryTxt && !/approx|約|およそ/i.test(primaryTxt)) pushPrice(primaryTxt);
    const approxEl = document.querySelector('.x-price-approx__price');
    const approxTxt = approxEl ? (approxEl.textContent || '').replace(/\\s+/g, ' ').trim() : '';
    if (approxTxt) out.approxPriceText = approxTxt;
    if (primaryTxt) pushPrice(primaryTxt);
    // Only inspect dedicated item status banner (avoid generic .ux-message__title false hits)
    out.statusText = [
      getText('.d-statusmessage'),
      getText('[data-testid="d-statusmessage"]'),
      getText('.x-quantity__availability'),
    ].filter(Boolean).join(' | ');
    out.qtyText = getText('.x-quantity__availability');
    out.hasBuyButton = Boolean(document.querySelector('#binBtn_btn_1, #atcBtn_btn_1, [data-testid="x-bin-action"], [data-testid="x-atc-action"], a[href*="bin"], button[data-testid*="bin"]'));
  } else if (host.includes('amazon.')) {
    out.title = getText('#productTitle') || out.h1 || out.title;
    pushPrice(getText('#corePriceDisplay_desktop_feature_div .a-price .a-offscreen'));
    pushPrice(getText('#corePrice_feature_div .a-price .a-offscreen'));
    pushPrice(getText('.a-price .a-offscreen'));
    out.statusText = getText('#availability') || getText('#outOfStock');
    out.hasBuyButton = Boolean(document.querySelector('#add-to-cart-button, #buy-now-button'));
  } else if (host.includes('mercari.')) {
    out.title = out.h1 || out.title;
    pushPrice(getText('[data-testid="price"]'));
    pushPrice(getText('mer-price'));
    out.statusText = getText('[data-testid="checkout-button"]') + ' | ' + bodyText.slice(0, 1200);
    out.hasBuyButton = /購入手続きへ|Add to cart|Buy now/i.test(bodyText.slice(0, 2500)) && !/売り切れました|SOLD/i.test(getText('[data-testid="checkout-button"]'));
  } else if (host.includes('auctions.yahoo.co.jp')) {
    out.title = getText('.ProductTitle__text') || out.h1 || out.title;
    pushPrice(getText('.Price__value'));
    out.statusText = getText('.ClosedHeader__tag') || getText('.ProductNotice') || bodyText.slice(0, 1000);
    out.hasBuyButton = Boolean(document.querySelector('.Price__button, .BidButton'));
  } else {
    pushPrice(getText('[itemprop="price"]'));
    pushPrice(getText('.price, .product-price, [data-price]'));
    out.statusText = bodyText.slice(0, 1200);
    out.hasBuyButton = Boolean(document.querySelector('button[name="add"], .add-to-cart, [data-testid*="add-to-cart"]'));
  }
  return out;
})()`;

function interpretLayer2Result(dom, site) {
  if (!dom) return { ok: false, reason: 'layer2_empty', layer: 2 };
  if (dom.blocked) return { ok: false, blocked: true, reason: 'captcha_or_challenge', layer: 2 };

  // Check JSON-LD first
  const fakeHtml = (dom.ldScripts || []).map((s) => `<script type="application/ld+json">${s}</script>`).join('\n');
  const ld = extractFromJsonLd(fakeHtml, site.host);

  let title = decodeHtmlEntities(dom.title || ld.title || dom.ogTitle || dom.h1 || '')
    .replace(/\s*\|\s*eBay\s*$/i, '')
    .replace(/^Amazon\.[^:]+:\s*/i, '')
    .trim();
  let price = ld.price;
  let currency = ld.currency;
  let availability = ld.availability;
  let qtyNote = '';

  if (price == null && Array.isArray(dom.priceCandidates)) {
    for (const c of dom.priceCandidates) {
      const p = parseNumericPrice(c);
      if (p != null) {
        price = p;
        currency = detectCurrency(c, site.host);
        break;
      }
    }
  }

  const st = String(dom.statusText || '');
  const qm = String(dom.qtyText || st).match(/(\d+)\s+available|Last one|Only\s+(\d+)\s+left|残り(\d+)点/i);
  if (qm) {
    qtyNote = /last one/i.test(qm[0]) ? '仅剩 1 件' : ('剩余 ' + (qm[1] || qm[2] || qm[3]) + ' 件');
  }

  const hasPositiveStock = Boolean(dom.hasBuyButton || qtyNote);
  if (!hasPositiveStock && /This listing has ended|Bidding has ended|ended by the seller|このオークションは終了|販売終了/i.test(st)) {
    availability = 'ended';
  } else if (!hasPositiveStock && /out of stock|Currently unavailable|現在在庫切れ|一時的に在庫切れ|売り切れました|SOLD OUT|在庫なし/i.test(st)) {
    availability = 'out_of_stock';
  } else if (hasPositiveStock) {
    availability = 'in_stock';
  } else if (availability === 'unknown' && st) {
    availability = normalizeAvailability(st);
  }

  if (price != null && !currency) currency = detectCurrency('', site.host);
  const gotUseful = price != null || availability !== 'unknown';
  return {
    ok: gotUseful,
    blocked: false,
    layer: 2,
    title: title.slice(0, 90),
    price,
    currency: currency || detectCurrency('', site.host),
    availability,
    qtyNote,
    reason: gotUseful ? '' : 'incomplete_layer2',
  };
}

function createPriceWatch(options = {}) {
  const dataFile = String(options.dataFile || '');
  const BrowserWindow = options.BrowserWindow || null;
  const log = typeof options.log === 'function' ? options.log : () => {};
  const onUpdate = typeof options.onUpdate === 'function' ? options.onUpdate : () => {};
  const onAlert = typeof options.onAlert === 'function' ? options.onAlert : () => {};

  let state = {
    config: { ...DEFAULT_CONFIG },
    items: [],
  };
  let pollTimer = null;
  let refreshing = false;
  let layer2Chain = Promise.resolve();

  function load() {
    try {
      if (dataFile && fs.existsSync(dataFile)) {
        const j = JSON.parse(fs.readFileSync(dataFile, 'utf8').replace(/^\uFEFF/, '')) || {};
        state = {
          config: { ...DEFAULT_CONFIG, ...(j.config || {}) },
          items: Array.isArray(j.items) ? j.items : [],
        };
      }
    } catch (e) {
      log('price-watch load err: ' + ((e && e.message) || e));
    }
  }

  function save() {
    if (!dataFile) return;
    try {
      fs.mkdirSync(path.dirname(dataFile), { recursive: true });
      fs.writeFileSync(dataFile, JSON.stringify(state, null, 2) + '\n', 'utf8');
    } catch (e) {
      log('price-watch save err: ' + ((e && e.message) || e));
    }
  }

  load();

  function fetchLayer2(url, site) {
    if (!BrowserWindow) return Promise.resolve({ ok: false, reason: 'no_browser_window', layer: 2 });
    const run = async () => {
      let win = null;
      let timer = null;
      try {
        win = new BrowserWindow({
          show: false,
          width: 1280,
          height: 860,
          webPreferences: {
            partition: 'persist:pricewatch',
            nodeIntegration: false,
            contextIsolation: true,
            sandbox: true,
            images: false,
          },
        });
        try {
          const ua = win.webContents.getUserAgent()
            .replace(/\s*Electron\/[^\s]+/i, '')
            .replace(/\s*dsh-fishpet\/[^\s]+/i, '');
          win.webContents.setUserAgent(ua);
        } catch {}

        await new Promise((resolve, reject) => {
          let done = false;
          const finish = (err) => {
            if (done) return;
            done = true;
            if (timer) { clearTimeout(timer); timer = null; }
            if (err) reject(err); else resolve();
          };
          timer = setTimeout(() => finish(new Error('layer2_timeout')), 18000);
          win.webContents.once('did-finish-load', () => {
            setTimeout(() => finish(), 1600);
          });
          win.webContents.once('did-fail-load', (_e, code, desc, _u, isMainFrame) => {
            if (isMainFrame && code !== -3) finish(new Error('load_fail_' + code + '_' + desc));
          });
          win.loadURL(url).catch((e) => finish(e));
        });

        const dom = await win.webContents.executeJavaScript(LAYER2_EXTRACT_JS, true);
        return interpretLayer2Result(dom, site);
      } catch (e) {
        return { ok: false, reason: (e && e.message) || 'layer2_err', layer: 2 };
      } finally {
        if (timer) clearTimeout(timer);
        if (win && !win.isDestroyed()) {
          try { win.destroy(); } catch {}
        }
      }
    };
    const next = layer2Chain.then(run, run);
    layer2Chain = next.catch(() => {});
    return next;
  }

  let ebayTokenCache = { accessToken: '', expiresAt: 0 };

  function extractEbayLegacyItemId(rawUrl) {
    const m = String(rawUrl || '').match(/\/itm\/(?:[^/?#]+\/)?(\d{9,15})(?:[/?#]|$)/i);
    return m ? m[1] : '';
  }

  async function getEbayAccessToken() {
    const cid = String((state.config && state.config.ebayClientId) || '').trim();
    const csec = String((state.config && state.config.ebayClientSecret) || '').trim();
    if (!cid || !csec) return '';
    if (ebayTokenCache.accessToken && ebayTokenCache.expiresAt > Date.now() + 60000) {
      return ebayTokenCache.accessToken;
    }
    const basic = Buffer.from(`${cid}:${csec}`, 'utf8').toString('base64');
    const res = await fetch('https://api.ebay.com/identity/v1/oauth2/token', {
      method: 'POST',
      headers: {
        Authorization: 'Basic ' + basic,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: 'grant_type=client_credentials&scope=' + encodeURIComponent('https://api.ebay.com/oauth/api_scope'),
      signal: AbortSignal.timeout(12000),
    });
    if (!res.ok) throw new Error('ebay_oauth_http_' + res.status);
    const data = await res.json();
    if (!data || !data.access_token) throw new Error('ebay_oauth_no_token');
    ebayTokenCache = {
      accessToken: String(data.access_token),
      expiresAt: Date.now() + Math.max(300, Number(data.expires_in) || 7200) * 1000,
    };
    return ebayTokenCache.accessToken;
  }

  async function fetchEbayBrowseApi(url, site) {
    const legacyId = extractEbayLegacyItemId(url);
    if (!legacyId) return null;
    const cid = String((state.config && state.config.ebayClientId) || '').trim();
    const csec = String((state.config && state.config.ebayClientSecret) || '').trim();
    if (!cid || !csec) return null;
    try {
      const token = await getEbayAccessToken();
      if (!token) return null;
      const apiUrl = `https://api.ebay.com/buy/browse/v1/item/get_item_by_legacy_id?legacy_item_id=${encodeURIComponent(legacyId)}`;
      const res = await fetch(apiUrl, {
        headers: {
          Authorization: 'Bearer ' + token,
          'X-EBAY-C-MARKETPLACE-ID': /\.co\.uk$/i.test(site.host) ? 'EBAY_GB' : (/\.de$/i.test(site.host) ? 'EBAY_DE' : 'EBAY_US'),
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(12000),
      });
      if (res.status === 404) {
        return { ok: true, blocked: false, hardEnded: true, layer: 0, site, title: '', price: null, currency: 'USD', availability: 'ended', qtyNote: 'eBay 官方 API 确认商品已下架/售罄' };
      }
      if (!res.ok) return { ok: false, blocked: false, reason: 'ebay_api_http_' + res.status, layer: 0, site };
      const j = await res.json();
      const priceVal = j && j.price && j.price.value != null ? Number(j.price.value) : null;
      const cur = (j && j.price && j.price.currency) ? String(j.price.currency).toUpperCase() : 'USD';
      const avObj = Array.isArray(j && j.estimatedAvailabilities) && j.estimatedAvailabilities[0] ? j.estimatedAvailabilities[0] : {};
      const st = String(avObj.estimatedAvailabilityStatus || '').toUpperCase();
      let availability = 'in_stock';
      if (st === 'OUT_OF_STOCK' || (j && j.itemEndDate && Date.parse(j.itemEndDate) < Date.now())) {
        availability = 'out_of_stock';
      }
      const rem = avObj.estimatedRemainingQuantity;
      const qtyNote = Number.isFinite(Number(rem)) ? `官方API余量 ${rem}` : 'eBay官方API';
      return {
        ok: true,
        blocked: false,
        layer: 0,
        site,
        title: String((j && j.title) || '').slice(0, 90),
        price: Number.isFinite(priceVal) ? priceVal : null,
        currency: cur,
        availability,
        qtyNote,
      };
    } catch (e) {
      log('price-watch ebay official api err: ' + ((e && e.message) || e));
      return null;
    }
  }

  function setEbayApiCredentials(clientId, clientSecret) {
    state.config.ebayClientId = String(clientId || '').trim();
    state.config.ebayClientSecret = String(clientSecret || '').trim();
    ebayTokenCache = { accessToken: '', expiresAt: 0 };
    save();
    return Boolean(state.config.ebayClientId && state.config.ebayClientSecret);
  }

  function muteBlockedAlertsForItem(idOrQuery, mute = true) {
    const q = String(idOrQuery || '').trim().toLowerCase();
    const target = state.items.find((it) => it.id === idOrQuery || String(it.id).toLowerCase() === q || String(it.title || '').toLowerCase().includes(q));
    if (!target) return { ok: false, error: '未找到对应盯梢商品' };
    target.muteBlockedAlerts = Boolean(mute);
    save();
    return { ok: true, item: { ...target } };
  }

  async function fetchProductSnapshot(url, itemHint = null) {
    const site = detectSite(url);
    if (site.id === 'invalid') return { ok: false, error: 'INVALID_URL', message: '链接格式无效' };
    if (site.blockedDomestic) {
      return { ok: false, error: 'DOMESTIC_UNSUPPORTED', message: '当前商品盯梢仅支持海外站点（eBay / Amazon / Mercari / 雅虎拍卖 / 乐天 / 独立站等），暂不支持淘宝/京东。' };
    }
    // Layer 0: Official eBay Browse API (0 CAPTCHA, 5,000 free calls/day once Client ID/Secret configured)
    if (site.id === 'ebay') {
      const apiRes = await fetchEbayBrowseApi(url, site);
      if (apiRes && apiRes.ok) return apiRes;
    }

    // Layer 1: lightweight HTTP fetch (skip temporarily if site consistently returns 403 and Layer 2 is enabled)
    let r1 = { ok: false, reason: 'fetch_skipped', layer: 1 };
    let httpStatus = 0;
    const nowMs = Date.now();
    const skipL1 = Boolean(
      itemHint
      && state.config.useLayer2 !== false
      && BrowserWindow
      && Number(itemHint.layer1SkipUntil) > nowMs
    );
    if (!skipL1) {
      try {
        const res = await fetch(url, {
          redirect: 'follow',
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
            'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
            'Accept-Language': site.host.endsWith('.jp') ? 'ja-JP,ja;q=0.9,en;q=0.8' : 'en-US,en;q=0.9,ja;q=0.8',
          },
          signal: AbortSignal.timeout(15000),
        });
        httpStatus = res.status;
        if (res.status === 404 || res.status === 410) {
          return {
            ok: true,
            blocked: false,
            hardEnded: true,
            layer: 1,
            site,
            title: '',
            price: null,
            currency: detectCurrency('', site.host),
            availability: 'ended',
            qtyNote: '页面已不存在 (HTTP ' + res.status + ')',
          };
        }
        const html = await decodeResponseHtml(res, site.host);
        if (res.status >= 200 && res.status < 400) {
          r1 = parseHtmlLayer1(html, res.url || url, site);
          if (itemHint) { itemHint.layer1Fail403 = 0; itemHint.layer1SkipUntil = 0; }
        } else {
          r1 = { ok: false, blocked: CAPTCHA_RE.test(html), reason: 'http_' + res.status, layer: 1 };
          if (itemHint && res.status === 403) {
            itemHint.layer1Fail403 = (Number(itemHint.layer1Fail403) || 0) + 1;
            if (itemHint.layer1Fail403 >= 2) {
              itemHint.layer1SkipUntil = nowMs + 2 * 3600 * 1000;
            }
          }
        }
      } catch (e) {
        r1 = { ok: false, reason: (e && e.message) || 'fetch_err', layer: 1 };
      }
    } else {
      r1 = { ok: false, reason: 'layer1_cooldown_403', layer: 1 };
    }

    if (r1.ok) return { ...r1, site };

    // Layer 2 fallback (only if enabled, BrowserWindow available, and Layer 1 wasn't a hard CAPTCHA page)
    if (state.config.useLayer2 !== false && BrowserWindow && !r1.blocked) {
      if (!skipL1) log('price-watch layer1 incomplete (' + (r1.reason || httpStatus) + '), trying layer2 for ' + url);
      const r2 = await fetchLayer2(url, site);
      if (r2.ok || r2.blocked) return { ...r2, site };
      return { ok: false, blocked: false, layer: 2, site, reason: r2.reason || r1.reason };
    }
    return { ...r1, site };
  }

  const fastRecheckTimers = new Map();
  function scheduleFastRecheck(itemId, delayMs = 60000) {
    if (!itemId || fastRecheckTimers.has(itemId)) return;
    const t = setTimeout(async () => {
      fastRecheckTimers.delete(itemId);
      try {
        await checkOne(itemId, { emitAlerts: true, force: true });
      } catch (e) {
        log('price-watch fast recheck err: ' + ((e && e.message) || e));
      }
    }, Math.max(5000, Number(delayMs) || 60000));
    if (t.unref) t.unref();
    fastRecheckTimers.set(itemId, t);
  }

  function evaluateAndEmitAlerts(item, snap, emitAlerts) {
    const now = Date.now();
    const prevAv = item.availability;
    const prevPrice = item.lastPrice;
    const prevCurrency = String(item.currency || '').toUpperCase();
    const nextAv = snap.blocked ? 'blocked' : (snap.availability || 'unknown');
    const nextPrice = snap.price;
    const nextCurrency = String(snap.currency || prevCurrency || '').toUpperCase();

    if (snap.blocked) {
      item.consecutiveBlocked = (Number(item.consecutiveBlocked) || 0) + 1;
      const backoffMins = item.consecutiveBlocked === 1 ? 60
        : (item.consecutiveBlocked === 2 ? 120 : (item.consecutiveBlocked === 3 ? 240 : 360));
      item.nextRetryAfter = now + backoffMins * 60 * 1000;
      item.lastError = `遇到站点人机验证/访问限制（已自动退避 ${backoffMins} 分钟）`;
      item.lastCheckedAt = now;
      item.lastLayer = snap.layer || 1;
      // 夜间免打扰（23:00 - 08:30）+ 24 小时冷却 + 单品可一键静音验证提示，绝不半夜刷屏
      const hr = new Date(now).getHours();
      const mn = new Date(now).getMinutes();
      const isQuietNight = hr >= 23 || hr < 8 || (hr === 8 && mn < 30);
      const cooldownMs = Math.max(12, Number(state.config.blockedAlertCooldownHours) || 24) * 3600 * 1000;
      if (
        emitAlerts
        && !item.muteBlockedAlerts
        && !isQuietNight
        && item.consecutiveBlocked >= 2
        && (!item.lastBlockedAlertAt || now - item.lastBlockedAlertAt > cooldownMs)
      ) {
        item.lastBlockedAlertAt = now;
        onAlert({
          kind: 'blocked',
          severe: false,
          quiet: true,
          item: { ...item },
          url: item.url,
          chatLine: `【商品盯梢提醒】${item.title || item.siteLabel} 连续遇到站点人机验证，已自动降频（${backoffMins} 分钟后再试），不会误报售罄～`,
          pushTitle: `🛡 商品盯梢需确认 · ${item.siteLabel}`,
          pushBody: `${item.title || item.url}\n连续遇到人机验证，已自动退避 ${backoffMins} 分钟（不会误报售罄；可点下方静音此类提示，或等 eBay 开发者 API 审核通过后发 /price ebay <ClientID> <ClientSecret> 切官方 0 验证通道）。`,
        });
      }
      return;
    }

    item.consecutiveBlocked = 0;
    item.nextRetryAfter = 0;
    item.lastError = '';
    item.lastCheckedAt = now;
    item.lastLayer = snap.layer || 1;
    if (snap.title && (!item.title || item.title === item.url || (item.title.includes('\uFFFD') && !snap.title.includes('\uFFFD')))) item.title = snap.title;
    if (snap.qtyNote !== undefined) item.qtyNote = snap.qtyNote || '';

    // Cross-currency protection: never compare raw prices across different currencies (e.g. JPY 46,056 vs USD 284.95)
    const currencyChanged = Boolean(prevCurrency && nextCurrency && prevCurrency !== nextCurrency && prevPrice != null && nextPrice != null);
    if (currencyChanged) {
      log(`price-watch currency drift guarded for ${item.url}: ${prevCurrency} ${prevPrice} -> ${nextCurrency} ${nextPrice} (baseline recalibrated, no false alert)`);
      item.currency = nextCurrency;
      item.lastPrice = nextPrice;
      const ratio = nextPrice > 0 ? (prevPrice / nextPrice) : 1;
      if (item.initialPrice == null || ratio >= 4 || ratio <= 0.25) {
        item.initialPrice = nextPrice;
      }
      item.pendingPriceAnomaly = null;
    } else if (nextCurrency) {
      item.currency = nextCurrency;
    }

    const alerts = [];
    const name = item.title || item.siteLabel || item.url;
    const priceStr = formatPriceText(nextPrice != null ? nextPrice : item.lastPrice, item.currency);

    // 1. Sold out / Ended alert with 2-poll debounce (unless hard HTTP 404/410)
    const wantsSoldOut = prevAv === 'in_stock' && (nextAv === 'out_of_stock' || nextAv === 'ended');
    let committedAv = nextAv;
    if (wantsSoldOut && emitAlerts && !snap.hardEnded) {
      item.pendingSoldOutCount = (Number(item.pendingSoldOutCount) || 0) + 1;
      if (item.pendingSoldOutCount < 2) {
        log(`price-watch sold_out debounce 1/2 for ${item.url} (${nextAv}), scheduling 60s recheck`);
        committedAv = prevAv; // hold in_stock until 2nd confirmation
        scheduleFastRecheck(item.id, 60000);
      } else {
        item.pendingSoldOutCount = 0;
        alerts.push({
          kind: 'sold_out',
          severe: true,
          chatLine: `⚠️【商品售罄提醒】你盯着的「${name}」连续 2 次确认已变成【${availabilityLabel(nextAv)}】了！（最后价 ${priceStr}）`,
          pushTitle: `🚨 商品被买走/售罄 · ${item.siteLabel}`,
          pushBody: `${name}\n状态：有货 → ${availabilityLabel(nextAv)}\n价格：${priceStr}`,
        });
      }
    } else if (wantsSoldOut && (snap.hardEnded || !emitAlerts)) {
      item.pendingSoldOutCount = 0;
      if (emitAlerts) {
        alerts.push({
          kind: 'sold_out',
          severe: true,
          chatLine: `⚠️【商品售罄提醒】你盯着的「${name}」页面已下架（${availabilityLabel(nextAv)}）！（最后价 ${priceStr}）`,
          pushTitle: `🚨 商品被买走/售罄 · ${item.siteLabel}`,
          pushBody: `${name}\n状态：有货 → ${availabilityLabel(nextAv)}\n价格：${priceStr}`,
        });
      }
    } else if (nextAv === 'in_stock') {
      item.pendingSoldOutCount = 0;
    }

    // 2. Restock alert
    if ((prevAv === 'out_of_stock' || prevAv === 'ended') && committedAv === 'in_stock') {
      item.pendingSoldOutCount = 0;
      alerts.push({
        kind: 'restock',
        severe: true,
        chatLine: `🎉【补货上架提醒】你盯着的「${name}」重新有货啦！当前 ${priceStr}${item.qtyNote ? '（' + item.qtyNote + '）' : ''}，快去看看～`,
        pushTitle: `🎉 商品补货到货 · ${item.siteLabel}`,
        pushBody: `${name}\n状态：重新有货！\n当前价：${priceStr}${item.qtyNote ? '\n库存：' + item.qtyNote : ''}`,
      });
    }

    // 3. Target price / Price change alert (skip when currency just changed; debounce extreme single-poll glitches >=60% drop or >=150% jump)
    if (nextPrice != null && !currencyChanged) {
      if (item.initialPrice == null) item.initialPrice = nextPrice;
      const pct = (prevPrice != null && prevPrice > 0) ? (((nextPrice - prevPrice) / prevPrice) * 100) : 0;
      const isExtremeGlitch = Boolean(emitAlerts && prevPrice != null && prevPrice > 0 && (pct <= -60 || pct >= 150));
      let commitPrice = true;

      if (isExtremeGlitch) {
        const pending = item.pendingPriceAnomaly;
        const confirmed = Boolean(
          pending
          && pending.currency === item.currency
          && pending.price > 0
          && Math.abs(nextPrice - pending.price) / pending.price <= 0.15
        );
        if (!confirmed) {
          log(`price-watch extreme price glitch guarded (${prevPrice} -> ${nextPrice}, ${pct.toFixed(1)}%), waiting for 2nd confirm`);
          item.pendingPriceAnomaly = { price: nextPrice, currency: item.currency, at: now };
          commitPrice = false;
          scheduleFastRecheck(item.id, 60000);
        } else {
          item.pendingPriceAnomaly = null;
        }
      } else {
        item.pendingPriceAnomaly = null;
      }

      if (commitPrice) {
        const target = Number(item.targetPrice);
        const targetCurrencyOk = !item.targetCurrency || item.targetCurrency === item.currency;
        if (emitAlerts && targetCurrencyOk && Number.isFinite(target) && target > 0 && nextPrice <= target && !item.targetNotifiedAt) {
          item.targetNotifiedAt = now;
          alerts.push({
            kind: 'target_hit',
            severe: true,
            chatLine: `🎯【目标价达成】「${name}」降到 ${priceStr} 了（目标 ≤ ${formatPriceText(target, item.currency)}）！快去下单～`,
            pushTitle: `🎯 达到目标价 · ${priceStr}`,
            pushBody: `${name}\n当前价：${priceStr}（目标 ≤ ${formatPriceText(target, item.currency)}）\n状态：${availabilityLabel(committedAv !== 'unknown' ? committedAv : prevAv)}`,
          });
        } else if (emitAlerts && prevPrice != null && prevPrice > 0 && nextPrice !== prevPrice) {
          const dropTh = Math.max(0.1, Number(state.config.minDropPct) || 1.0);
          const riseTh = Math.max(0.1, Number(state.config.minRisePct) || 2.0);
          if (pct <= -dropTh) {
            alerts.push({
              kind: 'price_drop',
              severe: Math.abs(pct) >= 10,
              chatLine: `📉【商品降价】「${name}」从 ${formatPriceText(prevPrice, item.currency)} 降到 ${priceStr}（${pct.toFixed(1)}%）！`,
              pushTitle: `📉 降价 ${pct.toFixed(1)}% · ${priceStr}`,
              pushBody: `${name}\n${formatPriceText(prevPrice, item.currency)} → ${priceStr}\n状态：${availabilityLabel(committedAv !== 'unknown' ? committedAv : prevAv)}`,
            });
          } else if (pct >= riseTh) {
            alerts.push({
              kind: 'price_rise',
              severe: false,
              chatLine: `📈【商品涨价】「${name}」从 ${formatPriceText(prevPrice, item.currency)} 涨到 ${priceStr}（+${pct.toFixed(1)}%）`,
              pushTitle: `📈 涨价 +${pct.toFixed(1)}% · ${priceStr}`,
              pushBody: `${name}\n${formatPriceText(prevPrice, item.currency)} → ${priceStr}\n状态：${availabilityLabel(committedAv !== 'unknown' ? committedAv : prevAv)}`,
            });
          }
        }
        item.lastPrice = nextPrice;
      }
    }

    if (committedAv !== 'unknown') item.availability = committedAv;

    if (emitAlerts) {
      for (const a of alerts) {
        onAlert({ ...a, item: { ...item }, url: item.url });
      }
    }
  }

  async function addItem({ url, targetPrice = null, customTitle = '' } = {}) {
    const raw = String(url || '').trim();
    const site = detectSite(raw);
    if (site.id === 'invalid') return { ok: false, error: 'INVALID_URL', message: '链接格式不正确，请输入完整的 http/https 商品链接。' };
    if (site.blockedDomestic) {
      return { ok: false, error: 'DOMESTIC_UNSUPPORTED', message: '当前商品盯梢仅支持海外站点（eBay / Amazon / Mercari / 雅虎拍卖 / 乐天 / 独立站等），暂不支持淘宝/京东。' };
    }
    const cleanUrl = normalizeUrl(raw);
    const existing = state.items.find((x) => x.url === cleanUrl);
    if (existing) {
      if (targetPrice != null && Number(targetPrice) > 0) existing.targetPrice = Number(targetPrice);
      if (customTitle) existing.title = String(customTitle).trim().slice(0, 90);
      await checkOne(existing.id, { emitAlerts: false });
      save();
      onUpdate(getSnapshot());
      return { ok: true, existed: true, item: { ...existing }, snapshot: getSnapshot() };
    }
    if (state.items.length >= (Number(state.config.maxItems) || 20)) {
      return { ok: false, error: 'MAX_ITEMS', message: '最多同时盯梢 ' + (state.config.maxItems || 20) + ' 个商品，请先删掉旧的再添加。' };
    }

    const item = {
      id: 'pw_' + crypto.randomBytes(4).toString('hex'),
      url: cleanUrl,
      siteId: site.id,
      siteLabel: site.label,
      title: String(customTitle || '').trim().slice(0, 90),
      currency: detectCurrency('', site.host),
      initialPrice: null,
      lastPrice: null,
      targetPrice: (targetPrice != null && Number(targetPrice) > 0) ? Number(targetPrice) : null,
      targetCurrency: (targetPrice != null && Number(targetPrice) > 0) ? detectCurrency('', site.host) : '',
      targetNotifiedAt: 0,
      availability: 'unknown',
      qtyNote: '',
      enabled: true,
      createdAt: Date.now(),
      lastCheckedAt: 0,
      lastLayer: 0,
      lastError: '',
      consecutiveBlocked: 0,
      lastBlockedAlertAt: 0,
    };

    const snap = await fetchProductSnapshot(cleanUrl);
    if (snap.ok) {
      evaluateAndEmitAlerts(item, snap, false);
    } else if (snap.blocked) {
      item.availability = 'blocked';
      item.consecutiveBlocked = 1;
      item.lastError = '首次抓取遇到站点人机验证（已加入列表，后续会自动重试）';
      item.lastCheckedAt = Date.now();
    } else {
      item.lastError = '首次抓取未取到完整价格/库存（' + (snap.reason || '网络波动') + '），后续会继续重试';
      item.lastCheckedAt = Date.now();
    }

    state.items.unshift(item);
    save();
    onUpdate(getSnapshot());
    scheduleNext();
    return { ok: true, existed: false, item: { ...item }, initialSnap: snap, snapshot: getSnapshot() };
  }

  function removeItem(idOrQuery) {
    const q = String(idOrQuery || '').trim();
    if (!q) {
      if (state.items.length === 1) {
        const [removed] = state.items.splice(0, 1);
        save(); onUpdate(getSnapshot());
        return { ok: true, removed, snapshot: getSnapshot() };
      }
      return { ok: false, needChoice: state.items.length > 1, removed: null, snapshot: getSnapshot() };
    }
    let idx = state.items.findIndex((x) => x.id === q || x.url === q);
    if (idx === -1) {
      const numM = q.match(/^(?:第)?\s*(\d+)\s*(?:个|条|项)?$/);
      if (numM) {
        const n = Number(numM[1]) - 1;
        if (n >= 0 && n < state.items.length) idx = n;
      }
    }
    if (idx === -1) {
      const ql = q.toLowerCase();
      idx = state.items.findIndex((x) =>
        (x.title || '').toLowerCase().includes(ql)
        || (x.url || '').toLowerCase().includes(ql)
        || (x.siteLabel || '').toLowerCase().includes(ql)
        || (x.siteId || '').toLowerCase().includes(ql)
      );
    }
    if (idx === -1) return { ok: false, removed: null, snapshot: getSnapshot() };
    const [removed] = state.items.splice(idx, 1);
    save();
    onUpdate(getSnapshot());
    return { ok: true, removed, snapshot: getSnapshot() };
  }

  function clearAll() {
    const count = state.items.length;
    state.items = [];
    save();
    onUpdate(getSnapshot());
    if (pollTimer) { clearTimeout(pollTimer); pollTimer = null; }
    return { ok: true, count, snapshot: getSnapshot() };
  }

  function saveConfig(patch = {}) {
    const next = { ...state.config };
    if (typeof patch.enabled === 'boolean') next.enabled = patch.enabled;
    if (typeof patch.useLayer2 === 'boolean') next.useLayer2 = patch.useLayer2;
    if (patch.intervalMinutes != null) {
      const m = Math.max(5, Math.min(240, Math.round(Number(patch.intervalMinutes) || 15)));
      next.intervalMinutes = m;
    }
    if (patch.minDropPct != null) next.minDropPct = Math.max(0.1, Math.min(50, Number(patch.minDropPct) || 1));
    if (patch.minRisePct != null) next.minRisePct = Math.max(0.1, Math.min(50, Number(patch.minRisePct) || 2));
    state.config = next;
    save();
    onUpdate(getSnapshot());
    scheduleNext();
    return getSnapshot();
  }

  async function checkOne(id, { emitAlerts = true, force = false } = {}) {
    const item = state.items.find((x) => x.id === id);
    if (!item) return { ok: false, error: 'NOT_FOUND' };
    if (force) {
      item.nextRetryAfter = 0;
      item.layer1SkipUntil = 0;
    }
    const snap = await fetchProductSnapshot(item.url, item);
    if (snap.ok || snap.blocked) {
      evaluateAndEmitAlerts(item, snap, emitAlerts);
    } else {
      item.lastCheckedAt = Date.now();
      item.lastError = '抓取失败：' + (snap.reason || '网络异常');
    }
    save();
    onUpdate(getSnapshot());
    return { ok: snap.ok, blocked: Boolean(snap.blocked), item: { ...item }, snapshot: getSnapshot() };
  }

  async function refreshAll({ emitAlerts = true, force = false } = {}) {
    if (refreshing) return getSnapshot();
    const now = Date.now();
    const active = state.items.filter((x) => x.enabled !== false && (force || !x.nextRetryAfter || now >= Number(x.nextRetryAfter)));
    if (!active.length) return getSnapshot();
    refreshing = true;
    try {
      for (let i = 0; i < active.length; i++) {
        await checkOne(active[i].id, { emitAlerts, force });
        if (i < active.length - 1) {
          await new Promise((r) => setTimeout(r, 1500 + Math.floor(Math.random() * 1500)));
        }
      }
    } finally {
      refreshing = false;
    }
    return getSnapshot();
  }

  function scheduleNext() {
    if (pollTimer) { clearTimeout(pollTimer); pollTimer = null; }
    if (!state.config.enabled || !state.items.some((x) => x.enabled !== false)) return;
    const baseMs = Math.max(5, Number(state.config.intervalMinutes) || 15) * 60 * 1000;
    // Polite ±20% jitter to avoid mechanical bot cadence
    const jitter = baseMs * (0.8 + Math.random() * 0.4);
    pollTimer = setTimeout(async () => {
      try { await refreshAll({ emitAlerts: true }); } catch (e) { log('price-watch poll err: ' + ((e && e.message) || e)); }
      scheduleNext();
    }, Math.round(jitter));
  }

  function start() {
    scheduleNext();
    log('price-watch started items=' + state.items.length + ' interval=' + state.config.intervalMinutes + 'm');
  }

  function stop() {
    if (pollTimer) { clearTimeout(pollTimer); pollTimer = null; }
    for (const t of fastRecheckTimers.values()) clearTimeout(t);
    fastRecheckTimers.clear();
  }

  function formatItemSummary(item) {
    const name = item.title || item.siteLabel || item.url;
    const priceText = formatPriceText(item.lastPrice, item.currency);
    const avText = availabilityLabel(item.availability);
    const targetText = item.targetPrice ? ('，目标 ≤ ' + formatPriceText(item.targetPrice, item.currency)) : '';
    const qtyText = item.qtyNote ? ('，' + item.qtyNote) : '';
    return `[${item.siteLabel}] ${name}：${priceText}（${avText}${qtyText}${targetText}）`;
  }

  function formatBriefText() {
    if (!state.items.length) return '当前没有在盯梢的商品。直接把 eBay / Amazon 等海外商品链接发给我就能开始盯哦～';
    return state.items.map((it, i) => `${i + 1}. ${formatItemSummary(it)}`).join('\n');
  }

  function getSnapshot() {
    return {
      config: { ...state.config },
      items: state.items.map((it) => ({
        ...it,
        priceText: formatPriceText(it.lastPrice, it.currency),
        initialPriceText: it.initialPrice != null ? formatPriceText(it.initialPrice, it.currency) : '',
        availabilityText: availabilityLabel(it.availability),
      })),
    };
  }

  return {
    start,
    stop,
    getSnapshot,
    saveConfig,
    addItem,
    removeItem,
    clearAll,
    checkOne,
    refreshAll,
    formatItemSummary,
    formatBriefText,
    detectSite,
    normalizeUrl,
    setEbayApiCredentials,
    muteBlockedAlertsForItem,
    _evaluateForTest: evaluateAndEmitAlerts,
  };
}

// Parse natural-language chat intent for adding/listing/refreshing/removing overseas price watch
function parsePriceWatchChatIntent(rawText) {
  const s = String(rawText || '').trim();
  if (!s) return null;
  const urlMatch = s.match(/https?:\/\/[^\s"'<>，。！？）)]+/i);
  if (urlMatch) {
    const url = urlMatch[0].replace(/[.,;!?]+$/, '');
    const hasWatchCue = /(?:盯|监控|关注|追踪|被买走|售罄|卖掉|下架|补货|到货|有货|没货|涨价|降价|变价|掉价|便宜|提醒|推送|通知|低于|小于|以下|能做到吗|帮我看|帮我盯|看着)/i.test(s);
    const isKnownShop = /(?:ebay\.|amazon\.|amzn\.to|mercari\.|auctions\.yahoo\.co\.jp|rakuten\.co\.jp|suruga-ya\.|amiami\.|tokyokawaiilife\.)/i.test(url);
    if (hasWatchCue || isKnownShop) {
      if (/(?:取消|停止|删除|删掉|清除|清空|别盯|不盯|移除)/.test(s)) {
        return { action: 'remove', query: url };
      }
      const targetMatch = s.match(/(?:低于|小于|降到|跌到|不超过|<=?|下于)\s*[¥￥$£€]?\s*(\d+(?:\.\d{1,2})?)/i)
        || s.match(/[¥￥$£€]\s*(\d+(?:\.\d{1,2})?)\s*以下/i);
      const targetPrice = targetMatch ? Number(targetMatch[1]) : null;
      return { action: 'add', url, targetPrice: (Number.isFinite(targetPrice) && targetPrice > 0) ? targetPrice : null };
    }
  }

  // 模糊口语触发：排除明显在聊股票/行情/电脑硬件的句子
  if (/(?:股票|行情|汇率|日元|美元|内存|CPU|显卡|风扇|日历|日程|提醒我)/.test(s)) return null;
  const hasItemTopic = /(?:盯梢|盯的|商品监控|价格监控|商品盯|商品价格|商品状态|在盯)/.test(s);

  // 1) 清空/清除全部盯梢（如「清除商品盯梢」「清空盯梢」「把盯梢全删了」「全部别盯了」「取消所有商品监控」）
  if (/(?:清空|清除|全删|全部删|全部取消|全部停止|取消全部|取消所有|停止所有|删掉全部|删掉所有|删除全部|删除所有|都别盯|都不盯|不要盯了|全别盯)/.test(s)
      && /(?:盯|商品|监控|货|链接)/.test(s)) {
    return { action: 'clear_all' };
  }
  if (/^(?:清除|清空)(?:一下)?(?:商品)?(?:盯梢|监控)[吧呀呢哦~～!！。.]*$/i.test(s)) {
    return { action: 'clear_all' };
  }

  // 2) 删除/取消单个或模糊指定（如「取消盯梢 1」「别盯ebay了」「删掉商品盯梢」「停止盯梢 围巾」）
  const rmExplicit = s.match(/(?:取消|停止|删除|删掉|移除|别盯|不要盯|不盯)(?:一下)?(?:那个|这个|刚才的?)?(?:商品)?(?:盯梢|监控)?(?:里的?)?[：:\s]*(.+)$/i);
  if (rmExplicit && /(?:盯|商品监控|价格监控)/.test(s)) {
    let q = rmExplicit[1]
      .replace(/(?:那个|这个|的)?(?:商品)?(?:盯梢|监控)/g, '')
      .replace(/[了啦吧呀呢哦~～!！。.s]+$/g, '')
      .replace(/^[了啦的s]+/g, '')
      .trim();
    if (/^(?:全部|所有|全|都)$/.test(q)) return { action: 'clear_all' };
    return { action: 'remove', query: q };
  }
  if (/^(?:请|帮我)?(?:把)?(?:那个|这个)?(?:商品)?(?:盯梢|监控)(?:取消|停止|删除|删掉|移除|关掉)(?:掉|一下|吧)?[吧呀呢哦~～!！。.]*$/i.test(s)) {
    return { action: 'remove', query: '' };
  }

  // 3) 模糊刷新（如「刷新商品监控」「刷一下盯梢」「复查盯梢」「看看盯的商品怎么样了」「查一下在盯的商品价格」）
  if (/(?:刷新|刷一下|复查|重查|更新一下|再看一眼|查一?下|看看.*(?:怎么样|降价|涨价|有货|没货|售罄|被买走))/.test(s) && hasItemTopic) {
    return { action: 'refresh' };
  }

  // 4) 模糊查看列表（如「查看盯梢」「商品盯梢」「我在盯什么」「看看商品监控」「盯了哪些东西」）
  if (hasItemTopic && (s.length <= 18 || /(?:查看|看看|列出|列表|状态|哪些|什么|几个|多少|都有)/.test(s))) {
    return { action: 'list' };
  }
  return null;
}

module.exports = {
  createPriceWatch,
  parsePriceWatchChatIntent,
  detectSite,
  detectCurrency,
  normalizeUrl,
  parseHtmlLayer1,
  interpretLayer2Result,
  formatPriceText,
  availabilityLabel,
};
