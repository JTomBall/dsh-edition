#!/usr/bin/env python3
"""
M4 Apple Silicon Local Japanese ASR Worker (mlx-whisper)
Listens only on 127.0.0.1:<port> and keeps the MLX Whisper model warm in unified memory.
Zero external web framework dependencies (stdlib ThreadingHTTPServer + mlx_whisper).
"""

import json
import os
import re
import subprocess
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HOST = os.environ.get("LECTURE_ASR_HOST", "127.0.0.1")
PORT = int(os.environ.get("LECTURE_ASR_PORT", "18796"))
MODEL_REPO = os.environ.get(
    "LECTURE_WHISPER_MODEL", "mlx-community/whisper-large-v3-turbo"
)
PRELOAD = os.environ.get("LECTURE_ASR_PRELOAD", "1") != "0"

# Known Japanese Whisper hallucinations emitted on near-silent classroom chunks
HALLUCINATION_PATTERNS = [
    r"^ご視聴ありがとうございました[。!！\s]*$",
    r"^チャンネル登録.*$",
    r"^高評価.*$",
    r"^お疲れ様でした[。!！\s]*$",
    r"^字幕.*$",
    r"^MBCニュース.*$",
    r"^Thank you for watching\.?$",
    r"^[。、.,!！?？\s…・ー]+$",
]

_transcribe_lock = threading.Lock()
_mlx_whisper = None
_model_ready = False
_last_error = ""
_started_at = time.time()


def log(msg: str) -> None:
    ts = time.strftime("%H:%M:%S")
    sys.stdout.write(f"[asr-worker {ts}] {msg}\n")
    sys.stdout.flush()


def ensure_mlx_whisper():
    global _mlx_whisper
    if _mlx_whisper is None:
        import mlx_whisper  # type: ignore

        _mlx_whisper = mlx_whisper
    return _mlx_whisper


def is_silent_audio(audio_path: str) -> bool:
    """Quick ffmpeg volumedetect check to avoid feeding dead silence to Whisper."""
    try:
        proc = subprocess.run(
            [
                "ffmpeg",
                "-hide_banner",
                "-nostats",
                "-i",
                audio_path,
                "-af",
                "volumedetect",
                "-f",
                "null",
                "-",
            ],
            capture_output=True,
            text=True,
            timeout=15,
        )
        m = re.search(r"mean_volume:\s*(-?\d+(?:\.\d+)?)\s*dB", proc.stderr or "")
        if m:
            mean_db = float(m.group(1))
            if mean_db < -62.0:
                log(f"skip silent chunk ({mean_db:.1f} dB): {os.path.basename(audio_path)}")
                return True
    except Exception:
        pass
    return False


def clean_japanese_text(text: str) -> str:
    s = (text or "").strip()
    if not s:
        return ""
    for pat in HALLUCINATION_PATTERNS:
        if re.match(pat, s, flags=re.IGNORECASE):
            return ""
    # Collapse pathological repeated phrases (e.g. "はい、はい、はい、はい、はい、はい")
    s = re.sub(r"(.{2,16}?)\1{4,}", r"\1\1", s)
    return s.strip()


def warmup_model() -> None:
    global _model_ready, _last_error
    try:
        log(f"loading MLX Whisper model: {MODEL_REPO}")
        mw = ensure_mlx_whisper()
        # Generate a 0.6s silent wav to trigger HuggingFace cache & Metal shader compilation
        with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as tf:
            wav_path = tf.name
        try:
            subprocess.run(
                [
                    "ffmpeg",
                    "-y",
                    "-f",
                    "lavfi",
                    "-i",
                    "anullsrc=r=16000:cl=mono",
                    "-t",
                    "0.6",
                    wav_path,
                ],
                capture_output=True,
                timeout=15,
                check=False,
            )
            with _transcribe_lock:
                mw.transcribe(
                    wav_path,
                    path_or_hf_repo=MODEL_REPO,
                    language="ja",
                    condition_on_previous_text=False,
                )
        finally:
            try:
                os.unlink(wav_path)
            except OSError:
                pass
        _model_ready = True
        _last_error = ""
        log(f"model ready on Apple Silicon MLX: {MODEL_REPO}")
    except Exception as exc:
        _last_error = str(exc)
        log(f"warmup error: {exc}")


class Handler(BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):
        return

    def _send(self, code: int, payload: dict) -> None:
        raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self):
        if self.path == "/health":
            self._send(
                200,
                {
                    "ok": True,
                    "ready": _model_ready,
                    "model": MODEL_REPO,
                    "error": _last_error,
                    "uptimeSec": int(time.time() - _started_at),
                },
            )
            return
        self._send(404, {"ok": False, "error": "not-found"})

    def do_POST(self):
        if self.path != "/transcribe":
            self._send(404, {"ok": False, "error": "not-found"})
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
            body = json.loads(self.rfile.read(length).decode("utf-8") or "{}")
        except Exception as exc:
            self._send(400, {"ok": False, "error": f"bad-json: {exc}"})
            return

        audio_path = str(body.get("audio_path") or "").strip()
        if not audio_path or not os.path.isfile(audio_path):
            self._send(400, {"ok": False, "error": "audio-file-not-found"})
            return

        raw_lang = body.get("language")
        if raw_lang is None or str(raw_lang).strip().lower() in ("", "auto", "none"):
            language = None
        else:
            language = str(raw_lang).strip()
        initial_prompt = str(body.get("initial_prompt") or "").strip()[:300]
        model_repo = str(body.get("model") or MODEL_REPO).strip() or MODEL_REPO

        if is_silent_audio(audio_path):
            self._send(
                200,
                {
                    "ok": True,
                    "text": "",
                    "silent": True,
                    "segments": [],
                    "model": model_repo,
                    "elapsedMs": 0,
                },
            )
            return

        t0 = time.time()
        try:
            mw = ensure_mlx_whisper()
            kwargs = {
                "path_or_hf_repo": model_repo,
                "condition_on_previous_text": False,
                "no_speech_threshold": 0.65,
                "compression_ratio_threshold": 2.4,
            }
            if language:
                kwargs["language"] = language
            if initial_prompt:
                kwargs["initial_prompt"] = initial_prompt
            with _transcribe_lock:
                res = mw.transcribe(audio_path, **kwargs)
            elapsed_ms = int((time.time() - t0) * 1000)
            raw_text = str((res or {}).get("text") or "").strip()
            cleaned = clean_japanese_text(raw_text)
            segs = []
            for seg in (res or {}).get("segments") or []:
                st = clean_japanese_text(str(seg.get("text") or ""))
                if not st:
                    continue
                segs.append(
                    {
                        "start": round(float(seg.get("start") or 0.0), 2),
                        "end": round(float(seg.get("end") or 0.0), 2),
                        "text": st,
                    }
                )
            self._send(
                200,
                {
                    "ok": True,
                    "text": cleaned,
                    "rawText": raw_text,
                    "silent": not bool(cleaned),
                    "segments": segs,
                    "model": model_repo,
                    "elapsedMs": elapsed_ms,
                },
            )
        except Exception as exc:
            log(f"transcribe error: {exc}")
            self._send(500, {"ok": False, "error": str(exc)})


def main():
    if PRELOAD:
        threading.Thread(target=warmup_model, daemon=True).start()
    srv = ThreadingHTTPServer((HOST, PORT), Handler)
    log(f"listening on http://{HOST}:{PORT} (model={MODEL_REPO})")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        srv.server_close()


if __name__ == "__main__":
    main()
