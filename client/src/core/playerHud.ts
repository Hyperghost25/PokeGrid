/**
 * Pure helpers for Step 11 (Spec 11) player screens:
 * - Outdoor HUD "next step" priority calculation
 * - Cutoff countdown and GPS quality badges
 * - Campus map projection (gyms, centres, grass, player)
 * - Single-sentence actionable error formatting
 * - Help screen "My game is stuck" reset/resync
 */
import type { GymConfig } from '../../../shared/protocol.ts';
import type { MonInstance } from '../data/fireredTypes.ts';
import { SEM_TALL_GRASS, type BuildingSpec, type Direction, type WorldData } from '../types.ts';
import { computeBearingToNearestCentre, getTotalCatchBalls } from './encounters.ts';
import type { BagInventory, BadgeInfo } from './gameState.ts';
import { getNextGymAceLevel } from './gyms.ts';

export const RESYNC_FLAG_KEY = 'pokegrid-resync-requested';
export const EVENT_CODE_STORAGE_KEY = 'pokegrid-event-code';

export type NextStepKind = 'heal' | 'refill' | 'catch' | 'train' | 'gym' | 'league';

export interface NextStepResult {
  kind: NextStepKind;
  label: string;
  text: string;
  angleDeg?: number;
  distM?: number;
  gymId?: string;
  cooldownSec?: number;
}

export interface NextStepInput {
  party: ReadonlyArray<Pick<MonInstance, 'hp' | 'level'>>;
  bag: BagInventory;
  badges: ReadonlyArray<Pick<BadgeInfo, 'id' | 'earned'>>;
  badgesRequired: number;
  gyms: ReadonlyArray<GymConfig>;
  buildings: ReadonlyArray<BuildingSpec>;
  row: number;
  col: number;
  metersPerTile?: number;
  cameraYawRad?: number;
  cooldowns?: Readonly<Record<string, number>>;
  nowMs?: number;
}

function relativeArrowDeg(dRow: number, dCol: number, cameraYawRad = 0): number {
  const worldAngleDeg = (Math.atan2(dCol, -dRow) * 180) / Math.PI;
  const camHeadingDeg = (-cameraYawRad * 180) / Math.PI;
  return (((worldAngleDeg - camHeadingDeg) % 360) + 540) % 360 - 180;
}

export function formatShortCooldown(cooldownSec: number): string {
  const sec = Math.max(0, Math.ceil(cooldownSec));
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function computeNextStep(input: NextStepInput): NextStepResult {
  const metersPerTile = input.metersPerTile ?? 3;
  const cameraYawRad = input.cameraYawRad ?? 0;
  const nowMs = input.nowMs ?? Date.now();
  const cooldowns = input.cooldowns ?? {};
  const badgesRequired = Math.max(1, input.badgesRequired || 4);
  const earnedIds = new Set(input.badges.filter((b) => b.earned).map((b) => b.id));
  const earnedCount = earnedIds.size;

  // 1. Heal (all fainted)
  if (input.party.length > 0 && input.party.every((m) => m.hp <= 0)) {
    const centre = computeBearingToNearestCentre(
      input.row,
      input.col,
      input.buildings,
      metersPerTile,
      cameraYawRad
    );
    if (centre) {
      return {
        kind: 'heal',
        label: 'HEAL',
        text: `Heal team at ${centre.building.name} · ${centre.distM}m`,
        angleDeg: centre.angleDeg,
        distM: centre.distM,
      };
    }
    return {
      kind: 'heal',
      label: 'HEAL',
      text: 'Heal your team at the nearest PokéCenter.',
    };
  }

  // 2. Refill (no catch balls)
  if (getTotalCatchBalls(input.bag) === 0) {
    const centre = computeBearingToNearestCentre(
      input.row,
      input.col,
      input.buildings,
      metersPerTile,
      cameraYawRad
    );
    if (centre) {
      return {
        kind: 'refill',
        label: 'REFILL',
        text: `Refill balls at ${centre.building.name} · ${centre.distM}m`,
        angleDeg: centre.angleDeg,
        distM: centre.distM,
      };
    }
    return {
      kind: 'refill',
      label: 'REFILL',
      text: 'Refill balls at the nearest PokéCenter.',
    };
  }

  // 3. Catch more (team under 3)
  if (input.party.length < 3) {
    return {
      kind: 'catch',
      label: 'CATCH',
      text: `Catch more creatures (${input.party.length}/3 in team). Walk near tall grass.`,
    };
  }

  // 6. Qualified: wait for league
  if (earnedCount >= badgesRequired) {
    return {
      kind: 'league',
      label: 'QUALIFIED',
      text: `Qualified (${earnedCount}/${badgesRequired})! Wait for League.`,
    };
  }

  // 4. Train (top level under next gym's ace level)
  const nextGymLevel = getNextGymAceLevel(earnedCount);
  const topLevel = input.party.reduce((max, m) => Math.max(max, m.level), 0);
  if (topLevel < nextGymLevel) {
    return {
      kind: 'train',
      label: 'TRAIN',
      text: `Train to Lv.${nextGymLevel} (top Lv.${topLevel}) before your next gym.`,
    };
  }

  // 5. Go to nearest unbeaten gym (prefer non-cooldown gyms first)
  const bldgById = new Map<number, BuildingSpec>();
  for (const b of input.buildings) bldgById.set(b.id, b);

  interface Candidate {
    gym: GymConfig;
    distM: number;
    angleDeg: number;
    cooldownSec: number;
  }
  const candidates: Candidate[] = [];
  for (const gym of input.gyms) {
    if (earnedIds.has(gym.badgeId) || earnedIds.has(gym.gymId)) continue;
    const bldg = bldgById.get(gym.buildingId);
    if (!bldg) continue;
    const dRow = bldg.doorRow + 1 - input.row;
    const dCol = bldg.doorCol - input.col;
    const distTiles = Math.hypot(dRow, dCol);
    const cdUntil = cooldowns[gym.gymId] ?? 0;
    const cooldownSec = Math.max(0, Math.ceil((cdUntil - nowMs) / 1000));
    candidates.push({
      gym,
      distM: Math.round(distTiles * metersPerTile),
      angleDeg: relativeArrowDeg(dRow, dCol, cameraYawRad),
      cooldownSec,
    });
  }

  if (candidates.length > 0) {
    candidates.sort((a, b) => {
      const aReady = a.cooldownSec === 0 ? 0 : 1;
      const bReady = b.cooldownSec === 0 ? 0 : 1;
      if (aReady !== bReady) return aReady - bReady;
      return a.distM - b.distM;
    });
    const best = candidates[0];
    const cdSuffix = best.cooldownSec > 0 ? ` (wait ${formatShortCooldown(best.cooldownSec)})` : '';
    return {
      kind: 'gym',
      label: 'NEXT GYM',
      text: `${best.gym.name} · ${best.distM}m${cdSuffix}`,
      angleDeg: best.angleDeg,
      distM: best.distM,
      gymId: best.gym.gymId,
      ...(best.cooldownSec > 0 ? { cooldownSec: best.cooldownSec } : {}),
    };
  }

  return {
    kind: 'league',
    label: 'LEAGUE',
    text: `Wait for League (${earnedCount}/${badgesRequired} badges).`,
  };
}

export function formatCutoffCountdown(cutoffIso: string | undefined, nowMs: number): string {
  if (!cutoffIso) return '--:--';
  const target = Date.parse(cutoffIso);
  if (!Number.isFinite(target)) return '--:--';
  const remSec = Math.floor((target - nowMs) / 1000);
  if (remSec <= 0) return 'Cutoff passed';
  if (remSec >= 3600) {
    const h = Math.floor(remSec / 3600);
    const m = Math.floor((remSec % 3600) / 60);
    return `${h}h ${m}m`;
  }
  const m = Math.floor(remSec / 60);
  const s = remSec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export interface GpsQualityDisplay {
  label: string;
  tone: 'good' | 'warn' | 'bad' | 'manual';
}

export function formatGpsQuality(input: {
  mode: 'manual' | 'gps';
  status: 'manual' | 'waiting' | 'ok' | 'blocked';
  accuracyM: number | null;
  maxAccuracyM: number;
}): GpsQualityDisplay {
  if (input.mode === 'manual' || input.status === 'manual') {
    return { label: 'Manual', tone: 'manual' };
  }
  if (input.status === 'blocked') {
    return { label: 'GPS off', tone: 'bad' };
  }
  if (input.accuracyM === null || !Number.isFinite(input.accuracyM)) {
    return { label: 'GPS wait', tone: 'warn' };
  }
  const rounded = Math.max(1, Math.round(input.accuracyM));
  if (rounded > input.maxAccuracyM) {
    return { label: `GPS ±${rounded}m`, tone: 'warn' };
  }
  return { label: `GPS ±${rounded}m`, tone: 'good' };
}

/**
 * Normalises any error string into one concise sentence describing what happened and what to do.
 */
export function formatActionableError(rawMessage: string, fallbackAction = 'Try again or ask an organiser for help.'): string {
  const cleaned = rawMessage
    .replace(/\s+/g, ' ')
    .replace(/^Error:\s*/i, '')
    .trim();
  if (!cleaned) {
    return `Something went wrong, so ${fallbackAction.charAt(0).toLowerCase()}${fallbackAction.slice(1).replace(/[.!?]+$/, '')}.`;
  }
  const firstClause = cleaned.split(/[.!?]+/).map((s) => s.trim()).find((s) => s.length > 0) ?? cleaned;
  const hasAction = /\b(try|check|reload|ask|move|open|enter|connect|wait|walk|visit|tap|refill|heal|pick|stay|allow|use|choose|find)\b/i.test(
    firstClause
  );
  if (hasAction) {
    return `${firstClause.replace(/[,;:]+$/, '')}.`;
  }
  const suffix = fallbackAction.trim().replace(/[.!?]+$/, '');
  return `${firstClause.replace(/[,;:]+$/, '')}, so ${suffix.charAt(0).toLowerCase()}${suffix.slice(1)}.`;
}

export interface CampusMapGymPoint {
  gymId: string;
  name: string;
  x: number;
  y: number;
  distM: number;
  state: 'done' | 'cooldown' | 'ready';
  cooldownSec: number;
}

export interface CampusMapCentrePoint {
  id: number;
  name: string;
  x: number;
  y: number;
  distM: number;
}

export interface CampusMapGrassCell {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface CampusMapData {
  gyms: CampusMapGymPoint[];
  centres: CampusMapCentrePoint[];
  grassCells: CampusMapGrassCell[];
  player: { x: number; y: number; facingDeg: number };
}

function facingToArrowDeg(facing: Direction): number {
  switch (facing) {
    case 'up':
      return 0;
    case 'right':
      return 90;
    case 'down':
      return 180;
    case 'left':
      return 270;
  }
}

export function computeCampusMapPoints(input: {
  world: Pick<WorldData, 'width' | 'height' | 'grid' | 'buildings' | 'gps'>;
  gyms: ReadonlyArray<GymConfig>;
  badges: ReadonlyArray<Pick<BadgeInfo, 'id' | 'earned'>>;
  cooldowns: Readonly<Record<string, number>>;
  playerRow: number;
  playerCol: number;
  playerFacing: Direction;
  nowMs: number;
}): CampusMapData {
  const { world } = input;
  const w = Math.max(1, world.width);
  const h = Math.max(1, world.height);
  const mPerTile = world.gps?.metersPerTile ?? 3;
  const toX = (col: number) => Math.max(3, Math.min(97, (col / w) * 100));
  const toY = (row: number) => Math.max(3, Math.min(97, (row / h) * 100));

  const earnedIds = new Set(input.badges.filter((b) => b.earned).map((b) => b.id));
  const bldgById = new Map<number, BuildingSpec>();
  for (const b of world.buildings) bldgById.set(b.id, b);

  const gyms: CampusMapGymPoint[] = [];
  for (const g of input.gyms) {
    const bldg = bldgById.get(g.buildingId);
    if (!bldg) continue;
    const isDone = earnedIds.has(g.badgeId) || earnedIds.has(g.gymId);
    const cdUntil = input.cooldowns[g.gymId] ?? 0;
    const cooldownSec = Math.max(0, Math.ceil((cdUntil - input.nowMs) / 1000));
    const state: CampusMapGymPoint['state'] = isDone ? 'done' : cooldownSec > 0 ? 'cooldown' : 'ready';
    const distM = Math.round(Math.hypot(bldg.doorRow + 1 - input.playerRow, bldg.doorCol - input.playerCol) * mPerTile);
    gyms.push({
      gymId: g.gymId,
      name: g.name,
      x: toX(bldg.doorCol),
      y: toY(bldg.doorRow),
      distM,
      state,
      cooldownSec,
    });
  }
  gyms.sort((a, b) => a.distM - b.distM);

  const centres: CampusMapCentrePoint[] = world.buildings
    .filter((b) => b.kind === 'pokecenter')
    .map((b) => ({
      id: b.id,
      name: b.name,
      x: toX(b.doorCol),
      y: toY(b.doorRow),
      distM: Math.round(Math.hypot(b.doorRow + 1 - input.playerRow, b.doorCol - input.playerCol) * mPerTile),
    }))
    .sort((a, b) => a.distM - b.distM);

  // Downsample tall grass into a compact 25x25 grid for fast, crisp SVG rendering
  const buckets = 25;
  const cellW = 100 / buckets;
  const cellH = 100 / buckets;
  const grassCells: CampusMapGrassCell[] = [];
  for (let br = 0; br < buckets; br++) {
    const r0 = Math.floor((br * h) / buckets);
    const r1 = Math.max(r0 + 1, Math.floor(((br + 1) * h) / buckets));
    for (let bc = 0; bc < buckets; bc++) {
      const c0 = Math.floor((bc * w) / buckets);
      const c1 = Math.max(c0 + 1, Math.floor(((bc + 1) * w) / buckets));
      let hasGrass = false;
      for (let r = r0; r < r1 && !hasGrass; r++) {
        for (let c = c0; c < c1; c++) {
          if (world.grid[r * w + c] === SEM_TALL_GRASS) {
            hasGrass = true;
            break;
          }
        }
      }
      if (hasGrass) {
        grassCells.push({ x: bc * cellW, y: br * cellH, w: cellW + 0.3, h: cellH + 0.3 });
      }
    }
  }

  return {
    gyms,
    centres,
    grassCells,
    player: {
      x: toX(input.playerCol),
      y: toY(input.playerRow),
      facingDeg: facingToArrowDeg(input.playerFacing),
    },
  };
}

/**
 * Marks a clean resync request without deleting auth, saved progress, or pending gym results,
 * disconnects any stuck socket, and reloads the app.
 */
export function triggerGameStuckReset(
  storage: { setItem(key: string, value: string): void },
  reloadFn: () => void,
  disconnectFn?: () => void
): void {
  try {
    storage.setItem(RESYNC_FLAG_KEY, '1');
  } catch {
    // Ignore storage quota issues before reload
  }
  try {
    disconnectFn?.();
  } catch {
    // Ignore socket close issues before reload
  }
  reloadFn();
}
