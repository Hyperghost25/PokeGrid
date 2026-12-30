import type { FireRedDatabase, MonInstance } from '../data/fireredTypes.ts';
import type { TrainerProfile } from '../trainerProfile.ts';
import type { BattleFieldState } from './battleField.ts';
import { defaultStatStages } from './stats.ts';
import { createMon } from './monster.ts';
import type { Rng } from './rng.ts';
import { EVENT_CONFIG } from './eventConfig.ts';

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

export function createDefaultBag(opts?: { startBalls?: number; startPotions?: number }): BagInventory {
  return {
    capsules: {
      poke_ball: opts?.startBalls ?? EVENT_CONFIG.startBalls,
      great_ball: 0,
      ultra_ball: 0,
      master_ball: 0,
    },
    items: {
      potion: opts?.startPotions ?? EVENT_CONFIG.startPotions,
      soda_pop: 0,
      full_restore: 0,
      revive: 2,
    },
    keyItems: ['town_map', 'bicycle', 'fame_checker'],
    tms: {},
  };
}

export function createDefaultBadges(): BadgeInfo[] {
  return [
    { id: 'flame', name: 'Flame Crest', zone: 'Main Gate', earned: false },
    { id: 'tide', name: 'Tide Drop', zone: 'Fountain Lawn', earned: false },
    { id: 'leaf', name: 'Leaf Star', zone: 'Botanical Park', earned: false },
    { id: 'spark', name: 'Spark Burst', zone: 'Tech Block', earned: false },
    { id: 'stone', name: 'Stone Shield', zone: 'Hostel Quad', earned: false },
    { id: 'gale', name: 'Gale Prism', zone: 'Sports Ground', earned: false },
    { id: 'frost', name: 'Frost Core', zone: 'Library Wing', earned: false },
    { id: 'crown', name: 'Apex Crest', zone: 'Auditorium', earned: false },
  ];
}

export function createInitialGameState(
  profile: TrainerProfile,
  db: FireRedDatabase,
  rng: Rng,
  opts?: { starterLevel?: number; startBalls?: number; startPotions?: number }
): GameState {
  const chosenSlug = db.species[profile.starterSpecies] ? profile.starterSpecies : 'charmander';
  const starter = createMon(db, chosenSlug, opts?.starterLevel ?? EVENT_CONFIG.starterLevel, undefined, rng);
  starter.status = 'ok';
  return {
    party: [starter],
    bag: createDefaultBag(opts),
    badges: createDefaultBadges(),
    stepsWalked: 0,
    creaturesCaught: 1,
    trainerProfile: structuredClone(profile),
    battle: null,
    repelSteps: 0,
    poisonStepCounter: 0,
    pcBox: [],
    pokedexCaught: [starter.species],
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
