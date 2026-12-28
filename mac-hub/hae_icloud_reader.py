#!/usr/bin/env python3
"""
Read Apple Health Auto Export (.hae) iCloud Drive files on macOS natively
using /usr/lib/libcompression.dylib (LZFSE + HAE1 chunked frames).
Outputs JSON for health_guard.js ingestion and 7-day trend display.
"""
import ctypes
import json
import os
import struct
import sys
from datetime import datetime, timedelta, timezone

JST = timezone(timedelta(hours=9))
CF_OFFSET = 978307200
COMPRESSION_LZFSE = 0x801

DEFAULT_BASE = os.path.expanduser(
    "~/Library/Mobile Documents/iCloud~com~ifunography~HealthExport/Documents/AutoSync/HealthMetrics"
)

_libcomp = ctypes.CDLL("/usr/lib/libcompression.dylib")
_libcomp.compression_decode_buffer.argtypes = [
    ctypes.c_void_p,
    ctypes.c_size_t,
    ctypes.c_void_p,
    ctypes.c_size_t,
    ctypes.c_void_p,
    ctypes.c_int,
]
_libcomp.compression_decode_buffer.restype = ctypes.c_size_t


def decode_lzfse(buf: bytes):
    dst_size = max(len(buf) * 16, 65536)
    while dst_size <= 16 * 1024 * 1024:
        dst = ctypes.create_string_buffer(dst_size)
        n = _libcomp.compression_decode_buffer(
            dst, dst_size, buf, len(buf), None, COMPRESSION_LZFSE
        )
        if n == 0:
            return None
        if n < dst_size:
            return dst.raw[:n]
        dst_size *= 4
    return None


def decode_hae_items(file_path: str):
    if not os.path.exists(file_path):
        return []
    raw = open(file_path, "rb").read()
    items = []
    if raw[:4] == b"HAE1":
        pos = 4
        while pos + 4 <= len(raw):
            clen = struct.unpack(">I", raw[pos : pos + 4])[0]
            pos += 4
            if clen == 0 or pos + clen > len(raw):
                break
            dec = decode_lzfse(raw[pos : pos + clen])
            pos += clen
            if not dec:
                continue
            try:
                obj = json.loads(dec.decode("utf-8"))
                if isinstance(obj, dict) and isinstance(obj.get("data"), list):
                    items.extend(obj["data"])
            except Exception:
                pass
    else:
        dec = decode_lzfse(raw)
        if not dec:
            return items
        try:
            obj = json.loads(dec.decode("utf-8"))
            if isinstance(obj, dict) and isinstance(obj.get("data"), list):
                items.extend(obj["data"])
        except Exception:
            pass
    return items


def cf_to_jst(t) -> datetime:
    return datetime.fromtimestamp(float(t) + CF_OFFSET, tz=JST)


def summarize_day(base: str, day: str):
    rec = {"day": day}

    # Heart Rate
    its = decode_hae_items(os.path.join(base, "heart_rate", day + ".hae"))
    vals = [x.get("avg") or x.get("qty") for x in its if (x.get("avg") or x.get("qty")) is not None]
    if vals:
        its_s = sorted(its, key=lambda x: x.get("start", 0))
        last = its_s[-1]
        rec["heartRate"] = round(last.get("avg") or last.get("qty"))
        rec["heartRateAt"] = cf_to_jst(last["start"]).isoformat()
        rec["hrStats"] = {
            "count": len(vals),
            "min": round(min(vals)),
            "max": round(max(vals)),
            "avg": round(sum(vals) / len(vals), 1),
        }

    # Resting Heart Rate
    its = decode_hae_items(os.path.join(base, "resting_heart_rate", day + ".hae"))
    if its:
        its_s = sorted(its, key=lambda x: x.get("start", 0))
        rec["restingHeartRate"] = round(float(its_s[-1].get("qty")), 1)

    # HRV
    its = decode_hae_items(os.path.join(base, "heart_rate_variability", day + ".hae"))
    vals = [float(x.get("qty")) for x in its if x.get("qty") is not None]
    if vals:
        its_s = sorted(its, key=lambda x: x.get("start", 0))
        rec["hrv"] = round(float(its_s[-1]["qty"]), 1)
        rec["hrvAvg"] = round(sum(vals) / len(vals), 1)
        rec["hrvMin"] = round(min(vals), 1)
        rec["hrvMax"] = round(max(vals), 1)

    # Blood Oxygen
    its = decode_hae_items(os.path.join(base, "blood_oxygen_saturation", day + ".hae"))
    vals = [float(x.get("qty")) for x in its if x.get("qty") is not None]
    if vals:
        its_s = sorted(its, key=lambda x: x.get("start", 0))
        rec["spo2"] = round(float(its_s[-1]["qty"]), 1)
        rec["spo2Avg"] = round(sum(vals) / len(vals), 1)
        rec["spo2Min"] = round(min(vals), 1)

    # Respiratory Rate
    its = decode_hae_items(os.path.join(base, "respiratory_rate", day + ".hae"))
    vals = [float(x.get("qty")) for x in its if x.get("qty") is not None]
    if vals:
        rec["respiratoryRate"] = round(sum(vals) / len(vals), 1)

    # Sleeping Wrist Temperature (degC)
    its = [
        x
        for x in decode_hae_items(os.path.join(base, "apple_sleeping_wrist_temperature", day + ".hae"))
        if x.get("unit") == "degC" and x.get("qty") is not None
    ]
    if its:
        rec["bodyTemp"] = round(float(its[-1]["qty"]), 2)

    # Weight
    its = decode_hae_items(os.path.join(base, "weight_body_mass", day + ".hae"))
    vals = [float(x.get("qty")) for x in its if x.get("qty") is not None]
    if vals:
        rec["weightKg"] = round(vals[-1], 2)

    # Sleep Analysis
    its = sorted(decode_hae_items(os.path.join(base, "sleep_analysis", day + ".hae")), key=lambda x: x.get("start", 0))
    if its:
        tot = sum(float(x.get("totalSleep") or 0) for x in its)
        rem = sum(float(x.get("rem") or 0) for x in its)
        core = sum(float(x.get("core") or 0) for x in its)
        deep = sum(float(x.get("deep") or 0) for x in its)
        awake = sum(float(x.get("awake") or 0) for x in its)
        if tot > 0:
            rec["sleepHours"] = round(tot, 2)
            rec["sleepDetail"] = {
                "rem": round(rem, 2),
                "core": round(core, 2),
                "deep": round(deep, 2),
                "awake": round(awake, 2),
                "from": cf_to_jst(its[0]["start"]).strftime("%m/%d %H:%M"),
                "to": cf_to_jst(its[-1]["end"]).strftime("%m/%d %H:%M"),
            }

    # Steps (prefer Apple Watch primary source to avoid double counting)
    its = decode_hae_items(os.path.join(base, "step_count", day + ".hae"))
    if its:
        by_src = {}
        for x in its:
            srcs = x.get("sources") or [{}]
            sname = srcs[0].get("name", "unknown")
            by_src[sname] = by_src.get(sname, 0.0) + float(x.get("qty") or 0)
        if by_src:
            rec["steps"] = round(max(by_src.values()))

    return rec


def main():
    base = sys.argv[1] if len(sys.argv) > 1 else DEFAULT_BASE
    max_days = int(sys.argv[2]) if len(sys.argv) > 2 else 8
    hr_dir = os.path.join(base, "heart_rate")
    if not os.path.isdir(hr_dir):
        print(json.dumps({"ok": False, "error": "iCloud HealthAutoExport folder not found"}))
        return

    days = sorted(f[:-4] for f in os.listdir(hr_dir) if f.endswith(".hae"))[-max_days:]
    daily = [summarize_day(base, d) for d in days]

    # Build latest merged snapshot (preferring most recent non-null value across last 2 days)
    latest = {}
    observed_at = ""
    for rec in daily:
        for k in ["heartRate", "restingHeartRate", "hrv", "spo2", "respiratoryRate", "bodyTemp", "weightKg", "steps"]:
            if rec.get(k) is not None:
                latest[k] = rec[k]
        if rec.get("heartRateAt"):
            observed_at = rec["heartRateAt"]

    # For sleepHours, combine today's overnight segment with yesterday's if today is early morning (< 4h)
    if daily:
        last_sleep = daily[-1].get("sleepHours") or 0
        prev_sleep = daily[-2].get("sleepHours") if len(daily) >= 2 else 0
        if last_sleep > 0 and last_sleep < 4.0 and prev_sleep:
            latest["sleepHours"] = round(min(16.0, last_sleep + prev_sleep), 2)
        elif last_sleep > 0:
            latest["sleepHours"] = last_sleep
        elif prev_sleep:
            latest["sleepHours"] = prev_sleep

    print(
        json.dumps(
            {
                "ok": True,
                "source": "HealthAutoExport(iCloud)",
                "observedAt": observed_at or datetime.now(JST).isoformat(),
                "metrics": latest,
                "days": daily,
            },
            ensure_ascii=False,
        )
    )


if __name__ == "__main__":
    main()
