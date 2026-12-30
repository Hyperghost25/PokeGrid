"""Ingest uploaded HUD assets (assets/raw_hud_zip/hud/) and extract pokefirered UI/creature/item sprites."""

from __future__ import annotations

import json
from pathlib import Path
import shutil

import numpy as np
from PIL import Image

from convert_firered import convert_all
from ingest_assets import (
    _drop_tiny_islands,
    _quantize_pixel_art,
    _remove_gemini_watermark,
    _remove_magenta_background,
    _split_cyan_grid,
)


def _load_jasc_pal(pal_path: Path) -> list[tuple[int, int, int]]:
    lines = [l.strip() for l in pal_path.read_text(encoding="utf-8").splitlines() if l.strip()]
    n = int(lines[2])
    return [tuple(int(x) for x in lines[3 + i].split()[:3]) for i in range(n)]


def _apply_jasc_pal(im: Image.Image, cols: list[tuple[int, int, int]], transparent_idx0: bool = True) -> Image.Image:
    pal_im = im.convert("P")
    p = list(pal_im.getpalette() or [0] * (256 * 3))
    for i, (r, g, b) in enumerate(cols):
        if i * 3 + 2 < len(p):
            p[i * 3 : i * 3 + 3] = [r, g, b]
    pal_im.putpalette(p)
    rgba = pal_im.convert("RGBA")
    if transparent_idx0:
        arr = np.array(rgba, dtype=np.uint8)
        arr[np.array(im) == 0, 3] = 0
        return Image.fromarray(arr, mode="RGBA")
    return rgba


def _clear_top_left_bg(im: Image.Image) -> Image.Image:
    arr = np.array(im.convert("RGBA"), dtype=np.uint8)
    bg = arr[0, 0, :3]
    is_bg = np.all(arr[:, :, :3] == bg, axis=2)
    arr[is_bg, 3] = 0
    return Image.fromarray(arr, mode="RGBA")


def _crop_and_resize(cell: Image.Image, target_w: int, target_h: int, max_colors: int = 24, keep_aspect: bool = True) -> Image.Image:
    arr = _drop_tiny_islands(np.array(cell, dtype=np.uint8), min_area=18)
    ys, xs = np.where(arr[:, :, 3] >= 128)
    if len(xs) == 0 or len(ys) == 0:
        return Image.new("RGBA", (target_w, target_h), (0, 0, 0, 0))
    tight = Image.fromarray(arr[int(ys.min()) : int(ys.max()) + 1, int(xs.min()) : int(xs.max()) + 1], mode="RGBA")
    if not keep_aspect:
        scaled = tight.resize((target_w, target_h), Image.Resampling.BOX)
        return _quantize_pixel_art(scaled, max_colors=max_colors, opaque=False)

    cw, ch = tight.size
    scale = min(target_w / cw, target_h / ch)
    nw = max(1, int(round(cw * scale)))
    nh = max(1, int(round(ch * scale)))
    scaled = _quantize_pixel_art(tight.resize((nw, nh), Image.Resampling.BOX), max_colors=max_colors, opaque=False)
    canvas = Image.new("RGBA", (target_w, target_h), (0, 0, 0, 0))
    canvas.paste(scaled, ((target_w - nw) // 2, (target_h - nh) // 2))
    return canvas


def _clean_dialogue_panel(raw_path: Path, target_w: int, target_h: int) -> Image.Image:
    """Split 3x1 cyan-divided dialogue window into clean seamless left+mid+right frame with zero divider ticks."""
    img, _ = _remove_gemini_watermark(Image.open(raw_path))
    cells, detected = _split_cyan_grid(img, 3)
    if detected and len(cells) == 3:
        c0, _ = _remove_magenta_background(cells[0])
        c2, _ = _remove_magenta_background(cells[2])
        # Stitch left cap + right cap cleanly into a seamless 9-slice-ready box
        a0 = _drop_tiny_islands(np.array(c0, dtype=np.uint8), min_area=20)
        a2 = _drop_tiny_islands(np.array(c2, dtype=np.uint8), min_area=20)
        y0s, x0s = np.where(a0[:, :, 3] >= 128)
        y2s, x2s = np.where(a2[:, :, 3] >= 128)
        t0 = Image.fromarray(a0[int(y0s.min()) : int(y0s.max()) + 1, int(x0s.min()) : int(x0s.max()) + 1], "RGBA")
        t2 = Image.fromarray(a2[int(y2s.min()) : int(y2s.max()) + 1, int(x2s.min()) : int(x2s.max()) + 1], "RGBA")
        h_box = min(t0.height, t2.height)
        t0 = t0.resize((t0.width, h_box), Image.Resampling.NEAREST)
        t2 = t2.resize((t2.width, h_box), Image.Resampling.NEAREST)
        stitched = Image.new("RGBA", (t0.width + t2.width - 20, h_box), (0, 0, 0, 0))
        stitched.paste(t0.crop((0, 0, t0.width - 10, h_box)), (0, 0))
        stitched.paste(t2.crop((10, 0, t2.width, h_box)), (t0.width - 10, 0))
        return _crop_and_resize(stitched, target_w, target_h, max_colors=24, keep_aspect=False)
    cutout, _ = _remove_magenta_background(img)
    return _crop_and_resize(cutout, target_w, target_h, max_colors=24, keep_aspect=False)


def _clean_panel(raw_path: Path, target_w: int, target_h: int) -> Image.Image:
    img, _ = _remove_gemini_watermark(Image.open(raw_path))
    cutout, _ = _remove_magenta_background(img)
    return _crop_and_resize(cutout, target_w, target_h, max_colors=24, keep_aspect=False)


def _clean_grid_cells(raw_path: Path, cols: int, cell_w: int, cell_h: int, keep_aspect: bool = True) -> list[Image.Image]:
    img, _ = _remove_gemini_watermark(Image.open(raw_path))
    cells, _ = _split_cyan_grid(img, cols)
    out = []
    for cell in cells:
        cutout, _ = _remove_magenta_background(cell)
        out.append(_crop_and_resize(cutout, cell_w, cell_h, max_colors=24, keep_aspect=keep_aspect))
    return out


def _compose_strip(cells: list[Image.Image]) -> Image.Image:
    w, h = cells[0].size
    strip = Image.new("RGBA", (w * len(cells), h), (0, 0, 0, 0))
    for i, c in enumerate(cells):
        strip.paste(c, (i * w, 0))
    return strip


def main() -> None:
    hud_raw = Path("assets/raw_hud_zip/hud")
    out_dir = Path("assets/processed/hud")
    client_ui_dir = Path("client/public/assets/ui")
    out_dir.mkdir(parents=True, exist_ok=True)
    client_ui_dir.mkdir(parents=True, exist_ok=True)

    saved_items: list[tuple[str, Image.Image]] = []

    # 1. Panels & Frames (clean cutouts preserving corners for CSS/Canvas rendering)
    dlg = _clean_dialogue_panel(hud_raw / "ui_window_dialogue.png", 160, 54)
    dlg.save(out_dir / "ui_window_dialogue.png")
    saved_items.append(("ui_window_dialogue", dlg))

    panels = [
        ("ui_zone_banner", hud_raw / "ui_zone_banner.png", 192, 48),
        ("ui_battle_textbox", hud_raw / "ui_battle_textbox.png", 240, 48),
        ("ui_healthbox_player", hud_raw / "ui_healthbox_player.png", 136, 48),
        ("ui_healthbox_enemy", hud_raw / "ui_healthbox_enemy.png", 136, 40),
        ("ui_party_slot", hud_raw / "ui_party_slot.png", 192, 40),
    ]
    for name, src, tw, th in panels:
        im = _clean_panel(src, tw, th)
        # Erase static baked-in HP bar slots inside healthbox/party templates so dynamic CSS HP bars never double-up
        if name == "ui_healthbox_player":
            arr = np.array(im, dtype=np.uint8)
            arr[23:37, 34:127] = arr[12, 60]  # cream interior [252, 247, 218, 255]
            im = Image.fromarray(arr, "RGBA")
        elif name == "ui_healthbox_enemy":
            arr = np.array(im, dtype=np.uint8)
            arr[19:31, 26:121] = arr[12, 60]  # cream interior
            im = Image.fromarray(arr, "RGBA")
        elif name == "ui_party_slot":
            arr = np.array(im, dtype=np.uint8)
            arr[23:34, 92:184] = arr[16, 120]  # teal interior
            im = Image.fromarray(arr, "RGBA")
        im.save(out_dir / f"{name}.png")
        saved_items.append((name, im))

    # 2. Multi-cell strips -> individual sprites + combined strip
    grid_specs = [
        ("ui_capsules", hud_raw / "ui_capsules_4x1.png", 4, 28, 28, ["standard", "great", "ultra", "master"], True),
        ("ui_status", hud_raw / "ui_status_badges_6x1.png", 6, 32, 16, ["psn", "par", "slp", "frz", "brn", "fnt"], True),
        ("ui_btn", hud_raw / "ui_overworld_buttons_4x1.png", 4, 36, 36, ["party", "bag", "trainer", "compass"], True),
        ("ui_badge", hud_raw / "ui_icon_grid.png", 8, 32, 32, ["flame", "tide", "leaf", "spark", "stone", "gale", "frost", "crown"], True),
        ("ui_widget", hud_raw / "4×1 Battle UI Widgets Strip.png", 4, 48, 32, ["cmd_box", "arrow_right", "arrow_down", "exp_track"], True),
        ("ui_hpstate", hud_raw / "4×1 Battle HP States & Caught Indicator Strip.png", 4, 64, 24, ["hp_empty", "hp_yellow", "hp_red", "caught_ball"], True),
        ("ui_partystate", hud_raw / "4×1 Party Menu States & Indicators Strip.png", 4, 64, 24, ["slot_fainted", "hp_empty", "exp_blue", "gender_item"], True),
    ]
    for prefix, src, cols, cw, ch, names, keep_asp in grid_specs:
        cells = _clean_grid_cells(src, cols, cw, ch, keep_aspect=keep_asp)
        strip = _compose_strip(cells)
        strip.save(out_dir / f"{prefix}_strip.png")
        saved_items.append((f"{prefix}_strip", strip))
        for sub_name, cell_im in zip(names, cells):
            cell_im.save(out_dir / f"{prefix}_{sub_name}.png")

    # 3. Extract all pokefirered Pokemon sprites, item icons, and engine data via generic converter
    db = convert_all()

    # Copy processed HUD panel assets into client/public/assets/ui/ (preserving converted pokemon/items)
    client_ui_dir.mkdir(parents=True, exist_ok=True)
    for item_path in out_dir.iterdir():
        dst = client_ui_dir / item_path.name
        if item_path.is_dir():
            shutil.copytree(item_path, dst, dirs_exist_ok=True)
        else:
            shutil.copy2(item_path, dst)

    # Bag & Trainer Icon from pokefirered (interface/region_map overlays)
    item_dir = out_dir / "items"
    item_dir.mkdir(parents=True, exist_ok=True)
    bag_im = _apply_jasc_pal(
        Image.open("pokefirered/graphics/interface/bag_male.png"),
        _load_jasc_pal(Path("pokefirered/graphics/interface/bag.pal")),
        transparent_idx0=True,
    ).crop((0, 0, 64, 64))
    bag_im.save(item_dir / "bag_male.png")
    bag_im.save(client_ui_dir / "items" / "bag_male.png")

    trainer_face = _apply_jasc_pal(
        Image.open("pokefirered/graphics/region_map/player_icon_red.png"),
        _load_jasc_pal(Path("pokefirered/graphics/region_map/player_icon_red.pal")),
        transparent_idx0=True,
    )
    trainer_face.save(item_dir / "trainer_face.png")
    trainer_face.save(client_ui_dir / "items" / "trainer_face.png")

    # Render contact preview sheet over checkerboard
    cols = 3
    cw, ch = 320, 140
    rows = (len(saved_items) + cols - 1) // cols
    sheet = Image.new("RGBA", (cols * cw, rows * ch), (24, 32, 46, 255))
    from PIL import ImageDraw
    d = ImageDraw.Draw(sheet)
    for i, (label, im) in enumerate(saved_items):
        r, c = divmod(i, cols)
        x0, y0 = c * cw, r * ch
        # Draw subtle checkerboard in preview box
        bx, by, bw, bh = x0 + 10, y0 + 24, cw - 20, ch - 32
        chk = np.zeros((bh, bw, 3), dtype=np.uint8)
        g = ((np.arange(bh)[:, None] // 8) + (np.arange(bw)[None, :] // 8)) % 2
        chk[g == 0] = (45, 55, 72)
        chk[g == 1] = (34, 42, 56)
        sheet.paste(Image.fromarray(chk, "RGB").convert("RGBA"), (bx, by))
        vis = im.copy()
        vis.thumbnail((bw - 8, bh - 8), Image.Resampling.NEAREST)
        sheet.alpha_composite(vis, (bx + (bw - vis.width) // 2, by + (bh - vis.height) // 2))
        d.text((x0 + 10, y0 + 6), f"{label} ({im.width}x{im.height})", fill=(226, 232, 240, 255))

    sheet.save("assets/hud_ingested_preview.png")
    print(f"Ingested {len(saved_items)} HUD components + {len(db['species'])} pokefirered Pokemon + {len(db['items'])} items -> {client_ui_dir}")


if __name__ == "__main__":
    main()
