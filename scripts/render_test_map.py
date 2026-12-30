"""Rasterize home_test_map.geojson into a FireRed-styled tile grid and render PNGs."""

from __future__ import annotations

import argparse
import hashlib
import struct
from pathlib import Path

import geopandas as gpd
import numpy as np
from PIL import Image
from pyproj import Transformer
from shapely.affinity import translate
from shapely.geometry import box
from shapely.strtree import STRtree

DEFAULT_INPUT = Path("home_test_map.geojson")
DEFAULT_OUTPUT = Path("home_test_map.png")
DEFAULT_VIEW_OUTPUT = Path("home_test_map_firered_view.png")
DEFAULT_TILESETS_DIR = Path("pokefirered/data/tilesets")
DEFAULT_PLAYER_SPRITE = Path("pokefirered/graphics/object_events/pics/people/red_normal.png")

DEFAULT_HOME_POINT = (37.7749, -122.4194)
DEFAULT_RADIUS_METERS = 300.0
DEFAULT_TILE_SIZE_METERS = 2.0

NUM_TILES_IN_PRIMARY = 640
NUM_PALS_IN_PRIMARY = 7
NUM_PALS_TOTAL = 13

# Tile category codes
CAT_GROUND = 0
CAT_ROAD = 1
CAT_PATH = 2
CAT_BUILDING = 3
CAT_TREE = 4
CAT_TALL_GRASS = 5
CAT_FLOWER = 6
CAT_BUSH = 7
CAT_FENCE = 8
CAT_SIGN = 9
CAT_WATER = 10

# FireRed metatile constants (primary: general, secondary: celadon_city)
GRASS_TILES = (8, 9, 16, 17)
MT_FLOWER = 4
MT_BUSH = 5
MT_SIGN_METAL = 2
MT_SIGN_WOOD = 3
MT_TALL_GRASS = 13
MT_FENCE_H = 231
MT_WATER = 425
MT_PATH = 441

# Auto-tiled paved city road (primary/general)
MT_ROAD_TL = 357
MT_ROAD_T = 358
MT_ROAD_TR = 359
MT_ROAD_L = 365
MT_ROAD_C = 366
MT_ROAD_R = 367
MT_ROAD_BL = 373
MT_ROAD_B = 374
MT_ROAD_BR = 375
MT_ROAD_IN_TL = 405
MT_ROAD_IN_TR = 406
MT_ROAD_IN_BL = 413
MT_ROAD_IN_BR = 414

# Tree metatile IDs (primary/general)
MT_CROWN_L, MT_CROWN_R = 14, 15
MT_TREE_IN_TL, MT_TREE_IN_TR = 28, 29
MT_TREE_OUT_TL, MT_TREE_OUT_TR = 30, 31
MT_TREE_OVL_IN_L, MT_TREE_OVL_IN_R = 20, 21
MT_TREE_OVL_L, MT_TREE_OVL_R = 22, 23
MT_TREE_BASE_IN_L, MT_TREE_BASE_IN_R = 36, 37
MT_TREE_BASE_L, MT_TREE_BASE_R = 38, 39

POKECENTER_STAMP = [
    [379, 380, 381, 382, 383],
    [72, 73, 74, 75, 391],
    [80, 81, 82, 83, 399],
    [88, 89, 90, 91, 407],
    [96, 97, 98, 390, 415],
]

POKEMART_STAMP = [
    [40, 41, 42, 43],
    [48, 49, 50, 51],
    [56, 57, 58, 59],
    [64, 65, 98, 99],
]

FOOTPATH_HIGHWAYS = {
    "footway",
    "path",
    "pedestrian",
    "cycleway",
    "steps",
    "track",
    "bridleway",
}

MAJOR_ROAD_HIGHWAYS = {
    "motorway",
    "trunk",
    "primary",
    "secondary",
    "motorway_link",
    "trunk_link",
    "primary_link",
    "secondary_link",
}


class TilesetRenderer:
    """Decodes and renders 16x16 metatiles from pokefirered primary + secondary tilesets."""

    def __init__(self, primary_dir: Path, secondary_dir: Path) -> None:
        p_img = Image.open(primary_dir / "tiles.png")
        s_img = Image.open(secondary_dir / "tiles.png")
        self.p_w, self.p_h = p_img.size
        self.s_w, self.s_h = s_img.size
        self.p_px = p_img.load()
        self.s_px = s_img.load()

        self.palettes: list[list[tuple[int, int, int]]] = []
        for i in range(NUM_PALS_IN_PRIMARY):
            self.palettes.append(self._load_jasc_pal(primary_dir / "palettes" / f"{i:02d}.pal"))
        for i in range(NUM_PALS_IN_PRIMARY, NUM_PALS_TOTAL):
            self.palettes.append(self._load_jasc_pal(secondary_dir / "palettes" / f"{i:02d}.pal"))

        meta_bytes = (primary_dir / "metatiles.bin").read_bytes() + (
            secondary_dir / "metatiles.bin"
        ).read_bytes()
        num_meta = len(meta_bytes) // 16
        self.metatiles = [struct.unpack_from("<8H", meta_bytes, i * 16) for i in range(num_meta)]
        self._cache: dict[int, Image.Image] = {}

    @staticmethod
    def _load_jasc_pal(path: Path) -> list[tuple[int, int, int]]:
        lines = path.read_text().strip().splitlines()
        return [tuple(map(int, line.split())) for line in lines[3:19]]

    def _sample_tile_pixel(self, tid: int, sx: int, sy: int) -> int:
        if tid < NUM_TILES_IN_PRIMARY:
            cols = self.p_w // 8
            tx, ty = (tid % cols) * 8, (tid // cols) * 8
            if ty + sy >= self.p_h:
                return 0
            return int(self.p_px[tx + sx, ty + sy])
        stid = tid - NUM_TILES_IN_PRIMARY
        cols = self.s_w // 8
        tx, ty = (stid % cols) * 8, (stid // cols) * 8
        if ty + sy >= self.s_h:
            return 0
        return int(self.s_px[tx + sx, ty + sy])

    def render_metatile(self, metatile_id: int, top_only: bool = False) -> Image.Image:
        """Render a single 16x16 RGBA metatile (cached)."""
        cache_key = (metatile_id, top_only)
        if cache_key in self._cache:
            return self._cache[cache_key]

        bg = (0, 0, 0, 0) if top_only else (0, 0, 0, 255)
        img = Image.new("RGBA", (16, 16), bg)
        if metatile_id < len(self.metatiles):
            entries = self.metatiles[metatile_id]
            px = img.load()
            offsets = (4,) if top_only else (0, 4)
            for layer_offset in offsets:
                for sub in range(4):
                    entry = entries[layer_offset + sub]
                    tid = entry & 0x3FF
                    hflip = (entry >> 10) & 1
                    vflip = (entry >> 11) & 1
                    pal_idx = (entry >> 12) & 0xF
                    pal = self.palettes[pal_idx] if pal_idx < len(self.palettes) else self.palettes[0]
                    ox = (sub % 2) * 8
                    oy = (sub // 2) * 8
                    for y in range(8):
                        sy = 7 - y if vflip else y
                        for x in range(8):
                            sx = 7 - x if hflip else x
                            ci = self._sample_tile_pixel(tid, sx, sy)
                            if (layer_offset == 4 or top_only) and ci == 0:
                                continue
                            r, g, b = pal[ci]
                            px[ox + x, oy + y] = (r, g, b, 255)

        self._cache[cache_key] = img
        return img


def _tile_hash(x: int, y: int, seed: int = 42) -> int:
    digest = hashlib.blake2b(f"{seed}:{x}:{y}".encode(), digest_size=4).digest()
    return int.from_bytes(digest, "little")


def _clean_road_mask(mask: np.ndarray) -> np.ndarray:
    """Smooth 1-tile jagged road edges so auto-tiled FireRed curbs render cleanly."""
    thick = mask.copy()
    thick[:-1, :] |= mask[1:, :]
    thick[:, :-1] |= mask[:, 1:]

    padded = np.pad(thick, 1, mode="constant", constant_values=False)
    n_cnt = (
        padded[:-2, 1:-1].astype(np.uint8)
        + padded[2:, 1:-1].astype(np.uint8)
        + padded[1:-1, :-2].astype(np.uint8)
        + padded[1:-1, 2:].astype(np.uint8)
    )
    out = thick | (n_cnt >= 3)
    out[:2, :] = False
    out[-2:, :] = False
    out[:, :2] = False
    out[:, -2:] = False
    return out


def _pick_road_metatile(road_mask: np.ndarray, r: int, c: int) -> int:
    """Pick the 13-tile Celadon/General auto-tiled road metatile for (r, c)."""
    h, w = road_mask.shape

    def is_road(rr: int, cc: int) -> bool:
        return 0 <= rr < h and 0 <= cc < w and bool(road_mask[rr, cc])

    n = is_road(r - 1, c)
    s = is_road(r + 1, c)
    w_dir = is_road(r, c - 1)
    e = is_road(r, c + 1)

    if not n and not w_dir:
        return MT_ROAD_TL
    if not n and not e:
        return MT_ROAD_TR
    if not s and not w_dir:
        return MT_ROAD_BL
    if not s and not e:
        return MT_ROAD_BR
    if not n:
        return MT_ROAD_T
    if not s:
        return MT_ROAD_B
    if not w_dir:
        return MT_ROAD_L
    if not e:
        return MT_ROAD_R

    nw = is_road(r - 1, c - 1)
    ne = is_road(r - 1, c + 1)
    sw = is_road(r + 1, c - 1)
    se = is_road(r + 1, c + 1)
    if not nw:
        return MT_ROAD_IN_TL
    if not ne:
        return MT_ROAD_IN_TR
    if not sw:
        return MT_ROAD_IN_BL
    if not se:
        return MT_ROAD_IN_BR
    return MT_ROAD_C


def _stamp_celadon_apartment(mt_grid: np.ndarray, r0: int, c0: int, h: int, w: int) -> None:
    """Stamp a w x h Celadon apartment building (w >= 4, h >= 4) onto the metatile grid."""
    door_c = c0 + w // 2
    for dr in range(h):
        r = r0 + dr
        for dc in range(w):
            c = c0 + dc
            if dr == 0:
                if dc == 0:
                    mt_grid[r, c] = 749
                elif dc == w - 1:
                    mt_grid[r, c] = 758
                elif dc == w - 2 and w >= 4:
                    mt_grid[r, c] = 735
                else:
                    mt_grid[r, c] = 750
            elif dr < h - 3:
                if dc == 0:
                    mt_grid[r, c] = 736
                elif dc == w - 1:
                    mt_grid[r, c] = 740
                elif dc == w - 2:
                    mt_grid[r, c] = 738 if dr == 1 else 737
                else:
                    mt_grid[r, c] = 737
            elif dr == h - 3:
                if dc == 0:
                    mt_grid[r, c] = 744
                elif dc == w - 1:
                    mt_grid[r, c] = 748
                elif dc == w - 2:
                    mt_grid[r, c] = 747
                else:
                    mt_grid[r, c] = 745
            elif dr == h - 2:
                if dc == 0:
                    mt_grid[r, c] = 752
                elif dc == w - 1:
                    mt_grid[r, c] = 756
                elif c == door_c - 1:
                    mt_grid[r, c] = 788
                elif c == door_c:
                    mt_grid[r, c] = 789
                elif c == door_c + 1:
                    mt_grid[r, c] = 790
                elif dc == w - 2:
                    mt_grid[r, c] = 755
                else:
                    mt_grid[r, c] = 753
            else:
                if dc == 0:
                    mt_grid[r, c] = 760
                elif dc == w - 1:
                    mt_grid[r, c] = 764
                elif c == door_c - 1:
                    mt_grid[r, c] = 741
                elif c == door_c:
                    mt_grid[r, c] = 61
                elif c == door_c + 1:
                    mt_grid[r, c] = 743
                elif dc == w - 2:
                    mt_grid[r, c] = 763
                else:
                    mt_grid[r, c] = 761


def _stamp_matrix(mt_grid: np.ndarray, r0: int, c0: int, stamp: list[list[int]]) -> None:
    for dr, row in enumerate(stamp):
        for dc, mid in enumerate(row):
            mt_grid[r0 + dr, c0 + dc] = mid


def _dilate_mask(mask: np.ndarray, pad: int) -> np.ndarray:
    if pad <= 0:
        return mask.copy()
    h, w = mask.shape
    out = np.zeros_like(mask)
    for dr in range(-pad, pad + 1):
        for dc in range(-pad, pad + 1):
            r_src_0 = max(0, -dr)
            r_src_1 = min(h, h - dr)
            c_src_0 = max(0, -dc)
            c_src_1 = min(w, w - dc)
            r_dst_0 = max(0, dr)
            r_dst_1 = min(h, h + dr)
            c_dst_0 = max(0, dc)
            c_dst_1 = min(w, w + dc)
            out[r_dst_0:r_dst_1, c_dst_0:c_dst_1] |= mask[r_src_0:r_src_1, c_src_0:c_src_1]
    return out


def build_firered_metatile_grid(
    geojson_path: Path,
    home_lat: float,
    home_lon: float,
    radius_m: float,
    tile_size_m: float,
) -> tuple[np.ndarray, np.ndarray, tuple[int, int]]:
    """Project OSM GeoJSON and build a FireRed-styled metatile grid + category grid."""
    gdf = gpd.read_file(geojson_path)
    utm_crs = gdf.estimate_utm_crs()
    transformer = Transformer.from_crs("EPSG:4326", utm_crs, always_xy=True)
    origin_x, origin_y = transformer.transform(home_lon, home_lat)

    local_gdf = gdf.to_crs(utm_crs).copy()
    local_gdf["geometry"] = local_gdf.geometry.apply(
        lambda g: translate(g, xoff=-origin_x, yoff=-origin_y) if g is not None else None
    )

    grid_w = int(round((2.0 * radius_m) / tile_size_m))
    grid_h = grid_w

    tile_boxes = []
    for r in range(grid_h):
        y1 = radius_m - r * tile_size_m
        y0 = y1 - tile_size_m
        for c in range(grid_w):
            x0 = -radius_m + c * tile_size_m
            x1 = x0 + tile_size_m
            tile_boxes.append(box(x0, y0, x1, y1))
    tree = STRtree(tile_boxes)

    # 1. Road mask
    raw_road_mask = np.zeros((grid_h, grid_w), dtype=bool)
    raw_path_mask = np.zeros((grid_h, grid_w), dtype=bool)
    if "highway" in local_gdf.columns:
        hw_df = local_gdf[local_gdf["highway"].notna()]
        for _, row in hw_df.iterrows():
            hw = str(row["highway"])
            geom = row.geometry
            if geom is None or geom.is_empty:
                continue
            buf_m = 1.6 if hw in FOOTPATH_HIGHWAYS else (4.2 if hw in MAJOR_ROAD_HIGHWAYS else 2.6)
            target = raw_path_mask if hw in FOOTPATH_HIGHWAYS else raw_road_mask
            for idx in tree.query(geom.buffer(buf_m), predicate="intersects"):
                r, c = divmod(int(idx), grid_w)
                target[r, c] = True

    road_mask = _clean_road_mask(raw_road_mask)

    # 2. Extract rectangularized FireRed building footprints from OSM polygons
    bldg_rects: list[tuple[int, int, int, int]] = []
    bldg_mask = np.zeros((grid_h, grid_w), dtype=bool)
    if "building" in local_gdf.columns:
        b_df = local_gdf[local_gdf["building"].notna()]
        candidates = []
        for _, row in b_df.iterrows():
            geom = row.geometry
            if geom is None or geom.is_empty:
                continue
            minx, miny, maxx, maxy = geom.bounds
            c0 = int(np.floor((minx + radius_m) / tile_size_m))
            c1 = int(np.ceil((maxx + radius_m) / tile_size_m))
            r0 = int(np.floor((radius_m - maxy) / tile_size_m))
            r1 = int(np.ceil((radius_m - miny) / tile_size_m))
            w = max(4, min(10, c1 - c0))
            h = max(4, min(8, r1 - r0))
            r0 = max(4, min(grid_h - h - 5, r0))
            c0 = max(4, min(grid_w - w - 4, c0))
            candidates.append((w * h, r0, c0, h, w))

        candidates.sort(reverse=True)
        for _, r0, c0, h, w in candidates:
            if np.any(road_mask[r0 : r0 + h, c0 : c0 + w]):
                continue
            if np.any(bldg_mask[max(0, r0 - 1) : r0 + h + 1, max(0, c0 - 1) : c0 + w + 1]):
                continue
            bldg_mask[r0 : r0 + h, c0 : c0 + w] = True
            bldg_rects.append((r0, c0, h, w))

    # 3. Category grid + clean clearance mask
    cat_grid = np.full((grid_h, grid_w), CAT_GROUND, dtype=np.uint8)
    cat_grid[raw_path_mask] = CAT_PATH
    cat_grid[road_mask] = CAT_ROAD
    cat_grid[bldg_mask] = CAT_BUILDING

    occupied = road_mask | raw_path_mask | bldg_mask
    # 2-tile clearance around roads and buildings so curbs, doors, and yards stay clean
    clear_mask = ~_dilate_mask(occupied, 2)
    clear_mask[:2, :] = False
    clear_mask[-2:, :] = False
    clear_mask[:, :2] = False
    clear_mask[:, -2:] = False

    # 4. Clean FireRed Tree Groves (2x2 aligned blocks, never 1-tile jagged poles)
    tree_set: set[tuple[int, int]] = set()
    # Map perimeter border (2-tile thick tree ring)
    for r in range(0, grid_h - 1, 2):
        for c in range(0, grid_w - 1, 2):
            if r < 2 or r >= grid_h - 2 or c < 2 or c >= grid_w - 2:
                tree_set.add((r, c))

    # Macro-grid groves: divide interior into 14x14 tile parcels and place clean groves
    # (4x4 or 6x4 or 4x6 tiles) only where the whole grove + 1-tile crown margin fits cleanly.
    grove_shapes = [(4, 4), (6, 4), (4, 6), (6, 6), (2, 2)]
    for br in range(4, grid_h - 10, 14):
        for bc in range(4, grid_w - 10, 14):
            h_val = _tile_hash(bc, br, seed=202) % 100
            if h_val >= 65:
                continue
            gw, gh = grove_shapes[h_val % len(grove_shapes)]
            # Align to even 2x2 grid
            r0 = br + ((_tile_hash(bc, br, seed=203) % 4) & ~1)
            c0 = bc + ((_tile_hash(bc, br, seed=204) % 4) & ~1)
            if r0 + gh + 1 >= grid_h - 2 or c0 + gw + 1 >= grid_w - 2:
                continue
            # Require 1 row above grove to be free for crown tips (14, 15)
            if np.all(clear_mask[r0 - 1 : r0 + gh, c0 : c0 + gw]):
                for tr in range(r0, r0 + gh, 2):
                    for tc in range(c0, c0 + gw, 2):
                        tree_set.add((tr, tc))

    tree_mask = np.zeros((grid_h, grid_w), dtype=bool)
    for tr, tc in tree_set:
        tree_mask[tr : tr + 2, tc : tc + 2] = True
        if tr > 0 and (tr - 2, tc) not in tree_set:
            # Reserve 1 row above top tree for crown tips (14, 15)
            tree_mask[tr - 1, tc : tc + 2] = True

    # 5. Clean Tall Grass Meadows, White Fences, and Flower Beds (Route 1 / Viridian style)
    meadow_avail = clear_mask & ~_dilate_mask(tree_mask, 1)
    tall_grass_mask = np.zeros((grid_h, grid_w), dtype=bool)
    fence_mask = np.zeros((grid_h, grid_w), dtype=bool)
    flower_mask = np.zeros((grid_h, grid_w), dtype=bool)
    bush_mask = np.zeros((grid_h, grid_w), dtype=bool)

    for br in range(4, grid_h - 8, 10):
        for bc in range(4, grid_w - 10, 10):
            hv = _tile_hash(bc, br, seed=307) % 100
            if hv < 42:
                # Contiguous tall-grass meadow (5x3, 6x4, or 7x4 tiles)
                mw = 5 + (hv % 3)
                mh = 3 + ((hv // 3) % 2)
                r0 = br + (_tile_hash(bc, br, seed=308) % 3)
                c0 = bc + (_tile_hash(bc, br, seed=309) % 3)
                if r0 + mh + 1 < grid_h - 2 and c0 + mw + 1 < grid_w - 2:
                    if np.all(meadow_avail[r0 - 1 : r0 + mh + 1, c0 - 1 : c0 + mw + 1]):
                        tall_grass_mask[r0 : r0 + mh, c0 : c0 + mw] = True
                        # Optional clean continuous white fence across the entire north border
                        if hv % 2 == 0:
                            fence_mask[r0 - 1, c0 : c0 + mw] = True
            elif 42 <= hv < 66:
                # Clean 3x2 or 4x2 flower bed
                fw = 3 + (hv % 2)
                fh = 2
                r0 = br + (_tile_hash(bc, br, seed=310) % 4)
                c0 = bc + (_tile_hash(bc, br, seed=311) % 4)
                if r0 + fh < grid_h - 2 and c0 + fw < grid_w - 2:
                    if np.all(meadow_avail[r0 : r0 + fh, c0 : c0 + fw]):
                        flower_mask[r0 : r0 + fh, c0 : c0 + fw] = True
            elif 66 <= hv < 76:
                # Small pair of round bushes
                r0 = br + 2
                c0 = bc + 2
                if r0 < grid_h - 2 and c0 + 2 < grid_w - 2:
                    if np.all(meadow_avail[r0, c0 : c0 + 2]):
                        bush_mask[r0, c0 : c0 + 2] = True

    # 6. Assign building types first so doorstep connectors align with actual stamped doors
    stamped_buildings: list[tuple[str, int, int, int, int]] = []
    pokecenter_placed = False
    pokemart_placed = False
    for idx, (r0, c0, h, w) in enumerate(bldg_rects):
        if not pokecenter_placed and w >= 5 and h >= 5:
            stamped_buildings.append(("pokecenter", r0, c0, 5, 5))
            pokecenter_placed = True
        elif not pokemart_placed and w >= 4 and h >= 4 and idx > 2:
            stamped_buildings.append(("pokemart", r0, c0, 4, 4))
            pokemart_placed = True
        else:
            stamped_buildings.append(("apartment", r0, c0, h, w))

    doorstep_tiles: list[tuple[int, int]] = []
    sign_spots: list[tuple[int, int, int]] = []
    for kind, r0, c0, h, w in stamped_buildings:
        door_r = r0 + h
        door_c = (c0 + 2) if kind in ("pokecenter", "pokemart") else (c0 + w // 2)
        for step in range(3):
            rr = door_r + step
            if rr >= grid_h - 2 or road_mask[rr, door_c] or bldg_mask[rr, door_c]:
                break
            doorstep_tiles.append((rr, door_c))
        if c0 - 1 >= 2 and not occupied[r0 + h - 1, c0 - 1] and not road_mask[r0 + h - 1, c0 - 1]:
            sign_spots.append((r0 + h - 1, c0 - 1, MT_SIGN_WOOD))

    # 7. Assemble final 16x16 metatile ID grid
    mt_grid = np.zeros((grid_h, grid_w), dtype=np.uint16)
    for r in range(grid_h):
        for c in range(grid_w):
            mt_grid[r, c] = GRASS_TILES[((r & 1) << 1) | (c & 1)]

    # Tall grass, fences, flowers, bushes
    for r in range(grid_h):
        for c in range(grid_w):
            if tall_grass_mask[r, c]:
                mt_grid[r, c] = MT_TALL_GRASS
                cat_grid[r, c] = CAT_TALL_GRASS
            elif fence_mask[r, c]:
                mt_grid[r, c] = MT_FENCE_H
                cat_grid[r, c] = CAT_FENCE
            elif flower_mask[r, c]:
                mt_grid[r, c] = MT_FLOWER
                cat_grid[r, c] = CAT_FLOWER
            elif bush_mask[r, c]:
                mt_grid[r, c] = MT_BUSH
                cat_grid[r, c] = CAT_BUSH

    # Trees using exact ViridianCity / Route1 4-edge + overlap rules
    for tr, tc in sorted(tree_set):
        has_up = (tr - 2, tc) in tree_set
        has_down = (tr + 2, tc) in tree_set
        has_left = (tr, tc - 2) in tree_set
        has_right = (tr, tc + 2) in tree_set

        if not has_up and tr > 0:
            # Top crown tips sitting on the grass row directly above the tree
            if cat_grid[tr - 1, tc] == CAT_GROUND and cat_grid[tr - 1, tc + 1] == CAT_GROUND:
                mt_grid[tr - 1, tc] = MT_CROWN_L
                mt_grid[tr - 1, tc + 1] = MT_CROWN_R
                cat_grid[tr - 1, tc : tc + 2] = CAT_TREE
            mt_grid[tr, tc] = MT_TREE_OUT_TL
            mt_grid[tr, tc + 1] = MT_TREE_OUT_TR
        elif not has_up and tr == 0:
            mt_grid[tr, tc] = MT_TREE_IN_TL
            mt_grid[tr, tc + 1] = MT_TREE_IN_TR
        else:
            mt_grid[tr, tc] = MT_TREE_IN_TL if has_left else MT_TREE_OUT_TL
            mt_grid[tr, tc + 1] = MT_TREE_IN_TR if has_right else MT_TREE_OUT_TR

        if has_down:
            mt_grid[tr + 1, tc] = MT_TREE_OVL_IN_L if has_left else MT_TREE_OVL_L
            mt_grid[tr + 1, tc + 1] = MT_TREE_OVL_IN_R if has_right else MT_TREE_OVL_R
        else:
            mt_grid[tr + 1, tc] = MT_TREE_BASE_IN_L if has_left else MT_TREE_BASE_L
            mt_grid[tr + 1, tc + 1] = MT_TREE_BASE_IN_R if has_right else MT_TREE_BASE_R

        cat_grid[tr : tr + 2, tc : tc + 2] = CAT_TREE

    # Auto-tiled paved roads
    for r in range(grid_h):
        for c in range(grid_w):
            if road_mask[r, c]:
                mt_grid[r, c] = _pick_road_metatile(road_mask, r, c)
                cat_grid[r, c] = CAT_ROAD

    for dr, dc in doorstep_tiles:
        if cat_grid[dr, dc] == CAT_GROUND:
            mt_grid[dr, dc] = MT_ROAD_C
            cat_grid[dr, dc] = CAT_PATH

    # Stamp buildings using actual stamped footprints (clear any unused margin back to grass)
    for (kind, sr0, sc0, sh, sw), (r0, c0, h, w) in zip(stamped_buildings, bldg_rects):
        for rr in range(r0, r0 + h):
            for cc in range(c0, c0 + w):
                if rr >= sr0 + sh or cc >= sc0 + sw:
                    mt_grid[rr, cc] = GRASS_TILES[((rr & 1) << 1) | (cc & 1)]
                    cat_grid[rr, cc] = CAT_GROUND
        if kind == "pokecenter":
            _stamp_matrix(mt_grid, sr0, sc0, POKECENTER_STAMP)
        elif kind == "pokemart":
            _stamp_matrix(mt_grid, sr0, sc0, POKEMART_STAMP)
        else:
            _stamp_celadon_apartment(mt_grid, sr0, sc0, sh, sw)

    for sr, sc, smt in sign_spots:
        if cat_grid[sr, sc] == CAT_GROUND:
            mt_grid[sr, sc] = smt
            cat_grid[sr, sc] = CAT_SIGN

    # Snap Red to nearest walkable road/ground tile near center (home point)
    center_r, center_c = grid_h // 2, grid_w // 2
    player_pos = (center_r, center_c)
    for radius in range(20):
        found = False
        for dr in range(-radius, radius + 1):
            for dc in range(-radius, radius + 1):
                rr, cc = center_r + dr, center_c + dc
                if 2 <= rr < grid_h - 2 and 2 <= cc < grid_w - 2:
                    if cat_grid[rr, cc] in (CAT_ROAD, CAT_GROUND):
                        player_pos = (rr, cc)
                        found = True
                        break
            if found:
                break
        if found:
            break

    return mt_grid, cat_grid, player_pos


def render_metatile_grid(
    mt_grid: np.ndarray,
    renderer: TilesetRenderer,
    output_path: Path,
    player_pos: tuple[int, int] | None = None,
    player_sprite_path: Path | None = None,
    pixel_scale: int = 1,
) -> Image.Image:
    """Render a metatile grid to an RGBA image (optionally integer-upscaled) and save it."""
    grid_h, grid_w = mt_grid.shape
    canvas = Image.new("RGBA", (grid_w * 16, grid_h * 16))
    for r in range(grid_h):
        for c in range(grid_w):
            canvas.paste(renderer.render_metatile(int(mt_grid[r, c])), (c * 16, r * 16))

    if player_pos is not None and player_sprite_path is not None and player_sprite_path.exists():
        raw = Image.open(player_sprite_path)
        frame = raw.crop((0, 0, 16, 32)).convert("RGBA")
        bg_rgb = tuple(raw.getpalette()[:3])
        fpx = frame.load()
        for y in range(32):
            for x in range(16):
                if fpx[x, y][:3] == bg_rgb:
                    fpx[x, y] = (0, 0, 0, 0)
        pr, pc = player_pos
        canvas.alpha_composite(frame, (pc * 16, pr * 16 - 16))

    if pixel_scale > 1:
        canvas = canvas.resize(
            (canvas.width * pixel_scale, canvas.height * pixel_scale),
            Image.NEAREST,
        )

    output_path.parent.mkdir(parents=True, exist_ok=True)
    canvas.save(output_path)
    return canvas


def main() -> None:
    parser = argparse.ArgumentParser(description="Render GeoJSON to a FireRed-styled tilemap PNG.")
    parser.add_argument("--input", type=Path, default=DEFAULT_INPUT)
    parser.add_argument("--output", type=Path, default=DEFAULT_OUTPUT)
    parser.add_argument("--view-output", type=Path, default=DEFAULT_VIEW_OUTPUT)
    parser.add_argument("--lat", type=float, default=DEFAULT_HOME_POINT[0])
    parser.add_argument("--lon", type=float, default=DEFAULT_HOME_POINT[1])
    parser.add_argument("--dist", type=float, default=DEFAULT_RADIUS_METERS)
    parser.add_argument("--tile-size", type=float, default=DEFAULT_TILE_SIZE_METERS)
    parser.add_argument("--view-scale", type=int, default=3, help="Nearest-neighbor scale for camera view")
    args = parser.parse_args()

    mt_grid, cat_grid, player_pos = build_firered_metatile_grid(
        args.input, args.lat, args.lon, args.dist, args.tile_size
    )
    renderer = TilesetRenderer(
        DEFAULT_TILESETS_DIR / "primary/general",
        DEFAULT_TILESETS_DIR / "secondary/celadon_city",
    )
    full_img = render_metatile_grid(
        mt_grid, renderer, args.output, player_pos, DEFAULT_PLAYER_SPRITE, pixel_scale=1
    )

    # Render a crisp GBA/FireRed camera view (36x24 tiles at 3x nearest-neighbor = 1728x1152 px)
    # framing Red at the home point along with roads, tree groves, tall-grass meadows, and nearby houses.
    grid_h, grid_w = mt_grid.shape
    view_w, view_h = 36, 24
    vr = int(np.clip(player_pos[0] - view_h // 2, 0, grid_h - view_h))
    vc = int(np.clip(player_pos[1] - view_w // 2, 0, grid_w - view_w))

    crop = full_img.crop((vc * 16, vr * 16, (vc + view_w) * 16, (vr + view_h) * 16))
    if args.view_scale > 1:
        crop = crop.resize(
            (crop.width * args.view_scale, crop.height * args.view_scale),
            Image.NEAREST,
        )
    crop.save(args.view_output)

    counts = {
        "ground": int(np.sum(cat_grid == CAT_GROUND)),
        "roads": int(np.sum(cat_grid == CAT_ROAD)),
        "buildings": int(np.sum(cat_grid == CAT_BUILDING)),
        "trees": int(np.sum(cat_grid == CAT_TREE)),
        "tall_grass": int(np.sum(cat_grid == CAT_TALL_GRASS)),
        "flowers": int(np.sum(cat_grid == CAT_FLOWER)),
    }
    print(
        f"Rendered {grid_w}x{grid_h} ({full_img.width}x{full_img.height} px) -> {args.output} "
        f"and {view_w}x{view_h}@{args.view_scale}x ({crop.width}x{crop.height} px) -> {args.view_output}. "
        f"Counts: {counts}"
    )


if __name__ == "__main__":
    main()
