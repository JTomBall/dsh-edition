#!/usr/bin/env python3
"""
Image Foreign-Text OCR Clustering + Chinese Typesetting + Author/Translator Watermark Worker
Used by Sandboxed QQ Bot (`qq-bot/modules/mod_img_translate.js`) on Mac mini.
"""

import argparse
import json
import os
import re
import subprocess
import sys

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont


CJK_FONT_CANDIDATES = [
    "/System/Library/Fonts/STHeiti Medium.ttc",
    "/System/Library/Fonts/Hiragino Sans GB.ttc",
    "/System/Library/Fonts/PingFang.ttc",
    "/Library/Fonts/Arial Unicode.ttf",
    "/System/Library/Fonts/Supplemental/Arial Unicode.ttf",
]


def pick_font_path():
    for p in CJK_FONT_CANDIDATES:
        if os.path.exists(p):
            return p
    return ""


def load_font(font_path, size):
    size = max(11, int(size))
    if font_path:
        try:
            return ImageFont.truetype(font_path, size=size, index=0)
        except Exception:
            try:
                return ImageFont.truetype(font_path, size=size)
            except Exception:
                pass
    return ImageFont.load_default()


def has_translatable_foreign_text(text):
    """Detect Japanese (kana), Korean (hangul), or meaningful Latin/foreign text."""
    s = str(text or "").strip()
    if not s:
        return False
    # Ignore pure URLs, @handles, timestamps, single punctuation/numbers
    if re.fullmatch(r"[\d\s\W_]+", s):
        return False
    if re.fullmatch(r"@[A-Za-z0-9_.-]+", s):
        return False
    if re.search(r"[\u3040-\u30ff\uac00-\ud7af]", s):  # Hiragana, Katakana, Hangul
        return True
    if re.search(r"[A-Za-z]{2,}", s):  # English / European words
        return True
    # Also keep Japanese Kanji-only short phrases when paired with other Japanese blocks (handled at cluster level)
    return False


def has_cjk(text):
    return bool(re.search(r"[\u4e00-\u9fff]", str(text or "")))


def cluster_ocr_blocks(raw_blocks, img_w, img_h):
    """Merge nearby OCR lines into coherent speech bubbles / paragraphs."""
    if not raw_blocks:
        return []

    # Sort top-to-bottom, left-to-right
    items = sorted(raw_blocks, key=lambda b: (b["y0"], b["x0"]))
    clusters = []

    for b in items:
        bw = max(1, b["x1"] - b["x0"])
        bh = max(1, b["y1"] - b["y0"])
        b_is_vert = bh > bw * 1.45 and len(b["text"]) >= 2

        merged = False
        for c in clusters:
            cw = max(1, c["x1"] - c["x0"])
            ch = max(1, c["y1"] - c["y0"])
            c_is_vert = c["isVertical"]

            if b_is_vert and c_is_vert:
                # Vertical Japanese manga columns: merge if horizontally close & vertically overlapping
                y_overlap = min(b["y1"], c["y1"]) - max(b["y0"], c["y0"])
                x_gap = max(0, max(b["x0"] - c["x1"], c["x0"] - b["x1"]))
                ref_w = max(bw, c["avgLineW"])
                if y_overlap > -min(bh, ch) * 0.25 and x_gap <= max(16, ref_w * 1.15):
                    c["items"].append(b)
                    c["x0"] = min(c["x0"], b["x0"])
                    c["y0"] = min(c["y0"], b["y0"])
                    c["x1"] = max(c["x1"], b["x1"])
                    c["y1"] = max(c["y1"], b["y1"])
                    c["avgLineW"] = (c["avgLineW"] + bw) / 2.0
                    merged = True
                    break
            elif not b_is_vert and not c_is_vert:
                # Horizontal lines: merge if vertically close & horizontally overlapping
                x_overlap = min(b["x1"], c["x1"]) - max(b["x0"], c["x0"])
                min_w = min(bw, cw)
                y_gap = max(0, b["y0"] - c["y1"])
                ref_h = max(bh, c["avgLineH"])
                if x_overlap > -min_w * 0.15 and y_gap <= max(12, ref_h * 0.85) and abs(bh - c["avgLineH"]) <= max(14, ref_h * 0.7):
                    c["items"].append(b)
                    c["x0"] = min(c["x0"], b["x0"])
                    c["y0"] = min(c["y0"], b["y0"])
                    c["x1"] = max(c["x1"], b["x1"])
                    c["y1"] = max(c["y1"], b["y1"])
                    c["avgLineH"] = (c["avgLineH"] + bh) / 2.0
                    merged = True
                    break

        if not merged:
            clusters.append({
                "items": [b],
                "x0": b["x0"],
                "y0": b["y0"],
                "x1": b["x1"],
                "y1": b["y1"],
                "avgLineH": float(bh),
                "avgLineW": float(bw),
                "isVertical": b_is_vert,
            })

    # Determine if image overall is Japanese/Korean so short Kanji bubbles are included
    any_jp_kr = any(re.search(r"[\u3040-\u30ff\uac00-\ud7af]", b["text"]) for b in items)

    out = []
    for idx, c in enumerate(clusters):
        if c["isVertical"]:
            # Japanese vertical reading order: right-to-left
            ordered = sorted(c["items"], key=lambda it: (-it["x0"], it["y0"]))
            joined = "".join(it["text"] for it in ordered)
        else:
            ordered = sorted(c["items"], key=lambda it: (it["y0"], it["x0"]))
            joined = " ".join(it["text"] for it in ordered)
        joined = re.sub(r"\s+", " ", joined).strip()
        if not joined:
            continue
        if not has_translatable_foreign_text(joined):
            if not (any_jp_kr and has_cjk(joined)):
                continue
        out.append({
            "id": len(out) + 1,
            "text": joined,
            "x0": int(c["x0"]),
            "y0": int(c["y0"]),
            "x1": int(c["x1"]),
            "y1": int(c["y1"]),
            "isVertical": bool(c["isVertical"]),
        })
    return out


def stage_extract(input_path, ocr_bin):
    p = subprocess.run([ocr_bin, input_path], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, timeout=30)
    if p.returncode != 0:
        return {"ok": False, "error": (p.stderr or p.stdout or "ocr failed").strip()[:200]}
    raw = json.loads(p.stdout.strip().splitlines()[-1])
    if not raw.get("ok"):
        return {"ok": False, "error": raw.get("error") or "ocr error"}
    blocks = cluster_ocr_blocks(raw.get("blocks") or [], raw["width"], raw["height"])
    return {
        "ok": True,
        "width": raw["width"],
        "height": raw["height"],
        "rawCount": len(raw.get("blocks") or []),
        "blocks": blocks,
    }


def sample_border_bg(rgb_arr, x0, y0, x1, y1):
    h, w, _ = rgb_arr.shape
    ring = 5
    ox0 = max(0, x0 - ring)
    oy0 = max(0, y0 - ring)
    ox1 = min(w, x1 + ring)
    oy1 = min(h, y1 + ring)

    samples = []
    if oy0 < y0:
        samples.append(rgb_arr[oy0:y0, ox0:ox1].reshape(-1, 3))
    if y1 < oy1:
        samples.append(rgb_arr[y1:oy1, ox0:ox1].reshape(-1, 3))
    if ox0 < x0:
        samples.append(rgb_arr[y0:y1, ox0:x0].reshape(-1, 3))
    if x1 < ox1:
        samples.append(rgb_arr[y0:y1, x1:ox1].reshape(-1, 3))

    if samples:
        pts = np.vstack(samples)
        med = np.median(pts, axis=0)
        return tuple(int(round(v)) for v in med)
    return (255, 255, 255)


def wrap_cjk_lines(draw, text, font, max_w):
    lines = []
    for para in str(text or "").split("\n"):
        cur = ""
        for ch in para:
            test = cur + ch
            bbox = draw.textbbox((0, 0), test, font=font)
            tw = bbox[2] - bbox[0]
            if cur and tw > max_w:
                lines.append(cur)
                cur = ch
            else:
                cur = test
        if cur:
            lines.append(cur)
    return lines or [""]


def fit_text_in_box(draw, text, font_path, box_w, box_h):
    max_font = min(46, max(14, int(box_h * 0.62)))
    min_font = 12
    best = None
    for sz in range(max_font, min_font - 1, -2):
        font = load_font(font_path, sz)
        lines = wrap_cjk_lines(draw, text, font, max(20, box_w - 8))
        line_h = int(sz * 1.24)
        total_h = line_h * len(lines)
        max_lw = 0
        for ln in lines:
            bb = draw.textbbox((0, 0), ln, font=font)
            max_lw = max(max_lw, bb[2] - bb[0])
        if total_h <= box_h - 4 and max_lw <= box_w - 4:
            best = (font, lines, line_h, total_h)
            break
    if best is None:
        font = load_font(font_path, min_font)
        lines = wrap_cjk_lines(draw, text, font, max(20, box_w - 6))
        line_h = int(min_font * 1.22)
        best = (font, lines, line_h, line_h * len(lines))
    return best


def stage_render(input_path, output_path, plan_path):
    with open(plan_path, "r", encoding="utf-8") as f:
        plan = json.load(f)

    img = Image.open(input_path).convert("RGBA")
    w, h = img.size
    rgb_arr = np.array(img.convert("RGB"), dtype=np.uint8)
    font_path = pick_font_path()

    blocks = plan.get("blocks") or []
    author = str(plan.get("author") or "").strip()
    translator = str(plan.get("translator") or "Atetrice").strip()

    # Step 1: Paint feathered background patches over original foreign text boxes
    overlay = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    ov_draw = ImageDraw.Draw(overlay)
    box_styles = []

    for b in blocks:
        zh = str(b.get("zh") or "").strip()
        if not zh:
            continue
        pad = 4
        x0 = max(0, int(b["x0"]) - pad)
        y0 = max(0, int(b["y0"]) - pad)
        x1 = min(w, int(b["x1"]) + pad)
        y1 = min(h, int(b["y1"]) + pad)
        if x1 - x0 < 8 or y1 - y0 < 8:
            continue

        bg_rgb = sample_border_bg(rgb_arr, x0, y0, x1, y1)
        radius = max(4, min(14, (y1 - y0) // 4))

        patch_mask = Image.new("L", (w, h), 0)
        pm_draw = ImageDraw.Draw(patch_mask)
        pm_draw.rounded_rectangle([x0, y0, x1, y1], radius=radius, fill=255)
        patch_mask = patch_mask.filter(ImageFilter.GaussianBlur(radius=1.2))

        patch_layer = Image.new("RGBA", (w, h), (bg_rgb[0], bg_rgb[1], bg_rgb[2], 255))
        img = Image.composite(patch_layer, img, patch_mask)

        luma = 0.299 * bg_rgb[0] + 0.587 * bg_rgb[1] + 0.114 * bg_rgb[2]
        fg_color = (20, 22, 26, 255) if luma >= 135 else (250, 252, 255, 255)
        stroke_color = (255, 255, 255, 220) if luma >= 135 else (15, 18, 24, 220)
        box_styles.append((x0, y0, x1, y1, zh, fg_color, stroke_color))

    # Step 2: Render crisp Chinese text into each cleaned box
    draw = ImageDraw.Draw(img)
    for (x0, y0, x1, y1, zh, fg_color, stroke_color) in box_styles:
        box_w = x1 - x0
        box_h = y1 - y0
        font, lines, line_h, total_h = fit_text_in_box(draw, zh, font_path, box_w, box_h)
        start_y = y0 + max(2, (box_h - total_h) // 2)
        for i, ln in enumerate(lines):
            bb = draw.textbbox((0, 0), ln, font=font)
            lw = bb[2] - bb[0]
            tx = x0 + max(2, (box_w - lw) // 2)
            ty = start_y + i * line_h
            draw.text((tx, ty), ln, font=font, fill=fg_color, stroke_width=1, stroke_fill=stroke_color)

    # Step 3: Add clean bottom-right Author + Translator Watermark Bar (extends subtle footer strip so artwork is never covered!)
    wm_parts = []
    if author:
        wm_parts.append(f"原作者：{author}")
    else:
        wm_parts.append("原图归原作者所有")
    wm_parts.append(f"翻译：{translator}")
    wm_text = "  ｜  ".join(wm_parts)

    wm_font_size = max(13, min(20, int(w * 0.022)))
    wm_font = load_font(font_path, wm_font_size)
    wm_bb = draw.textbbox((0, 0), wm_text, font=wm_font)
    wm_tw = wm_bb[2] - wm_bb[0]
    wm_th = wm_bb[3] - wm_bb[1]
    bar_h = max(30, wm_th + 14)

    out_img = Image.new("RGBA", (w, h + bar_h), (18, 22, 30, 255))
    out_img.paste(img, (0, 0))
    od = ImageDraw.Draw(out_img)
    # Subtle top divider line on footer bar
    od.line([(0, h), (w, h)], fill=(56, 68, 86, 255), width=1)
    wx = max(12, w - wm_tw - 14)
    wy = h + max(4, (bar_h - wm_th) // 2 - 1)
    od.text((wx, wy), wm_text, font=wm_font, fill=(226, 234, 245, 255))

    out_img.convert("RGB").save(output_path, format="PNG", optimize=True)
    return {
        "ok": True,
        "outputPath": output_path,
        "width": w,
        "height": h + bar_h,
        "replacedBlocks": len(box_styles),
        "watermark": wm_text,
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--stage", choices=["extract", "render"], required=True)
    ap.add_argument("--input", required=True)
    ap.add_argument("--ocr-bin", default="")
    ap.add_argument("--output", default="")
    ap.add_argument("--plan-json", default="")
    args = ap.parse_args()

    if args.stage == "extract":
        res = stage_extract(args.input, args.ocr_bin)
    else:
        res = stage_render(args.input, args.output, args.plan_json)
    print(json.dumps(res, ensure_ascii=False))
    sys.exit(0 if res.get("ok") else 1)


if __name__ == "__main__":
    main()
