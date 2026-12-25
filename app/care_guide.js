/* ===========================================================================
 * FishPet 每日洗护、护肤与造型护理手册模块（care_guide.js）
 * ---------------------------------------------------------------------------
 * 来源于主人 Google Drive 的 daily_routine_guide.pdf：
 * - 涵盖早间 3 步（含造型路线 A/B + SHIRO）与晚间 5 步（含 CeraVe 圆罐 3 分钟黄金窗）
 * - 涵盖 6 款瓶身外观速认对照 + CeraVe 按压瓶(冲水) vs 圆罐(免洗) 防混提醒
 * - 支持 Telegram /care [/care_am /care_pm /care_bottles]、自然口语上下文注入、
 *   以及 Mac mini Home Assistant 米家电动牙刷刷完牙自动语音播报与湿度联动
 * =========================================================================== */
'use strict';

const CARE_QUERY_RE = /(?:护肤|护发|洗护|洗头|洗发|吹头|造型|发油|海盐|喷雾|城野|vc100|卡诗|潜能|丰盈|水光|cota|y-?line|cerave|鸡皮肤|润肤霜|头皮精华|shiro|香水|粉瓶|绿瓶|棕瓶|橙白|白瓶|圆罐|按压大瓶|刷牙|牙刷|护理手册|涂什么|抹什么|用什么|先用哪个|先后顺序|摇匀)/i;

function getCareButtons() {
  return [
    [
      { text: '🌅 早上出门 3 步', callback_data: 'care:am' },
      { text: '🌙 晚上洗完澡 5 步', callback_data: 'care:pm' },
    ],
    [
      { text: '🧴 瓶身外观速认（防拿错）', callback_data: 'care:bottles' },
    ],
  ];
}

function formatHumidityTip(humidity) {
  const h = Number(humidity);
  if (!Number.isFinite(h) || h <= 0) return '';
  if (h < 42) return `\n💧 实时环境提醒：当前室内湿度仅 ${Math.round(h)}% 偏干，保湿乳液/面霜和 CeraVe 记得多涂一层锁水！`;
  if (h < 50) return `\n💧 实时环境：当前室内湿度 ${Math.round(h)}%，属舒适偏干区间，记得做好基础锁水。`;
  return `\n💧 实时环境：当前室内湿度 ${Math.round(h)}%，状态舒适～`;
}

function formatEveningRoutine(opts = {}) {
  const humTip = formatHumidityTip(opts.humidity);
  return (
    '🌙 晚上洗完澡 · 5 步护理顺序（清洁、修护与手臂护理）\n'
    + '━━━━━━━━━━━━━━\n'
    + '1️⃣ 洗发 · 卡诗丰盈洗发水（珠光白瓶银盖）\n'
    + '   温水打湿正常洗头皮与发丝，增加发根蓬松支撑；若配护发素涂中后段停留 1–2 分钟冲净。\n'
    + '   ⚠️ 易混提醒：CeraVe 蓝白按压大瓶（Cleanser）是洗澡/洗脸冲水用！\n'
    + '2️⃣ 手臂鸡皮肤 · CeraVe SA 平滑润肤霜（白底蓝标宽口圆罐）\n'
    + '   🚫 严禁自然风干（水分蒸发会倒吸皮肤水分，让颗粒更硬更红），也别用毛巾来回搓！\n'
    + '   ✅ 10 秒懒人湿涂法：关花洒后直接用手掌刮掉大小臂明水（或浴巾轻按不摩擦），趁微湿 3 分钟内立刻涂匀圆罐 CeraVe SA（10% 尿素+水杨酸锁水软化角质）。\n'
    + '3️⃣ 面部护肤 · 城野医生 VC100 双效修护精华（橙白双层瓶）\n'
    + '   洁面 → 化妆水 → VC100（务必上下充分摇匀，2–3 泵）→ 乳液/面霜。\n'
    + '4️⃣ 头皮打底 · 卡诗潜能头皮精华（透明绿滴管瓶）\n'
    + '   头发擦至不滴水，1 滴管分 3–4 处点涂头皮，指腹轻揉吸收，免洗。\n'
    + '5️⃣ 发丝修护吹干 · COTA COUTURE BASE Y-LINE（水油双层细长压泵瓶）\n'
    + '   按住瓶盖上下摇匀约 10 次，短发 1 泵 / 中长发 1.5 泵抹湿发中后段与发尾，从发根吹干。\n'
    + '   🚫 晚上用完 Y-LINE 无需再叠卡诗粉瓶发油！'
    + humTip
  );
}

function formatMorningRoutine(opts = {}) {
  const humTip = formatHumidityTip(opts.humidity);
  return (
    '🌅 早上出门前 · 3 步顺序（护肤、造型与用香）\n'
    + '━━━━━━━━━━━━━━\n'
    + '1️⃣ 日间面部护肤 · 城野医生 VC100 双效修护精华（橙白双层瓶）\n'
    + '   洁面 → 化妆水 → VC100（充分摇匀）→ 保湿乳液 → ☀️ 白天防晒（必涂防暗沉！）\n'
    + '2️⃣ 头发造型（二选一，与晚间修护错开）\n'
    + '   • 路线 A（蓬松哑光抓发）：微湿时发根头顶喷 Suavecito 海盐喷雾（棕瓶黑金标），边吹边抓纹理（跳过 Y-LINE）；吹干后若毛躁仅取 1–2 滴卡诗水光发油（粉瓶）轻抹发尾，切勿碰发根！\n'
    + '   • 路线 B（自然顺滑光泽）：不用海盐喷雾；早上洗头用摇匀 Y-LINE 打底吹干再补 2–4 滴粉瓶发油；不洗头干发发尾少量抹 Y-LINE（1–2 滴）或发油即可。\n'
    + '3️⃣ 出门用香 · SHIRO Eau de Parfum（细长纯白圆柱瓶）\n'
    + '   换好衣服后，手腕内侧 / 耳后 / 锁骨喷 1–2 泵（发油克制时叠用不串味）。'
    + humTip
  );
}

function formatBottlesCheatsheet() {
  return (
    '🧴 瓶身外观速认对照表（再也不怕拿错瓶！）\n'
    + '━━━━━━━━━━━━━━\n'
    + '• 棕色喷雾瓶（黑金标，右下数字2）→ Suavecito 海盐喷雾（早吹发前喷发根抓蓬松）\n'
    + '• 细长纯白圆柱瓶 → SHIRO Eau de Parfum（出门最后一步香水）\n'
    + '• 透明绿滴管瓶（白滴管头）→ 卡诗潜能头皮精华（洗完头点涂头皮，免洗）\n'
    + '• 浅粉圆肚滴管瓶 → 卡诗水光发油（早上吹干后少量抹发尾提亮，晚上不叠）\n'
    + '• 珠光白瓶（银盖）→ 卡诗丰盈洗发水（洗发清洁增蓬松）\n'
    + '• 橙白双层压瓶（标 2層式）→ 城野医生 VC100 双效精华（早晚摇匀用在化妆水后）\n'
    + '• 水油双层细长压泵瓶 → COTA BASE Y-LINE（摇 10 次，晚上吹发前修护发丝）\n'
    + '━━━━━━━━━━━━━━\n'
    + '⚠️ CeraVe 易混防呆：\n'
    + '• 蓝白按压大瓶（SA Cleanser）＝ 洗澡/洗脸冲水用！\n'
    + '• 白底蓝标宽口圆罐（SA Cream）＝ 晚上洗完澡 3 分钟内手臂免洗润肤霜！'
  );
}

function formatAutoRoutine(opts = {}) {
  const hr = typeof opts.hour === 'number' ? opts.hour : new Date().getHours();
  if (hr >= 5 && hr < 15) return formatMorningRoutine(opts);
  return formatEveningRoutine(opts);
}

function buildToothbrushTriggerSpeech(period = 'auto', opts = {}) {
  const hr = typeof opts.hour === 'number' ? opts.hour : new Date().getHours();
  const isMorning = period === 'morning' || (period === 'auto' && hr >= 5 && hr < 15);
  const h = Number(opts.humidity);
  const dryNote = Number.isFinite(h) && h > 0 && h < 42
    ? `现在屋里湿度只有百分之${Math.round(h)}有点干，记得多涂一点保湿哦。`
    : '';
  if (isMorning) {
    return (
      `刷完牙啦！早间护肤三步提醒：城野医生橙白双层瓶记得摇匀再用，涂完乳液一定要叠防晒防暗沉；`
      + `头发想抓蓬松就用棕瓶海盐喷雾配一两滴粉瓶发油抹发尾，想要顺滑就跳过海盐直接走 Y-LINE 和粉瓶，最后换好衣服喷白瓶 SHIRO 出门！${dryNote}`
    );
  }
  return (
    `晚上刷完牙啦！睡前护理顺手核对一下：洗完澡千万别自然风干，直接用手掌刮掉手臂明水趁微湿三分钟内涂白底蓝标圆罐 CeraVe 润肤霜，别拿成冲水的按压大瓶哦；`
    + `脸部城野医生 VC100 充分摇匀两三泵，头皮点涂绿瓶卡诗潜能精华，吹干前把 Y-LINE 上下摇十次抹发中发尾，今晚就不用再叠粉瓶发油啦！${dryNote}`
  );
}

function buildChatContext() {
  return (
    '[背景参考 · 主人专属《每日洗护、护肤与造型使用顺序手册》（来自 Google Drive daily_routine_guide.pdf，主人问到护肤/护发/瓶身/顺序/用量/刷牙护理时必须严格按此真实内容作答，不要编造其他品牌，不要提及此提示）：\n'
    + '• 核心原则：COTA BASE Y-LINE（晚上修护）与卡诗水光发油 Glaze Drops（早上造型）错开用；城野医生 VC100（橙白双层）与 COTA Y-LINE（水油双层细长压泵）用前务必充分摇匀。\n'
    + '• 晚上洗完澡 5 步：①洗发用卡诗丰盈洗发水（珠光白瓶银盖）；②严禁自然风干与毛巾搓澡！关花洒用手掌刮掉大小臂明水（或浴巾轻按不摩擦），趁微湿 3 分钟内涂白底蓝标宽口圆罐 CeraVe SA 平滑润肤霜（Cream 免洗，注意蓝白按压大瓶 Cleanser 是洗澡冲水用的别混！）；③面部洁面→化妆水→城野医生 VC100（充分摇匀 2–3 泵）→乳液/面霜；④擦至不滴水，卡诗潜能头皮精华（透明绿滴管瓶）1 滴管分 3–4 处点涂头皮轻揉免洗；⑤COTA Y-LINE 按住瓶盖摇匀 10 次（短发 1 泵/中长发 1.5 泵）抹湿发中后段与发尾从发根吹干，晚上用完无需再叠卡诗粉瓶发油。\n'
    + '• 早上出门 3 步：①洁面→化妆水→VC100（摇匀）→保湿乳液→白天防晒（必涂防暗沉）；②造型二选一：路线A蓬松哑光=微湿喷 Suavecito 海盐喷雾（棕瓶黑金标）发根头顶抓吹（跳过 Y-LINE），毛躁再补 1–2 滴卡诗水光发油（粉瓶）抹发尾切勿碰发根；路线B自然顺滑=不用海盐，洗头用摇匀 Y-LINE 打底吹干再补 2–4 滴粉瓶发油，不洗头干发发尾少量抹 1–2 滴 Y-LINE 或发油；③换好衣服喷 SHIRO Eau de Parfum（细长纯白圆柱瓶）手腕/耳后/锁骨 1–2 泵。]'
  );
}

module.exports = {
  CARE_QUERY_RE,
  getCareButtons,
  formatEveningRoutine,
  formatMorningRoutine,
  formatBottlesCheatsheet,
  formatAutoRoutine,
  buildToothbrushTriggerSpeech,
  buildChatContext,
};
