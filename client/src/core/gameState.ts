import type { FireRedDatabase, MonInstance } from '../data/fireredTypes.ts';
import type { TrainerProfile } from '../trainerProfile.ts';
import type { BattleFieldState } from './battleField.ts';
import { defaultStatStages } from './stats.ts';
import { createMon } from './monster.ts';
import type { Rng } from './rng.ts';

export interface BagInventory {
  capsules: {
    poke_ball: number;
    great_ball: number;
    ultra_ball: number;
    master_ball: number;
    [slug: string]: number;
  };
  items: {
    potion: number;
    soda_pop: number;
    full_restore: number;
    revive: number;
    [slug: string]: number;
  };
  keyItems: string[];
  tms?: Record<string, number>;
}

export interface BadgeInfo {
  id: string;
  name: string;
  zone: string;
  earned: boolean;
}

export interface BattleState {
  enemy: MonInstance;
  mode: 'root' | 'fight' | 'busy';
  message: string;
  turn: number;
  isTrainer?: boolean;
  trainerSlug?: string;
  trainerName?: string;
  trainerClass?: string;
  trainerPic?: string;
  trainerMoneyRate?: number;
  enemyParty?: MonInstance[];
  enemyActiveIdx?: number;
  trainerItemsRemaining?: string[];
  field?: BattleFieldState;
}

/** Single source of truth for gameplay state; no DOM, Canvas, or storage access. */
export interface GameState {
  party: MonInstance[];
  bag: BagInventory;
  badges: BadgeInfo[];
  stepsWalked: number;
  creaturesCaught: number;
  trainerProfile: TrainerProfile;
  battle: BattleState | null;
  money?: number;
  repelSteps?: number;
  poisonStepCounter?: number;
  pcBox?: MonInstance[];
  pokedexCaught?: string[];
  defeatedTrainers?: string[];
}

export function createDefaultBag(): BagInventory {
  return {
    capsules: { poke_ball: 8, great_ball: 3, ultra_ball: 1, master_ball: 1 },
    items: { potion: 5, soda_pop: 2, full_restore: 1, revive: 2 },
    keyItems: ['town_map', 'bicycle', 'fame_checker'],
    tms: {},
  };
}

export function createDefaultBadges(): BadgeInfo[] {
  return [
    { id: 'flame', name: 'Flame Crest', zone: 'Main Gate', earned: true },
    { id: 'tide', name: 'Tide Drop', zone: 'Fountain Lawn', earned: true },
    { id: 'leaf', name: 'Leaf Star', zone: 'Botanical Park', earned: false },
    { id: 'spark', name: 'Spark Burst', zone: 'Tech Block', earned: false },
    { id: 'stone', name: 'Stone Shield', zone: 'Hostel Quad', earned: false },
    { id: 'gale', name: 'Gale Prism', zone: 'Sports Ground', earned: false },
    { id: 'frost', name: 'Frost Core', zone: 'Library Wing', earned: false },
    { id: 'crown', name: 'Apex Crest', zone: 'Auditorium', earned: false },
  ];
}

export function createInitialGameState(profile: TrainerProfile, db: FireRedDatabase, rng: Rng): GameState {
  const starter1 = createMon(db, 'charmander', 8, undefined, rng);
  const starter2 = createMon(db, 'pikachu', 6, undefined, rng);
  const starter3 = createMon(db, 'squirtle', 5, undefined, rng);
  starter3.status = 'psn';
  return {
    party: [starter1, starter2, starter3],
    bag: createDefaultBag(),
    badges: createDefaultBadges(),
    stepsWalked: 0,
    creaturesCaught: 3,
    trainerProfile: structuredClone(profile),
    battle: null,
    money: 3000,
    repelSteps: 0,
    poisonStepCounter: 0,
    pcBox: [],
    pokedexCaught: ['charmander', 'pikachu', 'squirtle'],
    defeatedTrainers: [],
  };
}

export function resetStatStages(party: MonInstance[]): void {
  for (const m of party) {
    m.statStages = defaultStatStages();
  }
}

export function healTeam(party: MonInstance[], resetPp: boolean): void {
  for (const m of party) {
    m.hp = m.maxHp;
    m.status = 'ok';
    m.sleepTurns = 0;
    m.toxicCounter = 0;
    if (resetPp) {
      for (const mv of m.moves) mv.pp = mv.maxPp;
    }
  }
}
