import type { MonInstance } from '../data/fireredTypes.ts';
import type { TrainerProfile } from '../trainerProfile.ts';
import type { BadgeInfo, BagInventory, BattleState, GameState } from './gameState.ts';

export const GAME_SAVE_VERSION = 1;

export interface GameSaveEnvelope {
  version: number;
  state: GameState;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isNonNegInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0;
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function isStatus(v: unknown): boolean {
  return v === 'ok' || v === 'psn' || v === 'par' || v === 'slp' || v === 'frz' || v === 'brn' || v === 'fnt';
}

function isMon(v: unknown): v is MonInstance {
  if (!isRecord(v)) return false;
  return (
    typeof v.species === 'string' &&
    typeof v.name === 'string' &&
    Array.isArray(v.types) && v.types.length === 2 && v.types.every(isNonNegInt) &&
    isNonNegInt(v.level) && v.level >= 1 && v.level <= 100 &&
    isNonNegInt(v.exp) &&
    isNonNegInt(v.nature) && isNonNegInt(v.ability) &&
    Array.isArray(v.ivs) && v.ivs.length === 6 && v.ivs.every(isNonNegInt) &&
    Array.isArray(v.evs) && v.evs.length === 6 && v.evs.every(isNonNegInt) &&
    isFiniteNumber(v.hp) && v.hp >= 0 &&
    isFiniteNumber(v.maxHp) && v.maxHp > 0 &&
    typeof v.hp === 'number' && v.hp <= v.maxHp &&
    isFiniteNumber(v.atk) && isFiniteNumber(v.def) && isFiniteNumber(v.spd) &&
    isFiniteNumber(v.spAtk) && isFiniteNumber(v.spDef) &&
    (v.gender === 'M' || v.gender === 'F' || v.gender === '-') &&
    isStatus(v.status) &&
    isNonNegInt(v.sleepTurns) &&
    typeof v.isShiny === 'boolean' &&
    (v.heldItem === null || typeof v.heldItem === 'string') &&
    Array.isArray(v.moves) && v.moves.length <= 4 && v.moves.every((m) => isRecord(m) && isNonNegInt(m.moveId) && typeof m.name === 'string') &&
    Array.isArray(v.statStages) && v.statStages.length === 6 && v.statStages.every(isNonNegInt)
  );
}

function isBag(v: unknown): v is BagInventory {
  if (!isRecord(v)) return false;
  const checkPocket = (pocket: unknown, requiredKeys: string[]): boolean =>
    isRecord(pocket) &&
    requiredKeys.every((k) => isNonNegInt(pocket[k])) &&
    Object.values(pocket).every(isNonNegInt);
  return (
    checkPocket(v.capsules, ['poke_ball', 'great_ball', 'ultra_ball', 'master_ball']) &&
    checkPocket(v.items, ['potion', 'soda_pop', 'full_restore', 'revive']) &&
    Array.isArray(v.keyItems) && v.keyItems.every((k) => typeof k === 'string')
  );
}

function isBadges(v: unknown): v is BadgeInfo[] {
  return (
    Array.isArray(v) &&
    v.every((b) => isRecord(b) && typeof b.id === 'string' && typeof b.name === 'string' &&
      typeof b.zone === 'string' && typeof b.earned === 'boolean')
  );
}

function isBattle(v: unknown): v is BattleState {
  if (!isRecord(v)) return false;
  return (
    isMon(v.enemy) &&
    (v.mode === 'root' || v.mode === 'fight' || v.mode === 'busy') &&
    typeof v.message === 'string' &&
    isNonNegInt(v.turn) && v.turn >= 1
  );
}

function isProfile(v: unknown): v is TrainerProfile {
  return (
    isRecord(v) &&
    typeof v.name === 'string' &&
    typeof v.title === 'string' &&
    typeof v.trainerIdNo === 'string' &&
    typeof v.archetype === 'string' &&
    isRecord(v.ramps)
  );
}

/** Serialize gameplay state with a version envelope; no browser storage access. */
export function serializeGameState(state: GameState): string {
  const envelope: GameSaveEnvelope = { version: GAME_SAVE_VERSION, state };
  return JSON.stringify(envelope);
}

/** Validate untrusted save data; returns null for malformed or incompatible payloads. */
export function parseGameState(raw: string | null | undefined): GameState | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed) || parsed.version !== GAME_SAVE_VERSION || !isRecord(parsed.state)) return null;
    const s = parsed.state;
    if (
      !Array.isArray(s.party) || s.party.length < 1 || s.party.length > 6 || !s.party.every(isMon) ||
      !isBag(s.bag) ||
      !isBadges(s.badges) ||
      !isNonNegInt(s.stepsWalked) ||
      !isNonNegInt(s.creaturesCaught) ||
      !isProfile(s.trainerProfile) ||
      (s.battle !== null && !isBattle(s.battle))
    ) {
      return null;
    }
    return s as unknown as GameState;
  } catch {
    return null;
  }
}
