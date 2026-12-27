/** Static data shapes converted from pokefirered/ (see /data/firered_db.json v2). */

export type StatusCondition = 'ok' | 'psn' | 'par' | 'slp' | 'frz' | 'brn' | 'fnt';

export interface PokedexMeta {
  dexId: number;
  category: string;
  height: number;
  weight: number;
  description: string;
}

export interface AbilityRecord {
  id: number;
  slug: string;
  name: string;
  description: string;
}

export interface SpeciesRecord {
  id: number;
  slug: string;
  name: string;
  /** [hp, atk, def, spd, spatk, spdef] */
  baseStats: [number, number, number, number, number, number];
  /** [hp, atk, def, spd, spatk, spdef] EV yield on defeat */
  evYield?: [number, number, number, number, number, number];
  /** [type1, type2] indices into db.types */
  types: [number, number];
  catchRate: number;
  expYield: number;
  genderRatio: number;
  growthRate: number;
  abilities: [number, number];
  noFlip?: boolean;
  /** [[level, moveId], ...] */
  learnset: Array<[number, number]>;
  tmhm?: number[];
  /** Move IDs available from FireRed's tutor NPCs. */
  tutor?: number[];
  /** [[method, param, targetSlug], ...] */
  evolutions: Array<[string, number | string, string]>;
  elevation: number;
  frontSize?: [number, number];
  backSize?: [number, number];
  frontYOffset: number;
  backYOffset: number;
  iconPalIdx?: number;
  cry?: string | null;
  pokedex?: PokedexMeta | null;
}

export type MoveFlag = 'contact' | 'protect' | 'magic_coat' | 'snatch' | 'mirror_move' | 'kings_rock';

export interface MoveRecord {
  id: number;
  slug: string;
  name: string;
  effect: number;
  effectName: string;
  power: number;
  type: number;
  accuracy: number;
  pp: number;
  secondaryEffectChance: number;
  priority: number;
  target?: string;
  flags?: MoveFlag[];
  description?: string;
}

export interface ItemRecord {
  id: number;
  slug: string;
  name: string;
  price: number;
  pocket: string;
  description: string;
  healHp: number | 'full' | 'half';
  revive: boolean;
  cureStatus: string[];
  cureConfusion?: boolean;
  cureInfatuation?: boolean;
  sacredAsh: boolean;
  levelUp: boolean;
  evoStone: boolean;
  ppHeal?: number | 'full';
  ppHealAll?: boolean;
  ppUp?: number;
  evStat?: number | null;
  evAmount?: number;
  battleBoost?: 'atk' | 'def' | 'spd' | 'spatk' | 'acc' | 'crit' | 'mist' | null;
  holdEffect?: string;
  holdEffectParam?: number;
  repelSteps?: number;
  tmMoveId?: number | null;
  battleUsage?: number;
  ballMultiplier: number;
  hasIcon: boolean;
}

export interface WildSlot {
  species: string;
  minLevel: number;
  maxLevel: number;
  weight: number;
}

export interface WildZoneRecord {
  mapId: string;
  name: string;
  encounterRate: number;
  slots: WildSlot[];
  waterRate?: number;
  waterSlots?: WildSlot[];
  rockSmashRate?: number;
  rockSmashSlots?: WildSlot[];
  fishingRate?: number;
  fishingSlots?: WildSlot[];
}

export interface ParticleMeta {
  w: number;
  h: number;
  frameW: number;
  frameH: number;
  frames: number;
}

export type MoveAnimArchetype =
  | 'lunge'
  | 'slash'
  | 'bite'
  | 'beam'
  | 'projectile'
  | 'wave'
  | 'pillar'
  | 'orbit'
  | 'drain'
  | 'screen'
  | 'impact';

export interface AnimSpriteFrame {
  tile: number;
  dur: number;
  hFlip?: boolean;
  vFlip?: boolean;
}

export interface AnimSpriteTemplate {
  tag: string | null;
  fw: number;
  fh: number;
  cb: string;
  anims: Array<{ frames: AnimSpriteFrame[]; loop: boolean }>;
}

export interface CompiledAnimStep {
  f: number;
  op:
    | 'sprite'
    | 'bg'
    | 'restoreBg'
    | 'slideBg'
    | 'invert'
    | 'blend'
    | 'shakeMon'
    | 'scaleMon'
    | 'swayMon'
    | 'lunge'
    | 'dip'
    | 'slideMon'
    | 'shakeBg'
    | 'se'
    | 'task';
  t?: string;
  who?: 'attacker' | 'target';
  args?: Array<number | string>;
  bg?: string;
  dx?: number;
  dy?: number;
  dur?: number;
  col?: string;
  scope?: 'bg' | 'attacker' | 'target' | 'all';
  se?: string;
  pan?: 'attacker' | 'target' | 'center';
  name?: string;
}

export interface CompiledBattleAnim {
  tags: string[];
  bgTint?: string | null;
  durationFrames: number;
  steps: CompiledAnimStep[];
}

export interface MoveAnimHint {
  tags: string[];
  monMove: 'lunge' | 'dip' | 'sway' | 'shake' | 'scale' | null;
  targetSide: boolean;
  se: string | null;
  seList?: string[];
  archetype?: MoveAnimArchetype;
  bgTint?: string | null;
  durationFrames?: number;
  steps?: CompiledAnimStep[];
}

export interface TrainerMonSpec {
  species: string;
  level: number;
  iv: number;
  heldItem: string | null;
  moves: number[];
}

export interface TrainerRecord {
  id?: number;
  slug: string;
  name: string;
  class: string;
  pic: string;
  doubleBattle: boolean;
  items: string[];
  aiFlags?: string[];
  moneyRate?: number;
  party: TrainerMonSpec[];
}

export interface FireRedDatabase {
  version: number;
  source: string;
  types: string[];
  /** [atkType, defType, multiplierTenths] */
  typeChart: Array<[number, number, number]>;
  natures: Array<{ name: string; mods: [number, number, number, number, number] }>;
  statStageRatios: Array<[number, number]>;
  experienceTables: number[][];
  ballCatchBonuses: Record<string, number>;
  balls?: Record<string, { frames: number; frameW: number; frameH: number; sheet: string }>;
  trainerGfx?: { frontCount: number; back: Record<string, { frames: number; frameW: number; frameH: number; throwSeq: number[][] }> };
  trainers?: Record<string, TrainerRecord>;
  animBgs?: string[];
  particles?: Record<string, ParticleMeta>;
  spriteTemplates?: Record<string, AnimSpriteTemplate>;
  moveAnims?: Record<string, MoveAnimHint>;
  statusAnims?: Record<string, CompiledBattleAnim>;
  generalAnims?: Record<string, CompiledBattleAnim>;
  terrains?: string[];
  species: Record<string, SpeciesRecord>;
  abilities?: Record<string, AbilityRecord>;
  moves: Record<string, MoveRecord>;
  items: Record<string, ItemRecord>;
  wildZones: WildZoneRecord[];
}

export interface MonMoveSlot {
  moveId: number;
  slug: string;
  name: string;
  type: number;
  typeName: string;
  power: number;
  accuracy: number;
  pp: number;
  maxPp: number;
  priority: number;
  effectName: string;
  secondaryEffectChance: number;
  flags?: MoveFlag[];
  target?: string;
}

export interface MonInstance {
  species: string;
  name: string;
  types: [number, number];
  level: number;
  exp: number;
  nature: number;
  ability: number;
  ivs: [number, number, number, number, number, number];
  evs: [number, number, number, number, number, number];
  hp: number;
  maxHp: number;
  atk: number;
  def: number;
  spd: number;
  spAtk: number;
  spDef: number;
  gender: 'M' | 'F' | '-';
  status: StatusCondition;
  sleepTurns: number;
  toxicCounter?: number;
  friendship?: number;
  ppBonuses?: [number, number, number, number];
  caughtBall?: string;
  metLocation?: string;
  metLevel?: number;
  isShiny: boolean;
  heldItem: string | null;
  moves: MonMoveSlot[];
  /** Battle-only stat stages: [hp(unused), atk, def, spd, spatk, spdef], default 6 */
  statStages: [number, number, number, number, number, number];
}

export interface DamageResult {
  damage: number;
  recoilDamage: number;
  healDamage: number;
  hitCount: number;
  missed: boolean;
  isCrit: boolean;
  effectiveness: number;
  stab: boolean;
  statusApplied: StatusCondition | null;
  statChangeNote: string | null;
  blockedNote: string | null;
}

export interface CatchAttemptResult {
  caught: boolean;
  shakes: number;
}

/** Gen-3 type IDs used by the battle scripts (indexes into db.types). */
export const TYPE = {
  NORMAL: 0,
  FIGHTING: 1,
  FLYING: 2,
  POISON: 3,
  GROUND: 4,
  ROCK: 5,
  BUG: 6,
  GHOST: 7,
  STEEL: 8,
  MYSTERY: 9,
  FIRE: 10,
  WATER: 11,
  GRASS: 12,
  ELECTRIC: 13,
  PSYCHIC: 14,
  ICE: 15,
  DRAGON: 16,
  DARK: 17,
  FORESIGHT: 254,
} as const;

/** Gen-3 ability IDs referenced by the damage/catch calculators. */
export const ABILITY = {
  WONDER_GUARD: 25,
  LEVITATE: 26,
  HUGE_POWER: 37,
  THICK_FAT: 47,
  OVERGROW: 65,
  BLAZE: 66,
  TORRENT: 67,
  SWARM: 68,
  PURE_POWER: 74,
} as const;

/** Static zones considered by the overworld wild-encounter picker. */
export const WILD_ENCOUNTER_ZONES = ['MAP_ROUTE1', 'MAP_ROUTE2', 'MAP_VIRIDIAN_FOREST', 'MAP_ROUTE22'] as const;
