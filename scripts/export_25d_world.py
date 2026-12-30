"""Export Stage 2 semantic grid, Tiled metadata/props, and processed pixel assets for the 2.5D client."""

from __future__ import annotations

import json
from pathlib import Path
import shutil

import numpy as np
from PIL import Image
from scipy import ndimage


def _extract_prop_value(props: list[dict], name: str, default=None):
    for p in props:
        if p.get("name") == name:
            return p.get("value", default)
    return default


def export_25d_world(
    semantic_npy: Path,
    meta_json: Path,
    tmj_path: Path,
    processed_assets_dir: Path,
    client_public_dir: Path,
) -> Path:
    semantic_grid = np.load(semantic_npy)
    height, width = semantic_grid.shape

    with meta_json.open("r", encoding="utf-8") as f:
        meta = json.load(f)

    with tmj_path.open("r", encoding="utf-8") as f:
        tmj = json.load(f)

    props = tmj.get("properties", [])
    gps_meta = {
        "homeLat": float(_extract_prop_value(props, "home_lat", 37.7749)),
        "homeLon": float(_extract_prop_value(props, "home_lon", -122.4194)),
        "epsgCode": int(_extract_prop_value(props, "epsg_code", 32644)),
        "originEasting": float(_extract_prop_value(props, "origin_easting", 0.0)),
        "originNorthing": float(_extract_prop_value(props, "origin_northing", 0.0)),
        "minEasting": float(_extract_prop_value(props, "min_easting", 0.0)),
        "maxNorthing": float(_extract_prop_value(props, "max_northing", 0.0)),
        "metersPerTile": float(_extract_prop_value(props, "meters_per_tile", 3.0)),
        "rotationDeg": float(_extract_prop_value(props, "rotation_deg", 0.0)),
    }

    # Build 2x2 tree billboard centers matching Stage 3's snapped perimeter forest
    tree_mask = semantic_grid == 3
    trees: list[dict[str, float]] = []
    for r in range(0, height - 1, 2):
        for c in range(0, width - 1, 2):
            if np.all(tree_mask[r : r + 2, c : c + 2]):
                trees.append({"row": r + 1.0, "col": c + 1.0})

    # Metatile constants matching stage3_tiled_export mid_to_gid lookup from pokefirered_pallet.tsj
    MT_SIGN_METAL = 2
    MT_SIGN_WOOD = 3
    MT_FENCE_H = 231
    MT_PALLET_FENCE = 644

    fences: list[dict[str, int]] = []
    signs: list[dict[str, object]] = []

    with (tmj_path.parent / "pokefirered_pallet.tsj").open("r", encoding="utf-8") as f:
        tsj = json.load(f)
    mid_to_gid: dict[int, int] = {}
    for tile_entry in tsj.get("tiles", []):
        gid = int(tile_entry["id"]) + 1
        mid_prop = _extract_prop_value(tile_entry.get("properties", []), "metatile_id")
        if mid_prop is not None:
            mid_to_gid[int(mid_prop)] = gid

    fence_gids = {mid_to_gid.get(MT_FENCE_H, -1), mid_to_gid.get(MT_PALLET_FENCE, -1)} - {-1}
    sign_gids = {mid_to_gid.get(MT_SIGN_WOOD, -1), mid_to_gid.get(MT_SIGN_METAL, -1)} - {-1}

    for layer_name in ("02_Encounters_Decor", "03_Buildings_Lower"):
        layer = next((l for l in tmj.get("layers", []) if l.get("name") == layer_name), None)
        if layer is None:
            continue
        larr = np.array(layer["data"], dtype=np.int32).reshape(height, width)
        if fence_gids:
            fr, fc = np.where(np.isin(larr, list(fence_gids)))
            for r, c in zip(fr, fc):
                fences.append({"row": int(r), "col": int(c)})
        if sign_gids:
            sr, sc = np.where(np.isin(larr, list(sign_gids)))
            for r, c in zip(sr, sc):
                signs.append({"row": int(r), "col": int(c), "label": "Neighborhood Signpost"})

    # Deterministic neighborhood dressing: white fences along north border of open grass / park zones
    # and wooden signposts beside tall-grass patches / spawn / landmarks so all custom props appear naturally.
    occupied = set((f["row"], f["col"]) for f in fences) | set((s["row"], s["col"]) for s in signs)
    for r in range(2, height - 2):
        for c in range(2, width - 2):
            if semantic_grid[r, c] != 0 or (r, c) in occupied:
                continue
            # White fence directly north of a tall-grass park tile (leaving gaps every 5 tiles)
            if semantic_grid[r + 1, c] == 2 and (c % 5 != 0):
                # Ensure it doesn't block a building door
                if all(abs(p["door_row"] + 1 - r) + abs(p["door_col"] - c) > 1 for p in meta.get("prefabs", [])):
                    fences.append({"row": r, "col": c})
                    occupied.add((r, c))

    # Signposts near spawn & key landmarks
    for p in meta.get("prefabs", []):
        if p.get("kind") in ("pokecenter", "pokemart"):
            sr, sc = int(p["door_row"]), int(p["col0"]) - 1
            if 0 <= sr < height and 0 <= sc < width and semantic_grid[sr, sc] == 0 and (sr, sc) not in occupied:
                label = "PokéCenter Rest Hall" if p["kind"] == "pokecenter" else "Supply PokéMart"
                signs.append({"row": sr, "col": sc, "label": label})
                occupied.add((sr, sc))

    # Collect collision grid: 0 = walkable, 1 = solid
    # Walkable semantic classes: OPEN_GROUND (0), TALL_GRASS (2), ROAD_RESIDENTIAL (4), ROAD_MAIN (5), ROAD_PATH (7)
    walkable_mask = np.isin(semantic_grid, [0, 2, 4, 5, 7])
    collision = (~walkable_mask).astype(np.uint8)
    for f_pos in fences:
        collision[f_pos["row"], f_pos["col"]] = 1
    for s_pos in signs:
        collision[int(s_pos["row"]), int(s_pos["col"])] = 1

    def _clean_bldg_name(raw_name: str, kind: str) -> str:
        s = str(raw_name).strip()
        if s.startswith("{") and "'primary':" in s:
            import ast
            try:
                d = ast.literal_eval(s)
                if isinstance(d, dict) and d.get("primary"):
                    return str(d["primary"])
            except Exception:
                pass
        if kind == "pokecenter":
            return "PokéCenter Rest Hall"
        if kind == "pokemart":
            return "Supply PokéMart"
        return s.replace("_", " ").title()

    buildings = []
    for p in meta.get("prefabs", []):
        kind = str(p["kind"])
        buildings.append(
            {
                "id": int(p["building_id"]),
                "name": _clean_bldg_name(str(p["name"]), kind),
                "kind": kind,
                "row0": int(p["row0"]),
                "col0": int(p["col0"]),
                "height": int(p["height"]),
                "width": int(p["width"]),
                "doorRow": int(p["door_row"]),
                "doorCol": int(p["door_col"]),
                "hasMailbox": bool(p.get("has_mailbox", False)),
            }
        )
        # Ensure the tile right in front of each door is walkable
        dr, dc = int(p["door_row"]), int(p["door_col"])
        if 0 <= dr + 1 < height and 0 <= dc < width and semantic_grid[dr + 1, dc] not in (1, 3, 6):
            collision[dr + 1, dc] = 0

    player_rc = meta.get("player_rc", [height // 2, width // 2])
    pr, pc = int(player_rc[0]), int(player_rc[1])
    if collision[pr, pc] != 0:
        # Snap to nearest walkable road tile around center
        best_d = 1e9
        for r in range(height):
            for c in range(width):
                if collision[r, c] == 0 and semantic_grid[r, c] in (4, 5, 7):
                    d = (r - pr) ** 2 + (c - pc) ** 2
                    if d < best_d:
                        best_d = d
                        pr, pc = r, c

    # Copy required processed assets to client/public/assets/
    assets_out = client_public_dir / "assets"
    assets_out.mkdir(parents=True, exist_ok=True)
    needed_files = [
        "tex_grass_ground.png",
        "tex_road_path.png",
        "tex_building_wall_front.png",
        "tex_building_wall_side.png",
        "tex_building_roof_red.png",
        "prop_tall_grass.png",
        "prop_tree_pine.png",
        "prop_fence_white.png",
        "prop_sign_wood.png",
        "prop_door_wood.png",
        "char_player_walk_sheet.png",
    ]
    for fname in needed_files:
        src = processed_assets_dir / fname
        if not src.exists():
            raise FileNotFoundError(f"Missing processed asset: {src}")
        shutil.copy2(src, assets_out / fname)

    # Export rotation-aligned real satellite overlay PNG for the Admin Map Editor
    real_overlay_url: str | None = None
    sat_tif = semantic_npy.parent / "home_satellite.tif"
    if sat_tif.exists():
        try:
            import rasterio

            with rasterio.open(sat_tif) as ds:
                rgb = np.moveaxis(ds.read([1, 2, 3]), 0, -1).astype(np.uint8)
            rot_deg = float(gps_meta["rotationDeg"])
            alpha_mask = np.full(rgb.shape[:2], 255, dtype=np.uint8)
            if abs(rot_deg) > 1e-6:
                rot_rgb = ndimage.rotate(rgb, rot_deg, reshape=False, order=1, mode="constant", cval=0)
                rot_a = ndimage.rotate(alpha_mask, rot_deg, reshape=False, order=1, mode="constant", cval=0)
            else:
                rot_rgb, rot_a = rgb, alpha_mask
            rgba = np.dstack([rot_rgb, rot_a]).astype(np.uint8)
            Image.fromarray(rgba, mode="RGBA").save(assets_out / "real_satellite_overlay.png", optimize=True)
            real_overlay_url = "/assets/real_satellite_overlay.png"
        except Exception as exc:
            print(f"Warning: could not export satellite overlay: {exc}")

    world_payload = {
        "width": int(width),
        "height": int(height),
        "gps": gps_meta,
        "playerStart": [pr, pc],
        "semanticIds": meta.get("semantic_ids", {}),
        "realMapOverlay": real_overlay_url,
        "grid": semantic_grid.ravel().astype(int).tolist(),
        "collision": collision.ravel().astype(int).tolist(),
        "buildings": buildings,
        "trees": trees,
        "fences": fences,
        "signs": signs,
    }

    world_path = client_public_dir / "world.json"
    with world_path.open("w", encoding="utf-8") as f:
        json.dump(world_payload, f, separators=(",", ":"))

    print(
        f"Exported 2.5D world -> {world_path} "
        f"({width}x{height}, {len(buildings)} buildings, {len(trees)} 2x2 trees, "
        f"{int((semantic_grid == 2).sum())} tall grass, {len(fences)} fences, {len(signs)} signs), "
        f"playerStart=({pr},{pc})"
    )
    return world_path


if __name__ == "__main__":
    export_25d_world(
        semantic_npy=Path("data/semantic_grid.npy"),
        meta_json=Path("data/pipeline_meta.json"),
        tmj_path=Path("tiled/home_test_map.tmj"),
        processed_assets_dir=Path("assets/processed"),
        client_public_dir=Path("client/public"),
    )
