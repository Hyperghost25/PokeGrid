#!/usr/bin/env python3
"""Build clean bald full-body Card (160x224) and 5-frame Battle-Back (64x320) anchor mannequins
from FireRed's card_base_[girl_]ace.png and red_back_sheet / leaf_back_sheet.
"""

from __future__ import annotations

from pathlib import Path
from PIL import Image

LAYERS_DIR = Path(__file__).resolve().parent.parent / "client/public/assets/ui/v2/layers"
TRAINERS_DIR = Path(__file__).resolve().parent.parent / "client/public/assets/ui/trainers"

OUTLINE = (30, 30, 36, 255)
SKIN_HI = (245, 198, 165, 255)
SKIN_MID = (232, 174, 136, 255)
SKIN_SHAD = (205, 140, 102, 255)
WHITE_HI = (244, 244, 248, 255)
WHITE_MID = (212, 214, 224, 255)
GRAY_SHAD = (156, 162, 176, 255)
SHORTS_MID = (176, 180, 192, 255)
SHORTS_SHAD = (128, 134, 148, 255)


def is_outline(r: int, g: int, b: int) -> bool:
    return max(r, g, b) < 58 and (max(r, g, b) - min(r, g, b)) < 30


def is_red_jacket(r: int, g: int, b: int) -> bool:
    return r > 105 and g < 115 and b < 115 and (r - g) > 42 and (r - b) > 42


def is_blue_pants(r: int, g: int, b: int) -> bool:
    return b > 105 and (b - r) > 32 and (b - g) > 14


def is_green_bag(r: int, g: int, b: int) -> bool:
    return g > 96 and (g - r) > 24 and (g - b) > 22


def build_card_mannequin(src_name: str, out_name: str) -> None:
    """Convert card_base_[girl_]ace.png into a neutral undershirt+pants bald mannequin."""
    im = Image.open(LAYERS_DIR / src_name).convert("RGBA")
    px = im.load()
    w, h = im.size
    for y in range(h):
        for x in range(w):
            r, g, b, a = px[x, y]
            if a == 0 or is_outline(r, g, b):
                continue
            lum = (max(r, g, b) + min(r, g, b)) / 510.0
            if is_red_jacket(r, g, b) or is_green_bag(r, g, b):
                px[x, y] = WHITE_HI if lum > 0.56 else WHITE_MID if lum > 0.42 else GRAY_SHAD
            elif is_blue_pants(r, g, b):
                px[x, y] = SHORTS_MID if lum > 0.48 else SHORTS_SHAD
    im.save(LAYERS_DIR / out_name, "PNG")


def add_frame_outlines(px, oy: int) -> None:
    snap = [[px[x, oy + y] for x in range(64)] for y in range(64)]
    for y in range(64):
        for x in range(64):
            if snap[y][x][3] > 0:
                continue
            for dx, dy in ((-1, 0), (1, 0), (0, -1), (0, 1)):
                nx, ny = x + dx, y + dy
                if 0 <= nx < 64 and 0 <= ny < 64 and snap[ny][nx][3] > 0:
                    if snap[ny][nx] != OUTLINE:
                        px[x, oy + y] = OUTLINE
                        break


def build_battle_back_mannequin(src_name: str, out_name: str) -> None:
    """Convert 64x320 red_back_sheet / leaf_back_sheet into a bald neutral battle-back mannequin."""
    im = Image.open(TRAINERS_DIR / src_name).convert("RGBA")
    px = im.load()

    HAIR_AND_HAT_COLORS = {
        (139, 98, 74),
        (90, 65, 41),
        (57, 57, 123),
        (90, 98, 189),
        (115, 164, 197),
        (255, 115, 90),
        (205, 98, 74),
        (238, 238, 255),
        (197, 197, 222),
    }
    SKIN_COLORS = {(255, 230, 180), (222, 189, 156)}

    for frame in range(5):
        oy = frame * 64
        # 1. Measure head center from skin pixels in head area (y in 16..34, x in 18..44)
        head_xs = []
        head_ys = []
        for y in range(16, 34):
            for x in range(18, 44):
                r, g, b, a = px[x, oy + y]
                if a > 0 and (r, g, b) in SKIN_COLORS:
                    head_xs.append(x)
                    head_ys.append(y)

        cx = (min(head_xs) + max(head_xs)) // 2 if head_xs else 31
        cy = (min(head_ys) + 4) if head_ys else 24

        # 2. Strip hair, hat, and upper-head outlines cleanly (preserve face/neck skin & torso)
        for y in range(0, 36):
            for x in range(0, 64):
                r, g, b, a = px[x, oy + y]
                if a == 0:
                    continue
                rgb = (r, g, b)
                if rgb in SKIN_COLORS:
                    continue
                if rgb in HAIR_AND_HAT_COLORS and (y < 30 or x < 42):
                    px[x, oy + y] = (0, 0, 0, 0)
                elif y < 29 and rgb == (0, 0, 0):
                    px[x, oy + y] = (0, 0, 0, 0)

        # Remove orphan black outlines in upper head region (y < 32)
        for _ in range(2):
            snap = [[px[x, oy + y] for x in range(64)] for y in range(64)]
            for y in range(0, 32):
                for x in range(0, 64):
                    if snap[y][x][:3] == (0, 0, 0) and snap[y][x][3] > 0:
                        has_fill = any(
                            0 <= x + dx < 64
                            and 0 <= y + dy < 64
                            and snap[y + dy][x + dx][3] > 0
                            and snap[y + dy][x + dx][:3] != (0, 0, 0)
                            for dx, dy in ((-1, 0), (1, 0), (0, -1), (0, 1))
                        )
                        if not has_fill:
                            px[x, oy + y] = (0, 0, 0, 0)

        # 3. Paint clean curved bald scalp dome at (cx, cy)
        rx, ry = 8, 8
        for y in range(max(4, cy - ry), min(32, cy + 5)):
            for x in range(max(10, cx - rx), min(54, cx + rx + 1)):
                dx = (x - cx) / float(rx)
                dy = (y - cy) / float(ry)
                if dx * dx + dy * dy <= 1.0:
                    cur = px[x, oy + y]
                    if cur[3] == 0 or y < cy + 1:
                        if dx < -0.15 and dy < -0.15:
                            px[x, oy + y] = SKIN_HI
                        elif dx > 0.3 or dy > 0.3:
                            px[x, oy + y] = SKIN_SHAD
                        else:
                            px[x, oy + y] = SKIN_MID

        # 4. Convert torso clothing/backpack to neutral white undershirt
        for y in range(28, 64):
            for x in range(0, 64):
                r, g, b, a = px[x, oy + y]
                if a == 0 or (r, g, b) == (0, 0, 0):
                    continue
                if (r, g, b) in SKIN_COLORS or (r, g, b) in (SKIN_HI[:3], SKIN_MID[:3], SKIN_SHAD[:3]):
                    continue
                lum = (max(r, g, b) + min(r, g, b)) / 510.0
                px[x, oy + y] = WHITE_HI if lum > 0.58 else WHITE_MID if lum > 0.38 else GRAY_SHAD

        add_frame_outlines(px, oy)

    im.save(LAYERS_DIR / out_name, "PNG")


def main() -> None:
    build_card_mannequin("card_base_ace.png", "card_base_boy.png")
    build_card_mannequin("card_base_girl_ace.png", "card_base_girl.png")
    build_battle_back_mannequin("red_back_sheet.png", "battle_back_boy.png")
    build_battle_back_mannequin("leaf_back_sheet.png", "battle_back_girl.png")
    print("Generated clean card_base_{boy,girl}.png and battle_back_{boy,girl}.png")


if __name__ == "__main__":
    main()
