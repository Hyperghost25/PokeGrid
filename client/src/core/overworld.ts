import { ABILITY } from '../data/fireredConstants.ts';
import type { MonInstance } from '../data/fireredTypes.ts';
import {
  SEM_OPEN_GROUND,
  SEM_ROAD_MAIN,
  SEM_ROAD_PATH,
  SEM_ROAD_RESIDENTIAL,
  SEM_TALL_GRASS,
  type Direction,
  type NpcSpec,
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
  const maxRad = Math.max(world.width, world.height);
  for (let rad = 1; rad <= maxRad; rad++) {
    for (let dr = -rad; dr <= rad; dr++) {
      for (let dc = -rad; dc <= rad; dc++) {
        if (Math.max(Math.abs(dr), Math.abs(dc)) !== rad) continue;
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

export interface PathPoint {
  row: number;
  col: number;
}

/**
 * A* pathfinding on the tile grid. Returns the tile sequence from start
 * (exclusive) to goal (inclusive), or [] when unreachable/invalid.
 */
export function findAStarPath(
  startR: number,
  startC: number,
  goalR: number,
  goalC: number,
  world: WorldData
): PathPoint[] {
  if (goalR < 0 || goalR >= world.height || goalC < 0 || goalC >= world.width) return [];
  if (startR < 0 || startR >= world.height || startC < 0 || startC >= world.width) return [];
  if (world.collision[goalR * world.width + goalC] !== 0) return [];
  if (startR === goalR && startC === goalC) return [];

  const total = world.width * world.height;
  const startIdx = startR * world.width + startC;
  const goalIdx = goalR * world.width + goalC;
  const gScore = new Float64Array(total);
  gScore.fill(Infinity);
  const cameFrom = new Int32Array(total);
  cameFrom.fill(-1);
  const closed = new Uint8Array(total);

  interface HeapNode {
    idx: number;
    f: number;
  }
  const heap: HeapNode[] = [];
  const push = (node: HeapNode) => {
    heap.push(node);
    let i = heap.length - 1;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (heap[parent].f <= heap[i].f) break;
      [heap[parent], heap[i]] = [heap[i], heap[parent]];
      i = parent;
    }
  };
  const pop = (): HeapNode | undefined => {
    if (heap.length === 0) return undefined;
    const top = heap[0];
    const last = heap.pop()!;
    if (heap.length > 0) {
      heap[0] = last;
      let i = 0;
      for (;;) {
        const l = i * 2 + 1;
        const r = l + 1;
        let smallest = i;
        if (l < heap.length && heap[l].f < heap[smallest].f) smallest = l;
        if (r < heap.length && heap[r].f < heap[smallest].f) smallest = r;
        if (smallest === i) break;
        [heap[smallest], heap[i]] = [heap[i], heap[smallest]];
        i = smallest;
      }
    }
    return top;
  };

  const heuristic = (idx: number): number => {
    const r = Math.floor(idx / world.width);
    const c = idx % world.width;
    return Math.abs(r - goalR) + Math.abs(c - goalC);
  };

  const dirs: Array<[number, number]> = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ];

  gScore[startIdx] = 0;
  push({ idx: startIdx, f: heuristic(startIdx) });

  while (heap.length > 0) {
    const current = pop()!;
    if (closed[current.idx]) continue;
    if (current.idx === goalIdx) break;
    closed[current.idx] = 1;
    const cr = Math.floor(current.idx / world.width);
    const cc = current.idx % world.width;
    for (const [dr, dc] of dirs) {
      const nr = cr + dr;
      const nc = cc + dc;
      if (nr < 0 || nr >= world.height || nc < 0 || nc >= world.width) continue;
      const nIdx = nr * world.width + nc;
      if (closed[nIdx] || world.collision[nIdx] !== 0) continue;
      const tentative = gScore[current.idx] + 1;
      if (tentative < gScore[nIdx]) {
        gScore[nIdx] = tentative;
        cameFrom[nIdx] = current.idx;
        push({ idx: nIdx, f: tentative + heuristic(nIdx) });
      }
    }
  }

  if (cameFrom[goalIdx] === -1) return [];
  const path: PathPoint[] = [];
  let trace = goalIdx;
  while (trace !== startIdx) {
    path.push({ row: Math.floor(trace / world.width), col: trace % world.width });
    trace = cameFrom[trace];
    if (trace === -1) return [];
  }
  path.reverse();
  return path;
}

export type GpsArrivalAction =
  | { kind: 'stay'; path: PathPoint[]; distTiles: number }
  | { kind: 'walk'; path: PathPoint[]; distTiles: number; row: number; col: number }
  | { kind: 'jump'; path: PathPoint[]; distTiles: number; row: number; col: number };

/** Decide whether a GPS arrival should stay, walk (A*), or fade+jump (>maxWalkTiles). */
export function getGpsArrivalAction(
  fromRow: number,
  fromCol: number,
  toRow: number,
  toCol: number,
  world: WorldData,
  maxWalkTiles = 15
): GpsArrivalAction {
  const distTiles = Math.hypot(toRow - fromRow, toCol - fromCol);
  if (Math.round(fromRow) === Math.round(toRow) && Math.round(fromCol) === Math.round(toCol)) {
    return { kind: 'stay', path: [], distTiles: 0 };
  }
  if (distTiles > maxWalkTiles) {
    return { kind: 'jump', path: [], distTiles, row: toRow, col: toCol };
  }
  return {
    kind: 'walk',
    path: findAStarPath(fromRow, fromCol, toRow, toCol, world),
    distTiles,
    row: toRow,
    col: toCol,
  };
}

export function findAdjacentNpc(row: number, col: number, npcAt: Map<string, NpcSpec>): NpcSpec | null {
  for (const [nr, nc] of adjacentTiles(row, col)) {
    const npc = npcAt.get(tileKey(nr, nc));
    if (npc) return npc;
  }
  return null;
}

const CAMPUS_NPC_ROSTER: Array<Omit<NpcSpec, 'row' | 'col'> & { dr: number; dc: number; preferGrass?: boolean }> = [
  {
    id: 'npc_prof_oak',
    name: 'Prof. Oak',
    sprite: 'prof_oak',
    role: 'guide',
    dialogue: 'Welcome to PokeGrid! Battle campus trainers to level up your party and challenge the Gym!',
    dr: -2,
    dc: 2,
  },
  {
    id: 'npc_bug_catcher_rick',
    name: 'Bug Catcher Rick',
    sprite: 'bug_catcher',
    role: 'trainer',
    trainerSlug: 'bug_catcher_rick',
    rewardMoney: 72,
    dialogue: 'Hey! My Bug Pokemon are itching for a real FireRed battle!',
    defeatedDialogue: 'Whoa, your team is tough! Battle me again anytime for more EXP!',
    dr: 2,
    dc: -3,
    preferGrass: true,
  },
  {
    id: 'npc_nurse_field',
    name: 'Field Nurse Joy',
    sprite: 'nurse',
    role: 'healer',
    dialogue: 'You look tired from training! Want me to restore your Pokemon to full HP and PP?',
    dr: -4,
    dc: -2,
  },
  {
    id: 'npc_bug_catcher_charlie',
    name: 'Bug Catcher Charlie',
    sprite: 'bug_catcher',
    role: 'trainer',
    trainerSlug: 'bug_catcher_charlie',
    rewardMoney: 84,
    dialogue: 'Our eyes met! That means a Pokemon battle!',
    defeatedDialogue: 'My bugs need more training... Want a rematch?',
    dr: 5,
    dc: 3,
    preferGrass: true,
  },
  {
    id: 'npc_lass_janice',
    name: 'Lass Janice',
    sprite: 'lass',
    role: 'trainer',
    trainerSlug: 'lass_janice',
    rewardMoney: 144,
    dialogue: 'Are you new on campus? Let us test your team!',
    defeatedDialogue: 'Nice strategy! I am ready for a rematch whenever you are.',
    dr: -6,
    dc: 5,
  },
  {
    id: 'npc_youngster_josh',
    name: 'Youngster Josh',
    sprite: 'youngster',
    role: 'trainer',
    trainerSlug: 'youngster_josh',
    rewardMoney: 160,
    dialogue: 'I like shorts! They are comfy and easy to wear! Battle me!',
    defeatedDialogue: 'You beat my Rattata! Rematch?',
    dr: 4,
    dc: -8,
  },
  {
    id: 'npc_hiker_marcos',
    name: 'Hiker Marcos',
    sprite: 'hiker',
    role: 'trainer',
    trainerSlug: 'hiker_marcos',
    rewardMoney: 360,
    dialogue: 'Hahaha! My Rock-types will test your mettle!',
    defeatedDialogue: 'Solid as a Geodude! Care for another round?',
    dr: -9,
    dc: -6,
  },
  {
    id: 'npc_camper_liam',
    name: 'Camper Liam',
    sprite: 'camper',
    role: 'trainer',
    trainerSlug: 'camper_liam',
    rewardMoney: 220,
    dialogue: 'Camping out on the lawn! Let us have a warm-up battle!',
    defeatedDialogue: 'Great match! Ready for a rematch?',
    dr: 9,
    dc: -4,
    preferGrass: true,
  },
  {
    id: 'npc_lass_miriam',
    name: 'Lass Miriam',
    sprite: 'lass',
    role: 'trainer',
    trainerSlug: 'lass_miriam',
    rewardMoney: 176,
    dialogue: 'My Oddish and Bellsprout love this campus sun! Battle us!',
    defeatedDialogue: 'Whoa, well played! Battle again?',
    dr: 8,
    dc: 9,
  },
  {
    id: 'npc_rocket_grunt',
    name: 'Team Rocket Grunt',
    sprite: 'rocket_m',
    role: 'trainer',
    trainerSlug: 'team_rocket_grunt_2',
    rewardMoney: 352,
    dialogue: 'Hey! Hand over your rare campus Pokemon—or battle me for them!',
    defeatedDialogue: 'Tch! Team Rocket will remember this! Rematch?',
    dr: -10,
    dc: 10,
  },
];

/** Deterministically place campus NPCs on walkable non-door tiles around playerStart. */
export function spawnCampusNpcs(world: WorldData): NpcSpec[] {
  if (world.npcs && world.npcs.length > 0) return world.npcs;

  const occupied = new Set<string>();
  occupied.add(tileKey(world.playerStart[0], world.playerStart[1]));
  for (const b of world.buildings) {
    occupied.add(tileKey(b.doorRow, b.doorCol));
    occupied.add(tileKey(b.doorRow + 1, b.doorCol));
  }
  for (const s of world.signs) {
    occupied.add(tileKey(s.row, s.col));
  }

  const isFreeWalkable = (r: number, c: number): boolean => {
    if (r < 1 || r >= world.height - 1 || c < 1 || c >= world.width - 1) return false;
    if (world.collision[r * world.width + c] !== 0) return false;
    return !occupied.has(tileKey(r, c));
  };

  const placed: NpcSpec[] = [];
  const [sr, sc] = world.playerStart;

  for (const spec of CAMPUS_NPC_ROSTER) {
    const targetR = Math.max(1, Math.min(world.height - 2, sr + spec.dr));
    const targetC = Math.max(1, Math.min(world.width - 2, sc + spec.dc));
    let chosen: [number, number] | null = null;

    if (isFreeWalkable(targetR, targetC)) {
      chosen = [targetR, targetC];
    } else {
      for (let rad = 1; rad <= 14 && !chosen; rad++) {
        for (let dr = -rad; dr <= rad && !chosen; dr++) {
          for (let dc = -rad; dc <= rad && !chosen; dc++) {
            const nr = targetR + dr;
            const nc = targetC + dc;
            if (!isFreeWalkable(nr, nc)) continue;
            if (spec.preferGrass && rad <= 4 && world.grid[nr * world.width + nc] !== SEM_TALL_GRASS) continue;
            chosen = [nr, nc];
          }
        }
      }
      if (!chosen) {
        for (let rad = 1; rad <= 16 && !chosen; rad++) {
          for (let dr = -rad; dr <= rad && !chosen; dr++) {
            for (let dc = -rad; dc <= rad && !chosen; dc++) {
              const nr = targetR + dr;
              const nc = targetC + dc;
              if (isFreeWalkable(nr, nc)) chosen = [nr, nc];
            }
          }
        }
      }
    }

    if (chosen) {
      occupied.add(tileKey(chosen[0], chosen[1]));
      const { dr: _dr, dc: _dc, preferGrass: _pg, ...npcData } = spec;
      placed.push({ ...npcData, row: chosen[0], col: chosen[1] });
    }
  }

  return placed;
}
