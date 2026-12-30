"""Slice, key, and anchor paired modular customization sheets (Base + Hair + Standard/Funny Hats + 4x4 Walk)."""

from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
from PIL import Image
from scipy import ndimage

sys.path.insert(0, str(Path(__file__).parent))
from ingest_assets import _drop_tiny_islands, _quantize_pixel_art
from ingest_hud_v2 import (
    _remove_sparkle_in_box,
    _split_cyan_grid_variable,
    _strict_magenta_key,
    _strip_cyan_border,
)


ROOT = Path("/home/hyperghost/PokeGrid")
RAW_LAYERS = ROOT / "assets/raw_hud_v2/layers"
PUB_LAYERS = ROOT / "client/public/assets/ui/v2/layers"

CARD_W = 160
CARD_H = 224
HEAD_TOP_Y = 44
HEAD_CX = CARD_W // 2  # 80


def _split_grid(img: Image.Image, cols: int, rows: int) -> list[Image.Image]:
    if rows == 1:
        return _split_cyan_grid_variable(img, cols)
    rgb = np.array(img.convert("RGB"), dtype=np.float32)
    h, w, _ = rgb.shape
    r, g, b = rgb[:, :, 0], rgb[:, :, 1], rgb[:, :, 2]
    cyan = (r < 135.0) & (g > 150.0) & (b > 150.0) & (np.abs(g - b) < 75.0)
    row_ratio = cyan.mean(axis=1)
    divs = np.where(row_ratio >= 0.25)[0]
    clusters: list[tuple[int, int]] = []
    for y in divs:
        if y < h * 0.04 or y > h * 0.96:
            continue
        if not clusters or y > clusters[-1][1] + 4:
            clusters.append((int(y), int(y)))
        else:
            clusters[-1] = (clusters[-1][0], int(y))

    row_imgs: list[Image.Image] = []
    if len(clusters) == rows - 1:
        y0 = 0
        for s, e in clusters:
            row_imgs.append(img.crop((0, y0, w, max(y0 + 1, s - 3))))
            y0 = min(h - 1, e + 4)
        row_imgs.append(img.crop((0, y0, w, h)))
    else:
        step = h / rows
        for r_i in range(rows):
            row_imgs.append(
                img.crop(
                    (
                        0,
                        int(round(r_i * step)) + (4 if r_i > 0 else 0),
                        w,
                        int(round((r_i + 1) * step)) - (4 if r_i < rows - 1 else 0),
                    )
                )
            )
    out: list[Image.Image] = []
    for rim in row_imgs:
        out.extend(_split_cyan_grid_variable(rim, cols))
    return out


def _clean_cell(cell: Image.Image, keep_largest: bool = False) -> np.ndarray:
    cut = _strict_magenta_key(cell)
    arr = np.array(cut, dtype=np.uint8)
    rim = np.zeros(arr.shape[:2], dtype=bool)
    rim[:3, :] = True
    rim[-3:, :] = True
    rim[:, :3] = True
    rim[:, -3:] = True
    cyan_rim = rim & (arr[:, :, 0] < 130) & (arr[:, :, 1] > 150) & (arr[:, :, 2] > 150)
    arr[cyan_rim, 3] = 0
    arr = _drop_tiny_islands(arr, min_area=12)
    if keep_largest:
        mask = arr[:, :, 3] >= 128
        lbl, cnt = ndimage.label(mask)
        if cnt > 1:
            sizes = ndimage.sum(mask, lbl, range(1, cnt + 1))
            best = int(np.argmax(sizes)) + 1
            arr[lbl != best, 3] = 0
    return arr


def _place_anchored_card(
    arr: np.ndarray,
    scale: float,
    anchor_y_mode: str,
    target_y: int,
    target_cx: int = HEAD_CX,
    center_mode: str = "mean",
) -> Image.Image:
    ys, xs = np.where(arr[:, :, 3] >= 128)
    if len(xs) == 0:
        return Image.new("RGBA", (CARD_W, CARD_H), (0, 0, 0, 0))
    x0, x1 = int(xs.min()), int(xs.max()) + 1
    y0, y1 = int(ys.min()), int(ys.max()) + 1
    crop = Image.fromarray(arr[y0:y1, x0:x1], mode="RGBA")
    nw = max(1, int(round(crop.width * scale)))
    nh = max(1, int(round(crop.height * scale)))
    resized = crop.resize((nw, nh), Image.Resampling.BOX)

    if center_mode == "bbox":
        sub_cx = nw / 2.0
    else:
        sub_cx = float((xs - x0).mean()) * scale
    px = int(round(target_cx - sub_cx))

    if anchor_y_mode == "top":
        py = target_y
    elif anchor_y_mode == "bottom":
        py = target_y - nh
    else:
        py = target_y - nh // 2

    canvas = Image.new("RGBA", (CARD_W, CARD_H), (0, 0, 0, 0))
    canvas.paste(resized, (px, py))
    return _quantize_pixel_art(canvas, max_colors=48, opaque=False)


def _ingest_walk_4x4(raw_path: Path, out_path: Path) -> None:
    if not raw_path.exists():
        return
    im = _remove_sparkle_in_box(Image.open(raw_path), y_frac=(0.82, 0.99), x_frac=(0.84, 0.99))
    im = _strip_cyan_border(im)
    cells = _split_grid(im, 4, 4)

    cleaned: list[np.ndarray] = []
    cw_med = int(np.median([c.width for c in cells]))
    ch_med = int(np.median([c.height for c in cells]))
    ux0, uy0, ux1, uy1 = cw_med, ch_med, 0, 0
    for c in cells:
        nc = c.resize((cw_med, ch_med), Image.Resampling.NEAREST) if c.size != (cw_med, ch_med) else c
        arr = _clean_cell(nc, keep_largest=True)
        cleaned.append(arr)
        ys, xs = np.where(arr[:, :, 3] >= 128)
        if len(xs):
            ux0 = min(ux0, int(xs.min()))
            uy0 = min(uy0, int(ys.min()))
            ux1 = max(ux1, int(xs.max()) + 1)
            uy1 = max(uy1, int(ys.max()) + 1)

    tile = 32
    crop_w, crop_h = max(1, ux1 - ux0), max(1, uy1 - uy0)
    # Leave ~5px headroom above chibi skull so tall walk hats (Cone Head, Top Hat) never clip
    scale = min((tile - 4) / crop_w, (tile - 6) / crop_h, 1.0)
    nw = max(1, int(round(crop_w * scale)))
    nh = max(1, int(round(crop_h * scale)))
    ox = (tile - nw) // 2
    oy = tile - 1 - nh

    sheet = Image.new("RGBA", (tile * 4, tile * 4), (0, 0, 0, 0))
    for i, arr in enumerate(cleaned[:16]):
        r, c = divmod(i, 4)
        crop = Image.fromarray(arr[uy0:uy1, ux0:ux1], mode="RGBA")
        res = crop.resize((nw, nh), Image.Resampling.BOX)
        sheet.paste(res, (c * tile + ox, r * tile + oy))
    _quantize_pixel_art(sheet, max_colors=48, opaque=False).save(out_path)


def _ingest_walk_hat_4x4(raw_path: Path, out_path: Path, hat_id: str) -> None:
    if not raw_path.exists():
        return
    im = _strip_cyan_border(Image.open(raw_path))
    cells = _split_grid(im, 4, 4)

    cleaned: list[np.ndarray] = []
    cw_med = int(np.median([c.width for c in cells]))
    ch_med = int(np.median([c.height for c in cells]))
    for idx, c in enumerate(cells[:16]):
        nc = c.resize((cw_med, ch_med), Image.Resampling.NEAREST) if c.size != (cw_med, ch_med) else c
        arr = _clean_cell(nc, keep_largest=True)
        # Clean isolated Gemini sparkle watermark in cell 15 (bottom-right) if separated
        if idx == 15:
            lbl, cnt = ndimage.label(arr[:, :, 3] >= 128)
            if cnt > 1:
                sizes = ndimage.sum(arr[:, :, 3] >= 128, lbl, range(1, cnt + 1))
                best = int(np.argmax(sizes)) + 1
                arr[lbl != best, 3] = 0
        cleaned.append(arr)

    # Target chibi skull top_y ~= 5, brow_y ~= 11, skull_w ~= 17..18 inside 32x32
    tile = 32
    target_widths = {
        "visor": 17,
        "cap": 19,
        "beanie": 19,
        "beret": 22,
        "tophat": 17,
        "cone": 16,
    }
    anchor_bottoms = {
        "visor": 13,   # sits across eyes/brow
        "cap": 13,     # hugs temples cleanly
        "beanie": 13,  # wraps down smoothly
        "beret": 12,   # wide brim sits cleanly above eyes
        "tophat": 11,  # brim rests atop brow
        "cone": 10,    # sits cleanly without hiding eyes
    }
    tw = target_widths.get(hat_id, 18)
    bot_y = anchor_bottoms.get(hat_id, 11)

    # Compute common uniform scale from row 0 col 0 so animation bob stays proportional
    ux0, uy0, ux1, uy1 = cw_med, ch_med, 0, 0
    for arr in cleaned:
        ys, xs = np.where(arr[:, :, 3] >= 128)
        if len(xs):
            ux0 = min(ux0, int(xs.min()))
            uy0 = min(uy0, int(ys.min()))
            ux1 = max(ux1, int(xs.max()) + 1)
            uy1 = max(uy1, int(ys.max()) + 1)
    union_w = max(1, ux1 - ux0)
    scale = tw / union_w

    sheet = Image.new("RGBA", (tile * 4, tile * 4), (0, 0, 0, 0))
    for i, arr in enumerate(cleaned):
        r, c = divmod(i, 4)
        ys, xs = np.where(arr[:, :, 3] >= 128)
        if len(xs) == 0:
            continue
        x0, x1 = int(xs.min()), int(xs.max()) + 1
        y0, y1 = int(ys.min()), int(ys.max()) + 1
        crop = Image.fromarray(arr[y0:y1, x0:x1], mode="RGBA")
        nw = max(1, int(round(crop.width * scale)))
        nh = max(1, int(round(crop.height * scale)))
        res = crop.resize((nw, nh), Image.Resampling.BOX)
        ox = (tile - nw) // 2
        # Step frames (cols 1 & 3) step 1px up gently to match chibi walk bob
        bob = -1 if c in (1, 3) else 0
        py = max(0, bot_y - nh + bob)
        sheet.paste(res, (c * tile + ox, r * tile + py))
    _quantize_pixel_art(sheet, max_colors=48, opaque=False).save(out_path)


def main() -> None:
    PUB_LAYERS.mkdir(parents=True, exist_ok=True)
    saved = 0

    # 1. Core + Bonus Bald Base Cards (Boy + Girl, 160x224, exact crown y=44 & foot bottom=216)
    base_batches = [
        ("base_core_card_3x1.jpg", ("ace", "trailblazer", "ranger"), 172 / 491.0),
        ("base_bonus_card_3x1.jpg", ("skater", "scholar", "camper"), 172 / 487.0),
        ("base_girl_core_card_3x1.jpg", ("girl_ace", "girl_trailblazer", "girl_ranger"), 172 / 484.0),
        ("base_girl_bonus_card_3x1.jpg", ("girl_skater", "girl_scholar", "girl_camper"), 172 / 485.0),
    ]
    for fn, names, scale in base_batches:
        p = RAW_LAYERS / fn
        if not p.exists():
            continue
        im = _strip_cyan_border(Image.open(p))
        cells = _split_grid(im, 3, 1)
        for name, cell in zip(names, cells):
            arr = _clean_cell(cell, keep_largest=False)
            # Remove pale isolated Gemini corner sparkle (never touch dark-outlined boots)
            ch_c, cw_c = arr.shape[:2]
            lbl, cnt = ndimage.label(arr[:, :, 3] >= 128)
            for lid in range(1, cnt + 1):
                comp = lbl == lid
                ys_l, xs_l = np.where(comp)
                if len(xs_l) < 600 and xs_l.mean() > cw_c * 0.78 and ys_l.mean() > ch_c * 0.78:
                    cr, cg, cb = arr[comp, 0].mean(), arr[comp, 1].mean(), arr[comp, 2].mean()
                    if min(cr, cb) - cg > 18.0:
                        arr[comp, 3] = 0
            card_im = _place_anchored_card(arr, scale=scale, anchor_y_mode="top", target_y=HEAD_TOP_Y)
            card_im.save(PUB_LAYERS / f"card_base_{name}.png")
            saved += 1

    # 2. Hair Overlays Card (4x1 -> spiky, bob, wavy, ponytail)
    hair_p = RAW_LAYERS / "hair_card_4x1.jpg"
    if hair_p.exists():
        im = _remove_sparkle_in_box(Image.open(hair_p), y_frac=(0.70, 0.98), x_frac=(0.85, 0.99))
        im = _strip_cyan_border(im)
        cells = _split_grid(im, 4, 1)
        for hid, cell in zip(("spiky", "bob", "wavy", "ponytail"), cells):
            arr = _clean_cell(cell, keep_largest=False)
            hair_scale = 0.205
            target_y = HEAD_TOP_Y - 5 if hid in ("spiky", "ponytail") else HEAD_TOP_Y - 2
            # Asymmetric ponytail drapes right, so anchor head center slightly right of bbox mean
            cx = HEAD_CX + 5 if hid == "ponytail" else HEAD_CX
            card_im = _place_anchored_card(
                arr,
                scale=hair_scale,
                anchor_y_mode="top",
                target_y=target_y,
                target_cx=cx,
            )
            card_im.save(PUB_LAYERS / f"card_hair_{hid}.png")
            saved += 1

    # 3. Standard Hats Card (4x1 -> cap, beanie, beret, visor)
    std_p = RAW_LAYERS / "hats_std_card_4x1.jpg"
    if std_p.exists():
        im = _remove_sparkle_in_box(Image.open(std_p), y_frac=(0.72, 0.98), x_frac=(0.85, 0.99))
        im = _strip_cyan_border(im)
        cells = _split_grid(im, 4, 1)
        for hid, cell in zip(("cap", "beanie", "beret", "visor"), cells):
            arr = _clean_cell(cell, keep_largest=True)
            hat_scale = 0.235 if hid != "beret" else 0.215
            anchor_bottom = HEAD_TOP_Y + (16 if hid == "beret" else 14 if hid == "visor" else 13)
            card_im = _place_anchored_card(arr, scale=hat_scale, anchor_y_mode="bottom", target_y=anchor_bottom)
            card_im.save(PUB_LAYERS / f"card_hat_{hid}.png")
            saved += 1

    # 4. Funny Hats Card (4x2 -> cone, tophat, banana, crown, propeller, magikarp, frog, tinfoil)
    fun_p = RAW_LAYERS / "hats_fun_card_4x2.jpg"
    if fun_p.exists():
        im = _remove_sparkle_in_box(Image.open(fun_p), y_frac=(0.78, 0.99), x_frac=(0.85, 0.99))
        im = _strip_cyan_border(im)
        cells = _split_grid(im, 4, 2)
        fun_ids = ("cone", "tophat", "banana", "crown", "propeller", "magikarp", "frog", "tinfoil")
        for hid, cell in zip(fun_ids, cells):
            arr = _clean_cell(cell, keep_largest=True)
            hat_scale = 0.215
            anchor_bottom = HEAD_TOP_Y + (17 if hid in ("frog", "magikarp", "propeller") else 13)
            card_im = _place_anchored_card(arr, scale=hat_scale, anchor_y_mode="bottom", target_y=anchor_bottom)
            card_im.save(PUB_LAYERS / f"card_hat_{hid}.png")
            saved += 1

    # 5. Walk Base 4x4 sheets (Boy + Girl Core 3)
    for prefix in ("walk_base", "walk_base_girl"):
        for arch in ("ace", "trailblazer", "ranger"):
            wp = RAW_LAYERS / f"{prefix}_{arch}_4x4.jpg"
            if wp.exists():
                _ingest_walk_4x4(wp, PUB_LAYERS / f"{prefix}_{arch}.png")
                saved += 1

    # 5b. Walk Hat 4x4 sheets (Cap, Beanie, Safari/Beret, Visor, Cone Head, Top Hat)
    walk_hats = ("cap", "beanie", "beret", "visor", "cone", "tophat")
    for hid in walk_hats:
        hp = RAW_LAYERS / f"walk_hat_{hid}_4x4.jpg"
        if hp.exists():
            _ingest_walk_hat_4x4(hp, PUB_LAYERS / f"walk_hat_{hid}.png", hat_id=hid)
            saved += 1

    # 6. Composite alignment preview sheet (Card combos + Walk Hat combos)
    w_sheet = Image.new("RGBA", (128 * 3, 128 * 2), (241, 245, 249, 255))
    for i, hid in enumerate(walk_hats):
        r, c = divmod(i, 3)
        base_name = "walk_base_ace.png" if i % 2 == 0 else "walk_base_girl_trailblazer.png"
        wb = Image.open(PUB_LAYERS / base_name).convert("RGBA")
        wh = Image.open(PUB_LAYERS / f"walk_hat_{hid}.png").convert("RGBA")
        wb.alpha_composite(wh)
        w_sheet.alpha_composite(wb, (c * 128, r * 128))
    w_sheet.save(ROOT / "assets/walk_layers_combo_preview.png")

    preview_combos = [
        ("ace", "spiky", "cap"),
        ("trailblazer", "bob", "beanie"),
        ("girl_ace", "wavy", "beret"),
        ("girl_trailblazer", "ponytail", "cone"),
        ("scholar", "ponytail", "tophat"),
        ("girl_skater", "bob", "banana"),
        ("girl_scholar", "wavy", "magikarp"),
        ("girl_camper", "ponytail", "frog"),
    ]
    sheet = Image.new("RGBA", (CARD_W * 4, CARD_H * 2), (241, 245, 249, 255))
    for i, (b_id, h_id, g_id) in enumerate(preview_combos):
        r, c = divmod(i, 4)
        base_im = Image.open(PUB_LAYERS / f"card_base_{b_id}.png").convert("RGBA")
        hair_im = Image.open(PUB_LAYERS / f"card_hair_{h_id}.png").convert("RGBA")
        hat_im = Image.open(PUB_LAYERS / f"card_hat_{g_id}.png").convert("RGBA")
        combo = base_im.copy()
        combo.alpha_composite(hair_im)
        combo.alpha_composite(hat_im)
        sheet.alpha_composite(combo, (c * CARD_W, r * CARD_H))
    sheet.save(ROOT / "assets/custom_layers_combo_preview.png")
    print(f"Ingested {saved} modular layer files -> {PUB_LAYERS} (preview: assets/custom_layers_combo_preview.png)")


if __name__ == "__main__":
    main()
