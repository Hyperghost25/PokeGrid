"""Stage 2: Dominant-angle rotation, street-following compact house prefabs, and cleanup."""

from __future__ import annotations

from collections import deque
from dataclasses import dataclass
import hashlib
import math
from pathlib import Path

import geopandas as gpd
import matplotlib.pyplot as plt
from matplotlib.colors import ListedColormap
from matplotlib.patches import Patch
import numpy as np
import pandas as pd
from scipy import ndimage
from shapely.affinity import rotate, translate
from shapely.geometry import LineString, MultiLineString, box
from shapely.strtree import STRtree

# Semantic class IDs
SEM_OPEN_GROUND = 0      # Darker/medium grass block block background (17, 8, 9)
SEM_WATER = 1
SEM_TALL_GRASS = 2
SEM_TREE = 3
SEM_ROAD_RESIDENTIAL = 4 # Residential / living_street / service / unclassified (2 tiles)
SEM_ROAD_MAIN = 5        # Main arterial roads (3 tiles) -> warm tan route (211..229)
SEM_BUILDING = 6
SEM_ROAD_PATH = 7        # Footways / paths / pedestrian / cycleways (1 tile)

WALKABLE_CLASSES = (
    SEM_OPEN_GROUND,
    SEM_TALL_GRASS,
    SEM_ROAD_RESIDENTIAL,
    SEM_ROAD_PATH,
    SEM_ROAD_MAIN,
)

FOOTPATH_HIGHWAYS = {
    "footway",
    "path",
    "pedestrian",
    "cycleway",
    "steps",
    "track",
    "bridleway",
}

ARTERIAL_HIGHWAYS = {
    "motorway",
    "trunk",
    "primary",
    "secondary",
    "tertiary",
    "motorway_link",
    "trunk_link",
    "primary_link",
    "secondary_link",
    "tertiary_link",
}


@dataclass(frozen=True)
class BuildingPrefab:
    """Placed compact FireRed building prefab and its auto-detected door."""

    building_id: int
    name: str
    kind: str  # "house_red_4x4", "house_red_5x4", "house_grey_4x4", "house_grey_5x4", "house_blue_4x4", "pokecenter", "pokemart"
    row0: int
    col0: int
    height: int
    width: int
    door_row: int
    door_col: int
    has_mailbox: bool


@dataclass(frozen=True)
class PropPocket:
    """Deterministic Pallet-Town micro-scene (fences, sign, 2x4 flowers) in open grass pockets."""

    row0: int
    col0: int
    height: int
    width: int
    kind: str  # "flower_garden" or "tall_grass_park"


def _hash2(x: int, y: int, seed: int = 42) -> int:
    digest = hashlib.blake2b(f"{seed}:{x}:{y}".encode(), digest_size=4).digest()
    return int.from_bytes(digest, "little")


def compute_dominant_road_angle_deg(local_osm: gpd.GeoDataFrame) -> float:
    """Estimate dominant street grid orientation modulo 90 deg using length-weighted 4*angle."""
    if len(local_osm) == 0 or "highway" not in local_osm.columns:
        return 0.0

    hw = local_osm[local_osm["highway"].notna()]
    sum_cos = 0.0
    sum_sin = 0.0

    def accum_line(coords: list[tuple[float, float]]) -> None:
        nonlocal sum_cos, sum_sin
        for (x0, y0), (x1, y1) in zip(coords[:-1], coords[1:]):
            dx, dy = x1 - x0, y1 - y0
            length = math.hypot(dx, dy)
            if length < 1.0:
                continue
            ang = math.atan2(dy, dx)
            sum_cos += length * math.cos(4.0 * ang)
            sum_sin += length * math.sin(4.0 * ang)

    for geom in hw.geometry:
        if isinstance(geom, LineString):
            accum_line(list(geom.coords))
        elif isinstance(geom, MultiLineString):
            for part in geom.geoms:
                accum_line(list(part.coords))

    if sum_cos == 0.0 and sum_sin == 0.0:
        return 0.0
    theta_rad = 0.25 * math.atan2(sum_sin, sum_cos)
    return math.degrees(theta_rad)


def _to_local_rotated_utm(
    gdf: gpd.GeoDataFrame,
    epsg_code: int,
    origin_easting: float,
    origin_northing: float,
    rotation_deg: float,
) -> gpd.GeoDataFrame:
    if len(gdf) == 0:
        return gdf.copy()
    if gdf.crs is None:
        gdf = gdf.set_crs("EPSG:4326")
    local = gdf.to_crs(f"EPSG:{epsg_code}").copy()

    def tx(g):
        if g is None or g.is_empty:
            return None
        shifted = translate(g, xoff=-origin_easting, yoff=-origin_northing)
        if abs(rotation_deg) > 1e-6:
            return rotate(shifted, rotation_deg, origin=(0.0, 0.0))
        return shifted

    local["geometry"] = local.geometry.apply(tx)
    return local


def _rotate_mask(mask: np.ndarray | None, rotation_deg: float) -> np.ndarray | None:
    if mask is None or abs(rotation_deg) <= 1e-6:
        return mask
    rotated = ndimage.rotate(mask.astype(np.uint8), rotation_deg, reshape=False, order=0, cval=0)
    return rotated > 0


def _rasterize_geoms(
    geoms: list,
    tree: STRtree,
    grid: np.ndarray,
    value: int,
    grid_w: int,
) -> None:
    for geom in geoms:
        if geom is None or geom.is_empty:
            continue
        for idx in tree.query(geom, predicate="intersects"):
            r, c = divmod(int(idx), grid_w)
            grid[r, c] = value


def _enforce_walkability_bfs(semantic_grid: np.ndarray) -> tuple[int, int]:
    """Flood-fill from a road/ground tile and link or seal unreachable walkable pockets."""
    h, w = semantic_grid.shape
    walkable = np.isin(semantic_grid, WALKABLE_CLASSES)
    starts = np.where(
        (semantic_grid == SEM_ROAD_MAIN)
        | (semantic_grid == SEM_ROAD_RESIDENTIAL)
        | (semantic_grid == SEM_ROAD_PATH)
    )
    if len(starts[0]) == 0:
        starts = np.where(walkable)
    if len(starts[0]) == 0:
        return 0, 0

    start = (int(starts[0][0]), int(starts[1][0]))
    visited = np.zeros_like(walkable, dtype=bool)
    queue: deque[tuple[int, int]] = deque([start])
    visited[start] = True

    while queue:
        r, c = queue.popleft()
        for dr, dc in ((-1, 0), (1, 0), (0, -1), (0, 1)):
            rr, cc = r + dr, c + dc
            if 0 <= rr < h and 0 <= cc < w and walkable[rr, cc] and not visited[rr, cc]:
                visited[rr, cc] = True
                queue.append((rr, cc))

    unreachable = walkable & ~visited
    labeled, count = ndimage.label(unreachable)
    sealed, linked = 0, 0
    for lbl in range(1, count + 1):
        comp = labeled == lbl
        rs, cs = np.where(comp)
        if len(rs) < 6:
            semantic_grid[comp] = SEM_TREE
            sealed += 1
        else:
            vis_rs, vis_cs = np.where(visited)
            pr, pc = int(rs[0]), int(cs[0])
            best = int(np.argmin((vis_rs - pr) ** 2 + (vis_cs - pc) ** 2))
            tr, tc = int(vis_rs[best]), int(vis_cs[best])
            cr, cc = pr, pc
            while (cr, cc) != (tr, tc):
                if semantic_grid[cr, cc] != SEM_BUILDING:
                    semantic_grid[cr, cc] = SEM_ROAD_PATH
                    visited[cr, cc] = True
                if cr < tr:
                    cr += 1
                elif cr > tr:
                    cr -= 1
                elif cc < tc:
                    cc += 1
                elif cc > tc:
                    cc -= 1
            visited |= comp
            linked += 1
    return sealed, linked


def build_and_cleanup_semantic_grid(
    overture_buildings_gdf: gpd.GeoDataFrame,
    osm_gdf: gpd.GeoDataFrame,
    exg_lawn_mask: np.ndarray | None,
    exg_tree_mask: np.ndarray | None,
    sam2_gdf: gpd.GeoDataFrame | None,
    epsg_code: int,
    origin_easting: float,
    origin_northing: float,
    radius_m: float,
    tile_size_m: float,
) -> tuple[np.ndarray, list[BuildingPrefab], list[PropPocket], dict[str, float]]:
    """Stage 2: Rotate to dominant angle, carve roads on dark grass, stamp compact houses."""
    grid_w = int(round((2.0 * radius_m) / tile_size_m))
    grid_h = grid_w

    unrotated_osm = _to_local_rotated_utm(osm_gdf, epsg_code, origin_easting, origin_northing, 0.0)
    theta_deg = compute_dominant_road_angle_deg(unrotated_osm)
    rotation_deg = -theta_deg

    local_osm = _to_local_rotated_utm(osm_gdf, epsg_code, origin_easting, origin_northing, rotation_deg)
    local_overture = _to_local_rotated_utm(
        overture_buildings_gdf, epsg_code, origin_easting, origin_northing, rotation_deg
    )
    local_sam2 = (
        _to_local_rotated_utm(sam2_gdf, epsg_code, origin_easting, origin_northing, rotation_deg)
        if sam2_gdf is not None
        else gpd.GeoDataFrame(geometry=[], crs=f"EPSG:{epsg_code}")
    )

    rot_tree = _rotate_mask(exg_tree_mask, rotation_deg)

    tile_boxes = []
    for r in range(grid_h):
        y1 = radius_m - r * tile_size_m
        y0 = y1 - tile_size_m
        for c in range(grid_w):
            x0 = -radius_m + c * tile_size_m
            x1 = x0 + tile_size_m
            tile_boxes.append(box(x0, y0, x1, y1))
    tree = STRtree(tile_boxes)

    # 1. Default non-road block background = darker/medium grass (17, 8, 9)
    semantic = np.full((grid_h, grid_w), SEM_OPEN_GROUND, dtype=np.uint8)

    # 2. Water
    water_geoms = []
    if len(local_osm) > 0:
        if "waterway" in local_osm.columns:
            water_geoms.extend(local_osm[local_osm["waterway"].notna()]["geometry"].tolist())
        if "natural" in local_osm.columns:
            water_geoms.extend(local_osm[local_osm["natural"].eq("water")]["geometry"].tolist())
    _rasterize_geoms(water_geoms, tree, semantic, SEM_WATER, grid_w)

    # 3. Roads:
    #    - Main arterial roads: ~3 tiles wide (tan path 211..229)
    #    - Residential / service / unclassified lanes: ~2 tiles wide (ROAD_RESIDENTIAL)
    #    - Footpaths / cycleways / steps: ~1 tile wide (ROAD_PATH)
    road_main_mask = np.zeros((grid_h, grid_w), dtype=bool)
    road_res_mask = np.zeros((grid_h, grid_w), dtype=bool)
    road_path_mask = np.zeros((grid_h, grid_w), dtype=bool)
    if "highway" in local_osm.columns:
        hw_df = local_osm[local_osm["highway"].notna()]
        for _, row in hw_df.iterrows():
            hw = str(row["highway"])
            geom = row.geometry
            if geom is None or geom.is_empty:
                continue
            if hw in ARTERIAL_HIGHWAYS:
                buf_m = 1.25 * tile_size_m  # ~3 tiles wide
                target = road_main_mask
            elif hw in FOOTPATH_HIGHWAYS:
                buf_m = 0.45 * tile_size_m  # ~1 tile wide
                target = road_path_mask
            else:
                buf_m = 0.90 * tile_size_m  # ~2 tiles wide for residential/unclassified/service
                target = road_res_mask

            for idx in tree.query(geom.buffer(buf_m), predicate="intersects"):
                r, c = divmod(int(idx), grid_w)
                target[r, c] = True

    semantic[road_path_mask] = SEM_ROAD_PATH
    semantic[road_res_mask] = SEM_ROAD_RESIDENTIAL
    semantic[road_main_mask] = SEM_ROAD_MAIN
    any_road_mask = road_main_mask | road_res_mask | road_path_mask

    # 4. Parks / leisure tall grass (preserve west sports park)
    park_mask = np.zeros((grid_h, grid_w), dtype=bool)
    for col in ("leisure", "landuse"):
        if col in local_osm.columns:
            geoms = local_osm[local_osm[col].notna()]["geometry"].tolist()
            tmp = np.zeros_like(semantic)
            _rasterize_geoms(geoms, tree, tmp, 1, grid_w)
            park_mask |= tmp == 1
    park_mask &= ~(any_road_mask | (semantic == SEM_WATER))
    semantic[park_mask] = SEM_TALL_GRASS

    # 5. Outer 2-tile-deep 2x2 FireRed tree perimeter (+ park rim)
    tree_mask = np.zeros((grid_h, grid_w), dtype=bool)
    for r in range(0, grid_h - 1, 2):
        for c in range(0, grid_w - 1, 2):
            if r < 2 or r >= grid_h - 2 or c < 2 or c >= grid_w - 2:
                if not np.any(any_road_mask[r : r + 2, c : c + 2]):
                    tree_mask[r : r + 2, c : c + 2] = True

    if np.any(park_mask):
        park_eroded = ndimage.binary_erosion(park_mask, structure=np.ones((5, 5), dtype=bool))
        park_rim = park_mask & ~park_eroded
        for r in range(2, grid_h - 3, 2):
            for c in range(2, grid_w - 3, 2):
                if np.all(park_rim[r : r + 2, c : c + 2]) and not np.any(
                    any_road_mask[r - 1 : r + 3, c - 1 : c + 3]
                ):
                    tree_mask[r : r + 2, c : c + 2] = True

    semantic[tree_mask] = SEM_TREE

    # 6. Compact residential house prefabs (4x4 and 5x4), tightly following streets
    #    Buildings only avoid roads, water, trees, tall grass, and overlapping another building footprint.
    bldg_source = local_overture if len(local_overture) > 0 else (
        local_osm[local_osm["building"].notna()] if "building" in local_osm.columns else local_osm.iloc[0:0]
    )
    if len(local_sam2) > 0:
        bldg_source = gpd.GeoDataFrame(
            pd.concat([bldg_source[["geometry"]], local_sam2[["geometry"]]], ignore_index=True),
            crs=f"EPSG:{epsg_code}",
        )

    candidates = []
    for _, row in bldg_source.iterrows():
        geom = row.geometry
        if geom is None or geom.is_empty:
            continue
        area_m2 = float(geom.area)
        cent = geom.centroid
        if abs(cent.x) > radius_m - 10.0 or abs(cent.y) > radius_m - 10.0:
            continue
        cc = int(round((cent.x + radius_m) / tile_size_m))
        cr = int(round((radius_m - cent.y) / tile_size_m))
        nm = row.get("names") if "names" in bldg_source.columns else None
        name_str = str(nm) if nm and str(nm) not in ("None", "nan") else ""
        candidates.append((area_m2, cr, cc, name_str))

    # Place largest buildings first so the 1 optional PokéCenter / PokéMart sit on prominent lots,
    # and compact 4x4/5x4 residential houses pack densely along the streets.
    candidates.sort(key=lambda x: x[0], reverse=True)

    # Strict obstacle mask: roads, water, trees, tall grass, and solid building footprints (NO 1-tile padding gap!)
    blocked = (
        any_road_mask
        | (semantic == SEM_WATER)
        | (semantic == SEM_TREE)
        | (semantic == SEM_TALL_GRASS)
    ).copy()

    nudge_offsets = [
        (0, 0),
        (-1, 0), (1, 0), (0, -1), (0, 1),
        (-1, -1), (-1, 1), (1, -1), (1, 1),
        (-2, 0), (2, 0), (0, -2), (0, 2),
    ]

    prefabs: list[BuildingPrefab] = []
    pokecenter_done = False
    pokemart_done = False

    house_variants_5x4 = ("house_red_5x4", "house_grey_5x4")
    house_variants_4x4 = ("house_red_4x4", "house_blue_4x4", "house_grey_4x4")

    for area_m2, cr, cc, name_str in candidates:
        # At most 1 PokéCenter and 1 PokéMart total on the entire map; everything else is residential houses
        if not pokecenter_done and area_m2 >= 250.0:
            kind, bh, bw = "pokecenter", 5, 5
        elif not pokemart_done and area_m2 >= 180.0 and pokecenter_done:
            kind, bh, bw = "pokemart", 4, 4
        elif area_m2 >= 130.0:
            hv = _hash2(cc, cr, seed=55)
            kind = house_variants_5x4[hv % len(house_variants_5x4)]
            bh, bw = 4, 5
        else:
            hv = _hash2(cc, cr, seed=55)
            kind = house_variants_4x4[hv % len(house_variants_4x4)]
            bh, bw = 4, 4

        base_r0 = cr - bh // 2
        base_c0 = cc - bw // 2

        placed_rc = None
        for dr, dc in nudge_offsets:
            r0, c0 = base_r0 + dr, base_c0 + dc
            if r0 < 2 or c0 < 2 or r0 + bh >= grid_h - 2 or c0 + bw >= grid_w - 2:
                continue
            if np.any(blocked[r0 : r0 + bh, c0 : c0 + bw]):
                continue
            placed_rc = (r0, c0)
            break

        # If a 5x4 house couldn't fit, try compact 4x4 fallback so blocks stay populated
        if placed_rc is None and bw == 5 and kind in house_variants_5x4:
            kind = "house_red_4x4" if "red" in kind else "house_grey_4x4"
            bh, bw = 4, 4
            base_r0 = cr - bh // 2
            base_c0 = cc - bw // 2
            for dr, dc in nudge_offsets:
                r0, c0 = base_r0 + dr, base_c0 + dc
                if r0 < 2 or c0 < 2 or r0 + bh >= grid_h - 2 or c0 + bw >= grid_w - 2:
                    continue
                if np.any(blocked[r0 : r0 + bh, c0 : c0 + bw]):
                    continue
                placed_rc = (r0, c0)
                break

        if placed_rc is None:
            continue

        r0, c0 = placed_rc
        if kind == "pokecenter":
            pokecenter_done = True
            door_c = c0 + 2
        elif kind == "pokemart":
            pokemart_done = True
            door_c = c0 + 2
        elif "red" in kind:
            door_c = c0 + 1
        elif "grey" in kind:
            door_c = c0 + 2 if bw == 5 else c0 + 2
        else:
            door_c = c0 + 1

        # Only mark solid building footprint as blocked (0-1 tile spacing between neighbors is allowed)
        semantic[r0 : r0 + bh, c0 : c0 + bw] = SEM_BUILDING
        blocked[r0 : r0 + bh, c0 : c0 + bw] = True

        # Optional mailbox 1 tile left if that tile happens to be open grass (never block another house for it)
        has_mb = bool(
            "red" in kind
            and c0 - 1 >= 2
            and semantic[r0 + bh - 1, c0 - 1] == SEM_OPEN_GROUND
            and not blocked[r0 + bh - 1, c0 - 1]
        )

        bid = len(prefabs) + 1
        b_label = name_str if name_str else f"{kind}_{bid:03d}"
        prefabs.append(
            BuildingPrefab(
                building_id=bid,
                name=b_label,
                kind=kind,
                row0=r0,
                col0=c0,
                height=bh,
                width=bw,
                door_row=r0 + bh - 1,
                door_col=door_c,
                has_mailbox=has_mb,
            )
        )

    # 7. Micro-props (fences, sign, 2x4 red flowers) in remaining open grass pockets >= 6x4
    prop_pockets: list[PropPocket] = []
    occupied_all = blocked | (semantic == SEM_BUILDING)
    prop_avail = (semantic == SEM_OPEN_GROUND) & ~ndimage.binary_dilation(
        occupied_all, structure=np.ones((3, 3), dtype=bool)
    )
    for pr in range(4, grid_h - 8, 7):
        for pc in range(4, grid_w - 10, 8):
            if not np.all(prop_avail[pr : pr + 4, pc : pc + 6]):
                continue
            hv = _hash2(pc, pr, seed=91) % 100
            if hv >= 55:
                continue
            prop_avail[max(0, pr - 1) : pr + 5, max(0, pc - 1) : pc + 7] = False
            kind = (
                "tall_grass_park"
                if (hv < 20 and rot_tree is not None and np.any(rot_tree[pr : pr + 4, pc : pc + 6]))
                else "flower_garden"
            )
            if kind == "tall_grass_park":
                semantic[pr + 1 : pr + 4, pc + 1 : pc + 5] = SEM_TALL_GRASS
            prop_pockets.append(PropPocket(row0=pr, col0=pc, height=4, width=6, kind=kind))

    # 8. Walkability BFS check
    sealed_cnt, linked_cnt = _enforce_walkability_bfs(semantic)

    stats = {
        "rotation_deg": float(rotation_deg),
        "theta_deg": float(theta_deg),
        "overture_candidates": int(len(candidates)),
        "placed_prefabs": int(len(prefabs)),
        "skipped_cramped": int(len(candidates) - len(prefabs)),
        "prop_pockets": int(len(prop_pockets)),
        "bfs_sealed_pockets": int(sealed_cnt),
        "bfs_linked_pockets": int(linked_cnt),
    }
    return semantic, prefabs, prop_pockets, stats


def save_semantic_debug_png(
    semantic_grid: np.ndarray,
    prefabs: list[BuildingPrefab],
    output_path: Path,
    epsg_code: int,
    tile_size_m: float,
    stats: dict[str, float],
) -> None:
    """Save a color-coded matplotlib visualization of the figure-ground flipped semantic grid."""
    colors = [
        "#2d6a4f",  # 0 OPEN_GROUND (dark grass blocks)
        "#3b82f6",  # 1 WATER
        "#4ade80",  # 2 TALL_GRASS
        "#0b3b1e",  # 3 TREE (2x2 perimeter)
        "#f8fafc",  # 4 ROAD_RESIDENTIAL (2-tile residential streets)
        "#facc15",  # 5 ROAD_MAIN (3-tile arterial roads)
        "#dc2626",  # 6 BUILDING (compact house prefabs)
        "#e2e8f0",  # 7 ROAD_PATH (1-tile footpaths)
    ]
    labels = [
        "0: GRASS_BLOCKS (17/8/9)",
        "1: WATER",
        "2: TALL_GRASS",
        "3: TREE_BORDER (2x2)",
        "4: ROAD_RESIDENTIAL (662)",
        "5: ROAD_MAIN (tan)",
        "6: HOUSE_PREFABS (4x4/5x4)",
        "7: ROAD_PATH (662)",
    ]
    cmap = ListedColormap(colors)

    fig, ax = plt.subplots(figsize=(10, 10), dpi=160)
    ax.imshow(semantic_grid, cmap=cmap, vmin=0, vmax=7, interpolation="nearest")

    if prefabs:
        ax.scatter(
            [p.door_col for p in prefabs],
            [p.door_row for p in prefabs],
            c="#facc15",
            edgecolors="#000000",
            s=18,
            marker="*",
            zorder=5,
        )

    patches = [Patch(facecolor=c, edgecolor="#222", label=lbl) for c, lbl in zip(colors, labels)]
    ax.legend(handles=patches, loc="upper right", fontsize=8, framealpha=0.92)
    ax.set_title(
        f"TileWalk Semantic Grid ({semantic_grid.shape[1]}x{semantic_grid.shape[0]} @ {tile_size_m}m, EPSG:{epsg_code})\n"
        f"Rotated +{stats['rotation_deg']:.2f} deg | Placed {int(stats['placed_prefabs'])}/{int(stats['overture_candidates'])} houses "
        f"| Prop gardens: {int(stats['prop_pockets'])} | BFS fixed: {int(stats['bfs_linked_pockets'])}",
        fontsize=9.5,
    )
    ax.set_xlabel("Grid X (tiles)")
    ax.set_ylabel("Grid Y (tiles)")
    plt.tight_layout()
    output_path.parent.mkdir(parents=True, exist_ok=True)
    fig.savefig(output_path)
    plt.close(fig)
