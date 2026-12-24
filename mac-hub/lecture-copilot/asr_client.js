'use strict';

/**
 * Japanese ASR Client for M4 Mac mini Lecture Copilot
 * - Primary: Local Apple Silicon `mlx-whisper` worker (`asr_worker.py` on 127.0.0.1:18796)
 *   - Automatically spawned and supervised by Node.js so `com.fishpet.lecture` stays single-daemon.
 * - Optional Cloud Fallback: Groq Whisper (`whisper-large-v3-turbo`) or OpenAI Whisper API if configured.
 */

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

function createAsrClient(options = {}) {
  const workerScript = options.workerScript || path.join(__dirname, 'asr_worker.py');
  const pythonBin = options.pythonBin || 'python3';
  const host = options.host || '127.0.0.1';
  const port = Number(options.port) || 18796;
  const model = options.model || 'mlx-community/whisper-large-v3-turbo';
  const mode = options.mode || 'mlx-local'; // 'mlx-local' | 'groq' | 'openai'
  const cloudApiKey = String(options.cloudApiKey || '').trim();
  const cloudEndpoint = String(options.cloudEndpoint || '').trim();
  const cloudModel = String(options.cloudModel || 'whisper-large-v3-turbo').trim();
  const log = options.log || (() => {});

  let child = null;
  let stopping = false;

  function startLocalWorker() {
    if (mode !== 'mlx-local') return;
    if (child) return;
    if (!fs.existsSync(workerScript)) {
      log('asr_worker.py not found: ' + workerScript);
      return;
    }
    stopping = false;
    log(`spawning local MLX ASR worker (${pythonBin} ${path.basename(workerScript)} on :${port})`);
    child = spawn(pythonBin, [workerScript], {
      env: {
        ...process.env,
        LECTURE_ASR_HOST: host,
        LECTURE_ASR_PORT: String(port),
        LECTURE_WHISPER_MODEL: model,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout.on('data', (buf) => {
      for (const line of String(buf).split('\n')) {
        if (line.trim()) log(line.trim());
      }
    });
    child.stderr.on('data', (buf) => {
      for (const line of String(buf).split('\n')) {
        if (line.trim()) log('[asr-err] ' + line.trim());
      }
    });
    child.on('exit', (code, sig) => {
      log(`asr worker exited code=${code} sig=${sig}`);
      child = null;
      if (!stopping) {
        setTimeout(() => startLocalWorker(), 5000);
      }
    });
  }

  function stop() {
    stopping = true;
    if (child) {
      try { child.kill('SIGTERM'); } catch {}
      child = null;
    }
  }

  async function health() {
    if (mode !== 'mlx-local') {
      return { ok: true, mode, ready: Boolean(cloudApiKey), model: cloudModel };
    }
    try {
      const res = await fetch(`http://${host}:${port}/health`, {
        signal: AbortSignal.timeout(2500),
      });
      if (!res.ok) return { ok: false, mode, ready: false, error: `http-${res.status}` };
      const data = await res.json();
      return { ok: true, mode, ...data };
    } catch (err) {
      return { ok: false, mode, ready: false, error: (err && err.message) || 'worker-unreachable' };
    }
  }

  async function transcribeViaLocal(audioPath, { language = 'ja', initialPrompt = '' } = {}) {
    const res = await fetch(`http://${host}:${port}/transcribe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        audio_path: audioPath,
        language,
        initial_prompt: initialPrompt,
        model,
      }),
      signal: AbortSignal.timeout(120000),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) {
      return { ok: false, error: data.error || `mlx-http-${res.status}`, text: '' };
    }
    return {
      ok: true,
      text: String(data.text || '').trim(),
      silent: Boolean(data.silent),
      segments: Array.isArray(data.segments) ? data.segments : [],
      elapsedMs: Number(data.elapsedMs) || 0,
      engine: 'mlx-whisper',
      model: data.model || model,
    };
  }

  async function transcribeViaCloud(audioPath, { language = 'ja', initialPrompt = '' } = {}) {
    const endpoint = cloudEndpoint || (
      mode === 'openai'
        ? 'https://api.openai.com/v1/audio/transcriptions'
        : 'https://api.groq.com/openai/v1/audio/transcriptions'
    );
    if (!cloudApiKey) {
      return { ok: false, error: 'cloud-asr-key-missing', text: '' };
    }
    const buf = fs.readFileSync(audioPath);
    const form = new FormData();
    form.append('file', new Blob([buf], { type: 'audio/mp4' }), path.basename(audioPath));
    form.append('model', cloudModel);
    form.append('language', language);
    if (initialPrompt) form.append('prompt', initialPrompt.slice(0, 220));

    const t0 = Date.now();
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + cloudApiKey },
      body: form,
      signal: AbortSignal.timeout(60000),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return { ok: false, error: (data.error && data.error.message) || `cloud-asr-http-${res.status}`, text: '' };
    }
    const text = String(data.text || '').trim();
    return {
      ok: true,
      text,
      silent: !text,
      segments: [],
      elapsedMs: Date.now() - t0,
      engine: mode,
      model: cloudModel,
    };
  }

  async function transcribe(audioPath, opts = {}) {
    if (mode === 'mlx-local') {
      const localRes = await transcribeViaLocal(audioPath, opts);
      if (localRes.ok) return localRes;
      // Optional transparent fallback to cloud if configured
      if (cloudApiKey) {
        log(`local mlx-whisper failed (${localRes.error}), falling back to cloud ASR`);
        return transcribeViaCloud(audioPath, opts);
      }
      return localRes;
    }
    return transcribeViaCloud(audioPath, opts);
  }

  return {
    startLocalWorker,
    stop,
    health,
    transcribe,
  };
}

module.exports = { createAsrClient };
