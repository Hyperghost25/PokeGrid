import type { Direction, GpsMeta } from './types';

/** Great-circle distance in meters between two WGS84 coordinates. */
export function haversineDistanceM(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6371000;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

export interface GpsFilterOptions {
  maxAccuracyM: number;
  avgWindow: number;
  minMoveM: number;
  sendIntervalMs: number;
  speedLockKmh: number;
  speedLockDurationMs: number;
}

export interface GpsReading {
  lat: number;
  lon: number;
  accuracy: number;
  tsMs: number;
}

export interface GpsFilterResult {
  accepted: boolean;
  reason?: 'accuracy' | 'min_move' | 'rate_limit';
  sendNow: boolean;
  lat?: number;
  lon?: number;
  tsMs?: number;
}

const DEFAULT_GPS_FILTER_OPTIONS: GpsFilterOptions = {
  maxAccuracyM: 25,
  avgWindow: 3,
  minMoveM: 4,
  sendIntervalMs: 2000,
  speedLockKmh: 12,
  speedLockDurationMs: 15_000,
};

/**
 * Client-side GPS filter pipeline:
 * drop poor accuracy, average the last N good readings, ignore tiny movement,
 * and rate-limit sends with a pending flush.
 */
export class GpsFilterPipeline {
  private readonly opts: GpsFilterOptions;
  private readonly window: Array<{ lat: number; lon: number }> = [];
  private lastSent: { lat: number; lon: number; tsMs: number } | null = null;
  private pending: { lat: number; lon: number; tsMs: number } | null = null;

  constructor(options: Partial<GpsFilterOptions> = {}) {
    this.opts = { ...DEFAULT_GPS_FILTER_OPTIONS, ...options };
  }

  public reset(): void {
    this.window.length = 0;
    this.lastSent = null;
    this.pending = null;
  }

  public configure(options: Partial<GpsFilterOptions>): void {
    Object.assign(this.opts, options);
  }

  public ingest(reading: GpsReading): GpsFilterResult {
    if (!Number.isFinite(reading.accuracy) || reading.accuracy > this.opts.maxAccuracyM) {
      return { accepted: false, reason: 'accuracy', sendNow: false };
    }

    this.window.push({ lat: reading.lat, lon: reading.lon });
    while (this.window.length > Math.max(1, this.opts.avgWindow)) this.window.shift();

    let sumLat = 0;
    let sumLon = 0;
    for (const p of this.window) {
      sumLat += p.lat;
      sumLon += p.lon;
    }
    const avgLat = sumLat / this.window.length;
    const avgLon = sumLon / this.window.length;

    if (this.lastSent) {
      const movedM = haversineDistanceM(
        this.lastSent.lat,
        this.lastSent.lon,
        reading.lat,
        reading.lon
      );
      if (movedM < this.opts.minMoveM) {
        return { accepted: false, reason: 'min_move', sendNow: false };
      }
      if (reading.tsMs - this.lastSent.tsMs < this.opts.sendIntervalMs) {
        this.pending = { lat: avgLat, lon: avgLon, tsMs: reading.tsMs };
        return { accepted: false, reason: 'rate_limit', sendNow: false };
      }
    }

    this.lastSent = { lat: avgLat, lon: avgLon, tsMs: reading.tsMs };
    this.pending = null;
    return { accepted: true, sendNow: true, lat: avgLat, lon: avgLon, tsMs: reading.tsMs };
  }

  public flushPending(nowMs: number): GpsFilterResult | null {
    if (!this.pending) return null;
    if (this.lastSent && nowMs - this.lastSent.tsMs < this.opts.sendIntervalMs) return null;
    const p = this.pending;
    this.pending = null;
    this.lastSent = { lat: p.lat, lon: p.lon, tsMs: nowMs };
    return { accepted: true, sendNow: true, lat: p.lat, lon: p.lon, tsMs: nowMs };
  }
}

/**
 * Tracks sustained speed above the threshold for the duration required to
 * trigger a speed lock. A single GPS jump does not immediately lock.
 */
export class SpeedLockTracker {
  private thresholdKmh: number;
  private durationMs: number;
  private prev: { lat: number; lon: number; tsMs: number } | null = null;
  private speedingSinceMs: number | null = null;
  private locked = false;

  constructor(thresholdKmh = 12, durationMs = 15_000) {
    this.thresholdKmh = thresholdKmh;
    this.durationMs = durationMs;
  }

  public configure(thresholdKmh: number, durationMs = this.durationMs): void {
    this.thresholdKmh = thresholdKmh;
    this.durationMs = durationMs;
  }

  public recordPosition(lat: number, lon: number, tsMs: number): { speedKmh: number; locked: boolean } {
    if (!this.prev) {
      this.prev = { lat, lon, tsMs };
      return { speedKmh: 0, locked: this.locked };
    }
    const dtMs = tsMs - this.prev.tsMs;
    if (dtMs <= 0) {
      this.prev = { lat, lon, tsMs };
      return { speedKmh: 0, locked: this.locked };
    }
    const distM = haversineDistanceM(this.prev.lat, this.prev.lon, lat, lon);
    const speedKmh = (distM / (dtMs / 1000)) * 3.6;
    this.prev = { lat, lon, tsMs };

    if (speedKmh > this.thresholdKmh) {
      if (this.speedingSinceMs === null) {
        this.speedingSinceMs = tsMs;
      } else if (tsMs - this.speedingSinceMs >= this.durationMs) {
        this.locked = true;
      }
    } else {
      this.speedingSinceMs = null;
      this.locked = false;
    }
    return { speedKmh, locked: this.locked };
  }

  public recordStill(): { speedKmh: number; locked: boolean } {
    this.prev = null;
    this.speedingSinceMs = null;
    this.locked = false;
    return { speedKmh: 0, locked: false };
  }

  public isLocked(): boolean {
    return this.locked;
  }
}

export interface OutOfBoundsInfo {
  outOfBounds: boolean;
  leftDirection: string | null;
  returnDirection: string | null;
  message: string;
}

const OPPOSITE_DIRECTION: Record<string, string> = {
  North: 'South',
  South: 'North',
  East: 'West',
  West: 'East',
};

function oppositeDirection(dir: string | null): string | null {
  if (!dir) return null;
  return dir
    .split('-')
    .map((part) => OPPOSITE_DIRECTION[part] ?? part)
    .join('-');
}

/** Explicit out-of-bounds reporting (never silently clamp). */
export function getOutOfBoundsInfo(row: number, col: number, height: number, width: number): OutOfBoundsInfo {
  const vertical = row < 0 ? 'North' : row >= height ? 'South' : null;
  const horizontal = col < 0 ? 'West' : col >= width ? 'East' : null;
  if (!vertical && !horizontal) {
    return { outOfBounds: false, leftDirection: null, returnDirection: null, message: '' };
  }
  const leftDirection =
    vertical && horizontal ? `${vertical}-${horizontal}` : (vertical ?? horizontal);
  const returnDirection = oppositeDirection(leftDirection);
  return {
    outOfBounds: true,
    leftDirection,
    returnDirection,
    message: `You left the play area (${leftDirection}). Head ${returnDirection} to return.`,
  };
}

export interface WakeLockSentinelLike {
  release(): Promise<void>;
}

/**
 * Keeps the screen awake while needed, re-acquires after visibility changes,
 * and tolerates unsupported/rejecting Wake Lock APIs.
 */
export class WakeLockController {
  private readonly requestFn: () => Promise<WakeLockSentinelLike | null | undefined>;
  private sentinel: WakeLockSentinelLike | null = null;
  private needed = false;
  private visible: boolean;

  constructor(
    requestFn: () => Promise<WakeLockSentinelLike | null | undefined>,
    isVisibleFn: () => boolean = () => true
  ) {
    this.requestFn = requestFn;
    this.visible = isVisibleFn();
  }

  private async acquire(): Promise<void> {
    if (!this.needed || !this.visible || this.sentinel) return;
    try {
      const requested = await this.requestFn();
      if (!requested) return;
      if (!this.needed || !this.visible) {
        try {
          await requested.release();
        } catch {
          // Ignore release errors
        }
        return;
      }
      if (this.sentinel) {
        try {
          await requested.release();
        } catch {
          // Ignore duplicate release errors
        }
        return;
      }
      this.sentinel = requested;
    } catch {
      this.sentinel = null;
    }
  }

  private async release(): Promise<void> {
    const current = this.sentinel;
    this.sentinel = null;
    if (!current) return;
    try {
      await current.release();
    } catch {
      // Ignore release errors
    }
  }

  public async setNeeded(needed: boolean): Promise<void> {
    this.needed = needed;
    if (needed) await this.acquire();
    else await this.release();
  }

  public async handleVisibilityChange(visible: boolean): Promise<void> {
    this.visible = visible;
    if (!visible) {
      // Browsers release the wake lock automatically when hidden.
      this.sentinel = null;
      return;
    }
    if (this.needed) await this.acquire();
  }

  public markReleased(): void {
    this.sentinel = null;
  }

  public isActive(): boolean {
    return this.sentinel !== null;
  }
}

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
