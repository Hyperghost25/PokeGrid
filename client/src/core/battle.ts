import type {
  CatchAttemptResult,
  DamageResult,
  FireRedDatabase,
  MonInstance,
  MonMoveSlot,
  StatusCondition,
} from '../data/fireredTypes.ts';
import { ABILITY, TYPE } from '../data/fireredTypes.ts';
import { randomInt, type Rng } from './rng.ts';
import { applyStatStage, getTypeEffectiveness, isTypePhysical } from './stats.ts';

/** Data-driven tables replacing copy-pasted Gen-3 battle script branches. */
const FIXED_DAMAGE: Record<string, (attacker: MonInstance) => number> = {
  EFFECT_DRAGON_RAGE: () => 40,
  EFFECT_SONICBOOM: () => 20,
  EFFECT_LEVEL_DAMAGE: (a) => a.level,
};

const TYPE_BOOST_ABILITIES: ReadonlyArray<{ type: number; ability: number }> = [
  { type: TYPE.GRASS, ability: ABILITY.OVERGROW },
  { type: TYPE.FIRE, ability: ABILITY.BLAZE },
  { type: TYPE.WATER, ability: ABILITY.TORRENT },
  { type: TYPE.BUG, ability: ABILITY.SWARM },
];

const RECOIL_DIVISOR: Record<string, number> = {
  EFFECT_RECOIL: 4,
  EFFECT_RECOIL_IF_MISS: 4,
  EFFECT_DOUBLE_EDGE: 3,
};

const HEAL_DIVISOR: Record<string, number> = {
  EFFECT_ABSORB: 2,
};

const SECONDARY_STATUS: Record<string, StatusCondition> = {
  EFFECT_PARALYZE_HIT: 'par',
  EFFECT_BURN_HIT: 'brn',
  EFFECT_POISON_HIT: 'psn',
  EFFECT_TOXIC_HIT: 'psn',
  EFFECT_FREEZE_HIT: 'frz',
};

type StatStageMove = {
  statIdx: 1 | 2 | 3 | 4;
  target: 'attacker' | 'defender';
  delta: number;
  label: string;
  direction: 'rose' | 'fell';
};

const STAT_STAGE_MOVES: Record<string, StatStageMove> = {
  EFFECT_ATTACK_DOWN: { statIdx: 1, target: 'defender', delta: -1, label: 'Attack', direction: 'fell' },
  EFFECT_ATTACK_DOWN_2: { statIdx: 1, target: 'defender', delta: -2, label: 'Attack', direction: 'fell' },
  EFFECT_DEFENSE_DOWN: { statIdx: 2, target: 'defender', delta: -1, label: 'Defense', direction: 'fell' },
  EFFECT_DEFENSE_DOWN_2: { statIdx: 2, target: 'defender', delta: -2, label: 'Defense', direction: 'fell' },
  EFFECT_SPEED_DOWN: { statIdx: 3, target: 'defender', delta: -1, label: 'Speed', direction: 'fell' },
  EFFECT_SPEED_DOWN_2: { statIdx: 3, target: 'defender', delta: -2, label: 'Speed', direction: 'fell' },
  EFFECT_ATTACK_UP: { statIdx: 1, target: 'attacker', delta: 1, label: 'Attack', direction: 'rose' },
  EFFECT_ATTACK_UP_2: { statIdx: 1, target: 'attacker', delta: 2, label: 'Attack', direction: 'rose' },
  EFFECT_DEFENSE_UP: { statIdx: 2, target: 'attacker', delta: 1, label: 'Defense', direction: 'rose' },
  EFFECT_DEFENSE_UP_2: { statIdx: 2, target: 'attacker', delta: 2, label: 'Defense', direction: 'rose' },
};

const STATUS_MOVES: Record<string, { status: StatusCondition; note: string }> = {
  EFFECT_PARALYZE: { status: 'par', note: 'is paralyzed!' },
  EFFECT_POISON: { status: 'psn', note: 'was poisoned!' },
  EFFECT_TOXIC: { status: 'psn', note: 'was poisoned!' },
  EFFECT_SLEEP: { status: 'slp', note: 'fell asleep!' },
  EFFECT_WILL_O_WISP: { status: 'brn', note: 'was burned!' },
};

function emptyDamageResult(blockedNote: string | null = null, missed = false): DamageResult {
  return {
    damage: 0,
    recoilDamage: 0,
    healDamage: 0,
    hitCount: 0,
    missed,
    isCrit: false,
    effectiveness: 1,
    stab: false,
    statusApplied: null,
    statChangeNote: null,
    blockedNote,
  };
}

/**
 * Port of AtkCanceller_UnableToUseMove + CalculateBaseDamage + Cmd_damagecalc + Cmd_typecalc + Random roll.
 */
export function calculateMoveOutcome(
  db: FireRedDatabase,
  attacker: MonInstance,
  defender: MonInstance,
  move: MonMoveSlot,
  rng: Rng
): DamageResult {
  // Status pre-move checks (pokefirered/src/battle_script_commands.c AtkCanceller_UnableToUseMove)
  if (attacker.status === 'slp') {
    if (attacker.sleepTurns > 0) attacker.sleepTurns -= 1;
    if (attacker.sleepTurns > 0) {
      return emptyDamageResult(`${attacker.name} is fast asleep!`);
    }
    attacker.status = 'ok';
  }
  if (attacker.status === 'frz') {
    if (rng.next() < 0.2 || move.type === TYPE.FIRE) {
      attacker.status = 'ok';
    } else {
      return emptyDamageResult(`${attacker.name} is frozen solid!`);
    }
  }
  if (attacker.status === 'par' && rng.next() < 0.25) {
    return emptyDamageResult(`${attacker.name} is paralyzed! It can't move!`);
  }

  // Accuracy check (accuracy === 0 or EFFECT_ALWAYS_HIT means never-miss)
  if (move.accuracy > 0 && move.effectName !== 'EFFECT_ALWAYS_HIT' && rng.next() * 100 + 1 > move.accuracy) {
    return emptyDamageResult(null, true);
  }

  // Non-damaging status / stat moves (power === 0)
  if (move.power === 0) {
    return applyStatusOrStatMove(attacker, defender, move, rng);
  }

  const type = move.type;
  if (type === TYPE.MYSTERY) return emptyDamageResult();

  const effectiveness = getTypeEffectiveness(db.typeChart, type, defender.types, defender.ability);
  if (effectiveness === 0) {
    return { ...emptyDamageResult(), effectiveness: 0 };
  }

  // Fixed-damage moves (Dragon Rage = 40, Sonic Boom = 20, Night Shade/Seismic Toss = level)
  const fixedDamage = FIXED_DAMAGE[move.effectName];
  if (fixedDamage) {
    return { ...emptyDamageResult(), damage: fixedDamage(attacker), hitCount: 1, effectiveness: 1 };
  }

  const critRate = move.effectName === 'EFFECT_HIGH_CRITICAL' ? 1 / 8 : 1 / 16;
  const isCrit = rng.next() < critRate;
  const critMult = isCrit ? 2 : 1;

  let power = move.power;
  if (
    TYPE_BOOST_ABILITIES.some((e) => e.type === type && attacker.ability === e.ability) &&
    attacker.hp <= Math.floor(attacker.maxHp / 3)
  ) {
    power = Math.floor((150 * power) / 100);
  }

  let atk = attacker.atk;
  let def = defender.def;
  let spAtk = attacker.spAtk;
  const spDef = defender.spDef;

  if (attacker.ability === ABILITY.HUGE_POWER || attacker.ability === ABILITY.PURE_POWER) {
    atk *= 2;
  }
  if (defender.ability === ABILITY.THICK_FAT && (type === TYPE.FIRE || type === TYPE.ICE)) {
    spAtk = Math.floor(spAtk / 2);
  }
  if (move.effectName === 'EFFECT_EXPLOSION') {
    def = Math.max(1, Math.floor(def / 2));
  }

  let baseDamage: number;
  if (isTypePhysical(type)) {
    const effAtk = isCrit && attacker.statStages[1] < 6 ? atk : applyStatStage(db, atk, attacker.statStages[1]);
    const effDef = Math.max(1, isCrit && defender.statStages[2] > 6 ? def : applyStatStage(db, def, defender.statStages[2]));
    baseDamage = Math.floor(Math.floor((effAtk * power * (Math.floor((2 * attacker.level) / 5) + 2)) / effDef) / 50);
    if (attacker.status === 'brn') baseDamage = Math.floor(baseDamage / 2);
    if (baseDamage === 0) baseDamage = 1;
  } else {
    const effSpAtk = isCrit && attacker.statStages[4] < 6 ? spAtk : applyStatStage(db, spAtk, attacker.statStages[4]);
    const effSpDef = Math.max(1, isCrit && defender.statStages[5] > 6 ? spDef : applyStatStage(db, spDef, defender.statStages[5]));
    baseDamage = Math.floor(Math.floor((effSpAtk * power * (Math.floor((2 * attacker.level) / 5) + 2)) / effSpDef) / 50);
    if (baseDamage === 0) baseDamage = 1;
  }

  const stab = attacker.types[0] === type || attacker.types[1] === type;

  // Multi-hit count (Gen 3 weights: 2=3/8, 3=3/8, 4=1/8, 5=1/8)
  let hitCount = 1;
  if (move.effectName === 'EFFECT_DOUBLE_HIT') {
    hitCount = 2;
  } else if (move.effectName === 'EFFECT_MULTI_HIT') {
    const r = randomInt(rng, 8);
    hitCount = r < 3 ? 2 : r < 6 ? 3 : r === 6 ? 4 : 5;
  }

  let totalDmg = 0;
  for (let h = 0; h < hitCount; h++) {
    let dmg = (baseDamage + 2) * critMult;
    if (stab) dmg = Math.floor((dmg * 15) / 10);
    dmg = Math.max(1, Math.floor(dmg * effectiveness));
    const roll = 85 + randomInt(rng, 16);
    totalDmg += Math.max(1, Math.floor((dmg * roll) / 100));
  }

  const recoilDiv = RECOIL_DIVISOR[move.effectName];
  const recoilDamage = recoilDiv ? Math.max(1, Math.floor(totalDmg / recoilDiv)) : 0;
  const healDiv = HEAL_DIVISOR[move.effectName];
  const healDamage = healDiv ? Math.max(1, Math.floor(totalDmg / healDiv)) : 0;

  let statusApplied: StatusCondition | null = null;
  if (defender.status === 'ok' && move.secondaryEffectChance > 0 && rng.next() * 100 < move.secondaryEffectChance) {
    statusApplied = SECONDARY_STATUS[move.effectName] ?? null;
  }

  return {
    damage: totalDmg,
    recoilDamage,
    healDamage,
    hitCount,
    missed: false,
    isCrit,
    effectiveness,
    stab,
    statusApplied,
    statChangeNote: null,
    blockedNote: null,
  };
}

/**
 * End-of-turn status tick (DoBattlerEndTurnEffects: Burn/Poison deal 1/8 maxHP).
 */
export function applyEndOfTurnStatus(mon: MonInstance): { damage: number; note: string | null } {
  if (mon.hp <= 0) return { damage: 0, note: null };
  if (mon.status === 'psn' || mon.status === 'brn') {
    const verb = mon.status === 'psn' ? 'poison' : 'its burn';
    const dmg = Math.max(1, Math.floor(mon.maxHp / 8));
    mon.hp = Math.max(0, mon.hp - dmg);
    if (mon.hp === 0) mon.status = 'fnt';
    return { damage: dmg, note: `${mon.name} is hurt by ${verb} (-${dmg} HP)!` };
  }
  return { damage: 0, note: null };
}

export function applyStatusOrStatMove(
  attacker: MonInstance,
  defender: MonInstance,
  move: MonMoveSlot,
  rng: Rng
): DamageResult {
  let statusApplied: StatusCondition | null = null;
  let note = `${attacker.name} used ${move.name}!`;
  const eff = move.effectName;

  const stageMove = STAT_STAGE_MOVES[eff];
  if (stageMove) {
    const target = stageMove.target === 'attacker' ? attacker : defender;
    target.statStages[stageMove.statIdx] = Math.max(
      0,
      Math.min(12, target.statStages[stageMove.statIdx] + stageMove.delta)
    );
    note = `${attacker.name} used ${move.name}! ${target.name}'s ${stageMove.label} ${stageMove.direction}!`;
  } else if (STATUS_MOVES[eff] && defender.status === 'ok') {
    const statusMove = STATUS_MOVES[eff];
    statusApplied = statusMove.status;
    if (statusMove.status === 'slp') {
      defender.sleepTurns = 2 + randomInt(rng, 4);
    }
    note = `${attacker.name} used ${move.name}! ${defender.name} ${statusMove.note}`;
  } else if (eff === 'EFFECT_RESTORE_HP') {
    const heal = Math.max(1, Math.floor(attacker.maxHp / 2));
    attacker.hp = Math.min(attacker.maxHp, attacker.hp + heal);
    note = `${attacker.name} used ${move.name} and restored HP!`;
  }

  return {
    damage: 0,
    recoilDamage: 0,
    healDamage: 0,
    hitCount: 0,
    missed: false,
    isCrit: false,
    effectiveness: 1,
    stab: false,
    statusApplied,
    statChangeNote: note,
    blockedNote: null,
  };
}

/**
 * Port of Cmd_handleballthrow (pokefirered/src/battle_script_commands.c).
 */
export function calculateCatchAttempt(
  db: FireRedDatabase,
  enemy: MonInstance,
  ballSlug: string,
  opts?: { turnCount?: number; alreadyOwned?: boolean; guaranteedCatch?: boolean },
  rng: Rng = { next: () => Math.random() }
): CatchAttemptResult {
  if (ballSlug === 'master_ball' || opts?.guaranteedCatch) {
    return { caught: true, shakes: 3 };
  }

  const sp = db.species[enemy.species];
  const catchRate = sp?.catchRate ?? 45;
  let ballMult = db.ballCatchBonuses[ballSlug] ?? 10;

  if (ballSlug === 'net_ball') {
    ballMult = enemy.types.includes(TYPE.WATER) || enemy.types.includes(TYPE.BUG) ? 30 : 10;
  } else if (ballSlug === 'nest_ball') {
    ballMult = enemy.level < 40 ? Math.max(10, 40 - enemy.level) : 10;
  } else if (ballSlug === 'repeat_ball') {
    ballMult = opts?.alreadyOwned ? 30 : 10;
  } else if (ballSlug === 'timer_ball') {
    ballMult = Math.min(40, (opts?.turnCount ?? 1) + 10);
  }

  let odds = Math.floor(
    (Math.floor((catchRate * ballMult) / 10) * (enemy.maxHp * 3 - enemy.hp * 2)) /
      (3 * Math.max(1, enemy.maxHp))
  );

  if (enemy.status === 'slp' || enemy.status === 'frz') odds *= 2;
  else if (enemy.status === 'psn' || enemy.status === 'brn' || enemy.status === 'par') {
    odds = Math.floor((odds * 15) / 10);
  }

  if (odds > 254) {
    return { caught: true, shakes: 3 };
  }

  odds = Math.max(1, odds);
  const root1 = Math.floor(Math.sqrt(Math.floor(16711680 / odds)));
  const root2 = Math.max(1, Math.floor(Math.sqrt(root1)));
  const shakeProb = Math.floor(1048560 / root2);

  let shakes = 0;
  for (let i = 0; i < 3; i++) {
    if (Math.floor(rng.next() * 65536) < shakeProb) {
      shakes += 1;
    } else {
      break;
    }
  }
  return { caught: shakes === 3, shakes };
}
