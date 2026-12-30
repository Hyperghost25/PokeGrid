#!/usr/bin/env python3
"""Verify dimensions, frame alignment, grayscale purity, and multi-combo rendering
for all modular player sprite layers in client/public/assets/ui/v2/layers/.
"""

from __future__ import annotations

import argparse
from pathlib import Path
from PIL import Image

LAYERS_DIR = Path(__file__).resolve().parent.parent / "client/public/assets/ui/v2/layers"

EXPECTED = {
    "base": ["walk_base_boy.png", "walk_base_girl.png"],
    "top": ["walk_top_tshirt.png", "walk_top_hoodie.png", "walk_top_jacket.png", "walk_top_vest.png"],
    "bottom": ["walk_bottom_jeans.png", "walk_bottom_shorts.png", "walk_bottom_skirt.png", "walk_bottom_cargo.png"],
    "hair": ["walk_hair_spiky.png", "walk_hair_wavy.png", "walk_hair_bob.png", "walk_hair_ponytail.png"],
    "misc_tint": [
        "walk_misc_cap.png",
        "walk_misc_beanie.png",
        "walk_misc_visor.png",
        "walk_misc_glasses.png",
        "walk_misc_shades.png",
        "walk_misc_headphones.png",
        "walk_misc_bandana.png",
        "walk_misc_scarf.png",
        "walk_misc_backpack.png",
        "walk_misc_crown.png",
        "walk_misc_halo.png",
        "walk_misc_horns.png",
        "walk_hat_beret.png",
    ],
    "misc_fixed": [
        "walk_hat_cone.png",
        "walk_hat_tophat.png",
        "walk_hat_banana.png",
        "walk_hat_propeller.png",
        "walk_hat_magikarp.png",
        "walk_hat_frog.png",
        "walk_hat_tinfoil.png",
    ],
}


def cell_bbox(img: Image.Image, row: int, col: int) -> tuple[int, int, int, int] | None:
    cell = img.crop((col * 32, row * 32, (col + 1) * 32, (row + 1) * 32))
    return cell.getbbox()


def check_grayscale(img: Image.Image) -> float:
    px = img.load()
    w, h = img.size
    total = 0
    non_gray = 0
    for y in range(h):
        for x in range(w):
            r, g, b, a = px[x, y]
            if a == 0:
                continue
            total += 1
            if max(abs(r - g), abs(g - b), abs(r - b)) > 12:
                non_gray += 1
    return (non_gray / total) if total else 0.0


def tint_grayscale(img: Image.Image, rgb: tuple[int, int, int]) -> Image.Image:
    out = img.copy()
    px = out.load()
    w, h = out.size
    tr, tg, tb = rgb
    for y in range(h):
        for x in range(w):
            r, g, b, a = px[x, y]
            if a == 0:
                continue
            lum = r / 255.0
            if lum < 0.2:
                px[x, y] = (24, 24, 32, a)
            else:
                f = min(1.35, lum / 0.65)
                px[x, y] = (min(255, int(tr * f)), min(255, int(tg * f)), min(255, int(tb * f)), a)
    return out


def audit_layers(preview_out: Path | None) -> int:
    issues: list[str] = []
    base = Image.open(LAYERS_DIR / "walk_base_boy.png").convert("RGBA")
    base_cx = []
    for row in range(4):
        bb = cell_bbox(base, row, 0)
        base_cx.append((bb[0] + bb[2]) / 2.0 if bb else 16.0)

    for cat, files in EXPECTED.items():
        for fname in files:
            fpath = LAYERS_DIR / fname
            if not fpath.exists():
                issues.append(f"MISSING: {fname}")
                continue
            im = Image.open(fpath).convert("RGBA")
            if im.size != (128, 128):
                issues.append(f"BAD SIZE {fname}: {im.size} (expected 128x128)")
                continue

            # Check non-empty frames & horizontal center alignment
            empty_frames = []
            max_dx = 0.0
            min_y_r0 = 99
            max_y_r0 = -1
            for row in range(4):
                for col in range(4):
                    bb = cell_bbox(im, row, col)
                    if not bb:
                        if not (
                            (fname == "walk_misc_backpack.png" and row == 0)
                            or (fname in ("walk_misc_glasses.png", "walk_misc_shades.png") and row == 1)
                        ):
                            empty_frames.append(f"r{row}c{col}")
                        continue
                    cx = (bb[0] + bb[2]) / 2.0
                    if fname not in ("walk_misc_glasses.png", "walk_misc_shades.png"):
                        max_dx = max(max_dx, abs(cx - base_cx[row]))
                    if row == 0 and col == 0:
                        min_y_r0, max_y_r0 = bb[1], bb[3]

            if empty_frames:
                issues.append(f"EMPTY FRAMES {fname}: {','.join(empty_frames)}")
            if max_dx > 4.5:
                issues.append(f"MISALIGNED X {fname}: max_dx={max_dx:.1f}px")
            if cat in ("misc_tint", "misc_fixed") and fname not in ("walk_misc_backpack.png", "walk_misc_scarf.png"):
                if min_y_r0 > 13 or max_y_r0 > 20:
                    issues.append(f"SUSPECT HEAD Y {fname}: y=({min_y_r0}..{max_y_r0})")
            if cat in ("top", "bottom", "hair", "misc_tint"):
                non_gray_ratio = check_grayscale(im)
                if non_gray_ratio > 0.05:
                    issues.append(f"NON-GRAYSCALE {fname}: {non_gray_ratio*100:.1f}% colored pixels")

            print(f"[OK/CHECK] {fname:26s} size={im.size} r0y=({min_y_r0}..{max_y_r0}) max_dx={max_dx:.1f}")

    if preview_out is not None:
        combos = [
            ("walk_base_boy", "walk_bottom_jeans", "walk_top_jacket", "walk_hair_spiky", "walk_misc_cap", (226, 70, 58), (57, 110, 198), (44, 49, 64), (229, 57, 53)),
            ("walk_base_girl", "walk_bottom_skirt", "walk_top_hoodie", "walk_hair_wavy", "walk_misc_beanie", (129, 73, 214), (43, 58, 103), (179, 60, 52), (31, 169, 104)),
            ("walk_base_boy", "walk_bottom_cargo", "walk_top_vest", "walk_hair_ponytail", "walk_misc_backpack", (33, 155, 101), (67, 75, 92), (217, 155, 56), (38, 166, 154)),
            ("walk_base_girl", "walk_bottom_shorts", "walk_top_tshirt", "walk_hair_bob", "walk_misc_glasses", (37, 137, 230), (159, 131, 88), (45, 104, 196), (55, 65, 81)),
            ("walk_base_boy", "walk_bottom_jeans", "walk_top_hoodie", "walk_hair_spiky", "walk_hat_beret", (200, 138, 75), (33, 69, 133), (117, 70, 41), (31, 169, 104)),
            ("walk_base_girl", "walk_bottom_skirt", "walk_top_tshirt", "walk_hair_wavy", "walk_hat_magikarp", (245, 158, 11), (155, 53, 69), (180, 194, 212), None),
            ("walk_base_boy", "walk_bottom_shorts", "walk_top_vest", "walk_hair_bob", "walk_misc_headphones", (61, 69, 88), (57, 110, 198), (117, 70, 41), (229, 57, 53)),
            ("walk_base_girl", "walk_bottom_cargo", "walk_top_jacket", "walk_hair_ponytail", "walk_misc_scarf", (226, 70, 58), (43, 58, 103), (217, 155, 56), (245, 158, 11)),
            ("walk_base_boy", "walk_bottom_jeans", "walk_top_tshirt", "walk_hair_spiky", "walk_misc_shades", (37, 137, 230), (57, 110, 198), (44, 49, 64), (55, 65, 81)),
            ("walk_base_girl", "walk_bottom_skirt", "walk_top_hoodie", "walk_hair_wavy", "walk_misc_bandana", (129, 73, 214), (43, 58, 103), (179, 60, 52), (245, 158, 11)),
            ("walk_base_boy", "walk_bottom_cargo", "walk_top_jacket", "walk_hair_spiky", "walk_misc_halo", (226, 70, 58), (67, 75, 92), (44, 49, 64), (245, 158, 11)),
            ("walk_base_girl", "walk_bottom_shorts", "walk_top_vest", "walk_hair_bob", "walk_misc_horns", (33, 155, 101), (159, 131, 88), (179, 60, 52), (229, 57, 53)),
        ]
        # Render row 0..3 col 0 (4 directions) for all 12 combos side-by-side
        sheet = Image.new("RGBA", (len(combos) * 96, 4 * 96), (24, 28, 42, 255))
        for idx, (b, bt, tp, hr, ms, tc, bc, hc, mc) in enumerate(combos):
            comp = Image.open(LAYERS_DIR / f"{b}.png").convert("RGBA")
            for fname, col in ((f"{bt}.png", bc), (f"{tp}.png", tc), (f"{hr}.png", hc), (f"{ms}.png", mc)):
                ov = Image.open(LAYERS_DIR / fname).convert("RGBA")
                if col is not None:
                    ov = tint_grayscale(ov, col)
                comp.paste(ov, (0, 0), ov)
            for r in range(4):
                frame = comp.crop((0, r * 32, 32, (r + 1) * 32)).resize((96, 96), Image.Resampling.NEAREST)
                sheet.paste(frame, (idx * 96, r * 96), frame)
        preview_out.parent.mkdir(parents=True, exist_ok=True)
        sheet.save(preview_out, "PNG")
        print(f"Saved multi-combo preview to {preview_out}")

    if issues:
        print("\n--- ISSUES DETECTED ---")
        for it in issues:
            print(" -", it)
        return 1
    print("\nAll modular layers passed alignment, size, and grayscale checks!")
    return 0


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--preview", type=Path, default=None)
    args = parser.parse_args()
    raise SystemExit(audit_layers(args.preview))


if __name__ == "__main__":
    main()
