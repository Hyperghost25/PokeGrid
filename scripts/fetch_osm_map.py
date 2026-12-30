"""Download OpenStreetMap features around a point and save as GeoJSON."""

from __future__ import annotations

import argparse
from pathlib import Path

import osmnx as ox

DEFAULT_HOME_POINT = (37.7749, -122.4194)  # (lat, lon)
DEFAULT_RADIUS_METERS = 300  # 600m x 600m test area
DEFAULT_OUTPUT = Path("home_test_map.geojson")

DEFAULT_TAGS = {
    "building": True,
    "highway": True,
    "leisure": ["park", "garden", "playground"],
    "landuse": ["grass", "meadow", "forest"],
}


def fetch_osm_features(
    lat: float,
    lon: float,
    dist: int,
    output_path: Path,
) -> int:
    """Fetch OSM buildings, roads, and green areas around (lat, lon) and save GeoJSON."""
    features = ox.features_from_point((lat, lon), tags=DEFAULT_TAGS, dist=dist)
    # Reset multi-index (element, id) so OSM IDs are preserved as GeoJSON properties.
    export_gdf = features.reset_index()
    output_path.parent.mkdir(parents=True, exist_ok=True)
    export_gdf.to_file(output_path, driver="GeoJSON")
    return len(export_gdf)


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Download OSM buildings, roads, and green areas as GeoJSON."
    )
    parser.add_argument("--lat", type=float, default=DEFAULT_HOME_POINT[0], help="Center latitude")
    parser.add_argument("--lon", type=float, default=DEFAULT_HOME_POINT[1], help="Center longitude")
    parser.add_argument(
        "--dist",
        type=int,
        default=DEFAULT_RADIUS_METERS,
        help="Half-width radius in meters (default: 300 for 600m x 600m)",
    )
    parser.add_argument(
        "--output",
        type=Path,
        default=DEFAULT_OUTPUT,
        help="Output GeoJSON path (default: home_test_map.geojson)",
    )
    args = parser.parse_args()

    count = fetch_osm_features(args.lat, args.lon, args.dist, args.output)
    print(f"Downloaded {count} map features to {args.output}.")


if __name__ == "__main__":
    main()
