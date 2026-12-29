#!/usr/bin/env python3
"""
X/Twitter MP4 -> <6MB GIF Worker (Keep Background or Auto-Key Transparent Background)
Used by Sandboxed QQ Bot (`qq-bot/modules/mod_x_media.js`) on Mac mini.
"""

import argparse
import collections
import glob
import json
import os
import shutil
import subprocess
import sys
import tempfile

import numpy as np
from PIL import Image


def probe_video(ffmpeg_bin, input_path):
    """Lightweight probe using ffmpeg stderr (no ffprobe binary required)."""
    p = subprocess.run(
        [ffmpeg_bin, "-hide_banner", "-i", input_path],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    info = p.stderr or ""
    width, height, fps, duration = 640, 640, 20.0, 3.0
    import re
    m_dim = re.search(r"Stream #0:\d+.*?Video:.*?,\s*(\d{2,4})x(\d{2,4})", info)
    if m_dim:
        width, height = int(m_dim.group(1)), int(m_dim.group(2))
    m_fps = re.search(r"(\d+(?:\.\d+)?)\s*fps", info)
    if m_fps:
        fps = min(30.0, max(5.0, float(m_fps.group(1))))
    m_dur = re.search(r"Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)", info)
    if m_dur:
        duration = int(m_dur.group(1)) * 3600 + int(m_dur.group(2)) * 60 + float(m_dur.group(3))
    return width, height, fps, duration


def convert_keep_bg(ffmpeg_bin, input_path, output_path, max_bytes):
    orig_w, orig_h, orig_fps, duration = probe_video(ffmpeg_bin, input_path)
    max_dim = max(orig_w, orig_h)

    if duration <= 4.5:
        ladder = [
            (min(max_dim, 720), min(orig_fps, 20), 256),
            (min(max_dim, 600), min(orig_fps, 18), 224),
            (min(max_dim, 512), min(orig_fps, 15), 192),
            (min(max_dim, 420), min(orig_fps, 12), 144),
            (min(max_dim, 320), min(orig_fps, 10), 96),
        ]
    else:
        ladder = [
            (min(max_dim, 540), min(orig_fps, 15), 224),
            (min(max_dim, 460), min(orig_fps, 12), 192),
            (min(max_dim, 380), min(orig_fps, 10), 144),
            (min(max_dim, 300), min(orig_fps, 8), 96),
            (min(max_dim, 240), min(orig_fps, 6), 64),
        ]

    tmp_dir = tempfile.mkdtemp(prefix="qqgif_keep_")
    try:
        palette_path = os.path.join(tmp_dir, "palette.png")
        last_size = 0
        for target_w, target_fps, max_colors in ladder:
            vf_scale = f"fps={target_fps:.2f},scale='min({target_w},iw)':-2:flags=lanczos"
            r1 = subprocess.run(
                [
                    ffmpeg_bin, "-y", "-hide_banner", "-loglevel", "error",
                    "-i", input_path,
                    "-vf", f"{vf_scale},palettegen=max_colors={max_colors}:stats_mode=diff",
                    palette_path,
                ],
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
            )
            if r1.returncode != 0:
                continue
            r2 = subprocess.run(
                [
                    ffmpeg_bin, "-y", "-hide_banner", "-loglevel", "error",
                    "-i", input_path, "-i", palette_path,
                    "-lavfi", f"{vf_scale}[x];[x][1:v]paletteuse=dither=sierra2_4a:diff_mode=rectangle",
                    "-loop", "0",
                    output_path,
                ],
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
            )
            if r2.returncode != 0 or not os.path.exists(output_path):
                continue
            last_size = os.path.getsize(output_path)
            if last_size <= max_bytes:
                with Image.open(output_path) as im:
                    out_w, out_h = im.size
                    n_frames = getattr(im, "n_frames", 1)
                return {
                    "ok": True,
                    "sizeBytes": last_size,
                    "sizeMB": round(last_size / (1024 * 1024), 2),
                    "width": out_w,
                    "height": out_h,
                    "frames": n_frames,
                    "fps": round(target_fps, 1),
                    "transparent": False,
                }
        return {
            "ok": False,
            "error": f"视频过长，压到最低规格仍有 {last_size / (1024 * 1024):.2f} MB，超过 6MB 上限",
            "sizeBytes": last_size,
        }
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)


def key_out_frame(rgb_arr, bg_rgb, outer_tol=30.0, hole_tol=18.0, fringe_tol=52.0):
    """Border flood-fill + enclosed hole removal + 1px anti-fringe transparency keying."""
    h, w, _ = rgb_arr.shape
    diff = rgb_arr.astype(np.float32) - bg_rgb.astype(np.float32)
    dist = np.sqrt(np.sum(diff * diff, axis=2))

    bg_mask = np.zeros((h, w), dtype=bool)
    visited = np.zeros((h, w), dtype=bool)
    q = collections.deque()

    # Seed all 4 borders where close to detected background color
    for x in range(w):
        if dist[0, x] <= outer_tol:
            visited[0, x] = True
            bg_mask[0, x] = True
            q.append((0, x))
        if dist[h - 1, x] <= outer_tol and not visited[h - 1, x]:
            visited[h - 1, x] = True
            bg_mask[h - 1, x] = True
            q.append((h - 1, x))
    for y in range(h):
        if dist[y, 0] <= outer_tol and not visited[y, 0]:
            visited[y, 0] = True
            bg_mask[y, 0] = True
            q.append((y, 0))
        if dist[y, w - 1] <= outer_tol and not visited[y, w - 1]:
            visited[y, w - 1] = True
            bg_mask[y, w - 1] = True
            q.append((y, w - 1))

    # 4-connected BFS flood-fill from borders
    while q:
        cy, cx = q.popleft()
        if cy > 0 and not visited[cy - 1, cx] and dist[cy - 1, cx] <= outer_tol:
            visited[cy - 1, cx] = True
            bg_mask[cy - 1, cx] = True
            q.append((cy - 1, cx))
        if cy + 1 < h and not visited[cy + 1, cx] and dist[cy + 1, cx] <= outer_tol:
            visited[cy + 1, cx] = True
            bg_mask[cy + 1, cx] = True
            q.append((cy + 1, cx))
        if cx > 0 and not visited[cy, cx - 1] and dist[cy, cx - 1] <= outer_tol:
            visited[cy, cx - 1] = True
            bg_mask[cy, cx - 1] = True
            q.append((cy, cx - 1))
        if cx + 1 < w and not visited[cy, cx + 1] and dist[cy, cx + 1] <= outer_tol:
            visited[cy, cx + 1] = True
            bg_mask[cy, cx + 1] = True
            q.append((cy, cx + 1))

    # Also knock out tight enclosed background holes (e.g. between arm and torso)
    bg_mask |= (dist <= hole_tol)

    # 1px anti-fringe cleanup along transparency boundary
    padded = np.pad(bg_mask, 1, mode="constant", constant_values=False)
    adj_bg = (
        padded[:-2, 1:-1] | padded[2:, 1:-1] |
        padded[1:-1, :-2] | padded[1:-1, 2:]
    )
    fringe = (~bg_mask) & adj_bg & (dist <= fringe_tol)
    bg_mask |= fringe

    rgba = np.empty((h, w, 4), dtype=np.uint8)
    rgba[:, :, :3] = rgb_arr
    rgba[:, :, 3] = np.where(bg_mask, 0, 255).astype(np.uint8)
    return rgba


def encode_transparent_gif(rgba_frames, durations_ms, output_path, n_colors=255):
    """Build shared 255-color palette + index 255 transparency with disposal=2."""
    # Sample pixels across keyframes for a rich global palette
    samples = []
    step = max(1, len(rgba_frames) // 8)
    for arr in rgba_frames[::step]:
        fg = arr[arr[:, :, 3] > 128][:, :3]
        if len(fg) > 0:
            if len(fg) > 8000:
                idx = np.linspace(0, len(fg) - 1, 8000, dtype=int)
                fg = fg[idx]
            samples.append(fg)

    if samples:
        all_fg = np.vstack(samples)
        side = int(np.ceil(np.sqrt(len(all_fg))))
        pad_n = side * side - len(all_fg)
        if pad_n > 0:
            all_fg = np.vstack([all_fg, np.repeat(all_fg[:1], pad_n, axis=0)])
        sample_img = Image.fromarray(all_fg.reshape((side, side, 3)), mode="RGB")
        pal_img = sample_img.quantize(colors=min(255, n_colors), method=Image.Quantize.FASTOCTREE, dither=Image.Dither.NONE)
    else:
        pal_img = Image.new("P", (1, 1))

    palette = pal_img.getpalette()[: 255 * 3]
    if len(palette) < 255 * 3:
        palette.extend([0] * (255 * 3 - len(palette)))
    # Reserve slot 255 for transparent
    palette.extend([0, 255, 0])
    pal_ref = Image.new("P", (1, 1))
    pal_ref.putpalette(palette)

    pil_frames = []
    for arr in rgba_frames:
        rgb_img = Image.fromarray(arr[:, :, :3], mode="RGB")
        q_img = rgb_img.quantize(palette=pal_ref, dither=Image.Dither.FLOYDSTEINBERG)
        q_arr = np.array(q_img, dtype=np.uint8)
        q_arr[arr[:, :, 3] < 128] = 255
        p_frame = Image.fromarray(q_arr, mode="P")
        p_frame.putpalette(palette)
        pil_frames.append(p_frame)

    pil_frames[0].save(
        output_path,
        save_all=True,
        append_images=pil_frames[1:],
        duration=durations_ms,
        loop=0,
        disposal=2,
        transparency=255,
        optimize=True,
    )


def convert_transparent_bg(ffmpeg_bin, input_path, output_path, max_bytes):
    orig_w, orig_h, orig_fps, duration = probe_video(ffmpeg_bin, input_path)
    max_dim = max(orig_w, orig_h)

    if duration <= 4.5:
        ladder = [
            (min(max_dim, 720), min(orig_fps, 20), 255),
            (min(max_dim, 600), min(orig_fps, 16), 220),
            (min(max_dim, 480), min(orig_fps, 14), 180),
            (min(max_dim, 380), min(orig_fps, 12), 140),
            (min(max_dim, 300), min(orig_fps, 10), 100),
        ]
    else:
        ladder = [
            (min(max_dim, 500), min(orig_fps, 14), 220),
            (min(max_dim, 420), min(orig_fps, 12), 180),
            (min(max_dim, 340), min(orig_fps, 10), 140),
            (min(max_dim, 260), min(orig_fps, 8), 96),
        ]

    last_size = 0
    for target_w, target_fps, n_colors in ladder:
        tmp_dir = tempfile.mkdtemp(prefix="qqgif_trans_")
        try:
            vf = f"fps={target_fps:.2f},scale='min({target_w},iw)':-2:flags=lanczos"
            r = subprocess.run(
                [
                    ffmpeg_bin, "-y", "-hide_banner", "-loglevel", "error",
                    "-i", input_path,
                    "-vf", vf,
                    os.path.join(tmp_dir, "f_%05d.png"),
                ],
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
            )
            if r.returncode != 0:
                continue
            frame_paths = sorted(glob.glob(os.path.join(tmp_dir, "f_*.png")))
            if not frame_paths:
                continue

            # Detect dominant corner background color from first frame
            first_rgb = np.array(Image.open(frame_paths[0]).convert("RGB"), dtype=np.uint8)
            fh, fw, _ = first_rgb.shape
            patch = max(2, min(8, fh // 20, fw // 20))
            corners = np.vstack([
                first_rgb[:patch, :patch].reshape(-1, 3),
                first_rgb[:patch, -patch:].reshape(-1, 3),
                first_rgb[-patch:, :patch].reshape(-1, 3),
                first_rgb[-patch:, -patch:].reshape(-1, 3),
            ])
            bg_rgb = np.median(corners, axis=0)

            base_ms = max(20, int(round(1000.0 / target_fps)))
            rgba_frames = []
            durations = []
            prev_rgb = None
            for fp in frame_paths:
                rgb = np.array(Image.open(fp).convert("RGB"), dtype=np.uint8)
                if prev_rgb is not None and np.mean(np.abs(rgb.astype(np.int16) - prev_rgb.astype(np.int16))) < 1.2:
                    durations[-1] += base_ms
                    continue
                prev_rgb = rgb
                rgba_frames.append(key_out_frame(rgb, bg_rgb))
                durations.append(base_ms)

            encode_transparent_gif(rgba_frames, durations, output_path, n_colors=n_colors)
            last_size = os.path.getsize(output_path)
            if last_size <= max_bytes:
                return {
                    "ok": True,
                    "sizeBytes": last_size,
                    "sizeMB": round(last_size / (1024 * 1024), 2),
                    "width": fw,
                    "height": fh,
                    "frames": len(rgba_frames),
                    "fps": round(target_fps, 1),
                    "transparent": True,
                    "bgColor": [int(round(c)) for c in bg_rgb],
                }
        finally:
            shutil.rmtree(tmp_dir, ignore_errors=True)

    return {
        "ok": False,
        "error": f"透明底 GIF 压到最低规格仍有 {last_size / (1024 * 1024):.2f} MB，超过 6MB 上限",
        "sizeBytes": last_size,
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--input", required=True)
    ap.add_argument("--output", required=True)
    ap.add_argument("--mode", choices=["keep", "transparent"], default="keep")
    ap.add_argument("--max-mb", type=float, default=5.85)
    ap.add_argument("--ffmpeg", default="/Users/jtomball/.local/bin/ffmpeg")
    args = ap.parse_args()

    max_bytes = int(args.max_mb * 1024 * 1024)
    if args.mode == "transparent":
        res = convert_transparent_bg(args.ffmpeg, args.input, args.output, max_bytes)
    else:
        res = convert_keep_bg(args.ffmpeg, args.input, args.output, max_bytes)
    print(json.dumps(res, ensure_ascii=False))
    sys.exit(0 if res.get("ok") else 1)


if __name__ == "__main__":
    main()
