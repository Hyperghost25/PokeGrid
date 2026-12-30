"""Ingest raw AI-generated PNGs from assets/raw/ into clean pixel-art assets in assets/processed/.

Reads assets/asset_manifest.json, removes #FF00FF chroma-key backgrounds (with fringe despill),
splits #00FFFF-divided grids, crops and bottom-center anchors billboards, downscales cleanly
with palette quantization + hard binary alpha, prints a pass/fail table, and renders a 4x
checkerboard contact sheet at assets/ingested_preview.png.
"""

from __future__ import annotations

import argparse
from collections import deque
import json
from pathlib import Path
import sys

import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage


def _remove_gemini_watermark(img: Image.Image) -> tuple[Image.Image, bool]:
    """Detect and inpaint the bottom-right Gemini 4-pointed sparkle watermark on >=256px inputs."""
    rgb = img.convert("RGB")
    arr = np.array(rgb, dtype=np.float32)
    h, w, _ = arr.shape
    if min(h, w) < 256:
        return img, False

    y0, y1 = int(0.82 * h), int(0.98 * h)
    x0, x1 = int(0.82 * w), int(0.98 * w)
    roi = arr[y0:y1, x0:x1]

    k = max(31, (min(h, w) // 18) | 1)
    bg_est = ndimage.median_filter(roi, size=(k, k, 1))
    diff = roi - bg_est
    lifted = (diff[:, :, 0] > 8.0) & (diff[:, :, 1] > 4.0) & (diff[:, :, 2] > 8.0)

    labeled, cnt = ndimage.label(lifted)
    sparkle_mask = np.zeros((y1 - y0, x1 - x0), dtype=bool)
    found = False
    for lbl in range(1, cnt + 1):
        comp = labeled == lbl
        area = int(comp.sum())
        if area < 150 or area > 5000:
            continue
        ys, xs = np.where(comp)
        bw, bh = int(xs.max() - xs.min() + 1), int(ys.max() - ys.min() + 1)
        fill = area / max(1, bw * bh)
        if 0.75 <= (bw / max(1, bh)) <= 1.35 and 0.20 <= fill <= 0.50:
            sparkle_mask |= comp
            found = True

    if not found:
        return img, False

    dilated = ndimage.binary_dilation(sparkle_mask, structure=np.ones((11, 11), dtype=bool))
    _, indices = ndimage.distance_transform_edt(dilated, return_indices=True)
    cleaned_roi = roi.copy()
    cleaned_roi[dilated] = roi[indices[0][dilated], indices[1][dilated]]

    out_rgba = np.array(img.convert("RGBA"), dtype=np.uint8)
    out_rgba[y0:y1, x0:x1, :3] = cleaned_roi.astype(np.uint8)
    return Image.fromarray(out_rgba, mode="RGBA"), True


def _remove_magenta_background(
    img: Image.Image,
    dist_thresh: float = 95.0,
    fringe_thresh: float = 125.0,
) -> tuple[Image.Image, int]:
    """Flood-fill + chroma-key remove #FF00FF background and despill edge fringe."""
    rgba = img.convert("RGBA")
    arr = np.array(rgba, dtype=np.uint8)
    h, w, _ = arr.shape

    r = arr[:, :, 0].astype(np.float32)
    g = arr[:, :, 1].astype(np.float32)
    b = arr[:, :, 2].astype(np.float32)

    # Distance to pure magenta (255, 0, 255) and magenta dominance over green
    dist = np.sqrt((255.0 - r) ** 2 + g ** 2 + (255.0 - b) ** 2)
    mag_dom = np.minimum(r, b) - g

    # Candidate background pixels: close to magenta OR strongly magenta-tinted (catches Gemini sparkle on #FF00FF)
    bg_candidate = (
        (dist <= dist_thresh)
        | ((mag_dom > 55.0) & (dist <= 220.0))
    )

    # Flood-fill from all 4 image edges so interior purple/pink details (if any) stay safe,
    # plus global strict pure-magenta removal for enclosed holes (like between legs/branches).
    visited = np.zeros((h, w), dtype=bool)
    q: deque[tuple[int, int]] = deque()
    for x in range(w):
        for y in (0, h - 1):
            if bg_candidate[y, x] and not visited[y, x]:
                visited[y, x] = True
                q.append((y, x))
    for y in range(h):
        for x in (0, w - 1):
            if bg_candidate[y, x] and not visited[y, x]:
                visited[y, x] = True
                q.append((y, x))

    while q:
        cy, cx = q.popleft()
        for dy, dx in ((-1, 0), (1, 0), (0, -1), (0, 1)):
            ny, nx = cy + dy, cx + dx
            if 0 <= ny < h and 0 <= nx < w and not visited[ny, nx] and bg_candidate[ny, nx]:
                visited[ny, nx] = True
                q.append((ny, nx))

    # Also catch enclosed pure-magenta pockets inside silhouettes (strict threshold)
    enclosed_magenta = (dist <= 60.0) & (mag_dom > 90.0)
    bg_mask = visited | enclosed_magenta

    # Clear alpha on background pixels
    arr[bg_mask, 3] = 0

    # Despill 1-2px border pixels adjacent to transparent background that still carry magenta cast
    fg = ~bg_mask
    padded_bg = np.pad(bg_mask, 1, mode="constant", constant_values=True)
    near_bg = (
        padded_bg[:-2, 1:-1]
        | padded_bg[2:, 1:-1]
        | padded_bg[1:-1, :-2]
        | padded_bg[1:-1, 2:]
    )
    fringe_mask = fg & near_bg & (mag_dom > 28.0) & (dist < 155.0)
    leftover_fringe_count = int(np.sum(fringe_mask))
    if leftover_fringe_count > 0:
        # Neutralize excess magenta on surviving edge pixels (clamp R,B toward G on fringe)
        arr[fringe_mask, 0] = np.minimum(arr[fringe_mask, 0], np.clip(g[fringe_mask] + 20, 0, 255).astype(np.uint8))
        arr[fringe_mask, 2] = np.minimum(arr[fringe_mask, 2], np.clip(g[fringe_mask] + 20, 0, 255).astype(np.uint8))

    return Image.fromarray(arr, mode="RGBA"), leftover_fringe_count


def _split_cyan_grid(img: Image.Image, cols: int) -> tuple[list[Image.Image], bool]:
    """Detect vertical #00FFFF cyan divider lines and split into `cols` cell images."""
    rgb = np.array(img.convert("RGB"), dtype=np.float32)
    h, w, _ = rgb.shape
    r, g, b = rgb[:, :, 0], rgb[:, :, 1], rgb[:, :, 2]

    cyan_px = (r < 95.0) & (g > 170.0) & (b > 170.0)
    col_ratio = cyan_px.mean(axis=0)
    div_cols = np.where(col_ratio >= 0.45)[0]

    # Cluster contiguous divider columns
    clusters: list[tuple[int, int]] = []
    for c in div_cols:
        if not clusters or c > clusters[-1][1] + 2:
            clusters.append((int(c), int(c)))
        else:
            clusters[-1] = (clusters[-1][0], int(c))

    # Ignore outer border cyan lines if present (near x=0 or x=w-1)
    inner_divs = [cl for cl in clusters if cl[0] > w * 0.05 and cl[1] < w * 0.95]

    if len(inner_divs) == cols - 1:
        bounds = [0]
        cells = []
        for start, end in inner_divs:
            cells.append(img.crop((bounds[-1], 0, start, h)))
            bounds.append(end + 1)
        cells.append(img.crop((bounds[-1], 0, w, h)))
        detected = True
    else:
        # Fallback: uniform split and trim outer 2px edge
        step = w / cols
        cells = [
            img.crop((int(round(i * step)) + (2 if i > 0 else 0), 0, int(round((i + 1) * step)) - (2 if i < cols - 1 else 0), h))
            for i in range(cols)
        ]
        detected = False

    # Replace any residual pure-cyan divider pixels and outer anti-aliased rim with #FF00FF
    # Keep cyan threshold strict (B ~= G > 200, R < 70) so light-blue jeans/shading are never hit.
    cleaned_cells = []
    for cell in cells:
        carr = np.array(cell.convert("RGBA"), dtype=np.uint8)
        ch, cw = carr.shape[:2]
        cr, cg, cb = carr[:, :, 0].astype(np.float32), carr[:, :, 1].astype(np.float32), carr[:, :, 2].astype(np.float32)
        c_cyan = (cr < 70.0) & (cg > 200.0) & (cb > 200.0) & (np.abs(cg - cb) < 40.0)
        carr[c_cyan] = (255, 0, 255, 255)
        rim = max(4, min(8, min(ch, cw) // 30))
        carr[:rim, :] = (255, 0, 255, 255)
        carr[-rim:, :] = (255, 0, 255, 255)
        carr[:, :rim] = (255, 0, 255, 255)
        carr[:, -rim:] = (255, 0, 255, 255)
        cleaned_cells.append(Image.fromarray(carr, mode="RGBA"))
    return cleaned_cells, detected


def _quantize_pixel_art(rgba: Image.Image, max_colors: int, opaque: bool) -> Image.Image:
    """Crisp palette cleanup + hard binary alpha (0 or 255) with zero fuzzy edges."""
    arr = np.array(rgba, dtype=np.uint8)
    alpha = arr[:, :, 3]
    hard_alpha = np.where(alpha >= 128, 255, 0).astype(np.uint8)
    if opaque:
        hard_alpha[:] = 255

    rgb_img = Image.fromarray(arr[:, :, :3], mode="RGB")
    quant = rgb_img.quantize(colors=max_colors, method=Image.Quantize.MEDIANCUT, dither=Image.Dither.NONE)
    out_rgb = np.array(quant.convert("RGB"), dtype=np.uint8)

    out = np.dstack([out_rgb, hard_alpha])
    out[hard_alpha == 0, :3] = 0
    return Image.fromarray(out, mode="RGBA")


def _downscale_pixel_art(
    src_rgba: Image.Image,
    target_w: int,
    target_h: int,
    max_colors: int,
    opaque: bool,
) -> Image.Image:
    """Downscale high-res AI pixel art cleanly using BOX resampling + palette quantization."""
    if src_rgba.size == (target_w, target_h):
        return _quantize_pixel_art(src_rgba, max_colors, opaque)

    # Box-filter downscale (preserves crisp cell averages from 1024px AI grids without ringing)
    resized = src_rgba.resize((target_w, target_h), Image.Resampling.BOX)
    return _quantize_pixel_art(resized, max_colors, opaque)


def _drop_tiny_islands(arr: np.ndarray, min_area: int = 20) -> np.ndarray:
    """Remove tiny disconnected foreground noise specks (e.g. JPEG/cyan border dots) so tight bbox stays exact."""
    mask = arr[:, :, 3] >= 128
    if not np.any(mask):
        return arr
    try:
        from scipy import ndimage  # type: ignore

        labeled, num = ndimage.label(mask, structure=np.ones((3, 3), dtype=int))
        if num <= 1:
            return arr
        counts = np.bincount(labeled.ravel())
        small_labels = np.where((counts > 0) & (counts < min_area))[0]
        small_labels = small_labels[small_labels != 0]
        if len(small_labels) == 0:
            return arr
        out = arr.copy()
        out[np.isin(labeled, small_labels), 3] = 0
        return out
    except ImportError:
        return arr


def _try_native_grid_sample(
    cropped_rgba: Image.Image,
    target_w: int,
    target_h: int,
) -> Image.Image | None:
    """Detect uniform upscaled pixel-art block grid (e.g. 7x7 blocks) and sample block centers 1:1.

    Uses grid-line transition energy capture with a small penalty on larger steps so the true
    fundamental block period (not a 2x harmonic) is chosen reliably.
    """
    arr = np.array(cropped_rgba, dtype=np.uint8)
    ch, cw = arr.shape[:2]
    if cw < 32 or ch < 32 or cw <= target_w or ch <= target_h:
        return None

    rgb = arr[:, :, :3].astype(np.float32)
    alpha = arr[:, :, 3]
    col_diff = np.abs(np.diff(rgb, axis=1)).sum(axis=2)
    row_diff = np.abs(np.diff(rgb, axis=0)).sum(axis=2)
    col_valid = (alpha[:, :-1] >= 128) | (alpha[:, 1:] >= 128)
    row_valid = (alpha[:-1, :] >= 128) | (alpha[1:, :] >= 128)
    col_prof = np.where(col_valid, col_diff, 0.0).sum(axis=0) / np.maximum(1, col_valid.sum(axis=0))
    row_prof = np.where(row_valid, row_diff, 0.0).sum(axis=1) / np.maximum(1, row_valid.sum(axis=1))

    tot_x = float(col_prof.sum()) + 1e-6
    tot_y = float(row_prof.sum()) + 1e-6
    idx_x = np.arange(len(col_prof), dtype=np.float32) + 0.5
    idx_y = np.arange(len(row_prof), dtype=np.float32) + 0.5

    best_score = -1.0
    best_params = None

    for step in np.arange(4.5, 11.51, 0.05):
        nw_est = int(round(cw / step))
        nh_est = int(round(ch / step))
        if nw_est < 8 or nh_est < 8 or nw_est > target_w or nh_est > target_h:
            continue

        tol = min(1.25, step * 0.2)
        phases = np.linspace(0.0, step, max(12, int(round(step * 3))), endpoint=False)

        best_fx, best_ox = -1.0, 0.0
        for ox in phases:
            dist_x = np.abs(((idx_x - ox) % step + step / 2.0) % step - step / 2.0)
            fx = float(col_prof[dist_x <= tol].sum()) / tot_x
            if fx > best_fx:
                best_fx, best_ox = fx, float(ox)

        best_fy, best_oy = -1.0, 0.0
        for oy in phases:
            dist_y = np.abs(((idx_y - oy) % step + step / 2.0) % step - step / 2.0)
            fy = float(row_prof[dist_y <= tol].sum()) / tot_y
            if fy > best_fy:
                best_fy, best_oy = fy, float(oy)

        # Require crisp native grid capture on both axes; prefer smallest fundamental period on ties
        if best_fx >= 0.60 and best_fy >= 0.60:
            sc = (best_fx + best_fy) - 0.015 * float(step)
            if sc > best_score:
                best_score = sc
                best_params = (float(step), best_ox, best_oy)

    if best_params is None:
        return None

    step, ox, oy = best_params
    xs_centers = np.round(ox + (np.arange(-1, int(round(cw / step)) + 2) + 0.5) * step).astype(int)
    ys_centers = np.round(oy + (np.arange(-1, int(round(ch / step)) + 2) + 0.5) * step).astype(int)
    xs_centers = xs_centers[(xs_centers >= 0) & (xs_centers < cw)]
    ys_centers = ys_centers[(ys_centers >= 0) & (ys_centers < ch)]
    if len(xs_centers) == 0 or len(ys_centers) == 0:
        return None

    # Include edge native columns/rows if slight alpha clipping shifted bbox < 0.5*step past boundary
    if xs_centers[0] > step * 0.75:
        xs_centers = np.insert(xs_centers, 0, max(0, int(xs_centers[0] - round(step))))
    if (cw - 1 - xs_centers[-1]) > step * 0.75:
        xs_centers = np.append(xs_centers, min(cw - 1, int(xs_centers[-1] + round(step))))
    if ys_centers[0] > step * 0.75:
        ys_centers = np.insert(ys_centers, 0, max(0, int(ys_centers[0] - round(step))))
    if (ch - 1 - ys_centers[-1]) > step * 0.75:
        ys_centers = np.append(ys_centers, min(ch - 1, int(ys_centers[-1] + round(step))))

    if len(xs_centers) > target_w or len(ys_centers) > target_h:
        return None

    out = np.zeros((len(ys_centers), len(xs_centers), 4), dtype=np.uint8)
    r = 1 if step >= 5.0 else 0
    for iy, cy in enumerate(ys_centers):
        y0, y1 = max(0, cy - r), min(ch, cy + r + 1)
        for ix, cx in enumerate(xs_centers):
            x0, x1 = max(0, cx - r), min(cw, cx + r + 1)
            patch = arr[y0:y1, x0:x1]
            opaque_mask = patch[:, :, 3] >= 128
            if np.any(opaque_mask):
                med_rgb = np.median(patch[opaque_mask, :3], axis=0).astype(np.uint8)
                out[iy, ix, :3] = med_rgb
                out[iy, ix, 3] = 255

    # Trim any empty outer transparent columns/rows
    oys, oxs = np.where(out[:, :, 3] >= 128)
    if len(oxs) == 0 or len(oys) == 0:
        return None
    out = out[oys.min() : oys.max() + 1, oxs.min() : oxs.max() + 1]
    return Image.fromarray(out, mode="RGBA")


def _process_cutout_cell(
    cell_rgba: Image.Image,
    target_w: int,
    target_h: int,
    anchor: str,
    max_colors: int,
) -> Image.Image:
    """Crop cutout sprite to content bbox, fit proportionally, and anchor bottom-center."""
    arr = _drop_tiny_islands(np.array(cell_rgba, dtype=np.uint8), min_area=20)
    cell_clean = Image.fromarray(arr, mode="RGBA")
    ys, xs = np.where(arr[:, :, 3] >= 128)
    if len(xs) == 0 or len(ys) == 0:
        return Image.new("RGBA", (target_w, target_h), (0, 0, 0, 0))

    cropped = cell_clean.crop((int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1))
    cw, ch = cropped.size

    if anchor != "bottom_stretch_x":
        native = _try_native_grid_sample(cropped, target_w=target_w, target_h=target_h)
        if native is not None:
            nw, nh = native.size
            canvas = Image.new("RGBA", (target_w, target_h), (0, 0, 0, 0))
            paste_x = (target_w - nw) // 2
            paste_y = target_h - nh
            canvas.paste(native, (paste_x, paste_y))
            return canvas

    if anchor == "bottom_stretch_x":
        # Stretch horizontally edge-to-edge (for tileable fences), preserve aspect on height capped at target_h
        new_w = target_w
        new_h = max(1, min(target_h, int(round(ch * (target_w / cw)))))
    else:
        # Leave 1px clean breathing space on top/sides for tall billboards when aspect allows
        pad_x = 2 if target_w >= 24 else 0
        pad_top = 1 if target_h >= 24 else 0
        avail_w = target_w - pad_x
        avail_h = target_h - pad_top
        scale = min(avail_w / cw, avail_h / ch)
        new_w = max(1, min(target_w, int(round(cw * scale))))
        new_h = max(1, min(target_h, int(round(ch * scale))))

    scaled = _downscale_pixel_art(cropped, new_w, new_h, max_colors=max_colors, opaque=False)
    canvas = Image.new("RGBA", (target_w, target_h), (0, 0, 0, 0))
    paste_x = (target_w - new_w) // 2
    paste_y = target_h - new_h
    canvas.paste(scaled, (paste_x, paste_y))
    return canvas


def _make_checkerboard(w: int, h: int, cell: int = 8) -> Image.Image:
    """Create a neutral light/mid-grey checkerboard background for previewing transparency."""
    ys = np.arange(h) // cell
    xs = np.arange(w) // cell
    grid = (ys[:, None] + xs[None, :]) % 2
    arr = np.zeros((h, w, 3), dtype=np.uint8)
    arr[grid == 0] = (205, 208, 214)
    arr[grid == 1] = (165, 170, 178)
    return Image.fromarray(arr, mode="RGB")


def ingest_manifest(manifest_path: Path, preview_path: Path, preview_scale: int = 4) -> int:
    manifest = json.loads(manifest_path.read_text())
    raw_dir = Path("assets/raw")
    proc_dir = Path("assets/processed")
    raw_dir.mkdir(parents=True, exist_ok=True)
    proc_dir.mkdir(parents=True, exist_ok=True)

    results = []
    preview_items: list[tuple[str, str, Image.Image | None, tuple[int, int]]] = []

    for spec in manifest["assets"]:
        aid = spec["asset_id"]
        raw_path = Path(spec["raw_path"])
        if not raw_path.exists():
            for ext in (".jpg", ".jpeg", ".webp"):
                alt = raw_path.with_suffix(ext)
                if alt.exists():
                    raw_path = alt
                    break
        proc_path = Path(spec["processed_path"])
        tw, th = spec["target_size"]
        exp_aspect = float(spec["expected_aspect"])
        asp_tol = float(spec["aspect_tolerance"])
        max_colors = int(spec.get("max_colors", 16))
        atype = spec["type"]

        if not raw_path.exists():
            results.append((aid, "MISSING", f"Drop file at {raw_path}", "-"))
            preview_items.append((aid, "MISSING", None, (tw, th)))
            continue

        src = Image.open(raw_path)
        rw, rh = src.size
        aspect = rw / max(1, rh)
        aspect_ok = abs(aspect - exp_aspect) <= asp_tol

        notes = []
        warnings = []
        if not aspect_ok:
            warnings.append(f"aspect {aspect:.2f} != {exp_aspect:.2f}")

        src, wm_removed = _remove_gemini_watermark(src)
        if wm_removed:
            notes.append("gemini_mark_removed")

        if atype == "seamless_texture":
            # Center-crop to 1:1 if slightly non-square, then cleanly downscale
            side = min(rw, rh)
            if rw != rh:
                x0 = (rw - side) // 2
                y0 = (rh - side) // 2
                src = src.crop((x0, y0, x0 + side, y0 + side))
            out_img = _downscale_pixel_art(src.convert("RGBA"), tw, th, max_colors=max_colors, opaque=True)
            proc_path.parent.mkdir(parents=True, exist_ok=True)
            out_img.save(proc_path)
            status = "PASS" if aspect_ok else "WARN"
            results.append((aid, status, f"{rw}x{rh} -> {tw}x{th}", "; ".join(warnings + notes) or "OK"))
            preview_items.append((aid, status, out_img, (tw, th)))

        elif atype == "cutout_sprite":
            keyed, fringe_cnt = _remove_magenta_background(src)
            out_img = _process_cutout_cell(keyed, tw, th, spec["anchor"], max_colors=max_colors)
            proc_path.parent.mkdir(parents=True, exist_ok=True)
            out_img.save(proc_path)
            if fringe_cnt > max(200, int(0.01 * rw * rh)):
                warnings.append(f"high fringe ({fringe_cnt} px despilled)")
            status = "PASS" if (aspect_ok and not warnings) else "WARN"
            results.append((aid, status, f"{rw}x{rh} -> {tw}x{th}", "; ".join(warnings + notes) or f"despill={fringe_cnt}px"))
            preview_items.append((aid, status, out_img, (tw, th)))

        elif atype == "cutout_grid":
            grid_cfg = spec["grid"]
            cols = int(grid_cfg["cols"])
            cw, ch = spec["cell_target_size"]
            cells, cyan_found = _split_cyan_grid(src, cols)
            if not cyan_found:
                warnings.append("cyan dividers not crisp (used uniform split)")

            strip = Image.new("RGBA", (tw, th), (0, 0, 0, 0))
            total_fringe = 0
            cell_names = grid_cfg.get("cell_names", [str(i) for i in range(cols)])
            for idx, (cell_img, cname) in enumerate(zip(cells, cell_names)):
                keyed, fringe_cnt = _remove_magenta_background(cell_img)
                total_fringe += fringe_cnt
                proc_cell = _process_cutout_cell(keyed, cw, ch, spec["anchor"], max_colors=max_colors)
                strip.paste(proc_cell, (idx * cw, 0))
                cell_out = proc_path.with_name(f"{proc_path.stem}_{cname}{proc_path.suffix}")
                proc_cell.save(cell_out)

            proc_path.parent.mkdir(parents=True, exist_ok=True)
            strip.save(proc_path)
            status = "PASS" if (aspect_ok and cyan_found) else "WARN"
            results.append((aid, status, f"{rw}x{rh} -> {tw}x{th}", "; ".join(warnings + notes) or f"cyan=OK, despill={total_fringe}px"))
            preview_items.append((aid, status, strip, (tw, th)))

    # Print console summary table
    print("=" * 94)
    print("TILEWALK ASSET INGESTION SUMMARY")
    print("=" * 94)
    print(f"{'ASSET ID':<26} | {'STATUS':<7} | {'DIMENSIONS':<22} | {'NOTES'}")
    print("-" * 94)
    for aid, status, dims, note in results:
        print(f"{aid:<26} | {status:<7} | {dims:<22} | {note}")
    print("=" * 94)

    # Render 4x nearest-neighbor checkerboard contact sheet
    cols = 4
    rows = (len(preview_items) + cols - 1) // cols
    max_disp_w = max(w * preview_scale for _, _, _, (w, _) in preview_items)
    max_disp_h = max(h * preview_scale for _, _, _, (_, h) in preview_items)
    # Cap giant strip width cleanly or keep 4x full scale
    cell_pad_x = 24
    cell_pad_y = 44
    box_w = max(200, max_disp_w + cell_pad_x * 2)
    box_h = max(220, max_disp_h + cell_pad_y + 20)

    sheet = Image.new("RGB", (cols * box_w, rows * box_h), (28, 30, 36))
    draw = ImageDraw.Draw(sheet)

    for idx, (aid, status, img, (tw, th)) in enumerate(preview_items):
        r_idx, c_idx = divmod(idx, cols)
        bx = c_idx * box_w
        by = r_idx * box_h
        draw.rectangle([bx + 6, by + 6, bx + box_w - 6, by + box_h - 6], fill=(38, 42, 50), outline=(72, 78, 92))

        badge_color = (74, 222, 128) if status == "PASS" else ((250, 204, 21) if status == "WARN" else (248, 113, 113))
        draw.text((bx + 14, by + 12), f"{aid} [{status}] {tw}x{th}", fill=badge_color)

        zw, zh = tw * preview_scale, th * preview_scale
        cx = bx + (box_w - zw) // 2
        cy = by + 36 + (box_h - 46 - zh) // 2
        checker = _make_checkerboard(zw, zh, cell=8)
        sheet.paste(checker, (cx, cy))
        if img is not None:
            zoomed = img.resize((zw, zh), Image.Resampling.NEAREST)
            sheet.paste(zoomed, (cx, cy), zoomed)
        else:
            draw.line([cx, cy, cx + zw, cy + zh], fill=(248, 113, 113), width=2)
            draw.line([cx + zw, cy, cx, cy + zh], fill=(248, 113, 113), width=2)

    preview_path.parent.mkdir(parents=True, exist_ok=True)
    sheet.save(preview_path)
    print(f"Saved {preview_scale}x checkerboard preview -> {preview_path}")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="Ingest raw AI sprites into TileWalk game assets.")
    parser.add_argument("--manifest", type=Path, default=Path("assets/asset_manifest.json"))
    parser.add_argument("--preview", type=Path, default=Path("assets/ingested_preview.png"))
    parser.add_argument("--scale", type=int, default=4, help="Nearest-neighbor zoom for preview sheet")
    args = parser.parse_args()
    return ingest_manifest(args.manifest, args.preview, args.scale)


if __name__ == "__main__":
    sys.exit(main())
