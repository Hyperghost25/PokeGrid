import type { FireRedDatabase, MonInstance } from '../data/fireredTypes.ts';
import type { StarterSlug, TrainerProfile } from '../trainerProfile.ts';
import type { BattleVisualEvent } from './battleEvents.ts';
import {
  beginBattle,
  beginTrainerBattle,
  endBattle,
  executeBattleTurn,
  getActiveLead,
  resolveEnemyCounterTurn,
  resolvePlayerMove,
  sendOutPlayerReplacement,
  switchBattleLead,
  throwBallInBattle,
  useBattleItem,
  type BallOutcome,
  type BattleStartInfo,
  type EnemyCounterOutcome,
  type PlayerBattleAction,
  type PlayerMoveOutcome,
  type TurnResolutionResult,
} from './battleTurn.ts';
import {
  createInitialGameState,
  healTeam,
  type BadgeInfo,
  type BagInventory,
  type BattleState,
  type GameState,
} from './gameState.ts';
import { createMon } from './monster.ts';
import { tickOverworldPoisonStep } from './overworld.ts';
import type { Rng } from './rng.ts';
import { applyItemToMon, type ItemEffectResult } from './progression.ts';
import { EVENT_CONFIG } from './eventConfig.ts';

/**
 * Single source of truth for all mutable gameplay state.
 * Pure orchestration over core/ modules; no DOM, Canvas, timers, or storage.
 */
export class GameStore {
  public state: GameState;
  private readonly db: FireRedDatabase;
  private readonly rng: Rng;

  constructor(profile: TrainerProfile, db: FireRedDatabase, rng: Rng) {
    this.db = db;
    this.rng = rng;
    this.state = createInitialGameState(profile, db, rng);
  }

  public get party(): MonInstance[] { return this.state.party; }
  public get bag(): BagInventory { return this.state.bag; }
  public get badges(): BadgeInfo[] { return this.state.badges; }
  public get stepsWalked(): number { return this.state.stepsWalked; }
  public get creaturesCaught(): number { return this.state.creaturesCaught; }
  public get trainerProfile(): TrainerProfile { return this.state.trainerProfile; }
  public get battle(): GameState['battle'] { return this.state.battle; }
  public get battleEnemy(): MonInstance | null { return this.state.battle?.enemy ?? null; }
  public get battleMode(): BattleState['mode'] { return this.state.battle?.mode ?? 'root'; }
  public get battleMessage(): string { return this.state.battle?.message ?? ''; }
  public get battleTurn(): number { return this.state.battle?.turn ?? 1; }
  public get activeLead(): MonInstance { return getActiveLead(this.state); }
  public get money(): number { return this.state.money ?? 0; }
  public get repelSteps(): number { return this.state.repelSteps ?? 0; }
  public get pcBox(): MonInstance[] { return this.state.pcBox ?? []; }
  public get pokedexCaught(): string[] { return this.state.pokedexCaught ?? []; }
  public get defeatedTrainers(): string[] { return this.state.defeatedTrainers ?? []; }

  public markTrainerDefeated(trainerId: string): boolean {
    if (!trainerId) return false;
    const list = this.state.defeatedTrainers ?? [];
    if (list.includes(trainerId)) return false;
    this.state.defeatedTrainers = [...list, trainerId];
    return true;
  }

  public addMoney(amount: number): void {
    if (amount > 0) {
      this.state.money = (this.state.money ?? 0) + Math.floor(amount);
    }
  }

  public hydrate(saved: GameState): void {
    this.state = saved;
    this.state.battle = null;
  }

  public setBattleMode(mode: BattleState['mode']): void {
    if (this.state.battle) this.state.battle.mode = mode;
  }

  public setBattleMessage(message: string): void {
    if (this.state.battle) this.state.battle.message = message;
  }

  public recordStep(): { repelExpired: boolean; poisonFainted: string[] } {
    this.state.stepsWalked += 1;
    let repelExpired = false;
    if ((this.state.repelSteps ?? 0) > 0) {
      this.state.repelSteps = (this.state.repelSteps ?? 0) - 1;
      if (this.state.repelSteps === 0) repelExpired = true;
    }
    const psn = tickOverworldPoisonStep(this.state.party, this.state.poisonStepCounter ?? 0);
    this.state.poisonStepCounter = psn.nextCounter;
    return { repelExpired, poisonFainted: psn.faintedNames };
  }

  public healParty(resetPp: boolean): void {
    healTeam(this.state.party, resetPp);
  }

  /** Free full heal at centres: restores HP/status/PP, refills potions/Poke Balls, and adds Great Balls after badge 2. */
  public healAtCentre(
    targetPotions = EVENT_CONFIG.startPotions,
    targetPokeBalls = EVENT_CONFIG.startBalls,
    targetGreatBalls = EVENT_CONFIG.greatBallRefill ?? 5,
    greatBallBadgeCount = EVENT_CONFIG.greatBallBadgeCount ?? 2
  ): void {
    healTeam(this.state.party, true);
    const currentPotions = this.state.bag.items.potion ?? 0;
    if (currentPotions < targetPotions) {
      this.state.bag.items.potion = targetPotions;
    }
    const currentPokeBalls = this.state.bag.capsules.poke_ball ?? 0;
    if (currentPokeBalls < targetPokeBalls) {
      this.state.bag.capsules.poke_ball = targetPokeBalls;
    }
    const earnedBadges = this.state.badges.filter((b) => b.earned).length;
    if (earnedBadges >= greatBallBadgeCount) {
      const currentGreatBalls = this.state.bag.capsules.great_ball ?? 0;
      if (currentGreatBalls < targetGreatBalls) {
        this.state.bag.capsules.great_ball = targetGreatBalls;
      }
    }
  }

  public restock(): void {
    this.state.bag.capsules.poke_ball += 2;
    this.state.bag.items.potion += 1;
  }

  public setTrainerProfile(profile: TrainerProfile): void {
    this.state.trainerProfile = structuredClone(profile);
  }

  /** Replaces the lead starter if it does not match the profile species; keeps single creature on new games. */
  public syncStarter(targetStarter: StarterSlug, starterLevel = EVENT_CONFIG.starterLevel): MonInstance | null {
    if (this.state.party[0]?.species === targetStarter) return null;
    const existingIdx = this.state.party.findIndex((m) => m.species === targetStarter);
    if (existingIdx > 0) {
      const picked = this.state.party[existingIdx];
      this.state.party[existingIdx] = this.state.party[0];
      this.state.party[0] = picked;
      return picked;
    }
    const fresh = createMon(this.db, targetStarter, starterLevel, undefined, this.rng);
    fresh.status = 'ok';
    this.state.party[0] = fresh;
    if (this.state.party.length === 1 && this.state.creaturesCaught <= 1 && this.state.stepsWalked === 0) {
      this.state.pokedexCaught = [fresh.species];
    }
    return fresh;
  }

  public reorderLead(idx: number): boolean {
    const picked = this.state.party[idx];
    if (!picked || idx <= 0) return false;
    this.state.party.splice(idx, 1);
    this.state.party.unshift(picked);
    return true;
  }

  public swapMoves(partyIdx: number, slotA: number, slotB: number): boolean {
    const mon = this.state.party[partyIdx];
    if (!mon || slotA === slotB || !mon.moves[slotA] || !mon.moves[slotB]) return false;
    const tmp = mon.moves[slotA];
    mon.moves[slotA] = mon.moves[slotB];
    mon.moves[slotB] = tmp;
    return true;
  }

  public depositToBox(partyIdx: number): boolean {
    if (this.state.party.length <= 1) return false;
    const [removed] = this.state.party.splice(partyIdx, 1);
    if (!removed) return false;
    this.state.pcBox = this.state.pcBox ?? [];
    this.state.pcBox.push(removed);
    return true;
  }

  public withdrawFromBox(boxIdx: number): boolean {
    if (this.state.party.length >= 6 || !this.state.pcBox?.[boxIdx]) return false;
    const [mon] = this.state.pcBox.splice(boxIdx, 1);
    this.state.party.push(mon);
    return true;
  }

  public swapPartyWithBox(partyIdx: number, boxIdx: number): boolean {
    const partyMon = this.state.party[partyIdx];
    const boxMon = this.state.pcBox?.[boxIdx];
    if (!partyMon || !boxMon) return false;
    this.state.party[partyIdx] = boxMon;
    this.state.pcBox![boxIdx] = partyMon;
    return true;
  }

  public buyMartItem(slug: string, price: number, pocket: 'items' | 'balls', qty = 1): { ok: boolean; message: string } {
    const total = price * qty;
    const money = this.state.money ?? 0;
    if (money < total) return { ok: false, message: "You don't have enough money!" };
    this.state.money = money - total;
    if (pocket === 'balls') {
      this.state.bag.capsules[slug] = (this.state.bag.capsules[slug] ?? 0) + qty;
    } else {
      this.state.bag.items[slug] = (this.state.bag.items[slug] ?? 0) + qty;
    }
    const name = this.db.items[slug]?.name ?? slug.toUpperCase();
    return { ok: true, message: `Bought ${qty}x ${name}!` };
  }

  public activateRepel(itemSlug: string): ItemEffectResult {
    const count = this.state.bag.items[itemSlug] ?? 0;
    const item = this.db.items[itemSlug];
    if (count <= 0 || !item?.repelSteps) return { used: false, message: "Can't use that!" };
    if ((this.state.repelSteps ?? 0) > 0) {
      return { used: false, message: 'But the effects of a REPEL lingered from earlier.' };
    }
    this.state.bag.items[itemSlug] = count - 1;
    this.state.repelSteps = item.repelSteps;
    return { used: true, message: `${this.trainerProfile.name} used ${item.name} (${item.repelSteps} steps)!` };
  }

  public earnBadge(badgeId: string): boolean {
    const badge = this.state.badges.find((b) => b.id === badgeId);
    if (!badge || badge.earned) return false;
    badge.earned = true;
    return true;
  }

  public beginBattle(forcedSpecies?: string, forcedLevel?: number, terrain = 'grass'): BattleStartInfo | null {
    return beginBattle(this.state, this.db, this.rng, forcedSpecies, forcedLevel, terrain);
  }

  public beginTrainerBattle(trainerSlug: string, terrain = 'building'): BattleStartInfo | null {
    return beginTrainerBattle(this.state, this.db, this.rng, trainerSlug, terrain);
  }

  public endBattle(): void {
    endBattle(this.state);
  }

  public executeBattleTurn(action: PlayerBattleAction): TurnResolutionResult {
    return executeBattleTurn(this.state, this.db, this.rng, action);
  }

  public sendOutPlayerReplacement(partyIdx: number): BattleVisualEvent[] {
    return sendOutPlayerReplacement(this.state, this.db, partyIdx);
  }

  public resolvePlayerMove(moveIdx: number): PlayerMoveOutcome {
    return resolvePlayerMove(this.state, this.db, this.rng, moveIdx);
  }

  public resolveEnemyCounterTurn(): EnemyCounterOutcome {
    return resolveEnemyCounterTurn(this.state, this.db, this.rng);
  }

  public switchBattleLead(idx: number, forced: boolean): boolean {
    return switchBattleLead(this.state, idx, forced);
  }

  public useItemOnPartyMember(itemSlug: string, idx: number, moveIdx?: number): ItemEffectResult {
    if (this.state.battle) {
      return useBattleItem(this.state, this.db, itemSlug, idx, { moveIdx, inBattle: true });
    }
    const picked = this.state.party[idx];
    const count = this.state.bag.items[itemSlug] ?? 0;
    if (!picked || count <= 0) return { used: false, message: 'Out of that item!' };
    const result = applyItemToMon(this.db, picked, itemSlug, {
      moveIdx,
      party: this.state.party,
      inBattle: false,
    });
    if (!result.used) return result;
    this.state.bag.items[itemSlug] = count - 1;
    return result;
  }

  public throwBall(ballSlug: string): BallOutcome {
    return throwBallInBattle(this.state, this.db, this.rng, ballSlug);
  }
}
