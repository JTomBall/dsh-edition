/* ===========================================================================
 * 大肥鱼桌宠 —— 快递自动/手动双路追踪 + 去重语音吐槽 + 置き配照片识图定位 (parcel_tracker.js)
 * ---------------------------------------------------------------------------
 * 核心能力：
 *  1) 双路录入：Gmail 发货邮件自动提取（正则 + 大模型兜底） + 桌面卡片 / Telegram 手动录入；
 *  2) 智能防重：同一运单号（无论横杠/空格格式差异）绝不重复建卡；若 Gmail 已自动录入后再手动录入，
 *     自动合并备注并触发「大肥鱼口癖语音吐槽」（严格走外部声源 API，绝不用系统机械音）；
 *  3) 日本主流官方公开查单：ヤマト運輸（黑猫）/ 佐川急便 / 日本郵便（ゆうパック・EMS・クリックポスト）；
 *  4) 置き配照片视觉定位：复用内置 GLM 视觉大模型（aiService.vision）分析快递员拍的派送照片，
 *     推测放在「玄関ドア前 / 郵便受け(ポスト) / 宅配ボックス / メーターボックス」并附细节依据！
 * =========================================================================== */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const CARRIER_META = {
  yamato: {
    id: 'yamato',
    label: 'ヤマト運輸(黑猫)',
    trackUrl: (no) => `https://jizen.kuronekoyamato.co.jp/jizen/servlet/crjz.b.NQ0010?id=${encodeURIComponent(no)}`,
  },
  sagawa: {
    id: 'sagawa',
    label: '佐川急便',
    trackUrl: (no) => `https://k2k.sagawa-exp.co.jp/p/web/okurijosearch.do?okurijoNo=${encodeURIComponent(no)}`,
  },
  japanpost: {
    id: 'japanpost',
    label: '日本郵便',
    trackUrl: (no) => `https://trackings.post.japanpost.jp/services/srv/search/direct?reqCodeNo1=${encodeURIComponent(no)}`,
  },
  amazon: {
    id: 'amazon',
    label: 'Amazon配送',
    trackUrl: () => 'https://www.amazon.co.jp/gp/your-account/order-history',
  },
  other: {
    id: 'other',
    label: '其他快递',
    trackUrl: (no) => `https://www.google.com/search?q=${encodeURIComponent(no + ' 追跡')}`,
  },
};

function normalizeTrackingNo(raw) {
  return String(raw || '').replace(/[\s\-‐‑‒–—―]+/g, '').trim().toUpperCase();
}

function detectCarrier(trackingNo, contextHint = '') {
  const no = normalizeTrackingNo(trackingNo);
  const ctx = String(contextHint || '');

  // 1) Explicit carrier declaration phrases (avoids false hits from multi-carrier footer templates)
  const explicitMatch = ctx.match(/(?:お荷物は|配送方法|配送業者|運送会社|発送方法|配送会社|お届けは)[^\n]{0,24}?(佐川急便|佐川|飛脚|ヤマト運輸|ヤマト|クロネコ|宅急便|ネコポス|日本郵便|ゆうパック|ゆうパケット|クリックポスト|レターパック|ラストワンマイル)/i);
  if (explicitMatch) {
    const hit = explicitMatch[1];
    if (/佐川|飛脚/i.test(hit)) return 'sagawa';
    if (/ヤマト|クロネコ|宅急便|ネコポス/i.test(hit)) return 'yamato';
    if (/日本郵便|ゆうパック|ゆうパケット|クリックポスト|レターパック/i.test(hit)) return 'japanpost';
    if (/ラストワンマイル/i.test(hit)) return 'other';
  }

  // 2) Earliest mention in context (when template lists multiple tracking URLs, primary carrier comes first)
  const candidates = [
    { id: 'yamato', re: /ヤマト|クロネコ|kuronekoyamato|宅急便|ネコポス|EAZY|らくらくメルカリ便/i },
    { id: 'sagawa', re: /佐川|sagawa|飛脚/i },
    { id: 'japanpost', re: /日本郵便|ゆうパック|ゆうパケット|クリックポスト|レターパック|ゆうゆうメルカリ便|EMS|japanpost/i },
    { id: 'amazon', re: /amazon\.co\.jp|Amazon\s*配送|DA\d{8,}/i },
  ];
  let best = null;
  for (const c of candidates) {
    const m = c.re.exec(ctx);
    if (m && (best === null || m.index < best.index)) {
      best = { id: c.id, index: m.index };
    }
  }
  if (best) return best.id;
  if (/^DA\d{8,}$/i.test(no)) return 'amazon';

  // Pattern heuristics
  if (/^[A-Z]{2}\d{9}[A-Z]{2}$/.test(no)) return 'japanpost'; // International EMS / Registered
  if (/^\d{11,12}$/.test(no)) {
    // 12-digit numeric: Yamato commonly starts with 4/3/2/1, Japan Post 11-12 digits, Sagawa 12 digits
    if (/^[43]\d{11}$/.test(no)) return 'yamato';
    return 'yamato';
  }
  return 'other';
}

function getCarrierInfo(carrierId) {
  return CARRIER_META[carrierId] || CARRIER_META.other;
}

function statusLabel(st) {
  if (st === 'delivered') return '已送达/签收';
  if (st === 'out_for_delivery') return '派送中(配達中)';
  if (st === 'scheduled_hold') return '指定时间待派送';
  if (st === 'in_transit') return '运输中';
  if (st === 'exception') return '投递异常/不在';
  return '待发货/待更新';
}

function extractFirstJson(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  const fenced = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const body = fenced ? fenced[1].trim() : s;
  const a = body.indexOf('{');
  const b = body.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  try { return JSON.parse(body.slice(a, b + 1)); } catch { return null; }
}

// ---------------- Extract Clean Cargo/Goods Summary from Email ----------------
function extractCargoSummaryFromEmail(msg) {
  const subj = String((msg && msg.subject) || '').trim();
  const text = String((msg && msg.text) || '').replace(/\r/g, '');
  const items = [];
  const pushItem = (name, qty = '') => {
    const clean = String(name || '').replace(/\s+/g, ' ').trim().slice(0, 52);
    if (!clean || clean.length < 2) return;
    if (/^(?:注文履歴|再購入|ホリデーストア|配送状況を確認|よくあるご質問)/.test(clean)) return;
    const tag = qty ? `${clean} ×${qty}` : clean;
    if (!items.includes(tag)) items.push(tag);
  };

  // 1) Yodobashi / Rakuten / Nitori quoted bullet list: ・「商品名...」\n 5 点 ...
  const secM = text.match(/【(?:今回出荷の商品|ご注文商品|お届け商品|出荷商品|ご購入商品|商品明細)】[\s\S]{0,2200}/);
  const scanArea = secM ? secM[0] : text.slice(0, 2800);
  const yodoRe = /[・•●■]\s*「([^」]{2,120})」(?:\s*[\n\r]+\s*(?:[^\n]*?(\d+)\s*[点個本枚箱]))?/g;
  let ym;
  while ((ym = yodoRe.exec(scanArea)) !== null) {
    const nm = ym[1].replace(/\n[\s　]*/g, '').trim();
    pushItem(nm, ym[2] || '');
    if (items.length >= 4) break;
  }

  // 2) Amazon JP bullet lines: "* 商品名...\n  数量: 1"
  if (!items.length) {
    const amzRe = /(?:^|\n)\s*\*\s+([^\n]{4,140})(?:\n\s*(?:数量|Qty)[：:\s]*(\d+))?/g;
    let am;
    while ((am = amzRe.exec(text.slice(0, 2600))) !== null) {
      pushItem(am[1].replace(/\s*\|.*$/, ''), am[2] || '');
      if (items.length >= 4) break;
    }
  }

  // 3) Explicit single-line labels (supports both colon "商品名：..." and Rakuten full-width-space tabular "商品名　　　...")
  if (!items.length) {
    const lblRe = /(?:^|\n)\s*(?:■\s*)?(?:品名|商品名|お届け商品|ご注文商品|荷物内容|内容品)(?:\s*[：:]\s*|[\t 　]{2,})([^\n]{2,100})(?:\n\s*(?:注文個数|個数|数量)(?:\s*[：:]\s*|[\t 　]{1,})(\d+))?/g;
    let lm;
    while ((lm = lblRe.exec(text.slice(0, 6000))) !== null) {
      pushItem(lm[1], lm[2] || '');
      if (items.length >= 4) break;
    }
  }

  // 4) Rakuten "[商品]" block: [商品]\n商品名...\n価格 2,580(円) x 2(個)
  if (!items.length) {
    const rakM = text.slice(0, 6000).match(/(?:^|\n)\s*\[商品\]\s*\n([\s\S]{4,900}?)(?:\n\*{4,}|\n-{4,}|\n={4,}|\n\[受注番号\]|$)/);
    if (rakM) {
      const rakLines = rakM[1].split('\n').map((l) => l.trim()).filter(Boolean);
      const nameLine = rakLines.find((l) => l.length >= 3 && !/^(?:※|価格|小計|合計|送料|消費税|個数|数量|\[)/.test(l));
      const qtyM = rakM[1].match(/[x×]\s*(\d+)\s*(?:\(個\)|個|点|本|枚|セット)?/);
      if (nameLine) pushItem(nameLine, qtyM ? qtyM[1] : '');
    }
  }

  // 5) Rakuten/EC "■商品詳細" / "【ご注文商品】" fallback lines
  if (!items.length) {
    const detM = text.slice(0, 6000).match(/(?:■\s*商品詳細|【ご注文商品】|【お買い上げ商品】|【商品明細】)[\s\S]{0,1200}/);
    if (detM) {
      const detLines = detM[0].split('\n').map((l) => l.trim()).filter((l) => l.length >= 4 && !/^[-=■【】※]|^(?:商品詳細|価格|小計|合計|送料|消費税|個数|数量)/.test(l));
      for (const dl of detLines.slice(0, 3)) pushItem(dl);
    }
  }

  // 6) Amazon subject fallback: 配達中:「SwitchBot ハブミニ...」
  if (!items.length) {
    const sm = subj.match(/[「"']([^」"']{3,48})[」"']/);
    if (sm) pushItem(sm[1]);
  }

  if (items.length) {
    return items.join(' ／ ').slice(0, 180);
  }

  // 5) Courier-only status email with no item name (e.g. Yamato delivered notice)
  const factM = text.match(/\d{1,2}月\d{1,2}日(?:\([^)]+\))?\s*\d{1,2}時\d{0,2}分?にお荷物をお届けしました/)
    || text.match(/お荷物を\s*【[^】]+】\s*にお届け予定[^\n]*/);
  if (factM) {
    return factM[0].replace(/\s+/g, ' ').trim() + '（原邮件未列品名）';
  }
  return '';
}

function extractOrderNumberFromEmail(msg) {
  const blob = `${String((msg && msg.subject) || '')}\n${String((msg && msg.text) || '').slice(0, 4500)}`;
  // 1) Rakuten order number: 202126-20261223-0260930901
  const rak = blob.match(/\b(\d{6}-\d{8}-\d{10})\b/);
  if (rak) return rak[1];
  // 2) Amazon JP order number: 250-1234567-1234567
  const amz = blob.match(/\b(\d{3}-\d{7}-\d{7})\b/);
  if (amz) return amz[1];
  // 3) Explicit labeled order number
  const lbl = blob.match(/(?:ご注文番号|受注番号|注文番号|オーダー番号|Order\s*(?:Number|No\.?|ID|#))\s*[：:\s]*([A-Z0-9][A-Z0-9\-_]{7,28})/i);
  if (lbl) return lbl[1].trim();
  return '';
}

function isGenericParcelItemName(name) {
  const s = String(name || '').trim();
  if (!s || s.length < 2) return true;
  return /(?:包裹$|商品の発送詳細について|商品発送の|商品出荷状況|の商品が発送されました|お届け完了|発送についての|発送のご連絡|発送のお知らせ|お荷物お届け|出荷のお知らせ|配送のお知らせ|ご注文商品$|の荷物$)/.test(s);
}

// ---------------- Extract Tracking Info from Email (Regex + LLM) ----------------
function extractParcelFromEmailRule(msg) {
  const subj = String((msg && msg.subject) || '');
  const from = String((msg && msg.from) || '');
  const text = String((msg && msg.text) || '');
  const blob = `${subj}\n${from}\n${text.slice(0, 3500)}`;

  // Detect carrier
  const carrier = detectCarrier('', blob);

  // Extract tracking number with Japanese/English labels (strip leading item index like 【1】/ (1) / [1])
  const patterns = [
    /(?:荷物お問い合わせ番号|お問い合わせ(?:伝票)?番号|お問合?わせ(?:伝票)?番号|お問合せ(?:伝票)?番号|配送伝票番号|伝票番号|追跡番号|お荷物(?:伝票)?番号|荷物番号|送り状番号|配送番号|Tracking\s*(?:Number|ID|#))\s*[：:は]?\s*(?:【\d{1,2}】|\[\d{1,2}\]|\(\d{1,2}\))?\s*([A-Z]{0,2}\d[\d\-‐‑\s]{8,16}\d[A-Z]{0,2})/i,
    /(?:kuronekoyamato\.co\.jp|sagawa-exp\.co\.jp|post\.japanpost\.jp)[^\s"'<>]*?(?:id|okurijoNo|reqCodeNo1|number01)=([A-Z0-9\-]{10,16})/i,
    /\b(DA\d{8,14})\b/,
    /\b([A-Z]{2}\d{9}[A-Z]{2})\b/,
  ];

  let trackingNo = '';
  for (const re of patterns) {
    const m = blob.match(re);
    if (m && m[1]) {
      const cand = normalizeTrackingNo(m[1]);
      if (cand.length >= 10 && cand.length <= 18 && !/^202\d{5,}$/.test(cand)) {
        trackingNo = cand;
        break;
      }
    }
  }

  // Extract sender / merchant name (ご依頼主 / 差出人 / 〇〇様からのお荷物 / From display name)
  let senderName = '';
  const senderPatterns = [
    /(?:^|\n)\s*([^\r\n：:]{1,36}?)\s*様からのお荷物/,
    /(?:ご依頼主|差出人|荷送人|発送元|送り主|販売元|店舗名|ショップ名|出品者)\s*[：:]\s*([^\r\n]{1,40})/,
  ];
  for (const re of senderPatterns) {
    const sm = text.match(re);
    if (sm && sm[1]) {
      const cand = sm[1].replace(/^[■◆●・\s]+/, '').replace(/\s*様$/, '').trim();
      if (cand && cand.length <= 36 && !/お客様|ご依頼で送信/.test(cand)) {
        senderName = cand;
        break;
      }
    }
  }
  if (!senderName && from) {
    const disp = from.replace(/<[^>]+>/g, '').replace(/["']/g, '').trim();
    if (disp && !/ヤマト運輸|クロネコ|佐川急便|日本郵便|kuronekoyamato|sagawa|japanpost/i.test(disp)) {
      senderName = disp.slice(0, 36);
    }
  }

  // Extract ETA date / time window
  let etaDate = '';
  let etaWindow = '';
  const yamatoEtaM = blob.match(/お荷物を\s*【\s*(?:(\d{4})[年/\-.])?(\d{1,2})月(\d{1,2})日(?:\([^)]+\))?\s*([^】]*?)】\s*にお届け予定/);
  const dateM = !yamatoEtaM ? blob.match(/(?:お届け予定日|配達予定日|配送予定日|到着予定)\s*[：:]?\s*(?:(\d{4})[年/\-.])?(\d{1,2})[月/\-.](\d{1,2})日?/) : null;
  if (yamatoEtaM) {
    const y = yamatoEtaM[1] || String(new Date().getFullYear());
    etaDate = `${y}-${String(yamatoEtaM[2]).padStart(2, '0')}-${String(yamatoEtaM[3]).padStart(2, '0')}`;
    etaWindow = String(yamatoEtaM[4] || '').trim();
  } else if (dateM) {
    const y = dateM[1] || String(new Date().getFullYear());
    etaDate = `${y}-${String(dateM[2]).padStart(2, '0')}-${String(dateM[3]).padStart(2, '0')}`;
  }
  if (!etaWindow) {
    const winM = blob.match(/(?:午前中|\d{1,2}\s*[:：時]\s*00?\s*[〜~\-ー]\s*\d{1,2}\s*[:：時]\s*00?|\d{1,2}\s*[〜~\-]\s*\d{1,2}\s*時)/);
    if (winM) etaWindow = winM[0].replace(/\s+/g, '');
  }

  // Delivery completed / out-for-delivery & text drop location cue (never trigger on Yamato disclaimer)
  const isDelivered = /配達完了|お届け完了|お荷物の配達を完了|置き配(?:で|にて|により)?(?:配達|お届け|投函)?完了|置き配しました|投函完了|お届けいたしました|お荷物をお届けしました|玄関(?:ドア前)?に配達|郵便受けに配達|宅配ボックスに配達|delivered/i.test(blob);
  const isOutForDelivery = !isDelivered && /(?:^|\s)配達中[:：]|お届けに向かっています|out for delivery/i.test(blob);
  let textDropSpot = '';
  if (isDelivered) {
    if (/郵便受け|ポスト|新聞受け/i.test(blob)) textDropSpot = '一楼邮箱/郵便受け（邮件文字标注）';
    else if (/宅配ボックス|宅配ロッカー|PUDO/i.test(blob)) textDropSpot = '快递柜/宅配ボックス（邮件文字标注）';
    else if (/玄関(?:ドア)?前|玄関先|玄関に配達|置き配[（(]?玄関/i.test(blob)) textDropSpot = '门口/玄関ドア前（邮件文字标注）';
    else if (/ガスメーター|メーターボックス/i.test(blob)) textDropSpot = '煤气表箱/メーターボックス（邮件文字标注）';
  }

  // Guess item name from subject/body
  let itemName = '';
  const itemM = text.match(/(?:商品名|お届け商品|ご注文商品|品名)\s*[：:]\s*([^\r\n]{2,45})/);
  if (itemM) itemName = itemM[1].trim();
  if (!itemName) {
    const amzSubjM = subj.match(/(?:配達中|発送済み|配達完了)[:：]\s*[「「"']([^」」"']{2,42})/);
    if (amzSubjM) itemName = amzSubjM[1].trim();
  }
  if (!itemName) {
    itemName = subj
      .replace(/【[^】]+】/g, '')
      .replace(/(?:発送完了|出荷完了|配達完了|お届け予定|お荷物お届けのご案内|お荷物お届け完了のお知らせ|のお知らせ|ご案内|ご注文|Amazon\.co\.jp)/gi, '')
      .trim()
      .slice(0, 36);
  }
  if (!itemName) itemName = senderName ? `${senderName}包裹` : `${getCarrierInfo(carrier).label}包裹`;

  const cargoSummary = extractCargoSummaryFromEmail(msg);

  return {
    found: Boolean(trackingNo || isDelivered || isOutForDelivery),
    trackingNo,
    carrier: trackingNo ? detectCarrier(trackingNo, blob) : carrier,
    senderName,
    itemName,
    cargoSummary,
    etaDate,
    etaWindow,
    isDelivered,
    isOutForDelivery,
    textDropSpot,
  };
}

async function extractParcelWithAi({ aiService, msg, ruleRes }) {
  if (!aiService || typeof aiService.complete !== 'function') return ruleRes;
  if (ruleRes && ruleRes.trackingNo && ruleRes.senderName && ruleRes.itemName && ruleRes.itemName.length >= 2 && !/包裹$/.test(ruleRes.itemName)) {
    return ruleRes;
  }
  try {
    const now = new Date();
    const todayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    const prompt = [
      `今天是 ${todayStr}。请从以下发货/配送通知邮件中提取快递追踪信息，严格只输出 JSON（不要解释）：`,
      `主题：${(msg.subject || '').slice(0, 120)}`,
      `发件人：${(msg.from || '').slice(0, 80)}`,
      `正文片段：${(msg.text || '').slice(0, 1400)}`,
      '要求：1) 绝对不要把「注文番号/オーダー番号」当成 trackingNo，只提取真正的快递追跡番号/伝票番号/送り状番号（如12位纯数字或DA开头Amazon单号）；2) 若邮件只写月日如12月24日，年份按今天推算（不要瞎猜过去年份）；3) dropSpotText 仅当邮件明确写明放置位置（玄関前/郵便受け/宅配ボックス等）时才填，绝不填广告文案！',
      'JSON格式：{"isParcel":true/false,"carrier":"yamato/sagawa/japanpost/amazon/other","trackingNo":"纯快递单号无横杠，无则空","senderName":"寄件方/发货商家名，无则空","itemName":"简明商品名20字内","etaDate":"YYYY-MM-DD无则空","etaWindow":"时间段无则空","isDelivered":true/false,"dropSpotText":"明确放置位置无则空"}',
    ].join('\n');
    const r = await aiService.complete({
      prompt,
      timeoutMs: 12000,
      maxTokens: 280,
      temperature: 0.1,
    });
    const j = r && r.ok ? extractFirstJson(r.text) : null;
    if (!j || j.isParcel === false) return ruleRes;
    const rawAiNo = normalizeTrackingNo(j.trackingNo || '');
    const mergedNo = (ruleRes && ruleRes.trackingNo) || rawAiNo;
    const mergedCarrier = CARRIER_META[j.carrier] ? j.carrier : (ruleRes && ruleRes.carrier) || detectCarrier(mergedNo, msg.subject + ' ' + msg.from);
    const mergedSender = String((ruleRes && ruleRes.senderName) || j.senderName || '').trim().slice(0, 36);
    let mergedEta = String((ruleRes && ruleRes.etaDate) || j.etaDate || '').trim();
    // Guard against stale LLM training-cutoff year (e.g. 2023 when today is 2026)
    const curYear = now.getFullYear();
    if (/^\d{4}-\d{2}-\d{2}$/.test(mergedEta)) {
      const y = Number(mergedEta.slice(0, 4));
      if (y < curYear - 1) mergedEta = `${curYear}${mergedEta.slice(4)}`;
    }
    const rawSpot = String(j.dropSpotText || '').trim();
    const validAiSpot = /玄関|郵便受け|ポスト|宅配ボックス|宅配ロッカー|メーター|受付|管理人|置き配|門|ドア|front door|mailbox|locker/i.test(rawSpot) ? rawSpot : '';
    return {
      found: Boolean(mergedNo || j.isDelivered || (ruleRes && ruleRes.found)),
      trackingNo: mergedNo,
      carrier: mergedCarrier,
      senderName: mergedSender,
      itemName: String((ruleRes && ruleRes.itemName && !/包裹$/.test(ruleRes.itemName) ? ruleRes.itemName : '') || j.itemName || (ruleRes && ruleRes.itemName) || '').trim().slice(0, 42) || (mergedSender ? `${mergedSender}包裹` : `${getCarrierInfo(mergedCarrier).label}包裹`),
      cargoSummary: String((ruleRes && ruleRes.cargoSummary) || j.itemName || '').trim().slice(0, 180),
      etaDate: mergedEta,
      etaWindow: String((ruleRes && ruleRes.etaWindow) || j.etaWindow || '').trim(),
      isDelivered: Boolean((ruleRes && ruleRes.isDelivered) || j.isDelivered),
      isOutForDelivery: Boolean(ruleRes && ruleRes.isOutForDelivery),
      textDropSpot: String((ruleRes && ruleRes.textDropSpot) || validAiSpot || '').trim(),
    };
  } catch {
    return ruleRes;
  }
}

// ---------------- Live Japanese Carrier Public Tracking ----------------
async function decodeResp(res, fallbackEnc = 'utf-8') {
  const buf = Buffer.from(await res.arrayBuffer());
  const ct = String((res.headers && res.headers.get && res.headers.get('content-type')) || '');
  const m = ct.match(/charset=["']?([a-zA-Z0-9_-]+)/i);
  const rawEnc = (m && m[1] ? m[1] : fallbackEnc).toLowerCase();
  const enc = /shift|sjis|cp932|31j/.test(rawEnc) ? 'shift_jis' : /euc/.test(rawEnc) ? 'euc-jp' : 'utf-8';
  try { return new TextDecoder(enc, { fatal: false }).decode(buf); } catch { return buf.toString('utf8'); }
}

function mapJapaneseStatus(text) {
  const s = String(text || '');
  if (/配達完了|お届け済み|投函完了|宅配ボックス.*完了|引渡完了/.test(s)) return 'delivered';
  if (/配達中|持ち出し中|持出中/.test(s)) return 'out_for_delivery';
  if (/配達日.*指定|時間帯.*指定|ご指定.*保管|日時指定|営業所(?:止め|受取)|店頭受取|窓口受取/.test(s)) return 'scheduled_hold';
  if (/ご不在|持ち戻り|持戻|調査中|住所不明|宛所不明|返送/.test(s)) return 'exception';
  if (/保管中/.test(s)) return 'scheduled_hold';
  if (/発送|作業店通過|荷物受付|集荷|引受|通過|到着|輸送中/.test(s)) return 'in_transit';
  return 'pending';
}

async function queryCarrierLive(carrier, trackingNo) {
  const no = normalizeTrackingNo(trackingNo);
  if (!no) return { ok: false, reason: 'no_tracking_number' };
  const headers = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    'Accept-Language': 'ja-JP,ja;q=0.9',
  };

  try {
    if (carrier === 'yamato') {
      const form = new URLSearchParams({ number00: '1', number01: no });
      const res = await fetch('https://toi.kuronekoyamato.co.jp/cgi-bin/tneko', {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/x-www-form-urlencoded' },
        body: form.toString(),
        signal: AbortSignal.timeout(12000),
      });
      if (!res.ok) return { ok: false, reason: 'http_' + res.status };
      const html = await decodeResp(res, 'shift_jis');
      if (/伝票番号未登録|誤り/.test(html)) {
        return { ok: true, status: 'pending', statusText: 'ヤマト暂未录入系统（刚打单/待揽收）' };
      }
      // Extract status summary headline and the LATEST (last) tracking row branch + date!
      const headM = html.match(/class="tracking-invoice-block-state-title"[^>]*>([\s\S]*?)<\/div>/i)
        || html.match(/<font[^>]*>\s*(配達完了|配達中|作業店通過|発送|荷物受付|ご不在[^<]{0,20}|持戻[^<]{0,20}|宅配ボックス[^<]{0,20})\s*<\/font>/i);
      const detailM = html.match(/class="tracking-invoice-block-detail"[\s\S]*?<\/ol>/i)
        || html.match(/class="tracking-invoice-block-detail"[\s\S]{0,4000}/i);
      const detailBlock = detailM ? detailM[0] : '';
      const allNames = [...detailBlock.matchAll(/<div class="name"[^>]*>([\s\S]*?)<\/div>/gi)]
        .map((m) => m[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim())
        .filter(Boolean);
      const allDates = [...detailBlock.matchAll(/<div class="date"[^>]*>([\s\S]*?)<\/div>/gi)]
        .map((m) => m[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim())
        .filter(Boolean);
      const plain = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
      let rawSt = headM ? headM[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim() : '';
      if (!rawSt) {
        const fb = plain.match(/(配達完了(?:\(置き配\))?|配達中|作業店通過|荷物受付|発送|ご不在持ち戻り|調査中)/);
        if (fb) rawSt = fb[1];
      }
      if (!rawSt) return { ok: false, reason: 'yamato_parse_empty' };
      const latestOffice = allNames.length ? allNames[allNames.length - 1] : '';
      const latestDate = allDates.length ? allDates[allDates.length - 1] : '';
      const locTag = [latestDate, latestOffice].filter(Boolean).join(' · ');
      return {
        ok: true,
        status: mapJapaneseStatus(rawSt),
        statusText: locTag ? `${rawSt}（${locTag}）` : rawSt,
      };
    }

    if (carrier === 'japanpost') {
      const url = `https://trackings.post.japanpost.jp/services/srv/search/direct?reqCodeNo1=${encodeURIComponent(no)}&locale=ja`;
      const res = await fetch(url, { headers, signal: AbortSignal.timeout(12000) });
      if (!res.ok) return { ok: false, reason: 'http_' + res.status };
      const html = await decodeResp(res, 'utf-8');
      if (/お問い合わせ番号が見つかりません/.test(html)) {
        return { ok: true, status: 'pending', statusText: '日本郵便暂未查到记录（待揽收）' };
      }
      const rows = [
        ...html.matchAll(
          /<td[^>]*class="[^"]*w_120[^"]*"[^>]*>([\s\S]*?)<\/td>\s*<td[^>]*class="[^"]*w_150[^"]*"[^>]*>([\s\S]*?)<\/td>\s*<td[^>]*class="[^"]*w_180[^"]*"[^>]*>([\s\S]*?)<\/td>\s*<td[^>]*class="[^"]*w_105[^"]*"[^>]*>([\s\S]*?)<\/td>/gi
        ),
      ];
      const plain = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
      let rawSt = '';
      let detail = '';
      let office = '';
      let eventDate = '';
      if (rows.length) {
        const last = rows[rows.length - 1];
        const stripCell = (s) => String(s || '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
        eventDate = stripCell(last[1]);
        rawSt = stripCell(last[2]);
        detail = stripCell(last[3]);
        office = stripCell(last[4]);
      }
      if (!rawSt) {
        const allHits = [...plain.matchAll(/(お届け先にお届け済み|配達完了|持ち出し中|持出中|ご不在のため持ち戻り|保管中|通過|到着|中継|引受)/g)];
        if (allHits.length) rawSt = allHits[allHits.length - 1][1];
      }
      if (!rawSt) return { ok: false, reason: 'jp_parse_empty' };
      const etaM = plain.match(/お届け指定日[^\d]{0,12}(\d{4})[\/年-](\d{1,2})[\/月-](\d{1,2})/);
      const etaDate = etaM ? `${etaM[1]}-${String(etaM[2]).padStart(2, '0')}-${String(etaM[3]).padStart(2, '0')}` : '';
      const extraParts = [detail, office, eventDate].filter(Boolean);
      const statusText = extraParts.length ? `${rawSt}（${extraParts.join(' · ')}）` : rawSt;
      return { ok: true, status: mapJapaneseStatus(rawSt + ' ' + detail), statusText, etaDate };
    }

    if (carrier === 'sagawa') {
      const url = `https://k2k.sagawa-exp.co.jp/p/web/okurijosearch.do?okurijoNo=${encodeURIComponent(no)}`;
      const res = await fetch(url, { headers, signal: AbortSignal.timeout(12000) });
      if (!res.ok) return { ok: false, reason: 'http_' + res.status };
      const rawHtml = await decodeResp(res, 'utf-8');
      // Sagawa encodes Japanese text as decimal numeric HTML entities (&#20304;&#24029;...)
      const html = rawHtml
        .replace(/&#(\d+);/g, (_, d) => { try { return String.fromCodePoint(Number(d)); } catch { return ''; } })
        .replace(/&#x([0-9a-f]+);/gi, (_, h) => { try { return String.fromCodePoint(parseInt(h, 16)); } catch { return ''; } });
      if (/該当するデータが見つかりません|未登録|お問い合わせNo\.をお確かめ|該当なし|登録されておりません/.test(html)) {
        return { ok: true, status: 'pending', statusText: '佐川急便暂未录入系统（待揽收）' };
      }
      const plain = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
      const fb = plain.match(/(配達完了|配達中|輸送中|集荷|ご不在|営業所到着|中継)/);
      if (!fb) return { ok: false, reason: 'sagawa_parse_empty' };
      return { ok: true, status: mapJapaneseStatus(fb[1]), statusText: fb[1] };
    }

    return { ok: false, reason: 'carrier_manual_only' };
  } catch (e) {
    return { ok: false, reason: (e && e.message) || 'network_err' };
  }
}

// ---------------- Delivery Photo Visual Locator (GLM-4V) ----------------
async function analyzeDeliveryPhoto({ aiService, buffer, mime = 'image/jpeg', homeHint = '', emailText = '' } = {}) {
  if (!aiService || typeof aiService.vision !== 'function') {
    return { ok: false, error: '视觉识别模型未启用' };
  }
  if (!buffer || !buffer.length) {
    return { ok: false, error: '图片为空' };
  }
  const dataUrl = `data:${mime || 'image/jpeg'};base64,${buffer.toString('base64')}`;
  const prompt = [
    '请先严格判断这张图片是不是「快递员用手机真实拍摄的包裹放置现场实拍照片（置き配写真）」！',
    '⚠️ 重要红线：如果图片是广告横幅、卡通插画、App宣传图、商品白底图、公司Logo、或纯文字截图，必须将 isDeliveryPhoto 设为 false，严禁编造任何门框/信箱/纸箱场景！',
    homeHint ? `主人家已知环境参考（仅当确认是真实派送现场照片时参考）：${homeHint}` : '',
    emailText ? `邮件附带文字参考：${emailText.slice(0, 300)}` : '',
    '请严格只输出一个合法 JSON 对象（不要输出额外文字）：',
    '{',
    '  "isDeliveryPhoto": true或false,',
    '  "spot": "仅当 isDeliveryPhoto 为 true 时填写最可能位置（玄関ドア前 / 郵便受け / 宅配ボックス / ガスメーターボックス / 其他），否则留空",',
    '  "confidence": "高 / 中 / 低",',
    '  "boxCount": 1,',
    '  "detail": "客观描述画面中真实可见的环境与包裹细节（35字内；非实拍图写明它实际是什么图）",',
    '  "spokenSummary": "给大肥鱼口语播报用的简明定位结论（30字内；非实拍图留空）"',
    '}',
  ].filter(Boolean).join('\n');

  const res = await aiService.vision({
    imageBase64: dataUrl,
    prompt,
    timeoutMs: 28000,
    maxTokens: 320,
    temperature: 0.05,
  });
  if (!res || !res.ok || !res.text) {
    return { ok: false, error: (res && res.error) || '视觉接口无响应' };
  }
  const j = extractFirstJson(res.text);
  if (!j) {
    return { ok: false, notDeliveryPhoto: true, error: '无法确认是真实派送实拍照片' };
  }
  if (j.isDeliveryPhoto === false) {
    return {
      ok: false,
      notDeliveryPhoto: true,
      error: '该图片不是快递员实拍的置き配照片（' + String(j.detail || '宣传图/非现场照片') + '）',
    };
  }
  return {
    ok: true,
    isDeliveryPhoto: true,
    spot: String(j.spot || '位置待确认').trim(),
    confidence: String(j.confidence || '中').trim(),
    boxCount: Math.max(1, Number(j.boxCount) || 1),
    detail: String(j.detail || '').trim(),
    spokenSummary: String(j.spokenSummary || `${j.spot || '快递已送达'}`).trim(),
  };
}

// ---------------- Natural-Language Chat Intent Parser ----------------
function parseMailParcelChatIntent(rawText) {
  const s = String(rawText || '').trim();
  if (!s || /^\//.test(s) || s.length > 180) return null;

  // Gmail / Mail digest intents ("邮件汇总", "有什么新邮件", "提前汇报邮件")
  if (/(?:邮件|邮箱|gmail).{0,6}(?:汇总|汇报|摘要|简报)|(?:汇总|汇报|看看有什么).{0,4}(?:新)?(?:邮件|邮箱)/i.test(s)) {
    return { domain: 'mail', action: 'digest' };
  }
  // Gmail organize / scan intents ("整理邮件", "你帮我整理邮件了吗", "扫描全部邮件")
  if (/(?:整理|归档|清理|扫描).{0,8}(?:邮箱|邮件|gmail|收件箱)|(?:邮箱|邮件|gmail).{0,8}(?:整理|归档|清理|扫描)/i.test(s)) {
    return { domain: 'mail', action: 'preview_archive' };
  }
  if (/(?:查|看|巡检|刷新|检查|有(?:没有)?新).{0,6}(?:邮箱|邮件|gmail|收件箱)|^(?:邮箱|gmail|收件箱)[状态情况]?[吗呢呀？?。]*$/i.test(s)) {
    return { domain: 'mail', action: 'check' };
  }

  // Parcel intents: manual tracking number (supports "新快递 クロネコ 505130675571 威士忌", "黑猫 505130675571", "查快递 123456789012")
  const trackM = s.match(/(?:新快递|新包裹|查|追|追踪|加|添加|录入|记一下|记一个|盯)?\s*(?:快递|包裹|单号|运单|黑猫|クロネコ|ヤマト|yamato|佐川|sagawa|邮便|日本郵便|ゆうパック)[^A-Za-z0-9\n]{0,6}([A-Za-z]{0,2}\d[\d\-‐‑]{8,16}\d[A-Za-z]{0,2})/i)
    || s.match(/(?:快递|包裹|单号|运单)[：:\s]+([A-Za-z]{0,2}\d[\d\-‐‑]{8,16}\d[A-Za-z]{0,2})/i);
  if (trackM && trackM[1]) {
    const no = normalizeTrackingNo(trackM[1]);
    if (no.length >= 10 && no.length <= 18) {
      const rest = s
        .replace(trackM[0], ' ')
        .replace(/^(?:帮我|请|把|一下|备注|商品|是|新快递|新包裹|黑猫|クロネコ|ヤマト|佐川|日本郵便)+/i, '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 40);
      return { domain: 'parcel', action: 'add', trackingNo: no, carrier: detectCarrier(no, s), itemName: rest };
    }
  }
  // Parcel mark done ("签收快递 1", "标已签收 威士忌", "把快递1标记签收")
  const doneM = s.match(/^(?:请|帮我)?(?:把)?(?:快递|包裹)?\s*([^\s，,。]{1,24}?)\s*(?:标记?为?已?签收|签收了|已签收|已收到)[吧呀呢哦!！。]*$/i)
    || s.match(/^(?:请|帮我)?(?:标记?为?已?签收|签收)(?:一下)?(?:快递|包裹)?\s*(.+)$/i);
  if (doneM && /(?:快递|包裹|签收)/.test(s) && !/怎么|什么时候|还没/.test(s)) {
    const q = String(doneM[1] || '').replace(/^(?:第|号|#)/, '').trim();
    if (q) return { domain: 'parcel', action: 'done', query: q };
  }
  if (/(?:刷新|更新|重查).{0,6}(?:快递|包裹|物流)/.test(s)) {
    return { domain: 'parcel', action: 'refresh' };
  }
  if (/(?:已拉取|拉取|已抓|抓到|详单|明细|货物摘要|发出方).{0,6}(?:快递|包裹)|(?:快递|包裹).{0,6}(?:详单|明细|货物摘要|发出方|抓到了)/.test(s)) {
    return { domain: 'parcel', action: 'list_detailed' };
  }
  if (/(?:查|看|列出|有什么|几个|有(?:没有)?新|到哪|到了|怎么样).{0,6}(?:快递|包裹|物流)|(?:快递|包裹|物流).{0,6}(?:到哪|到了|怎么样|状态|情况|抓到了吗|有新的吗)|^(?:快递|我的快递|在途快递|包裹|新包裹)[列表状态情况吗呢？?。]*$/i.test(s)) {
    return { domain: 'parcel', action: 'list' };
  }
  return null;
}

module.exports = {
  CARRIER_META,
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
};
