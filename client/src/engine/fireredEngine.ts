/**
 * Compatibility facade over the pure FireRed simulation modules.
 *
 * All battle, stat, catch, and progression math lives in src/core/ with an
 * injectable Rng; static data in src/data/; DOM cry playback in src/audio/.
 * UI screens that still construct FireRedEngine keep working unchanged.
 */
import { CryPlayer } from '../audio/cryPlayer.ts';
import { calculateCatchAttempt, calculateMoveOutcome, applyEndOfTurnStatus } from '../core/battle.ts';
import { createMon, buildInitialMoveset, type CreateMonOptions } from '../core/monster.ts';
import {
  applyItemToMon,
  awardVictoryExp,
  buildTrainerParty,
  rollWildEncounter,
  type ExpAwardResult,
  type ItemEffectResult,
} from '../core/progression.ts';
import { mathRandomRng, type Rng } from '../core/rng.ts';
import {
  defaultStatStages,
  getExpForLevel,
  getExpProgressPct,
  getLevelFromExp,
  getTypeEffectiveness,
  isTypePhysical,
  recalculateStats,
  whoGoesFirst,
} from '../core/stats.ts';
import { GameDatabase, getSpriteUrl } from '../data/database.ts';
import type {
  CatchAttemptResult,
  DamageResult,
  FireRedDatabase,
  MonInstance,
  MonMoveSlot,
  MoveAnimHint,
  ParticleMeta,
  SpeciesRecord,
  StatusCondition,
  TrainerRecord,
} from '../data/fireredTypes.ts';

export * from '../data/fireredTypes.ts';

export interface EngineOptions {
  rng?: Rng;
}

export class FireRedEngine {
  public readonly db: FireRedDatabase;
  public readonly data: GameDatabase;
  /** Shared RNG instance; injected into the pure core by presentation stores. */
  public readonly rng: Rng;
  private readonly cryPlayer = new CryPlayer();

  constructor(db: FireRedDatabase, options?: EngineOptions | Rng) {
    this.db = db;
    this.data = new GameDatabase(db);
    // Accept either { rng } or a bare Rng for convenience in tests.
    this.rng = options && 'next' in options ? options : (options?.rng ?? mathRandomRng);
  }

  public getSpecies(slug: string): SpeciesRecord | undefined {
    return this.data.getSpecies(slug);
  }

  public getAllSpecies(): SpeciesRecord[] {
    return this.data.getAllSpecies();
  }

  public getTypeName(typeId: number): string {
    return this.data.getTypeName(typeId);
  }

  public getSpriteUrl(
    speciesSlug: string,
    kind: 'front' | 'back' | 'icon' | 'icon_sheet',
    isShiny = false
  ): string {
    return getSpriteUrl(speciesSlug, kind, isShiny);
  }

  public getMoveAnim(moveId: number): { hint: MoveAnimHint | null; particle: ParticleMeta | null } {
    return this.data.getMoveAnim(moveId);
  }

  public playCry(speciesSlug: string, volume = 0.38): void {
    this.cryPlayer.play(this.db, speciesSlug, volume);
  }

  public getExpForLevel(speciesSlug: string, level: number): number {
    return getExpForLevel(this.db, speciesSlug, level);
  }

  public getLevelFromExp(speciesSlug: string, exp: number): number {
    return getLevelFromExp(this.db, speciesSlug, exp);
  }

  public getExpProgressPct(mon: MonInstance): number {
    return getExpProgressPct(this.db, mon);
  }

  public recalculateStats(mon: MonInstance, preserveHpDelta = true): void {
    recalculateStats(this.db, mon, preserveHpDelta);
  }

  public buildInitialMoveset(speciesSlug: string, level: number): MonMoveSlot[] {
    return buildInitialMoveset(this.db, speciesSlug, level);
  }

  public createMon(speciesSlug: string, level: number, opts?: CreateMonOptions): MonInstance {
    return createMon(this.db, speciesSlug, level, opts, this.rng);
  }

  public whoGoesFirst(a: MonInstance, moveA: MonMoveSlot, b: MonInstance, moveB: MonMoveSlot): boolean {
    return whoGoesFirst(this.db, a, moveA, b, moveB, this.rng);
  }

  public getTypeEffectiveness(moveType: number, defTypes: [number, number], defAbility = 0): number {
    return getTypeEffectiveness(this.db.typeChart, moveType, defTypes, defAbility);
  }

  public calculateMoveOutcome(attacker: MonInstance, defender: MonInstance, move: MonMoveSlot): DamageResult {
    return calculateMoveOutcome(this.db, attacker, defender, move, this.rng);
  }

  public applyEndOfTurnStatus(mon: MonInstance): { damage: number; note: string | null } {
    return applyEndOfTurnStatus(mon);
  }

  public calculateCatchAttempt(
    enemy: MonInstance,
    ballSlug: string,
    opts?: { turnCount?: number; alreadyOwned?: boolean }
  ): CatchAttemptResult {
    return calculateCatchAttempt(this.db, enemy, ballSlug, opts, this.rng);
  }

  public awardVictoryExp(
    mon: MonInstance,
    defeated: MonInstance,
    isTrainerBattle = false
  ): ExpAwardResult {
    return awardVictoryExp(this.db, mon, defeated, isTrainerBattle);
  }

  public applyItemToMon(mon: MonInstance, itemSlug: string): ItemEffectResult {
    return applyItemToMon(this.db, mon, itemSlug);
  }

  public rollWildEncounter(zoneMapId = 'MAP_ROUTE1'): MonInstance {
    return rollWildEncounter(this.db, zoneMapId, this.rng);
  }

  public buildTrainerParty(trainerSlug: string): { trainer: TrainerRecord; party: MonInstance[] } | null {
    return buildTrainerParty(this.db, trainerSlug, this.rng);
  }
}

export { defaultStatStages, isTypePhysical };
export type { StatusCondition };
