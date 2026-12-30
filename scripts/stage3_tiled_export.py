"""Stage 3: Figure-ground-flipped Pallet-Town 5-layer Tiled (.tmj) + .tsj atlas exporter."""

from __future__ import annotations

import json
from pathlib import Path

import numpy as np
from PIL import Image

from render_test_map import (
    MT_CROWN_L,
    MT_CROWN_R,
    MT_FENCE_H,
    MT_FLOWER,
    MT_SIGN_METAL,
    MT_SIGN_WOOD,
    MT_TALL_GRASS,
    MT_TREE_BASE_IN_L,
    MT_TREE_BASE_IN_R,
    MT_TREE_BASE_L,
    MT_TREE_BASE_R,
    MT_TREE_IN_TL,
    MT_TREE_IN_TR,
    MT_TREE_OUT_TL,
    MT_TREE_OUT_TR,
    MT_TREE_OVL_IN_L,
    MT_TREE_OVL_IN_R,
    MT_TREE_OVL_L,
    MT_TREE_OVL_R,
    MT_WATER,
    POKECENTER_STAMP,
    POKEMART_STAMP,
    TilesetRenderer,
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
    PropPocket,
)

# Pallet Town ground & 9-slice grass borders against 662 speckled roads
MT_SPECKLED_ROAD = 662
MT_GRASS_DARK = 17
MT_PAD_TL = 711
MT_PAD_T = 670
MT_PAD_TR = 710
MT_PAD_L = 663
MT_PAD_R = 661
MT_PAD_BL = 703
MT_PAD_B = 654
MT_PAD_BR = 702
MT_PAD_IN_TL = 656
MT_PAD_IN_TR = 648
MT_PAD_IN_BL = 694
MT_PAD_IN_BR = 671

# Route 1 tan/dirt arterial road 9-slice + inner corners
MT_TAN_TL, MT_TAN_T, MT_TAN_TR = 211, 212, 213
MT_TAN_L, MT_TAN_C, MT_TAN_R = 219, 220, 221
MT_TAN_BL, MT_TAN_B, MT_TAN_BR = 227, 228, 229
MT_TAN_IN_TL, MT_TAN_IN_TR, MT_TAN_IN_BL, MT_TAN_IN_BR = 258, 259, 260, 261

# Compact 4x4 and 5x4 residential house prefabs
HOUSE_RED_4X4 = [
    [641, 642, 642, 643],
    [657, 659, 658, 660],
    [664, 665, 666, 668],
    [672, 675, 674, 676],
]

HOUSE_RED_5X4 = [
    [641, 642, 642, 642, 643],
    [657, 659, 658, 658, 660],
    [664, 665, 666, 667, 668],
    [672, 675, 674, 673, 676],
]

HOUSE_GREY_4X4 = [
    [680, 681, 701, 693],
    [696, 697, 699, 700],
    [712, 713, 716, 717],
    [712, 684, 716, 717],
]

HOUSE_GREY_5X4 = [
    [680, 681, 681, 701, 693],
    [696, 697, 697, 699, 700],
    [712, 713, 728, 716, 717],
    [712, 713, 684, 716, 717],
]

HOUSE_BLUE_4X4 = [
    [40, 41, 42, 43],
    [48, 49, 50, 51],
    [92, 93, 94, 95],
    [92, 61, 93, 95],
]

PREFAB_STAMPS = {
    "house_red_4x4": (HOUSE_RED_4X4, 1),
    "house_red_5x4": (HOUSE_RED_5X4, 1),
    "house_grey_4x4": (HOUSE_GREY_4X4, 1),
    "house_grey_5x4": (HOUSE_GREY_5X4, 1),
    "house_blue_4x4": (HOUSE_BLUE_4X4, 1),
    "pokecenter": (POKECENTER_STAMP, 2),
    "pokemart": (POKEMART_STAMP, 1),
}

# Top roof tiles whose bottom layer contains 662/639 background that should stay transparent over dark grass
TRANSPARENT_TOP_ROOF_MIDS = {
    40, 41, 42, 43,
    379, 380, 381, 382, 383,
    641, 642, 643,
    680, 681, 693, 701,
}

MT_MAILBOX_TOP = 677
MT_MAILBOX_BOT = 685
MT_PALLET_FENCE = 644


def _pick_grass_border_mt(grass_mask: np.ndarray, r: int, c: int) -> int:
    """9-slice rounded darker-grass edge metatile wherever dark grass borders 662 speckled roads."""
    h, w = grass_mask.shape

    def is_g(rr: int, cc: int) -> bool:
        return not (0 <= rr < h and 0 <= cc < w) or bool(grass_mask[rr, cc])

    n, s, w_d, e = is_g(r - 1, c), is_g(r + 1, c), is_g(r, c - 1), is_g(r, c + 1)
    if not n and not w_d:
        return MT_PAD_TL
    if not n and not e:
        return MT_PAD_TR
    if not s and not w_d:
        return MT_PAD_BL
    if not s and not e:
        return MT_PAD_BR
    if not n:
        return MT_PAD_T
    if not s:
        return MT_PAD_B
    if not w_d:
        return MT_PAD_L
    if not e:
        return MT_PAD_R
    if not is_g(r - 1, c - 1):
        return MT_PAD_IN_TL
    if not is_g(r - 1, c + 1):
        return MT_PAD_IN_TR
    if not is_g(r + 1, c - 1):
        return MT_PAD_IN_BL
    if not is_g(r + 1, c + 1):
        return MT_PAD_IN_BR
    # Subtle grass tuft variation inside block interiors
    if ((r + c) % 7) == 0:
        return 8 if (r % 2 == 0) else 9
    return MT_GRASS_DARK


def _pick_tan_road_mt(road_mask: np.ndarray, r: int, c: int) -> int:
    """9-slice warm FireRed tan/dirt arterial road metatile."""
    h, w = road_mask.shape

    def is_r(rr: int, cc: int) -> bool:
        return 0 <= rr < h and 0 <= cc < w and bool(road_mask[rr, cc])

    n, s, w_d, e = is_r(r - 1, c), is_r(r + 1, c), is_r(r, c - 1), is_r(r, c + 1)
    if not n and not w_d:
        return MT_TAN_TL
    if not n and not e:
        return MT_TAN_TR
    if not s and not w_d:
        return MT_TAN_BL
    if not s and not e:
        return MT_TAN_BR
    if not n:
        return MT_TAN_T
    if not s:
        return MT_TAN_B
    if not w_d:
        return MT_TAN_L
    if not e:
        return MT_TAN_R
    if not is_r(r - 1, c - 1):
        return MT_TAN_IN_TL
    if not is_r(r - 1, c + 1):
        return MT_TAN_IN_TR
    if not is_r(r + 1, c - 1):
        return MT_TAN_IN_BL
    if not is_r(r + 1, c + 1):
        return MT_TAN_IN_BR
    return MT_TAN_C


def _stamp_prefab(
    prefab: BuildingPrefab,
    lower: np.ndarray,
    overhead: np.ndarray,
) -> None:
    stamp, overhead_rows = PREFAB_STAMPS[prefab.kind]
    for dr, row_ids in enumerate(stamp):
        target = overhead if dr < overhead_rows else lower
        for dc, mid in enumerate(row_ids):
            target[prefab.row0 + dr, prefab.col0 + dc] = mid

    if prefab.has_mailbox and prefab.col0 - 1 >= 0:
        lower[prefab.row0 + prefab.height - 2, prefab.col0 - 1] = MT_MAILBOX_TOP
        lower[prefab.row0 + prefab.height - 1, prefab.col0 - 1] = MT_MAILBOX_BOT


def build_tiled_layers(
    semantic_grid: np.ndarray,
    prefabs: list[BuildingPrefab],
    prop_pockets: list[PropPocket],
) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """Build 4 FireRed layers: dark grass blocks, 662 residential roads, tan main roads, and houses."""
    h, w = semantic_grid.shape

    ground = np.full((h, w), MT_GRASS_DARK, dtype=np.int32)
    decor = np.zeros((h, w), dtype=np.int32)
    lower = np.zeros((h, w), dtype=np.int32)
    overhead = np.zeros((h, w), dtype=np.int32)

    # Non-speckled-road tiles are grass/block interiors that draw 9-slice edges where meeting 662 streets
    road_path_mask = (semantic_grid == SEM_ROAD_RESIDENTIAL) | (semantic_grid == SEM_ROAD_PATH)
    road_main_mask = semantic_grid == SEM_ROAD_MAIN
    non_speckled_mask = ~road_path_mask

    for r in range(h):
        for c in range(w):
            cell = int(semantic_grid[r, c])
            if cell == SEM_WATER:
                ground[r, c] = MT_WATER
            elif cell == SEM_ROAD_MAIN:
                ground[r, c] = _pick_tan_road_mt(road_main_mask, r, c)
            elif cell in (SEM_ROAD_RESIDENTIAL, SEM_ROAD_PATH):
                ground[r, c] = MT_SPECKLED_ROAD
            else:
                ground[r, c] = _pick_grass_border_mt(non_speckled_mask, r, c)

    # 02_Encounters_Decor: tall grass & open-pocket gardens
    for r in range(h):
        for c in range(w):
            if semantic_grid[r, c] == SEM_TALL_GRASS:
                decor[r, c] = MT_TALL_GRASS

    for pocket in prop_pockets:
        pr, pc = pocket.row0, pocket.col0
        if pocket.kind == "flower_garden":
            for fc in range(pc + 1, pc + 5):
                lower[pr, fc] = MT_PALLET_FENCE
            lower[pr, pc + 5] = MT_SIGN_METAL
            for fr in (pr + 1, pr + 2):
                for fc in range(pc + 1, pc + 5):
                    decor[fr, fc] = MT_FLOWER
            lower[pr + 3, pc + 1] = MT_SIGN_WOOD
        else:
            for fc in range(pc + 1, pc + 5):
                lower[pr, fc] = MT_FENCE_H

    # 03_Buildings_Lower & 04_Roofs_Canopy_Overhead: 2x2 perimeter trees
    tree_mask = semantic_grid == SEM_TREE
    tree_set = set()
    for r in range(0, h - 1, 2):
        for c in range(0, w - 1, 2):
            if np.all(tree_mask[r : r + 2, c : c + 2]):
                tree_set.add((r, c))

    for tr, tc in sorted(tree_set):
        has_up = (tr - 2, tc) in tree_set
        has_down = (tr + 2, tc) in tree_set
        has_left = (tr, tc - 2) in tree_set
        has_right = (tr, tc + 2) in tree_set

        if not has_up and tr > 0 and semantic_grid[tr - 1, tc] != SEM_BUILDING:
            overhead[tr - 1, tc] = MT_CROWN_L
            overhead[tr - 1, tc + 1] = MT_CROWN_R
        if not has_up:
            overhead[tr, tc] = MT_TREE_OUT_TL if tr > 0 else MT_TREE_IN_TL
            overhead[tr, tc + 1] = MT_TREE_OUT_TR if tr > 0 else MT_TREE_IN_TR
        else:
            overhead[tr, tc] = MT_TREE_IN_TL if has_left else MT_TREE_OUT_TL
            overhead[tr, tc + 1] = MT_TREE_IN_TR if has_right else MT_TREE_OUT_TR

        if has_down:
            lower[tr + 1, tc] = MT_TREE_OVL_IN_L if has_left else MT_TREE_OVL_L
            lower[tr + 1, tc + 1] = MT_TREE_OVL_IN_R if has_right else MT_TREE_OVL_R
        else:
            lower[tr + 1, tc] = MT_TREE_BASE_IN_L if has_left else MT_TREE_BASE_L
            lower[tr + 1, tc + 1] = MT_TREE_BASE_IN_R if has_right else MT_TREE_BASE_R

    for prefab in prefabs:
        _stamp_prefab(prefab, lower, overhead)

    return ground, decor, lower, overhead


def _render_layer_metatile(renderer: TilesetRenderer, mid: int, is_overhead: bool) -> Image.Image:
    return renderer.render_metatile(mid, top_only=(is_overhead and mid in TRANSPARENT_TOP_ROOF_MIDS))


def export_tiled_project(
    semantic_grid: np.ndarray,
    prefabs: list[BuildingPrefab],
    prop_pockets: list[PropPocket],
    renderer: TilesetRenderer,
    output_dir: Path,
    epsg_code: int,
    origin_easting: float,
    origin_northing: float,
    radius_m: float,
    tile_size_m: float,
    rotation_deg: float,
    home_lat: float,
    home_lon: float,
) -> tuple[Path, Path, Path, tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray], dict[int, int]]:
    """Export Pallet-Town atlas PNG, .tsj tileset, 5-layer .tmj map, and rules.txt."""
    output_dir.mkdir(parents=True, exist_ok=True)
    ground, decor, lower, overhead = build_tiled_layers(semantic_grid, prefabs, prop_pockets)

    used_mids = sorted(
        {
            int(v)
            for layer in (ground, decor, lower, overhead)
            for v in np.unique(layer)
            if v > 0
        }
    )
    mid_to_gid = {mid: idx + 1 for idx, mid in enumerate(used_mids)}

    atlas_cols = 16
    atlas_rows = max(1, (len(used_mids) + atlas_cols - 1) // atlas_cols)
    atlas_img = Image.new("RGBA", (atlas_cols * 16, atlas_rows * 16), (0, 0, 0, 0))
    for idx, mid in enumerate(used_mids):
        ar, ac = divmod(idx, atlas_cols)
        atlas_img.paste(_render_layer_metatile(renderer, mid, mid in TRANSPARENT_TOP_ROOF_MIDS), (ac * 16, ar * 16))

    atlas_path = output_dir / "pokefirered_pallet_atlas.png"
    atlas_img.save(atlas_path)

    door_mids = {61, 675, 684, 98}
    collidable_mids = {
        MT_FENCE_H,
        MT_PALLET_FENCE,
        MT_SIGN_METAL,
        MT_SIGN_WOOD,
        MT_MAILBOX_TOP,
        MT_MAILBOX_BOT,
        MT_WATER,
        MT_TREE_OVL_IN_L,
        MT_TREE_OVL_IN_R,
        MT_TREE_OVL_L,
        MT_TREE_OVL_R,
        MT_TREE_BASE_IN_L,
        MT_TREE_BASE_IN_R,
        MT_TREE_BASE_L,
        MT_TREE_BASE_R,
    }

    tiles_meta = []
    for idx, mid in enumerate(used_mids):
        props = [{"name": "firered_metatile_id", "type": "int", "value": mid}]
        if mid in collidable_mids:
            props.append({"name": "collidable", "type": "bool", "value": True})
        if mid == MT_TALL_GRASS:
            props.append({"name": "encounter", "type": "bool", "value": True})
        if mid in door_mids:
            props.append({"name": "door", "type": "bool", "value": True})
        tiles_meta.append({"id": idx, "properties": props})

    tsj_data = {
        "columns": atlas_cols,
        "image": atlas_path.name,
        "imageheight": atlas_img.height,
        "imagewidth": atlas_img.width,
        "margin": 0,
        "name": "pokefirered_pallet",
        "spacing": 0,
        "tilecount": atlas_cols * atlas_rows,
        "tiledversion": "1.11.0",
        "tileheight": 16,
        "tilewidth": 16,
        "type": "tileset",
        "version": "1.10",
        "tiles": tiles_meta,
        "wangsets": [
            {
                "colors": [
                    {"color": "#52b788", "name": "GrassBlock", "probability": 1, "tile": mid_to_gid.get(MT_GRASS_DARK, 1) - 1},
                    {"color": "#c8f2dc", "name": "ResidentialRoad", "probability": 1, "tile": mid_to_gid.get(MT_SPECKLED_ROAD, 1) - 1},
                    {"color": "#e9d8a6", "name": "MainRoad", "probability": 1, "tile": mid_to_gid.get(MT_TAN_C, 1) - 1},
                ],
                "name": "PalletTown_Terrain",
                "tile": -1,
                "type": "corner",
                "wangtiles": [],
            }
        ],
    }
    tsj_path = output_dir / "pokefirered_pallet.tsj"
    tsj_path.write_text(json.dumps(tsj_data, indent=2))

    def to_gid_list(layer_arr: np.ndarray) -> list[int]:
        out = [0] * layer_arr.size
        flat = layer_arr.ravel()
        for i, val in enumerate(flat):
            if val > 0:
                out[i] = mid_to_gid[int(val)]
        return out

    h, w = semantic_grid.shape
    min_easting = origin_easting - radius_m
    max_northing = origin_northing + radius_m

    objects = []
    obj_id = 1
    for p in prefabs:
        objects.append(
            {
                "id": obj_id,
                "name": p.name,
                "type": p.kind,
                "x": float(p.col0 * 16),
                "y": float(p.row0 * 16),
                "width": float(p.width * 16),
                "height": float(p.height * 16),
                "properties": [
                    {"name": "building_id", "type": "int", "value": p.building_id},
                    {"name": "door_col", "type": "int", "value": p.door_col},
                    {"name": "door_row", "type": "int", "value": p.door_row},
                ],
            }
        )
        obj_id += 1
        objects.append(
            {
                "id": obj_id,
                "name": f"{p.name}_Door",
                "type": "door",
                "point": True,
                "x": float((p.door_col + 0.5) * 16),
                "y": float((p.door_row + 0.5) * 16),
                "width": 0,
                "height": 0,
                "properties": [
                    {"name": "building_id", "type": "int", "value": p.building_id},
                    {"name": "target_kind", "type": "string", "value": p.kind},
                ],
            }
        )
        obj_id += 1

    tmj_data = {
        "compressionlevel": -1,
        "height": h,
        "width": w,
        "infinite": False,
        "orientation": "orthogonal",
        "renderorder": "right-down",
        "tiledversion": "1.11.0",
        "tileheight": 16,
        "tilewidth": 16,
        "type": "map",
        "version": "1.10",
        "properties": [
            {"name": "min_easting", "type": "float", "value": float(min_easting)},
            {"name": "max_northing", "type": "float", "value": float(max_northing)},
            {"name": "meters_per_tile", "type": "float", "value": float(tile_size_m)},
            {"name": "epsg_code", "type": "int", "value": int(epsg_code)},
            {"name": "rotation_deg", "type": "float", "value": float(rotation_deg)},
            {"name": "origin_easting", "type": "float", "value": float(origin_easting)},
            {"name": "origin_northing", "type": "float", "value": float(origin_northing)},
            {"name": "home_lat", "type": "float", "value": float(home_lat)},
            {"name": "home_lon", "type": "float", "value": float(home_lon)},
        ],
        "tilesets": [{"firstgid": 1, "source": tsj_path.name}],
        "layers": [
            {"id": 1, "name": "01_Ground", "type": "tilelayer", "visible": True, "opacity": 1, "width": w, "height": h, "x": 0, "y": 0, "data": to_gid_list(ground)},
            {"id": 2, "name": "02_Encounters_Decor", "type": "tilelayer", "visible": True, "opacity": 1, "width": w, "height": h, "x": 0, "y": 0, "data": to_gid_list(decor)},
            {"id": 3, "name": "03_Buildings_Lower", "type": "tilelayer", "visible": True, "opacity": 1, "width": w, "height": h, "x": 0, "y": 0, "data": to_gid_list(lower), "properties": [{"name": "collidable", "type": "bool", "value": True}]},
            {"id": 4, "name": "04_Roofs_Canopy_Overhead", "type": "tilelayer", "visible": True, "opacity": 1, "width": w, "height": h, "x": 0, "y": 0, "data": to_gid_list(overhead), "properties": [{"name": "render_above_player", "type": "bool", "value": True}]},
            {"id": 5, "name": "05_Triggers", "type": "objectgroup", "draworder": "topdown", "visible": True, "opacity": 1, "x": 0, "y": 0, "objects": objects},
        ],
    }

    tmj_path = output_dir / "home_test_map.tmj"
    tmj_path.write_text(json.dumps(tmj_data, indent=2))

    rules_path = output_dir / "rules.txt"
    rules_path.write_text(
        "# Tiled Automapping rules index for TileWalk (Pallet Town tileset)\n"
        "# Add rule_*.tmj files here when customising road edges or building placements in Tiled.\n"
    )

    return tmj_path, tsj_path, atlas_path, (ground, decor, lower, overhead), mid_to_gid


def render_tmj_layers_preview(
    layers: tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray],
    renderer: TilesetRenderer,
    output_path: Path,
    view_output_path: Path,
    center_rc: tuple[int, int],
    player_sprite_path: Path | None = None,
) -> tuple[int, int, int, int]:
    """Composite the 4 Tiled tile layers into full + 3x Pallet-Town camera view PNGs."""
    ground, decor, lower, overhead = layers
    h, w = ground.shape
    canvas = Image.new("RGBA", (w * 16, h * 16))

    for r in range(h):
        for c in range(w):
            for layer in (ground, decor, lower):
                mid = int(layer[r, c])
                if mid > 0:
                    canvas.alpha_composite(_render_layer_metatile(renderer, mid, False), (c * 16, r * 16))

    if player_sprite_path is not None and player_sprite_path.exists():
        raw = Image.open(player_sprite_path)
        frame = raw.crop((0, 0, 16, 32)).convert("RGBA")
        bg_rgb = tuple(raw.getpalette()[:3])
        fpx = frame.load()
        for y in range(32):
            for x in range(16):
                if fpx[x, y][:3] == bg_rgb:
                    fpx[x, y] = (0, 0, 0, 0)
        pr, pc = center_rc
        canvas.alpha_composite(frame, (pc * 16, pr * 16 - 16))

    for r in range(h):
        for c in range(w):
            mid = int(overhead[r, c])
            if mid > 0:
                canvas.alpha_composite(_render_layer_metatile(renderer, mid, True), (c * 16, r * 16))

    output_path.parent.mkdir(parents=True, exist_ok=True)
    canvas.save(output_path)

    vw, vh = 32, 22
    vr = int(np.clip(center_rc[0] - vh // 2, 0, h - vh))
    vc = int(np.clip(center_rc[1] - vw // 2, 0, w - vw))
    crop = canvas.crop((vc * 16, vr * 16, (vc + vw) * 16, (vr + vh) * 16))
    crop = crop.resize((crop.width * 3, crop.height * 3), Image.NEAREST)
    crop.save(view_output_path)
    return vr, vc, vh, vw
