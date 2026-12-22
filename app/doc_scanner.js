/* ===========================================================================
 * 大肥鱼桌宠 —— 日本生活单据拍照一键识别入日历 & 提醒模块 (doc_scanner.js)
 * ---------------------------------------------------------------------------
 * 复用内置免费多模态视觉接口 aiService.vision (glm-4v-flash)，针对日本生活常见单据：
 *   • 粗大ごみ受付票 / 粗大券（受付番号、收集日、金额）
 *   • 家电配送/安装/维修预约单（时间窗口、电话、单号）
 *   • 快递不在票（ヤマト / 佐川 / 日本郵便 追踪号、截止期）
 *   • 医院 / 役所 / 驾校 / 餐厅预约单（日期、时间、地点 → 自动挂 Google Maps 精确到达路线）
 *   • 水电煤气 / 缴费单 / 收据（截止日期、金额、番号）
 * =========================================================================== */
'use strict';

function pad2(n) {
  return String(n).padStart(2, '0');
}

function extractFirstJsonObject(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  const fenced = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const body = fenced ? fenced[1].trim() : s;
  const start = body.indexOf('{');
  const end = body.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(body.slice(start, end + 1));
  } catch {
    return null;
  }
}

function normalizeDateTime(dateStr, timeStr, nowMs = Date.now()) {
  const now = new Date(nowMs);
  const dStr = String(dateStr || '').trim();
  let year = now.getFullYear();
  let month = now.getMonth() + 1;
  let day = now.getDate();
  let hasDate = false;

  const ymd = dStr.match(/(\d{4})[-/年.](\d{1,2})[-/月.](\d{1,2})/);
  const md = !ymd ? dStr.match(/(\d{1,2})[-/月.](\d{1,2})/) : null;
  if (ymd) {
    year = Number(ymd[1]);
    month = Number(ymd[2]);
    day = Number(ymd[3]);
    hasDate = true;
  } else if (md) {
    month = Number(md[1]);
    day = Number(md[2]);
    const cand = new Date(year, month - 1, day);
    if (cand.getTime() < nowMs - 7 * 86400000) year += 1;
    hasDate = true;
  }

  let hh = 9;
  let mm = 0;
  const tStr = String(timeStr || '').trim();
  const hm = tStr.match(/(\d{1,2})\s*[:：時点]\s*(\d{1,2})?/);
  if (hm) {
    hh = Math.min(23, Math.max(0, Number(hm[1])));
    mm = Math.min(59, Math.max(0, Number(hm[2] || 0)));
  }

  const dt = new Date(year, month - 1, day, hh, mm, 0, 0);
  if (!Number.isFinite(dt.getTime())) return null;
  return {
    date: dt,
    hasDate,
    dateText: `${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())}`,
    timeText: `${pad2(dt.getHours())}:${pad2(dt.getMinutes())}`,
  };
}

/**
 * 调用内置视觉模型识别单据图片，返回结构化结果
 */
async function scanLifeDocumentImage({ aiService, buffer, mime = 'image/jpeg', caption = '', nowMs = Date.now() } = {}) {
  if (!aiService || typeof aiService.vision !== 'function') {
    return { ok: false, error: '当前环境未启用视觉识别模块（aiService.vision 不可用）' };
  }
  if (!buffer || !buffer.length) {
    return { ok: false, error: '图片数据为空' };
  }
  const now = new Date(nowMs);
  const todayIso = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
  const base64 = buffer.toString('base64');
  const dataUrl = `data:${mime || 'image/jpeg'};base64,${base64}`;

  const prompt = [
    `今天是 ${todayIso}。请仔细识别这张生活单据/收据/通知单/预约截图（可能是粗大垃圾受付、家电配送换机、快递单/不在票、医院/役所/驾校预约、机票高铁行程单、水电账单或收据）。`,
    caption ? `用户附言补充：${caption}` : '',
    '请严格只输出一个合法 JSON 对象（不要输出任何多余解释文字），字段如下：',
    '{',
    '  "kind": "单据类型（如：粗大回收/家电上门/快递不在票/出行行程/预约日程/缴费账单/收据/其他）",',
    '  "title": "简明清晰的日程/提醒标题（25字以内，保留关键事由与番号）",',
    '  "date": "YYYY-MM-DD（若只有月日请按今天推算最近年份；完全无日期则留空字符串）",',
    '  "startTime": "HH:MM（24小时制，如15:00；无具体时间留空字符串）",',
    '  "endTime": "HH:MM（如时间窗口15:00-18:00则填18:00；无则留空）",',
    '  "location": "地点/店铺/医院/车站名（无则留空）",',
    '  "refNumber": "受付番号/追踪号/预约号/订单号（无则留空）",',
    '  "amount": "金额含货币如 ¥2,600（无则留空）",',
    '  "phone": "联系电话（无则留空）",',
    '  "remindBeforeMinutes": 60,',
    '  "notes": "其他重要注意事项（如携带物品、准备现金、需贴券位置等，80字以内）"',
    '}',
  ].filter(Boolean).join('\n');

  const res = await aiService.vision({
    imageBase64: dataUrl,
    prompt,
    timeoutMs: 28000,
    maxTokens: 520,
    temperature: 0.1,
  });

  if (!res || !res.ok || !res.text) {
    return { ok: false, error: `视觉模型识别失败：${(res && res.error) || '接口无响应'}` };
  }

  const parsed = extractFirstJsonObject(res.text);
  if (!parsed) {
    return {
      ok: true,
      fallbackText: res.text.trim(),
      parsed: {
        kind: '单据文本',
        title: (caption || '生活单据记录').slice(0, 28),
        date: '',
        startTime: '',
        endTime: '',
        location: '',
        refNumber: '',
        amount: '',
        phone: '',
        remindBeforeMinutes: 60,
        notes: res.text.trim().slice(0, 180),
      },
      startObj: null,
      endObj: null,
    };
  }

  const clean = {
    kind: String(parsed.kind || '生活单据').trim(),
    title: String(parsed.title || caption || '单据事项').trim().slice(0, 48),
    date: String(parsed.date || '').trim(),
    startTime: String(parsed.startTime || '').trim(),
    endTime: String(parsed.endTime || '').trim(),
    location: String(parsed.location || '').trim(),
    refNumber: String(parsed.refNumber || '').trim(),
    amount: String(parsed.amount || '').trim(),
    phone: String(parsed.phone || '').trim(),
    remindBeforeMinutes: Math.max(0, Math.min(1440, Number(parsed.remindBeforeMinutes) || 60)),
    notes: String(parsed.notes || '').trim(),
  };

  const startObj = clean.date ? normalizeDateTime(clean.date, clean.startTime || '09:00', nowMs) : null;
  let endObj = null;
  if (startObj && clean.endTime) {
    endObj = normalizeDateTime(startObj.dateText, clean.endTime, nowMs);
    if (endObj && endObj.date.getTime() <= startObj.date.getTime()) endObj = null;
  }
  if (startObj && !endObj) {
    const endDt = new Date(startObj.date.getTime() + 60 * 60 * 1000);
    endObj = {
      date: endDt,
      hasDate: true,
      dateText: `${endDt.getFullYear()}-${pad2(endDt.getMonth() + 1)}-${pad2(endDt.getDate())}`,
      timeText: `${pad2(endDt.getHours())}:${pad2(endDt.getMinutes())}`,
    };
  }

  return {
    ok: true,
    parsed: clean,
    startObj,
    endObj,
    model: res.model || '',
  };
}

function formatScanSummaryText(scanRes) {
  if (!scanRes || !scanRes.ok || !scanRes.parsed) {
    return `⚠️ 单据识别失败：${(scanRes && scanRes.error) || '未知错误'}`;
  }
  const p = scanRes.parsed;
  const lines = [
    `📄 单据智能识别结果（${p.kind}）`,
    `• 标题：${p.title}`,
  ];
  if (scanRes.startObj) {
    const endStr = (scanRes.endObj && p.endTime) ? ` ~ ${scanRes.endObj.timeText}` : '';
    lines.push(`• 时间：${scanRes.startObj.dateText} ${p.startTime ? scanRes.startObj.timeText + endStr : '（未标明具体时刻，默认 09:00）'}`);
  } else {
    lines.push('• 时间：未识别到明确日期（可仅备份或手动补日期）');
  }
  if (p.refNumber) lines.push(`• 番号/单号：${p.refNumber}`);
  if (p.amount) lines.push(`• 金额：${p.amount}`);
  if (p.location) lines.push(`• 地点：${p.location}`);
  if (p.phone) lines.push(`• 电话：${p.phone}`);
  if (p.notes) lines.push(`• 备注：${p.notes}`);
  return lines.join('\n');
}

function buildCalendarNotes(p) {
  const parts = [];
  if (p.kind) parts.push(`类型：${p.kind}`);
  if (p.refNumber) parts.push(`番号/单号：${p.refNumber}`);
  if (p.amount) parts.push(`金额：${p.amount}`);
  if (p.location) parts.push(`地点：${p.location}`);
  if (p.phone) parts.push(`电话：${p.phone}`);
  if (p.notes) parts.push(`备注：${p.notes}`);
  parts.push('由大肥鱼生活单据拍照识别自动写入');
  return parts.join('\n');
}

module.exports = {
  scanLifeDocumentImage,
  formatScanSummaryText,
  buildCalendarNotes,
  normalizeDateTime,
  extractFirstJsonObject,
};
