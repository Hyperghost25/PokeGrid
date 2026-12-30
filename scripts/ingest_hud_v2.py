"""Ingest v2 UI redesign assets from assets/raw_hud_v2/ into assets/processed/hud_v2/ and client/public/assets/ui/v2/."""

from __future__ import annotations

from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage

from ingest_assets import (
    _drop_tiny_islands,
    _quantize_pixel_art,
    _remove_magenta_background,
)


def _remove_sparkle_in_box(
    img: Image.Image,
    y_frac: tuple[float, float] = (0.72, 0.99),
    x_frac: tuple[float, float] = (0.76, 0.99),
    horiz_copy: bool = False,
) -> Image.Image:
    """Detect and cleanly inpaint the subtle 4-point Gemini sparkle watermark."""
    rgba = np.array(img.convert("RGBA"), dtype=np.uint8)
    rgb = rgba[:, :, :3].astype(np.float32)
    h, w, _ = rgb.shape
    y0, y1 = int(y_frac[0] * h), int(y_frac[1] * h)
    x0, x1 = int(x_frac[0] * w), int(x_frac[1] * w)
    if y1 <= y0 + 8 or x1 <= x0 + 8:
        return img

    roi = rgb[y0:y1, x0:x1]
    k = max(21, (min(h, w) // 16) | 1)
    bg_est = ndimage.median_filter(roi, size=(k, k, 1))
    diff = np.abs(roi - bg_est).mean(axis=2)

    lum = roi.mean(axis=2)
    is_magenta = (roi[:, :, 0] > 160) & (roi[:, :, 2] > 160) & (roi[:, :, 1] < 110)
    is_cyan = (roi[:, :, 0] < 120) & (roi[:, :, 1] > 155) & (roi[:, :, 2] > 155)
    lifted = (diff > 3.5) & (lum > 45.0) & (~is_magenta) & (~is_cyan)

    labeled, cnt = ndimage.label(lifted)
    sparkle_mask = np.zeros((y1 - y0, x1 - x0), dtype=bool)
    found = False
    for lbl in range(1, cnt + 1):
        comp = labeled == lbl
        area = int(comp.sum())
        if area < 35 or area > 8000:
            continue
        ys, xs = np.where(comp)
        bw, bh = int(xs.max() - xs.min() + 1), int(ys.max() - ys.min() + 1)
        aspect = bw / max(1, bh)
        fill = area / max(1, bw * bh)
        if 0.65 <= aspect <= 1.50 and 0.12 <= fill <= 0.62:
            sparkle_mask |= comp
            found = True

    if not found:
        return img

    dilated = ndimage.binary_dilation(sparkle_mask, structure=np.ones((9, 9), dtype=bool))
    cleaned_roi = roi.copy()
    if horiz_copy:
        ys, xs = np.where(dilated)
        for ry, rx in zip(ys, xs):
            src_x = max(0, x0 + rx - 72)
            cleaned_roi[ry, rx] = rgb[y0 + ry, src_x]
    else:
        _, indices = ndimage.distance_transform_edt(dilated, return_indices=True)
        cleaned_roi[dilated] = roi[indices[0][dilated], indices[1][dilated]]

    rgba[y0:y1, x0:x1, :3] = np.clip(cleaned_roi, 0, 255).astype(np.uint8)
    return Image.fromarray(rgba, mode="RGBA")


def _strip_cyan_border(img: Image.Image) -> Image.Image:
    """Trim any pure-cyan outer border lines + JPEG anti-aliased edge."""
    arr = np.array(img.convert("RGB"), dtype=np.float32)
    h, w, _ = arr.shape
    cyan = (arr[:, :, 0] < 135.0) & (arr[:, :, 1] > 150.0) & (arr[:, :, 2] > 150.0)
    row_ratio = cyan.mean(axis=1)
    col_ratio = cyan.mean(axis=0)

    y0 = 0
    while y0 < h // 4 and row_ratio[y0] > 0.20:
        y0 += 1
    y1 = h
    while y1 > (3 * h) // 4 and row_ratio[y1 - 1] > 0.20:
        y1 -= 1
    x0 = 0
    while x0 < w // 6 and col_ratio[x0] > 0.20:
        x0 += 1
    x1 = w
    while x1 > (5 * w) // 6 and col_ratio[x1 - 1] > 0.20:
        x1 -= 1
    return img.crop((min(x0 + 3, w // 4), min(y0 + 3, h // 4), max(x1 - 3, (3 * w) // 4), max(y1 - 3, (3 * h) // 4)))


def _split_cyan_grid_variable(img: Image.Image, cols: int) -> list[Image.Image]:
    """Detect exact vertical #00FFFF cyan divider lines and pad trim around JPEG fringe."""
    rgb = np.array(img.convert("RGB"), dtype=np.float32)
    h, w, _ = rgb.shape
    r, g, b = rgb[:, :, 0], rgb[:, :, 1], rgb[:, :, 2]

    cyan_px = (r < 135.0) & (g > 150.0) & (b > 150.0) & (np.abs(g - b) < 75.0)
    col_ratio = cyan_px.mean(axis=0)
    div_cols = np.where(col_ratio >= 0.25)[0]

    clusters: list[tuple[int, int]] = []
    for c in div_cols:
        if not clusters or c > clusters[-1][1] + 4:
            clusters.append((int(c), int(c)))
        else:
            clusters[-1] = (clusters[-1][0], int(c))

    inner_divs = [cl for cl in clusters if cl[0] > w * 0.04 and cl[1] < w * 0.96]

    if len(inner_divs) == cols - 1:
        bounds = [0]
        cells = []
        for start, end in inner_divs:
            cells.append(img.crop((bounds[-1], 0, max(bounds[-1] + 1, start - 3), h)))
            bounds.append(min(w - 1, end + 4))
        cells.append(img.crop((bounds[-1], 0, w, h)))
    else:
        step = w / cols
        cells = [
            img.crop((int(round(i * step)) + (4 if i > 0 else 0), 0, int(round((i + 1) * step)) - (4 if i < cols - 1 else 0), h))
            for i in range(cols)
        ]

    return cells


def _keep_largest_component(img: Image.Image) -> Image.Image:
    """Keep only the primary connected UI component (eliminates stray 1px JPEG divider fragments)."""
    arr = np.array(img.convert("RGBA"), dtype=np.uint8)
    mask = arr[:, :, 3] >= 128
    labeled, cnt = ndimage.label(mask)
    if cnt <= 1:
        return img
    sizes = ndimage.sum(mask, labeled, range(1, cnt + 1))
    best_lbl = int(np.argmax(sizes)) + 1
    arr[labeled != best_lbl, 3] = 0
    return Image.fromarray(arr, mode="RGBA")


def _tight_crop_rgba(img: Image.Image, min_area: int = 160, single_component: bool = True) -> Image.Image:
    if single_component:
        img = _keep_largest_component(img)
    arr = _drop_tiny_islands(np.array(img.convert("RGBA"), dtype=np.uint8), min_area=min_area)
    ys, xs = np.where(arr[:, :, 3] >= 128)
    if len(xs) == 0 or len(ys) == 0:
        return img
    return Image.fromarray(
        arr[int(ys.min()) : int(ys.max()) + 1, int(xs.min()) : int(xs.max()) + 1],
        mode="RGBA",
    )


def _resize_crisp(img: Image.Image, max_w: int, max_h: int | None = None, max_colors: int = 32, opaque: bool = False) -> Image.Image:
    cw, ch = img.size
    if max_h is None:
        scale = min(1.0, max_w / max(1, cw))
    else:
        scale = min(max_w / max(1, cw), max_h / max(1, ch), 1.0)
    nw = max(1, int(round(cw * scale)))
    nh = max(1, int(round(ch * scale)))
    resized = img.resize((nw, nh), Image.Resampling.BOX)
    return _quantize_pixel_art(resized, max_colors=max_colors, opaque=opaque)


def _clean_single_cutout(
    raw_path: Path,
    max_w: int,
    max_h: int | None = None,
    max_colors: int = 32,
    clean_sparkle: bool = True,
    sparkle_y: tuple[float, float] = (0.35, 0.96),
    sparkle_x: tuple[float, float] = (0.80, 0.98),
    horiz_copy: bool = False,
    single_component: bool = True,
) -> Image.Image:
    img = Image.open(raw_path)
    if clean_sparkle:
        img = _remove_sparkle_in_box(img, y_frac=sparkle_y, x_frac=sparkle_x, horiz_copy=horiz_copy)
    img = _strip_cyan_border(img)
    cutout, _ = _remove_magenta_background(img)
    tight = _tight_crop_rgba(cutout, single_component=single_component)
    return _resize_crisp(tight, max_w=max_w, max_h=max_h, max_colors=max_colors, opaque=False)


def _clean_grid_cutouts(
    raw_path: Path,
    cols: int,
    max_w: int,
    max_h: int | None = None,
    max_colors: int = 32,
    clean_sparkle: bool = False,
    sparkle_y: tuple[float, float] = (0.40, 0.95),
    sparkle_x: tuple[float, float] = (0.76, 0.98),
    horiz_copy: bool = False,
    single_component: bool = True,
) -> list[Image.Image]:
    img = Image.open(raw_path)
    if clean_sparkle:
        img = _remove_sparkle_in_box(img, y_frac=sparkle_y, x_frac=sparkle_x, horiz_copy=horiz_copy)
    img = _strip_cyan_border(img)
    cells = _split_cyan_grid_variable(img, cols)
    out: list[Image.Image] = []
    for cell in cells:
        cutout, _ = _remove_magenta_background(cell)
        tight = _tight_crop_rgba(cutout, single_component=single_component)
        out.append(_resize_crisp(tight, max_w=max_w, max_h=max_h, max_colors=max_colors, opaque=False))
    return out


def _extract_badge_pedestal_pair(cell: Image.Image) -> tuple[Image.Image, Image.Image]:
    arr = _drop_tiny_islands(np.array(cell.convert("RGBA"), dtype=np.uint8), min_area=400)
    mask = arr[:, :, 3] >= 128
    labeled, cnt = ndimage.label(mask)
    comps: list[tuple[int, int, int, int, int]] = []
    for lbl in range(1, cnt + 1):
        comp = labeled == lbl
        area = int(comp.sum())
        if area < 400:
            continue
        ys, xs = np.where(comp)
        comps.append((int(ys.min()), int(xs.min()), int(ys.max()), int(xs.max()), area))
    # Keep 2 largest components, then sort top-to-bottom / left-to-right (earned gold first, locked grey second)
    comps.sort(key=lambda t: t[4], reverse=True)
    top2 = sorted(comps[:2], key=lambda t: (t[0], t[1]))
    if len(top2) == 2:
        y0, x0, y1, x1, _ = top2[0]
        earned = Image.fromarray(arr[y0 : y1 + 1, x0 : x1 + 1], "RGBA")
        y0b, x0b, y1b, x1b, _ = top2[1]
        locked = Image.fromarray(arr[y0b : y1b + 1, x0b : x1b + 1], "RGBA")
        return _resize_crisp(earned, 64, 64, 24), _resize_crisp(locked, 64, 64, 24)
    w, h = cell.size
    return cell.crop((0, 0, w // 2, h)), cell.crop((w // 2, 0, w, h))


def _strict_magenta_key(img: Image.Image) -> Image.Image:
    """Chroma-key strict #FF00FF magenta without eating purple/lavender Pokemon sprites."""
    from collections import deque

    arr = np.array(img.convert("RGBA"), dtype=np.uint8)
    h, w, _ = arr.shape
    r = arr[:, :, 0].astype(np.float32)
    g = arr[:, :, 1].astype(np.float32)
    b = arr[:, :, 2].astype(np.float32)

    dist = np.sqrt((255.0 - r) ** 2 + g ** 2 + (255.0 - b) ** 2)
    mag_dom = np.minimum(r, b) - g

    # Flood-fill from cell edges for #FF00FF (+ mild JPEG ringing) and enclosed #FF00FF pockets
    bg_cand = (dist <= 78.0) & (mag_dom >= 90.0)
    visited = np.zeros((h, w), dtype=bool)
    q: deque[tuple[int, int]] = deque()
    for x in range(w):
        for y in (0, h - 1):
            if bg_cand[y, x] and not visited[y, x]:
                visited[y, x] = True
                q.append((y, x))
    for y in range(h):
        for x in (0, w - 1):
            if bg_cand[y, x] and not visited[y, x]:
                visited[y, x] = True
                q.append((y, x))
    while q:
        cy, cx = q.popleft()
        for dy, dx in ((-1, 0), (1, 0), (0, -1), (0, 1)):
            ny, nx = cy + dy, cx + dx
            if 0 <= ny < h and 0 <= nx < w and not visited[ny, nx] and bg_cand[ny, nx]:
                visited[ny, nx] = True
                q.append((ny, nx))

    bg = visited | ((dist <= 62.0) & (mag_dom >= 120.0))
    arr[bg, 3] = 0

    # Clean 2px semi-magenta JPEG edge halo adjacent to removed background (leaves opaque purple/red intact)
    adj_bg = ndimage.binary_dilation(bg, structure=np.ones((5, 5), dtype=bool)) & (~bg)
    lum = (r + g + b) / 3.0
    fringe = adj_bg & (mag_dom >= 32.0) & (dist <= 165.0) & (lum >= 45.0)
    arr[fringe, 3] = 0
    return Image.fromarray(arr, mode="RGBA")


def _extract_anim_strip_4x2(
    raw_path: Path,
    frame_size: int = 128,
    max_colors: int = 48,
) -> Image.Image:
    """Slice a 2x4 cyan-grid #FF00FF sprite sheet into an 8-frame horizontal RGBA strip."""
    img = _strip_cyan_border(Image.open(raw_path))
    rgb = np.array(img.convert("RGB"), dtype=np.float32)
    h, w, _ = rgb.shape
    r, g, b = rgb[:, :, 0], rgb[:, :, 1], rgb[:, :, 2]
    cyan_px = (r < 135.0) & (g > 150.0) & (b > 150.0) & (np.abs(g - b) < 75.0)
    row_ratio = cyan_px.mean(axis=1)
    mid_divs = [int(y) for y in np.where(row_ratio >= 0.25)[0] if h * 0.30 < y < h * 0.70]
    if mid_divs:
        y_top_end = max(1, mid_divs[0] - 4)
        y_bot_start = min(h - 1, mid_divs[-1] + 4)
    else:
        y_top_end = h // 2 - 4
        y_bot_start = h // 2 + 4

    rows = [img.crop((0, 0, w, y_top_end)), img.crop((0, y_bot_start, w, h))]
    raw_cells: list[Image.Image] = []
    for row_im in rows:
        raw_cells.extend(_split_cyan_grid_variable(row_im, 4))

    target_cw = int(np.median([c.width for c in raw_cells]))
    target_ch = int(np.median([c.height for c in raw_cells]))

    cleaned_cells: list[np.ndarray] = []
    ux0, uy0, ux1, uy1 = target_cw, target_ch, 0, 0
    for idx, cell in enumerate(raw_cells):
        norm_cell = cell.resize((target_cw, target_ch), Image.Resampling.NEAREST) if cell.size != (target_cw, target_ch) else cell
        cutout = _strict_magenta_key(norm_cell)
        arr = np.array(cutout, dtype=np.uint8)
        # Clear any residual cyan border within 3px of cell perimeter
        rim = np.zeros(arr.shape[:2], dtype=bool)
        rim[:3, :] = True
        rim[-3:, :] = True
        rim[:, :3] = True
        rim[:, -3:] = True
        cyan_rim = rim & (arr[:, :, 0] < 130) & (arr[:, :, 1] > 150) & (arr[:, :, 2] > 150)
        arr[cyan_rim, 3] = 0
        # On bottom-right cell (cell 7), strip isolated faint Gemini corner sparkle if disconnected from sprite
        if idx == 7:
            ch_c, cw_c = arr.shape[:2]
            labeled, cnt = ndimage.label(arr[:, :, 3] >= 128)
            if cnt > 1:
                sizes = ndimage.sum(arr[:, :, 3] >= 128, labeled, range(1, cnt + 1))
                main_lbl = int(np.argmax(sizes)) + 1
                for lbl in range(1, cnt + 1):
                    if lbl == main_lbl:
                        continue
                    comp = labeled == lbl
                    ys_c, xs_c = np.where(comp)
                    if ys_c.mean() > ch_c * 0.78 and xs_c.mean() > cw_c * 0.78:
                        # Remove only pale/magenta-tinted faint watermark components
                        cr = arr[comp, 0].mean()
                        cg = arr[comp, 1].mean()
                        cb = arr[comp, 2].mean()
                        if min(cr, cb) - cg > 18.0:
                            arr[comp, 3] = 0
        arr = _drop_tiny_islands(arr, min_area=6)
        cleaned_cells.append(arr)
        ys, xs = np.where(arr[:, :, 3] >= 128)
        if len(xs) and len(ys):
            ux0 = min(ux0, int(xs.min()))
            uy0 = min(uy0, int(ys.min()))
            ux1 = max(ux1, int(xs.max()) + 1)
            uy1 = max(uy1, int(ys.max()) + 1)

    if ux1 <= ux0 or uy1 <= uy0:
        ux0, uy0, ux1, uy1 = 0, 0, target_cw, target_ch

    crop_w = ux1 - ux0
    crop_h = uy1 - uy0
    scale = min((frame_size - 4) / max(1, crop_w), (frame_size - 4) / max(1, crop_h), 1.0)
    nw = max(1, int(round(crop_w * scale)))
    nh = max(1, int(round(crop_h * scale)))
    ox = (frame_size - nw) // 2
    oy = (frame_size - nh) // 2

    strip = Image.new("RGBA", (frame_size * len(cleaned_cells), frame_size), (0, 0, 0, 0))
    for i, arr in enumerate(cleaned_cells):
        frame_crop = Image.fromarray(arr[uy0:uy1, ux0:ux1], mode="RGBA")
        resized = frame_crop.resize((nw, nh), Image.Resampling.BOX)
        strip.paste(resized, (i * frame_size + ox, oy))

    return _quantize_pixel_art(strip, max_colors=max_colors, opaque=False)


def main() -> None:
    raw_dir = Path("assets/raw_hud_v2")
    proc_dir = Path("assets/processed/hud_v2")
    pub_dir = Path("client/public/assets/ui/v2")
    proc_dir.mkdir(parents=True, exist_ok=True)
    pub_dir.mkdir(parents=True, exist_ok=True)

    saved: list[tuple[str, Image.Image]] = []

    def save(name: str, im: Image.Image) -> None:
        im.save(proc_dir / f"{name}.png")
        im.save(pub_dir / f"{name}.png")
        saved.append((name, im))

    # 1. Zone banner
    save("ui_zone_banner", _clean_single_cutout(raw_dir / "ui_zone_banner_v2.jpg", 320, 96, 24, clean_sparkle=False))

    # 2. Tools panel & pill button
    tools_panel, tools_pill = _clean_grid_cutouts(
        raw_dir / "ui_tools_panel_v2.jpg", 2, 240, 140, 24, clean_sparkle=False
    )
    save("ui_tools_panel", tools_panel)
    save("ui_tools_pill", tools_pill)

    # 3. Overworld right dock buttons
    dock_btns = _clean_grid_cutouts(raw_dir / "ui_overworld_buttons_v2.jpg", 4, 80, 80, 32, clean_sparkle=False)
    for sub, im in zip(("party", "bag", "trainer", "compass"), dock_btns):
        save(f"ui_btn_{sub}", im)

    # 5. Wooden toast banner
    save(
        "ui_toast_wood",
        _clean_single_cutout(
            raw_dir / "ui_toast_wood_v2.jpg", 360, 80, 24, clean_sparkle=True, sparkle_y=(0.20, 0.90), sparkle_x=(0.86, 0.96), horiz_copy=True
        ),
    )

    # 6. Dialogue & red choice frames
    dlg_blue, choice_red = _clean_grid_cutouts(raw_dir / "ui_dialogue_pair_v2.jpg", 2, 240, 160, 24, clean_sparkle=False)
    save("ui_dialogue_box", dlg_blue)
    save("ui_choice_box_red", choice_red)

    # 7. Battle striped grass backdrop (clean right-side sparkle via horizontal scanline copy)
    bg_im = _remove_sparkle_in_box(
        Image.open(raw_dir / "ui_battle_bg_grass_v2.jpg"),
        y_frac=(0.45, 0.85),
        x_frac=(0.75, 0.96),
        horiz_copy=True,
    )
    bg_im = _resize_crisp(bg_im.convert("RGBA"), 480, 260, max_colors=32, opaque=True)
    save("ui_battle_bg_grass", bg_im)

    # 8. Battle grass pads
    pad_enemy, pad_player = _clean_grid_cutouts(
        raw_dir / "ui_battle_pads_2x1_v2.jpg", 2, 220, 80, 24, clean_sparkle=True, sparkle_y=(0.40, 0.85), sparkle_x=(0.80, 0.95)
    )
    save("ui_battle_pad_enemy", pad_enemy)
    save("ui_battle_pad_player", pad_player)

    # 9. Battle bottom frames (variable-width 3x1 split: red msg, blue cmd, slate split)
    msg_red, cmd_blue, fight_slate = _clean_grid_cutouts(
        raw_dir / "ui_battle_frames_3x1_v2.jpg", 3, 280, 120, 24, clean_sparkle=False
    )
    save("ui_battle_msgbox_red", msg_red)
    save("ui_battle_cmdbox_blue", cmd_blue)
    save("ui_battle_fight_frame", fight_slate)

    # 10. Battle healthboxes (erase baked-in empty HP troughs so dynamic bars don't double-up)
    hb_enemy, hb_player = _clean_grid_cutouts(
        raw_dir / "ui_battle_healthboxes_2x1_v2.jpg", 2, 240, 96, 24, clean_sparkle=True, sparkle_y=(0.30, 0.78), sparkle_x=(0.82, 0.96)
    )
    e_arr = np.array(hb_enemy, dtype=np.uint8)
    e_arr[32:53, 52:215] = e_arr[14, 120]
    hb_enemy = Image.fromarray(e_arr, "RGBA")

    p_arr = np.array(hb_player, dtype=np.uint8)
    p_arr[32:52, 72:222] = p_arr[14, 140]
    hb_player = Image.fromarray(p_arr, "RGBA")
    save("ui_healthbox_enemy", hb_enemy)
    save("ui_healthbox_player", hb_player)

    # 11. Bag frames (copper-red cream modal + blue footer)
    bag_frame, bag_footer = _clean_grid_cutouts(
        raw_dir / "ui_bag_frames_2x1_v2.jpg", 2, 260, 200, 24, clean_sparkle=True, sparkle_y=(0.45, 0.88), sparkle_x=(0.76, 0.96), horiz_copy=True
    )
    save("ui_bag_frame", bag_frame)
    save("ui_bag_desc_box", bag_footer)

    # 12. Bag backpack 3 pocket states
    pockets = _clean_grid_cutouts(raw_dir / "ui_bag_backpack_3x1_v2.jpg", 3, 128, 128, 32, clean_sparkle=False)
    for sub, im in zip(("items", "balls", "key"), pockets):
        save(f"ui_bag_pocket_{sub}", im)

    # 13. Party striped backdrop (crop clean top-left 128x128 tile free of watermark)
    pbg_raw = Image.open(raw_dir / "ui_party_bg_v2.jpg").convert("RGBA")
    pbg_crop = pbg_raw.crop((0, 0, min(256, pbg_raw.width // 2), min(256, pbg_raw.height // 2)))
    pbg_tile = _resize_crisp(pbg_crop, 128, 128, max_colors=16, opaque=True)
    save("ui_party_bg", pbg_tile)

    # 14. Party slot cards (lead, normal, fainted) — erase baked-in HP bars for clean dynamic overlay
    slot_lead, slot_normal, slot_fainted = _clean_grid_cutouts(
        raw_dir / "ui_party_slots_3x1_v2.jpg",
        3,
        320,
        96,
        24,
        clean_sparkle=True,
        sparkle_y=(0.15, 0.85),
        sparkle_x=(0.85, 0.97),
        horiz_copy=True,
    )
    for slot_im, y0, y1 in ((slot_lead, 26, 54), (slot_normal, 24, 49), (slot_fainted, 24, 49)):
        s_arr = np.array(slot_im, dtype=np.uint8)
        s_arr[y0:y1, 78:303] = s_arr[16, 160]
        slot_im.paste(Image.fromarray(s_arr, "RGBA"))
    save("ui_party_slot_lead", slot_lead)
    save("ui_party_slot_normal", slot_normal)
    save("ui_party_slot_fainted", slot_fainted)

    # 15. Party prompt frame & cancel pill
    party_prompt, party_cancel = _clean_grid_cutouts(
        raw_dir / "ui_party_widgets_2x1_v2.jpg",
        2,
        240,
        80,
        24,
        clean_sparkle=True,
        sparkle_y=(0.30, 0.82),
        sparkle_x=(0.80, 0.96),
        horiz_copy=True,
    )
    save("ui_party_prompt_box", party_prompt)
    save("ui_party_cancel_btn", party_cancel)

    # 16. Trainer card frame + earned/locked badge pedestals
    img_tc = _strip_cyan_border(Image.open(raw_dir / "ui_trainer_card_2x1_v2.jpg"))
    tc_cells = _split_cyan_grid_variable(img_tc, 2)
    tc_cut, _ = _remove_magenta_background(tc_cells[0])
    tc_frame = _resize_crisp(_tight_crop_rgba(tc_cut, single_component=True), 320, 240, max_colors=24)
    save("ui_trainer_card", tc_frame)

    ped_cut, _ = _remove_magenta_background(tc_cells[1])
    badge_earned, badge_locked = _extract_badge_pedestal_pair(ped_cut)
    save("ui_badge_slot_earned", badge_earned)
    save("ui_badge_slot_locked", badge_locked)

    # 17. Intro Title Logo & Slamming Grid + Impact Burst
    logo_im = _clean_single_cutout(
        raw_dir / "logo_pokegrid.jpg",
        max_w=480,
        max_h=240,
        max_colors=48,
        clean_sparkle=False,
        single_component=False,
    )
    save("logo_pokegrid", logo_im)

    grid_plate, impact_burst = _clean_grid_cutouts(
        raw_dir / "intro_grid_impact_2x1.jpg",
        2,
        240,
        200,
        max_colors=32,
        clean_sparkle=False,
        single_component=True,
    )
    save("intro_grid_plate", grid_plate)
    save("intro_impact_burst", impact_burst)

    # 18. Intro Legendary 8-frame sprite strips (4x2 grids -> 1024x128 horizontal strips)
    for mon_slug in ("articuno", "zapdos", "moltres", "mewtwo", "deoxys"):
        raw_sheet = raw_dir / f"intro_{mon_slug}_4x2.jpg"
        if raw_sheet.exists():
            strip_im = _extract_anim_strip_4x2(raw_sheet, frame_size=128, max_colors=48)
            save(f"intro_{mon_slug}_sheet", strip_im)

    # 19. Modern Professor Oak bust & 3 Trainer Card Portraits (Ace, Trailblazer, Ranger)
    prof_raw = raw_dir / "onboard_prof_portrait.jpg"
    if prof_raw.exists():
        prof_clean = _remove_sparkle_in_box(
            Image.open(prof_raw),
            y_frac=(0.72, 0.96),
            x_frac=(0.83, 0.97),
            horiz_copy=False,
        )
        prof_cut = _strict_magenta_key(prof_clean)
        prof_tight = _tight_crop_rgba(prof_cut, min_area=60, single_component=True)
        save("onboard_prof_portrait", _resize_crisp(prof_tight, max_w=256, max_h=256, max_colors=64, opaque=False))

    portraits_raw = raw_dir / "custom_portraits_3x1.jpg"
    if portraits_raw.exists():
        p_img = _remove_sparkle_in_box(
            Image.open(portraits_raw),
            y_frac=(0.68, 0.92),
            x_frac=(0.89, 0.98),
            horiz_copy=False,
        )
        p_img = _strip_cyan_border(p_img)
        p_cells = _split_cyan_grid_variable(p_img, 3)
        parsed_cards: list[tuple[str, Image.Image]] = []
        max_h_c = 1
        for key, cell in zip(("ace", "trailblazer", "ranger"), p_cells):
            cut = _strict_magenta_key(cell)
            tight = _tight_crop_rgba(cut, min_area=60, single_component=True)
            max_h_c = max(max_h_c, tight.height)
            parsed_cards.append((key, tight))
        # Uniform card canvas (160x224) anchored to bottom foot baseline so all 3 archetypes align cleanly
        card_w, card_h = 160, 224
        for key, tight in parsed_cards:
            scale = min((card_w - 16) / max(1, tight.width), (card_h - 14) / max(1, max_h_c), 1.0)
            nw = max(1, int(round(tight.width * scale)))
            nh = max(1, int(round(tight.height * scale)))
            resized = tight.resize((nw, nh), Image.Resampling.BOX)
            frame = Image.new("RGBA", (card_w, card_h), (0, 0, 0, 0))
            frame.paste(resized, ((card_w - nw) // 2, card_h - 6 - nh))
            save(f"trainer_portrait_{key}", _quantize_pixel_art(frame, max_colors=64, opaque=False))

    # Contact sheet preview over checkerboard
    cols = 4
    cw, ch = 300, 150
    rows = (len(saved) + cols - 1) // cols
    sheet = Image.new("RGBA", (cols * cw, rows * ch), (24, 32, 46, 255))
    d = ImageDraw.Draw(sheet)
    for i, (label, im) in enumerate(saved):
        r, c = divmod(i, cols)
        x0, y0 = c * cw, r * ch
        bx, by, bw, bh = x0 + 8, y0 + 22, cw - 16, ch - 30
        chk = np.zeros((bh, bw, 3), dtype=np.uint8)
        g = ((np.arange(bh)[:, None] // 8) + (np.arange(bw)[None, :] // 8)) % 2
        chk[g == 0] = (45, 55, 72)
        chk[g == 1] = (34, 42, 56)
        sheet.paste(Image.fromarray(chk, "RGB").convert("RGBA"), (bx, by))
        vis = im.copy()
        vis.thumbnail((bw - 8, bh - 8), Image.Resampling.NEAREST)
        sheet.alpha_composite(vis, (bx + (bw - vis.width) // 2, by + (bh - vis.height) // 2))
        d.text((x0 + 8, y0 + 5), f"{label} ({im.width}x{im.height})", fill=(226, 232, 240, 255))

    preview_path = Path("assets/hud_v2_ingested_preview.png")
    sheet.save(preview_path)
    print(f"Ingested {len(saved)} v2 UI assets -> {pub_dir} (preview: {preview_path})")


if __name__ == "__main__":
    main()
