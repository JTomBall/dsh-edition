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

function formatReminderWhen(item) {
  return item.repeat === 'daily' ? '每天 ' + formatHm(item.at) : formatDateTime(item.at);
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

  // 4. 绝对时间提醒: "明天下午3点15分提醒我开会" / "23:30提醒我睡觉"
  const absM = text.match(ABS_REMIND_RE);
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
    this.pendingAck = new Map();   // id -> { item, firedAt, followupAt, followedUp }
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
            repeat: it.repeat === 'daily' ? 'daily' : 'none',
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
      repeat: repeat === 'daily' ? 'daily' : 'none',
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
      const repeat = patch.repeat === 'daily' ? 'daily' : 'none';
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
  confirm(id) {
    const key = String(id || '');
    const rec = this.items.get(key);
    if (!rec) {
      const pending = this.pendingAck.get(key);
      if (pending) {
        this.pendingAck.delete(key);
        return { ok: true, id: key, label: pending.item ? pending.item.label : '大肥鱼的提醒', wasPending: true };
      }
      return { ok: false, reason: 'not-found', id: key };
    }
    if (Date.now() < rec.at) return { ok: false, reason: 'not-due', id: key, at: rec.at };
    rec.confirmed = true;
    rec.confirmedAt = Date.now();
    this.pendingAck.delete(key);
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
      return had;
    }
    const hadAny = this.pendingAck.size > 0;
    this.pendingAck.clear();
    return hadAny;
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
      if (item.repeat !== 'daily' && item.firedAt && now - item.firedAt > CONFIRM_WINDOW_MS) {
        this.items.delete(id);
        changed = true;
        continue;
      }
      if (item.at > now) continue;
      if (item.firedAt) continue;   // 单次提醒已触发过，窗口内不再重复触发
      const lateMs = now - item.at;
      const missed = isStartup && lateMs > 2 * 60 * 1000;

      if (item.repeat === 'daily') {
        const nextDate = new Date(item.at);
        while (nextDate.getTime() <= now) {
          nextDate.setDate(nextDate.getDate() + 1);
        }
        item.at = nextDate.getTime();
        changed = true;
      } else {
        // 2026-12-06：不再到点即删，改成打 firedAt 保留待确认窗口（今日卡片可确认）
        item.firedAt = now;
        changed = true;
      }

      // 超过 12 小时前的陈旧单次过期条目直接清理，不补发打扰
      if (missed && lateMs > 12 * 3600 * 1000) {
        this.items.delete(id);
        changed = true;
        continue;
      }

      const firedCopy = { ...item, firedAt: now, missed };
      if (item.urgent && !missed) {
        this.pendingAck.set(id, {
          item: firedCopy,
          firedAt: now,
          followupAt: now + 5 * 60 * 1000,
          followedUp: false,
        });
      }
      Promise.resolve(this.onFire(firedCopy)).catch((err) => {
        this.log('reminder onFire error: ' + ((err && err.message) || 'unknown'));
      });
    }

    // 重要提醒未确认：5 分钟后补催一次，随后自动清除避免无限轰炸
    for (const [id, entry] of Array.from(this.pendingAck.entries())) {
      if (!entry.followedUp && now >= entry.followupAt) {
        entry.followedUp = true;
        this.pendingAck.delete(id);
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

function createReminderCenter(options) {
  return new ReminderCenter(options);
}

module.exports = {
  formatReminderWhen,
  reminderQueryReply,
  createReminderCenter,
  parseReminderText,
  formatHm,
  formatDateTime,
  ReminderCenter,
};
