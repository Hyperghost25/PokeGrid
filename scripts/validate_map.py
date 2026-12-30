"""Strict automated validation script for TileWalk map generation.

Exits with code 0 only when all semantic, contrast, viewport density, and landmark checks pass.
Generates a 2x2 diagnostic composite at validation_report.png.
"""

from __future__ import annotations

import json
import math
from pathlib import Path
import sys

import matplotlib.pyplot as plt
from matplotlib.colors import ListedColormap
from matplotlib.patches import Patch
import numpy as np
from PIL import Image


def _rgb_dist(c1: np.ndarray, c2: np.ndarray) -> float:
    return float(math.sqrt(float(np.sum((c1 - c2) ** 2))))


def _dominant_gid(gids: np.ndarray, mask: np.ndarray) -> int:
    vals = gids[mask]
    if vals.size == 0:
        return 0
    unique, counts = np.unique(vals, return_counts=True)
    return int(unique[int(np.argmax(counts))])


def main() -> int:
    semantic_path = Path("data/semantic_grid.npy")
    meta_path = Path("data/pipeline_meta.json")
    tmj_path = Path("tiled/home_test_map.tmj")
    preview_path = Path("home_hybrid_preview.png")
    view_path = Path("home_hybrid_firered_view.png")
    report_path = Path("validation_report.png")

    for req in (semantic_path, meta_path, tmj_path, preview_path, view_path):
        if not req.exists():
            print(f"[ERROR] Missing required output file: {req}")
            return 1

    semantic = np.load(semantic_path)
    meta = json.loads(meta_path.read_text())
    tmj = json.loads(tmj_path.read_text())
    preview_img = Image.open(preview_path).convert("RGB")
    view_img = Image.open(view_path).convert("RGB")

    h, w = semantic.shape
    total_tiles = h * w
    sem_ids = meta["semantic_ids"]
    id_ground = int(sem_ids["OPEN_GROUND"])
    id_water = int(sem_ids["WATER"])
    id_tall_grass = int(sem_ids["TALL_GRASS"])
    id_tree = int(sem_ids["TREE"])
    id_road_res = int(sem_ids["ROAD_RESIDENTIAL"])
    id_road_path = int(sem_ids["ROAD_PATH"])
    id_road_main = int(sem_ids["ROAD_MAIN"])
    id_building = int(sem_ids["BUILDING"])

    prefabs = meta["prefabs"]
    vr, vc, vh, vw = meta["view_bbox"]

    # Locate 01_Ground layer in .tmj
    ground_layer = next(l for l in tmj["layers"] if l["name"] == "01_Ground")
    ground_gids = np.array(ground_layer["data"], dtype=np.int32).reshape((h, w))

    # --- Stage 2 Semantic Grid Metrics ---
    res_mask = (semantic == id_road_res) | (semantic == id_road_path)
    main_mask = semantic == id_road_main
    ground_mask = semantic == id_ground
    bldg_mask = semantic == id_building

    res_pct = 100.0 * float(np.sum(res_mask)) / total_tiles
    main_pct = 100.0 * float(np.sum(main_mask)) / total_tiles
    bldg_pct = 100.0 * float(np.sum(bldg_mask)) / total_tiles
    total_bldgs = len(prefabs)

    oaks_labs = sum(1 for p in prefabs if p["kind"] == "oaks_lab")
    pokecenters = sum(1 for p in prefabs if p["kind"] == "pokecenter")
    pokemarts = sum(1 for p in prefabs if p["kind"] == "pokemart")
    regular_houses = sum(
        1 for p in prefabs if p["kind"] not in ("oaks_lab", "pokecenter", "pokemart")
    )
    regular_pct = (100.0 * regular_houses / total_bldgs) if total_bldgs > 0 else 0.0

    # --- Stage 3 Tile & Visual Contrast Checks ---
    dom_gid_road_res = _dominant_gid(ground_gids, semantic == id_road_res)
    if dom_gid_road_res == 0:
        dom_gid_road_res = _dominant_gid(ground_gids, res_mask)
    dom_gid_ground = _dominant_gid(ground_gids, ground_mask)

    # Sample actual RGB pixels from rendered home_hybrid_preview.png per tile category
    # Downsample 16x16 tiles into per-tile mean RGB cleanly
    prev_arr = np.asarray(preview_img, dtype=np.float64)
    tile_rgb = prev_arr.reshape(h, 16, w, 16, 3).mean(axis=(1, 3))  # (h, w, 3)

    road_pixels = tile_rgb[res_mask]
    ground_pixels = tile_rgb[ground_mask]
    mean_road_rgb = road_pixels.mean(axis=0) if len(road_pixels) > 0 else np.zeros(3)
    mean_ground_rgb = ground_pixels.mean(axis=0) if len(ground_pixels) > 0 else np.zeros(3)
    rgb_distance = _rgb_dist(mean_road_rgb, mean_ground_rgb)

    # --- Camera Viewport Density Check ---
    vp_sem = semantic[vr : vr + vh, vc : vc + vw]
    vp_gids = ground_gids[vr : vr + vh, vc : vc + vw]
    vp_total = vh * vw
    vp_road_mask = np.isin(vp_sem, (id_road_res, id_road_path, id_road_main))
    vp_road_pct = 100.0 * float(np.sum(vp_road_mask)) / vp_total

    # Count distinct prefabs whose footprint intersects the camera window
    vp_buildings = 0
    for p in prefabs:
        r0, c0, bh, bw = p["row0"], p["col0"], p["height"], p["width"]
        if (r0 + bh > vr) and (r0 < vr + vh) and (c0 + bw > vc) and (c0 < vc + vw):
            vp_buildings += 1

    # Max single background tile share in 01_Ground inside viewport
    _, vp_counts = np.unique(vp_gids, return_counts=True)
    vp_max_tile_pct = 100.0 * float(vp_counts.max()) / vp_total if len(vp_counts) > 0 else 100.0

    # --- Evaluate all assertions ---
    checks = [
        ("Stage2: ROAD_RESIDENTIAL+PATH >= 8.0%", res_pct >= 8.0, f"{res_pct:.2f}%"),
        ("Stage2: ROAD_MAIN in [2.0%, 15.0%]", 2.0 <= main_pct <= 15.0, f"{main_pct:.2f}%"),
        ("Stage2: BUILDING coverage >= 18.0%", bldg_pct >= 18.0, f"{bldg_pct:.2f}%"),
        ("Stage2: Placed buildings >= 250", total_bldgs >= 250, f"{total_bldgs}"),
        ("Stage2: Landmark caps (lab<=1, center<=1, mart<=1)", oaks_labs <= 1 and pokecenters <= 1 and pokemarts <= 1, f"lab={oaks_labs}, center={pokecenters}, mart={pokemarts}"),
        ("Stage2: Regular houses >= 95.0%", regular_pct >= 95.0, f"{regular_pct:.1f}%"),
        ("Stage3: TMJ GID(ROAD_RES) != GID(OPEN_GROUND)", dom_gid_road_res != dom_gid_ground and dom_gid_road_res > 0, f"road={dom_gid_road_res}, ground={dom_gid_ground}"),
        ("Stage3: Preview RGB contrast >= 28.0", rgb_distance >= 28.0, f"{rgb_distance:.2f} (road={mean_road_rgb.round(1).tolist()} vs ground={mean_ground_rgb.round(1).tolist()})"),
        ("Viewport: Visible buildings >= 3", vp_buildings >= 3, f"{vp_buildings}"),
        ("Viewport: Road share in [10.0%, 45.0%]", 10.0 <= vp_road_pct <= 45.0, f"{vp_road_pct:.2f}%"),
        ("Viewport: Max single ground tile <= 65.0%", vp_max_tile_pct <= 65.0, f"{vp_max_tile_pct:.2f}%"),
    ]

    print("=" * 88)
    print("TILEWALK MAP VALIDATION REPORT")
    print("=" * 88)
    print(f"{'CHECK':<52} | {'STATUS':<6} | {'MEASURED'}")
    print("-" * 88)
    all_passed = True
    for name, ok, val in checks:
        status = "PASS" if ok else "FAIL"
        if not ok:
            all_passed = False
        print(f"{name:<52} | {status:<6} | {val}")
    print("=" * 88)

    # --- Generate 2x2 Visual Proof Composite (validation_report.png) ---
    # Remap semantic IDs to compact 0..6 palette for plotting
    vis_sem = np.zeros_like(semantic, dtype=np.uint8)
    vis_sem[semantic == id_ground] = 0       # Dark green = block grass
    vis_sem[res_mask] = 1                    # White = residential road / footpath
    vis_sem[semantic == id_road_main] = 2    # Yellow = arterial road
    vis_sem[semantic == id_building] = 3     # Red = building
    vis_sem[semantic == id_tall_grass] = 4   # Bright green = park / tall grass
    vis_sem[semantic == id_tree] = 5         # Deep forest green = perimeter tree
    vis_sem[semantic == id_water] = 6        # Blue = water

    sem_colors = [
        "#2d6a4f",  # 0: block grass (dark green)
        "#f8fafc",  # 1: residential road (white)
        "#facc15",  # 2: arterial road (yellow)
        "#dc2626",  # 3: building (red)
        "#4ade80",  # 4: park / tall grass (bright green)
        "#0b3b1e",  # 5: tree border
        "#3b82f6",  # 6: water
    ]
    sem_labels = [
        "Block Grass",
        "Residential Road",
        "Arterial Road",
        "Building",
        "Park / Tall Grass",
        "Tree Border",
        "Water",
    ]

    fig, axes = plt.subplots(2, 2, figsize=(16, 14), dpi=140)

    # Top-Left: Color-coded semantic_grid
    ax_tl = axes[0, 0]
    ax_tl.imshow(vis_sem, cmap=ListedColormap(sem_colors), vmin=0, vmax=6, interpolation="nearest")
    ax_tl.set_title("1. Stage 2 Semantic Grid (Block Grass / Roads / Buildings)", fontsize=11, fontweight="bold")
    patches = [Patch(facecolor=c, edgecolor="#222", label=l) for c, l in zip(sem_colors, sem_labels)]
    ax_tl.legend(handles=patches, loc="upper right", fontsize=7.5, framealpha=0.92)
    ax_tl.axis("off")

    # Top-Right: home_hybrid_preview.png
    ax_tr = axes[0, 1]
    ax_tr.imshow(preview_img)
    ax_tr.set_title("2. Stage 3 Rendered Map (home_hybrid_preview.png)", fontsize=11, fontweight="bold")
    ax_tr.axis("off")

    # Bottom-Left: home_hybrid_preview.png with ROAD_RESIDENTIAL + ROAD_MAIN overlaid at 35% magenta
    ax_bl = axes[1, 0]
    overlay = prev_arr.copy()
    road_union_full = np.repeat(np.repeat((res_mask | main_mask), 16, axis=0), 16, axis=1)
    magenta = np.array([255.0, 0.0, 255.0])
    overlay[road_union_full] = 0.65 * overlay[road_union_full] + 0.35 * magenta
    ax_bl.imshow(overlay.astype(np.uint8))
    ax_bl.set_title("3. Road Mask Alignment Overlay (35% Magenta)", fontsize=11, fontweight="bold")
    ax_bl.axis("off")

    # Bottom-Right: home_hybrid_firered_view.png with measured metrics corner box
    ax_br = axes[1, 1]
    ax_br.imshow(view_img)
    ax_br.set_title(
        f"4. Camera Viewport ({vw}x{vh} @ r={vr}, c={vc})",
        fontsize=11,
        fontweight="bold",
    )
    summary_text = (
        f"Status: {'ALL PASS' if all_passed else 'FAILED'}\n"
        f"ResRoad: {res_pct:.1f}% | Main: {main_pct:.1f}%\n"
        f"Bldgs: {total_bldgs} ({bldg_pct:.1f}%)\n"
        f"RGB dist: {rgb_distance:.1f}\n"
        f"VP bldgs: {vp_buildings} | VP road: {vp_road_pct:.1f}%\n"
        f"VP max tile: {vp_max_tile_pct:.1f}%"
    )
    ax_br.text(
        0.02,
        0.97,
        summary_text,
        transform=ax_br.transAxes,
        va="top",
        ha="left",
        fontsize=8.5,
        family="monospace",
        color="white",
        bbox=dict(boxstyle="round,pad=0.4", facecolor="black", alpha=0.78, edgecolor="#facc15"),
    )
    ax_br.axis("off")

    plt.tight_layout()
    fig.savefig(report_path)
    plt.close(fig)
    print(f"Saved diagnostic composite -> {report_path}")

    return 0 if all_passed else 1


if __name__ == "__main__":
    sys.exit(main())
