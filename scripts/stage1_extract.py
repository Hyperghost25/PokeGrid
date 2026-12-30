"""Stage 1: Hybrid vector (Overture Maps + OSM) and satellite (GeoTIFF + ExG / optional SAM2) extraction."""

from __future__ import annotations

import math
from pathlib import Path

import geopandas as gpd
import numpy as np
import osmnx as ox
import overturemaps.core as overture_core
import rasterio
from pyproj import Transformer
from rasterio.transform import from_bounds
from rasterio.warp import Resampling, reproject
import requests
from PIL import Image

OSM_TAGS = {
    "building": True,
    "highway": True,
    "leisure": ["park", "garden", "playground", "pitch"],
    "landuse": ["grass", "meadow", "forest", "recreation_ground"],
    "waterway": True,
    "natural": ["water", "wood"],
}

ESRI_WORLD_IMAGERY_URL = (
    "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"
)


def compute_latlon_bbox(
    lat: float, lon: float, radius_m: float
) -> tuple[float, float, float, float, int, float, float]:
    """Return (min_lon, min_lat, max_lon, max_lat, epsg_code, origin_easting, origin_northing)."""
    zone = int((lon + 180.0) // 6.0) + 1
    epsg_code = (32600 + zone) if lat >= 0 else (32700 + zone)
    to_utm = Transformer.from_crs("EPSG:4326", f"EPSG:{epsg_code}", always_xy=True)
    to_wgs = Transformer.from_crs(f"EPSG:{epsg_code}", "EPSG:4326", always_xy=True)

    cx, cy = to_utm.transform(lon, lat)
    min_lon, min_lat = to_wgs.transform(cx - radius_m, cy - radius_m)
    max_lon, max_lat = to_wgs.transform(cx + radius_m, cy + radius_m)
    return min_lon, min_lat, max_lon, max_lat, epsg_code, cx, cy


def fetch_overture_buildings(
    bbox: tuple[float, float, float, float],
    output_path: Path,
    force: bool = False,
) -> gpd.GeoDataFrame:
    """Download Overture Maps building footprints for bbox and save GeoJSON."""
    if output_path.exists() and not force:
        return gpd.read_file(output_path)

    gdf = overture_core.geodataframe("building", bbox=bbox)
    output_path.parent.mkdir(parents=True, exist_ok=True)
    if len(gdf) > 0:
        if gdf.crs is None:
            gdf = gdf.set_crs("EPSG:4326")
        keep_cols = [c for c in ("id", "subtype", "class", "height", "names", "geometry") if c in gdf.columns]
        gdf = gdf[keep_cols].copy()
        # Normalize non-primitive columns (like dicts in names) to string for GeoJSON compatibility
        for col in keep_cols:
            if col != "geometry" and gdf[col].dtype == object:
                gdf[col] = gdf[col].apply(
                    lambda v: str(v) if isinstance(v, (dict, list)) else v
                )
        gdf.to_file(output_path, driver="GeoJSON")
    else:
        gpd.GeoDataFrame(geometry=[], crs="EPSG:4326").to_file(output_path, driver="GeoJSON")
    return gdf


def fetch_osm_vectors(
    lat: float,
    lon: float,
    radius_m: float,
    output_path: Path,
    force: bool = False,
) -> gpd.GeoDataFrame:
    """Download OSM highways, buildings, greenery, and water around (lat, lon)."""
    if output_path.exists() and not force:
        return gpd.read_file(output_path)

    features = ox.features_from_point((lat, lon), tags=OSM_TAGS, dist=int(radius_m))
    export_gdf = features.reset_index()
    output_path.parent.mkdir(parents=True, exist_ok=True)
    export_gdf.to_file(output_path, driver="GeoJSON")
    return export_gdf


def _deg2num(lat_deg: float, lon_deg: float, zoom: int) -> tuple[int, int]:
    lat_rad = math.radians(lat_deg)
    n = 2.0**zoom
    xtile = int((lon_deg + 180.0) / 360.0 * n)
    ytile = int((1.0 - math.asinh(math.tan(lat_rad)) / math.pi) / 2.0 * n)
    return xtile, ytile


def _num2mercator_bounds(x: int, y: int, zoom: int) -> tuple[float, float, float, float]:
    earth_r = 6378137.0
    world = 2.0 * math.pi * earth_r
    n = 2.0**zoom
    tile_m = world / n
    minx = -world / 2.0 + x * tile_m
    maxx = minx + tile_m
    maxy = world / 2.0 - y * tile_m
    miny = maxy - tile_m
    return minx, miny, maxx, maxy


def fetch_satellite_geotiff(
    bbox: tuple[float, float, float, float],
    epsg_code: int,
    origin_easting: float,
    origin_northing: float,
    radius_m: float,
    output_path: Path,
    zoom: int = 18,
    pixel_size_m: float = 0.5,
    force: bool = False,
) -> Path:
    """Download ESRI World Imagery XYZ tiles for bbox and warp into a UTM GeoTIFF."""
    if output_path.exists() and not force:
        return output_path

    min_lon, min_lat, max_lon, max_lat = bbox
    x_min, y_max = _deg2num(min_lat, min_lon, zoom)
    x_max, y_min = _deg2num(max_lat, max_lon, zoom)

    cols = x_max - x_min + 1
    rows = y_max - y_min + 1
    mosaic = Image.new("RGB", (cols * 256, rows * 256))

    session = requests.Session()
    session.headers.update({"User-Agent": "TileWalk-MapPipeline/1.0"})
    for ty in range(y_min, y_max + 1):
        for tx in range(x_min, x_max + 1):
            url = ESRI_WORLD_IMAGERY_URL.format(z=zoom, x=tx, y=ty)
            resp = session.get(url, timeout=20)
            resp.raise_for_status()
            from io import BytesIO

            tile_img = Image.open(BytesIO(resp.content)).convert("RGB")
            mosaic.paste(tile_img, ((tx - x_min) * 256, (ty - y_min) * 256))

    src_minx, _, _, src_maxy = _num2mercator_bounds(x_min, y_min, zoom)
    _, src_miny, src_maxx, _ = _num2mercator_bounds(x_max, y_max, zoom)
    src_transform = from_bounds(src_minx, src_miny, src_maxx, src_maxy, mosaic.width, mosaic.height)
    src_arr = np.transpose(np.asarray(mosaic, dtype=np.uint8), (2, 0, 1))

    dst_w = int(round((2.0 * radius_m) / pixel_size_m))
    dst_h = dst_w
    min_e = origin_easting - radius_m
    max_e = origin_easting + radius_m
    min_n = origin_northing - radius_m
    max_n = origin_northing + radius_m
    dst_transform = from_bounds(min_e, min_n, max_e, max_n, dst_w, dst_h)
    dst_arr = np.zeros((3, dst_h, dst_w), dtype=np.uint8)

    for band in range(3):
        reproject(
            source=src_arr[band],
            destination=dst_arr[band],
            src_transform=src_transform,
            src_crs="EPSG:3857",
            dst_transform=dst_transform,
            dst_crs=f"EPSG:{epsg_code}",
            resampling=Resampling.bilinear,
        )

    output_path.parent.mkdir(parents=True, exist_ok=True)
    with rasterio.open(
        output_path,
        "w",
        driver="GTiff",
        height=dst_h,
        width=dst_w,
        count=3,
        dtype=np.uint8,
        crs=f"EPSG:{epsg_code}",
        transform=dst_transform,
    ) as dst:
        dst.write(dst_arr)

    return output_path


def extract_exg_vegetation(
    sat_tif_path: Path,
    grid_h: int,
    grid_w: int,
) -> tuple[np.ndarray, np.ndarray]:
    """Compute Excess Green Index (ExG = 2G - R - B) and separate lawns from tree canopies.

    Returns (lawn_mask, tree_mask) at (grid_h, grid_w) resolution.
    """
    with rasterio.open(sat_tif_path) as src:
        rgb = src.read([1, 2, 3]).astype(np.float32)  # (3, H, W)

    r, g, b = rgb[0], rgb[1], rgb[2]
    exg = 2.0 * g - r - b
    exgr = exg - (1.4 * r - g)
    g_minus_r = g - r
    brightness = (r + g + b) / 3.0

    # Downsample satellite pixels onto grid cells by computing per-cell stats
    sat_h, sat_w = exg.shape
    cell_h = sat_h // grid_h
    cell_w = sat_w // grid_w
    crop_h = cell_h * grid_h
    crop_w = cell_w * grid_w

    exg_blocks = exg[:crop_h, :crop_w].reshape(grid_h, cell_h, grid_w, cell_w)
    exgr_blocks = exgr[:crop_h, :crop_w].reshape(grid_h, cell_h, grid_w, cell_w)
    gmr_blocks = g_minus_r[:crop_h, :crop_w].reshape(grid_h, cell_h, grid_w, cell_w)
    bri_blocks = brightness[:crop_h, :crop_w].reshape(grid_h, cell_h, grid_w, cell_w)

    mean_exg = exg_blocks.mean(axis=(1, 3))
    mean_exgr = exgr_blocks.mean(axis=(1, 3))
    mean_gmr = gmr_blocks.mean(axis=(1, 3))
    mean_bri = bri_blocks.mean(axis=(1, 3))
    std_bri = bri_blocks.std(axis=(1, 3))

    # Require positive Excess Green minus Excess Red (ExGR) and green > red to ignore warm soil/roofs
    veg_mask = (mean_exg > 30.0) & (mean_exgr > 20.0) & (mean_gmr > 10.0)
    # Tree canopies are darker/shaded or higher texture variance than smooth lawns
    tree_mask = veg_mask & ((mean_bri < 98.0) | (std_bri > 14.0))
    lawn_mask = veg_mask & ~tree_mask
    return lawn_mask, tree_mask


def run_sam2_masks(
    sat_tif_path: Path,
    grid_h: int,
    grid_w: int,
    model_id: str = "sam2_hiera_base_plus",
) -> gpd.GeoDataFrame | None:
    """Optional CUDA SAM 2 pass via samgeo (1024px chips, FP16) for RTX 4050 (6 GB VRAM)."""
    try:
        import torch
        from samgeo import SamGeo2
    except ImportError:
        print("[SAM 2] Skipping: torch / segment-geospatial not installed in .venv.")
        return None

    if not torch.cuda.is_available():
        print("[SAM 2] Skipping: CUDA is unavailable (check NVIDIA driver / NVML status).")
        return None

    out_mask = sat_tif_path.with_name(f"{sat_tif_path.stem}_sam2.tif")
    out_vec = sat_tif_path.with_name(f"{sat_tif_path.stem}_sam2.geojson")
    sam = SamGeo2(model_id=model_id, automatic=True)
    sam.generate(str(sat_tif_path), output=str(out_mask), batch=True, foreground=True)
    sam.tiff_to_vector(str(out_mask), str(out_vec))
    return gpd.read_file(out_vec)
