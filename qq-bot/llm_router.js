'use strict';

/**
 * 3-Tier Sandboxed LLM Router: Gemini -> DeepSeek -> Free GLM
 * ------------------------------------------------------------
 * Priority 1: Gemini
 *   - Direct REST API if geminiApiKey configured (sub-second latency), OR
 *   - Sandboxed local `agy` CLI (`--sandbox --disable-slash-commands --model "Gemini Helium (Low)"`)
 *     executed inside an empty isolated working directory (`empty-cwd`) with strict timeout.
 * Priority 2: DeepSeek (`deepseek-chat`)
 * Priority 3: Free Zhipu GLM (`glm-4.5-flash` / `glm-4-flash-250414` + `glm-4v-flash` for vision)
 */

const { execFile } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const GLM_ENDPOINT = 'https://open.bigmodel.cn/api/paas/v4/chat/completions';
const DEEPSEEK_ENDPOINT = 'https://api.deepseek.com/v1/chat/completions';

function loadGlmFallbackKey() {
  try {
    const p = path.join(process.env.HOME || '', 'fishpet-hub', 'app', 'glm_defaults.js');
    if (fs.existsSync(p)) {
      const mod = require(p);
      if (mod && typeof mod.withDistributionKey === 'function') {
        const cfg = mod.withDistributionKey({});
        if (cfg && cfg.apiKey) return String(cfg.apiKey).trim();
      }
      if (mod && typeof mod.resolveBuiltinKey === 'function') return mod.resolveBuiltinKey();
      if (mod && mod.builtinApiKey) return mod.builtinApiKey;
    }
  } catch {}
  return '';
}

function loadDeepSeekKeyFromHost() {
  try {
    const p = path.join(process.env.HOME || '', 'fishpet-hub-data', 'user-accounts', 'deepseek-balance.json');
    if (fs.existsSync(p)) {
      const j = JSON.parse(fs.readFileSync(p, 'utf8'));
      if (j && typeof j.apiKey === 'string' && j.apiKey.startsWith('sk-')) {
        const cny = j.lastBalance && j.lastBalance.cny && Number(j.lastBalance.cny.total);
        if (Number.isFinite(cny) && cny < 1.5) return '';
        return j.apiKey.trim();
      }
    }
  } catch {}
  return '';
}

function createLlmRouter(cfg = {}) {
  const emptyCwd = cfg.emptyCwd || path.join(process.env.HOME || '', 'qq-bot-stack', 'empty-cwd');
  const agyBin = cfg.agyBin || '/Users/jtomball/.local/bin/agy';
  const geminiModel = cfg.geminiModel || 'Gemini Helium (Medium)';
  const geminiBackupModel = cfg.geminiBackupModel || 'Gemini Carbon (Medium)';
  const geminiApiKey = String(cfg.geminiApiKey || process.env.GEMINI_API_KEY || '').trim();
  const deepseekKey = String(cfg.deepseekApiKey || process.env.DEEPSEEK_API_KEY || loadDeepSeekKeyFromHost() || '').trim();
  const glmKey = String(cfg.glmApiKey || process.env.GLM_API_KEY || loadGlmFallbackKey() || '').trim();
  const allowGlmText = cfg.allowGlmText === true; // default FALSE per user preference: avoid GLM text
  const useAgyCli = cfg.useAgyCli !== false && fs.existsSync(agyBin);

  let geminiCooldownUntil = 0;
  let deepseekCooldownUntil = 0;

  function combineSignal(timeoutMs, extSignal) {
    const tSig = AbortSignal.timeout(timeoutMs);
    if (!extSignal) return tSig;
    if (typeof AbortSignal.any === 'function') return AbortSignal.any([tSig, extSignal]);
    return extSignal.aborted ? extSignal : tSig;
  }

  async function callGeminiRest(systemPrompt, messages, { maxTokens = 450, timeoutMs = 15000, signal = null } = {}) {
    if (!geminiApiKey) return { ok: false, error: 'no-gemini-key' };
    if (signal && signal.aborted) return { ok: false, error: 'aborted' };
    const contents = messages.map((m) => ({
      role: m.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: String(m.content || '') }],
    }));
    const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(geminiApiKey)}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        system_instruction: { parts: [{ text: systemPrompt }] },
        contents,
        generationConfig: { maxOutputTokens: maxTokens, temperature: 0.7 },
      }),
      signal: combineSignal(timeoutMs, signal),
    });
    if (!res.ok) throw new Error(`gemini-rest-http-${res.status}`);
    const j = await res.json();
    const text = j && j.candidates && j.candidates[0] && j.candidates[0].content && j.candidates[0].content.parts
      ? j.candidates[0].content.parts.map((p) => p.text || '').join('').trim()
      : '';
    if (!text) throw new Error('gemini-rest-empty');
    return { ok: true, provider: 'gemini-rest', text };
  }

  function callGeminiAgyCli(systemPrompt, messages, { timeoutMs = 35000, modelName = '', signal = null } = {}) {
    return new Promise((resolve) => {
      if (!useAgyCli) return resolve({ ok: false, error: 'no-agy-cli' });
      if (signal && signal.aborted) return resolve({ ok: false, error: 'aborted' });
      try { fs.mkdirSync(emptyCwd, { recursive: true }); } catch {}
      const pickedModel = modelName || geminiModel;
      const historyBlock = messages
        .slice(-10)
        .map((m) => `${m.role === 'assistant' ? '大肥鱼' : '用户'}：${String(m.content || '').slice(0, 600)}`)
        .join('\n');
      const fullPrompt = `${systemPrompt}\n\n【重要：纯对话模式，禁止调用任何本地工具、命令或文件，直接输出给 QQ 聊天的最终自然口语回复】\n\n${historyBlock}\n\n请直接给出「大肥鱼」的回复：`;
      let settled = false;
      let onAbort = null;
      const finish = (val) => {
        if (settled) return;
        settled = true;
        if (signal && onAbort) {
          try { signal.removeEventListener('abort', onAbort); } catch {}
        }
        resolve(val);
      };
      const child = execFile(
        agyBin,
        [
          '--sandbox',
          '--disable-slash-commands',
          '--model', pickedModel,
          '--print-timeout', `${Math.max(15, Math.round(timeoutMs / 1000))}s`,
          `-p=${fullPrompt}`,
        ],
        {
          cwd: emptyCwd,
          timeout: timeoutMs + 4000,
          maxBuffer: 1024 * 1024,
          env: {
            ...process.env,
            PATH: '/Users/jtomball/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin',
          },
        },
        (err, stdout, stderr) => {
          if (signal && signal.aborted) {
            return finish({ ok: false, error: 'aborted-by-task-priority' });
          }
          if (err) {
            return finish({ ok: false, error: `agy-err(${pickedModel}): ${(err.message || stderr || '').slice(0, 120)}` });
          }
          const lines = String(stdout || '')
            .split(/\r?\n/)
            .filter((l) => !/^warning:/i.test(l.trim()))
            .join('\n')
            .trim();
          if (!lines) return finish({ ok: false, error: `agy-empty(${pickedModel})` });
          finish({ ok: true, provider: `gemini-ultra(${pickedModel})`, text: lines });
        },
      );
      if (signal) {
        onAbort = () => {
          try { child.kill('SIGTERM'); } catch {}
          setTimeout(() => { try { child.kill('SIGKILL'); } catch {} }, 800);
          finish({ ok: false, error: 'aborted-by-task-priority' });
        };
        signal.addEventListener('abort', onAbort, { once: true });
      }
    });
  }

  async function callOpenAiCompat(endpoint, apiKey, model, systemPrompt, messages, { maxTokens = 450, timeoutMs = 15000, signal = null } = {}) {
    if (!apiKey) return { ok: false, error: `no-key-${model}` };
    if (signal && signal.aborted) return { ok: false, error: 'aborted' };
    const payload = {
      model,
      messages: [
        { role: 'system', content: systemPrompt },
        ...messages.map((m) => ({ role: m.role, content: String(m.content || '') })),
      ],
      max_tokens: maxTokens,
      temperature: 0.7,
    };
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(payload),
      signal: combineSignal(timeoutMs, signal),
    });
    if (!res.ok) throw new Error(`${model}-http-${res.status}`);
    const j = await res.json();
    const text = j && j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content
      ? String(j.choices[0].message.content).trim()
      : '';
    if (!text) throw new Error(`${model}-empty`);
    return { ok: true, provider: model, text };
  }

  async function complete(systemPrompt, messages, opts = {}) {
    const now = Date.now();
    const sig = opts && opts.signal ? opts.signal : null;
    if (sig && sig.aborted) return { ok: false, provider: 'none', text: '', error: 'aborted' };
    // 1. Gemini Ultra FIRST (Primary + Secondary Gemini Ultra model before ever touching paid DeepSeek!)
    if (now >= geminiCooldownUntil) {
      if (geminiApiKey) {
        try {
          const r = await callGeminiRest(systemPrompt, messages, opts);
          if (r.ok) return r;
        } catch {}
        if (sig && sig.aborted) return { ok: false, provider: 'none', text: '', error: 'aborted' };
      }
      if (useAgyCli) {
        const r1 = await callGeminiAgyCli(systemPrompt, messages, { ...opts, modelName: geminiModel });
        if (r1.ok) return r1;
        if (sig && sig.aborted) return { ok: false, provider: 'none', text: '', error: 'aborted' };
        // Fallback within Google AI Ultra quota first (zero paid API spend)
        if (!opts.noFallback && geminiBackupModel && geminiBackupModel !== geminiModel) {
          const r2 = await callGeminiAgyCli(systemPrompt, messages, { ...opts, modelName: geminiBackupModel });
          if (r2.ok) return r2;
        }
        if (sig && sig.aborted) return { ok: false, provider: 'none', text: '', error: 'aborted' };
        if (!opts.noFallback) geminiCooldownUntil = Date.now() + 20_000;
      }
    }

    if (opts.noFallback || (sig && sig.aborted)) {
      return { ok: false, provider: 'none', text: '', error: (sig && sig.aborted) ? 'aborted' : 'primary-unavailable' };
    }

    // 2. DeepSeek ONLY as last-resort backup when Gemini Ultra is unreachable
    if (deepseekKey && now >= deepseekCooldownUntil) {
      try {
        const r = await callOpenAiCompat(DEEPSEEK_ENDPOINT, deepseekKey, 'deepseek-chat', systemPrompt, messages, opts);
        if (r.ok) return r;
      } catch {
        deepseekCooldownUntil = Date.now() + 90_000;
      }
    }

    // 3. GLM text disabled by default (only used if explicitly opted in via allowGlmText: true)
    if (allowGlmText && glmKey) {
      for (const m of ['glm-4.5-flash', 'glm-4-flash-250414', 'glm-4-flash']) {
        try {
          const r = await callOpenAiCompat(GLM_ENDPOINT, glmKey, m, systemPrompt, messages, opts);
          if (r.ok) return r;
        } catch {}
      }
    }

    return { ok: false, provider: 'none', text: '', error: 'all-providers-unavailable' };
  }

  function cleanAgyVisionOutput(raw) {
    return String(raw || '')
      .split(/\r?\n/)
      .filter((l) => !/^warning:/i.test(l.trim()))
      .join('\n')
      .replace(/\[([^\]]+)\]\(file:\/\/[^)]+\)/gi, '$1')
      .trim();
  }

  function runAgyVisionOnce(filePaths, promptText, { timeoutMs = 42000, modelName = '', signal = null } = {}) {
    return new Promise((resolve) => {
      if (!useAgyCli) return resolve({ ok: false, error: 'no-agy-cli' });
      if (signal && signal.aborted) return resolve({ ok: false, error: 'aborted' });
      const list = (Array.isArray(filePaths) ? filePaths : [filePaths]).filter(Boolean);
      if (!list.length) return resolve({ ok: false, error: 'no-files' });
      const workDir = path.dirname(list[0]);
      const pickedModel = modelName || geminiModel;
      const absList = list.map((p) => path.resolve(p)).join('、');
      const fullPrompt = `你是一个沙盒多模态视觉解析助手。请立刻调用 read_file 读取以下图片或视频文件：${absList}\n禁止访问工作目录以外的任何文件，禁止运行终端命令。\n\n${promptText}`;
      let settled = false;
      let onAbort = null;
      const finish = (val) => {
        if (settled) return;
        settled = true;
        if (signal && onAbort) {
          try { signal.removeEventListener('abort', onAbort); } catch {}
        }
        resolve(val);
      };
      const child = execFile(
        agyBin,
        [
          '--sandbox',
          '--disable-slash-commands',
          '--model', pickedModel,
          '--print-timeout', `${Math.max(20, Math.round(timeoutMs / 1000))}s`,
          `-p=${fullPrompt}`,
        ],
        {
          cwd: workDir,
          timeout: timeoutMs + 5000,
          maxBuffer: 1024 * 1024,
          env: {
            ...process.env,
            PATH: '/Users/jtomball/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin',
          },
        },
        (err, stdout, stderr) => {
          if (signal && signal.aborted) return finish({ ok: false, error: 'aborted' });
          if (err) return finish({ ok: false, error: `agy-vision-err(${pickedModel}): ${(err.message || stderr || '').slice(0, 120)}` });
          const text = cleanAgyVisionOutput(stdout);
          if (!text) return finish({ ok: false, error: `agy-vision-empty(${pickedModel})` });
          finish({ ok: true, provider: `gemini-vision(${pickedModel})`, text });
        },
      );
      if (signal) {
        onAbort = () => {
          try { child.kill('SIGTERM'); } catch {}
          setTimeout(() => { try { child.kill('SIGKILL'); } catch {} }, 800);
          finish({ ok: false, error: 'aborted' });
        };
        signal.addEventListener('abort', onAbort, { once: true });
      }
    });
  }

  async function describeLocalMediaWithGemini(filePaths, promptText, opts = {}) {
    if (!useAgyCli) return { ok: false, text: '', error: 'no-agy-cli' };
    const r1 = await runAgyVisionOnce(filePaths, promptText, { ...opts, modelName: opts.modelName || geminiModel });
    if (r1.ok) return r1;
    if (opts.signal && opts.signal.aborted) return r1;
    if (geminiBackupModel && geminiBackupModel !== geminiModel) {
      const r2 = await runAgyVisionOnce(filePaths, promptText, { ...opts, modelName: geminiBackupModel });
      if (r2.ok) return r2;
    }
    return r1;
  }

  async function describeImage(imageUrl, userQuestion = '请简短描述这张图的内容，如果有日文或英文文字请顺便翻译成中文。', opts = {}) {
    // 1. Prefer Gemini Ultra multimodal vision via isolated temp folder unless skipped
    if (useAgyCli && !opts.skipGemini && /^https?:\/\//i.test(String(imageUrl || ''))) {
      const tmpDir = path.join(path.dirname(emptyCwd), 'vision-tmp', `img-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`);
      try {
        fs.mkdirSync(tmpDir, { recursive: true });
        const imgPath = path.join(tmpDir, 'image.jpg');
        const dl = await fetch(imageUrl, { redirect: 'follow', signal: AbortSignal.timeout(18000) });
        if (dl.ok) {
          const buf = Buffer.from(await dl.arrayBuffer());
          if (buf.length > 32 && buf.length < 15 * 1024 * 1024) {
            fs.writeFileSync(imgPath, buf);
            const gv = await describeLocalMediaWithGemini(
              [imgPath],
              `${userQuestion}\n（注意：如果图片包含明显暴露/成人R-18内容，请在回答第一行写 [NSFW_FLAG]，不要详细描写露骨细节。）`,
              { timeoutMs: 36000 },
            );
            if (gv.ok && gv.text) return { ok: true, text: gv.text, provider: gv.provider };
          }
        }
      } catch {} finally {
        try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
      }
    }
    // 2. Fallback to free GLM-4V-Flash
    if (!glmKey) return { ok: false, text: '', error: 'no-vision-key' };
    try {
      const res = await fetch(GLM_ENDPOINT, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${glmKey}`,
        },
        body: JSON.stringify({
          model: 'glm-4v-flash',
          messages: [{
            role: 'user',
            content: [
              { type: 'image_url', image_url: { url: imageUrl } },
              { type: 'text', text: `${userQuestion}\n（注意：如果图片包含明显暴露/成人R-18内容，请在回答第一行写 [NSFW_FLAG]，不要详细描写露骨细节。）` },
            ],
          }],
          max_tokens: 350,
        }),
        signal: AbortSignal.timeout(18000),
      });
      if (!res.ok) return { ok: false, text: '', error: `vision-http-${res.status}` };
      const j = await res.json();
      const text = j && j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content
        ? String(j.choices[0].message.content).trim()
        : '';
      return { ok: Boolean(text), text, provider: 'glm-4v-flash' };
    } catch (e) {
      return { ok: false, text: '', error: String(e.message || e) };
    }
  }

  function status() {
    return {
      priority: allowGlmText ? ['gemini', 'deepseek', 'glm'] : ['gemini', 'deepseek'],
      geminiMode: geminiApiKey ? 'rest-api' : (useAgyCli ? `ultra(${geminiModel} -> ${geminiBackupModel})` : 'unavailable'),
      visionMode: useAgyCli ? `gemini-ultra-vision(${geminiModel}) -> glm-4v-flash` : (glmKey ? 'glm-4v-flash' : 'unavailable'),
      deepseekReady: Boolean(deepseekKey),
      glmReady: Boolean(allowGlmText && glmKey),
      glmTextDisabled: !allowGlmText,
    };
  }

  return { complete, describeImage, describeLocalMediaWithGemini, status };
}

module.exports = { createLlmRouter };
