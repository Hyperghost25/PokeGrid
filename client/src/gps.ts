import type { Direction, GpsMeta } from './types';

/** Rasterize true-north clockwise compass bearing (0=N, 90=E) to 4 map directions with hysteresis. */
export function compassDegToMapDirection(
  compassDeg: number,
  rotationDeg: number,
  currentDir?: Direction
): { dir: Direction; mapAngleDeg: number } {
  // Stage 2 rotated map by -rotationDeg; map-North ("up") sits at compass azimuth = rotationDeg?
  // Note: in latLonToGrid, dx=sin(A), dy=cos(A) rotated by -rotationDeg -> vy = cos(A - rotationDeg), vx = sin(A - rotationDeg).
  const mapAngleDeg = (((compassDeg - rotationDeg) % 360) + 360) % 360;

  // Apply 6-deg hysteresis around 45/135/225/315 boundaries so sprite doesn't flicker
  if (currentDir) {
    const centers: Record<Direction, number> = { up: 0, right: 90, down: 180, left: 270 };
    const diff = Math.abs((((mapAngleDeg - centers[currentDir] + 540) % 360) - 180));
    if (diff < 51) {
      return { dir: currentDir, mapAngleDeg };
    }
  }

  let dir: Direction = 'up';
  if (mapAngleDeg >= 45 && mapAngleDeg < 135) dir = 'right';
  else if (mapAngleDeg >= 135 && mapAngleDeg < 225) dir = 'down';
  else if (mapAngleDeg >= 225 && mapAngleDeg < 315) dir = 'left';
  return { dir, mapAngleDeg };
}

/** Rasterize a 2D map movement vector (dRow, dCol) to one of the 4 cardinal directions. */
export function movementDeltaToDirection(dRow: number, dCol: number): { dir: Direction; mapAngleDeg: number } | null {
  if (Math.hypot(dRow, dCol) < 1e-4) return null;
  // +dCol = 90 (right), +dRow = 180 (down), -dRow = 0 (up), -dCol = 270 (left)
  const rad = Math.atan2(dCol, -dRow);
  const mapAngleDeg = ((rad * 180) / Math.PI + 360) % 360;
  let dir: Direction = 'up';
  if (mapAngleDeg >= 45 && mapAngleDeg < 135) dir = 'right';
  else if (mapAngleDeg >= 135 && mapAngleDeg < 225) dir = 'down';
  else if (mapAngleDeg >= 225 && mapAngleDeg < 315) dir = 'left';
  return { dir, mapAngleDeg };
}

const WGS84_A = 6378137.0;
const WGS84_E2 = 0.0066943799901413165;
const K0 = 0.9996;

/** Project WGS84 (lat, lon) into UTM Zone N (Easting, Northing) using epsgCode (32601..32660). */
export function latLonToUtm(latDeg: number, lonDeg: number, epsgCode: number): { easting: number; northing: number } {
  const zone = epsgCode >= 32700 ? epsgCode - 32700 : epsgCode - 32600;
  const lonOrigin = ((zone - 1) * 6 - 180 + 3) * (Math.PI / 180);
  const lat = (latDeg * Math.PI) / 180;
  const lon = (lonDeg * Math.PI) / 180;

  const ep2 = WGS84_E2 / (1 - WGS84_E2);
  const sinLat = Math.sin(lat);
  const cosLat = Math.cos(lat);
  const tanLat = Math.tan(lat);

  const n = WGS84_A / Math.sqrt(1 - WGS84_E2 * sinLat * sinLat);
  const t = tanLat * tanLat;
  const c = ep2 * cosLat * cosLat;
  const a = cosLat * (lon - lonOrigin);

  const m =
    WGS84_A *
    ((1 - WGS84_E2 / 4 - (3 * WGS84_E2 ** 2) / 64 - (5 * WGS84_E2 ** 3) / 256) * lat -
      ((3 * WGS84_E2) / 8 + (3 * WGS84_E2 ** 2) / 32 + (45 * WGS84_E2 ** 3) / 1024) * Math.sin(2 * lat) +
      ((15 * WGS84_E2 ** 2) / 256 + (45 * WGS84_E2 ** 3) / 1024) * Math.sin(4 * lat) -
      ((35 * WGS84_E2 ** 3) / 3072) * Math.sin(6 * lat));

  const easting =
    K0 *
      n *
      (a +
        ((1 - t + c) * a ** 3) / 6 +
        ((5 - 18 * t + t * t + 72 * c - 58 * ep2) * a ** 5) / 120) +
    500000.0;

  let northing =
    K0 *
    (m +
      n *
        tanLat *
        ((a * a) / 2 +
          ((5 - t + 9 * c + 4 * c * c) * a ** 4) / 24 +
          ((61 - 58 * t + t * t + 600 * c - 330 * ep2) * a ** 6) / 720));

  if (epsgCode >= 32700 && latDeg < 0) {
    northing += 10000000.0;
  }
  return { easting, northing };
}

/** Convert (lat, lon) into grid (col, row) matching the Stage 2 dominant-angle rotation. */
export function latLonToGrid(latDeg: number, lonDeg: number, gps: GpsMeta): { col: number; row: number } {
  const { easting, northing } = latLonToUtm(latDeg, lonDeg, gps.epsgCode);
  const dx = easting - gps.originEasting;
  const dy = northing - gps.originNorthing;
  const rad = (-gps.rotationDeg * Math.PI) / 180;
  const rx = dx * Math.cos(rad) - dy * Math.sin(rad) + gps.originEasting;
  const ry = dx * Math.sin(rad) + dy * Math.cos(rad) + gps.originNorthing;
  const col = (rx - gps.minEasting) / gps.metersPerTile;
  const row = (gps.maxNorthing - ry) / gps.metersPerTile;
  return { col, row };
}

/** Approximate inverse from grid (col, row) back to WGS84 (lat, lon) for HUD display. */
export function gridToLatLon(col: number, row: number, gps: GpsMeta): { lat: number; lon: number } {
  const rx = gps.minEasting + col * gps.metersPerTile - gps.originEasting;
  const ry = gps.maxNorthing - row * gps.metersPerTile - gps.originNorthing;
  const rad = (gps.rotationDeg * Math.PI) / 180;
  const easting = rx * Math.cos(rad) - ry * Math.sin(rad) + gps.originEasting;
  const northing = rx * Math.sin(rad) + ry * Math.cos(rad) + gps.originNorthing;

  const homeUtm = latLonToUtm(gps.homeLat, gps.homeLon, gps.epsgCode);
  const dE = easting - homeUtm.easting;
  const dN = northing - homeUtm.northing;
  const latRad = (gps.homeLat * Math.PI) / 180;
  const metersPerDegLat = 111132.92 - 559.82 * Math.cos(2 * latRad);
  const metersPerDegLon = 111412.84 * Math.cos(latRad) - 93.5 * Math.cos(3 * latRad);
  return {
    lat: gps.homeLat + dN / metersPerDegLat,
    lon: gps.homeLon + dE / metersPerDegLon,
  };
}
