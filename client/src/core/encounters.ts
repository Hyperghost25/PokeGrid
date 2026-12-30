import rawZones from '../../../shared/zones.json' with { type: 'json' };
import type { EventConfig } from '../../../shared/protocol.ts';
import type { FireRedDatabase } from '../data/fireredTypes.ts';
import { SEM_TALL_GRASS, type BuildingSpec, type WorldData } from '../types.ts';
import { EVENT_CONFIG } from './eventConfig.ts';
import type { BagInventory } from './gameState.ts';
import { createMon } from './monster.ts';
import { randomInt, type Rng } from './rng.ts';

export interface ZoneEntry {
  species: string;
  weight: number;
  minOffset: number;
  maxOffset: number;
}

export interface ZoneRect {
  row0: number;
  col0: number;
  row1: number;
  col1: number;
}

export interface ZoneDef {
  id: string;
  name: string;
  rect?: ZoneRect;
  polygon?: Array<[number, number]>;
  entries: ZoneEntry[];
}

export interface ZonesConfig {
  default: ZoneDef;
  zones: ZoneDef[];
}

export interface EncounterOffer {
  id: number;
  species: string;
  level: number;
  moves: number[];
  terrain: string;
  zoneId: string;
  source: 'grass' | 'failsafe';
  createdAtMs: number;
  expiresAtMs: number;
}

export interface EncounterTimingConfig {
  cooldownMs: number;
  expireMs: number;
  failsafeMs: number;
  gpsMinM: number;
  gpsMaxM: number;
  manualChanceDenom: number;
  wildLevelMinOffset: number;
  wildLevelMaxOffset: number;
  wildLevelMin: number;
}

export const ZONES_CONFIG: ZonesConfig = rawZones as ZonesConfig;

const MAX_WALK_STEP_DT_MS = 15_000;

export function resolveEncounterTiming(config: EventConfig = EVENT_CONFIG): EncounterTimingConfig {
  return {
    cooldownMs: (config.encounterCooldownSec ?? 45) * 1000,
    expireMs: (config.encounterExpireSec ?? 30) * 1000,
    failsafeMs: (config.encounterFailsafeSec ?? 180) * 1000,
    gpsMinM: config.gpsEncounterMinM ?? 15,
    gpsMaxM: config.gpsEncounterMaxM ?? 40,
    manualChanceDenom: Math.max(1, config.manualEncounterChanceDenom ?? 6),
    wildLevelMinOffset: config.wildLevelMinOffset ?? 2,
    wildLevelMaxOffset: config.wildLevelMaxOffset ?? 4,
    wildLevelMin: config.wildLevelMin ?? 3,
  };
}

export function isPointInRect(row: number, col: number, rect: ZoneRect): boolean {
  return row >= rect.row0 && row <= rect.row1 && col >= rect.col0 && col <= rect.col1;
}

function isPointOnSegment(r: number, c: number, r1: number, c1: number, r2: number, c2: number): boolean {
  const cross = (r - r1) * (c2 - c1) - (c - c1) * (r2 - r1);
  if (Math.abs(cross) > 1e-9) return false;
  return (
    c >= Math.min(c1, c2) - 1e-9 &&
    c <= Math.max(c1, c2) + 1e-9 &&
    r >= Math.min(r1, r2) - 1e-9 &&
    r <= Math.max(r1, r2) + 1e-9
  );
}

export function isPointInPolygon(row: number, col: number, polygon: ReadonlyArray<[number, number]>): boolean {
  if (polygon.length < 3) return false;
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [ri, ci] = polygon[i];
    const [rj, cj] = polygon[j];
    if (isPointOnSegment(row, col, ri, ci, rj, cj)) return true;
    const intersects = (ri > row) !== (rj > row) && col < ((cj - ci) * (row - ri)) / (rj - ri) + ci;
    if (intersects) inside = !inside;
  }
  return inside;
}

export function findZoneForTile(row: number, col: number, zonesConfig: ZonesConfig = ZONES_CONFIG): ZoneDef {
  for (const zone of zonesConfig.zones) {
    if (zone.rect && isPointInRect(row, col, zone.rect)) return zone;
    if (zone.polygon && isPointInPolygon(row, col, zone.polygon)) return zone;
  }
  return zonesConfig.default;
}

/** True when (row, col) itself or any of its 8 neighboring tiles is tall grass (SEM_TALL_GRASS = 2). */
export function isOnOrAdjacentToGrass(row: number, col: number, world: Pick<WorldData, 'width' | 'height' | 'grid'>): boolean {
  for (let dr = -1; dr <= 1; dr++) {
    for (let dc = -1; dc <= 1; dc++) {
      const nr = row + dr;
      const nc = col + dc;
      if (nr < 0 || nr >= world.height || nc < 0 || nc >= world.width) continue;
      if (world.grid[nr * world.width + nc] === SEM_TALL_GRASS) return true;
    }
  }
  return false;
}

export function computeWildLevel(
  highestPartyLevel: number,
  levelCap: number,
  minOffset = 2,
  maxOffset = 4,
  rng: Rng = { next: () => Math.random() },
  minLevel = 3
): number {
  const lo = Math.min(minOffset, maxOffset);
  const hi = Math.max(minOffset, maxOffset);
  const offset = lo + randomInt(rng, hi - lo + 1);
  const raw = highestPartyLevel - offset;
  return Math.max(minLevel, Math.min(levelCap, raw));
}

export function rollZoneEncounter(
  db: FireRedDatabase,
  zone: ZoneDef,
  highestPartyLevel: number,
  levelCap: number,
  rng: Rng = { next: () => Math.random() },
  minLevel = 3
): { species: string; level: number; moves: number[]; zoneId: string } {
  const entries = zone.entries.length > 0 ? zone.entries : ZONES_CONFIG.default.entries;
  const totalWeight = entries.reduce((sum, e) => sum + e.weight, 0);
  let roll = rng.next() * totalWeight;
  let chosen = entries[0];
  for (const entry of entries) {
    roll -= entry.weight;
    if (roll <= 0) {
      chosen = entry;
      break;
    }
  }
  const speciesSlug = db.species[chosen.species] ? chosen.species : 'pidgey';
  const level = computeWildLevel(
    highestPartyLevel,
    levelCap,
    chosen.minOffset,
    chosen.maxOffset,
    rng,
    minLevel
  );
  const mon = createMon(db, speciesSlug, level, undefined, rng);
  return {
    species: mon.species,
    level: mon.level,
    moves: mon.moves.map((m) => m.moveId),
    zoneId: zone.id,
  };
}

/** Total usable non-Master catch balls remaining (Poke, Great, Ultra). */
export function getTotalCatchBalls(bag: BagInventory): number {
  return (
    Math.max(0, bag.capsules.poke_ball ?? 0) +
    Math.max(0, bag.capsules.great_ball ?? 0) +
    Math.max(0, bag.capsules.ultra_ball ?? 0)
  );
}

/** Bearing (degrees clockwise from screen-up) toward the nearest PokéCenter door. */
export function computeBearingToNearestCentre(
  row: number,
  col: number,
  buildings: ReadonlyArray<BuildingSpec>,
  metersPerTile = 3,
  cameraYawRad = 0
): { building: BuildingSpec; angleDeg: number; distTiles: number; distM: number } | null {
  let best: BuildingSpec | null = null;
  let bestDist = Infinity;
  for (const b of buildings) {
    if (b.kind !== 'pokecenter') continue;
    const d = Math.hypot(b.doorRow + 1 - row, b.doorCol - col);
    if (d < bestDist) {
      bestDist = d;
      best = b;
    }
  }
  if (!best) return null;
  const dRow = best.doorRow + 1 - row;
  const dCol = best.doorCol - col;
  const worldAngleDeg = (Math.atan2(dCol, -dRow) * 180) / Math.PI;
  const camHeadingDeg = (-cameraYawRad * 180) / Math.PI;
  const relAngleDeg = (((worldAngleDeg - camHeadingDeg) % 360) + 540) % 360 - 180;
  return {
    building: best,
    angleDeg: relAngleDeg,
    distTiles: bestDist,
    distM: Math.round(bestDist * metersPerTile),
  };
}

export interface EncounterControllerOptions {
  db: FireRedDatabase;
  zones?: ZonesConfig;
  rng?: Rng;
  timing?: EncounterTimingConfig;
}

export interface GpsMoveInput {
  row?: number;
  col?: number;
  distanceM: number;
  onOrNextToGrass: boolean;
  nowMs: number;
  highestPartyLevel: number;
  levelCap: number;
  terrain?: string;
  isAllowedByRepel?: (level: number) => boolean;
}

export interface ManualStepInput {
  row: number;
  col: number;
  sem: number;
  nowMs: number;
  highestPartyLevel: number;
  levelCap: number;
  terrain?: string;
  isAllowedByRepel?: (level: number) => boolean;
}

/**
 * Pure client-side encounter offer state machine (Spec 05).
 * Never auto-starts battles; produces timed EncounterOffers with cooldown + fail-safe.
 */
export class EncounterTriggerController {
  private readonly db: FireRedDatabase;
  private readonly zones: ZonesConfig;
  private readonly rng: Rng;
  private timing: EncounterTimingConfig;

  private grassDistanceM = 0;
  private nextGpsTargetM = 15;
  private lastOfferAtMs: number | null = null;
  private walkingMsSinceLastOffer = 0;
  private lastWalkAtMs: number | null = null;
  private lastManualTileKey: string | null = null;
  private pendingOffer: EncounterOffer | null = null;
  private nextOfferId = 1;

  constructor(opts: EncounterControllerOptions) {
    this.db = opts.db;
    this.zones = opts.zones ?? ZONES_CONFIG;
    this.rng = opts.rng ?? { next: () => Math.random() };
    this.timing = opts.timing ?? resolveEncounterTiming();
    this.pickNextGpsTarget();
  }

  public setConfig(config: EventConfig): void {
    this.timing = resolveEncounterTiming(config);
    this.pickNextGpsTarget();
  }

  public reset(): void {
    this.grassDistanceM = 0;
    this.lastOfferAtMs = null;
    this.walkingMsSinceLastOffer = 0;
    this.lastWalkAtMs = null;
    this.lastManualTileKey = null;
    this.pendingOffer = null;
    this.pickNextGpsTarget();
  }

  private pickNextGpsTarget(): void {
    const span = Math.max(0, this.timing.gpsMaxM - this.timing.gpsMinM);
    this.nextGpsTargetM = this.timing.gpsMinM + this.rng.next() * span;
  }

  private advanceWalkTime(nowMs: number): void {
    if (this.lastWalkAtMs !== null) {
      const dt = nowMs - this.lastWalkAtMs;
      if (dt > 0 && dt <= MAX_WALK_STEP_DT_MS) {
        this.walkingMsSinceLastOffer += dt;
      }
    }
    this.lastWalkAtMs = nowMs;
  }

  private isCooldownElapsed(nowMs: number): boolean {
    return this.lastOfferAtMs === null || nowMs - this.lastOfferAtMs >= this.timing.cooldownMs;
  }

  private createOffer(
    row: number,
    col: number,
    nowMs: number,
    highestPartyLevel: number,
    levelCap: number,
    source: 'grass' | 'failsafe',
    terrain: string,
    isAllowedByRepel?: (level: number) => boolean
  ): EncounterOffer | null {
    const zone = findZoneForTile(row, col, this.zones);
    const rolled = rollZoneEncounter(
      this.db,
      zone,
      highestPartyLevel,
      levelCap,
      this.rng,
      this.timing.wildLevelMin
    );
    if (source === 'grass' && isAllowedByRepel && !isAllowedByRepel(rolled.level)) {
      return null;
    }
    const offer: EncounterOffer = {
      id: this.nextOfferId++,
      species: rolled.species,
      level: rolled.level,
      moves: rolled.moves,
      terrain,
      zoneId: rolled.zoneId,
      source,
      createdAtMs: nowMs,
      expiresAtMs: nowMs + this.timing.expireMs,
    };
    this.pendingOffer = offer;
    this.lastOfferAtMs = nowMs;
    this.grassDistanceM = 0;
    this.walkingMsSinceLastOffer = 0;
    this.pickNextGpsTarget();
    return offer;
  }

  /** Expires the active offer when nowMs >= expiresAtMs. Returns true if an offer expired. */
  public tick(nowMs: number): boolean {
    if (this.pendingOffer && nowMs >= this.pendingOffer.expiresAtMs) {
      this.pendingOffer = null;
      return true;
    }
    return false;
  }

  public getPendingOffer(nowMs: number): EncounterOffer | null {
    this.tick(nowMs);
    return this.pendingOffer;
  }

  public acceptPendingOffer(nowMs: number): EncounterOffer | null {
    this.tick(nowMs);
    if (!this.pendingOffer) return null;
    const offer = this.pendingOffer;
    this.pendingOffer = null;
    return offer;
  }

  public onGpsMove(input: GpsMoveInput): EncounterOffer | null {
    this.tick(input.nowMs);
    if (input.distanceM > 0) {
      this.advanceWalkTime(input.nowMs);
    }
    if (this.pendingOffer) return null;

    if (input.onOrNextToGrass && input.distanceM > 0) {
      this.grassDistanceM += input.distanceM;
    }

    if (!this.isCooldownElapsed(input.nowMs)) return null;

    const row = input.row ?? 0;
    const col = input.col ?? 0;
    if (input.onOrNextToGrass && this.grassDistanceM >= this.nextGpsTargetM) {
      return this.createOffer(
        row,
        col,
        input.nowMs,
        input.highestPartyLevel,
        input.levelCap,
        'grass',
        input.terrain ?? 'longgrass',
        input.isAllowedByRepel
      );
    }

    if (this.walkingMsSinceLastOffer >= this.timing.failsafeMs) {
      return this.createOffer(
        row,
        col,
        input.nowMs,
        input.highestPartyLevel,
        input.levelCap,
        'failsafe',
        input.terrain ?? 'grass'
      );
    }
    return null;
  }

  public onManualStep(input: ManualStepInput): EncounterOffer | null {
    this.tick(input.nowMs);
    this.advanceWalkTime(input.nowMs);
    const tileKey = `${input.row},${input.col}`;
    const isNewTile = tileKey !== this.lastManualTileKey;
    this.lastManualTileKey = tileKey;

    if (this.pendingOffer) return null;
    if (!this.isCooldownElapsed(input.nowMs)) return null;

    if (isNewTile && input.sem === SEM_TALL_GRASS) {
      const hit = this.rng.next() * this.timing.manualChanceDenom < 1;
      if (hit) {
        return this.createOffer(
          input.row,
          input.col,
          input.nowMs,
          input.highestPartyLevel,
          input.levelCap,
          'grass',
          input.terrain ?? 'longgrass',
          input.isAllowedByRepel
        );
      }
    }

    if (this.walkingMsSinceLastOffer >= this.timing.failsafeMs) {
      return this.createOffer(
        input.row,
        input.col,
        input.nowMs,
        input.highestPartyLevel,
        input.levelCap,
        'failsafe',
        input.terrain ?? 'grass'
      );
    }
    return null;
  }
}
