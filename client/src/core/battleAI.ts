import type { FireRedDatabase, MonInstance, MonMoveSlot, TrainerRecord } from '../data/fireredTypes.ts';
import { ABILITY } from '../data/fireredConstants.ts';
import { TYPE } from '../data/fireredTypes.ts';
import { calculateAuthenticHitDamage, getStruggleMove, isSoundMove } from './battleEngine.ts';
import { getEffectiveAbility, weatherHasEffect, type BattleFieldState } from './battleField.ts';
import { randomInt, type Rng } from './rng.ts';
import { getAuthenticTypeEffectiveness } from './stats.ts';

export type EnemyBattleAction =
  | { kind: 'move'; moveIdx: number; move: MonMoveSlot }
  | { kind: 'switch'; partyIdx: number }
  | { kind: 'item'; itemSlug: string };

/** Filter moves usable under PP, Encore, Disable, Taunt, Torment, and Choice Band. */
export function getUsableMoveIndices(mon: MonInstance, field: BattleFieldState, side: 'player' | 'enemy'): number[] {
  const vol = field[side];
  if (vol.chargingMoveIdx !== null && mon.moves[vol.chargingMoveIdx]) {
    return [vol.chargingMoveIdx];
  }
  if (vol.encoreTurns > 0 && vol.encoreMoveId !== null) {
    const idx = mon.moves.findIndex((m) => m.moveId === vol.encoreMoveId && m.pp > 0);
    if (idx >= 0) return [idx];
  }
  const usable: number[] = [];
  for (let i = 0; i < mon.moves.length; i++) {
    const m = mon.moves[i];
    if (m.pp <= 0) continue;
    if (vol.disabledMoveId === m.moveId && vol.disabledTurns > 0) continue;
    if (vol.tauntTurns > 0 && m.power === 0) continue;
    if (vol.torment && vol.lastMoveId === m.moveId) continue;
    if (mon.heldItem === 'choice_band' && vol.choicedMoveId !== null && vol.choicedMoveId !== m.moveId) continue;
    usable.push(i);
  }
  return usable;
}

/** Port of OpponentHandleChooseMove for wild mons: uniform random over usable moves (or Struggle). */
export function chooseWildMove(
  db: FireRedDatabase,
  enemyMon: MonInstance,
  field: BattleFieldState,
  rng: Rng
): EnemyBattleAction {
  const usable = getUsableMoveIndices(enemyMon, field, 'enemy');
  if (usable.length === 0) {
    return { kind: 'move', moveIdx: -1, move: getStruggleMove(db) };
  }
  const picked = usable[randomInt(rng, usable.length)];
  return { kind: 'move', moveIdx: picked, move: enemyMon.moves[picked] };
}

/** Port of pokefirered ShouldUseItem (battle_ai_switch_items.c:562-674). */
export function shouldTrainerUseItem(
  db: FireRedDatabase,
  enemyMon: MonInstance,
  trainerItems: string[],
  turn: number,
  rng: Rng
): string | null {
  if (trainerItems.length === 0 || enemyMon.hp <= 0) return null;
  for (const slug of trainerItems) {
    const item = db.items[slug];
    if (!item) continue;
    // Heal items when < 25% HP (or missing >= heal amount)
    if (item.healHp && enemyMon.hp < enemyMon.maxHp) {
      const lowHp = enemyMon.hp < Math.ceil(enemyMon.maxHp / 4);
      const bigHeal = item.healHp === 'full' || (typeof item.healHp === 'number' && enemyMon.maxHp - enemyMon.hp >= item.healHp);
      if (lowHp || (bigHeal && enemyMon.hp < Math.ceil(enemyMon.maxHp / 2))) {
        return slug;
      }
    }
    if (item.cureStatus.length > 0 && enemyMon.status !== 'ok' && item.cureStatus.includes(enemyMon.status)) {
      return slug;
    }
    if (item.battleBoost && turn === 1 && rng.next() < 0.5) {
      return slug;
    }
  }
  return null;
}

/** Port of GetMostSuitableMonToSwitchInto (battle_ai_switch_items.c:428-544). */
export function pickBestSwitchIn(
  db: FireRedDatabase,
  enemyParty: MonInstance[],
  activeIdx: number,
  playerMon: MonInstance
): number {
  let bestIdx = -1;
  let bestScore = -9999;

  for (let i = 0; i < enemyParty.length; i++) {
    if (i === activeIdx) continue;
    const cand = enemyParty[i];
    if (cand.hp <= 0) continue;

    let score = 0;
    // Offensive advantage: best STAB / move effectiveness against player
    let bestOff = 0.25;
    for (const mv of cand.moves) {
      if (mv.power <= 0) continue;
      const eff = getAuthenticTypeEffectiveness(db.typeChart, mv.type, playerMon.types, playerMon.ability);
      if (eff > bestOff) bestOff = eff;
    }
    score += bestOff * 10;

    // Defensive resistance to player's primary types
    let worstDef = 1;
    for (const pt of playerMon.types) {
      const eff = getAuthenticTypeEffectiveness(db.typeChart, pt, cand.types, cand.ability);
      if (eff > worstDef) worstDef = eff;
    }
    score -= worstDef * 8;

    if (score > bestScore) {
      bestScore = score;
      bestIdx = i;
    }
  }

  return bestIdx;
}

/** Port of ShouldSwitch (battle_ai_switch_items.c:302-356). */
export function shouldTrainerSwitch(
  db: FireRedDatabase,
  enemyParty: MonInstance[],
  activeIdx: number,
  playerMon: MonInstance,
  field: BattleFieldState,
  rng: Rng
): number {
  const active = enemyParty[activeIdx];
  if (!active || active.hp <= 0) return -1;
  if (field.enemy.trapped || field.enemy.boundTurns > 0 || field.enemy.ingrain) return -1;
  const aliveReserve = enemyParty.filter((m, idx) => idx !== activeIdx && m.hp > 0);
  if (aliveReserve.length === 0) return -1;

  // Perish song about to expire
  if (field.enemy.perishSongTurns === 1) {
    return pickBestSwitchIn(db, enemyParty, activeIdx, playerMon);
  }

  // Player has Wonder Guard and active mon has no SE move
  const playerAb = getEffectiveAbility(playerMon, field.player);
  if (playerAb === ABILITY.ABILITY_WONDER_GUARD) {
    const hasSe = active.moves.some(
      (m) => m.pp > 0 && m.power > 0 && getAuthenticTypeEffectiveness(db.typeChart, m.type, playerMon.types, playerAb) >= 2
    );
    if (!hasSe) {
      const cand = pickBestSwitchIn(db, enemyParty, activeIdx, playerMon);
      if (cand >= 0 && rng.next() < 0.67) return cand;
    }
  }

  // Natural Cure + Sleep at >= 50% HP
  const activeAb = getEffectiveAbility(active, field.enemy);
  if (activeAb === ABILITY.ABILITY_NATURAL_CURE && active.status === 'slp' && active.hp >= active.maxHp / 2) {
    return pickBestSwitchIn(db, enemyParty, activeIdx, playerMon);
  }

  return -1;
}

/**
 * Port of battle_ai_script_commands.c (AI_SCRIPT_CHECK_BAD_MOVE, CHECK_VIABILITY,
 * TRY_TO_FAINT, SETUP_FIRST_TURN, RISKY).
 */
export function chooseTrainerBattleAction(
  db: FireRedDatabase,
  trainer: TrainerRecord,
  trainerItemsRemaining: string[],
  enemyParty: MonInstance[],
  activeIdx: number,
  playerMon: MonInstance,
  field: BattleFieldState,
  turn: number,
  rng: Rng
): EnemyBattleAction {
  const active = enemyParty[activeIdx];
  const flags = new Set(trainer.aiFlags ?? ['AI_SCRIPT_CHECK_BAD_MOVE']);

  // Check trainer item usage & switching only when not locked in charging/rampage
  if (field.enemy.chargingMoveIdx === null && field.enemy.bideTurns === 0) {
    const itemSlug = shouldTrainerUseItem(db, active, trainerItemsRemaining, turn, rng);
    if (itemSlug) return { kind: 'item', itemSlug };

    const switchIdx = shouldTrainerSwitch(db, enemyParty, activeIdx, playerMon, field, rng);
    if (switchIdx >= 0) return { kind: 'switch', partyIdx: switchIdx };
  }

  const usable = getUsableMoveIndices(active, field, 'enemy');
  if (usable.length === 0) {
    return { kind: 'move', moveIdx: -1, move: getStruggleMove(db) };
  }
  if (usable.length === 1) {
    return { kind: 'move', moveIdx: usable[0], move: active.moves[usable[0]] };
  }

  const weatherActive = weatherHasEffect(playerMon, field.player, active, field.enemy);
  const playerAb = getEffectiveAbility(playerMon, field.player);
  const scores = new Map<number, number>();
  const estDmg = new Map<number, number>();

  for (const idx of usable) {
    const mv = active.moves[idx];
    let score = 100;
    let predicted = 0;

    if (mv.power > 0) {
      const hit = calculateAuthenticHitDamage(
        db,
        active,
        field.enemy,
        playerMon,
        field.player,
        field.playerSide,
        mv,
        field,
        weatherActive,
        rng
      );
      predicted = hit.damage;
    }
    estDmg.set(idx, predicted);

    // AI_SCRIPT_CHECK_BAD_MOVE
    if (flags.has('AI_SCRIPT_CHECK_BAD_MOVE')) {
      if (mv.power > 0) {
        const eff = getAuthenticTypeEffectiveness(db.typeChart, mv.type, playerMon.types, playerAb, {
          foresight: field.enemy.foresight,
        });
        if (eff === 0) score -= 12;
        if (mv.type === TYPE.ELECTRIC && playerAb === ABILITY.ABILITY_VOLT_ABSORB) score -= 12;
        if (mv.type === TYPE.WATER && playerAb === ABILITY.ABILITY_WATER_ABSORB) score -= 12;
        if (mv.type === TYPE.FIRE && playerAb === ABILITY.ABILITY_FLASH_FIRE) score -= 12;
      }
      if (playerAb === ABILITY.ABILITY_SOUNDPROOF && isSoundMove(mv)) score -= 10;
      if (mv.effectName === 'EFFECT_OHKO' && active.level < playerMon.level) score -= 10;
      if (mv.effectName === 'EFFECT_EXPLOSION' && enemyParty.every((m, i) => i === activeIdx || m.hp <= 0)) {
        score -= 10;
      }
      if (
        ['EFFECT_SLEEP', 'EFFECT_PARALYZE', 'EFFECT_POISON', 'EFFECT_TOXIC', 'EFFECT_WILL_O_WISP'].includes(
          mv.effectName
        ) &&
        playerMon.status !== 'ok'
      ) {
        score -= 10;
      }
      if (mv.effectName === 'EFFECT_LEECH_SEED' && (playerMon.types.includes(TYPE.GRASS) || field.player.leechSeed)) {
        score -= 10;
      }
      if (mv.effectName === 'EFFECT_CONFUSE' && field.player.confusedTurns > 0) score -= 10;
      if (mv.effectName === 'EFFECT_RESTORE_HP' && active.hp >= active.maxHp * 0.9) score -= 8;
    }

    // AI_SCRIPT_CHECK_VIABILITY
    if (flags.has('AI_SCRIPT_CHECK_VIABILITY')) {
      if (mv.effectName === 'EFFECT_RESTORE_HP' && active.hp < active.maxHp * 0.4) score += 3;
      if (mv.effectName === 'EFFECT_FAKE_OUT' && turn === 1) score += 4;
      if (mv.effectName === 'EFFECT_DREAM_EATER' && playerMon.status !== 'slp') score -= 8;
    }

    // AI_SCRIPT_SETUP_FIRST_TURN
    if (flags.has('AI_SCRIPT_SETUP_FIRST_TURN') && turn === 1 && mv.power === 0 && rng.next() < 0.69) {
      score += 2;
    }

    // AI_SCRIPT_RISKY
    if (
      flags.has('AI_SCRIPT_RISKY') &&
      ['EFFECT_SLEEP', 'EFFECT_EXPLOSION', 'EFFECT_OHKO', 'EFFECT_CONFUSE', 'EFFECT_COUNTER', 'EFFECT_MIRROR_COAT', 'EFFECT_FOCUS_PUNCH'].includes(
        mv.effectName
      ) &&
      rng.next() < 0.5
    ) {
      score += 2;
    }

    scores.set(idx, score);
  }

  // AI_SCRIPT_TRY_TO_FAINT: prefer KO or highest-damage move
  if (flags.has('AI_SCRIPT_TRY_TO_FAINT')) {
    let maxDmg = 0;
    for (const idx of usable) {
      const d = estDmg.get(idx) ?? 0;
      if (d > maxDmg) maxDmg = d;
    }
    for (const idx of usable) {
      const d = estDmg.get(idx) ?? 0;
      const mv = active.moves[idx];
      if (d >= playerMon.hp && d > 0) {
        scores.set(idx, (scores.get(idx) ?? 100) + (mv.priority > 0 ? 6 : 4));
      } else if (mv.power > 0 && d < maxDmg) {
        scores.set(idx, (scores.get(idx) ?? 100) - 1);
      }
    }
  }

  let bestScore = -Infinity;
  let bestIndices: number[] = [];
  for (const idx of usable) {
    const s = scores.get(idx) ?? 100;
    if (s > bestScore) {
      bestScore = s;
      bestIndices = [idx];
    } else if (s === bestScore) {
      bestIndices.push(idx);
    }
  }
  const chosenIdx = bestIndices[randomInt(rng, bestIndices.length)];
  return { kind: 'move', moveIdx: chosenIdx, move: active.moves[chosenIdx] };
}
