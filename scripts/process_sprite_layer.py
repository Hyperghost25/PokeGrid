#!/usr/bin/env python3
"""Process AI-generated 4x4 walk sprite sheets or card portraits into crisp RGBA PNGs.

Usage:
  python3 scripts/process_sprite_layer.py <input> <output.png> [--type walk|card] [--grayscale]
"""

from __future__ import annotations

import argparse
from collections import deque
from pathlib import Path
from PIL import Image


def is_magenta_bg(r: int, g: int, b: int, tol: int = 85) -> bool:
    """Detect #FF00FF magenta background including JPEG compression ringing and light-magenta watermarks."""
    if r >= 255 - tol and b >= 255 - tol and g <= tol + 35 and (r - g) >= 90 and (b - g) >= 90:
        return True
    # Light-pink Gemini corner watermark over #FF00FF
    if r >= 220 and b >= 220 and 120 <= g <= 230 and (r - g) >= 20 and (b - g) >= 20:
        return True
    return False


def remove_magenta_background(img: Image.Image) -> Image.Image:
    rgba = img.convert("RGBA")
    w, h = rgba.size
    px = rgba.load()
    visited = bytearray(w * h)
    q: deque[tuple[int, int]] = deque()

    # Seed flood fill from all border pixels that look magenta
    for x in range(w):
        for y in (0, h - 1):
            r, g, b, _ = px[x, y]
            if is_magenta_bg(r, g, b):
                visited[y * w + x] = 1
                q.append((x, y))
    for y in range(h):
        for x in (0, w - 1):
            if not visited[y * w + x]:
                r, g, b, _ = px[x, y]
                if is_magenta_bg(r, g, b):
                    visited[y * w + x] = 1
                    q.append((x, y))

    while q:
        cx, cy = q.popleft()
        px[cx, cy] = (0, 0, 0, 0)
        for nx, ny in ((cx - 1, cy), (cx + 1, cy), (cx, cy - 1), (cx, cy + 1)):
            if 0 <= nx < w and 0 <= ny < h:
                idx = ny * w + nx
                if not visited[idx]:
                    r, g, b, _ = px[nx, ny]
                    if is_magenta_bg(r, g, b):
                        visited[idx] = 1
                        q.append((nx, ny))

    # Clean 1px magenta-tinted fringe adjacent to transparent pixels
    for y in range(h):
        for x in range(w):
            r, g, b, a = px[x, y]
            if a == 0:
                continue
            if r > g + 45 and b > g + 45 and g < 140:
                # Check if adjacent to transparent pixel
                adj_trans = any(
                    0 <= nx < w and 0 <= ny < h and px[nx, ny][3] == 0
                    for nx, ny in ((x - 1, y), (x + 1, y), (x, y - 1), (x, y + 1))
                )
                if adj_trans:
                    px[x, y] = (0, 0, 0, 0)

    return rgba


def to_grayscale_preserving_alpha(img: Image.Image) -> Image.Image:
    rgba = img.convert("RGBA")
    px = rgba.load()
    w, h = rgba.size
    for y in range(h):
        for x in range(w):
            r, g, b, a = px[x, y]
            if a == 0:
                continue
            lum = int(round(0.299 * r + 0.587 * g + 0.114 * b))
            px[x, y] = (lum, lum, lum, a)
    return rgba


def process_walk_sheet(src: Image.Image, frame_size: int = 32, grayscale: bool = False) -> Image.Image:
    cleaned = remove_magenta_background(src)
    w, h = cleaned.size
    cw, ch = w / 4.0, h / 4.0

    # Measure max sprite content height across all 16 cells so scale is uniform
    cells: list[tuple[int, int, Image.Image, tuple[int, int, int, int] | None]] = []
    max_span = 1
    for row in range(4):
        for col in range(4):
            x0 = int(round(col * cw))
            y0 = int(round(row * ch))
            x1 = int(round((col + 1) * cw))
            y1 = int(round((row + 1) * ch))
            cell = cleaned.crop((x0, y0, x1, y1))
            bbox = cell.getbbox()
            if bbox:
                bw = bbox[2] - bbox[0]
                bh = bbox[3] - bbox[1]
                max_span = max(max_span, bw, bh)
            cells.append((row, col, cell, bbox))

    target_inner = frame_size - 2  # leave 1px breathing room
    scale = target_inner / float(max_span)

    out = Image.new("RGBA", (frame_size * 4, frame_size * 4), (0, 0, 0, 0))
    for row, col, cell, bbox in cells:
        if not bbox:
            continue
        cropped = cell.crop(bbox)
        nw = max(1, int(round(cropped.width * scale)))
        nh = max(1, int(round(cropped.height * scale)))
        resized = cropped.resize((nw, nh), Image.Resampling.NEAREST)
        # Binarize alpha for crisp pixel edges
        rpx = resized.load()
        for yy in range(nh):
            for xx in range(nw):
                r, g, b, a = rpx[xx, yy]
                rpx[xx, yy] = (r, g, b, 255) if a >= 128 else (0, 0, 0, 0)

        dx = col * frame_size + (frame_size - nw) // 2
        dy = row * frame_size + (frame_size - 1 - nh)
        out.paste(resized, (dx, dy), resized)

    if grayscale:
        out = to_grayscale_preserving_alpha(out)
    return out


def process_walk_overlay(src: Image.Image, frame_size: int = 32, grayscale: bool = False) -> Image.Image:
    """Resize a 1024x1024 (or 4x4) overlay using the exact mannequin coordinate mapping."""
    cleaned = remove_magenta_background(src)
    w, h = cleaned.size
    cw, ch = w / 4.0, h / 4.0
    # Mannequin reference: 200px tall in 256px cell -> 30px tall in 32px frame, bottom at y=239 -> y=31
    scale = (frame_size - 2) / (ch * (200.0 / 256.0))
    ref_bottom_frac = 239.0 / 256.0

    out = Image.new("RGBA", (frame_size * 4, frame_size * 4), (0, 0, 0, 0))
    for row in range(4):
        for col in range(4):
            x0 = int(round(col * cw))
            y0 = int(round(row * ch))
            x1 = int(round((col + 1) * cw))
            y1 = int(round((row + 1) * ch))
            cell = cleaned.crop((x0, y0, x1, y1))
            bbox = cell.getbbox()
            if not bbox:
                continue
            cropped = cell.crop(bbox)
            nw = max(1, int(round(cropped.width * scale)))
            nh = max(1, int(round(cropped.height * scale)))
            resized = cropped.resize((nw, nh), Image.Resampling.NEAREST)
            rpx = resized.load()
            for yy in range(nh):
                for xx in range(nw):
                    r, g, b, a = rpx[xx, yy]
                    rpx[xx, yy] = (r, g, b, 255) if a >= 128 else (0, 0, 0, 0)

            cell_cx = (bbox[0] + bbox[2]) / 2.0 - cw / 2.0
            cell_bottom_dy = bbox[3] - ch * ref_bottom_frac
            dx = col * frame_size + int(round(frame_size / 2.0 + cell_cx * scale - nw / 2.0))
            dy = row * frame_size + int(round((frame_size - 1) + cell_bottom_dy * scale - nh))
            out.paste(resized, (dx, dy), resized)

    if grayscale:
        out = to_grayscale_preserving_alpha(out)
    return out


def process_card_portrait(src: Image.Image, out_w: int = 160, out_h: int = 224, grayscale: bool = False) -> Image.Image:
    cleaned = remove_magenta_background(src)
    bbox = cleaned.getbbox()
    out = Image.new("RGBA", (out_w, out_h), (0, 0, 0, 0))
    if bbox:
        cropped = cleaned.crop(bbox)
        scale = min((out_w - 16) / cropped.width, (out_h - 16) / cropped.height)
        nw = max(1, int(round(cropped.width * scale)))
        nh = max(1, int(round(cropped.height * scale)))
        resized = cropped.resize((nw, nh), Image.Resampling.NEAREST)
        dx = (out_w - nw) // 2
        dy = out_h - 8 - nh
        out.paste(resized, (dx, dy), resized)
    if grayscale:
        out = to_grayscale_preserving_alpha(out)
    return out


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("input", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--type", choices=("walk", "overlay", "card"), default="walk")
    parser.add_argument("--grayscale", action="store_true")
    args = parser.parse_args()

    src = Image.open(args.input)
    if args.type == "walk":
        res = process_walk_sheet(src, frame_size=32, grayscale=args.grayscale)
    elif args.type == "overlay":
        res = process_walk_overlay(src, frame_size=32, grayscale=args.grayscale)
    else:
        res = process_card_portrait(src, grayscale=args.grayscale)

    args.output.parent.mkdir(parents=True, exist_ok=True)
    res.save(args.output, "PNG")
    print(f"Saved {args.output} ({res.size[0]}x{res.size[1]} {res.mode})")


if __name__ == "__main__":
    main()
