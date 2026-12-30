#!/usr/bin/env python3
"""Generate distinct 160x224 modular Card layers (mannequins, tops, bottoms, misc)
aligned to card_base_ace.png / card_base_girl_ace.png so Card Hair & Hats stay 100% aligned.
"""

from __future__ import annotations

from pathlib import Path
from PIL import Image

LAYERS_DIR = Path(__file__).resolve().parent.parent / "client/public/assets/ui/v2/layers"

OUTLINE = (30, 30, 36, 255)
HI = (238, 238, 238, 255)
MID = (168, 168, 168, 255)
SHAD = (108, 108, 108, 255)
DARK = (64, 64, 64, 255)

SKIN_HI = (245, 198, 165, 255)
SKIN_MID = (232, 174, 136, 255)
SKIN_SHAD = (205, 140, 102, 255)
WHITE_HI = (242, 242, 246, 255)
WHITE_MID = (210, 214, 222, 255)
WHITE_SHAD = (165, 170, 182, 255)


def is_outline(r: int, g: int, b: int) -> bool:
    return max(r, g, b) < 62 and (max(r, g, b) - min(r, g, b)) < 32


def is_red(r: int, g: int, b: int) -> bool:
    return r > 105 and g < 115 and b < 115 and (r - g) > 42 and (r - b) > 42


def is_blue(r: int, g: int, b: int) -> bool:
    return b > 105 and (b - r) > 32 and (b - g) > 14


def is_green(r: int, g: int, b: int) -> bool:
    return g > 76 and (g - r) > 14 and (g - b) > 12


def add_outline(img: Image.Image) -> Image.Image:
    px = img.load()
    out = img.copy()
    opx = out.load()
    w, h = img.size
    for y in range(h):
        for x in range(w):
            if px[x, y][3] > 0:
                continue
            for dx, dy in ((-1, 0), (1, 0), (0, -1), (0, 1)):
                nx, ny = x + dx, y + dy
                if 0 <= nx < w and 0 <= ny < h and px[nx, ny][3] > 0:
                    opx[x, y] = OUTLINE
                    break
    return out


def build_mannequin_and_masks(src_name: str, out_name: str) -> tuple[Image.Image, set[tuple[int, int]], set[tuple[int, int]], set[tuple[int, int]]]:
    src = Image.open(LAYERS_DIR / src_name).convert("RGBA")
    px = src.load()
    w, h = src.size
    top_mask: set[tuple[int, int]] = set()
    bot_mask: set[tuple[int, int]] = set()
    bag_mask: set[tuple[int, int]] = set()

    man = src.copy()
    mpx = man.load()

    for y in range(h):
        for x in range(w):
            r, g, b, a = px[x, y]
            if a == 0:
                continue
            if is_green(r, g, b) and y >= 74:
                bag_mask.add((x, y))
                mpx[x, y] = WHITE_MID if y > 90 else WHITE_HI
            elif is_red(r, g, b) and y >= 76:
                top_mask.add((x, y))
                lum = (max(r, g, b) + min(r, g, b)) / 510.0
                if y >= 98 and (x < 61 or x > 99):
                    mpx[x, y] = SKIN_MID if lum > 0.45 else SKIN_SHAD
                else:
                    mpx[x, y] = WHITE_HI if lum > 0.54 else WHITE_MID if lum > 0.40 else WHITE_SHAD
            elif is_blue(r, g, b) or (132 <= y <= 215 and not is_outline(r, g, b) and not (r > 180 and g > 130 and b > 95)):
                if y >= 128:
                    bot_mask.add((x, y))
                    lum = (max(r, g, b) + min(r, g, b)) / 510.0
                    if 158 <= y <= 194:
                        mpx[x, y] = SKIN_MID if lum > 0.45 else SKIN_SHAD
                    else:
                        mpx[x, y] = MID if lum > 0.48 else SHAD

    # Smooth out interior sling-bag outlines on the mannequin torso (keep outer silhouette)
    for y in range(78, 126):
        for x in range(62, 99):
            r, g, b, a = mpx[x, y]
            if a > 0 and is_outline(r, g, b):
                # Only erase if surrounded horizontally by non-transparent pixels (interior strap line)
                if mpx[x - 1, y][3] > 0 and mpx[x + 1, y][3] > 0 and mpx[x, y - 1][3] > 0 and mpx[x, y + 1][3] > 0:
                    mpx[x, y] = WHITE_MID if y > 90 else WHITE_HI

    # Add a Pokeball held in the left-side hand (x=47..55, y=127..135) for trainer pose flair
    bx, by = 51, 132
    for dy in range(-4, 5):
        for dx in range(-4, 5):
            d2 = dx * dx + dy * dy
            if d2 <= 16:
                if d2 > 11:
                    mpx[bx + dx, by + dy] = OUTLINE
                elif dy < 0:
                    mpx[bx + dx, by + dy] = (229, 57, 53, 255)
                elif dy == 0:
                    mpx[bx + dx, by + dy] = OUTLINE if abs(dx) > 1 else WHITE_HI
                else:
                    mpx[bx + dx, by + dy] = WHITE_HI

    man.save(LAYERS_DIR / out_name, "PNG")
    return src, top_mask, bot_mask, bag_mask


def generate_card_tops(src: Image.Image, top_mask: set[tuple[int, int]]) -> None:
    spx = src.load()
    for style in ("jacket", "hoodie", "vest", "tshirt"):
        out = Image.new("RGBA", (160, 224), (0, 0, 0, 0))
        opx = out.load()
        for x, y in top_mask:
            r, g, b, _ = spx[x, y]
            lum = (max(r, g, b) + min(r, g, b)) / 510.0
            c = HI if lum > 0.54 else MID if lum > 0.40 else SHAD

            if style == "tshirt":
                # Cut sleeves above elbow (y >= 98 and outer arms)
                if y >= 98 and (x < 61 or x > 99):
                    continue
                if y <= 82 and abs(x - 80) <= 5:
                    c = DARK
            elif style == "vest":
                # Sleeveless vest: keep torso, cut full arms
                if x < 60 or x > 100:
                    continue
                if abs(x - 80) <= 1 and y >= 82:
                    c = DARK  # center zip
                if 106 <= y <= 118 and (64 <= x <= 73 or 87 <= x <= 96):
                    c = HI if y == 106 else SHAD  # pockets
            elif style == "hoodie":
                if 106 <= y <= 122 and 66 <= x <= 94:
                    c = SHAD if y > 108 else DARK  # kangaroo pocket
                if 82 <= y <= 96 and abs(x - 77) == 0 or (82 <= y <= 96 and abs(x - 83) == 0):
                    c = HI  # drawstrings
                if 74 <= y <= 81 and 66 <= x <= 94:
                    c = MID  # hood collar
            elif style == "jacket":
                if abs(x - 80) <= 1 and y >= 82:
                    c = HI  # center zipper
                elif abs(x - 80) in (2, 3) and y >= 82:
                    c = DARK  # lapel

            opx[x, y] = c

        out = add_outline(out)
        out.save(LAYERS_DIR / f"card_top_{style}.png", "PNG")


def generate_card_bottoms(src: Image.Image, bot_mask: set[tuple[int, int]]) -> None:
    spx = src.load()
    for style in ("jeans", "cargo", "shorts", "skirt"):
        out = Image.new("RGBA", (160, 224), (0, 0, 0, 0))
        opx = out.load()
        for x, y in bot_mask:
            r, g, b, _ = spx[x, y]
            lum = (max(r, g, b) + min(r, g, b)) / 510.0
            c = HI if lum > 0.54 else MID if lum > 0.42 else SHAD

            if style == "shorts":
                if 158 <= y <= 194:
                    continue  # bare calves
            elif style == "skirt":
                if 158 <= y <= 194:
                    continue
            elif style == "cargo":
                if 145 <= y <= 165 and (58 <= x <= 64 or 96 <= x <= 102):
                    c = DARK if y == 145 else HI  # cargo pocket flaps
            opx[x, y] = c

        if style == "skirt":
            # Fill pleated A-line skirt silhouette across y=129..162
            for y in range(129, 163):
                spread = int((y - 129) * 0.25)
                x0 = 61 - spread
                x1 = 99 + spread
                for x in range(x0, x1 + 1):
                    pleat = ((x - 80) % 6 == 0)
                    opx[x, y] = SHAD if pleat else (HI if y < 134 else MID)

        out = add_outline(out)
        out.save(LAYERS_DIR / f"card_bottom_{style}.png", "PNG")


def generate_card_misc(bag_mask: set[tuple[int, int]]) -> None:
    # 1. Backpack/Sling from extracted mask
    bp = Image.new("RGBA", (160, 224), (0, 0, 0, 0))
    bpx = bp.load()
    for x, y in bag_mask:
        bpx[x, y] = HI if y < 105 else MID
    add_outline(bp).save(LAYERS_DIR / "card_misc_backpack.png", "PNG")

    # 2. Glasses & Shades (eyes at x=71..89, y=59..64)
    for item in ("glasses", "shades"):
        im = Image.new("RGBA", (160, 224), (0, 0, 0, 0))
        px = im.load()
        for x in range(69, 92):
            px[x, 59] = DARK
        for lx0, lx1 in ((70, 77), (83, 90)):
            for y in range(59, 64):
                for x in range(lx0, lx1 + 1):
                    if y in (59, 63) or x in (lx0, lx1):
                        px[x, y] = DARK
                    elif item == "shades":
                        px[x, y] = HI if (x == lx0 + 1 and y == 60) else DARK
                    else:
                        px[x, y] = HI if (x == lx0 + 1 and y == 60) else (220, 220, 220, 140)
        add_outline(im).save(LAYERS_DIR / f"card_misc_{item}.png", "PNG")

    # 3. Headphones (earcups x=62..66 & 94..98, y=50..64 + headband y=34..37)
    hp = Image.new("RGBA", (160, 224), (0, 0, 0, 0))
    hpx = hp.load()
    for x in range(65, 96):
        dy = int(((x - 80) / 15.0) ** 2 * 10)
        for t in range(3):
            hpx[x, 34 + dy + t] = MID if t == 1 else DARK
    for ex0, ex1 in ((61, 66), (94, 99)):
        for y in range(52, 65):
            for x in range(ex0, ex1 + 1):
                hpx[x, y] = HI if (55 <= y <= 61 and ex0 + 1 <= x <= ex1 - 1) else DARK
    add_outline(hp).save(LAYERS_DIR / "card_misc_headphones.png", "PNG")

    # 4. Bandana (forehead y=44..49, x=65..95)
    bd = Image.new("RGBA", (160, 224), (0, 0, 0, 0))
    bdpx = bd.load()
    for y in range(44, 50):
        for x in range(65, 96):
            bdpx[x, y] = HI if y < 46 else MID if y < 48 else SHAD
    add_outline(bd).save(LAYERS_DIR / "card_misc_bandana.png", "PNG")

    # 5. Scarf (neck y=78..85, x=71..89 + tapered tail)
    sc = Image.new("RGBA", (160, 224), (0, 0, 0, 0))
    scpx = sc.load()
    for y in range(78, 85):
        inset = 1 if y in (78, 84) else 0
        for x in range(71 + inset, 90 - inset):
            scpx[x, y] = HI if y < 80 else MID if y < 83 else SHAD
    for y in range(85, 98):
        taper = 1 if y >= 94 else 0
        for x in range(83 + taper, 89 - taper):
            scpx[x, y] = MID if y < 93 else SHAD
    add_outline(sc).save(LAYERS_DIR / "card_misc_scarf.png", "PNG")

    # 6. Halo (floating above head y=28..32, x=68..92)
    hl = Image.new("RGBA", (160, 224), (0, 0, 0, 0))
    hlpx = hl.load()
    for x in range(68, 93):
        for y in range(29, 33):
            if y in (29, 32) or x in (68, 92):
                hlpx[x, y] = HI
    add_outline(hl).save(LAYERS_DIR / "card_misc_halo.png", "PNG")

    # 7. Horns (x=66..71 & 89..94, y=34..45)
    hr = Image.new("RGBA", (160, 224), (0, 0, 0, 0))
    hrpx = hr.load()
    for side in (-1, 1):
        for i in range(11):
            y = 44 - i
            cx = 80 + side * (11 + i // 3)
            w = max(1, 3 - i // 4)
            for dx in range(-w, w + 1):
                hrpx[cx + dx, y] = HI if i > 5 else MID
    add_outline(hr).save(LAYERS_DIR / "card_misc_horns.png", "PNG")


def main() -> None:
    src, top_mask, bot_mask, bag_mask = build_mannequin_and_masks("card_base_ace.png", "card_base_boy.png")
    build_mannequin_and_masks("card_base_girl_ace.png", "card_base_girl.png")
    generate_card_tops(src, top_mask)
    generate_card_bottoms(src, bot_mask)
    generate_card_misc(bag_mask)
    print("Generated 160x224 Card mannequins, tops, bottoms, and misc layers!")


if __name__ == "__main__":
    main()
