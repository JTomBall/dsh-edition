/* ===========================================================================
 * 大肥鱼桌宠 —— 健康管理：AI 拍照识食算热量 + 口味修正 + 体重运动 + 双健身房会员接口
 * (health_fitness_tracker.js)
 * ---------------------------------------------------------------------------
 * 核心能力：
 *   1) 饮食卡路里：拍照走多模态视觉模型(aiService.vision)识别菜品/份量/油糖，
 *      支持「直接打字改数字」或「描述口味/少油/半饭/没喝汤」交 AI 重新推理修正卡路里与三大营养素。
 *   2) 体重 & 运动量：无缝融合 Apple Health iCloud 真实数据（体重/体脂/活动消耗/基础代谢/步数/锻炼分钟/距离）
 *      与手动记录，输出今日热量收支缺口、30天体重折线与14天运动趋势。
 *   3) 双健身房会员标准接口：预留 2 个会员槽位 + 标准 Provider Adapter 注册口（打卡/月费/单次成本/未来API对接）。
 * =========================================================================== */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

function getJstDayKey(nowMs = Date.now()) {
  return new Date(nowMs + 9 * 3600 * 1000).toISOString().slice(0, 10);
}

function normalizeDayKey(raw) {
  const s = String(raw || '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  if (/^\d{8}$/.test(s)) return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
  return getJstDayKey();
}

function extractJsonObject(rawText) {
  const s = String(rawText || '').trim();
  if (!s) return null;
  const fenced = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : s;
  const first = candidate.indexOf('{');
  const last = candidate.lastIndexOf('}');
  if (first < 0 || last <= first) return null;
  try {
    return JSON.parse(candidate.slice(first, last + 1));
  } catch {
    return null;
  }
}

function defaultState() {
  return {
    version: 1,
    profile: {
      heightCm: 0,
      targetWeightKg: 0,
      targetIntakeKcal: 2000,
      dailyStepGoal: 8000,
      dailyActiveKcalGoal: 500,
    },
    meals: [],         // [{ id, day, at, source, dishName, items, caloriesKcal, initialKcal, proteinG, carbsG, fatG, caption, tasteNotes, reasoning, revisions: [] }]
    foodLibrary: [],   // [{ id, name, brand, category, servingLabel, servingGrams, kcalPerServing, kcalPer100, proteinG, carbsG, fatG, sugarG, saltG, tags, notes, source, createdAt, updatedAt }]
    weights: [],       // [{ id, day, at, kg, bodyFatPct, note, source }]
    workouts: [],      // [{ id, day, at, title, kind, minutes, caloriesKcal, gymId, note, source }]
    gyms: [
      {
        id: 'gym_1',
        slot: 1,
        name: '健身房 1（待绑定）',
        brand: '',
        branch: '',
        status: 'unconfigured', // unconfigured | active | paused
        monthlyFeeJpy: 0,
        billingDay: 1,
        planType: '',
        weeklyTargetVisits: 2,
        checkInMethod: 'manual', // manual | qr | nfc | app | ha_geofence
        apiProvider: '',         // reserved adapter hook (e.g. 'chocoZAP', 'anytime', 'goldsgym', 'custom_webhook')
        apiConfig: {},
        notes: '',
      },
      {
        id: 'gym_2',
        slot: 2,
        name: '健身房 2（待绑定）',
        brand: '',
        branch: '',
        status: 'unconfigured',
        monthlyFeeJpy: 0,
        billingDay: 1,
        planType: '',
        weeklyTargetVisits: 2,
        checkInMethod: 'manual',
        apiProvider: '',
        apiConfig: {},
        notes: '',
      },
    ],
    gymCheckins: [],   // [{ id, gymId, day, at, durationMin, note, source }]
    smokingLogs: [],   // [{ id, day, at, count, brand, tarMg, nicotineMg, note, source }]
    tobaccoLibrary: [], // [{ id, brand, type, tarMg, nicotineMg, packInfo, priceJpy, notes, createdAt, updatedAt }]
  };
}

class HealthFitnessTracker {
  constructor(options = {}) {
    this.storageFile = options.storageFile || '';
    this.log = typeof options.log === 'function' ? options.log : () => {};
    this.gymProviders = new Map(); // providerId -> adapter
    this.state = this._load();
  }

  _load() {
    const def = defaultState();
    try {
      if (this.storageFile && fs.existsSync(this.storageFile)) {
        const raw = JSON.parse(fs.readFileSync(this.storageFile, 'utf8'));
        if (raw && typeof raw === 'object') {
          return {
            ...def,
            ...raw,
            profile: { ...def.profile, ...(raw.profile || {}) },
            meals: Array.isArray(raw.meals) ? raw.meals.slice(-400) : [],
            foodLibrary: Array.isArray(raw.foodLibrary) ? raw.foodLibrary.slice(-500) : [],
            weights: Array.isArray(raw.weights) ? raw.weights.slice(-365) : [],
            workouts: Array.isArray(raw.workouts) ? raw.workouts.slice(-400) : [],
            gyms: Array.isArray(raw.gyms) && raw.gyms.length ? raw.gyms : def.gyms,
            gymCheckins: Array.isArray(raw.gymCheckins) ? raw.gymCheckins.slice(-400) : [],
            smokingLogs: Array.isArray(raw.smokingLogs) ? raw.smokingLogs.slice(-1200) : [],
            tobaccoLibrary: Array.isArray(raw.tobaccoLibrary) ? raw.tobaccoLibrary.slice(-100) : [],
          };
        }
      }
    } catch (e) {
      this.log('health-fitness load err: ' + ((e && e.message) || e));
    }
    return def;
  }

  _save() {
    if (!this.storageFile) return;
    try {
      fs.mkdirSync(path.dirname(this.storageFile), { recursive: true });
      const tmp = this.storageFile + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2) + '\n', 'utf8');
      fs.renameSync(tmp, this.storageFile);
    } catch (e) {
      this.log('health-fitness save err: ' + ((e && e.message) || e));
    }
  }

  registerGymProvider(providerId, adapter) {
    if (!providerId || !adapter) return;
    this.gymProviders.set(String(providerId).trim().toLowerCase(), adapter);
  }

  updateProfile(patch = {}) {
    if (!patch || typeof patch !== 'object') return this.state.profile;
    const p = this.state.profile;
    if (patch.heightCm != null) p.heightCm = Math.max(0, Math.min(250, Number(patch.heightCm) || 0));
    if (patch.targetWeightKg != null) p.targetWeightKg = Math.max(0, Math.min(250, Number(patch.targetWeightKg) || 0));
    if (patch.targetIntakeKcal != null) p.targetIntakeKcal = Math.max(800, Math.min(6000, Math.round(Number(patch.targetIntakeKcal) || 2000)));
    if (patch.dailyStepGoal != null) p.dailyStepGoal = Math.max(1000, Math.min(50000, Math.round(Number(patch.dailyStepGoal) || 8000)));
    if (patch.dailyActiveKcalGoal != null) p.dailyActiveKcalGoal = Math.max(100, Math.min(3000, Math.round(Number(patch.dailyActiveKcalGoal) || 500)));
    this._save();
    return { ...p };
  }

  async _callChatJson(aiService, systemPrompt, userPrompt) {
    if (!aiService) return null;
    try {
      if (typeof aiService.completeJson === 'function') {
        const r = await aiService.completeJson({
          systemPrompt,
          prompt: userPrompt,
          maxTokens: 700,
          temperature: 0.2,
          timeoutMs: 25000,
        });
        if (r && r.json) return { raw: r.text || '', json: r.json };
        if (r && r.text) return { raw: r.text, json: extractJsonObject(r.text) };
      }
      if (typeof aiService.complete === 'function') {
        const r = await aiService.complete({
          systemPrompt,
          prompt: userPrompt,
          maxTokens: 700,
          temperature: 0.2,
          timeoutMs: 25000,
        });
        const txt = typeof r === 'string' ? r : (r && (r.text || r.content || ''));
        return { raw: txt, json: extractJsonObject(txt) };
      }
      if (typeof aiService.chat === 'function') {
        const r = await aiService.chat(userPrompt, {
          systemPrompt,
          maxTokens: 700,
          temperature: 0.2,
          skipMemory: true,
        });
        const txt = typeof r === 'string' ? r : (r && (r.text || r.content || r.reply || ''));
        return { raw: txt, json: extractJsonObject(txt) };
      }
    } catch (e) {
      this.log('health-fitness ai chat err: ' + ((e && e.message) || e));
    }
    return null;
  }

  async estimateMealFromPhoto({ imageBase64, mime = 'image/jpeg', caption = '', day = '', aiService = null } = {}) {
    if (!imageBase64) return { ok: false, error: '缺少食物图片数据' };
    const cleanB64 = String(imageBase64).replace(/^data:[^;]+;base64,/, '');
    const prompt = [
      '你是一位精通中日西餐营养学的专业营养师。请仔细观察这张食物照片（结合用户附言），识别所有食物、份量、烹饪方式（油炸/重油/清蒸/浓汤/甜酱等）并给出务实的热量与三大营养素估算。',
      caption ? `用户附言：${caption}` : '',
      '必须严格只输出一个 JSON 对象，不要输出其他解释文字：',
      '{',
      '  "dishName": "简洁菜品总称（如：豚骨叉烧拉面+半熟蛋）",',
      '  "items": [{"name": "单品名", "portion": "估算份量如1碗/150g", "kcal": 350}],',
      '  "caloriesKcal": 680,',
      '  "proteinG": 28,',
      '  "carbsG": 74,',
      '  "fatG": 26,',
      '  "tasteNotes": "从外观判断的油盐糖/浓淡特征（如：浓厚豚骨汤底偏油）",',
      '  "confidence": "high|medium|low",',
      '  "reasoning": "一句话说明主要热量来源与估算依据"',
      '}',
    ].filter(Boolean).join('\n');

    let parsed = null;
    let modelName = '';
    if (aiService && typeof aiService.vision === 'function') {
      try {
        const vr = await aiService.vision({ imageBase64: cleanB64, mime, prompt });
        const txt = typeof vr === 'string' ? vr : (vr && (vr.text || vr.content || ''));
        modelName = (vr && vr.model) || 'vision';
        parsed = extractJsonObject(txt);
      } catch (e) {
        this.log('health-fitness vision err: ' + ((e && e.message) || e));
      }
    }

    if (!parsed && caption) {
      return await this.estimateMealFromText({ text: caption, day, aiService, fallbackNote: '视觉模型暂未返回结构化结果，已按附言估算' });
    }
    if (!parsed) {
      return { ok: false, error: '多模态视觉识别暂不可用或未识别出食物，请附上一句文字描述（如「豚骨拉面」）重试' };
    }

    const kcal = Math.max(0, Math.round(Number(parsed.caloriesKcal) || 0));
    const meal = {
      id: 'meal_' + crypto.randomBytes(4).toString('hex'),
      day: normalizeDayKey(day),
      at: Date.now(),
      source: 'photo',
      model: modelName,
      dishName: String(parsed.dishName || caption || '未命名餐食').slice(0, 60),
      items: Array.isArray(parsed.items) ? parsed.items.slice(0, 12).map((it) => ({
        name: String((it && it.name) || '').slice(0, 40),
        portion: String((it && it.portion) || '').slice(0, 30),
        kcal: Math.max(0, Math.round(Number(it && it.kcal) || 0)),
      })) : [],
      caloriesKcal: kcal,
      initialKcal: kcal,
      proteinG: Math.max(0, Math.round(Number(parsed.proteinG) || 0)),
      carbsG: Math.max(0, Math.round(Number(parsed.carbsG) || 0)),
      fatG: Math.max(0, Math.round(Number(parsed.fatG) || 0)),
      caption: String(caption || '').slice(0, 160),
      tasteNotes: String(parsed.tasteNotes || '').slice(0, 140),
      confidence: String(parsed.confidence || 'medium'),
      reasoning: String(parsed.reasoning || '').slice(0, 220),
      revisions: [],
    };
    this.state.meals.push(meal);
    this.state.meals = this.state.meals.slice(-400);
    this._save();
    return { ok: true, meal };
  }

  async estimateMealFromText({ text = '', day = '', aiService = null, manualKcal = 0, fallbackNote = '' } = {}) {
    const clean = String(text || '').trim();
    if (!clean) return { ok: false, error: '请输入餐食描述（如：鸡胸肉便当少油）' };
    const directM = clean.match(/(\d{2,4})\s*(?:kcal|大卡|千卡|卡)/i);
    const forcedKcal = Number(manualKcal) > 0 ? Math.round(Number(manualKcal)) : (directM ? Math.round(Number(directM[1])) : 0);

    const sys = '你是专业中日西餐营养师。请根据用户描述的食物、份量、口味与烹饪方式，估算热量(kcal)与三大营养素(g)，严格只输出单个 JSON 对象。';
    const usr = `餐食描述：${clean}${forcedKcal ? `\n用户已指定总热量约 ${forcedKcal} kcal，请据此反推合理的蛋白/碳水/脂肪比例。` : ''}\n输出格式：{"dishName":"菜品名","items":[{"name":"单品","portion":"份量","kcal":300}],"caloriesKcal":550,"proteinG":25,"carbsG":60,"fatG":18,"tasteNotes":"口味与油脂特征","reasoning":"一句话估算说明"}`;
    const aiRes = await this._callChatJson(aiService, sys, usr);
    const j = (aiRes && aiRes.json) || {};
    const kcal = forcedKcal > 0 ? forcedKcal : Math.max(50, Math.round(Number(j.caloriesKcal) || 450));

    const meal = {
      id: 'meal_' + crypto.randomBytes(4).toString('hex'),
      day: normalizeDayKey(day),
      at: Date.now(),
      source: 'text',
      dishName: String(j.dishName || clean).slice(0, 60),
      items: Array.isArray(j.items) ? j.items.slice(0, 12) : [],
      caloriesKcal: kcal,
      initialKcal: kcal,
      proteinG: Math.max(0, Math.round(Number(j.proteinG) || Math.round((kcal * 0.2) / 4))),
      carbsG: Math.max(0, Math.round(Number(j.carbsG) || Math.round((kcal * 0.5) / 4))),
      fatG: Math.max(0, Math.round(Number(j.fatG) || Math.round((kcal * 0.3) / 9))),
      caption: clean.slice(0, 160),
      tasteNotes: String(j.tasteNotes || '').slice(0, 140),
      confidence: aiRes && aiRes.json ? 'medium' : 'low',
      reasoning: String(j.reasoning || fallbackNote || '按文字描述估算').slice(0, 220),
      revisions: [],
    };
    this.state.meals.push(meal);
    this.state.meals = this.state.meals.slice(-400);
    this._save();
    return { ok: true, meal };
  }

  /**
   * 修正饮食热量：
   *   • 可直接填数字（如 620）
   *   • 也可打字描述口味/油量/剩饭/加料（如「汤没喝、米饭只吃一半、偏重油」），
   *     交由 AI 大模型结合原图识别明细重新推理修正卡路里与宏量营养素！
   */
  async reviseMeal({ mealId, userNote = '', manualKcal = 0, aiService = null } = {}) {
    const meal = (this.state.meals || []).find((m) => m && m.id === mealId);
    if (!meal) return { ok: false, error: '未找到该条饮食记录' };
    const note = String(userNote || '').trim();
    let explicitKcal = Number(manualKcal) > 0 ? Math.round(Number(manualKcal)) : 0;
    if (!explicitKcal && note) {
      const pureNum = note.match(/^\s*(\d{2,4})\s*(?:kcal|大卡|千卡|卡)?\s*$/i);
      const taggedNum = note.match(/(?:实际|改为|改成|修正为?|热量|总共|一共)?\s*(\d{2,4})\s*(?:kcal|大卡|千卡|卡)/i);
      if (pureNum) explicitKcal = Math.round(Number(pureNum[1]));
      else if (taggedNum) explicitKcal = Math.round(Number(taggedNum[1]));
    }
    if (!note && !explicitKcal) return { ok: false, error: '请填写新的卡路里数或口味/份量修正说明' };

    const beforeKcal = Number(meal.caloriesKcal) || 0;
    let nextKcal = explicitKcal || beforeKcal;
    let nextP = meal.proteinG;
    let nextC = meal.carbsG;
    let nextF = meal.fatG;
    let revisionReason = explicitKcal ? `手动修正为 ${explicitKcal} kcal` : '';
    let usedAi = false;

    const needsAiReasoning = Boolean(note && (!/^\s*\d{2,4}\s*(?:kcal|大卡|千卡|卡)?\s*$/i.test(note)));
    if (aiService && (needsAiReasoning || explicitKcal > 0)) {
      const sys = '你是严谨的营养学热量核算专家。用户刚记录了一顿饭，现在补充了真实口味、油脂浓淡、酱料、剩余份量或手动热量数字。请结合原估算拆解逐项推理调整后的精准热量(kcal)与蛋白/碳水/脂肪(g)，严格只输出单个 JSON 对象。';
      const usr = [
        `原记录菜品：${meal.dishName}`,
        `原拆解：${JSON.stringify(meal.items || [])}`,
        `原估算：${beforeKcal} kcal（蛋白 ${meal.proteinG}g / 碳水 ${meal.carbsG}g / 脂肪 ${meal.fatG}g）`,
        meal.tasteNotes ? `原口味判断：${meal.tasteNotes}` : '',
        `用户补充修正：${note || `手动指定 ${explicitKcal} kcal`}`,
        explicitKcal > 0 ? `注意：用户明确给出了目标热量 ${explicitKcal} kcal，请将 caloriesKcal 精确设为 ${explicitKcal}，并据此重算合理的蛋白/碳水/脂肪克数。` : '请结合油量/糖分/汤底/实际吃掉比例进行加减推理，给出调整后的 caloriesKcal。',
        '输出格式：{"caloriesKcal":580,"proteinG":26,"carbsG":52,"fatG":24,"tasteNotes":"更新后的口味/油脂特征","revisionReason":"简明写出具体加减了多少大卡及原因（35字内）"}',
      ].filter(Boolean).join('\n');
      const aiRes = await this._callChatJson(aiService, sys, usr);
      if (aiRes && aiRes.json) {
        const j = aiRes.json;
        usedAi = true;
        if (explicitKcal > 0) nextKcal = explicitKcal;
        else if (Number(j.caloriesKcal) > 0) nextKcal = Math.round(Number(j.caloriesKcal));
        if (Number(j.proteinG) >= 0) nextP = Math.round(Number(j.proteinG));
        if (Number(j.carbsG) >= 0) nextC = Math.round(Number(j.carbsG));
        if (Number(j.fatG) >= 0) nextF = Math.round(Number(j.fatG));
        if (j.tasteNotes) meal.tasteNotes = String(j.tasteNotes).slice(0, 140);
        if (j.revisionReason) revisionReason = String(j.revisionReason).slice(0, 180);
      }
    } else if (explicitKcal > 0 && beforeKcal > 0) {
      const ratio = explicitKcal / beforeKcal;
      nextP = Math.round(meal.proteinG * ratio);
      nextC = Math.round(meal.carbsG * ratio);
      nextF = Math.round(meal.fatG * ratio);
    }

    meal.caloriesKcal = Math.max(0, nextKcal);
    meal.proteinG = Math.max(0, nextP);
    meal.carbsG = Math.max(0, nextC);
    meal.fatG = Math.max(0, nextF);
    meal.revisions = Array.isArray(meal.revisions) ? meal.revisions : [];
    meal.revisions.push({
      at: Date.now(),
      userNote: note || String(explicitKcal),
      beforeKcal,
      afterKcal: meal.caloriesKcal,
      usedAi,
      reason: revisionReason || '已按说明重算',
    });
    this._save();
    return { ok: true, meal, beforeKcal, afterKcal: meal.caloriesKcal, usedAi, revisionReason };
  }

  deleteMeal(mealId) {
    const before = this.state.meals.length;
    this.state.meals = (this.state.meals || []).filter((m) => m && m.id !== mealId);
    const removed = this.state.meals.length < before;
    if (removed) this._save();
    return { ok: removed, error: removed ? '' : '记录不存在' };
  }

  logWeight({ kg, bodyFatPct = null, note = '', day = '' } = {}) {
    const val = Number(kg);
    if (!Number.isFinite(val) || val < 25 || val > 250) {
      return { ok: false, error: '请输入有效体重（25–250 kg）' };
    }
    const dayKey = normalizeDayKey(day);
    const rec = {
      id: 'wt_' + crypto.randomBytes(4).toString('hex'),
      day: dayKey,
      at: Date.now(),
      kg: Number(val.toFixed(2)),
      bodyFatPct: bodyFatPct != null && Number.isFinite(Number(bodyFatPct)) && Number(bodyFatPct) > 0 ? Number(Number(bodyFatPct).toFixed(1)) : null,
      note: String(note || '').slice(0, 120),
      source: 'manual',
    };
    // 同日手动录入覆盖保留最新一条
    this.state.weights = (this.state.weights || []).filter((w) => w && w.day !== dayKey);
    this.state.weights.push(rec);
    this.state.weights.sort((a, b) => String(a.day).localeCompare(String(b.day)));
    this._save();
    return { ok: true, weight: rec };
  }

  logWorkout({ title = '', kind = 'gym', minutes = 0, caloriesKcal = 0, gymId = '', note = '', day = '' } = {}) {
    const cleanTitle = String(title || '').trim() || (kind === 'gym' ? '健身房力量/有氧训练' : '日常运动');
    const mins = Math.max(0, Math.min(600, Math.round(Number(minutes) || 0)));
    const kcal = Math.max(0, Math.min(5000, Math.round(Number(caloriesKcal) || (mins > 0 ? mins * 6 : 0))));
    const dayKey = normalizeDayKey(day);
    const rec = {
      id: 'wk_' + crypto.randomBytes(4).toString('hex'),
      day: dayKey,
      at: Date.now(),
      title: cleanTitle.slice(0, 60),
      kind: String(kind || 'gym'),
      minutes: mins,
      caloriesKcal: kcal,
      gymId: String(gymId || '').trim(),
      note: String(note || '').slice(0, 140),
      source: 'manual',
    };
    this.state.workouts.push(rec);
    this.state.workouts = this.state.workouts.slice(-400);
    if (rec.gymId) {
      this.recordGymCheckin({ gymId: rec.gymId, durationMin: mins, note: cleanTitle, day: dayKey, skipSave: true });
    }
    this._save();
    return { ok: true, workout: rec };
  }

  // ── 健身房双会员预留接口 ──
  saveGymMembership(payload = {}) {
    const id = String(payload.id || '').trim() || ('gym_' + crypto.randomBytes(3).toString('hex'));
    let target = (this.state.gyms || []).find((g) => g && g.id === id);
    if (!target) {
      target = {
        id,
        slot: (this.state.gyms || []).length + 1,
        name: '新健身房',
        brand: '',
        branch: '',
        status: 'active',
        monthlyFeeJpy: 0,
        billingDay: 1,
        planType: '',
        weeklyTargetVisits: 2,
        checkInMethod: 'manual',
        apiProvider: '',
        apiConfig: {},
        notes: '',
      };
      this.state.gyms.push(target);
    }
    if (payload.name != null) target.name = String(payload.name).trim().slice(0, 50) || target.name;
    if (payload.brand != null) target.brand = String(payload.brand).trim().slice(0, 40);
    if (payload.branch != null) target.branch = String(payload.branch).trim().slice(0, 50);
    if (payload.status != null) target.status = String(payload.status).trim();
    else if (payload.name && !/待绑定/.test(String(payload.name))) target.status = 'active';
    if (payload.monthlyFeeJpy != null) target.monthlyFeeJpy = Math.max(0, Math.round(Number(payload.monthlyFeeJpy) || 0));
    if (payload.billingDay != null) target.billingDay = Math.max(1, Math.min(31, Math.round(Number(payload.billingDay) || 1)));
    if (payload.planType != null) target.planType = String(payload.planType).trim().slice(0, 40);
    if (payload.weeklyTargetVisits != null) target.weeklyTargetVisits = Math.max(0, Math.min(14, Number(payload.weeklyTargetVisits) || 0));
    if (payload.checkInMethod != null) target.checkInMethod = String(payload.checkInMethod).trim();
    if (payload.apiProvider != null) target.apiProvider = String(payload.apiProvider).trim().slice(0, 40);
    if (payload.apiConfig && typeof payload.apiConfig === 'object') target.apiConfig = { ...(target.apiConfig || {}), ...payload.apiConfig };
    if (payload.notes != null) target.notes = String(payload.notes).trim().slice(0, 180);
    this._save();
    return { ok: true, gym: target, gyms: this.listGymsWithStats() };
  }

  recordGymCheckin({ gymId, durationMin = 0, note = '', day = '', source = 'manual', skipSave = false } = {}) {
    const gym = (this.state.gyms || []).find((g) => g && g.id === gymId);
    if (!gym) return { ok: false, error: '未找到对应健身房会员槽位' };
    const rec = {
      id: 'gck_' + crypto.randomBytes(4).toString('hex'),
      gymId: gym.id,
      day: normalizeDayKey(day),
      at: Date.now(),
      durationMin: Math.max(0, Math.round(Number(durationMin) || 0)),
      note: String(note || '').slice(0, 120),
      source,
    };
    this.state.gymCheckins.push(rec);
    this.state.gymCheckins = this.state.gymCheckins.slice(-400);
    if (!skipSave) this._save();
    return { ok: true, checkin: rec, gyms: this.listGymsWithStats() };
  }

  listGymsWithStats(nowMs = Date.now()) {
    const today = getJstDayKey(nowMs);
    const monthPrefix = today.slice(0, 7);
    const weekAgoDay = getJstDayKey(nowMs - 6 * 24 * 3600 * 1000);
    return (this.state.gyms || []).map((g) => {
      const all = (this.state.gymCheckins || []).filter((c) => c && c.gymId === g.id);
      const monthVisits = all.filter((c) => String(c.day || '').startsWith(monthPrefix)).length;
      const weekVisits = all.filter((c) => String(c.day || '') >= weekAgoDay).length;
      const lastCheckin = all.length ? all[all.length - 1] : null;
      const costPerVisitJpy = (g.monthlyFeeJpy > 0 && monthVisits > 0) ? Math.round(g.monthlyFeeJpy / monthVisits) : null;
      return {
        ...g,
        hasAdapter: Boolean(g.apiProvider && this.gymProviders.has(String(g.apiProvider).toLowerCase())),
        stats: {
          monthVisits,
          weekVisits,
          totalVisits: all.length,
          lastCheckinDay: lastCheckin ? lastCheckin.day : '',
          costPerVisitJpy,
        },
      };
    });
  }

  /**
   * 融合 Apple Health iCloud 实测 + 手动饮食/体重/运动/双健身房，构建完整仪表盘
   */
  buildDashboard({ icloudData = null, healthMetrics = null, nowMs = Date.now() } = {}) {
    const today = getJstDayKey(nowMs);
    const icDays = Array.isArray(icloudData && icloudData.days) ? icloudData.days : [];
    const icDayMap = new Map();
    for (const d of icDays) {
      if (!d || !d.day) continue;
      const dk = normalizeDayKey(d.day);
      icDayMap.set(dk, { ...d, day: dk });
    }

    // 1. 体重与体成分合并曲线（Apple Health 90天 + 实时 REST 推送 + 手动记录）
    const hm = healthMetrics || {};
    const weightByDay = new Map();
    for (const w of (Array.isArray(icloudData && icloudData.weightHistory) ? icloudData.weightHistory : [])) {
      if (w && w.day && Number(w.kg) > 0) {
        weightByDay.set(normalizeDayKey(w.day), {
          day: normalizeDayKey(w.day),
          kg: Number(w.kg),
          bodyFatPct: w.bodyFatPct ?? null,
          bmi: w.bmi ?? null,
          leanBodyMassKg: w.leanBodyMassKg ?? null,
          source: 'AppleHealth',
        });
      }
    }
    for (const d of icDayMap.values()) {
      if (Number(d.weightKg) > 0 && !weightByDay.has(d.day)) {
        weightByDay.set(d.day, {
          day: d.day,
          kg: Number(d.weightKg),
          bodyFatPct: d.bodyFatPct ?? null,
          bmi: d.bmi ?? null,
          leanBodyMassKg: d.leanBodyMassKg ?? null,
          source: 'AppleHealth',
        });
      }
    }
    if (hm.weightKg && Number(hm.weightKg.value) > 0) {
      const wDay = hm.weightKg.observedAt ? getJstDayKey(Date.parse(hm.weightKg.observedAt) || nowMs) : today;
      const prev = weightByDay.get(wDay) || { day: wDay };
      weightByDay.set(wDay, {
        ...prev,
        day: wDay,
        kg: Number(hm.weightKg.value),
        bodyFatPct: (hm.bodyFatPct && Number(hm.bodyFatPct.value) > 0) ? Number(hm.bodyFatPct.value) : (prev.bodyFatPct ?? null),
        bmi: (hm.bmi && Number(hm.bmi.value) > 0) ? Number(hm.bmi.value) : (prev.bmi ?? null),
        leanBodyMassKg: (hm.leanBodyMassKg && Number(hm.leanBodyMassKg.value) > 0) ? Number(hm.leanBodyMassKg.value) : (prev.leanBodyMassKg ?? null),
        source: hm.weightKg.source || 'AppleHealth',
      });
    }
    for (const w of (this.state.weights || [])) {
      if (w && w.day && Number(w.kg) > 0) {
        const prev = weightByDay.get(w.day) || {};
        weightByDay.set(w.day, { ...prev, day: w.day, kg: Number(w.kg), bodyFatPct: w.bodyFatPct ?? prev.bodyFatPct ?? null, note: w.note || '', source: 'manual' });
      }
    }
    const weightSeries = Array.from(weightByDay.values()).sort((a, b) => a.day.localeCompare(b.day)).slice(-30);
    const latestWeight = weightSeries.length ? weightSeries[weightSeries.length - 1] : null;
    const prev7Weight = weightSeries.length >= 2
      ? (weightSeries.find((w) => w.day >= getJstDayKey(nowMs - 7 * 24 * 3600 * 1000)) || weightSeries[0])
      : null;
    const delta7dKg = (latestWeight && prev7Weight && latestWeight.day !== prev7Weight.day)
      ? Number((latestWeight.kg - prev7Weight.kg).toFixed(2))
      : null;

    const heightCm = Number(this.state.profile.heightCm) || Number(icloudData && icloudData.heightCm) || Number(hm.heightCm && hm.heightCm.value) || 0;
    const bmi = (latestWeight && latestWeight.bmi != null)
      ? Number(latestWeight.bmi)
      : ((hm.bmi && Number(hm.bmi.value) > 0)
        ? Number(hm.bmi.value)
        : ((latestWeight && heightCm > 100) ? Number((latestWeight.kg / Math.pow(heightCm / 100, 2)).toFixed(1)) : null));
    const leanBodyMassKg = (latestWeight && latestWeight.leanBodyMassKg != null)
      ? Number(latestWeight.leanBodyMassKg)
      : ((hm.leanBodyMassKg && Number(hm.leanBodyMassKg.value) > 0) ? Number(hm.leanBodyMassKg.value) : null);
    const fatMassKg = (latestWeight && leanBodyMassKg != null)
      ? Number((latestWeight.kg - leanBodyMassKg).toFixed(2))
      : ((latestWeight && latestWeight.bodyFatPct != null) ? Number((latestWeight.kg * latestWeight.bodyFatPct / 100).toFixed(2)) : null);

    // 2. 今日饮食与热量收支
    const todayMeals = (this.state.meals || []).filter((m) => m && m.day === today).sort((a, b) => b.at - a.at);
    const recentMeals = (this.state.meals || []).slice(-12).reverse();
    const intakeKcal = todayMeals.reduce((a, m) => a + (Number(m.caloriesKcal) || 0), 0);
    const proteinG = todayMeals.reduce((a, m) => a + (Number(m.proteinG) || 0), 0);
    const carbsG = todayMeals.reduce((a, m) => a + (Number(m.carbsG) || 0), 0);
    const fatG = todayMeals.reduce((a, m) => a + (Number(m.fatG) || 0), 0);
    const inferMealMicros = (m) => {
      let saltG = Number(m.saltG);
      if (!Number.isFinite(saltG) || saltG < 0) {
        const tn = String(m.tasteNotes || '');
        const sm = tn.match(/食盐约?\s*([0-9]+(?:\.[0-9]+)?)\s*g/i);
        saltG = sm ? Number(sm[1]) : 0;
        if (!saltG && /煎饺/.test(String(m.dishName || '')) && Number(m.caloriesKcal) >= 1000) {
          saltG = 5.2;
        }
      }
      const sodiumMg = Number.isFinite(Number(m.sodiumMg)) && Number(m.sodiumMg) > 0
        ? Math.round(Number(m.sodiumMg))
        : Math.round((saltG || 0) * 393.4);
      let sugarG = Number(m.sugarG);
      if (!Number.isFinite(sugarG) || sugarG < 0) {
        sugarG = (/必須アミノ酸飲料|必须氨基酸/.test(String(m.dishName || ''))) ? Math.round(Number(m.carbsG) || 0) : 0;
      }
      const fiberG = Number.isFinite(Number(m.fiberG)) && Number(m.fiberG) > 0 ? Number(m.fiberG) : 0;
      let waterMl = Number(m.waterMl);
      if (!Number.isFinite(waterMl) || waterMl < 0) {
        const hay = `${m.dishName || ''} ${m.caption || ''} ${(Array.isArray(m.items) && m.items[0] && m.items[0].portion) || ''}`;
        if (/饮水|纯饮用水|水|飲料|饮料|茶/.test(hay)) {
          const capMl = String(m.caption || '').match(/(\d+(?:\.\d+)?)\s*ml/i);
          if (capMl) {
            waterMl = Math.round(Number(capMl[1]));
          } else {
            const ptn = String((Array.isArray(m.items) && m.items[0] && m.items[0].portion) || '');
            const pm = ptn.match(/(\d+(?:\.\d+)?)\s*ml[^×x*]*[×x*]\s*(\d+(?:\.\d+)?)/i);
            waterMl = pm ? Math.round(Number(pm[1]) * Number(pm[2])) : 0;
          }
        } else {
          waterMl = 0;
        }
      }
      return { saltG: Number((saltG || 0).toFixed(2)), sodiumMg, sugarG: Math.round(sugarG || 0), fiberG: Number((fiberG || 0).toFixed(1)), waterMl: Math.round(waterMl || 0) };
    };
    const microTotals = todayMeals.reduce((acc, m) => {
      const x = inferMealMicros(m);
      acc.saltG += x.saltG;
      acc.sodiumMg += x.sodiumMg;
      acc.sugarG += x.sugarG;
      acc.fiberG += x.fiberG;
      acc.waterMl += x.waterMl;
      return acc;
    }, { saltG: 0, sodiumMg: 0, sugarG: 0, fiberG: 0, waterMl: 0 });
    microTotals.saltG = Number(microTotals.saltG.toFixed(2));
    microTotals.fiberG = Number(microTotals.fiberG.toFixed(1));

    const todayIc = icDayMap.get(today) || {};
    const todayWorkouts = (this.state.workouts || []).filter((w) => w && w.day === today);
    const manualWorkoutKcal = todayWorkouts.reduce((a, w) => a + (Number(w.caloriesKcal) || 0), 0);
    const manualWorkoutMin = todayWorkouts.reduce((a, w) => a + (Number(w.minutes) || 0), 0);

    const hmTodayVal = (k) => {
      const m = hm[k];
      if (!m || !Number.isFinite(Number(m.value))) return 0;
      const obsDay = m.observedAt ? getJstDayKey(Date.parse(m.observedAt) || 0) : '';
      return (!obsDay || obsDay === today) ? Number(m.value) : 0;
    };
    const activeKcal = Math.max(Number(todayIc.activeEnergyKcal || 0), hmTodayVal('activeEnergyKcal'));
    const basalKcal = Math.max(Number(todayIc.basalEnergyKcal || 0), hmTodayVal('basalEnergyKcal'));
    const steps = Math.max(Number(todayIc.steps || 0), hmTodayVal('steps'));
    const exerciseMin = Math.max(Number(todayIc.exerciseMin || 0), hmTodayVal('exerciseMin'), manualWorkoutMin);
    const distanceKm = Math.max(Number(todayIc.distanceKm || 0), hmTodayVal('distanceKm'));
    const totalBurnKcal = Math.round(basalKcal + Math.max(activeKcal, manualWorkoutKcal));
    const netKcal = totalBurnKcal > 0 ? Math.round(intakeKcal - totalBurnKcal) : null;

    // 3. 近 14 天运动与摄入趋势
    const activitySeries = [];
    for (let i = 13; i >= 0; i--) {
      const dk = getJstDayKey(nowMs - i * 24 * 3600 * 1000);
      const ic = icDayMap.get(dk) || {};
      const dayIntake = (this.state.meals || []).filter((m) => m && m.day === dk).reduce((a, m) => a + (Number(m.caloriesKcal) || 0), 0);
      const dayWkKcal = (this.state.workouts || []).filter((w) => w && w.day === dk).reduce((a, w) => a + (Number(w.caloriesKcal) || 0), 0);
      const dayWkMin = (this.state.workouts || []).filter((w) => w && w.day === dk).reduce((a, w) => a + (Number(w.minutes) || 0), 0);
      activitySeries.push({
        day: dk,
        steps: Number(ic.steps || 0),
        activeKcal: Math.max(Number(ic.activeEnergyKcal || 0), dayWkKcal),
        basalKcal: Number(ic.basalEnergyKcal || 0),
        exerciseMin: Math.max(Number(ic.exerciseMin || 0), dayWkMin),
        distanceKm: Number(ic.distanceKm || 0),
        sleepHours: Number(ic.sleepHours || 0),
        intakeKcal: dayIntake,
      });
    }

    // 4. 最新体征摘要（优先实时 REST 推送时间戳与体征）
    const vitals = {
      heartRate: hm.heartRate ? hm.heartRate.value : (todayIc.heartRate ?? null),
      restingHeartRate: hm.restingHeartRate ? hm.restingHeartRate.value : (todayIc.restingHeartRate ?? null),
      hrv: hm.hrv ? hm.hrv.value : (todayIc.hrv ?? null),
      spo2: hm.spo2 ? hm.spo2.value : (todayIc.spo2 ?? null),
      sleepHours: hm.sleepHours ? hm.sleepHours.value : (todayIc.sleepHours ?? null),
      vo2Max: (hm.vo2Max ? hm.vo2Max.value : null) ?? (todayIc.vo2Max ?? null),
      observedAt: (hm.heartRate && hm.heartRate.observedAt) || (icloudData && icloudData.observedAt) || '',
    };

    return {
      ok: true,
      today,
      profile: { ...this.state.profile, heightCm },
      todaySummary: {
        intakeKcal,
        mealCount: todayMeals.length,
        proteinG,
        carbsG,
        fatG,
        saltG: microTotals.saltG,
        sodiumMg: microTotals.sodiumMg,
        sugarG: microTotals.sugarG,
        fiberG: microTotals.fiberG,
        waterMl: microTotals.waterMl,
        activeKcal: Math.max(activeKcal, manualWorkoutKcal),
        basalKcal,
        totalBurnKcal,
        netKcal,
        steps,
        exerciseMin,
        distanceKm,
      },
      weightSummary: {
        latestKg: latestWeight ? latestWeight.kg : null,
        latestDay: latestWeight ? latestWeight.day : '',
        bodyFatPct: latestWeight ? latestWeight.bodyFatPct : null,
        leanBodyMassKg,
        fatMassKg,
        delta7dKg,
        bmi,
        heightCm,
        targetWeightKg: this.state.profile.targetWeightKg || null,
      },
      smokingSummary: this.getSmokingSummary(nowMs),
      tobaccoLibrary: Array.isArray(this.state.tobaccoLibrary) ? this.state.tobaccoLibrary : [],
      vitals,
      todayMeals,
      recentMeals,
      todayWorkouts,
      recentWorkouts: (this.state.workouts || []).slice(-10).reverse(),
      weightSeries,
      activitySeries,
      gyms: this.listGymsWithStats(nowMs),
      gymCheckinsRecent: (this.state.gymCheckins || []).slice(-10).reverse(),
      foodLibrary: this.searchFoodLibrary({}).items,
      foodCategories: ['主食/速冻', '调料/酱汁', '蛋白/肉蛋', '饮品/乳品', '零食/甜品', '蔬菜/水果', '外食/外卖', '其他'],
    };
  }

  upsertFoodItem(spec = {}) {
    const name = String(spec.name || '').trim().slice(0, 80);
    if (!name) return { ok: false, error: '食物名称不能为空' };
    const brand = String(spec.brand || '').trim().slice(0, 50);
    const category = String(spec.category || '其他').trim().slice(0, 30) || '其他';
    if (!Array.isArray(this.state.foodLibrary)) this.state.foodLibrary = [];
    const normKey = (name + '|' + brand).toLowerCase().replace(/\s+/g, '');
    const existing = this.state.foodLibrary.find((f) =>
      (spec.id && f.id === spec.id) || (((String(f.name || '') + '|' + String(f.brand || '')).toLowerCase().replace(/\s+/g, '')) === normKey)
    );
    const numOrNull = (v) => {
      if (v === '' || v == null) return null;
      const n = Number(v);
      return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : null;
    };
    const now = Date.now();
    const tags = Array.isArray(spec.tags)
      ? spec.tags.map((t) => String(t || '').trim()).filter(Boolean).slice(0, 10)
      : String(spec.tags || '').split(/[,，、\s]+/).map((t) => t.trim()).filter(Boolean).slice(0, 10);

    const rawExp = spec.expiryDate !== undefined ? String(spec.expiryDate || '').trim() : String((existing && existing.expiryDate) || '').trim();
    const expiryDate = /^\d{4}-\d{2}-\d{2}$/.test(rawExp) ? rawExp : '';
    const expiryType = spec.expiryType === 'use_by' || (spec.expiryType === undefined && existing && existing.expiryType === 'use_by')
      ? 'use_by'
      : 'best_before';

    const item = {
      id: existing ? existing.id : ('food_' + crypto.randomBytes(4).toString('hex')),
      name,
      brand,
      category,
      servingLabel: String(spec.servingLabel || '每份').trim().slice(0, 50),
      servingGrams: numOrNull(spec.servingGrams),
      kcalPerServing: numOrNull(spec.kcalPerServing) ?? 0,
      kcalPer100: numOrNull(spec.kcalPer100),
      proteinG: numOrNull(spec.proteinG) ?? 0,
      carbsG: numOrNull(spec.carbsG) ?? 0,
      fatG: numOrNull(spec.fatG) ?? 0,
      sugarG: numOrNull(spec.sugarG),
      saltG: numOrNull(spec.saltG),
      expiryDate,
      expiryType,
      tags,
      notes: String(spec.notes || '').trim().slice(0, 260),
      source: String(spec.source || (existing && existing.source) || 'photo_label').slice(0, 30),
      createdAt: existing ? existing.createdAt : now,
      updatedAt: now,
    };
    if (existing) {
      Object.assign(existing, item);
    } else {
      this.state.foodLibrary.push(item);
      this.state.foodLibrary = this.state.foodLibrary.slice(-500);
    }
    this._save();
    return { ok: true, item, total: this.state.foodLibrary.length };
  }

  listExpiringFoods({ withinDays = 7, nowMs = Date.now() } = {}) {
    const d = new Date(nowMs + 9 * 3600 * 1000);
    const todayKey = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
    const todayMs = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
    const tracked = [];
    for (const f of (Array.isArray(this.state.foodLibrary) ? this.state.foodLibrary : [])) {
      if (!f || !f.expiryDate || !/^\d{4}-\d{2}-\d{2}$/.test(f.expiryDate)) continue;
      const [y, m, dd] = f.expiryDate.split('-').map(Number);
      const expMs = Date.UTC(y, (m || 1) - 1, dd || 1);
      const daysLeft = Math.round((expMs - todayMs) / 86400000);
      tracked.push({
        id: f.id,
        name: f.name,
        category: f.category || '',
        expiryDate: f.expiryDate,
        expiryType: f.expiryType || 'best_before',
        daysLeft,
      });
    }
    tracked.sort((a, b) => a.daysLeft - b.daysLeft);
    const expired = tracked.filter((x) => x.daysLeft < 0);
    const urgent = tracked.filter((x) => x.daysLeft >= 0 && x.daysLeft <= 3);
    const soon = tracked.filter((x) => x.daysLeft > 3 && x.daysLeft <= Math.max(4, Number(withinDays) || 7));
    return { ok: true, todayKey, expired, urgent, soon, totalTracked: tracked.length, allTracked: tracked };
  }

  searchFoodLibrary({ query = '', category = '' } = {}) {
    const q = String(query || '').trim().toLowerCase();
    const cat = String(category || '').trim();
    const list = (Array.isArray(this.state.foodLibrary) ? this.state.foodLibrary : [])
      .filter((f) => {
        if (!f) return false;
        if (cat && cat !== '全部' && f.category !== cat) return false;
        if (!q) return true;
        const hay = [f.name, f.brand, f.category, f.servingLabel, f.notes, ...(Array.isArray(f.tags) ? f.tags : [])]
          .join(' ')
          .toLowerCase();
        return q.split(/\s+/).every((kw) => hay.includes(kw));
      })
      .sort((a, b) => Number(b.updatedAt || 0) - Number(a.updatedAt || 0));
    return { ok: true, total: list.length, items: list };
  }

  deleteFoodItem(id) {
    if (!Array.isArray(this.state.foodLibrary)) return { ok: false, error: '食物库为空' };
    const before = this.state.foodLibrary.length;
    this.state.foodLibrary = this.state.foodLibrary.filter((f) => f && f.id !== id);
    if (this.state.foodLibrary.length === before) return { ok: false, error: '未找到该食物条目' };
    this._save();
    return { ok: true, deletedId: id };
  }

  logMealFromFoodLibrary({ foodId, multiplier = 1, note = '', day = '' } = {}) {
    const item = (this.state.foodLibrary || []).find((f) => f && f.id === foodId);
    if (!item) return { ok: false, error: '未找到该食物条目' };
    const mul = Number(multiplier);
    const k = Number.isFinite(mul) && mul > 0 && mul <= 50 ? mul : 1;
    const kcal = Math.round((Number(item.kcalPerServing) || 0) * k);
    const p = Math.round((Number(item.proteinG) || 0) * k);
    const c = Math.round((Number(item.carbsG) || 0) * k);
    const f = Math.round((Number(item.fatG) || 0) * k);
    const saltG = item.saltG != null ? Number((Number(item.saltG) * k).toFixed(2)) : null;
    const sodiumMg = saltG != null ? Math.round(saltG * 393.4) : null;
    const sugarG = item.sugarG != null ? Math.round(Number(item.sugarG) * k) : null;
    const isDrink = /饮品|乳品|水|茶|飲料|饮料/.test(`${item.category || ''} ${item.name || ''}`);
    let waterMl = 0;
    if (isDrink) {
      const mlMatch = String(item.servingLabel || '').match(/(\d+(?:\.\d+)?)\s*ml/i);
      const baseMl = mlMatch ? Number(mlMatch[1]) : (Number(item.servingGrams) || 0);
      if (baseMl > 0) waterMl = Math.round(baseMl * k);
    }
    const meal = {
      id: 'meal_' + crypto.randomBytes(4).toString('hex'),
      day: normalizeDayKey(day),
      at: Date.now(),
      source: 'food_library',
      dishName: `${item.name}${k !== 1 ? ` × ${k}` : ''}`.slice(0, 60),
      items: [{ name: item.name, portion: `${item.servingLabel} × ${k}`, kcal }],
      caloriesKcal: kcal,
      initialKcal: kcal,
      proteinG: p,
      carbsG: c,
      fatG: f,
      saltG,
      sodiumMg,
      sugarG,
      waterMl,
      caption: String(note || `从食物库一键记入：${item.name}（${item.servingLabel} × ${k}）`).slice(0, 160),
      tasteNotes: item.saltG != null ? `按实拍库：食盐约 ${(Number(item.saltG) * k).toFixed(2)}g` : (item.notes || ''),
      confidence: 'high',
      reasoning: `精确取自常吃食物营养库（${item.brand || item.category} · ${item.servingLabel} = ${item.kcalPerServing}kcal × ${k}）`,
      revisions: [],
    };
    this.state.meals.push(meal);
    this.state.meals = this.state.meals.slice(-400);
    this._save();
    return { ok: true, meal };
  }

  upsertTobaccoBrand(spec = {}) {
    const brand = String(spec.brand || spec.name || '').trim().slice(0, 60);
    if (!brand) return { ok: false, error: '銘柄名称不能为空' };
    this.state.tobaccoLibrary = Array.isArray(this.state.tobaccoLibrary) ? this.state.tobaccoLibrary : [];
    const key = brand.toLowerCase();
    const existing = this.state.tobaccoLibrary.find((x) => x && (x.id === spec.id || String(x.brand || '').toLowerCase() === key));
    const now = Date.now();
    const tarVal = (spec.tarMg !== undefined && spec.tarMg !== null && spec.tarMg !== '' && Number.isFinite(Number(spec.tarMg)))
      ? Number(Number(spec.tarMg).toFixed(1)) : null;
    const nicVal = (spec.nicotineMg !== undefined && spec.nicotineMg !== null && spec.nicotineMg !== '' && Number.isFinite(Number(spec.nicotineMg)))
      ? Number(Number(spec.nicotineMg).toFixed(2)) : null;
    const rec = {
      id: (existing && existing.id) || ('tob_' + crypto.randomBytes(4).toString('hex')),
      brand,
      type: String(spec.type || (existing && existing.type) || '紙巻たばこ').slice(0, 30),
      tarMg: tarVal !== null ? tarVal : (existing ? existing.tarMg : null),
      nicotineMg: nicVal !== null ? nicVal : (existing ? existing.nicotineMg : null),
      packInfo: String(spec.packInfo || (existing && existing.packInfo) || '').slice(0, 40),
      priceJpy: Number(spec.priceJpy ?? (existing && existing.priceJpy) ?? 0) || 0,
      notes: String(spec.notes || (existing && existing.notes) || '').slice(0, 160),
      createdAt: (existing && existing.createdAt) || now,
      updatedAt: now,
    };
    if (existing) Object.assign(existing, rec);
    else this.state.tobaccoLibrary.unshift(rec);
    // Backfill matching smoking logs missing nicotineMg/tarMg
    for (const lg of (this.state.smokingLogs || [])) {
      if (lg && String(lg.brand || '').toLowerCase().includes(key.slice(0, 3))) {
        if (rec.tarMg != null && lg.tarMg == null) lg.tarMg = rec.tarMg;
        if (rec.nicotineMg != null && (lg.nicotineMg == null || lg.nicotineMg === undefined)) lg.nicotineMg = rec.nicotineMg;
      }
    }
    this._save();
    return { ok: true, item: rec, total: this.state.tobaccoLibrary.length };
  }

  deleteTobaccoBrand(id) {
    this.state.tobaccoLibrary = Array.isArray(this.state.tobaccoLibrary) ? this.state.tobaccoLibrary : [];
    const before = this.state.tobaccoLibrary.length;
    this.state.tobaccoLibrary = this.state.tobaccoLibrary.filter((x) => x && x.id !== id);
    if (this.state.tobaccoLibrary.length === before) return { ok: false, error: '未找到该銘柄' };
    this._save();
    return { ok: true };
  }

  logSmoke({ count = 1, brand = '', tarMg = null, nicotineMg = null, note = '', day = '', at = 0, source = 'manual' } = {}) {
    const n = Math.max(1, Math.min(20, Math.round(Number(count) || 1)));
    const ts = Number(at) > 0 ? Number(at) : Date.now();
    const dayKey = day ? normalizeDayKey(day) : getJstDayKey(ts);
    const lib = Array.isArray(this.state.tobaccoLibrary) ? this.state.tobaccoLibrary : [];
    const rawBrand = String(brand || '').trim();
    const matched = rawBrand
      ? lib.find((x) => x && (String(x.brand || '').toLowerCase().includes(rawBrand.toLowerCase()) || rawBrand.toLowerCase().includes(String(x.brand || '').toLowerCase().slice(0, 3))))
      : (lib[0] || null);
    const cleanBrand = (matched && matched.brand) || rawBrand || '中南海 ライト 8mg';
    const effTar = (tarMg !== null && tarMg !== undefined && tarMg !== '' && Number.isFinite(Number(tarMg)))
      ? Number(Number(tarMg).toFixed(1))
      : (matched && matched.tarMg != null ? matched.tarMg : null);
    const effNic = (nicotineMg !== null && nicotineMg !== undefined && nicotineMg !== '' && Number.isFinite(Number(nicotineMg)))
      ? Number(Number(nicotineMg).toFixed(2))
      : (matched && matched.nicotineMg != null ? matched.nicotineMg : null);
    const entry = {
      id: 'smk_' + crypto.randomBytes(4).toString('hex'),
      day: dayKey,
      at: ts,
      count: n,
      brand: cleanBrand.slice(0, 60),
      tarMg: effTar,
      nicotineMg: effNic,
      note: String(note || '').trim().slice(0, 120),
      source: String(source || 'manual'),
    };
    this.state.smokingLogs = Array.isArray(this.state.smokingLogs) ? this.state.smokingLogs : [];
    this.state.smokingLogs.push(entry);
    this.state.smokingLogs.sort((a, b) => (Number(a.at) || 0) - (Number(b.at) || 0));
    this.state.smokingLogs = this.state.smokingLogs.slice(-1200);
    this._save();
    return { ok: true, entry, summary: this.getSmokingSummary(Math.max(Date.now(), ts)) };
  }

  undoLastSmoke(day = '') {
    this.state.smokingLogs = Array.isArray(this.state.smokingLogs) ? this.state.smokingLogs : [];
    const targetDay = day ? normalizeDayKey(day) : getJstDayKey();
    for (let i = this.state.smokingLogs.length - 1; i >= 0; i--) {
      if (this.state.smokingLogs[i] && this.state.smokingLogs[i].day === targetDay) {
        const removed = this.state.smokingLogs.splice(i, 1)[0];
        this._save();
        return { ok: true, removed, summary: this.getSmokingSummary() };
      }
    }
    return { ok: false, error: '今日没有可撤销的吸烟记录' };
  }

  getSmokingSummary(nowMs = Date.now()) {
    const today = getJstDayKey(nowMs);
    const all = Array.isArray(this.state.smokingLogs) ? this.state.smokingLogs : [];
    const fmtHm = (ts) => new Date(ts).toLocaleTimeString('zh-CN', { timeZone: 'Asia/Tokyo', hour12: false, hour: '2-digit', minute: '2-digit' });
    const todayRaw = all.filter((x) => x && x.day === today).sort((a, b) => (a.at || 0) - (b.at || 0));
    const todayLogs = todayRaw.map((x, idx) => {
      const prevAt = idx > 0 ? (todayRaw[idx - 1].at || 0) : 0;
      const gapMin = prevAt > 0 ? Math.max(0, Math.round(((x.at || 0) - prevAt) / 60000)) : null;
      return {
        id: x.id,
        at: x.at,
        hm: fmtHm(x.at),
        count: Number(x.count) || 1,
        brand: x.brand || '中南海 ライト 8mg',
        tarMg: x.tarMg ?? null,
        nicotineMg: x.nicotineMg ?? null,
        note: x.note || '',
        gapMin,
      };
    });
    const todayCount = todayRaw.reduce((a, x) => a + (Number(x.count) || 1), 0);
    const todayTarMg = Number(todayRaw.reduce((a, x) => a + (Number(x.tarMg) || 0) * (Number(x.count) || 1), 0).toFixed(1));
    const todayNicotineMg = Number(todayRaw.reduce((a, x) => a + (Number(x.nicotineMg) || 0) * (Number(x.count) || 1), 0).toFixed(2));
    const lastEntry = all.length ? all[all.length - 1] : null;
    const sinceLastMin = lastEntry && lastEntry.at ? Math.max(0, Math.round((nowMs - lastEntry.at) / 60000)) : null;

    const series14d = [];
    let weekCount = 0;
    let weekActiveDays = 0;
    for (let i = 13; i >= 0; i--) {
      const dk = getJstDayKey(nowMs - i * 86400000);
      const cnt = all.filter((x) => x && x.day === dk).reduce((a, x) => a + (Number(x.count) || 1), 0);
      series14d.push({ day: dk, count: cnt });
      if (i < 7) {
        weekCount += cnt;
        if (cnt > 0) weekActiveDays += 1;
      }
    }
    return {
      today,
      todayCount,
      todayTarMg,
      todayNicotineMg,
      todayLogs,
      lastAt: lastEntry ? lastEntry.at : 0,
      lastHm: lastEntry && lastEntry.at ? fmtHm(lastEntry.at) : '',
      lastBrand: (lastEntry && lastEntry.brand) || '中南海 ライト 8mg',
      sinceLastMin,
      weekCount,
      weekAvg: weekActiveDays > 0 ? Number((weekCount / weekActiveDays).toFixed(1)) : 0,
      series14d,
    };
  }
}

function createHealthFitnessTracker(options) {
  return new HealthFitnessTracker(options);
}

module.exports = {
  createHealthFitnessTracker,
  HealthFitnessTracker,
  getJstDayKey,
};
