"""End-to-end 3-stage Pallet-Town hybrid map pipeline:

Stage 1: Overture Maps buildings + OSM highways/water/parks + Satellite GeoTIFF ExG (optional SAM2)
Stage 2: Dominant road rotation + street-following compact house prefabs + BFS walkability
Stage 3: 5-layer Tiled (.tmj / .tsj / atlas PNG) exporter + FireRed preview PNGs + validation metadata
"""

from __future__ import annotations

import argparse
from dataclasses import asdict
import json
from pathlib import Path
import sys

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))

from render_test_map import TilesetRenderer
from stage1_extract import (
    compute_latlon_bbox,
    extract_exg_vegetation,
    fetch_osm_vectors,
    fetch_overture_buildings,
    fetch_satellite_geotiff,
    run_sam2_masks,
)
from stage2_semantic_grid import (
    SEM_BUILDING,
    SEM_OPEN_GROUND,
    SEM_ROAD_MAIN,
    SEM_ROAD_PATH,
    SEM_ROAD_RESIDENTIAL,
    SEM_TALL_GRASS,
    SEM_TREE,
    SEM_WATER,
    BuildingPrefab,
    build_and_cleanup_semantic_grid,
    save_semantic_debug_png,
)
from stage3_tiled_export import export_tiled_project, render_tmj_layers_preview

DEFAULT_LAT = 37.7749
DEFAULT_LON = -122.4194
DEFAULT_RADIUS_M = 300.0
DEFAULT_TILE_SIZE_M = 3.0


def _pick_residential_intersection(
    semantic_grid: np.ndarray,
    prefabs: list[BuildingPrefab],
    ground_layer: np.ndarray,
) -> tuple[int, int]:
    """Select a residential street intersection near map center with rich building + road context."""
    h, w = semantic_grid.shape
    cr, cc = h // 2, w // 2
    vw, vh = 32, 22

    res_rs, res_cs = np.where(semantic_grid == SEM_ROAD_RESIDENTIAL)
    if len(res_rs) == 0:
        return cr, cc

    # Sort residential road tiles by proximity to center
    dists = (res_rs - cr) ** 2 + (res_cs - cc) ** 2
    order = np.argsort(dists)
    for idx in order[:400]:
        r, c = int(res_rs[idx]), int(res_cs[idx])
        vr = int(np.clip(r - vh // 2, 0, h - vh))
        vc = int(np.clip(c - vw // 2, 0, w - vw))
        vp = semantic_grid[vr : vr + vh, vc : vc + vw]
        vp_g = ground_layer[vr : vr + vh, vc : vc + vw]
        road_pct = float(np.mean(np.isin(vp, (SEM_ROAD_RESIDENTIAL, SEM_ROAD_PATH, SEM_ROAD_MAIN))))
        _, counts = np.unique(vp_g, return_counts=True)
        max_tile_pct = float(counts.max()) / vp_g.size
        vis_bldgs = sum(
            1
            for p in prefabs
            if (p.row0 + p.height > vr)
            and (p.row0 < vr + vh)
            and (p.col0 + p.width > vc)
            and (p.col0 < vc + vw)
        )
        if 0.14 <= road_pct <= 0.42 and max_tile_pct <= 0.60 and vis_bldgs >= 5:
            return r, c

    return int(res_rs[order[0]]), int(res_cs[order[0]])


def main() -> None:
    parser = argparse.ArgumentParser(description="Run 3-stage Pallet-Town hybrid map pipeline.")
    parser.add_argument("--lat", type=float, default=DEFAULT_LAT)
    parser.add_argument("--lon", type=float, default=DEFAULT_LON)
    parser.add_argument("--dist", type=float, default=DEFAULT_RADIUS_M)
    parser.add_argument("--tile-size", type=float, default=DEFAULT_TILE_SIZE_M)
    parser.add_argument("--data-dir", type=Path, default=Path("data"))
    parser.add_argument("--tiled-dir", type=Path, default=Path("tiled"))
    parser.add_argument("--debug-png", type=Path, default=Path("home_semantic_debug.png"))
    parser.add_argument("--preview-png", type=Path, default=Path("home_hybrid_preview.png"))
    parser.add_argument("--view-png", type=Path, default=Path("home_hybrid_firered_view.png"))
    parser.add_argument("--use-sam2", action="store_true", help="Run CUDA SAM 2 pass if available")
    parser.add_argument("--skip-sat", action="store_true", help="Skip satellite GeoTIFF & ExG pass")
    parser.add_argument("--force-download", action="store_true", help="Re-download cached inputs")
    args = parser.parse_args()

    min_lon, min_lat, max_lon, max_lat, epsg_code, origin_e, origin_n = compute_latlon_bbox(
        args.lat, args.lon, args.dist
    )
    bbox = (min_lon, min_lat, max_lon, max_lat)
    grid_w = int(round((2.0 * args.dist) / args.tile_size))
    grid_h = grid_w

    print(f"[Stage 1] BBox={bbox}, UTM EPSG:{epsg_code}, Grid={grid_w}x{grid_h} @ {args.tile_size}m")

    overture_path = args.data_dir / "overture_buildings.geojson"
    osm_path = args.data_dir / "osm_features.geojson"
    sat_path = args.data_dir / "home_satellite.tif"

    overture_gdf = fetch_overture_buildings(bbox, overture_path, force=args.force_download)
    print(f"[Stage 1] Overture buildings: {len(overture_gdf)} -> {overture_path}")

    osm_gdf = fetch_osm_vectors(args.lat, args.lon, args.dist, osm_path, force=args.force_download)
    print(f"[Stage 1] OSM features: {len(osm_gdf)} -> {osm_path}")

    exg_lawn = None
    exg_tree = None
    sam2_gdf = None
    if not args.skip_sat:
        try:
            fetch_satellite_geotiff(
                bbox,
                epsg_code,
                origin_e,
                origin_n,
                args.dist,
                sat_path,
                force=args.force_download,
            )
            exg_lawn, exg_tree = extract_exg_vegetation(sat_path, grid_h, grid_w)
            print(
                f"[Stage 1] Satellite ExG -> {sat_path} "
                f"(lawn cells: {int(exg_lawn.sum())}, tree cells: {int(exg_tree.sum())})"
            )
            if args.use_sam2:
                sam2_gdf = run_sam2_masks(sat_path, grid_h, grid_w)
        except Exception as exc:
            print(f"[Stage 1] Satellite/ExG warning (continuing with vector layers): {exc}")

    # Stage 2: Dominant-angle rotation + Pallet Town prefab placement + cleanup
    semantic_grid, prefabs, prop_pockets, stats = build_and_cleanup_semantic_grid(
        overture_buildings_gdf=overture_gdf,
        osm_gdf=osm_gdf,
        exg_lawn_mask=exg_lawn,
        exg_tree_mask=exg_tree,
        sam2_gdf=sam2_gdf,
        epsg_code=epsg_code,
        origin_easting=origin_e,
        origin_northing=origin_n,
        radius_m=args.dist,
        tile_size_m=args.tile_size,
    )
    save_semantic_debug_png(
        semantic_grid, prefabs, args.debug_png, epsg_code, args.tile_size, stats
    )
    print(f"[Stage 2] Semantic debug PNG -> {args.debug_png} | Stats: {stats}")

    # Stage 3: Pallet Town 5-layer Tiled (.tmj) export + FireRed layer preview
    renderer = TilesetRenderer(
        Path("pokefirered/data/tilesets/primary/general"),
        Path("pokefirered/data/tilesets/secondary/pallet_town"),
    )
    tmj_path, tsj_path, atlas_path, layers, _ = export_tiled_project(
        semantic_grid=semantic_grid,
        prefabs=prefabs,
        prop_pockets=prop_pockets,
        renderer=renderer,
        output_dir=args.tiled_dir,
        epsg_code=epsg_code,
        origin_easting=origin_e,
        origin_northing=origin_n,
        radius_m=args.dist,
        tile_size_m=args.tile_size,
        rotation_deg=stats["rotation_deg"],
        home_lat=args.lat,
        home_lon=args.lon,
    )
    print(f"[Stage 3] Tiled export -> {tmj_path} (tileset: {tsj_path}, atlas: {atlas_path})")

    player_rc = _pick_residential_intersection(semantic_grid, prefabs, layers[0])
    view_bbox = render_tmj_layers_preview(
        layers=layers,
        renderer=renderer,
        output_path=args.preview_png,
        view_output_path=args.view_png,
        center_rc=player_rc,
        player_sprite_path=Path("pokefirered/graphics/object_events/pics/people/red_normal.png"),
    )

    # Save semantic grid + metadata for automated validation
    args.data_dir.mkdir(parents=True, exist_ok=True)
    np.save(args.data_dir / "semantic_grid.npy", semantic_grid)
    meta = {
        "semantic_ids": {
            "OPEN_GROUND": SEM_OPEN_GROUND,
            "WATER": SEM_WATER,
            "TALL_GRASS": SEM_TALL_GRASS,
            "TREE": SEM_TREE,
            "ROAD_RESIDENTIAL": SEM_ROAD_RESIDENTIAL,
            "ROAD_MAIN": SEM_ROAD_MAIN,
            "BUILDING": SEM_BUILDING,
            "ROAD_PATH": SEM_ROAD_PATH,
        },
        "prefabs": [asdict(p) for p in prefabs],
        "player_rc": [int(player_rc[0]), int(player_rc[1])],
        "view_bbox": [int(v) for v in view_bbox],
        "stats": stats,
    }
    (args.data_dir / "pipeline_meta.json").write_text(json.dumps(meta, indent=2))
    print(f"[Stage 3] Preview PNGs -> {args.preview_png}, {args.view_png} (view_bbox={view_bbox})")


if __name__ == "__main__":
    main()
