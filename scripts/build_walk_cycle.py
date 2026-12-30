"""Generate a 4x4 GBA/DS-style walk-cycle sprite sheet + animated GIF from the 4 idle directions."""

from __future__ import annotations

from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw


def _bottom_align(arr: np.ndarray, bottom_y: int = 30) -> np.ndarray:
    """Shift non-transparent pixels vertically so the lowest shoe pixel sits at bottom_y."""
    ys, _ = np.where(arr[:, :, 3] > 0)
    if len(ys) == 0:
        return arr
    shift = bottom_y - int(ys.max())
    if shift == 0:
        return arr
    out = np.zeros_like(arr)
    for y in range(arr.shape[0]):
        ny = y + shift
        if 0 <= ny < arr.shape[0]:
            out[ny] = arr[y]
    return out


def _make_front_back_step(base: np.ndarray, left_lifts: bool) -> np.ndarray:
    """Create a Down/Up walk frame: 1px body bob + clean leg lift & arm swing without artifacts."""
    out = np.zeros_like(base)

    # 1. Head + torso + arms + hip/backpack bottom (rows 0..25) bob up cleanly by 1px
    out[0:25] = base[1:26]

    # 2. Swing outer arm/hand down 1px on the trailing side (strictly arm columns: left 7..9, right 21..23)
    if left_lifts:
        out[21:26, 7:10] = base[21:26, 7:10]
    else:
        out[21:26, 21:24] = base[21:26, 21:24]

    # 3. Legs & shoes ONLY (columns 10..20, rows 26..30) — never touch arm columns 7..9 / 21..23
    # Center seam x=15 stays anchored to the lifted or planted side without stretching backpack/hands
    if left_lifts:
        l0, l1 = 10, 16  # lifted leg
        p0, p1 = 16, 21  # planted leg
    else:
        p0, p1 = 10, 15  # planted leg
        l0, l1 = 15, 21  # lifted leg

    # Lifted leg shifts 1px up cleanly (rows 26..30 -> 25..29)
    out[25:30, l0:l1] = base[26:31, l0:l1]
    # Planted leg stays at rows 26..30 and bridges 1px gap at row 25 using pants row 27 (never hand/bag row 25)
    out[25, p0:p1] = base[27, p0:p1]
    out[26:31, p0:p1] = base[26:31, p0:p1]

    return out


def _make_side_step(base: np.ndarray, facing_left: bool, stride_a: bool) -> np.ndarray:
    """Create a Left/Right walk frame: 1px body bob + clean split front/back stride."""
    out = np.zeros_like(base)

    # 1. Head, cap, backpack, and torso bob up cleanly by 1px
    out[0:25] = base[1:26]
    # Anchor torso/hip junction cleanly at rows 25..26 (never roll backpack outline horizontally)
    out[25] = base[26]

    # 2. Lower legs & shoes ONLY (rows 27..30): clean stride split without smearing hand/bag outline
    leg_slice = base[27:31]
    fwd_dx = -2 if facing_left else 2
    bck_dx = 2 if facing_left else -2
    if not stride_a:
        fwd_dx = -1 if facing_left else 1
        bck_dx = 3 if facing_left else -3

    bck = np.roll(leg_slice, bck_dx, axis=1)
    fwd = np.roll(leg_slice, fwd_dx, axis=1)
    if stride_a:
        out[26:30] = np.where(bck[:, :, 3:4] > 0, bck, out[26:30])
        out[27:31] = np.where(fwd[:, :, 3:4] > 0, fwd, out[27:31])
    else:
        out[27:31] = np.where(bck[:, :, 3:4] > 0, bck, out[27:31])
        out[26:30] = np.where(fwd[:, :, 3:4] > 0, fwd, out[26:30])

    return out


def build_walk_cycle(processed_dir: Path, preview_out: Path) -> None:
    dirs = ("down", "up", "left", "right")
    sheet = Image.new("RGBA", (128, 128), (0, 0, 0, 0))
    all_rows: list[list[Image.Image]] = []

    for r_idx, d in enumerate(dirs):
        raw_arr = np.array(Image.open(processed_dir / f"char_player_walk_{d}.png").convert("RGBA"))
        idle = _bottom_align(raw_arr, bottom_y=30)

        if d in ("down", "up"):
            step_a = _make_front_back_step(idle, left_lifts=True)
            step_b = _make_front_back_step(idle, left_lifts=False)
        else:
            facing_left = d == "left"
            step_a = _make_side_step(idle, facing_left=facing_left, stride_a=True)
            step_b = _make_side_step(idle, facing_left=facing_left, stride_a=False)

        frames = [
            Image.fromarray(idle, "RGBA"),
            Image.fromarray(step_a, "RGBA"),
            Image.fromarray(idle, "RGBA"),
            Image.fromarray(step_b, "RGBA"),
        ]
        all_rows.append(frames)
        for c_idx, fr in enumerate(frames):
            sheet.paste(fr, (c_idx * 32, r_idx * 32))

    sheet_path = processed_dir / "char_player_walk_sheet.png"
    sheet.save(sheet_path)

    # Save 4x checkerboard contact sheet of the 4x4 walk cycle
    scale = 4
    zw, zh = 128 * scale, 128 * scale
    ys = np.arange(zh) // 8
    xs = np.arange(zw) // 8
    grid = (ys[:, None] + xs[None, :]) % 2
    chk = np.zeros((zh, zw, 3), dtype=np.uint8)
    chk[grid == 0] = (205, 208, 214)
    chk[grid == 1] = (165, 170, 178)
    board = Image.fromarray(chk, "RGB").convert("RGBA")
    board.alpha_composite(sheet.resize((zw, zh), Image.Resampling.NEAREST))

    draw = ImageDraw.Draw(board)
    labels = ["DOWN", "UP", "LEFT", "RIGHT"]
    col_labels = ["IDLE", "STEP A", "IDLE", "STEP B"]
    for i, lbl in enumerate(labels):
        draw.text((6, i * 32 * scale + 6), lbl, fill=(15, 23, 42, 255))
    for j, clbl in enumerate(col_labels):
        draw.text((j * 32 * scale + 42, 4), clbl, fill=(15, 23, 42, 255))

    board.convert("RGB").save(preview_out)

    # Save 4x animated GIF showing all 4 walking directions side-by-side
    gif_frames = []
    for f_idx in range(4):
        frame_img = Image.new("RGBA", (128 * scale, 40 * scale), (38, 42, 50, 255))
        for r_idx in range(4):
            fr_big = all_rows[r_idx][f_idx].resize((32 * scale, 32 * scale), Image.Resampling.NEAREST)
            frame_img.alpha_composite(fr_big, (r_idx * 32 * scale, 4 * scale))
        gif_frames.append(frame_img.convert("P", palette=Image.Palette.ADAPTIVE, dither=Image.Dither.NONE))

    gif_path = processed_dir / "char_player_walk_preview.gif"
    gif_frames[0].save(
        gif_path,
        save_all=True,
        append_images=gif_frames[1:],
        duration=160,
        loop=0,
    )
    print(f"Saved 4x4 walk sheet -> {sheet_path}, contact preview -> {preview_out}, animated GIF -> {gif_path}")


if __name__ == "__main__":
    build_walk_cycle(Path("assets/processed"), Path("assets/char_walk_sheet_preview.png"))
