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
    while dst_size <= 128 * 1024 * 1024:
        dst = ctypes.create_string_buffer(dst_size)
        n = _libcomp.compression_decode_buffer(
            dst, dst_size, buf, len(buf), None, COMPRESSION_LZFSE
        )
        if n == 0:
            return None
        if n < dst_size:
            return dst.raw[:n]
        dst_size *= 2
    return None


def decode_hae_items(file_path: str):
    if not os.path.exists(file_path):
        return []
    raw = None
    for attempt in range(2):
        try:
            with open(file_path, "rb") as f:
                raw = f.read()
            break
        except OSError:
            if attempt == 0:
                import time
                time.sleep(0.2)
            else:
                return []
    if not raw:
        return []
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


def _latest_ts_iso(items):
    best = None
    for x in items:
        t = x.get("end") if x.get("end") is not None else x.get("start")
        if t is not None and (best is None or float(t) > best):
            best = float(t)
    return cf_to_jst(best).isoformat() if best is not None else ""


def summarize_day(base: str, day: str):
    rec = {"day": day}
    obs_map = {}

    # Heart Rate
    its = decode_hae_items(os.path.join(base, "heart_rate", day + ".hae"))
    vals = [x.get("avg") or x.get("qty") for x in its if (x.get("avg") or x.get("qty")) is not None]
    if vals:
        its_s = sorted(its, key=lambda x: x.get("start", 0))
        last = its_s[-1]
        rec["heartRate"] = round(last.get("avg") or last.get("qty"))
        rec["heartRateAt"] = cf_to_jst(last["start"]).isoformat()
        obs_map["heartRate"] = rec["heartRateAt"]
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
        obs_map["restingHeartRate"] = _latest_ts_iso(its_s)

    # HRV
    its = decode_hae_items(os.path.join(base, "heart_rate_variability", day + ".hae"))
    vals = [float(x.get("qty")) for x in its if x.get("qty") is not None]
    if vals:
        its_s = sorted(its, key=lambda x: x.get("start", 0))
        rec["hrv"] = round(float(its_s[-1]["qty"]), 1)
        obs_map["hrv"] = _latest_ts_iso(its_s)
        rec["hrvAvg"] = round(sum(vals) / len(vals), 1)
        rec["hrvMin"] = round(min(vals), 1)
        rec["hrvMax"] = round(max(vals), 1)

    # Blood Oxygen
    its = decode_hae_items(os.path.join(base, "blood_oxygen_saturation", day + ".hae"))
    vals = [float(x.get("qty")) for x in its if x.get("qty") is not None]
    if vals:
        its_s = sorted(its, key=lambda x: x.get("start", 0))
        rec["spo2"] = round(float(its_s[-1]["qty"]), 1)
        obs_map["spo2"] = _latest_ts_iso(its_s)
        rec["spo2Avg"] = round(sum(vals) / len(vals), 1)
        rec["spo2Min"] = round(min(vals), 1)

    # Respiratory Rate
    its = decode_hae_items(os.path.join(base, "respiratory_rate", day + ".hae"))
    vals = [float(x.get("qty")) for x in its if x.get("qty") is not None]
    if vals:
        rec["respiratoryRate"] = round(sum(vals) / len(vals), 1)
        obs_map["respiratoryRate"] = _latest_ts_iso(its)

    # Sleeping Wrist Temperature (degC)
    its = [
        x
        for x in decode_hae_items(os.path.join(base, "apple_sleeping_wrist_temperature", day + ".hae"))
        if x.get("unit") == "degC" and x.get("qty") is not None
    ]
    if its:
        rec["bodyTemp"] = round(float(its[-1]["qty"]), 2)
        obs_map["bodyTemp"] = _latest_ts_iso(its)

    # Weight & Body Fat & VO2Max (filter to primary unit to avoid kg/lb double entries)
    its = decode_hae_items(os.path.join(base, "weight_body_mass", day + ".hae"))
    if its:
        kg_vals = [float(x.get("qty")) for x in its if x.get("qty") is not None and str(x.get("unit") or "").lower() == "kg"]
        if kg_vals:
            rec["weightKg"] = round(kg_vals[-1], 2)
            obs_map["weightKg"] = _latest_ts_iso(its)
        else:
            lb_vals = [float(x.get("qty")) / 2.20462 for x in its if x.get("qty") is not None and str(x.get("unit") or "").lower() in ("lb", "lbs")]
            if lb_vals:
                rec["weightKg"] = round(lb_vals[-1], 2)
                obs_map["weightKg"] = _latest_ts_iso(its)

    its = decode_hae_items(os.path.join(base, "body_fat_percentage", day + ".hae"))
    vals = [float(x.get("qty")) for x in its if x.get("qty") is not None]
    if vals:
        v = vals[-1]
        rec["bodyFatPct"] = round(v * 100.0 if v <= 1.0 else v, 1)
        obs_map["bodyFatPct"] = _latest_ts_iso(its)

    its = decode_hae_items(os.path.join(base, "body_mass_index", day + ".hae"))
    vals = [float(x.get("qty")) for x in its if x.get("qty") is not None]
    if vals:
        rec["bmi"] = round(vals[-1], 1)
        obs_map["bmi"] = _latest_ts_iso(its)

    its = decode_hae_items(os.path.join(base, "lean_body_mass", day + ".hae"))
    if its:
        kg_vals = [float(x.get("qty")) for x in its if x.get("qty") is not None and str(x.get("unit") or "").lower() == "kg"]
        if kg_vals:
            rec["leanBodyMassKg"] = round(kg_vals[-1], 2)
            obs_map["leanBodyMassKg"] = _latest_ts_iso(its)
        else:
            lb_vals = [float(x.get("qty")) / 2.20462 for x in its if x.get("qty") is not None and str(x.get("unit") or "").lower() in ("lb", "lbs")]
            if lb_vals:
                rec["leanBodyMassKg"] = round(lb_vals[-1], 2)
                obs_map["leanBodyMassKg"] = _latest_ts_iso(its)

    its = decode_hae_items(os.path.join(base, "vo2_max", day + ".hae"))
    vals = [float(x.get("qty")) for x in its if x.get("qty") is not None]
    if vals:
        rec["vo2Max"] = round(vals[-1], 1)
        obs_map["vo2Max"] = _latest_ts_iso(its)

    # Active Energy & Basal Energy (HAE writes BOTH kJ and kcal per sample -> filter strictly to kcal, fallback kJ)
    for folder, key in [("active_energy", "activeEnergyKcal"), ("basal_energy_burned", "basalEnergyKcal"), ("dietary_energy", "dietaryEnergyKcal")]:
        its = decode_hae_items(os.path.join(base, folder, day + ".hae"))
        if its:
            kcal_items = [x for x in its if str(x.get("unit") or "").lower() in ("kcal", "cal")]
            use_items = kcal_items if kcal_items else [x for x in its if "kj" in str(x.get("unit") or "").lower()]
            is_kj = not bool(kcal_items)
            by_src = {}
            for x in use_items:
                q = x.get("qty")
                if q is None:
                    continue
                v = float(q) / 4.184 if is_kj else float(q)
                srcs = x.get("sources") or [{}]
                sname = srcs[0].get("name", "unknown")
                by_src[sname] = by_src.get(sname, 0.0) + v
            if by_src:
                rec[key] = round(max(by_src.values()))
                obs_map[key] = _latest_ts_iso(use_items)

    # Exercise Minutes
    its = decode_hae_items(os.path.join(base, "apple_exercise_time", day + ".hae"))
    if its:
        min_items = [x for x in its if "min" in str(x.get("unit") or "min").lower()]
        tot_min = sum(float(x.get("qty") or 0) for x in (min_items or its))
        if tot_min > 0:
            rec["exerciseMin"] = round(tot_min)

    # Walking + Running Distance (HAE writes BOTH km and mi -> filter strictly to km, fallback mi)
    its = decode_hae_items(os.path.join(base, "walking_running_distance", day + ".hae"))
    if its:
        km_items = [x for x in its if str(x.get("unit") or "").lower() == "km"]
        use_items = km_items if km_items else [x for x in its if str(x.get("unit") or "").lower() == "mi"]
        is_mi = not bool(km_items)
        by_src = {}
        for x in use_items:
            q = float(x.get("qty") or 0)
            if is_mi:
                q = q * 1.60934
            srcs = x.get("sources") or [{}]
            sname = srcs[0].get("name", "unknown")
            by_src[sname] = by_src.get(sname, 0.0) + q
        if by_src:
            rec["distanceKm"] = round(max(by_src.values()), 2)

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
            obs_map["sleepHours"] = cf_to_jst(its[-1]["end"]).isoformat()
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
            obs_map["steps"] = _latest_ts_iso(its)

    if obs_map:
        rec["_obsMap"] = obs_map
    return rec


def main():
    base = sys.argv[1] if len(sys.argv) > 1 else DEFAULT_BASE
    max_days = int(sys.argv[2]) if len(sys.argv) > 2 else 30
    hr_dir = os.path.join(base, "heart_rate")
    if not os.path.isdir(hr_dir):
        print(json.dumps({"ok": False, "error": "iCloud HealthAutoExport folder not found"}))
        return

    day_set = set()
    for folder in ("heart_rate", "step_count", "active_energy", "weight_body_mass"):
        fdir = os.path.join(base, folder)
        if os.path.isdir(fdir):
            for fn in os.listdir(fdir):
                if fn.endswith(".hae") and len(fn) >= 12:
                    day_set.add(fn[:-4])
    days = sorted(day_set)[-max_days:]
    daily = [summarize_day(base, d) for d in days]

    # Collect up to 90 days of weight history for clean long-term weight curve
    weight_history = []
    w_dir = os.path.join(base, "weight_body_mass")
    if os.path.isdir(w_dir):
        w_days = sorted(f[:-4] for f in os.listdir(w_dir) if f.endswith(".hae"))[-90:]
        for wd in w_days:
            w_its = decode_hae_items(os.path.join(w_dir, wd + ".hae"))
            kg_vals = [float(x.get("qty")) for x in w_its if x.get("qty") is not None and str(x.get("unit") or "").lower() == "kg"]
            w_vals = kg_vals if kg_vals else [float(x.get("qty")) / 2.20462 for x in w_its if x.get("qty") is not None]
            if w_vals:
                entry = {"day": f"{wd[:4]}-{wd[4:6]}-{wd[6:8]}", "kg": round(w_vals[-1], 2)}
                bf_its = decode_hae_items(os.path.join(base, "body_fat_percentage", wd + ".hae"))
                bf_vals = [float(x.get("qty")) for x in bf_its if x.get("qty") is not None]
                if bf_vals:
                    bf = bf_vals[-1]
                    entry["bodyFatPct"] = round(bf * 100.0 if bf <= 1.0 else bf, 1)
                bmi_its = decode_hae_items(os.path.join(base, "body_mass_index", wd + ".hae"))
                bmi_vals = [float(x.get("qty")) for x in bmi_its if x.get("qty") is not None]
                if bmi_vals:
                    entry["bmi"] = round(bmi_vals[-1], 1)
                lbm_its = decode_hae_items(os.path.join(base, "lean_body_mass", wd + ".hae"))
                lbm_kg = [float(x.get("qty")) for x in lbm_its if x.get("qty") is not None and str(x.get("unit") or "").lower() == "kg"]
                if lbm_kg:
                    entry["leanBodyMassKg"] = round(lbm_kg[-1], 2)
                weight_history.append(entry)

    # Height (latest known)
    height_cm = None
    h_dir = os.path.join(base, "height")
    if os.path.isdir(h_dir):
        h_files = sorted(f for f in os.listdir(h_dir) if f.endswith(".hae"))
        if h_files:
            h_its = decode_hae_items(os.path.join(h_dir, h_files[-1]))
            h_vals = [float(x.get("qty")) for x in h_its if x.get("qty") is not None]
            if h_vals:
                hv = h_vals[-1]
                height_cm = round(hv * 100.0 if hv < 3.0 else hv, 1)

    # Build latest merged snapshot (preferring most recent non-null value + per-metric timestamps)
    latest = {}
    metric_observed_at = {}
    observed_at = ""
    for rec in daily:
        omap = rec.pop("_obsMap", {}) or {}
        for k in ["heartRate", "restingHeartRate", "hrv", "spo2", "respiratoryRate", "bodyTemp", "weightKg", "bodyFatPct", "bmi", "leanBodyMassKg", "vo2Max", "steps", "activeEnergyKcal", "basalEnergyKcal", "exerciseMin", "distanceKm", "sleepHours"]:
            if rec.get(k) is not None:
                if k != "sleepHours":
                    latest[k] = rec[k]
                if omap.get(k):
                    metric_observed_at[k] = omap[k]
        if rec.get("heartRateAt"):
            observed_at = rec["heartRateAt"]
    if latest.get("weightKg") is None and weight_history:
        latest["weightKg"] = weight_history[-1]["kg"]
        if weight_history[-1].get("bodyFatPct") is not None:
            latest["bodyFatPct"] = weight_history[-1]["bodyFatPct"]
    if height_cm is not None:
        latest["heightCm"] = height_cm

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

    newest_any = max((v for v in metric_observed_at.values() if v), default="")
    print(
        json.dumps(
            {
                "ok": True,
                "source": "HealthAutoExport(iCloud)",
                "observedAt": observed_at or newest_any or datetime.now(JST).isoformat(),
                "latestSampleAt": newest_any or observed_at or datetime.now(JST).isoformat(),
                "metricObservedAt": metric_observed_at,
                "metrics": latest,
                "days": daily,
                "weightHistory": weight_history,
                "heightCm": height_cm,
            },
            ensure_ascii=False,
        )
    )


if __name__ == "__main__":
    main()
