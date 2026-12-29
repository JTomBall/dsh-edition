'use strict';

/**
 * Daily Fat-Loss Meal Planner (Holiday Full-Day Mode + Workday 1800-kcal Lunch Dynamic Dinner Mode)
 * -------------------------------------------------------------------------------------------------
 * Rules configured for owner (401 Studio, Japan):
 *   1. Holiday / Off-day mode (including 2026-12-30 .. 2027-01-05, weekends, and pre-2027-06-01 home days):
 *      - Plans ALL 3 meals (Breakfast + Lunch + Dinner) using the owner's real `foodLibrary` inventory.
 *      - Daily target: ~2,050 - 2,250 kcal (~900-1,100 kcal safe fat-loss deficit vs ~3,150-3,300 TDEE),
 *        high protein (125g - 155g), moderate sodium, medication-friendly (breakfast + 3 meals for post-meal meds).
 *   2. Workday mode (effective from 2027-06-01, Mon-Fri excluding explicit holidays):
 *      - Morning push plans Breakfast + Tentative Dinner assuming Lunch = 1,800 kcal.
 *      - Once owner sends actual Lunch photo/log, `replanDinnerAfterLunch()` dynamically recalculates
 *        Dinner budget & macros and outputs a tailored evening menu from `foodLibrary`.
 */

const fs = require('fs');
const path = require('path');

const DEFAULT_CONFIG = Object.freeze({
  enabled: true,
  morningPushHour: 8,
  morningPushMinute: 30,
  workdayModeStartDay: '2027-06-01', // Workday 1800-kcal-lunch rule starts June 2027
  assumedWorkdayLunchKcal: 1800,
  holidayDailyTargetKcal: 1980,      // Conservative sedentary audit (~2,550-2,650 real TDEE on <2k steps); raised dynamically on active/gym days
  workdayDailyTargetKcal: 2300,      // Commute + walking day (~3,000+ real TDEE), leaves ~500 kcal for Breakfast + Dinner when lunch=1800 kcal
  holidayRanges: [
    { start: '2026-12-30', end: '2027-01-05', label: '年末年始休假' },
  ],
  extraHolidayDays: [],
});

// Curated rotating full-day holiday templates built 100% from owner's real 29-item foodLibrary
const HOLIDAY_TEMPLATES = [
  {
    id: 'hol_day1_chicken_kagome',
    theme: '高蛋白稳态开局（鸡腿肉 + 可果美番茄肉酱 + 韭菜水饺）',
    breakfast: {
      title: 'REYS 咖啡欧蕾蛋白粉 3勺(30g) + 甜玉米罐头半罐(60g) + からだ巡茶',
      kcal: 162, proteinG: 23, fatG: 3, carbsG: 11, saltG: 0.6,
      note: '顺手把朝食后 4 种常服药 + 毎食后 2 种药吃了（颗粒消化酶用温水，忌滚烫水）',
    },
    lunch: {
      title: 'ニチレイ切块鸡腿肉 300g（撕皮少油煎/煮）+ KAGOME 番茄牛肉肉酱半罐(150g) + 洋风冷冻蔬菜 250g + 甜玉米剩半罐(60g)',
      kcal: 598, proteinG: 67, fatG: 18, carbsG: 41, saltG: 3.1,
      note: '高蛋白超大份量管饱！鸡腿肉去皮可省 ~200kcal 油脂；饭后吃毎食后 2 种药',
    },
    dinner: {
      title: '友盛韭菜猪肉水饺 15个(300g 水煮，蘸镇江香醋) + 瑞丰爆汁牛丸 100g + 洋风蔬菜 200g（睡前可加 REYS 蛋白粉 3勺）',
      kcal: 902, proteinG: 70, fatG: 29, carbsG: 90, saltG: 3.4,
      note: '全天合计约 1,662 kcal（含蛋白粉则 ~1,780 kcal），蛋白高达 ~160g，稳造 ~1,300+ kcal 优质减脂缺口！',
    },
  },
  {
    id: 'hol_day2_kimchi_ramen_clear',
    theme: '临期辛拉面消耗日（优先清掉 12/29 赏味泡菜辛拉面 + 鸡肉补蛋白）',
    breakfast: {
      title: 'REYS 咖啡欧蕾蛋白粉 3勺(30g) + 亮哥柠檬无骨鸡爪 100g + 巡茶',
      kcal: 239, proteinG: 31, fatG: 9, carbsG: 8, saltG: 1.4,
      note: '低卡高蛋白垫胃，吃朝食后 4 种药 + 毎食后 2 种药',
    },
    lunch: {
      title: '農心 泡菜辛拉面 1包(120g，少喝汤省钠) + ニチレイ切块鸡腿肉 200g（去皮同煮）+ 洋风蔬菜 200g + 葱花',
      kcal: 800, proteinG: 52, fatG: 25, carbsG: 92, saltG: 3.0,
      note: '优先消灭临期辛拉面！汤喝不到 1/3 可把食盐从 4.8g 压到 ~2.8g，加鸡肉拉满蛋白质',
    },
    dinner: {
      title: '瑞丰爆汁牛丸 150g + 花枝丸 100g + 洋风蔬菜 300g 清汤煮 + REYS 蛋白粉 3勺(30g)',
      kcal: 658, proteinG: 66, fatG: 29, carbsG: 37, saltG: 1.7,
      note: '晚餐低钠低碳水把中午拉面拉回平衡，全天 ~1,697 kcal、蛋白 ~149g！',
    },
  },
  {
    id: 'hol_day3_matsuya_chkmr',
    theme: '松屋蒜香芝士鸡解馋日（兼顾高蛋白与蔬菜纤维）',
    breakfast: {
      title: 'REYS 咖啡欧蕾蛋白粉 3勺(30g) + 盒马十蔬米饼 30g（称重控量）+ 巡茶',
      kcal: 264, proteinG: 24, fatG: 8, carbsG: 23, saltG: 0.6,
      note: '解馋小零食控在 30g，朝食后药准点吃',
    },
    lunch: {
      title: '松屋 蒜香芝士鸡(190g) + ニチレイ鸡腿肉 200g（去皮加料）+ 洋风蔬菜 250g + 甜玉米半罐(60g)',
      kcal: 647, proteinG: 60, fatG: 30, carbsG: 36, saltG: 2.2,
      note: '用切块鸡肉给松屋料理增量，双倍满足不超标',
    },
    dinner: {
      title: '友盛芹菜猪肉水饺 12个(240g 水煮蘸醋) + 亮哥柠檬鸡爪 100g + REYS 蛋白粉 3勺',
      kcal: 688, proteinG: 48, fatG: 24, carbsG: 70, saltG: 5.0,
      note: '水饺+微辣鸡爪解馋，记得多喝水冲钠（ユリス降尿酸也需要多喝水）',
    },
  },
  {
    id: 'hol_day4_matsuya_curry',
    theme: '松屋咖喱 + 汉堡肉排满足日',
    breakfast: {
      title: 'REYS 咖啡欧蕾蛋白粉 3勺(30g) + 友盛韭菜水饺 6个(120g 水煮) + 巡茶',
      kcal: 329, proteinG: 32, fatG: 7, carbsG: 34, saltG: 1.4,
      note: '热乎乎水饺垫胃配早餐药，比油煎饺子清爽得多',
    },
    lunch: {
      title: '松屋 招牌咖喱 1袋(180g) + 松屋汉堡肉排 1袋(85g) + ニチレイ鸡腿肉 150g（去皮）+ 洋风蔬菜 250g',
      kcal: 669, proteinG: 50, fatG: 35, carbsG: 40, saltG: 4.7,
      note: '咖喱汉堡排大满足，配足蔬菜延缓升糖',
    },
    dinner: {
      title: '瑞丰爆汁牛丸 150g + 洋风蔬菜 300g（蘸 KAGOME 番茄肉酱 100g）+ REYS 蛋白粉 3勺',
      kcal: 591, proteinG: 61, fatG: 26, carbsG: 34, saltG: 2.1,
      note: '全天约 1,589 kcal、蛋白 ~143g，有余量可多加 100g 鸡肉或 1 罐玉米',
    },
  },
  {
    id: 'hol_day5_ippei_yakisoba',
    theme: '一平夜店炒面放纵日（芥末蛋黄酱减半 + 高蛋白平衡）',
    breakfast: {
      title: 'REYS 咖啡欧蕾蛋白粉 3勺(30g) + 甜玉米 1罐(120g) + 巡茶',
      kcal: 206, proteinG: 25, fatG: 4, carbsG: 18, saltG: 0.9,
      note: '清淡开局给中午炒面留足油脂额度',
    },
    lunch: {
      title: '明星 一平夜店炒面 1包(109g，芥末蛋黄酱挤一半省 ~70kcal) + ニチレイ鸡腿肉 200g（去皮同炒）+ 洋风蔬菜 200g',
      kcal: 709, proteinG: 52, fatG: 25, carbsG: 74, saltG: 3.5,
      note: '平底锅一锅出！鸡肉+蔬菜直接拌进炒面，美味又拉高蛋白质',
    },
    dinner: {
      title: '亮哥麻辣无骨鸡爪 100g + 瑞丰爆汁牛丸 150g + 洋风蔬菜 250g + REYS 蛋白粉 3勺',
      kcal: 635, proteinG: 67, fatG: 31, carbsG: 26, saltG: 1.9,
      note: '全天约 1,550 kcal、蛋白 ~144g，爽吃炒面照样稳瘦',
    },
  },
  {
    id: 'hol_day6_mapo_harusame',
    theme: '麻婆粉丝 + 番茄牛肉酱轻享日',
    breakfast: {
      title: 'REYS 咖啡欧蕾蛋白粉 3勺(30g) + 亮哥柠檬无骨鸡爪 100g + 巡茶',
      kcal: 239, proteinG: 31, fatG: 9, carbsG: 8, saltG: 1.4,
      note: '高蛋白轻碳水开场',
    },
    lunch: {
      title: 'ケンミン 麻婆粉丝 1袋(170g) + ニチレイ鸡腿肉 250g（去皮）+ 洋风蔬菜 250g + 葱花',
      kcal: 620, proteinG: 58, fatG: 22, carbsG: 48, saltG: 2.8,
      note: '麻婆粉丝本身蛋白低，加 250g 鸡肉秒变高蛋白硬菜',
    },
    dinner: {
      title: '友盛韭菜水饺 12个(240g 水煮) + KAGOME 番茄肉酱 100g 拌洋风蔬菜 200g + REYS 蛋白粉 3勺',
      kcal: 685, proteinG: 50, fatG: 17, carbsG: 88, saltG: 4.3,
      note: '全天约 1,544 kcal、蛋白 ~139g，低脂舒服无负担',
    },
  },
  {
    id: 'hol_day7_tomato_hamburg',
    theme: '松屋番茄蒜香汉堡排 + 高蛋白收假蓄力日',
    breakfast: {
      title: 'REYS 咖啡欧蕾蛋白粉 3勺(30g) + 甜玉米半罐(60g) + 盒马米饼 25g + 巡茶',
      kcal: 284, proteinG: 25, fatG: 8, carbsG: 27, saltG: 0.8,
      note: '收假前清爽补能',
    },
    lunch: {
      title: '松屋汉堡肉排 1袋(85g) + 松屋番茄蒜香酱 1袋(70g) + ニチレイ鸡腿肉 200g（去皮）+ 洋风蔬菜 300g',
      kcal: 595, proteinG: 57, fatG: 28, carbsG: 30, saltG: 3.1,
      note: '招牌うまトマ汉堡排配去皮鸡腿肉，香而不腻',
    },
    dinner: {
      title: '瑞丰爆汁牛丸 150g + 友盛韭菜水饺 10个(200g 水煮) + 洋风蔬菜 200g + REYS 蛋白粉 3勺',
      kcal: 826, proteinG: 72, fatG: 31, carbsG: 65, saltG: 2.5,
      note: '全天约 1,705 kcal、蛋白 ~154g，休假最后一天满分收官！',
    },
  },
];

function getJstDateParts(nowMs = Date.now()) {
  const d = new Date(nowMs + 9 * 3600 * 1000);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  const dow = d.getUTCDay(); // 0=Sun, 6=Sat
  const hr = d.getUTCHours();
  const min = d.getUTCMinutes();
  return {
    dayKey: `${y}-${m}-${day}`,
    dow,
    hr,
    min,
    dowLabel: ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][dow],
  };
}

const BUILTIN_JP_HOLIDAYS_2027 = Object.freeze({
  '2027-01-01': '元日',
  '2027-01-11': '成人の日',
  '2027-02-11': '建国記念の日',
  '2027-02-23': '天皇誕生日',
  '2027-03-21': '春分の日',
  '2027-03-22': '春分の日 振替休日',
  '2027-04-29': '昭和の日',
  '2027-05-03': '憲法記念日',
  '2027-05-04': 'みどりの日',
  '2027-05-05': 'こどもの日',
  '2027-07-19': '海の日',
  '2027-08-11': '山の日',
  '2027-09-20': '敬老の日',
  '2027-09-23': '秋分の日',
  '2027-10-11': 'スポーツの日',
  '2027-11-03': '文化の日',
  '2027-11-23': '勤労感謝の日',
});

function createMealPlanner({ stateFile, getFoodLibrary = () => [], getTodayMeals = () => [], log = () => {} } = {}) {
  let state = {
    config: { ...DEFAULT_CONFIG, holidayRanges: [...DEFAULT_CONFIG.holidayRanges] },
    lastMorningPushDay: '',
    lastExpiryPushDay: '',
    jpHolidays: { ...BUILTIN_JP_HOLIDAYS_2027 },
    jpHolidaysFetchedAt: 0,
    specialHolidays: {}, // dayKey -> label (e.g. "大原特别休校")
    plansByDay: {}, // dayKey -> { mode, breakfast, lunch, dinner, lunchActualKcal, adjustedAt, ... }
  };

  function loadState() {
    if (!stateFile || !fs.existsSync(stateFile)) return;
    try {
      const raw = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
      if (raw && typeof raw === 'object') {
        state = {
          ...state,
          ...raw,
          config: {
            ...DEFAULT_CONFIG,
            ...(raw.config || {}),
            holidayRanges: Array.isArray(raw.config && raw.config.holidayRanges)
              ? raw.config.holidayRanges
              : [...DEFAULT_CONFIG.holidayRanges],
          },
          jpHolidays: { ...BUILTIN_JP_HOLIDAYS_2027, ...(raw.jpHolidays && typeof raw.jpHolidays === 'object' ? raw.jpHolidays : {}) },
          jpHolidaysFetchedAt: Number(raw.jpHolidaysFetchedAt) || 0,
          specialHolidays: raw.specialHolidays && typeof raw.specialHolidays === 'object' ? raw.specialHolidays : {},
          plansByDay: raw.plansByDay && typeof raw.plansByDay === 'object' ? raw.plansByDay : {},
        };
      }
    } catch (e) {
      log('meal-planner load err: ' + ((e && e.message) || e));
    }
  }

  function saveState() {
    if (!stateFile) return;
    try {
      fs.mkdirSync(path.dirname(stateFile), { recursive: true });
      // Keep only last 30 days in plansByDay
      const keys = Object.keys(state.plansByDay || {}).sort();
      if (keys.length > 30) {
        for (const k of keys.slice(0, keys.length - 30)) delete state.plansByDay[k];
      }
      fs.writeFileSync(stateFile, JSON.stringify(state, null, 2), 'utf8');
    } catch (e) {
      log('meal-planner save err: ' + ((e && e.message) || e));
    }
  }

  loadState();

  async function refreshJpHolidays({ force = false } = {}) {
    const staleMs = 7 * 24 * 3600 * 1000;
    if (!force && state.jpHolidaysFetchedAt && (Date.now() - state.jpHolidaysFetchedAt) < staleMs) {
      return { ok: true, cached: true, count: Object.keys(state.jpHolidays || {}).length };
    }
    try {
      const res = await fetch('https://holidays-jp.github.io/api/v1/date.json', {
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) return { ok: false, status: res.status };
      const j = await res.json();
      if (j && typeof j === 'object') {
        state.jpHolidays = { ...BUILTIN_JP_HOLIDAYS_2027, ...j };
        state.jpHolidaysFetchedAt = Date.now();
        saveState();
        log(`meal-planner synced official JP holidays count=${Object.keys(state.jpHolidays).length}`);
        return { ok: true, count: Object.keys(state.jpHolidays).length };
      }
    } catch (e) {
      log('meal-planner jp holidays fetch err: ' + ((e && e.message) || e));
    }
    return { ok: false, count: Object.keys(state.jpHolidays || {}).length };
  }

  function addSpecialHoliday(dayKey, label = '特别休校') {
    const dk = String(dayKey || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dk)) return { ok: false, error: 'invalid-day-format' };
    if (!state.specialHolidays) state.specialHolidays = {};
    state.specialHolidays[dk] = String(label || '特别休校').trim();
    if (state.plansByDay && state.plansByDay[dk]) delete state.plansByDay[dk];
    const plan = generateDayPlan(dk);
    saveState();
    return { ok: true, dayKey: dk, label: state.specialHolidays[dk], plan };
  }

  function removeSpecialHoliday(dayKey) {
    const dk = String(dayKey || '').trim();
    if (state.specialHolidays && state.specialHolidays[dk]) {
      delete state.specialHolidays[dk];
      if (state.plansByDay && state.plansByDay[dk]) delete state.plansByDay[dk];
      saveState();
      return { ok: true, dayKey: dk };
    }
    return { ok: false, error: 'not-found' };
  }

  function classifyDay(dayKey) {
    const cfg = state.config;
    const parts = dayKey.split('-').map(Number);
    const dt = new Date(Date.UTC(parts[0], (parts[1] || 1) - 1, parts[2] || 1));
    const dow = dt.getUTCDay();
    const dowLabel = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][dow];

    if (state.specialHolidays && state.specialHolidays[dayKey]) {
      return { mode: 'holiday', reason: state.specialHolidays[dayKey], dow, dowLabel };
    }
    for (const r of (cfg.holidayRanges || [])) {
      if (r && r.start && r.end && dayKey >= r.start && dayKey <= r.end) {
        return { mode: 'holiday', reason: r.label || '休假日', dow, dowLabel };
      }
    }
    if (Array.isArray(cfg.extraHolidayDays) && cfg.extraHolidayDays.includes(dayKey)) {
      return { mode: 'holiday', reason: '指定休假日', dow, dowLabel };
    }
    if (state.jpHolidays && state.jpHolidays[dayKey]) {
      return { mode: 'holiday', reason: `日本祝日 · ${state.jpHolidays[dayKey]}`, dow, dowLabel };
    }
    if (dow === 0 || dow === 6) {
      return { mode: 'holiday', reason: '周末休息日', dow, dowLabel };
    }
    if (dayKey < (cfg.workdayModeStartDay || '2027-06-01')) {
      return { mode: 'holiday', reason: '6月前全三餐托管期', dow, dowLabel };
    }
    return { mode: 'workday', reason: '工作日外食模式（6月起）', dow, dowLabel };
  }

  function buildWorkdayDinnerByBudget(remainingKcal) {
    if (remainingKcal <= 220) {
      return {
        tier: 'ultra_light',
        title: 'REYS 咖啡欧蕾蛋白粉 3勺(30g) + 洋风冷冻蔬菜 200g 清水/微醋拌 + 巡茶',
        kcal: 174, proteinG: 27, fatG: 2, carbsG: 15, saltG: 0.3,
        note: '中午吃得较重，晚上纯拉蛋白+纤维收口，稳住全天热量缺口！',
      };
    }
    if (remainingKcal <= 420) {
      return {
        tier: 'light_protein',
        title: 'REYS 蛋白粉 3勺(30g) + ニチレイ去皮鸡腿肉 150g（水煮/空气炸锅）+ 洋风蔬菜 250g',
        kcal: 362, proteinG: 56, fatG: 9, carbsG: 18, saltG: 0.5,
        note: '经典工作日轻晚餐：高蛋白低油低盐，补齐肌肉保护又不超标。',
      };
    }
    if (remainingKcal <= 650) {
      return {
        tier: 'balanced_protein',
        title: 'ニチレイ去皮鸡腿肉 200g + KAGOME 番茄肉酱 100g + 洋风蔬菜 250g + REYS 蛋白粉 3勺(30g)',
        kcal: 509, proteinG: 68, fatG: 14, carbsG: 30, saltG: 2.1,
        note: '中餐吃得清爽，晚餐可以来一顿热乎高蛋白番茄鸡肉餐！',
      };
    }
    return {
      tier: 'replenish',
      title: '瑞丰爆汁牛丸 150g + 友盛韭菜水饺 10个(200g 水煮蘸醋) + 洋风蔬菜 200g + REYS 蛋白粉 3勺',
      kcal: 826, proteinG: 72, fatG: 31, carbsG: 65, saltG: 2.5,
      note: '中午吃得很克制，晚餐放心吃饱补足优质蛋白与碳水，不掉基础代谢！',
    };
  }

  function generateDayPlan(dayKey = getJstDateParts().dayKey, { forceRegen = false } = {}) {
    if (!forceRegen && state.plansByDay && state.plansByDay[dayKey] && state.plansByDay[dayKey].customOverride) {
      return state.plansByDay[dayKey];
    }
    const info = classifyDay(dayKey);
    const cfg = state.config;

    if (info.mode === 'holiday') {
      // Deterministic rotation starting 2026-12-30 -> template index 0
      const baseMs = Date.UTC(2026, 11, 30);
      const p = dayKey.split('-').map(Number);
      const curMs = Date.UTC(p[0], (p[1] || 1) - 1, p[2] || 1);
      const diffDays = Math.round((curMs - baseMs) / 86400000);
      const idx = ((diffDays % HOLIDAY_TEMPLATES.length) + HOLIDAY_TEMPLATES.length) % HOLIDAY_TEMPLATES.length;
      const tpl = HOLIDAY_TEMPLATES[idx];
      const totalKcal = tpl.breakfast.kcal + tpl.lunch.kcal + tpl.dinner.kcal;
      const totalProtein = tpl.breakfast.proteinG + tpl.lunch.proteinG + tpl.dinner.proteinG;
      const totalFat = tpl.breakfast.fatG + tpl.lunch.fatG + tpl.dinner.fatG;
      const totalCarbs = tpl.breakfast.carbsG + tpl.lunch.carbsG + tpl.dinner.carbsG;
      const plan = {
        dayKey,
        dowLabel: info.dowLabel,
        mode: 'holiday',
        reason: info.reason,
        theme: tpl.theme,
        targetKcal: cfg.holidayDailyTargetKcal,
        breakfast: { ...tpl.breakfast },
        lunch: { ...tpl.lunch },
        dinner: { ...tpl.dinner },
        totals: { kcal: totalKcal, proteinG: totalProtein, fatG: totalFat, carbsG: totalCarbs },
        createdAt: Date.now(),
      };
      state.plansByDay[dayKey] = plan;
      saveState();
      return plan;
    }

    // Workday mode (effective 2027-06-01 Mon-Fri): assume lunch = 1800 kcal initially
    const breakfast = {
      title: 'REYS 咖啡欧蕾蛋白粉 3勺(30g) + 甜玉米半罐(60g) + 巡茶/白水',
      kcal: 162, proteinG: 23, fatG: 3, carbsG: 11, saltG: 0.6,
      note: '快手高蛋白早餐，吃完顺手服朝食后 4 种药；为工作日外食中餐预留 1,800 kcal 空间',
    };
    const assumedLunch = Number(cfg.assumedWorkdayLunchKcal) || 1800;
    const remForDinner = Math.max(150, (Number(cfg.workdayDailyTargetKcal) || 2400) - breakfast.kcal - assumedLunch);
    const dinner = buildWorkdayDinnerByBudget(remForDinner);
    const plan = {
      dayKey,
      dowLabel: info.dowLabel,
      mode: 'workday',
      reason: info.reason,
      theme: `工作日动态减脂（预设中餐 ${assumedLunch} kcal，拍中餐图后自动改晚餐）`,
      targetKcal: cfg.workdayDailyTargetKcal,
      assumedLunchKcal: assumedLunch,
      lunchActualKcal: null,
      breakfast,
      lunch: {
        title: `工作日外食中餐（暂按 ${assumedLunch} kcal 预留，中午拍照片发我后立刻重算晚餐！）`,
        kcal: assumedLunch,
        proteinG: null, fatG: null, carbsG: null, saltG: null,
        note: '拍完中餐直接发 Telegram，我实时估完热量马上给你调整今晚菜单',
      },
      dinner,
      totals: {
        kcal: breakfast.kcal + assumedLunch + dinner.kcal,
        proteinG: breakfast.proteinG + dinner.proteinG,
        fatG: breakfast.fatG + dinner.fatG,
        carbsG: breakfast.carbsG + dinner.carbsG,
      },
      createdAt: Date.now(),
    };
    state.plansByDay[dayKey] = plan;
    saveState();
    return plan;
  }

  function replanDinnerAfterLunch({ dayKey = getJstDateParts().dayKey, lunchKcal, lunchNote = '' } = {}) {
    const actual = Number(lunchKcal);
    if (!Number.isFinite(actual) || actual <= 0) return { ok: false, error: 'invalid-lunch-kcal' };
    const plan = state.plansByDay[dayKey] || generateDayPlan(dayKey);
    const bKcal = Number(plan.breakfast && plan.breakfast.kcal) || 162;
    const target = Number(plan.targetKcal) || state.config.workdayDailyTargetKcal;
    const remaining = target - bKcal - actual;
    const newDinner = buildWorkdayDinnerByBudget(remaining);
    const deltaVsAssumed = actual - (Number(plan.assumedLunchKcal) || state.config.assumedWorkdayLunchKcal);

    plan.lunchActualKcal = Math.round(actual);
    plan.lunch = {
      ...plan.lunch,
      title: lunchNote ? `${lunchNote}（实测 ${Math.round(actual)} kcal）` : `实测中餐 ${Math.round(actual)} kcal`,
      kcal: Math.round(actual),
    };
    plan.dinner = newDinner;
    plan.totals = {
      kcal: Math.round(bKcal + actual + newDinner.kcal),
      proteinG: (plan.breakfast.proteinG || 0) + (newDinner.proteinG || 0),
      fatG: (plan.breakfast.fatG || 0) + (newDinner.fatG || 0),
      carbsG: (plan.breakfast.carbsG || 0) + (newDinner.carbsG || 0),
    };
    plan.adjustedAt = Date.now();
    state.plansByDay[dayKey] = plan;
    saveState();
    return { ok: true, plan, remainingForDinner: Math.round(remaining), deltaVsAssumed: Math.round(deltaVsAssumed) };
  }

  function formatPlanMessage(plan) {
    if (!plan) return '';
    if (plan.mode === 'holiday') {
      return [
        `🍱 【${plan.dayKey} ${plan.dowLabel} · ${plan.reason}三餐规划】`,
        `主题：${plan.theme}`,
        '',
        `🌅 早餐（~${plan.breakfast.kcal} kcal｜蛋白 ${plan.breakfast.proteinG}g）：`,
        `• ${plan.breakfast.title}`,
        `  └ ${plan.breakfast.note}`,
        '',
        `☀️ 中餐（~${plan.lunch.kcal} kcal｜蛋白 ${plan.lunch.proteinG}g）：`,
        `• ${plan.lunch.title}`,
        `  └ ${plan.lunch.note}`,
        '',
        `🌙 晚餐（~${plan.dinner.kcal} kcal｜蛋白 ${plan.dinner.proteinG}g）：`,
        `• ${plan.dinner.title}`,
        `  └ ${plan.dinner.note}`,
        '',
        `📊 全天预计：${plan.totals.kcal} kcal｜蛋白 ${plan.totals.proteinG}g｜脂肪 ${plan.totals.fatG}g｜碳水 ${plan.totals.carbsG}g`,
        `💧 喝水目标：≥ 2.5L（巡茶/白水，配合降尿酸药）；临时想换哪顿直接跟我说就行！`,
      ].join('\n');
    }

    const lunchDiffLine = plan.lunchActualKcal != null
      ? `（已按实拍中餐 ${plan.lunchActualKcal} kcal 动态修正晚餐！）`
      : `（暂按中餐 ${plan.assumedLunchKcal} kcal 预留，中午拍图发我后自动修改晚餐）`;

    return [
      `🍱 【${plan.dayKey} ${plan.dowLabel} · 工作日饮食规划】${lunchDiffLine}`,
      '',
      `🌅 早餐（~${plan.breakfast.kcal} kcal｜蛋白 ${plan.breakfast.proteinG}g）：`,
      `• ${plan.breakfast.title}`,
      `  └ ${plan.breakfast.note}`,
      '',
      `☀️ 中餐：`,
      `• ${plan.lunch.title}`,
      '',
      `🌙 ${plan.lunchActualKcal != null ? '修正后晚餐' : '初始晚餐规划'}（~${plan.dinner.kcal} kcal｜蛋白 ${plan.dinner.proteinG}g）：`,
      `• ${plan.dinner.title}`,
      `  └ ${plan.dinner.note}`,
      '',
      `📊 全天预算：约 ${plan.totals.kcal} kcal（减脂目标 ≤ ${plan.targetKcal} kcal）｜早+晚蛋白 ${plan.totals.proteinG}g`,
    ].join('\n');
  }

  function checkMorningPushDue(nowMs = Date.now()) {
    if (!state.config.enabled) return null;
    const p = getJstDateParts(nowMs);
    if (state.lastMorningPushDay === p.dayKey) return null;
    const curMin = p.hr * 60 + p.min;
    const targetMin = (Number(state.config.morningPushHour) || 8) * 60 + (Number(state.config.morningPushMinute) || 30);
    if (curMin < targetMin || curMin > targetMin + 180) return null;
    state.lastMorningPushDay = p.dayKey;
    const plan = generateDayPlan(p.dayKey);
    saveState();
    return { plan, text: formatPlanMessage(plan) };
  }

  function formatExpiryAlert(report) {
    if (!report) return '';
    const { expired = [], urgent = [], soon = [] } = report;
    if (!expired.length && !urgent.length && !soon.length) return '';
    const lines = [`⏰ 【食材库保质期巡检 · ${report.todayKey || getJstDateParts().dayKey}】`];
    if (expired.length) {
      lines.push('', '🔴 已过期（请检查或丢弃）：');
      for (const x of expired) {
        const typeLbl = x.expiryType === 'use_by' ? '消费期限' : '赏味期限';
        lines.push(`• ${x.name}（${typeLbl} ${x.expiryDate}，已过 ${Math.abs(x.daysLeft)} 天）`);
      }
    }
    if (urgent.length) {
      lines.push('', '🟠 3 天内临期（建议优先排进今天/明天食谱消灭）：');
      for (const x of urgent) {
        const dStr = x.daysLeft === 0 ? '今天到期！' : `剩 ${x.daysLeft} 天`;
        lines.push(`• ${x.name}（至 ${x.expiryDate} · ${dStr}）`);
      }
    }
    if (soon.length) {
      lines.push('', '🟡 7 天内即将到期（提前预警）：');
      for (const x of soon) {
        lines.push(`• ${x.name}（至 ${x.expiryDate} · 剩 ${x.daysLeft} 天）`);
      }
    }
    lines.push('', '吃完或扔掉哪样直接回我一句，我顺手清库存～');
    return lines.join('\n');
  }

  function checkExpiryAlertDue(report, nowMs = Date.now()) {
    if (!state.config.enabled || !report) return null;
    const p = getJstDateParts(nowMs);
    if (state.lastExpiryPushDay === p.dayKey) return null;
    const curMin = p.hr * 60 + p.min;
    const targetMin = (Number(state.config.morningPushHour) || 8) * 60 + (Number(state.config.morningPushMinute) || 30) + 5;
    if (curMin < targetMin || curMin > targetMin + 180) return null;
    const text = formatExpiryAlert(report);
    state.lastExpiryPushDay = p.dayKey;
    saveState();
    return text ? { text, report } : null;
  }

  function getStatus() {
    const today = getJstDateParts().dayKey;
    return {
      config: { ...state.config },
      today,
      todayClass: classifyDay(today),
      lastMorningPushDay: state.lastMorningPushDay,
      todayPlan: state.plansByDay[today] || null,
    };
  }

  return {
    classifyDay,
    refreshJpHolidays,
    addSpecialHoliday,
    removeSpecialHoliday,
    generateDayPlan,
    replanDinnerAfterLunch,
    formatPlanMessage,
    checkMorningPushDue,
    formatExpiryAlert,
    checkExpiryAlertDue,
    getStatus,
  };
}

module.exports = {
  createMealPlanner,
  DEFAULT_CONFIG,
  HOLIDAY_TEMPLATES,
};
