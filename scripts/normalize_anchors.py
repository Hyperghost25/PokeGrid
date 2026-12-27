#!/usr/bin/env python3
"""
Step 1e Anchor Normalizer & Metadata Generator for PokeGrid Character Customization.

Normalizes raw generated anchor sprites (flat #FF00FF magenta background -> alpha)
to a shared 160x224 canvas with aligned headCenter, headRadius, and feetBaseline,
and writes `client/public/assets/ui/v2/anchors_meta.json`.
"""
import json
import os
import sys
import numpy as np
from PIL import Image

TARGET_W = 160
TARGET_H = 224
TARGET_HEAD_CENTER = (80, 48)
TARGET_HEAD_RADIUS = 17
TARGET_FEET_BASELINE = 212

OUT_DIR = "/home/hyperghost/PokeGrid/client/public/assets/ui/v2/anchors"
META_PATH = "/home/hyperghost/PokeGrid/client/public/assets/ui/v2/anchors_meta.json"


def chroma_key_magenta(im: Image.Image) -> Image.Image:
    arr = np.array(im.convert("RGBA"))
    r, g, b = arr[:, :, 0].astype(int), arr[:, :, 1].astype(int), arr[:, :, 2].astype(int)
    is_bg = (r > 165) & (b > 165) & (g < 115) & ((r + b - 2 * g) > 160)
    arr[is_bg] = [0, 0, 0, 0]
    fringe = (~is_bg) & (r > 120) & (b > 120) & (g < 95) & ((r + b - 2 * g) > 110)
    arr[fringe] = [0, 0, 0, 0]
    return Image.fromarray(arr, "RGBA")


def normalize_anchor(
    src_path: str,
    out_name: str,
    accent_hue_band: str = "crimson",
    default_hat: str = "none",
) -> dict:
    raw = chroma_key_magenta(Image.open(src_path))
    bbox = raw.getbbox()
    if not bbox:
        raise ValueError(f"Empty image after chroma key: {src_path}")
    cropped = raw.crop(bbox)

    # Scale full body to fit comfortably between head top (~30) and feetBaseline (212)
    target_body_h = TARGET_FEET_BASELINE - (TARGET_HEAD_CENTER[1] - TARGET_HEAD_RADIUS)
    scale = min((TARGET_W - 24) / cropped.width, target_body_h / cropped.height)
    nw = max(1, round(cropped.width * scale))
    nh = max(1, round(cropped.height * scale))
    resized = cropped.resize((nw, nh), Image.NEAREST)

    canvas = Image.new("RGBA", (TARGET_W, TARGET_H), (0, 0, 0, 0))
    px = (TARGET_W - nw) // 2
    py = TARGET_FEET_BASELINE - nh
    canvas.alpha_composite(resized, (px, py))

    os.makedirs(OUT_DIR, exist_ok=True)
    out_path = os.path.join(OUT_DIR, f"{out_name}.png")
    canvas.save(out_path)
    return {
        "file": f"/assets/ui/v2/anchors/{out_name}.png",
        "canvas": [TARGET_W, TARGET_H],
        "headCenter": list(TARGET_HEAD_CENTER),
        "headRadius": TARGET_HEAD_RADIUS,
        "feetBaseline": TARGET_FEET_BASELINE,
        "accent": accent_hue_band,
        "defaultHat": default_hat,
    }


def main():
    if len(sys.argv) < 3:
        print("Usage: normalize_anchors.py <src_image> <anchor_id> [accent] [default_hat]")
        sys.exit(1)
    src = sys.argv[1]
    aid = sys.argv[2]
    accent = sys.argv[3] if len(sys.argv) > 3 else "crimson"
    dhat = sys.argv[4] if len(sys.argv) > 4 else "none"

    meta = {}
    if os.path.exists(META_PATH):
        with open(META_PATH, "r", encoding="utf-8") as f:
            meta = json.load(f)

    meta[aid] = normalize_anchor(src, aid, accent, dhat)
    with open(META_PATH, "w", encoding="utf-8") as f:
        json.dump(meta, f, indent=2)
    print(f"Normalized {aid} -> {meta[aid]['file']}")


if __name__ == "__main__":
    main()
