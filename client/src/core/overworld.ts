import { ABILITY } from '../data/fireredConstants.ts';
import type { MonInstance } from '../data/fireredTypes.ts';
import {
  SEM_OPEN_GROUND,
  SEM_ROAD_MAIN,
  SEM_ROAD_PATH,
  SEM_ROAD_RESIDENTIAL,
  SEM_TALL_GRASS,
  type Direction,
  type SignSpec,
  type WorldData,
} from '../types.ts';
import type { Rng } from './rng.ts';

export const SEM_LABELS: Record<number, string> = {
  [SEM_OPEN_GROUND]: 'Open Grass',
  [SEM_TALL_GRASS]: 'Tall Grass Park',
  [SEM_ROAD_RESIDENTIAL]: 'Residential Street',
  [SEM_ROAD_MAIN]: 'Arterial Road',
  [SEM_ROAD_PATH]: 'Footpath',
};

export const DIR_ANGLE: Record<Direction, number> = { up: 0, right: 90, down: 180, left: 270 };
export const DIR_SHORT: Record<Direction, string> = { up: 'N', right: 'E', down: 'S', left: 'W' };

const SCREEN_DIRECTIONS = ['up', 'right', 'down', 'left'] as const;
const SCREEN_OFFSET: Record<Direction, number> = { up: 0, right: 90, down: 180, left: 270 };

/** Port of main.ts screenDirToGridDir (camera-yaw quadrant rotation). */
export function screenDirToGridDir(screenDir: Direction, yawRad: number): Direction {
  const camHeadingDeg = ((-yawRad * 180) / Math.PI) % 360;
  const worldDeg = (((camHeadingDeg + SCREEN_OFFSET[screenDir]) % 360) + 360) % 360;
  const quad = Math.round(worldDeg / 90) % 4;
  return SCREEN_DIRECTIONS[quad];
}

export function tileKey(row: number, col: number): string {
  return `${row},${col}`;
}

/** Door interaction happens on the tile below the building's doorRow. */
export function doorKey(doorRow: number, doorCol: number): string {
  return tileKey(doorRow + 1, doorCol);
}

/** Fixed adjacency order: up, down, left, right. */
export function adjacentTiles(row: number, col: number): Array<[number, number]> {
  return [
    [row - 1, col],
    [row + 1, col],
    [row, col - 1],
    [row, col + 1],
  ];
}

export function findAdjacentSign(row: number, col: number, signAt: Map<string, SignSpec>): SignSpec | null {
  for (const [sr, sc] of adjacentTiles(row, col)) {
    const hit = signAt.get(tileKey(sr, sc));
    if (hit) return hit;
  }
  return null;
}

/** Every 5th finished step while on tall grass triggers an encounter (counter persists across exits). */
export class TallGrassEncounterCounter {
  private steps = 0;

  public recordStep(sem: number): boolean {
    if (sem !== SEM_TALL_GRASS) return false;
    this.steps += 1;
    return this.steps % 5 === 0;
  }

  public reset(): void {
    this.steps = 0;
  }
}

/**
 * Port of pokefirered wild_encounter.c cooldown & rate test:
 * Supports encounter rate buffer, Cleanse Tag (2/3x), Stench (0.5x), Illuminate (2x),
 * and Repel level check against first non-fainted party Pokémon.
 */
function minEncounterSteps(baseRate: number, lead?: MonInstance): number {
  let minSteps = baseRate >= 80 ? 0 : baseRate < 10 ? 8 : 8 - Math.floor(baseRate / 10);
  if (lead?.heldItem === 'cleanse_tag') {
    minSteps += Math.floor(minSteps / 3);
  }
  if (lead?.ability === ABILITY.ABILITY_STENCH) {
    minSteps *= 2;
  } else if (lead?.ability === ABILITY.ABILITY_ILLUMINATE) {
    minSteps = Math.floor(minSteps / 2);
  }
  return minSteps;
}

export class WildEncounterRateTracker {
  private stepsSinceLast = 0;
  private rateBuff = 0;
  private immunitySteps = 0;

  public reset(): void {
    this.stepsSinceLast = 0;
    this.rateBuff = 0;
    this.immunitySteps = 0;
  }

  /** Port of pokefirered RestartWildEncounterImmunitySteps(): full immunity after a battle. */
  public applyBattleImmunity(baseRate = 20, lead?: MonInstance): void {
    this.stepsSinceLast = 0;
    this.rateBuff = 0;
    this.immunitySteps = minEncounterSteps(baseRate, lead);
  }

  public shouldTrigger(
    baseRate: number,
    lead: MonInstance | undefined,
    repelActive: boolean,
    rng: Rng,
    enteringGrass = false
  ): boolean {
    if (this.immunitySteps > 0) {
      this.immunitySteps -= 1;
      return false;
    }

    let minSteps = minEncounterSteps(baseRate, lead);
    let cooldownEnc = 5;

    if (lead?.heldItem === 'cleanse_tag') {
      cooldownEnc -= Math.floor(cooldownEnc / 3);
    }
    if (lead?.ability === ABILITY.ABILITY_STENCH) {
      cooldownEnc = Math.max(1, Math.floor(cooldownEnc / 2));
    } else if (lead?.ability === ABILITY.ABILITY_ILLUMINATE) {
      cooldownEnc *= 2;
    }

    if (this.stepsSinceLast < minSteps) {
      this.stepsSinceLast += 1;
      if (Math.floor(rng.next() * 100) >= cooldownEnc) {
        return false;
      }
    }

    // Port of pokefirered DoGlobalWildEncounterDiceRoll(): 60% gate when stepping
    // from a different metatile behavior (e.g. road -> tall grass).
    if (enteringGrass && Math.floor(rng.next() * 100) >= 60) {
      return false;
    }

    let rate = baseRate * 16 + Math.floor((this.rateBuff * 16) / 200);
    if (lead?.heldItem === 'cleanse_tag') rate = Math.floor((rate * 2) / 3);
    if (lead?.ability === ABILITY.ABILITY_STENCH) rate = Math.floor(rate / 2);
    else if (lead?.ability === ABILITY.ABILITY_ILLUMINATE) rate *= 2;
    rate = Math.min(1600, rate);

    const hit = Math.floor(rng.next() * 1600) < rate;
    if (hit) {
      this.stepsSinceLast = 0;
      this.rateBuff = 0;
      return true;
    }
    if (!repelActive) {
      this.rateBuff += baseRate;
    }
    return false;
  }
}

export function isWildAllowedByRepel(party: MonInstance[], wildLevel: number, repelSteps: number): boolean {
  if (repelSteps <= 0) return true;
  const firstAlive = party.find((m) => m.hp > 0);
  if (!firstAlive) return true;
  return wildLevel >= firstAlive.level;
}

const WHITEOUT_MONEY_MULTIPLIERS = [2, 4, 6, 9, 12, 16, 20, 25, 30] as const;

/** Port of ComputeWhiteOutMoneyLoss (pokefirered/src/overworld.c:260-269). */
export function computeWhiteoutMoneyLoss(party: MonInstance[], badgesEarned: number, currentMoney: number): number {
  const highestLevel = party.reduce((max, m) => Math.max(max, m.level), 1);
  const clampedBadges = Math.max(0, Math.min(8, badgesEarned));
  const loss = highestLevel * 4 * WHITEOUT_MONEY_MULTIPLIERS[clampedBadges];
  return Math.min(Math.max(0, currentMoney), loss);
}

/** Port of UpdatePoisonStepCounter / DoPoisonFieldEffect (every 5 steps, 1 HP damage). */
export function tickOverworldPoisonStep(
  party: MonInstance[],
  poisonStepCounter: number
): { nextCounter: number; faintedNames: string[]; damagedNames: string[] } {
  const nextCounter = (poisonStepCounter + 1) % 5;
  const faintedNames: string[] = [];
  const damagedNames: string[] = [];
  if (nextCounter !== 0) {
    return { nextCounter, faintedNames, damagedNames };
  }
  for (const m of party) {
    if (m.hp > 0 && m.status === 'psn') {
      m.hp = Math.max(0, m.hp - 1);
      damagedNames.push(m.name);
      if (m.hp === 0) {
        m.status = 'fnt';
        faintedNames.push(m.name);
      }
    }
  }
  return { nextCounter, faintedNames, damagedNames };
}

export function findWalkablePath(
  startR: number,
  startC: number,
  goalR: number,
  goalC: number,
  world: WorldData,
  maxNodes = 4000
): Direction[] {
  if (goalR < 0 || goalR >= world.height || goalC < 0 || goalC >= world.width) return [];
  if (world.collision[goalR * world.width + goalC] !== 0) return [];
  if (startR === goalR && startC === goalC) return [];

  const total = world.width * world.height;
  const parent = new Int32Array(total).fill(-1);
  const moveDir = new Int8Array(total).fill(-1);
  const startIdx = startR * world.width + startC;
  const goalIdx = goalR * world.width + goalC;
  parent[startIdx] = startIdx;

  const queue: number[] = [startIdx];
  const dirs: Array<[number, number, number]> = [
    [1, 0, 0], // down
    [-1, 0, 1], // up
    [0, -1, 2], // left
    [0, 1, 3], // right
  ];
  const names: Direction[] = ['down', 'up', 'left', 'right'];

  let head = 0;
  let found = false;
  while (head < queue.length && head < maxNodes) {
    const cur = queue[head++];
    if (cur === goalIdx) {
      found = true;
      break;
    }
    const r = Math.floor(cur / world.width);
    const c = cur % world.width;
    for (const [dr, dc, dId] of dirs) {
      const nr = r + dr;
      const nc = c + dc;
      if (nr < 0 || nr >= world.height || nc < 0 || nc >= world.width) continue;
      const nIdx = nr * world.width + nc;
      if (parent[nIdx] !== -1 || world.collision[nIdx] !== 0) continue;
      parent[nIdx] = cur;
      moveDir[nIdx] = dId;
      queue.push(nIdx);
    }
  }

  if (!found) return [];
  const path: Direction[] = [];
  let trace = goalIdx;
  while (trace !== startIdx) {
    path.push(names[moveDir[trace]]);
    trace = parent[trace];
  }
  path.reverse();
  return path;
}

export function findNearestWalkable(targetR: number, targetC: number, world: WorldData): [number, number] {
  const cr = Math.max(0, Math.min(world.height - 1, Math.round(targetR)));
  const cc = Math.max(0, Math.min(world.width - 1, Math.round(targetC)));
  if (world.collision[cr * world.width + cc] === 0) return [cr, cc];
  for (let rad = 1; rad <= 12; rad++) {
    for (let dr = -rad; dr <= rad; dr++) {
      for (let dc = -rad; dc <= rad; dc++) {
        const nr = cr + dr;
        const nc = cc + dc;
        if (nr >= 0 && nr < world.height && nc >= 0 && nc < world.width) {
          if (world.collision[nr * world.width + nc] === 0) return [nr, nc];
        }
      }
    }
  }
  return world.playerStart;
}
