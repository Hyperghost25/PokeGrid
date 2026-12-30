#!/usr/bin/env python3
"""Generate aligned 4x4 (128x128 RGBA) grayscale Top, Hair, and Misc sprite sheets
against walk_base_boy.png so every wearable layer fits cleanly across all 16 frames.
"""

from __future__ import annotations

from pathlib import Path
from PIL import Image

LAYERS_DIR = Path(__file__).resolve().parent.parent / "client/public/assets/ui/v2/layers"
OUTLINE = (30, 30, 36, 255)
HI = (238, 238, 238, 255)
MID = (165, 165, 165, 255)
SHAD = (105, 105, 105, 255)
DARK = (65, 65, 65, 255)


def add_outline(img: Image.Image) -> Image.Image:
    px = img.load()
    w, h = img.size
    out = img.copy()
    opx = out.load()
    for row in range(4):
        for col in range(4):
            ox, oy = col * 32, row * 32
            for y in range(32):
                for x in range(32):
                    if px[ox + x, oy + y][3] > 0:
                        continue
                    has_neighbor = any(
                        0 <= x + dx < 32
                        and 0 <= y + dy < 32
                        and px[ox + x + dx, oy + y + dy][3] > 0
                        for dx, dy in ((-1, 0), (1, 0), (0, -1), (0, 1))
                    )
                    if has_neighbor:
                        opx[ox + x, oy + y] = OUTLINE
    return out


def extract_torso_mask(base: Image.Image, row: int, col: int) -> set[tuple[int, int]]:
    px = base.load()
    ox, oy = col * 32, row * 32
    pts: set[tuple[int, int]] = set()
    for y in range(16, 25):
        for x in range(7, 25):
            r, g, b, a = px[ox + x, oy + y]
            if a == 0:
                continue
            # White/light-gray undershirt pixels on mannequin
            if r > 180 and g > 180 and b > 180 and abs(r - b) < 25:
                pts.add((x, y))
    return pts


def extract_head_bounds(base: Image.Image, row: int, col: int) -> tuple[int, int, int, int]:
    px = base.load()
    ox, oy = col * 32, row * 32
    xs = [x for y in range(0, 16) for x in range(32) if px[ox + x, oy + y][3] > 0]
    ys = [y for y in range(0, 16) for x in range(32) if px[ox + x, oy + y][3] > 0]
    return (min(xs), min(ys), max(xs), max(ys))


def generate_tops(base: Image.Image) -> None:
    styles = ("tshirt", "hoodie", "jacket", "vest")
    for style in styles:
        sheet = Image.new("RGBA", (128, 128), (0, 0, 0, 0))
        px = sheet.load()
        for row in range(4):
            for col in range(4):
                ox, oy = col * 32, row * 32
                mask = extract_torso_mask(base, row, col)
                if not mask:
                    continue
                min_x = min(x for x, _ in mask)
                max_x = max(x for x, _ in mask)
                min_y = min(y for _, y in mask)
                max_y = max(y for _, y in mask)
                mid_x = (min_x + max_x) // 2

                for x, y in mask:
                    c = MID
                    if y <= min_y + 1:
                        c = HI
                    elif y >= max_y:
                        c = SHAD

                    if style == "tshirt":
                        if y == min_y and abs(x - mid_x) <= 1 and row == 0:
                            c = DARK
                    elif style == "hoodie":
                        if y == min_y + 3 and abs(x - mid_x) <= 2 and row == 0:
                            c = DARK  # pocket
                        if abs(x - mid_x) == 0 and row == 0 and y <= min_y + 2:
                            c = HI
                        if row == 1 and y <= min_y + 2:
                            c = SHAD  # hood fold on back
                    elif style == "jacket":
                        if row == 0 and abs(x - mid_x) == 0:
                            c = HI  # zipper
                        elif row == 0 and abs(x - mid_x) == 1:
                            c = DARK  # lapel
                    elif style == "vest":
                        if row in (0, 1) and (x == min_x or x == max_x):
                            continue  # sleeveless sides
                        if row == 0 and abs(x - mid_x) == 0:
                            c = DARK
                        if y == min_y + 4 and abs(x - mid_x) == 2:
                            c = HI  # pocket flap
                    px[ox + x, oy + y] = c

                # Hoodie/jacket extra collar or long sleeves
                if style in ("hoodie", "jacket"):
                    for dx in (-1, 0, 1):
                        if row == 1:
                            px[ox + mid_x + dx, oy + min_y - 1] = SHAD

        sheet = add_outline(sheet)
        sheet.save(LAYERS_DIR / f"walk_top_{style}.png", "PNG")


def extract_head_row_spans(base: Image.Image, row: int, col: int) -> dict[int, tuple[int, int]]:
    px = base.load()
    ox, oy = col * 32, row * 32
    spans: dict[int, tuple[int, int]] = {}
    for y in range(0, 16):
        xs = [x for x in range(32) if px[ox + x, oy + y][3] > 0]
        if xs:
            spans[y] = (min(xs), max(xs))
    return spans


def generate_hair(base: Image.Image) -> None:
    styles = ("spiky", "wavy", "bob", "ponytail")
    for style in styles:
        sheet = Image.new("RGBA", (128, 128), (0, 0, 0, 0))
        px = sheet.load()
        for row in range(4):
            for col in range(4):
                ox, oy = col * 32, row * 32
                spans = extract_head_row_spans(base, row, col)
                if not spans:
                    continue
                hy0 = min(spans.keys())
                hy1 = max(spans.keys())
                hx0, hx1 = spans[hy0 + 4] if (hy0 + 4) in spans else spans[hy0]
                cx = (hx0 + hx1) // 2

                # Rounded skull cap following actual head contour
                for y in range(hy0, min(hy0 + 6, hy1)):
                    if y not in spans:
                        continue
                    sx0, sx1 = spans[y]
                    for x in range(sx0, sx1 + 1):
                        px[ox + x, oy + y] = HI if y <= hy0 + 2 else MID

                if row == 1:
                    # Back of head covered smoothly down to neck
                    for y in range(hy0 + 4, hy1 - 1):
                        if y not in spans:
                            continue
                        sx0, sx1 = spans[y]
                        for x in range(sx0 + 1, sx1):
                            px[ox + x, oy + y] = MID if y < hy1 - 3 else SHAD

                if style == "spiky":
                    for sx, sy in ((cx - 3, hy0 - 1), (cx - 2, hy0), (cx, hy0 - 1), (cx + 2, hy0), (cx + 3, hy0 - 1)):
                        if 0 <= sy < 32 and 0 <= sx < 32:
                            px[ox + sx, oy + sy] = HI
                    if row == 0 and (hy0 + 5) in spans:
                        fx0, fx1 = spans[hy0 + 5]
                        for x in range(fx0 + 2, fx1 - 1, 2):
                            px[ox + x, oy + hy0 + 5] = SHAD
                            px[ox + x, oy + hy0 + 6] = MID
                elif style == "wavy":
                    for y in range(hy0 + 4, min(21, hy1 + 4)):
                        sx0, sx1 = spans.get(min(y, hy1 - 2), (hx0, hx1))
                        if row in (0, 1):
                            px[ox + sx0, oy + y] = MID
                            px[ox + sx0 + 1, oy + y] = SHAD
                            px[ox + sx1, oy + y] = MID
                            px[ox + sx1 - 1, oy + y] = SHAD
                        elif row == 2:
                            px[ox + sx1 - 1, oy + y] = MID
                            px[ox + sx1, oy + y] = SHAD
                        elif row == 3:
                            px[ox + sx0, oy + y] = SHAD
                            px[ox + sx0 + 1, oy + y] = MID
                elif style == "bob":
                    for y in range(hy0 + 4, hy1):
                        sx0, sx1 = spans.get(min(y, hy1 - 2), (hx0, hx1))
                        if row in (0, 1):
                            px[ox + sx0, oy + y] = MID
                            px[ox + sx1, oy + y] = MID
                        elif row == 2:
                            px[ox + sx1, oy + y] = MID
                        elif row == 3:
                            px[ox + sx0, oy + y] = MID
                elif style == "ponytail":
                    if row == 1:
                        for y in range(hy0 + 5, hy1 + 3):
                            px[ox + cx - 1, oy + y] = SHAD
                            px[ox + cx, oy + y] = HI
                            px[ox + cx + 1, oy + y] = MID
                    elif row == 2:
                        for y in range(hy0 + 4, hy1 + 1):
                            px[ox + hx1 + 1, oy + y] = MID
                    elif row == 3:
                        for y in range(hy0 + 4, hy1 + 1):
                            px[ox + hx0 - 1, oy + y] = MID

        sheet = add_outline(sheet)
        sheet.save(LAYERS_DIR / f"walk_hair_{style}.png", "PNG")


def generate_misc(base: Image.Image) -> None:
    items = (
        "cap",
        "beanie",
        "visor",
        "glasses",
        "backpack",
        "crown",
        "headphones",
        "bandana",
        "shades",
        "scarf",
        "halo",
        "horns",
    )
    for item in items:
        sheet = Image.new("RGBA", (128, 128), (0, 0, 0, 0))
        px = sheet.load()
        for row in range(4):
            for col in range(4):
                ox, oy = col * 32, row * 32
                hx0, hy0, hx1, hy1 = extract_head_bounds(base, row, col)
                cx = (hx0 + hx1) // 2

                if item == "cap":
                    for y in range(max(0, hy0 - 1), hy0 + 4):
                        inset = 2 if y <= hy0 else 1
                        for x in range(hx0 + inset, hx1 + 1 - inset):
                            px[ox + x, oy + y] = HI if y <= hy0 + 1 else MID
                    # Brim
                    by = hy0 + 4
                    if row == 0:
                        for x in range(hx0 + 2, hx1 - 1):
                            px[ox + x, oy + by] = SHAD
                    elif row == 2:
                        for x in range(max(0, hx0 - 2), hx0 + 3):
                            px[ox + x, oy + by] = SHAD
                    elif row == 3:
                        for x in range(hx1 - 2, min(31, hx1 + 3)):
                            px[ox + x, oy + by] = SHAD

                elif item == "beanie":
                    for y in range(max(0, hy0 - 1), hy0 + 4):
                        inset = 2 if y <= hy0 else 1
                        for x in range(hx0 + inset, hx1 + 1 - inset):
                            px[ox + x, oy + y] = MID if y < hy0 + 3 else HI
                    if hy0 - 2 >= 0:
                        px[ox + cx, oy + hy0 - 2] = HI  # pom

                elif item == "visor":
                    by = hy0 + 4
                    for x in range(hx0 + 1, hx1):
                        px[ox + x, oy + by - 1] = HI
                    if row == 0:
                        for x in range(hx0 + 2, hx1 - 1):
                            px[ox + x, oy + by] = MID
                    elif row == 2:
                        for x in range(max(0, hx0 - 2), hx0 + 2):
                            px[ox + x, oy + by] = MID
                    elif row == 3:
                        for x in range(hx1 - 1, min(31, hx1 + 3)):
                            px[ox + x, oy + by] = MID

                elif item == "glasses":
                    gy = hy0 + 9
                    if row == 0:
                        # Crisp rimmed glasses: bright lens centers + dark bridge/arms
                        for x in (cx - 4, cx - 1, cx, cx + 1, cx + 4):
                            px[ox + x, oy + gy] = DARK
                        for x in (cx - 3, cx - 2, cx + 2, cx + 3):
                            px[ox + x, oy + gy] = HI
                            px[ox + x, oy + gy + 1] = SHAD
                    elif row == 2:
                        px[ox + hx0 + 1, oy + gy] = HI
                        px[ox + hx0 + 2, oy + gy] = DARK
                        px[ox + hx0 + 3, oy + gy] = DARK
                    elif row == 3:
                        px[ox + hx1 - 1, oy + gy] = HI
                        px[ox + hx1 - 2, oy + gy] = DARK
                        px[ox + hx1 - 3, oy + gy] = DARK

                elif item == "backpack":
                    if row == 1:
                        for y in range(17, 23):
                            for x in range(cx - 4, cx + 5):
                                px[ox + x, oy + y] = MID if y < 21 else SHAD
                        for x in range(cx - 3, cx + 4):
                            px[ox + x, oy + 19] = HI
                    elif row == 2:
                        for y in range(17, 23):
                            for x in range(cx + 3, min(30, cx + 6)):
                                px[ox + x, oy + y] = MID
                    elif row == 3:
                        for y in range(17, 23):
                            for x in range(max(1, cx - 5), cx - 2):
                                px[ox + x, oy + y] = MID

                elif item == "crown":
                    cy = max(1, hy0 - 1)
                    for x in range(cx - 4, cx + 5):
                        px[ox + x, oy + cy + 1] = HI
                        if (x - cx) % 2 == 0 and cy >= 1:
                            px[ox + x, oy + cy] = MID

                elif item == "headphones":
                    # Over-ear band + earcups
                    for x in range(hx0 + 1, hx1):
                        px[ox + x, oy + max(0, hy0 - 1)] = MID
                    ey = hy0 + 8
                    if row in (0, 1):
                        for dy in range(3):
                            px[ox + max(0, hx0 - 1), oy + ey + dy] = HI if dy == 1 else DARK
                            px[ox + min(31, hx1 + 1), oy + ey + dy] = HI if dy == 1 else DARK
                    elif row == 2:
                        for dy in range(3):
                            px[ox + cx, oy + ey + dy] = HI if dy == 1 else DARK
                            px[ox + cx + 1, oy + ey + dy] = MID
                    elif row == 3:
                        for dy in range(3):
                            px[ox + cx, oy + ey + dy] = HI if dy == 1 else DARK
                            px[ox + cx - 1, oy + ey + dy] = MID

                elif item == "bandana":
                    by = hy0 + 4
                    for x in range(hx0, hx1 + 1):
                        px[ox + x, oy + by] = MID
                        px[ox + x, oy + by + 1] = HI if row == 0 else SHAD
                    if row == 1:
                        px[ox + cx - 1, oy + by + 2] = MID
                        px[ox + cx + 1, oy + by + 2] = MID
                    elif row == 2:
                        px[ox + hx1 + 1, oy + by + 1] = MID
                        px[ox + hx1 + 2, oy + by + 2] = SHAD
                    elif row == 3:
                        px[ox + hx0 - 1, oy + by + 1] = MID
                        px[ox + hx0 - 2, oy + by + 2] = SHAD

                elif item == "shades":
                    gy = hy0 + 9
                    if row == 0:
                        for x in range(cx - 4, cx + 5):
                            px[ox + x, oy + gy] = DARK
                        for x in (cx - 3, cx - 2, cx + 2, cx + 3):
                            px[ox + x, oy + gy + 1] = DARK
                        px[ox + cx - 3, oy + gy] = HI  # specular glint
                        px[ox + cx + 2, oy + gy] = HI
                    elif row == 2:
                        for x in (hx0 + 1, hx0 + 2):
                            px[ox + x, oy + gy] = DARK
                            px[ox + x, oy + gy + 1] = DARK
                        px[ox + hx0 + 3, oy + gy] = SHAD
                    elif row == 3:
                        for x in (hx1 - 2, hx1 - 1):
                            px[ox + x, oy + gy] = DARK
                            px[ox + x, oy + gy + 1] = DARK
                        px[ox + hx1 - 3, oy + gy] = SHAD

                elif item == "scarf":
                    sy = 16
                    for x in range(cx - 4, cx + 5):
                        px[ox + x, oy + sy] = MID
                        px[ox + x, oy + sy + 1] = SHAD
                    if row == 0:
                        for dy in range(2, 5):
                            px[ox + cx + 2, oy + sy + dy] = HI if dy == 2 else MID
                    elif row == 1:
                        for dy in range(2, 4):
                            px[ox + cx - 1, oy + sy + dy] = SHAD
                    elif row == 2:
                        px[ox + cx + 3, oy + sy + 2] = MID
                    elif row == 3:
                        px[ox + cx - 3, oy + sy + 2] = MID

                elif item == "halo":
                    hy = max(0, hy0 - 2)
                    for x in range(cx - 3, cx + 4):
                        px[ox + x, oy + hy] = HI if abs(x - cx) <= 2 else MID

                elif item == "horns":
                    hy = max(1, hy0 - 1)
                    for side in (-1, 1):
                        bx = cx + side * 4
                        px[ox + bx, oy + hy + 1] = MID
                        px[ox + bx + side, oy + hy] = HI
                        if hy - 1 >= 0:
                            px[ox + bx + side, oy + hy - 1] = HI

        sheet = add_outline(sheet)
        sheet.save(LAYERS_DIR / f"walk_misc_{item}.png", "PNG")


def main() -> None:
    import argparse
    parser = argparse.ArgumentParser()
    parser.add_argument("--only", choices=("all", "misc"), default="misc")
    args = parser.parse_args()

    base = Image.open(LAYERS_DIR / "walk_base_boy.png").convert("RGBA")
    if args.only == "all":
        generate_tops(base)
        generate_hair(base)
    generate_misc(base)
    print(f"Generated {args.only} sheets in", LAYERS_DIR)


if __name__ == "__main__":
    main()
