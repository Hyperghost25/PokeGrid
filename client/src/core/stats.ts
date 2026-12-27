import type { MonInstance, MonMoveSlot } from '../data/fireredTypes.ts';
import { ABILITY as CONST_ABILITY } from '../data/fireredConstants.ts';
import { ABILITY, TYPE, type FireRedDatabase } from '../data/fireredTypes.ts';
import type { WeatherKind } from './battleEvents.ts';
import type { Rng } from './rng.ts';

/** Exact sAccuracyStageRatios (-6..+6 -> index 0..12) from battle_script_commands.c:570-585. */
export const ACCURACY_STAGE_RATIOS: ReadonlyArray<readonly [number, number]> = [
  [33, 100],
  [36, 100],
  [43, 100],
  [50, 100],
  [60, 100],
  [75, 100],
  [1, 1],
  [133, 100],
  [166, 100],
  [2, 1],
  [233, 100],
  [133, 50],
  [3, 1],
];

export function getAccuracyStageRatio(stageIndex: number): readonly [number, number] {
  const idx = Math.max(0, Math.min(12, Math.trunc(stageIndex)));
  return ACCURACY_STAGE_RATIOS[idx] ?? [1, 1];
}

export function isTypePhysical(typeId: number): boolean {
  return typeId < TYPE.MYSTERY;
}

export function defaultStatStages(): [number, number, number, number, number, number] {
  return [6, 6, 6, 6, 6, 6];
}

/** Port of GetStatStageMod (pokefirered/src/pokemon.c). */
export function applyStatStage(db: FireRedDatabase, stat: number, stage: number): number {
  const ratio = db.statStageRatios[Math.max(0, Math.min(12, stage))] ?? [10, 10];
  return Math.floor((stat * ratio[0]) / ratio[1]);
}

/** Port of Cmd_typecalc over gTypeEffectiveness (src/battle_main.c & battle_script_commands.c). */
export function getTypeEffectiveness(
  typeChart: FireRedDatabase['typeChart'],
  moveType: number,
  defTypes: [number, number],
  defAbility = 0
): number {
  if (defAbility === ABILITY.LEVITATE && moveType === TYPE.GROUND) {
    return 0;
  }

  let mult = 1.0;
  const t1 = defTypes[0];
  const t2 = defTypes[1];

  for (const [atk, def, mulTenths] of typeChart) {
    if (atk === TYPE.FORESIGHT) break;
    if (atk !== moveType) continue;
    if (def === t1) mult *= mulTenths / 10;
    if (def === t2 && t1 !== t2) mult *= mulTenths / 10;
  }

  if (defAbility === ABILITY.WONDER_GUARD && mult < 2.0) {
    return 0;
  }
  return mult;
}

/**
 * Authentic Gen-3 Cmd_typecalc type effectiveness:
 * - Respects Ghost immunity to Normal/Fighting unless `foresight` is active.
 * - Evaluates each defending type sequentially (Wait: callers needing exact integer
 *   truncation per defending type should use `modulateDamageByType`).
 */
export function getAuthenticTypeEffectiveness(
  typeChart: FireRedDatabase['typeChart'],
  moveType: number,
  defTypes: [number, number],
  defAbility = 0,
  opts?: { foresight?: boolean }
): number {
  if (defAbility === ABILITY.LEVITATE && moveType === TYPE.GROUND) {
    return 0;
  }

  let mult = 1.0;
  const t1 = defTypes[0];
  const t2 = defTypes[1];

  for (const [atk, def, mulTenths] of typeChart) {
    if (atk === TYPE.FORESIGHT) {
      if (opts?.foresight) break;
      continue;
    }
    if (atk !== moveType) continue;
    if (def === t1) mult *= mulTenths / 10;
    if (def === t2 && t1 !== t2) mult *= mulTenths / 10;
  }

  if (defAbility === ABILITY.WONDER_GUARD && mult < 2.0) {
    return 0;
  }
  return mult;
}

/** Port of Cmd_typecalc sequential ModulateDmgByType over STAB-adjusted damage. */
export function modulateDamageByType(
  dmgAfterStab: number,
  typeChart: FireRedDatabase['typeChart'],
  moveType: number,
  defTypes: [number, number],
  defAbility = 0,
  opts?: { foresight?: boolean }
): { damage: number; effectiveness: number; wonderGuardBlocked: boolean } {
  if (defAbility === ABILITY.LEVITATE && moveType === TYPE.GROUND) {
    return { damage: 0, effectiveness: 0, wonderGuardBlocked: false };
  }

  let dmg = dmgAfterStab;
  let se = false;
  let nve = false;
  let immune = false;
  let effectiveness = 1.0;
  const t1 = defTypes[0];
  const t2 = defTypes[1];

  for (const [atk, def, mulTenths] of typeChart) {
    if (atk === TYPE.FORESIGHT) {
      if (opts?.foresight) break;
      continue;
    }
    if (atk !== moveType) continue;
    const apply = (targetType: number) => {
      if (def !== targetType) return;
      effectiveness *= mulTenths / 10;
      if (mulTenths === 0) {
        dmg = 0;
        immune = true;
      } else {
        if (mulTenths > 10) se = true;
        if (mulTenths < 10) nve = true;
        dmg = Math.floor((dmg * mulTenths) / 10);
        if (dmg === 0) dmg = 1;
      }
    };
    apply(t1);
    if (t2 !== t1) apply(t2);
  }

  if (immune) {
    return { damage: 0, effectiveness: 0, wonderGuardBlocked: false };
  }
  // Wonder Guard only allows purely super-effective hits (SE && !NVE)
  if (defAbility === ABILITY.WONDER_GUARD && !(se && !nve)) {
    return { damage: 0, effectiveness: 0, wonderGuardBlocked: true };
  }
  return { damage: dmg, effectiveness, wonderGuardBlocked: false };
}

export function getExpForLevel(db: FireRedDatabase, speciesSlug: string, level: number): number {
  const sp = db.species[speciesSlug];
  if (!sp) return 0;
  const clamped = Math.max(1, Math.min(100, level));
  return db.experienceTables[sp.growthRate]?.[clamped] ?? clamped ** 3;
}

export function getLevelFromExp(db: FireRedDatabase, speciesSlug: string, exp: number): number {
  const sp = db.species[speciesSlug];
  if (!sp) return 1;
  const tbl = db.experienceTables[sp.growthRate];
  if (!tbl) return 1;
  let level = 1;
  while (level <= 100 && tbl[level] <= exp) {
    level += 1;
  }
  return Math.max(1, level - 1);
}

export function getExpProgressPct(db: FireRedDatabase, mon: MonInstance): number {
  const curLvlExp = getExpForLevel(db, mon.species, mon.level);
  const nextLvlExp = getExpForLevel(db, mon.species, Math.min(100, mon.level + 1));
  const span = nextLvlExp - curLvlExp;
  if (span <= 0) return 100;
  return Math.max(0, Math.min(100, Math.round(((mon.exp - curLvlExp) / span) * 100)));
}

/**
 * Port of CalculateMonStats + ModifyStatByNature (pokefirered/src/pokemon.c).
 * Mutates `mon` in place (same contract as the original engine method).
 */
export function recalculateStats(db: FireRedDatabase, mon: MonInstance, preserveHpDelta = true): void {
  const sp = db.species[mon.species];
  if (!sp) return;

  const oldMaxHp = mon.maxHp;
  const level = mon.level;
  let newMaxHp: number;
  if (mon.species === 'shedinja') {
    newMaxHp = 1;
  } else {
    const n = 2 * sp.baseStats[0] + mon.ivs[0];
    newMaxHp = Math.floor(((n + Math.floor(mon.evs[0] / 4)) * level) / 100) + level + 10;
  }

  const calcOther = (statIdx: 1 | 2 | 3 | 4 | 5): number => {
    const base = sp.baseStats[statIdx];
    const iv = mon.ivs[statIdx];
    const ev = mon.evs[statIdx];
    let val = Math.floor(((2 * base + iv + Math.floor(ev / 4)) * level) / 100) + 5;
    const mod = db.natures[mon.nature]?.mods[statIdx - 1] ?? 0;
    if (mod > 0) val = Math.floor((val * 110) / 100);
    else if (mod < 0) val = Math.floor((val * 90) / 100);
    return val;
  };

  mon.maxHp = newMaxHp;
  mon.atk = calcOther(1);
  mon.def = calcOther(2);
  mon.spd = calcOther(3);
  mon.spAtk = calcOther(4);
  mon.spDef = calcOther(5);

  if (!preserveHpDelta || oldMaxHp <= 0) {
    mon.hp = newMaxHp;
  } else if (mon.hp > 0) {
    mon.hp = Math.max(1, Math.min(newMaxHp, mon.hp + (newMaxHp - oldMaxHp)));
  }
}

export function effectiveSpeed(db: FireRedDatabase, mon: MonInstance): number {
  let spd = applyStatStage(db, mon.spd, mon.statStages[3]);
  if (mon.status === 'par') spd = Math.floor(spd / 4);
  return spd;
}

export function effectiveBattleSpeed(
  db: FireRedDatabase,
  mon: MonInstance,
  ability: number,
  opts?: { weather?: WeatherKind; weatherActive?: boolean; badgeBoost?: boolean }
): number {
  let mult = 1;
  if (opts?.weatherActive !== false) {
    if (ability === CONST_ABILITY.ABILITY_SWIFT_SWIM && opts?.weather === 'rain') mult = 2;
    else if (ability === CONST_ABILITY.ABILITY_CHLOROPHYLL && opts?.weather === 'sun') mult = 2;
  }
  let spd = applyStatStage(db, mon.spd * mult, mon.statStages[3]);
  if (opts?.badgeBoost) spd = Math.floor((spd * 110) / 100);
  if (mon.heldItem === 'macho_brace') spd = Math.floor(spd / 2);
  if (mon.status === 'par') spd = Math.floor(spd / 4);
  return spd;
}

/**
 * Port of GetWhoStrikesFirst (pokefirered/src/battle_main.c:3500-3621).
 * Returns true if `a` acts before `b`.
 */
export function whoGoesFirst(
  db: FireRedDatabase,
  a: MonInstance,
  moveA: MonMoveSlot,
  b: MonInstance,
  moveB: MonMoveSlot,
  rng: Rng
): boolean {
  if (moveA.priority !== moveB.priority) {
    return moveA.priority > moveB.priority;
  }
  const spdA = effectiveSpeed(db, a);
  const spdB = effectiveSpeed(db, b);
  if (spdA !== spdB) return spdA > spdB;
  return rng.next() < 0.5;
}

/** Authentic GetWhoStrikesFirst with Quick Claw, Swift Swim/Chlorophyll, Macho Brace & badge option. */
export function whoGoesFirstAuthentic(
  db: FireRedDatabase,
  a: { mon: MonInstance; move: MonMoveSlot; ability: number; badgeBoost?: boolean },
  b: { mon: MonInstance; move: MonMoveSlot; ability: number; badgeBoost?: boolean },
  opts: { weather: WeatherKind; weatherActive: boolean },
  rng: Rng
): boolean {
  if (a.move.priority !== b.move.priority) {
    return a.move.priority > b.move.priority;
  }
  const quickA = a.mon.heldItem === 'quick_claw' && rng.next() < 0.2;
  const quickB = b.mon.heldItem === 'quick_claw' && rng.next() < 0.2;
  const spdA = quickA
    ? 0xffffffff
    : effectiveBattleSpeed(db, a.mon, a.ability, { ...opts, badgeBoost: a.badgeBoost });
  const spdB = quickB
    ? 0xffffffff
    : effectiveBattleSpeed(db, b.mon, b.ability, { ...opts, badgeBoost: b.badgeBoost });
  if (spdA !== spdB) return spdA > spdB;
  return rng.next() < 0.5;
}
