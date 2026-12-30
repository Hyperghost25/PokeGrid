#!/usr/bin/env python3
"""Hand-crafted 32x32 4x4 grayscale hair sprites aligned to walk_base_boy.png / walk_base_girl.png.

Generates:
  - walk_hair_spiky.png
  - walk_hair_wavy.png
  - walk_hair_bob.png
  - walk_hair_ponytail.png
"""

from __future__ import annotations

from pathlib import Path
from PIL import Image

LAYERS_DIR = Path(__file__).resolve().parent.parent / "client/public/assets/ui/v2/layers"

OUTLINE = (30, 30, 36, 255)
HI = (242, 242, 242, 255)
MID = (176, 176, 176, 255)
SHAD = (114, 114, 114, 255)
DARK = (74, 74, 74, 255)


def add_outline(img: Image.Image) -> Image.Image:
    px = img.load()
    out = img.copy()
    opx = out.load()
    for row in range(4):
        for col in range(4):
            ox, oy = col * 32, row * 32
            for y in range(32):
                for x in range(32):
                    if px[ox + x, oy + y][3] > 0:
                        continue
                    for dx, dy in ((-1, 0), (1, 0), (0, -1), (0, 1)):
                        nx, ny = x + dx, y + dy
                        if 0 <= nx < 32 and 0 <= ny < 32 and px[ox + nx, oy + ny][3] > 0:
                            opx[ox + x, oy + y] = OUTLINE
                            break
    return out


def head_spans(base: Image.Image, row: int, col: int) -> dict[int, tuple[int, int]]:
    px = base.load()
    ox, oy = col * 32, row * 32
    spans: dict[int, tuple[int, int]] = {}
    for y in range(0, 17):
        xs = [x for x in range(32) if px[ox + x, oy + y][3] > 0]
        if xs:
            spans[y] = (min(xs), max(xs))
    return spans


def pset(px, ox: int, oy: int, x: int, y: int, c: tuple[int, int, int, int]) -> None:
    if 0 <= x < 32 and 0 <= y < 32:
        px[ox + x, oy + y] = c


def paint_crown(px, ox: int, oy: int, spans: dict[int, tuple[int, int]], hy0: int, depth: int = 5) -> None:
    """Natural curved skull cap with classic anime hair shine band."""
    for y in range(hy0, hy0 + depth):
        if y not in spans:
            continue
        x0, x1 = spans[y]
        # Inset slightly at very top for organic curve
        for x in range(x0, x1 + 1):
            if y == hy0 + 1 or y == hy0 + 2:
                # Glossy highlight band broken in center
                cx = (x0 + x1) // 2
                c = HI if abs(x - cx) >= 1 and abs(x - cx) <= 4 else MID
            elif y == hy0:
                c = MID
            else:
                c = MID if (x + y) % 4 != 0 else SHAD
            pset(px, ox, oy, x, y, c)


def build_spiky(base: Image.Image) -> Image.Image:
    sheet = Image.new("RGBA", (128, 128), (0, 0, 0, 0))
    px = sheet.load()
    for row in range(4):
        for col in range(4):
            ox, oy = col * 32, row * 32
            spans = head_spans(base, row, col)
            hy0 = min(spans)
            hy1 = max(spans)
            x0, x1 = spans[hy0 + 4]
            cx = (x0 + x1) // 2
            step_bob = 1 if col in (1, 3) else 0

            paint_crown(px, ox, oy, spans, hy0, depth=5)

            # Messy anime top spikes (varied heights, not uniform blocks)
            spikes = [
                (cx - 5, hy0, 2),
                (cx - 2, hy0 - 1, 2),
                (cx + 1, hy0 - 1, 2),
                (cx + 4, hy0, 2),
            ]
            for sx, sy, w in spikes:
                for dx in range(w):
                    pset(px, ox, oy, sx + dx, sy, HI if dx == 0 else MID)
                pset(px, ox, oy, sx, sy - 1 if sy > 1 else sy, HI)

            if row == 0:
                # Asymmetrical swept bangs framing forehead + sideburn tufts
                bangs = [
                    (cx - 5, hy0 + 5), (cx - 4, hy0 + 5), (cx - 4, hy0 + 6),
                    (cx - 2, hy0 + 5), (cx - 2, hy0 + 6), (cx - 1, hy0 + 5),
                    (cx + 1, hy0 + 5), (cx + 1, hy0 + 6), (cx + 2, hy0 + 7),
                    (cx + 4, hy0 + 5), (cx + 5, hy0 + 5), (cx + 5, hy0 + 6),
                ]
                for bx, by in bangs:
                    pset(px, ox, oy, bx, by, SHAD if by >= hy0 + 6 else MID)
                # Sideburn flicks
                for y in range(hy0 + 5, hy0 + 10):
                    pset(px, ox, oy, x0, y, MID if y < hy0 + 8 else SHAD)
                    pset(px, ox, oy, x1, y, MID if y < hy0 + 8 else SHAD)
                pset(px, ox, oy, x0 - 1, hy0 + 6 + step_bob, SHAD)
                pset(px, ox, oy, x1 + 1, hy0 + 6 + step_bob, SHAD)

            elif row == 1:
                # Back view: full layered hair + jagged nape spikes
                for y in range(hy0 + 4, hy1 - 1):
                    sx0, sx1 = spans.get(y, (x0, x1))
                    for x in range(sx0 + 1, sx1):
                        c = MID if y < hy1 - 4 else SHAD
                        if y == hy0 + 6 and abs(x - cx) in (2, 3, 4):
                            c = HI
                        pset(px, ox, oy, x, y, c)
                # Tapered nape spikes
                for tx in (cx - 4, cx - 1, cx + 2, cx + 4):
                    pset(px, ox, oy, tx, hy1 - 1, SHAD)
                    pset(px, ox, oy, tx, hy1, DARK)

            elif row == 2:
                # Left-facing: front spiky bangs + back-of-head sweep
                for y in range(hy0 + 4, hy1 - 1):
                    sx0, sx1 = spans.get(y, (x0, x1))
                    for x in range(cx, sx1 + 1):
                        pset(px, ox, oy, x, y, MID if y < hy1 - 3 else SHAD)
                # Swept front bangs + back spikes
                pset(px, ox, oy, x0 - 1, hy0 + 4, MID)
                pset(px, ox, oy, x0 - 1, hy0 + 5, SHAD)
                pset(px, ox, oy, x0, hy0 + 6, SHAD)
                pset(px, ox, oy, x1 + 1, hy0 + 4 + step_bob, MID)
                pset(px, ox, oy, x1 + 1, hy0 + 8, SHAD)
                pset(px, ox, oy, x1 + 1, hy0 + 11, DARK)

            elif row == 3:
                # Right-facing mirror
                for y in range(hy0 + 4, hy1 - 1):
                    sx0, sx1 = spans.get(y, (x0, x1))
                    for x in range(sx0, cx + 1):
                        pset(px, ox, oy, x, y, MID if y < hy1 - 3 else SHAD)
                pset(px, ox, oy, x1 + 1, hy0 + 4, MID)
                pset(px, ox, oy, x1 + 1, hy0 + 5, SHAD)
                pset(px, ox, oy, x1, hy0 + 6, SHAD)
                pset(px, ox, oy, x0 - 1, hy0 + 4 + step_bob, MID)
                pset(px, ox, oy, x0 - 1, hy0 + 8, SHAD)
                pset(px, ox, oy, x0 - 1, hy0 + 11, DARK)

    return add_outline(sheet)


def build_wavy(base: Image.Image) -> Image.Image:
    sheet = Image.new("RGBA", (128, 128), (0, 0, 0, 0))
    px = sheet.load()
    for row in range(4):
        for col in range(4):
            ox, oy = col * 32, row * 32
            spans = head_spans(base, row, col)
            hy0 = min(spans)
            hy1 = max(spans)
            x0, x1 = spans[hy0 + 4]
            cx = (x0 + x1) // 2
            wave_shift = 1 if col in (1, 3) else 0

            paint_crown(px, ox, oy, spans, hy0, depth=5)

            if row == 0:
                # Soft parted curtain bangs
                for dx in range(-5, 6):
                    if abs(dx) <= 1:
                        continue  # center part showing forehead
                    by = hy0 + 5 + (1 if abs(dx) >= 3 else 0)
                    pset(px, ox, oy, cx + dx, hy0 + 4, MID)
                    pset(px, ox, oy, cx + dx, by, SHAD if abs(dx) <= 2 else MID)
                # Flowing S-wave locks framing cheeks down to shoulders
                for i, y in enumerate(range(hy0 + 5, min(23, hy1 + 6))):
                    sway = (1 if (i + wave_shift) % 4 < 2 else 0)
                    lx = x0 - sway
                    rx = x1 + sway
                    c = HI if i in (2, 3) else MID if i < 9 else SHAD
                    pset(px, ox, oy, lx, y, c)
                    pset(px, ox, oy, lx + 1, y, SHAD)
                    pset(px, ox, oy, rx, y, c)
                    pset(px, ox, oy, rx - 1, y, SHAD)

            elif row == 1:
                # Lush cascading back hair with wave highlights
                for i, y in enumerate(range(hy0 + 4, min(24, hy1 + 7))):
                    sx0, sx1 = spans.get(min(y, hy1 - 2), (x0, x1))
                    sway = 1 if (i + wave_shift) % 4 < 2 else 0
                    for x in range(sx0 + 1 - sway, sx1 + sway):
                        c = HI if i in (2, 3, 7) and abs(x - cx) <= 3 else MID if i < 10 else SHAD
                        pset(px, ox, oy, x, y, c)

            elif row == 2:
                # Left-facing long flowing back cascade + soft front bang
                pset(px, ox, oy, x0 - 1, hy0 + 4, MID)
                pset(px, ox, oy, x0 - 1, hy0 + 5, SHAD)
                for i, y in enumerate(range(hy0 + 4, min(23, hy1 + 6))):
                    sway = 1 if (i + wave_shift) % 4 < 2 else 0
                    for x in range(cx + 1, x1 + 2 + sway):
                        c = HI if i in (2, 6) and x == cx + 2 else MID if i < 10 else SHAD
                        pset(px, ox, oy, x, y, c)

            elif row == 3:
                # Right-facing mirror
                pset(px, ox, oy, x1 + 1, hy0 + 4, MID)
                pset(px, ox, oy, x1 + 1, hy0 + 5, SHAD)
                for i, y in enumerate(range(hy0 + 4, min(23, hy1 + 6))):
                    sway = 1 if (i + wave_shift) % 4 < 2 else 0
                    for x in range(x0 - 1 - sway, cx):
                        c = HI if i in (2, 6) and x == cx - 2 else MID if i < 10 else SHAD
                        pset(px, ox, oy, x, y, c)

    return add_outline(sheet)


def build_bob(base: Image.Image) -> Image.Image:
    sheet = Image.new("RGBA", (128, 128), (0, 0, 0, 0))
    px = sheet.load()
    for row in range(4):
        for col in range(4):
            ox, oy = col * 32, row * 32
            spans = head_spans(base, row, col)
            hy0 = min(spans)
            hy1 = max(spans)
            x0, x1 = spans[hy0 + 4]
            cx = (x0 + x1) // 2

            paint_crown(px, ox, oy, spans, hy0, depth=5)

            if row == 0:
                # Lush side-swept bangs across forehead
                for dx in range(-5, 6):
                    depth = 3 if dx in (-1, 0, 1, 2) else 2
                    if dx == -3:
                        depth = 1
                    for dy in range(depth):
                        pset(px, ox, oy, cx + dx, hy0 + 4 + dy, MID if dy < depth - 1 else SHAD)
                # Rounded chin-length bob hugging cheeks
                for y in range(hy0 + 5, hy1):
                    tuck = 1 if y >= hy1 - 2 else 0
                    pset(px, ox, oy, x0 + tuck, y, MID if y < hy1 - 3 else SHAD)
                    pset(px, ox, oy, x0 + tuck + 1, y, SHAD)
                    pset(px, ox, oy, x1 - tuck, y, MID if y < hy1 - 3 else SHAD)
                    pset(px, ox, oy, x1 - tuck - 1, y, SHAD)

            elif row == 1:
                # Rounded tapered bob at nape
                for y in range(hy0 + 4, hy1):
                    sx0, sx1 = spans.get(y, (x0, x1))
                    tuck = 1 if y >= hy1 - 2 else 0
                    for x in range(sx0 + 1 + tuck, sx1 - tuck):
                        c = HI if y == hy0 + 6 and abs(x - cx) <= 3 else MID if y < hy1 - 3 else SHAD
                        pset(px, ox, oy, x, y, c)

            elif row == 2:
                # Left-facing sleek bob tucked behind ear
                pset(px, ox, oy, x0 - 1, hy0 + 4, MID)
                pset(px, ox, oy, x0, hy0 + 5, SHAD)
                for y in range(hy0 + 4, hy1):
                    tuck = 1 if y >= hy1 - 2 else 0
                    for x in range(cx + 1, x1 + 1 - tuck):
                        pset(px, ox, oy, x, y, MID if y < hy1 - 3 else SHAD)

            elif row == 3:
                # Right-facing mirror
                pset(px, ox, oy, x1 + 1, hy0 + 4, MID)
                pset(px, ox, oy, x1, hy0 + 5, SHAD)
                for y in range(hy0 + 4, hy1):
                    tuck = 1 if y >= hy1 - 2 else 0
                    for x in range(x0 + tuck, cx):
                        pset(px, ox, oy, x, y, MID if y < hy1 - 3 else SHAD)

    return add_outline(sheet)


def build_ponytail(base: Image.Image) -> Image.Image:
    sheet = Image.new("RGBA", (128, 128), (0, 0, 0, 0))
    px = sheet.load()
    for row in range(4):
        for col in range(4):
            ox, oy = col * 32, row * 32
            spans = head_spans(base, row, col)
            hy0 = min(spans)
            hy1 = max(spans)
            x0, x1 = spans[hy0 + 4]
            cx = (x0 + x1) // 2
            swing = 1 if col == 1 else -1 if col == 3 else 0

            paint_crown(px, ox, oy, spans, hy0, depth=5)

            if row == 0:
                # Sleek pulled-back bangs + wispy face-framing strands
                for dx in (-4, -3, -1, 1, 3, 4):
                    pset(px, ox, oy, cx + dx, hy0 + 5, SHAD)
                pset(px, ox, oy, x0, hy0 + 6, SHAD)
                pset(px, ox, oy, x1, hy0 + 6, SHAD)
                # Peek of high ponytail bow on top
                pset(px, ox, oy, cx - 1, hy0 - 1, DARK)
                pset(px, ox, oy, cx, hy0 - 1, HI)
                pset(px, ox, oy, cx + 1, hy0 - 1, DARK)

            elif row == 1:
                # Pulled-up back hair + scrunchie + swinging ponytail tail
                for y in range(hy0 + 4, hy1 - 2):
                    sx0, sx1 = spans.get(y, (x0, x1))
                    for x in range(sx0 + 1, sx1):
                        pset(px, ox, oy, x, y, MID if y < hy1 - 4 else SHAD)
                # Hairband
                band_y = hy0 + 6
                for dx in (-1, 0, 1):
                    pset(px, ox, oy, cx + dx, band_y, DARK)
                # Flowing tail swinging left/right on walk steps
                for i, y in enumerate(range(band_y + 1, hy1 + 4)):
                    tx = cx + (swing if i >= 2 else 0)
                    w = 2 if i < 4 else 1
                    for dx in range(-w, w + 1):
                        c = HI if dx == 0 and i < 3 else MID if i < 5 else SHAD
                        pset(px, ox, oy, tx + dx, y, c)

            elif row == 2:
                # Left-facing: hairband + bouncing high ponytail behind head
                pset(px, ox, oy, x0, hy0 + 5, SHAD)
                for y in range(hy0 + 4, hy1 - 2):
                    for x in range(cx + 1, x1):
                        pset(px, ox, oy, x, y, MID)
                band_x = x1 + 1
                band_y = hy0 + 5
                pset(px, ox, oy, band_x, band_y, DARK)
                pset(px, ox, oy, band_x, band_y + 1, DARK)
                for i, y in enumerate(range(band_y, hy1 + 3)):
                    arc = 1 if i in (1, 2, 3, 4) else 0
                    tail_x = band_x + 1 + arc + (1 if swing != 0 and i >= 3 else 0)
                    w = 2 if 1 <= i <= 5 else 1
                    for dx in range(w):
                        pset(px, ox, oy, tail_x + dx, y, HI if (dx == 0 and i < 4) else MID if i < 6 else SHAD)

            elif row == 3:
                # Right-facing mirror
                pset(px, ox, oy, x1, hy0 + 5, SHAD)
                for y in range(hy0 + 4, hy1 - 2):
                    for x in range(x0 + 1, cx):
                        pset(px, ox, oy, x, y, MID)
                band_x = x0 - 1
                band_y = hy0 + 5
                pset(px, ox, oy, band_x, band_y, DARK)
                pset(px, ox, oy, band_x, band_y + 1, DARK)
                for i, y in enumerate(range(band_y, hy1 + 3)):
                    arc = 1 if i in (1, 2, 3, 4) else 0
                    tail_x = band_x - 1 - arc - (1 if swing != 0 and i >= 3 else 0)
                    w = 2 if 1 <= i <= 5 else 1
                    for dx in range(w):
                        pset(px, ox, oy, tail_x - dx, y, HI if (dx == 0 and i < 4) else MID if i < 6 else SHAD)

    return add_outline(sheet)


def main() -> None:
    base = Image.open(LAYERS_DIR / "walk_base_boy.png").convert("RGBA")
    build_spiky(base).save(LAYERS_DIR / "walk_hair_spiky.png", "PNG")
    build_wavy(base).save(LAYERS_DIR / "walk_hair_wavy.png", "PNG")
    build_bob(base).save(LAYERS_DIR / "walk_hair_bob.png", "PNG")
    build_ponytail(base).save(LAYERS_DIR / "walk_hair_ponytail.png", "PNG")
    print("Generated crafted hair sheets in", LAYERS_DIR)


if __name__ == "__main__":
    main()
