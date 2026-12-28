/* ===========================================================================
 * 大肥鱼桌宠（自用版专属）—— 持久化统一提醒中心（ReminderCenter）
 * ---------------------------------------------------------------------------
 * 1. 所有提醒落地到 %APPDATA%\fishpet\pet-reminders.json，重启不丢；
 * 2. 支持绝对时间、相对时间（X分钟后）、每天重复、/remind 命令与 ICS 日历前瞻；
 * 3. 支持一键贪睡（Snooze）、已确认（Ack）与重要提醒未确认 5 分钟二次追催。
 * =========================================================================== */
'use strict';

const fs = require('fs');
const path = require('path');

const URGENT_HINT_RE = /(务必|强提醒|重要|紧急|吃药|服药|出门|赶车|航班|火车|飞机|面试|答辩|开会|会议|周会|例会|截止|deadline)/i;
const DAILY_REMIND_RE = /^(?:(?:帮我|请|麻烦)\s*)*(?:每天|每日)\s*(上午|下午|晚上|早上|早|晚|凌晨)?\s*(\d{1,2})\s*(?:[:：]\s*(\d{1,2})|点\s*(半|一刻|\d{1,2})?\s*分?)?\s*(?:提醒我(?:\s*一下)?|提醒一下(?:我)?|叫我|喊我|别忘了|记得)?(.*)$/i;
const REL_REMIND_RE = /^(?:帮我|请|麻烦)?(?:过|再过|等)?\s*(半个?小时|一刻钟|\d+(?:\.\d+)?\s*(?:个?小时|钟头|分钟|分|秒钟|秒))\s*(?:后|之后|以后)?\s*(?:提醒我(?:\s*一下)?|提醒一下(?:我)?|叫我|喊我|别忘了|记得)(.*)$/i;
const ABS_REMIND_RE = /(今天|明天|后天|今晚|明早|明晚)?\s*(上午|下午|晚上|早上|早|晚|凌晨)?\s*(\d{1,2})\s*(?:[:：]\s*(\d{1,2})|点\s*(半|一刻|\d{1,2})?\s*分?)\s*(?:提醒我(?:\s*一下)?|提醒一下(?:我)?|叫我|喊我|别忘了|记得)(.*)/i;
const CMD_REMIND_RE = /^\/remind(?:@\w+)?\s+(.+)$/i;

function normalizeChineseReminderClock(raw) {
  let s = String(raw || '');
  const cnMap = { '十二': '12', '十一': '11', '十': '10', '九': '9', '八': '8', '七': '7', '六': '6', '五': '5', '四': '4', '三': '3', '两': '2', '二': '2', '一': '1' };
  s = s.replace(/(十二|十一|十|[一二两三四五六七八九])\s*(?=点|个?小时|分钟|分)/g, (_m, k) => cnMap[k] || k);
  return s;
}

function parseMinuteToken(minColon, minDot) {
  const tok = minColon || minDot || '';
  if (tok === '半') return 30;
  if (tok === '一刻') return 15;
  return Number(tok || 0);
}

function pad2(n) {
  return String(Math.floor(Number(n) || 0)).padStart(2, '0');
}

function formatHm(ts) {
  const d = new Date(ts);
  return pad2(d.getHours()) + ':' + pad2(d.getMinutes());
}

function formatDateTime(ts) {
  const d = new Date(ts);
  const now = new Date();
  const sameDay = d.getFullYear() === now.getFullYear()
    && d.getMonth() === now.getMonth()
    && d.getDate() === now.getDate();
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  const isTomorrow = d.getFullYear() === tomorrow.getFullYear()
    && d.getMonth() === tomorrow.getMonth()
    && d.getDate() === tomorrow.getDate();
  const hm = formatHm(ts);
  if (sameDay) return '今天 ' + hm;
  if (isTomorrow) return '明天 ' + hm;
  return `${d.getMonth() + 1}月${d.getDate()}日 ${hm}`;
}

function cleanLabel(raw, fallback = '大肥鱼的提醒') {
  const s = String(raw || '')
    .replace(/^[：:\s，,。！!~～]+/, '')
    .replace(/[。！!~～\s]+$/, '')
    .trim();
  return s || fallback;
}

function stripReminderAddress(text, petName) {
  const s = String(text || '').trim();
  for (const name of [petName, '大肥鱼', '鱼鱼']) {
    if (!name || !s.startsWith(name)) continue;
    const tail = s.slice(name.length);
    if (/^[，,、：:\s]/.test(tail) || /^(?:每天|每日|明天|今天|后天)/.test(tail)) {
      return tail.replace(/^[，,、：:\s]+/, '');
    }
  }
  return s;
}

function normalizeRepeat(repeat) {
  if (repeat === 'daily' || repeat === 'monthly_last_day' || repeat === 'monthly_last_workday' || repeat === 'yearly') return repeat;
  return 'none';
}

function isRecurringRepeat(repeat) {
  return repeat === 'daily' || repeat === 'monthly_last_day' || repeat === 'monthly_last_workday' || repeat === 'yearly';
}

function lastWorkdayOfMonth(year, month, hour, min, sec) {
  const d = new Date(year, month + 1, 0, hour, min, sec, 0);
  while (d.getDay() === 0 || d.getDay() === 6) {
    d.setDate(d.getDate() - 1);
  }
  return d;
}

function advanceRepeatAt(atMs, repeat, nowMs) {
  const nextDate = new Date(atMs);
  const hour = nextDate.getHours();
  const min = nextDate.getMinutes();
  const sec = nextDate.getSeconds();
  if (repeat === 'daily') {
    while (nextDate.getTime() <= nowMs) {
      nextDate.setDate(nextDate.getDate() + 1);
    }
    return nextDate.getTime();
  }
  if (repeat === 'monthly_last_day') {
    let year = nextDate.getFullYear();
    let month = nextDate.getMonth();
    let candidate = new Date(year, month + 1, 0, hour, min, sec, 0);
    while (candidate.getTime() <= nowMs) {
      month += 1;
      candidate = new Date(year, month + 1, 0, hour, min, sec, 0);
    }
    return candidate.getTime();
  }
  if (repeat === 'monthly_last_workday') {
    let year = nextDate.getFullYear();
    let month = nextDate.getMonth();
    let candidate = lastWorkdayOfMonth(year, month, hour, min, sec);
    while (candidate.getTime() <= nowMs) {
      month += 1;
      candidate = lastWorkdayOfMonth(year, month, hour, min, sec);
    }
    return candidate.getTime();
  }
  if (repeat === 'yearly') {
    let year = nextDate.getFullYear();
    const month = nextDate.getMonth();
    const day = nextDate.getDate();
    let candidate = new Date(year, month, day, hour, min, sec, 0);
    while (candidate.getTime() <= nowMs) {
      year += 1;
      candidate = new Date(year, month, day, hour, min, sec, 0);
    }
    return candidate.getTime();
  }
  return atMs;
}

function formatReminderWhen(item) {
  if (item.repeat === 'daily') return '每天 ' + formatHm(item.at);
  if (item.repeat === 'monthly_last_day') return '每月末 ' + formatHm(item.at);
  if (item.repeat === 'yearly') {
    const d = new Date(item.at);
    return `每年 ${d.getMonth() + 1}月${d.getDate()}日 ${formatHm(item.at)}`;
  }
  return formatDateTime(item.at);
}

// Read the same scheduled records as the Today card. Queries never create or reschedule items.
function reminderQueryReply(text, center, petName) {
  const s = stripReminderAddress(text, petName).replace(/[？?。！!]+$/, '').trim();
  const recall = s.match(/^(?:(?:你)?(?:还)?记(?:得|不记得)(?:我(?:之前)?(?:让|叫|请)你)?|我(?:之前)?(?:是不是|有没有)(?:让|叫|请)你)(每天|每日)?(.*?)提醒我(?:一下)?(.+?)(?:吗|么|吧)?$/);
  const clockQuestion = s.match(/^(每天|每日)?(?:是)?几点提醒我(?:一下)?(.+?)(?:呢|呀)?$/);
  const query = s.match(/^(?:(?:请问|麻烦|帮我)\s*)?(?:查看|看看|查一下|列出|有哪些|还有哪些|有没有|还有没有|我有|我设了哪些)?(?:我的|我设置的)?(每天|每日)?的?([^，,。？！!?]{0,32}?)提醒(?:列表|事项)?(?:还在吗|还在不在|是几点|几点|有哪些|是什么时候|是什么|有吗|呢|吗)?$/);
  let daily;
  let topic;
  let clock;
  if (recall) {
    daily = recall[1];
    topic = recall[3];
    if (recall[2]) {
      const parsed = parseReminderText(recall[2] + '提醒我这件事');
      if (!parsed) return '你可以问我「有哪些提醒」，我帮你核对卡片上的时间和事项。';
      clock = formatHm(parsed.at);
    }
  } else if (clockQuestion) {
    daily = clockQuestion[1];
    topic = clockQuestion[2];
  } else if (query) {
    daily = query[1];
    topic = query[2].replace(/的$/, '').trim();
    if (topic && (!/(?:呢|吗|在不在|几点|什么时候)$/.test(s) && !/^(?:请问|查看|看看|查一下|列出|有没有|还有没有)/.test(s))) return null;
    if (/(?:取消|删除|关闭|修改|改成|改为|设置|添加|创建|新建|别再|不要|怎么|为什么|如何)/.test(topic)) return null;
  } else {
    return null;
  }
  if (/^(?:什么|啥)$/.test(topic)) topic = '';
  const rows = center.listUpcoming().filter(r => (!daily || r.repeat === 'daily')
    && (!clock || formatHm(r.at) === clock) && (!topic || r.label.includes(topic)));
  if (!rows.length) return '提醒卡片里目前没有' + (daily ? '每天重复的' : '') + (clock ? clock + ' 的' : '') + (topic ? '「' + topic + '」' : '待触发的') + '提醒。';
  return '提醒卡片里有：\n' + rows.map(r => formatReminderWhen(r) + ' 提醒你「' + r.label + '」').join('\n') + '。';
}

function parseReminderText(rawText, nowMs = Date.now(), petName = '') {
  const text = normalizeChineseReminderClock(stripReminderAddress(rawText, petName));
  if (!text) return null;
  const urgent = URGENT_HINT_RE.test(text);

  // 1. /remind 指令: /remind daily 23:00 吃药 | /remind 15m 关火 | /remind 18:30 买牛奶
  const cmdM = text.match(CMD_REMIND_RE);
  if (cmdM) {
    const rest = cmdM[1].trim();
    const dailyCmd = rest.match(/^(?:daily|每天)\s+(\d{1,2})[:：](\d{1,2})\s*(.*)$/i);
    if (dailyCmd) {
      const hour = Number(dailyCmd[1]);
      const minute = Number(dailyCmd[2]);
      if (hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59) {
        const base = new Date(nowMs);
        base.setHours(hour, minute, 0, 0);
        if (base.getTime() <= nowMs) base.setDate(base.getDate() + 1);
        return {
          at: base.getTime(),
          label: cleanLabel(dailyCmd[3]),
          repeat: 'daily',
          urgent,
        };
      }
    }
    const relCmd = rest.match(/^(\d+)\s*(s|sec|m|min|h|hr|秒|分|分钟|小时)\s+(.+)$/i);
    if (relCmd) {
      const amount = Number(relCmd[1]);
      const unit = relCmd[2].toLowerCase();
      const mult = (unit === 's' || unit === 'sec' || unit === '秒')
        ? 1000
        : (unit === 'h' || unit === 'hr' || unit === '小时')
          ? 3600000
          : 60000;
      if (amount > 0 && amount * mult <= 7 * 24 * 3600000) {
        return {
          at: nowMs + amount * mult,
          label: cleanLabel(relCmd[3]),
          repeat: 'none',
          urgent,
        };
      }
    }
    const hmCmd = rest.match(/^(明天|后天)?\s*(\d{1,2})[:：](\d{1,2})\s+(.+)$/);
    if (hmCmd) {
      const hour = Number(hmCmd[2]);
      const minute = Number(hmCmd[3]);
      if (hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59) {
        const base = new Date(nowMs);
        if (hmCmd[1] === '明天') base.setDate(base.getDate() + 1);
        if (hmCmd[1] === '后天') base.setDate(base.getDate() + 2);
        base.setHours(hour, minute, 0, 0);
        if (!hmCmd[1] && base.getTime() <= nowMs) base.setDate(base.getDate() + 1);
        return {
          at: base.getTime(),
          label: cleanLabel(hmCmd[4]),
          repeat: 'none',
          urgent,
        };
      }
    }
    // Fall through to natural language parser on rest
    return parseReminderText(rest, nowMs);
  }

  // 2. 每天循环提醒: "每天晚上23点提醒我吃药" / "每天 08:30 提醒我打卡"
  const dailyM = text.match(DAILY_REMIND_RE);
  if (dailyM) {
    const ampm = dailyM[1] || '';
    let hour = Number(dailyM[2]);
    const minute = parseMinuteToken(dailyM[3], dailyM[4]);
    if (Number.isFinite(hour) && hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59) {
      if ((ampm === '下午' || ampm === '晚上' || ampm === '晚') && hour < 12) hour += 12;
      const base = new Date(nowMs);
      base.setHours(hour, minute, 0, 0);
      if (base.getTime() <= nowMs) base.setDate(base.getDate() + 1);
      return {
        at: base.getTime(),
        label: cleanLabel(dailyM[5]),
        repeat: 'daily',
        urgent,
      };
    }
  }

  // 3. 相对时间提醒: "20分钟后提醒我拿快递" / "半小时后提醒我关火"
  const relM = text.match(REL_REMIND_RE);
  if (relM) {
    const durRaw = relM[1].replace(/\s+/g, '');
    let deltaMs = 0;
    if (/^半个?小时$/.test(durRaw)) {
      deltaMs = 30 * 60 * 1000;
    } else if (/^一刻钟$/.test(durRaw)) {
      deltaMs = 15 * 60 * 1000;
    } else {
      const m = durRaw.match(/^(\d+(?:\.\d+)?)(个?小时|钟头|分钟|分|秒钟|秒)$/);
      if (m) {
        const val = Number(m[1]);
        const u = m[2];
        if (u === '小时' || u === '个小时' || u === '钟头') deltaMs = Math.round(val * 3600000);
        else if (u === '分钟' || u === '分') deltaMs = Math.round(val * 60000);
        else deltaMs = Math.round(val * 1000);
      }
    }
    if (deltaMs >= 5000 && deltaMs <= 7 * 24 * 3600000) {
      return {
        at: nowMs + deltaMs,
        label: cleanLabel(relM[2]),
        repeat: 'none',
        urgent,
      };
    }
  }

  // 4. 绝对时间提醒: "明天下午3点15分提醒我开会" / "23:30提醒我睡觉"（含星期字样时交给 5 处理）
  const absM = !/(?:周|星期|礼拜)[一二三四五六日天]/.test(text) ? text.match(ABS_REMIND_RE) : null;
  if (absM) {
    const rawDay = absM[1] || '今天';
    const dayWord = (rawDay === '明早' || rawDay === '明晚') ? '明天' : (rawDay === '今晚' ? '今天' : rawDay);
    const inferredAmpm = (rawDay === '今晚' || rawDay === '明晚') ? '晚上' : (rawDay === '明早' ? '早上' : '');
    const ampm = absM[2] || inferredAmpm;
    let hour = Number(absM[3]);
    const minute = parseMinuteToken(absM[4], absM[5]);
    if (!Number.isFinite(hour) || hour > 23 || minute > 59) return null;
    if ((ampm === '下午' || ampm === '晚上' || ampm === '晚') && hour < 12) hour += 12;
    const base = new Date(nowMs);
    if (dayWord === '明天') base.setDate(base.getDate() + 1);
    if (dayWord === '后天') base.setDate(base.getDate() + 2);
    base.setHours(hour, minute, 0, 0);
    if (base.getTime() <= nowMs) {
      base.setDate(base.getDate() + 1);
    }
    return {
      at: base.getTime(),
      label: cleanLabel(absM[6]),
      repeat: 'none',
      urgent,
    };
  }

  // 5. 星期 / 模糊时段提醒: "周一晚上提醒我ebay的东西还没买" / "下周三下午3点提醒我开会" / "明天早上提醒我拿快递" / "今晚提醒我关灯"
  const weekdayMap = { '日': 0, '天': 0, '一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6 };
  const periodDefaultHour = {
    '凌晨': 1, '早上': 9, '早': 9, '早晨': 9, '上午': 10, '中午': 12,
    '下午': 15, '傍晚': 18, '晚上': 20, '晚': 20, '夜里': 21, '睡前': 22,
  };
  const fuzzyRe = /^(?:帮我|麻烦|记得|别忘了)?\s*(?:(这|本|下)?(?:周|星期|礼拜)([一二三四五六日天])|(今天|明天|后天|今晚|明早|明晚))?\s*(凌晨|早上|早晨|早|上午|中午|下午|傍晚|晚上|晚|夜里|睡前)?\s*(?:(\d{1,2})\s*(?:点|时|:|：)\s*(\d{1,2}|半|一刻|三刻)?分?)?\s*(?:提醒我?|叫我|喊我|通知我)\s*(.+)$/;
  const fm = text.match(fuzzyRe);
  if (fm && (fm[2] || fm[3] || fm[4])) {
    const weekPrefix = fm[1] || '';
    const wkChar = fm[2] || '';
    const rawDay = fm[3] || '';
    let period = fm[4] || '';
    if (!period && (rawDay === '今晚' || rawDay === '明晚')) period = '晚上';
    if (!period && rawDay === '明早') period = '早上';
    const hasExplicitClock = Boolean(fm[5]);
    if (hasExplicitClock || period || wkChar) {
      let hour = hasExplicitClock ? Number(fm[5]) : (periodDefaultHour[period] ?? 9);
      let minute = 0;
      if (hasExplicitClock && fm[6]) {
        if (fm[6] === '半') minute = 30;
        else if (fm[6] === '一刻') minute = 15;
        else if (fm[6] === '三刻') minute = 45;
        else minute = Number(fm[6]) || 0;
      }
      if (hasExplicitClock && (period === '下午' || period === '傍晚' || period === '晚上' || period === '晚' || period === '夜里') && hour < 12) {
        hour += 12;
      }
      if (Number.isFinite(hour) && hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59) {
        const base = new Date(nowMs);
        base.setHours(hour, minute, 0, 0);
        if (wkChar) {
          const targetDow = weekdayMap[wkChar];
          const curDow = base.getDay();
          let diff = (targetDow - curDow + 7) % 7;
          if (weekPrefix === '下') {
            // 下周X：跳到下一自然周（周一为周首）
            const daysToNextMon = ((8 - curDow) % 7) || 7;
            const offsetFromMon = targetDow === 0 ? 6 : (targetDow - 1);
            diff = daysToNextMon + offsetFromMon;
          } else if (diff === 0 && base.getTime() <= nowMs) {
            diff = 7;
          }
          base.setDate(base.getDate() + diff);
        } else if (rawDay === '明天' || rawDay === '明早' || rawDay === '明晚') {
          base.setDate(base.getDate() + 1);
        } else if (rawDay === '后天') {
          base.setDate(base.getDate() + 2);
        } else if (base.getTime() <= nowMs) {
          base.setDate(base.getDate() + 1);
        }
        return {
          at: base.getTime(),
          label: cleanLabel(fm[7]),
          repeat: 'none',
          urgent,
        };
      }
    }
  }

  return null;
}

class ReminderCenter {
  constructor(options = {}) {
    this.storageFile = String(options.storageFile || '').trim();
    this.log = typeof options.log === 'function' ? options.log : () => {};
    this.onFire = typeof options.onFire === 'function' ? options.onFire : async () => {};
    this.onFollowup = typeof options.onFollowup === 'function' ? options.onFollowup : async () => {};
    this.onCalendarDue = typeof options.onCalendarDue === 'function' ? options.onCalendarDue : async () => {};
    this.readCalendarDay = typeof options.readCalendarDay === 'function' ? options.readCalendarDay : null;
    this.calendarLeadMinutes = Math.max(1, Math.min(60, Number(options.calendarLeadMinutes) || 10));

    this.items = new Map();        // id -> reminder record
    this.pendingAck = new Map();
    this.recentFired = [];   // id -> { item, firedAt, followupAt, followedUp }
    this.calendarNotified = new Set(); // "YYYY-MM-DD|uid|start"
    this.calendarDayKey = '';
    this.tickTimer = null;
    this.calTimer = null;
    this.load();
  }

  load() {
    if (!this.storageFile) return;
    try {
      if (!fs.existsSync(this.storageFile)) return;
      const raw = JSON.parse(fs.readFileSync(this.storageFile, 'utf8').replace(/^\uFEFF/, ''));
      if (raw && Array.isArray(raw.items)) {
        for (const it of raw.items) {
          if (!it || !it.id || !Number.isFinite(Number(it.at))) continue;
          this.items.set(String(it.id), {
            id: String(it.id),
            at: Number(it.at),
            label: String(it.label || '大肥鱼的提醒'),
            repeat: normalizeRepeat(it.repeat),
            urgent: it.urgent === true,
            source: String(it.source || 'chat'),
            icloudEventUrl: String(it.icloudEventUrl || ''),
            createdAt: Number(it.createdAt) || Date.now(),
            // 2026-12-06 新增：确认状态与最后修改时间。旧记录缺字段按默认值兼容。
            confirmed: it.confirmed === true,
            confirmedAt: Number(it.confirmedAt) || 0,
            updatedAt: Number(it.updatedAt) || 0,
          });
        }
      }
      if (raw && typeof raw.calendarDayKey === 'string' && Array.isArray(raw.calendarNotified)) {
        this.calendarDayKey = raw.calendarDayKey;
        this.calendarNotified = new Set(raw.calendarNotified.map(String));
      }
      this.log('reminders loaded count=' + this.items.size);
    } catch (error) {
      this.log('reminders load failed: ' + ((error && error.message) || 'unknown'));
    }
  }

  save() {
    if (!this.storageFile) return;
    try {
      fs.mkdirSync(path.dirname(this.storageFile), { recursive: true });
      const payload = {
        version: 1,
        updatedAt: Date.now(),
        items: Array.from(this.items.values()),
        calendarDayKey: this.calendarDayKey,
        calendarNotified: Array.from(this.calendarNotified).slice(-120),
      };
      fs.writeFileSync(this.storageFile, JSON.stringify(payload, null, 2) + '\n', 'utf8');
    } catch (error) {
      this.log('reminders save failed: ' + ((error && error.message) || 'unknown'));
    }
  }

  add({ at, label, repeat = 'none', urgent = false, source = 'chat' }) {
    const ts = Number(at);
    if (!Number.isFinite(ts) || ts <= 0) return null;
    const id = 'rem-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6);
    const record = {
      id,
      at: ts,
      label: cleanLabel(label),
      repeat: normalizeRepeat(repeat),
      urgent: urgent === true,
      source: String(source || 'chat'),
      icloudEventUrl: '',
      createdAt: Date.now(),
      confirmed: false,
      confirmedAt: 0,
      updatedAt: 0,
    };
    this.items.set(id, record);
    this.save();
    return record;
  }

  setIcloudEventUrl(id, eventUrl) {
    const rec = this.items.get(String(id || ''));
    if (!rec || !eventUrl) return false;
    rec.icloudEventUrl = String(eventUrl);
    this.save();
    return true;
  }

  get(id) {
    return this.items.get(String(id || '')) || null;
  }

  remove(id) {
    const key = String(id || '');
    const existed = this.items.delete(key);
    this.pendingAck.delete(key);
    if (existed) this.save();
    return existed;
  }

  // 2026-12-06：修改时间/内容/重复规则。只改传入的字段，未传的保持原值。
  update(id, patch = {}) {
    const key = String(id || '');
    const rec = this.items.get(key);
    if (!rec) return null;
    let changed = false;
    if (patch.at != null) {
      const ts = Number(patch.at);
      if (Number.isFinite(ts) && ts > 0 && ts !== rec.at) {
        rec.at = ts;
        changed = true;
      }
    }
    if (patch.label != null) {
      const label = cleanLabel(patch.label);
      if (label && label !== rec.label) {
        rec.label = label;
        changed = true;
      }
    }
    if (patch.repeat != null) {
      const repeat = normalizeRepeat(patch.repeat);
      if (repeat !== rec.repeat) {
        rec.repeat = repeat;
        changed = true;
      }
    }
    if (!changed) return { ...rec, unchanged: true };
    rec.updatedAt = Date.now();
    rec.confirmed = false;
    rec.confirmedAt = 0;
    this.save();
    return { ...rec, unchanged: false };
  }

  // 2026-12-06：标记「用户已确认」。只有已到点（pendingAck 里）的提醒才允许确认，
  // 未到点的返回 { ok:false, reason:'not-due' }，由调用方提示「还没到时间」。
  markRecentAcked(id) {
    const now = Date.now();
    for (const rf of this.recentFired) {
      if (!id || rf.id === id) {
        rf.acked = true;
        rf.ackedAt = now;
      }
    }
  }

  confirm(id) {
    const key = String(id || '');
    const now = Date.now();
    const pending = this.pendingAck.get(key);
    const rec = this.items.get(key);
    if (pending) {
      this.pendingAck.delete(key);
      this.markRecentAcked(key);
      if (rec) {
        rec.confirmed = true;
        rec.confirmedAt = now;
        this.save();
      }
      const label = (pending.item && pending.item.label) || (rec && rec.label) || '大肥鱼的提醒';
      return { ok: true, id: key, label, wasPending: true };
    }
    if (!rec) {
      return { ok: false, reason: 'not-found', id: key };
    }
    if (now < rec.at && !(rec.firedAt && now - rec.firedAt <= 15 * 60 * 1000)) {
      return { ok: false, reason: 'not-due', id: key, at: rec.at };
    }
    rec.confirmed = true;
    rec.confirmedAt = now;
    this.pendingAck.delete(key);
    this.markRecentAcked(key);
    this.save();
    return { ok: true, id: key, label: rec.label, at: rec.at };
  }

  snooze(id, minutes = 10) {
    const mins = Math.max(1, Math.min(24 * 60, Math.round(Number(minutes) || 10)));
    const oldPending = this.pendingAck.get(String(id || ''));
    const oldItem = this.items.get(String(id || '')) || (oldPending && oldPending.item);
    this.pendingAck.delete(String(id || ''));
    const label = oldItem ? oldItem.label : '大肥鱼的提醒';
    const urgent = oldItem ? oldItem.urgent === true : false;
    return this.add({
      at: Date.now() + mins * 60000,
      label,
      repeat: 'none',
      urgent,
      source: 'snooze',
    });
  }

  acknowledge(id) {
    const key = String(id || '');
    if (key) {
      const had = this.pendingAck.delete(key);
      this.markRecentAcked(key);
      const rec = this.items.get(key);
      if (rec && (had || (rec.firedAt && Date.now() - rec.firedAt <= 15 * 60 * 1000))) {
        rec.confirmed = true;
        rec.confirmedAt = Date.now();
        this.save();
      }
      return had;
    }
    const ids = Array.from(this.pendingAck.keys());
    const hadAny = ids.length > 0;
    this.pendingAck.clear();
    this.markRecentAcked('');
    let changed = false;
    for (const k of ids) {
      const rec = this.items.get(k);
      if (rec) {
        rec.confirmed = true;
        rec.confirmedAt = Date.now();
        changed = true;
      }
    }
    if (changed) this.save();
    return hadAny;
  }

  listPendingAck(windowMs = 15 * 60 * 1000) {
    const now = Date.now();
    const out = [];
    for (const [id, entry] of Array.from(this.pendingAck.entries())) {
      if (!entry || (now - (entry.firedAt || 0)) > windowMs) {
        this.pendingAck.delete(id);
        continue;
      }
      out.push({
        id,
        label: (entry.item && entry.item.label) || '大肥鱼的提醒',
        repeat: (entry.item && entry.item.repeat) || 'none',
        urgent: Boolean(entry.item && entry.item.urgent),
        firedAt: entry.firedAt || now,
        timeText: formatHm(entry.firedAt || now),
        followedUp: Boolean(entry.followedUp),
      });
    }
    return out.sort((a, b) => b.firedAt - a.firedAt);
  }

  listRecentFired(windowMs = 20 * 60 * 1000) {
    const now = Date.now();
    this.recentFired = this.recentFired.filter((rf) => rf && (now - (rf.firedAt || 0)) <= windowMs);
    return this.recentFired
      .slice()
      .sort((a, b) => b.firedAt - a.firedAt)
      .map((rf) => ({
        ...rf,
        minutesAgo: Math.max(0, Math.round((now - rf.firedAt) / 60000)),
      }));
  }

  listUpcoming() {
    const now = Date.now();
    return Array.from(this.items.values())
      // 未到点的照常列出；已到点但还在 10 分钟待确认窗口内的也列出（卡片据此显示「确认」）
      .filter((it) => it.at > now - 60000 || (it.firedAt && now - it.firedAt <= 10 * 60 * 1000))
      .sort((a, b) => a.at - b.at)
      .map((it) => ({
        id: it.id,
        at: it.at,
        timeText: formatHm(it.at),
        dateTimeText: formatDateTime(it.at),
        label: it.label,
        repeat: it.repeat,
        urgent: it.urgent,
        source: it.source,
        confirmed: it.confirmed === true,
        confirmedAt: Number(it.confirmedAt) || 0,
        updatedAt: Number(it.updatedAt) || 0,
        due: it.at <= Date.now(),
      }));
  }

  start() {
    if (this.tickTimer) return;
    this.checkDue(true);
    this.tickTimer = setInterval(() => {
      this.checkDue(false);
    }, 15 * 1000);
    if (typeof this.tickTimer.unref === 'function') this.tickTimer.unref();

    if (this.readCalendarDay && !this.calTimer) {
      setTimeout(() => { this.checkCalendarUpcoming().catch(() => {}); }, 8000);
      this.calTimer = setInterval(() => {
        this.checkCalendarUpcoming().catch(() => {});
      }, 60 * 1000);
      if (typeof this.calTimer.unref === 'function') this.calTimer.unref();
    }
    this.log('reminder center started (count=' + this.items.size + ')');
  }

  stop() {
    if (this.tickTimer) { clearInterval(this.tickTimer); this.tickTimer = null; }
    if (this.calTimer) { clearInterval(this.calTimer); this.calTimer = null; }
  }

  checkDue(isStartup = false) {
    const now = Date.now();
    let changed = false;
    // 单次提醒到点后保留 10 分钟「待确认」窗口：卡片上能看到它并点「确认」，
    // 超时后自动清除，不会一直堆在列表里。
    const CONFIRM_WINDOW_MS = 10 * 60 * 1000;

    for (const [id, item] of Array.from(this.items.entries())) {
      if (!isRecurringRepeat(item.repeat) && item.firedAt && now - item.firedAt > CONFIRM_WINDOW_MS) {
        this.items.delete(id);
        changed = true;
        continue;
      }
      if (item.at > now) continue;
      if (item.firedAt) continue;   // 单次提醒已触发过，窗口内不再重复触发
      const lateMs = now - item.at;
      const missed = isStartup && lateMs > 2 * 60 * 1000;

      if (isRecurringRepeat(item.repeat)) {
        item.at = advanceRepeatAt(item.at, item.repeat, now);
        changed = true;
      } else {
        // 2026-12-06：不再到点即删，改成打 firedAt 保留待确认窗口（今日卡片可确认）
        item.firedAt = now;
        changed = true;
      }

      // 超过 12 小时前的陈旧过期条目不再补发打扰：
      // - 循环重复提醒（daily / monthly_last_day / yearly）：绝不删除！已顺延到下一轮次，直接跳过补发保留；
      // - 仅单次过期提醒才清理删除。
      if (missed && lateMs > 12 * 3600 * 1000) {
        if (!isRecurringRepeat(item.repeat)) {
          this.items.delete(id);
        }
        changed = true;
        continue;
      }

      const firedCopy = { ...item, firedAt: now, missed };
      if (!missed) {
        this.pendingAck.set(id, {
          item: firedCopy,
          firedAt: now,
          followupAt: item.urgent ? (now + 5 * 60 * 1000) : 0,
          followedUp: false,
        });
      }
      this.recentFired = this.recentFired.filter((rf) => rf && rf.id !== id).slice(-9);
      this.recentFired.push({
        id,
        label: item.label || '大肥鱼的提醒',
        repeat: item.repeat || 'none',
        urgent: item.urgent === true,
        timeText: formatHm(now),
        firedAt: now,
        acked: false,
        ackedAt: 0,
      });
      Promise.resolve(this.onFire(firedCopy)).catch((err) => {
        this.log('reminder onFire error: ' + ((err && err.message) || 'unknown'));
      });
    }

    // 重要提醒未确认：5 分钟后补催一次，补催后标记 followedUp=true 不再重复追催（保留待确认窗口供聊天回复衔接上下文）
    for (const [id, entry] of Array.from(this.pendingAck.entries())) {
      if (now - (entry.firedAt || 0) > 15 * 60 * 1000) {
        this.pendingAck.delete(id);
        continue;
      }
      if (!entry.followedUp && entry.followupAt > 0 && now >= entry.followupAt) {
        entry.followedUp = true;
        Promise.resolve(this.onFollowup(entry.item)).catch((err) => {
          this.log('reminder onFollowup error: ' + ((err && err.message) || 'unknown'));
        });
      }
    }

    if (changed) this.save();
  }

  async checkCalendarUpcoming() {
    if (!this.readCalendarDay) return;
    const now = new Date();
    const dayKey = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
    if (this.calendarDayKey !== dayKey) {
      this.calendarDayKey = dayKey;
      this.calendarNotified.clear();
      this.save();
    }
    let events = [];
    try {
      events = await this.readCalendarDay(now);
    } catch {
      return;
    }
    if (!Array.isArray(events) || !events.length) return;
    const nowMs = now.getTime();
    const leadMs = this.calendarLeadMinutes * 60 * 1000;
    let changed = false;

    for (const ev of events) {
      if (!ev || ev.allDay) continue;
      const startMs = Date.parse(String(ev.start || ''));
      if (!Number.isFinite(startMs)) continue;
      const diff = startMs - nowMs;
      // 距离开始 0 ~ leadMinutes 分钟内触发一次提前提醒
      if (diff <= leadMs && diff >= -60 * 1000) {
        const subject = String(ev.subject || ev.summary || '日程').trim();
        const dedupKey = `${dayKey}|${String(ev.id || ev.uid || subject)}|${Math.floor(startMs / 60000)}`;
        if (this.calendarNotified.has(dedupKey)) continue;
        this.calendarNotified.add(dedupKey);
        changed = true;
        const minsLeft = Math.max(0, Math.round(diff / 60000));
        Promise.resolve(this.onCalendarDue({
          id: 'cal-' + startMs.toString(36),
          at: startMs,
          timeText: formatHm(startMs),
          minsLeft,
          label: subject,
          urgent: URGENT_HINT_RE.test(subject),
        })).catch((err) => {
          this.log('calendar reminder notify error: ' + ((err && err.message) || 'unknown'));
        });
      }
    }
    if (changed) this.save();
  }
}


const REMINDER_ACK_BLOCK_RE = /[？?]|(?:几点|有哪些|还在吗|还在不在|帮我|查一下|看看|天气|温度|行情|怎么|为什么|啥时候|提醒我|取消|删掉|删除|改成|改为|还没|没吃|没喝|没做|没弄|没关|忘[了记吃喝做关]|快(?:吃|喝|用)完|要(?:吃|喝|用)完|记得买)/;
const REMINDER_DONE_RE = /(?:吃过[了啦叻咯呀呢哦]?|吃了|吃啦|吃叻|吃咯|吃完[了啦叻]?|刚吃[完过]?|已(?:经)?吃|喝过[了啦叻咯呀]?|喝了|喝完[了啦叻]?|刚喝|做完[了啦叻咯]?|做过[了啦]?|弄好[了啦叻]?|搞定[了啦叻]?|办完[了啦叻]?|处理好[了啦叻]?|处理完[了啦叻]?|完成[了啦叻]?|关[了掉啦]|已经关|出门[了啦]|出发[了啦]|已确认|确认[了啦]|点确认|马上去|这就去|马上吃|这就吃|这就办|记住了|记得[了啦]|不会忘|没忘)/;
const REMINDER_POLITE_ACK_RE = /(?:^|[s，,、！!~～])(?:谢谢你?|谢啦|感谢|多谢|辛苦[了啦]|收到|知道了|知道啦|知道咯|好的|好滴|好哒|好呀|好嘞|好咯|行吧?|嗯嗯?|明白|了解|ok|okay)(?:$|[s，,、。！!~～])/i;

function matchReminderAckReply(rawText, pendingItems, petName = '') {
  const list = Array.isArray(pendingItems) ? pendingItems : [];
  if (!list.length) return null;
  const cleaned = stripReminderAddress(String(rawText || ''), petName)
    .replace(/[。！!~～s]+$/g, '')
    .trim();
  if (!cleaned || cleaned.length > 60) return null;
  if (REMINDER_ACK_BLOCK_RE.test(cleaned)) return null;

  const hasDone = REMINDER_DONE_RE.test(cleaned);
  const hasPolite = REMINDER_POLITE_ACK_RE.test(cleaned);
  if (!hasDone && !hasPolite) return null;

  // Prefer matching specific pending reminder(s) if user mentioned keywords from their label
  const specific = list.filter((it) => {
    const lbl = String((it && it.label) || '').trim();
    if (!lbl) return false;
    if (cleaned.includes(lbl)) return true;
    // Extract 1-2 char meaningful nouns from short labels like "吃药" -> "药", "吃维生素" -> "维生素"
    const stem = lbl.replace(/^(?:吃|喝|去|做|关|开|买|看|写|发|打)/, '').trim();
    return stem.length >= 1 && cleaned.includes(stem);
  });

  if (specific.length) {
    return { matched: true, items: specific, strong: hasDone };
  }
  // Short conversational reply right after reminder fired (e.g., "谢谢 吃过叻", "好的", "刚弄完")
  if (cleaned.length <= 28) {
    return { matched: true, items: list, strong: hasDone };
  }
  return null;
}

function buildRecentReminderContext(center, ackedItems = [], windowMs = 15 * 60 * 1000) {
  const acked = Array.isArray(ackedItems) ? ackedItems : [];
  if (acked.length) {
    const desc = acked.map((it) => `「${it.label}」（${it.timeText || formatHm(it.firedAt || Date.now())}）`).join('、');
    return `[提醒系统同步 · 你在几分钟前刚刚主动提醒过主人：${desc}。主人刚才的回复已由系统自动确认该提醒并取消后续二次追催。请以“刚才确实是你提醒了主人”的连贯自然口吻简短回应一句即可，绝对不要说“我之前没问过你”或“你怎么突然说这个”。]`;
  }
  if (!center || typeof center.listRecentFired !== 'function') return '';
  const recent = center.listRecentFired(windowMs);
  if (!recent.length) return '';
  const lines = recent.slice(0, 3).map((rf) => {
    const ago = rf.minutesAgo <= 0 ? '刚刚' : (rf.minutesAgo + ' 分钟前');
    const st = rf.acked ? '已确认' : '尚未确认';
    return `「${rf.label}」（${rf.timeText}，${ago}触发，${st}）`;
  });
  return `[背景参考 · 你最近主动触发过以下提醒：${lines.join('；')}。如果主人正在接话回应这些提醒，请自然衔接上下文，不要装作没提醒过。]`;
}

function createReminderCenter(options) {
  return new ReminderCenter(options);
}

module.exports = {
  formatReminderWhen,
  reminderQueryReply,
  matchReminderAckReply,
  buildRecentReminderContext,
  createReminderCenter,
  parseReminderText,
  formatHm,
  formatDateTime,
  ReminderCenter,
};
