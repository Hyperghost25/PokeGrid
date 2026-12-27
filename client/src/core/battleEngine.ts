import type { FireRedDatabase, MonInstance, MonMoveSlot, StatusCondition } from '../data/fireredTypes.ts';
import { ABILITY } from '../data/fireredConstants.ts';
import { TYPE } from '../data/fireredTypes.ts';
import type { BattleSide, BattleVisualEvent, WeatherKind } from './battleEvents.ts';
import {
  getEffectiveAbility,
  weatherHasEffect,
  type BattleFieldState,
  type BattlerVolatile,
} from './battleField.ts';
import { randomInt, type Rng } from './rng.ts';
import {
  applyStatStage,
  getAccuracyStageRatio,
  isTypePhysical,
  modulateDamageByType,
} from './stats.ts';

const SOUND_MOVE_SLUGS = new Set([
  'growl',
  'roar',
  'sing',
  'supersonic',
  'screech',
  'snore',
  'perish_song',
  'heal_bell',
  'uproar',
  'hyper_voice',
  'metal_sound',
  'grass_whistle',
]);

const CRIT_DENOMS = [16, 8, 4, 3, 2] as const;
const PROTECT_RATES = [65535, 32767, 16383, 8191] as const;

const HOLD_TYPE_BOOST: Record<string, number> = {
  silk_scarf: TYPE.NORMAL,
  black_belt: TYPE.FIGHTING,
  sharp_beak: TYPE.FLYING,
  poison_barb: TYPE.POISON,
  soft_sand: TYPE.GROUND,
  hard_stone: TYPE.ROCK,
  silver_powder: TYPE.BUG,
  spell_tag: TYPE.GHOST,
  metal_coat: TYPE.STEEL,
  charcoal: TYPE.FIRE,
  mystic_water: TYPE.WATER,
  miracle_seed: TYPE.GRASS,
  magnet: TYPE.ELECTRIC,
  twisted_spoon: TYPE.PSYCHIC,
  never_melt_ice: TYPE.ICE,
  dragon_fang: TYPE.DRAGON,
  black_glasses: TYPE.DARK,
  sea_incense: TYPE.WATER,
};

const SEMI_INVULN_BYPASS: Record<string, ReadonlyArray<string>> = {
  air: ['thunder', 'gust', 'twister', 'sky_uppercut'],
  ground: ['earthquake', 'magnitude'],
  water: ['surf', 'whirlpool'],
};

const HIDDEN_POWER_TYPES = [
  TYPE.FIGHTING,
  TYPE.FLYING,
  TYPE.POISON,
  TYPE.GROUND,
  TYPE.ROCK,
  TYPE.BUG,
  TYPE.GHOST,
  TYPE.STEEL,
  TYPE.FIRE,
  TYPE.WATER,
  TYPE.GRASS,
  TYPE.ELECTRIC,
  TYPE.PSYCHIC,
  TYPE.ICE,
  TYPE.DRAGON,
  TYPE.DARK,
] as const;

const MAGNITUDE_TABLE: ReadonlyArray<{ weight: number; level: number; power: number }> = [
  { weight: 5, level: 4, power: 10 },
  { weight: 10, level: 5, power: 30 },
  { weight: 20, level: 6, power: 50 },
  { weight: 30, level: 7, power: 70 },
  { weight: 20, level: 8, power: 90 },
  { weight: 10, level: 9, power: 110 },
  { weight: 5, level: 10, power: 150 },
];

const STATUS_CURE_BERRY: Record<string, StatusCondition | 'all'> = {
  cheri_berry: 'par',
  chesto_berry: 'slp',
  pecha_berry: 'psn',
  rawst_berry: 'brn',
  aspear_berry: 'frz',
  lum_berry: 'all',
};

export function isSoundMove(move: MonMoveSlot): boolean {
  return SOUND_MOVE_SLUGS.has(move.slug);
}

export function getStruggleMove(db: FireRedDatabase): MonMoveSlot {
  const mv = db.moves['165'];
  if (mv) {
    return {
      moveId: mv.id,
      slug: mv.slug,
      name: mv.name,
      type: TYPE.NORMAL,
      typeName: 'NORMAL',
      power: mv.power || 50,
      accuracy: 0,
      pp: 1,
      maxPp: 1,
      priority: 0,
      effectName: mv.effectName,
      secondaryEffectChance: 0,
      flags: mv.flags ?? ['contact'],
      target: 'selected',
    };
  }
  return {
    moveId: 165,
    slug: 'struggle',
    name: 'STRUGGLE',
    type: TYPE.NORMAL,
    typeName: 'NORMAL',
    power: 50,
    accuracy: 0,
    pp: 1,
    maxPp: 1,
    priority: 0,
    effectName: 'EFFECT_RECOIL',
    secondaryEffectChance: 0,
    flags: ['contact'],
    target: 'selected',
  };
}

function makeMoveAnimEvent(db: FireRedDatabase, side: BattleSide, move: MonMoveSlot): BattleVisualEvent {
  const hint = db.moveAnims?.[String(move.moveId)];
  return {
    type: 'moveAnim',
    side,
    moveId: move.moveId,
    moveName: move.name,
    moveType: move.type,
    archetype: hint?.archetype ?? (move.power > 0 ? 'impact' : 'screen'),
    tags: hint?.tags ?? [],
    monMove: hint?.monMove ?? (move.power > 0 ? 'lunge' : null),
    targetSide: hint?.targetSide ?? true,
    se: hint?.se ?? null,
    bgTint: hint?.bgTint ?? null,
    durationFrames: hint?.durationFrames ?? 24,
  };
}

function applyHpDelta(
  mon: MonInstance,
  side: BattleSide,
  delta: number,
  events: BattleVisualEvent[]
): number {
  const fromHp = mon.hp;
  const toHp = Math.max(0, Math.min(mon.maxHp, mon.hp + delta));
  mon.hp = toHp;
  if (toHp === 0) mon.status = 'fnt';
  if (toHp < fromHp) {
    events.push({ type: 'hpDrain', side, fromHp, toHp, maxHp: mon.maxHp });
  } else if (toHp > fromHp) {
    events.push({ type: 'heal', side, fromHp, toHp, maxHp: mon.maxHp });
  }
  return Math.abs(toHp - fromHp);
}

function canInflictStatus(
  mon: MonInstance,
  vol: BattlerVolatile,
  sideTimers: { safeguardTurns: number },
  status: Exclude<StatusCondition, 'ok' | 'fnt'>,
  weather: WeatherKind,
  weatherActive: boolean
): string | null {
  if (mon.status !== 'ok') return `${mon.name} is already affected by a status condition!`;
  if (vol.substituteHp > 0) return 'But it failed!';
  if (sideTimers.safeguardTurns > 0) return `${mon.name} is protected by SAFEGUARD!`;
  const ab = getEffectiveAbility(mon, vol);
  if (status === 'psn') {
    if (mon.types.includes(TYPE.POISON) || mon.types.includes(TYPE.STEEL)) return `It doesn't affect ${mon.name}...`;
    if (ab === ABILITY.ABILITY_IMMUNITY) return `${mon.name}'s IMMUNITY prevents poisoning!`;
  } else if (status === 'brn') {
    if (mon.types.includes(TYPE.FIRE)) return `It doesn't affect ${mon.name}...`;
    if (ab === ABILITY.ABILITY_WATER_VEIL) return `${mon.name}'s WATER VEIL prevents burns!`;
  } else if (status === 'par') {
    if (ab === ABILITY.ABILITY_LIMBER) return `${mon.name}'s LIMBER prevents paralysis!`;
  } else if (status === 'slp') {
    if (ab === ABILITY.ABILITY_INSOMNIA || ab === ABILITY.ABILITY_VITAL_SPIRIT) {
      return `${mon.name} stayed awake!`;
    }
  } else if (status === 'frz') {
    if (mon.types.includes(TYPE.ICE)) return `It doesn't affect ${mon.name}...`;
    if (ab === ABILITY.ABILITY_MAGMA_ARMOR) return `${mon.name}'s MAGMA ARMOR prevents freezing!`;
    if (weatherActive && weather === 'sun') return 'But it failed!';
  }
  return null;
}

function checkStatusBerryCure(
  mon: MonInstance,
  vol: BattlerVolatile,
  side: BattleSide,
  events: BattleVisualEvent[]
): void {
  if (!mon.heldItem || mon.hp <= 0) return;
  const cure = STATUS_CURE_BERRY[mon.heldItem];
  if (cure && ((cure === 'all' && (mon.status !== 'ok' || vol.confusedTurns > 0)) || mon.status === cure)) {
    const itemName = mon.heldItem.replace(/_/g, ' ').toUpperCase();
    mon.heldItem = null;
    if (cure === 'all' || mon.status === cure) {
      mon.status = 'ok';
      mon.sleepTurns = 0;
      mon.toxicCounter = 0;
    }
    if (cure === 'all') vol.confusedTurns = 0;
    events.push({ type: 'message', text: `${mon.name}'s ${itemName} cured its status!` });
    return;
  }
  if ((mon.heldItem === 'sitrus_berry' || mon.heldItem === 'oran_berry') && mon.hp <= Math.floor(mon.maxHp / 2)) {
    const healAmt = mon.heldItem === 'sitrus_berry' ? 30 : 10;
    const itemName = mon.heldItem === 'sitrus_berry' ? 'SITRUS BERRY' : 'ORAN BERRY';
    mon.heldItem = null;
    applyHpDelta(mon, side, healAmt, events);
    events.push({ type: 'message', text: `${mon.name} restored HP using its ${itemName}!` });
  }
}

export function applyStatStageChange(
  db: FireRedDatabase,
  target: MonInstance,
  targetVol: BattlerVolatile,
  targetSide: BattleSide,
  statIdx: 1 | 2 | 3 | 4 | 5 | 6 | 7,
  delta: number,
  isSelfInflicted: boolean,
  mistTurns: number,
  events: BattleVisualEvent[]
): boolean {
  const labels = ['', 'ATTACK', 'DEFENSE', 'SPEED', 'SP. ATK', 'SP. DEF', 'ACCURACY', 'EVASION'];
  const ab = getEffectiveAbility(target, targetVol);

  if (!isSelfInflicted && delta < 0) {
    if (targetVol.substituteHp > 0) {
      events.push({ type: 'message', text: 'But it failed!' });
      return false;
    }
    if (mistTurns > 0) {
      events.push({ type: 'message', text: `${target.name} is protected by MIST!` });
      return false;
    }
    if (
      ab === ABILITY.ABILITY_CLEAR_BODY ||
      ab === ABILITY.ABILITY_WHITE_SMOKE ||
      (statIdx === 1 && ab === ABILITY.ABILITY_HYPER_CUTTER) ||
      (statIdx === 6 && ab === ABILITY.ABILITY_KEEN_EYE)
    ) {
      const abName = db.abilities?.[String(ab)]?.name ?? 'ability';
      events.push({ type: 'message', text: `${target.name}'s ${abName} prevents stat loss!` });
      return false;
    }
  }

  const cur =
    statIdx === 6
      ? targetVol.accStage
      : statIdx === 7
        ? targetVol.evasionStage
        : target.statStages[statIdx];
  const next = Math.max(0, Math.min(12, cur + delta));
  if (next === cur) {
    events.push({
      type: 'message',
      text: `${target.name}'s ${labels[statIdx]} won't go ${delta > 0 ? 'higher' : 'lower'}!`,
    });
    return false;
  }

  if (statIdx === 6) targetVol.accStage = next;
  else if (statIdx === 7) targetVol.evasionStage = next;
  else target.statStages[statIdx] = next;

  const sharply = Math.abs(delta) >= 2;
  events.push({ type: 'statAnim', side: targetSide, direction: delta > 0 ? 'up' : 'down', sharply });
  events.push({
    type: 'message',
    text: `${target.name}'s ${labels[statIdx]} ${sharply ? (delta > 0 ? 'sharply rose' : 'harshly fell') : delta > 0 ? 'rose' : 'fell'}!`,
  });

  if (target.heldItem === 'white_herb' && next < 6) {
    if (statIdx === 6) targetVol.accStage = 6;
    else if (statIdx === 7) targetVol.evasionStage = 6;
    else target.statStages[statIdx] = 6;
    target.heldItem = null;
    events.push({ type: 'statAnim', side: targetSide, direction: 'up', sharply: false });
    events.push({ type: 'message', text: `${target.name} restored its stats using WHITE HERB!` });
  }
  return true;
}

/** Port of AtkCanceller_UnableToUseMove (battle_util.c:1253-1540). Returns true if the battler CAN act. */
export function resolvePreMove(
  db: FireRedDatabase,
  attacker: MonInstance,
  atkVol: BattlerVolatile,
  atkSide: BattleSide,
  move: MonMoveSlot,
  field: BattleFieldState,
  rng: Rng,
  events: BattleVisualEvent[]
): boolean {
  const ab = getEffectiveAbility(attacker, atkVol);

  // Sleep
  if (attacker.status === 'slp') {
    const dec = ab === ABILITY.ABILITY_EARLY_BIRD ? 2 : 1;
    attacker.sleepTurns = Math.max(0, attacker.sleepTurns - dec);
    if (attacker.sleepTurns > 0) {
      events.push({ type: 'statusAnim', side: atkSide, status: 'slp' });
      events.push({ type: 'message', text: `${attacker.name} is fast asleep.` });
      if (move.slug !== 'snore' && move.slug !== 'sleep_talk') return false;
    } else {
      attacker.status = 'ok';
      atkVol.nightmare = false;
      events.push({ type: 'message', text: `${attacker.name} woke up!` });
    }
  }

  // Freeze
  if (attacker.status === 'frz') {
    if (move.effectName === 'EFFECT_THAW_HIT' || rng.next() < 0.2) {
      attacker.status = 'ok';
      events.push({ type: 'message', text: `${attacker.name} thawed out!` });
    } else {
      events.push({ type: 'statusAnim', side: atkSide, status: 'frz' });
      events.push({ type: 'message', text: `${attacker.name} is frozen solid!` });
      return false;
    }
  }

  // Truant
  if (ab === ABILITY.ABILITY_TRUANT) {
    const resting = atkVol.truantRest;
    atkVol.truantRest = !atkVol.truantRest;
    if (resting) {
      events.push({ type: 'message', text: `${attacker.name} is loafing around!` });
      return false;
    }
  }

  // Recharge (Hyper Beam etc.)
  if (atkVol.recharging) {
    atkVol.recharging = false;
    events.push({ type: 'message', text: `${attacker.name} must recharge!` });
    return false;
  }

  // Flinch
  if (atkVol.flinched) {
    atkVol.flinched = false;
    if (ab !== ABILITY.ABILITY_INNER_FOCUS) {
      events.push({ type: 'message', text: `${attacker.name} flinched!` });
      return false;
    }
  }

  // Disable / Taunt
  if (atkVol.disabledMoveId === move.moveId && atkVol.disabledTurns > 0) {
    events.push({ type: 'message', text: `${attacker.name}'s ${move.name} is disabled!` });
    return false;
  }
  if (atkVol.tauntTurns > 0 && move.power === 0) {
    events.push({ type: 'message', text: `${attacker.name} can't use ${move.name} after the TAUNT!` });
    return false;
  }

  // Confusion (2-5 turns, 50% 40-power typeless self-hit)
  if (atkVol.confusedTurns > 0) {
    atkVol.confusedTurns -= 1;
    if (atkVol.confusedTurns === 0) {
      events.push({ type: 'message', text: `${attacker.name} snapped out of confusion!` });
    } else {
      events.push({ type: 'statusAnim', side: atkSide, status: 'confuse' });
      events.push({ type: 'message', text: `${attacker.name} is confused!` });
      if (rng.next() < 0.5) {
        let atkStat = attacker.atk;
        if (ab === ABILITY.ABILITY_HUGE_POWER || ab === ABILITY.ABILITY_PURE_POWER) atkStat *= 2;
        if (ab === ABILITY.ABILITY_HUSTLE) atkStat = Math.floor((atkStat * 150) / 100);
        if (ab === ABILITY.ABILITY_GUTS && attacker.status !== 'ok') atkStat = Math.floor((atkStat * 150) / 100);
        const effAtk = applyStatStage(db, atkStat, attacker.statStages[1]);
        const effDef = Math.max(1, applyStatStage(db, attacker.def, attacker.statStages[2]));
        let dmg = Math.floor(Math.floor((effAtk * 40 * (Math.floor((2 * attacker.level) / 5) + 2)) / effDef) / 50);
        if (attacker.status === 'brn' && ab !== ABILITY.ABILITY_GUTS) dmg = Math.floor(dmg / 2);
        dmg = Math.max(1, dmg + 2);
        applyHpDelta(attacker, atkSide, -dmg, events);
        events.push({ type: 'message', text: 'It hurt itself in its confusion!' });
        if (attacker.hp === 0) {
          events.push({ type: 'cry', side: atkSide, species: attacker.species, mode: 'faint' });
          events.push({ type: 'faint', side: atkSide, species: attacker.species, name: attacker.name });
        }
        return false;
      }
    }
  }

  // Paralysis (25%)
  if (attacker.status === 'par' && rng.next() < 0.25) {
    events.push({ type: 'statusAnim', side: atkSide, status: 'par' });
    events.push({ type: 'message', text: `${attacker.name} is paralyzed! It can't move!` });
    return false;
  }

  // Infatuation (50%)
  if (atkVol.infatuated) {
    events.push({ type: 'message', text: `${attacker.name} is in love!` });
    if (rng.next() < 0.5) {
      events.push({ type: 'message', text: `${attacker.name} is immobilized by love!` });
      return false;
    }
  }

  // Focus Punch interrupt
  if (move.effectName === 'EFFECT_FOCUS_PUNCH' && (atkVol.physicalDmgTaken > 0 || atkVol.specialDmgTaken > 0)) {
    events.push({ type: 'message', text: `${attacker.name} lost its focus and couldn't move!` });
    return false;
  }

  // Bide release / store
  if (atkVol.bideTurns > 0) {
    atkVol.bideTurns -= 1;
    if (atkVol.bideTurns > 0) {
      events.push({ type: 'message', text: `${attacker.name} is storing energy!` });
      return false;
    }
  }

  // Check weather active flag (used later)
  void field;
  return true;
}

/** Port of Cmd_accuracycheck & AccuracyCalcHelper. */
export function resolveAccuracyCheck(
  attacker: MonInstance,
  atkVol: BattlerVolatile,
  defender: MonInstance,
  defVol: BattlerVolatile,
  move: MonMoveSlot,
  field: BattleFieldState,
  weatherActive: boolean,
  rng: Rng
): boolean {
  if (atkVol.lockOnTurns > 0) {
    atkVol.lockOnTurns = 0;
    return true;
  }
  if (defVol.semiInvulnerable) {
    const bypass = SEMI_INVULN_BYPASS[defVol.semiInvulnerable] ?? [];
    if (!bypass.includes(move.slug)) return false;
  }
  if (move.effectName === 'EFFECT_THUNDER' && weatherActive && field.weather === 'rain') return true;
  if (move.accuracy === 0 || move.effectName === 'EFFECT_ALWAYS_HIT' || move.effectName === 'EFFECT_VITAL_THROW') {
    return true;
  }

  if (move.effectName === 'EFFECT_OHKO') {
    const defAb = getEffectiveAbility(defender, defVol);
    if (defAb === ABILITY.ABILITY_STURDY || attacker.level < defender.level) return false;
    const ohkoAcc = move.accuracy + (attacker.level - defender.level);
    return randomInt(rng, 100) + 1 < ohkoAcc;
  }

  const moveAcc = move.effectName === 'EFFECT_THUNDER' && weatherActive && field.weather === 'sun' ? 50 : move.accuracy;
  const evStage = atkVol.foresight ? 6 : defVol.evasionStage;
  const buff = Math.max(0, Math.min(12, atkVol.accStage + 6 - evStage));
  const [num, den] = getAccuracyStageRatio(buff);
  let calc = Math.floor((num * moveAcc) / den);

  const atkAb = getEffectiveAbility(attacker, atkVol);
  const defAb = getEffectiveAbility(defender, defVol);
  if (atkAb === ABILITY.ABILITY_COMPOUND_EYES) calc = Math.floor((calc * 130) / 100);
  if (defAb === ABILITY.ABILITY_SAND_VEIL && weatherActive && field.weather === 'sandstorm') {
    calc = Math.floor((calc * 80) / 100);
  }
  if (atkAb === ABILITY.ABILITY_HUSTLE && isTypePhysical(move.type)) {
    calc = Math.floor((calc * 80) / 100);
  }
  if (defender.heldItem === 'bright_powder' || defender.heldItem === 'lax_incense') {
    calc = Math.floor((calc * 90) / 100);
  }
  return randomInt(rng, 100) + 1 <= calc;
}

function getEffectiveMovePower(
  db: FireRedDatabase,
  attacker: MonInstance,
  atkVol: BattlerVolatile,
  defender: MonInstance,
  defVol: BattlerVolatile,
  move: MonMoveSlot,
  field: BattleFieldState,
  weatherActive: boolean,
  rng: Rng,
  events?: BattleVisualEvent[]
): { power: number; type: number; dmgMult: number } {
  let power = move.power;
  let type = move.type;
  let dmgMult = 1;

  if (move.effectName === 'EFFECT_HIDDEN_POWER') {
    const ivOrder = [0, 1, 2, 3, 4, 5]; // hp, atk, def, spd, spatk, spdef
    let typeBits = 0;
    let powerBits = 0;
    for (let i = 0; i < 6; i++) {
      const iv = attacker.ivs[ivOrder[i]] ?? 0;
      if (iv & 1) typeBits |= 1 << i;
      if ((iv >> 1) & 1) powerBits |= 1 << i;
    }
    type = HIDDEN_POWER_TYPES[Math.floor((typeBits * 15) / 63)] ?? TYPE.FIGHTING;
    power = 30 + Math.floor((powerBits * 40) / 63);
  } else if (move.effectName === 'EFFECT_MAGNITUDE') {
    let roll = randomInt(rng, 100);
    let chosen = MAGNITUDE_TABLE[3];
    for (const entry of MAGNITUDE_TABLE) {
      roll -= entry.weight;
      if (roll < 0) {
        chosen = entry;
        break;
      }
    }
    power = chosen.power;
    events?.push({ type: 'message', text: `MAGNITUDE ${chosen.level}!` });
    if (defVol.semiInvulnerable === 'ground') dmgMult = 2;
  } else if (move.effectName === 'EFFECT_EARTHQUAKE' && defVol.semiInvulnerable === 'ground') {
    dmgMult = 2;
  } else if ((move.effectName === 'EFFECT_GUST' || move.effectName === 'EFFECT_TWISTER') && defVol.semiInvulnerable === 'air') {
    dmgMult = 2;
  } else if (move.effectName === 'EFFECT_FLINCH_MINIMIZE_HIT' && defVol.minimized) {
    dmgMult = 2;
  } else if (move.effectName === 'EFFECT_REVENGE' && (atkVol.physicalDmgTaken > 0 || atkVol.specialDmgTaken > 0)) {
    power *= 2;
  } else if (move.effectName === 'EFFECT_ROLLOUT') {
    power = 30 * 2 ** Math.min(4, atkVol.rolloutCount) * (atkVol.defenseCurl ? 2 : 1);
  } else if (move.effectName === 'EFFECT_FURY_CUTTER') {
    power = Math.min(160, 10 * 2 ** Math.min(4, atkVol.furyCutterCount));
  } else if (move.effectName === 'EFFECT_SPIT_UP') {
    power = Math.max(0, atkVol.stockpileCount * 100);
  } else if (move.effectName === 'EFFECT_WEATHER_BALL') {
    if (weatherActive && field.weather === 'rain') {
      power = 100;
      type = TYPE.WATER;
    } else if (weatherActive && field.weather === 'sun') {
      power = 100;
      type = TYPE.FIRE;
    } else if (weatherActive && field.weather === 'sandstorm') {
      power = 100;
      type = TYPE.ROCK;
    } else if (weatherActive && field.weather === 'hail') {
      power = 100;
      type = TYPE.ICE;
    }
  } else if (move.effectName === 'EFFECT_ERUPTION') {
    power = Math.max(1, Math.floor((150 * attacker.hp) / Math.max(1, attacker.maxHp)));
  } else if (move.effectName === 'EFFECT_FLAIL') {
    const p = Math.floor((48 * attacker.hp) / Math.max(1, attacker.maxHp));
    power = p <= 1 ? 200 : p <= 4 ? 150 : p <= 9 ? 100 : p <= 16 ? 80 : p <= 32 ? 40 : 20;
  } else if (move.effectName === 'EFFECT_RETURN') {
    power = Math.max(1, Math.floor(((attacker.friendship ?? 70) * 10) / 25));
  } else if (move.effectName === 'EFFECT_FRUSTRATION') {
    power = Math.max(1, Math.floor(((255 - (attacker.friendship ?? 70)) * 10) / 25));
  } else if (move.effectName === 'EFFECT_FACADE' && ['psn', 'brn', 'par'].includes(attacker.status)) {
    power *= 2;
  } else if (move.effectName === 'EFFECT_SMELLINGSALT' && defender.status === 'par') {
    power *= 2;
  } else if (move.effectName === 'EFFECT_LOW_KICK') {
    const w = db.species[defender.species]?.pokedex?.weight ?? 300;
    power = w < 100 ? 20 : w < 250 ? 40 : w < 500 ? 60 : w < 1000 ? 80 : w < 2000 ? 100 : 120;
  }

  return { power, type, dmgMult };
}

/** Port of CalculateBaseDamage + Cmd_damagecalc + Cmd_typecalc + Cmd_adjustnormaldamage. */
export function calculateAuthenticHitDamage(
  db: FireRedDatabase,
  attacker: MonInstance,
  atkVol: BattlerVolatile,
  defender: MonInstance,
  defVol: BattlerVolatile,
  defSideTimers: { reflectTurns: number; lightScreenTurns: number },
  move: MonMoveSlot,
  field: BattleFieldState,
  weatherActive: boolean,
  rng: Rng,
  overridePower?: number,
  dmgMultiplier = 1,
  events?: BattleVisualEvent[]
): { damage: number; isCrit: boolean; effectiveness: number; wonderGuardBlocked: boolean; isPhysical: boolean; effectiveType: number } {
  const effPow = getEffectiveMovePower(db, attacker, atkVol, defender, defVol, move, field, weatherActive, rng, events);
  let power = overridePower ?? effPow.power;
  const type = effPow.type;
  const totalMult = dmgMultiplier * effPow.dmgMult;
  const atkAb = getEffectiveAbility(attacker, atkVol);
  const defAb = getEffectiveAbility(defender, defVol);

  // Crit calculation
  let critStage = 0;
  if (atkVol.focusEnergy) critStage += 2;
  if (
    ['EFFECT_HIGH_CRITICAL', 'EFFECT_SKY_ATTACK', 'EFFECT_BLAZE_KICK', 'EFFECT_POISON_TAIL'].includes(
      move.effectName
    )
  ) {
    critStage += 1;
  }
  if (attacker.heldItem === 'scope_lens') critStage += 1;
  if (
    (attacker.heldItem === 'lucky_punch' && attacker.species === 'chansey') ||
    (attacker.heldItem === 'stick' && attacker.species === 'farfetchd')
  ) {
    critStage += 2;
  }
  const critImmune = defAb === ABILITY.ABILITY_BATTLE_ARMOR || defAb === ABILITY.ABILITY_SHELL_ARMOR;
  const critDenom = CRIT_DENOMS[Math.min(4, critStage)];
  const isCrit = !critImmune && move.slug !== 'struggle' && randomInt(rng, critDenom) === 0;
  const critMult = isCrit ? 2 : 1;

  // Pre-stage stat modifiers
  let atk = attacker.atk;
  let def = defender.def;
  let spAtk = attacker.spAtk;
  let spDef = defender.spDef;

  if (atkAb === ABILITY.ABILITY_HUGE_POWER || atkAb === ABILITY.ABILITY_PURE_POWER) atk *= 2;
  const boostType = attacker.heldItem ? HOLD_TYPE_BOOST[attacker.heldItem] : undefined;
  if (boostType === type) {
    if (isTypePhysical(type)) atk = Math.floor((atk * 110) / 100);
    else spAtk = Math.floor((spAtk * 110) / 100);
  }
  if (attacker.heldItem === 'choice_band') atk = Math.floor((atk * 150) / 100);
  if (attacker.heldItem === 'soul_dew' && (attacker.species === 'latias' || attacker.species === 'latios')) {
    spAtk = Math.floor((spAtk * 150) / 100);
  }
  if (defender.heldItem === 'soul_dew' && (defender.species === 'latias' || defender.species === 'latios')) {
    spDef = Math.floor((spDef * 150) / 100);
  }
  if (attacker.heldItem === 'deep_sea_tooth' && attacker.species === 'clamperl') spAtk *= 2;
  if (defender.heldItem === 'deep_sea_scale' && defender.species === 'clamperl') spDef *= 2;
  if (attacker.heldItem === 'light_ball' && attacker.species === 'pikachu') spAtk *= 2;
  if (attacker.heldItem === 'thick_club' && (attacker.species === 'cubone' || attacker.species === 'marowak')) {
    atk *= 2;
  }
  if (defender.heldItem === 'metal_powder' && defender.species === 'ditto') def *= 2;
  if (defAb === ABILITY.ABILITY_THICK_FAT && (type === TYPE.FIRE || type === TYPE.ICE)) spAtk = Math.floor(spAtk / 2);
  if (atkAb === ABILITY.ABILITY_HUSTLE) atk = Math.floor((atk * 150) / 100);
  if (atkAb === ABILITY.ABILITY_GUTS && attacker.status !== 'ok') atk = Math.floor((atk * 150) / 100);
  if (defAb === ABILITY.ABILITY_MARVEL_SCALE && defender.status !== 'ok') def = Math.floor((def * 150) / 100);

  if ((atkVol.mudSport || defVol.mudSport) && type === TYPE.ELECTRIC) power = Math.max(1, Math.floor(power / 2));
  if ((atkVol.waterSport || defVol.waterSport) && type === TYPE.FIRE) power = Math.max(1, Math.floor(power / 2));

  if (
    attacker.hp <= Math.floor(attacker.maxHp / 3) &&
    ((type === TYPE.GRASS && atkAb === ABILITY.ABILITY_OVERGROW) ||
      (type === TYPE.FIRE && atkAb === ABILITY.ABILITY_BLAZE) ||
      (type === TYPE.WATER && atkAb === ABILITY.ABILITY_TORRENT) ||
      (type === TYPE.BUG && atkAb === ABILITY.ABILITY_SWARM))
  ) {
    power = Math.floor((150 * power) / 100);
  }
  if (move.effectName === 'EFFECT_EXPLOSION') def = Math.max(1, Math.floor(def / 2));

  const physical = isTypePhysical(type);
  let baseDamage = 0;

  if (physical) {
    const effAtk = isCrit && attacker.statStages[1] < 6 ? atk : applyStatStage(db, atk, attacker.statStages[1]);
    const effDef = Math.max(
      1,
      isCrit && defender.statStages[2] > 6 ? def : applyStatStage(db, def, defender.statStages[2])
    );
    baseDamage = Math.floor(Math.floor((effAtk * power * (Math.floor((2 * attacker.level) / 5) + 2)) / effDef) / 50);
    if (attacker.status === 'brn' && atkAb !== ABILITY.ABILITY_GUTS) baseDamage = Math.floor(baseDamage / 2);
    if (defSideTimers.reflectTurns > 0 && !isCrit) baseDamage = Math.floor(baseDamage / 2);
    if (baseDamage === 0) baseDamage = 1;
  } else {
    const effSpAtk = isCrit && attacker.statStages[4] < 6 ? spAtk : applyStatStage(db, spAtk, attacker.statStages[4]);
    const effSpDef = Math.max(
      1,
      isCrit && defender.statStages[5] > 6 ? spDef : applyStatStage(db, spDef, defender.statStages[5])
    );
    baseDamage = Math.floor(Math.floor((effSpAtk * power * (Math.floor((2 * attacker.level) / 5) + 2)) / effSpDef) / 50);
    if (defSideTimers.lightScreenTurns > 0 && !isCrit) baseDamage = Math.floor(baseDamage / 2);
    if (weatherActive) {
      if (field.weather === 'rain') {
        if (type === TYPE.FIRE) baseDamage = Math.floor(baseDamage / 2);
        else if (type === TYPE.WATER) baseDamage = Math.floor((15 * baseDamage) / 10);
      } else if (field.weather === 'sun') {
        if (type === TYPE.FIRE) baseDamage = Math.floor((15 * baseDamage) / 10);
        else if (type === TYPE.WATER) baseDamage = Math.floor(baseDamage / 2);
      }
      if (move.effectName === 'EFFECT_SOLAR_BEAM' && field.weather !== 'sun' && field.weather !== 'none') {
        baseDamage = Math.floor(baseDamage / 2);
      }
    }
    if (atkVol.flashFire && type === TYPE.FIRE) baseDamage = Math.floor((15 * baseDamage) / 10);
  }

  let dmg = (baseDamage + 2) * critMult * totalMult;
  if (atkVol.charged && type === TYPE.ELECTRIC) dmg *= 2;
  if (move.slug === 'struggle') {
    const roll = 100 - randomInt(rng, 16);
    return {
      damage: Math.max(1, Math.floor((dmg * roll) / 100)),
      isCrit,
      effectiveness: 1,
      wonderGuardBlocked: false,
      isPhysical: true,
      effectiveType: type,
    };
  }

  const stab = attacker.types[0] === type || attacker.types[1] === type;
  if (stab) dmg = Math.floor((dmg * 15) / 10);

  const typed = modulateDamageByType(dmg, db.typeChart, type, defender.types, defAb, { foresight: defVol.foresight });
  if (typed.effectiveness === 0) {
    return {
      damage: 0,
      isCrit: false,
      effectiveness: 0,
      wonderGuardBlocked: typed.wonderGuardBlocked,
      isPhysical: physical,
      effectiveType: type,
    };
  }

  const roll = 100 - randomInt(rng, 16);
  const finalDmg = Math.max(1, Math.floor((typed.damage * roll) / 100));
  return {
    damage: finalDmg,
    isCrit,
    effectiveness: typed.effectiveness,
    wonderGuardBlocked: false,
    isPhysical: physical,
    effectiveType: type,
  };
}

/** Execute one battler's chosen move against the defender, updating volatiles/field and emitting events. */
export function executeAuthenticMove(
  db: FireRedDatabase,
  attacker: MonInstance,
  atkSide: BattleSide,
  defender: MonInstance,
  field: BattleFieldState,
  move: MonMoveSlot,
  rng: Rng,
  opts?: { pursuitDoubled?: boolean; forceNoPpDeduct?: boolean }
): { events: BattleVisualEvent[]; usedBatonPass: boolean; forcedDefenderSwitch: boolean } {
  const events: BattleVisualEvent[] = [];
  const defSide: BattleSide = atkSide === 'player' ? 'enemy' : 'player';
  const atkVol = field[atkSide];
  const defVol = field[defSide];
  const atkTimers = atkSide === 'player' ? field.playerSide : field.enemySide;
  const defTimers = defSide === 'player' ? field.playerSide : field.enemySide;
  const weatherActive = weatherHasEffect(attacker, atkVol, defender, defVol);
  const atkAb = getEffectiveAbility(attacker, atkVol);
  const defAb = getEffectiveAbility(defender, defVol);

  // Two-turn charge setup (Fly, Dig, Dive, SolarBeam, Skull Bash, Sky Attack, Razor Wind, Bide)
  const isTwoTurn = [
    'EFFECT_SEMI_INVULNERABLE',
    'EFFECT_SOLAR_BEAM',
    'EFFECT_SKULL_BASH',
    'EFFECT_SKY_ATTACK',
    'EFFECT_RAZOR_WIND',
  ].includes(move.effectName);

  if (isTwoTurn && atkVol.chargingMoveIdx === null) {
    const skipCharge = move.effectName === 'EFFECT_SOLAR_BEAM' && weatherActive && field.weather === 'sun';
    if (!skipCharge) {
      const mIdx = attacker.moves.findIndex((m) => m.moveId === move.moveId);
      atkVol.chargingMoveIdx = mIdx >= 0 ? mIdx : 0;
      if (move.effectName === 'EFFECT_SEMI_INVULNERABLE') {
        if (move.slug === 'fly' || move.slug === 'bounce') atkVol.semiInvulnerable = 'air';
        else if (move.slug === 'dig') atkVol.semiInvulnerable = 'ground';
        else if (move.slug === 'dive') atkVol.semiInvulnerable = 'water';
      }
      events.push(makeMoveAnimEvent(db, atkSide, move));
      if (move.effectName === 'EFFECT_SKULL_BASH') {
        applyStatStageChange(db, attacker, atkVol, atkSide, 2, 1, true, atkTimers.mistTurns, events);
      }
      events.push({ type: 'message', text: `${attacker.name} began charging ${move.name}!` });
      return { events, usedBatonPass: false, forcedDefenderSwitch: false };
    }
  }
  atkVol.chargingMoveIdx = null;
  atkVol.semiInvulnerable = null;

  if (move.effectName === 'EFFECT_BIDE' && atkVol.bideTurns === 0 && atkVol.bideDamage === 0 && atkVol.lastMoveId !== move.moveId) {
    atkVol.bideTurns = 2;
    atkVol.bideDamage = 0;
    atkVol.lastMoveId = move.moveId;
    events.push({ type: 'message', text: `${attacker.name} is storing energy!` });
    return { events, usedBatonPass: false, forcedDefenderSwitch: false };
  }

  // Deduct PP (Pressure doubles)
  if (!opts?.forceNoPpDeduct && move.slug !== 'struggle') {
    const ppCost = defAb === ABILITY.ABILITY_PRESSURE && move.target !== 'user' ? 2 : 1;
    move.pp = Math.max(0, move.pp - ppCost);
  }
  atkVol.lastMoveId = move.moveId;
  if (attacker.heldItem === 'choice_band' && atkVol.choicedMoveId === null) {
    atkVol.choicedMoveId = move.moveId;
  }

  // Metronome / Mirror Move / Sleep Talk dispatch
  if (move.effectName === 'EFFECT_METRONOME') {
    events.push({ type: 'message', text: `${attacker.name} waggled a finger!` });
    const pool = Object.values(db.moves).filter(
      (m) => m.id > 0 && !['metronome', 'struggle', 'mimic', 'sketch', 'mirror_move', 'sleep_talk'].includes(m.slug)
    );
    if (pool.length > 0) {
      const picked = pool[randomInt(rng, pool.length)];
      const pickedSlot: MonMoveSlot = {
        moveId: picked.id,
        slug: picked.slug,
        name: picked.name,
        type: picked.type,
        typeName: db.types[picked.type] ?? 'NORMAL',
        power: picked.power,
        accuracy: picked.accuracy,
        pp: picked.pp,
        maxPp: picked.pp,
        priority: picked.priority,
        effectName: picked.effectName,
        secondaryEffectChance: picked.secondaryEffectChance,
        flags: picked.flags,
        target: picked.target,
      };
      return executeAuthenticMove(db, attacker, atkSide, defender, field, pickedSlot, rng, {
        forceNoPpDeduct: true,
      });
    }
  }
  if (move.effectName === 'EFFECT_MIRROR_MOVE') {
    const lastMv = defVol.lastMoveId ? db.moves[String(defVol.lastMoveId)] : undefined;
    if (!lastMv || !(lastMv.flags ?? []).includes('mirror_move')) {
      events.push({ type: 'message', text: 'The MIRROR MOVE failed!' });
      return { events, usedBatonPass: false, forcedDefenderSwitch: false };
    }
    const copied: MonMoveSlot = {
      moveId: lastMv.id,
      slug: lastMv.slug,
      name: lastMv.name,
      type: lastMv.type,
      typeName: db.types[lastMv.type] ?? 'NORMAL',
      power: lastMv.power,
      accuracy: lastMv.accuracy,
      pp: lastMv.pp,
      maxPp: lastMv.pp,
      priority: lastMv.priority,
      effectName: lastMv.effectName,
      secondaryEffectChance: lastMv.secondaryEffectChance,
      flags: lastMv.flags,
      target: lastMv.target,
    };
    events.push({ type: 'message', text: `${attacker.name} used MIRROR MOVE!` });
    return executeAuthenticMove(db, attacker, atkSide, defender, field, copied, rng, { forceNoPpDeduct: true });
  }
  if (move.effectName === 'EFFECT_SLEEP_TALK') {
    if (attacker.status !== 'slp') {
      events.push({ type: 'message', text: 'But it failed!' });
      return { events, usedBatonPass: false, forcedDefenderSwitch: false };
    }
    const others = attacker.moves.filter((m) => m.moveId !== move.moveId);
    if (others.length === 0) {
      events.push({ type: 'message', text: 'But it failed!' });
      return { events, usedBatonPass: false, forcedDefenderSwitch: false };
    }
    const pick = others[randomInt(rng, others.length)];
    events.push({ type: 'message', text: `${attacker.name} used SLEEP TALK!` });
    return executeAuthenticMove(db, attacker, atkSide, defender, field, pick, rng, { forceNoPpDeduct: true });
  }
  if (move.effectName === 'EFFECT_SNORE' && attacker.status !== 'slp') {
    events.push({ type: 'message', text: `${attacker.name} used ${move.name}!` });
    events.push({ type: 'message', text: 'But it failed!' });
    return { events, usedBatonPass: false, forcedDefenderSwitch: false };
  }
  if (move.effectName === 'EFFECT_FAKE_OUT' && atkVol.fieldTurns > 0) {
    events.push({ type: 'message', text: `${attacker.name} used ${move.name}!` });
    events.push({ type: 'message', text: 'But it failed!' });
    return { events, usedBatonPass: false, forcedDefenderSwitch: false };
  }
  if (move.effectName === 'EFFECT_SPIT_UP' && atkVol.stockpileCount <= 0) {
    events.push({ type: 'message', text: `${attacker.name} used ${move.name}!` });
    events.push({ type: 'message', text: 'But it failed!' });
    return { events, usedBatonPass: false, forcedDefenderSwitch: false };
  }

  events.push({ type: 'message', text: `${attacker.name} used ${move.name}!` });

  // Magic Coat bounce & Snatch steal
  if (defVol.magicCoat && (move.flags ?? []).includes('magic_coat') && move.target !== 'user') {
    defVol.magicCoat = false;
    events.push({ type: 'message', text: `${attacker.name}'s ${move.name} was bounced back by MAGIC COAT!` });
    return executeAuthenticMove(db, defender, defSide, attacker, field, move, rng, { forceNoPpDeduct: true });
  }
  if (defVol.snatch && (move.flags ?? []).includes('snatch')) {
    defVol.snatch = false;
    events.push({ type: 'message', text: `${defender.name} SNATCHED ${attacker.name}'s move!` });
    return executeAuthenticMove(db, defender, defSide, attacker, field, move, rng, { forceNoPpDeduct: true });
  }

  // Soundproof check
  if (defAb === ABILITY.ABILITY_SOUNDPROOF && isSoundMove(move) && move.target !== 'user') {
    events.push({ type: 'message', text: `${defender.name}'s SOUNDPROOF blocks ${move.name}!` });
    return { events, usedBatonPass: false, forcedDefenderSwitch: false };
  }

  // Protect / Detect block
  const protectAffected = (move.flags ?? []).includes('protect');
  if (defVol.protected && protectAffected && move.target !== 'user') {
    events.push({ type: 'message', text: `${defender.name} protected itself!` });
    return { events, usedBatonPass: false, forcedDefenderSwitch: false };
  }

  // Absorbing abilities (Volt Absorb, Water Absorb, Flash Fire)
  if (move.target !== 'user') {
    if (move.type === TYPE.ELECTRIC && defAb === ABILITY.ABILITY_VOLT_ABSORB && move.power > 0) {
      applyHpDelta(defender, defSide, Math.max(1, Math.floor(defender.maxHp / 4)), events);
      events.push({ type: 'message', text: `${defender.name}'s VOLT ABSORB restored HP!` });
      return { events, usedBatonPass: false, forcedDefenderSwitch: false };
    }
    if (move.type === TYPE.WATER && defAb === ABILITY.ABILITY_WATER_ABSORB && move.power > 0) {
      applyHpDelta(defender, defSide, Math.max(1, Math.floor(defender.maxHp / 4)), events);
      events.push({ type: 'message', text: `${defender.name}'s WATER ABSORB restored HP!` });
      return { events, usedBatonPass: false, forcedDefenderSwitch: false };
    }
    if (move.type === TYPE.FIRE && defAb === ABILITY.ABILITY_FLASH_FIRE && defender.status !== 'frz') {
      defVol.flashFire = true;
      events.push({ type: 'message', text: `${defender.name}'s FLASH FIRE powered up its FIRE moves!` });
      return { events, usedBatonPass: false, forcedDefenderSwitch: false };
    }
  }

  // Reset Protect streak if not using Protect/Detect/Endure
  if (!['EFFECT_PROTECT', 'EFFECT_ENDURE'].includes(move.effectName)) {
    atkVol.protectUses = 0;
  }

  // Accuracy check (skip for self-targeted / field-targeted moves)
  const selfTargeted = ['user', 'user_or_ally', 'ally', 'both_sides', 'opponent_field'].includes(
    move.target ?? 'selected'
  );
  if (!selfTargeted && !resolveAccuracyCheck(attacker, atkVol, defender, defVol, move, field, weatherActive, rng)) {
    events.push({ type: 'message', text: `${attacker.name}'s attack missed!` });
    if (move.effectName === 'EFFECT_RECOIL_IF_MISS') {
      const sim = calculateAuthenticHitDamage(db, attacker, atkVol, defender, defVol, defTimers, move, field, weatherActive, rng);
      if (sim.effectiveness > 0) {
        const crash = Math.min(Math.floor(defender.maxHp / 2), Math.max(1, Math.floor(sim.damage / 2)));
        applyHpDelta(attacker, atkSide, -crash, events);
        events.push({ type: 'message', text: `${attacker.name} kept going and crashed!` });
        if (attacker.hp === 0) {
          events.push({ type: 'cry', side: atkSide, species: attacker.species, mode: 'faint' });
          events.push({ type: 'faint', side: atkSide, species: attacker.species, name: attacker.name });
        }
      }
    }
    return { events, usedBatonPass: false, forcedDefenderSwitch: false };
  }

  // Play move animation
  events.push(makeMoveAnimEvent(db, atkSide, move));

  // Protect / Endure
  if (move.effectName === 'EFFECT_PROTECT' || move.effectName === 'EFFECT_ENDURE') {
    const rate = PROTECT_RATES[Math.min(3, atkVol.protectUses)];
    if (randomInt(rng, 65536) <= rate) {
      atkVol.protectUses = Math.min(3, atkVol.protectUses + 1);
      if (move.effectName === 'EFFECT_PROTECT') atkVol.protected = true;
      else atkVol.endured = true;
      events.push({ type: 'message', text: `${attacker.name} braced itself!` });
    } else {
      atkVol.protectUses = 0;
      events.push({ type: 'message', text: 'But it failed!' });
    }
    return { events, usedBatonPass: false, forcedDefenderSwitch: false };
  }

  // Substitute
  if (move.effectName === 'EFFECT_SUBSTITUTE') {
    const cost = Math.max(1, Math.floor(attacker.maxHp / 4));
    if (atkVol.substituteHp > 0 || attacker.hp <= cost) {
      events.push({ type: 'message', text: 'But it failed!' });
    } else {
      applyHpDelta(attacker, atkSide, -cost, events);
      atkVol.substituteHp = cost;
      events.push({ type: 'substitute', side: atkSide, active: true });
      events.push({ type: 'message', text: `${attacker.name} made a SUBSTITUTE!` });
    }
    return { events, usedBatonPass: false, forcedDefenderSwitch: false };
  }

  // Baton Pass
  if (move.effectName === 'EFFECT_BATON_PASS') {
    return { events, usedBatonPass: true, forcedDefenderSwitch: false };
  }

  // Whirlwind / Roar / Teleport
  if (move.effectName === 'EFFECT_ROAR') {
    if (defAb === ABILITY.ABILITY_SUCTION_CUPS || defVol.ingrain) {
      events.push({ type: 'message', text: `${defender.name} anchored itself!` });
      return { events, usedBatonPass: false, forcedDefenderSwitch: false };
    }
    return { events, usedBatonPass: false, forcedDefenderSwitch: true };
  }
  if (move.effectName === 'EFFECT_TELEPORT') {
    return { events, usedBatonPass: false, forcedDefenderSwitch: true };
  }

  // Magic Coat / Snatch / Wish / Future Sight / Stockpile / Swallow / Transform / Conversion / Camouflage / Nature Power
  if (move.effectName === 'EFFECT_MAGIC_COAT') {
    atkVol.magicCoat = true;
    events.push({ type: 'message', text: `${attacker.name} shrouded itself with MAGIC COAT!` });
    return { events, usedBatonPass: false, forcedDefenderSwitch: false };
  }
  if (move.effectName === 'EFFECT_SNATCH') {
    atkVol.snatch = true;
    events.push({ type: 'message', text: `${attacker.name} waits for a target to make a move!` });
    return { events, usedBatonPass: false, forcedDefenderSwitch: false };
  }
  if (move.effectName === 'EFFECT_WISH') {
    if (atkTimers.wishTurns > 0) {
      events.push({ type: 'message', text: 'But it failed!' });
    } else {
      atkTimers.wishTurns = 2;
      atkTimers.wishHeal = Math.max(1, Math.floor(attacker.maxHp / 2));
      events.push({ type: 'message', text: `${attacker.name} made a wish!` });
    }
    return { events, usedBatonPass: false, forcedDefenderSwitch: false };
  }
  if (move.effectName === 'EFFECT_FUTURE_SIGHT') {
    if (defTimers.futureSightTurns > 0) {
      events.push({ type: 'message', text: 'But it failed!' });
    } else {
      const sim = calculateAuthenticHitDamage(db, attacker, atkVol, defender, defVol, defTimers, move, field, weatherActive, rng);
      defTimers.futureSightTurns = 3;
      defTimers.futureSightDmg = Math.max(1, sim.damage);
      events.push({ type: 'message', text: `${attacker.name} foresaw an attack!` });
    }
    return { events, usedBatonPass: false, forcedDefenderSwitch: false };
  }
  if (move.effectName === 'EFFECT_STOCKPILE') {
    if (atkVol.stockpileCount >= 3) {
      events.push({ type: 'message', text: `${attacker.name} can't stockpile any more!` });
    } else {
      atkVol.stockpileCount += 1;
      events.push({ type: 'message', text: `${attacker.name} STOCKPILED ${atkVol.stockpileCount}!` });
    }
    return { events, usedBatonPass: false, forcedDefenderSwitch: false };
  }
  if (move.effectName === 'EFFECT_SWALLOW') {
    if (atkVol.stockpileCount <= 0 || attacker.hp >= attacker.maxHp) {
      events.push({ type: 'message', text: 'But it failed!' });
    } else {
      const frac = atkVol.stockpileCount === 1 ? 4 : atkVol.stockpileCount === 2 ? 2 : 1;
      applyHpDelta(attacker, atkSide, Math.max(1, Math.floor(attacker.maxHp / frac)), events);
      atkVol.stockpileCount = 0;
      events.push({ type: 'message', text: `${attacker.name} swallowed its stockpile and restored HP!` });
    }
    return { events, usedBatonPass: false, forcedDefenderSwitch: false };
  }
  if (move.effectName === 'EFFECT_DESTINY_BOND') {
    atkVol.destinyBond = true;
    events.push({ type: 'message', text: `${attacker.name} is trying to take its foe with it!` });
    return { events, usedBatonPass: false, forcedDefenderSwitch: false };
  }
  if (move.effectName === 'EFFECT_GRUDGE') {
    atkVol.grudge = true;
    events.push({ type: 'message', text: `${attacker.name} wants the foe to bear a GRUDGE!` });
    return { events, usedBatonPass: false, forcedDefenderSwitch: false };
  }
  if (move.effectName === 'EFFECT_SPITE') {
    const lastId = defVol.lastMoveId;
    const slot = lastId ? defender.moves.find((m) => m.moveId === lastId) : undefined;
    if (!slot || slot.pp <= 0) {
      events.push({ type: 'message', text: 'But it failed!' });
    } else {
      const dec = Math.min(slot.pp, 2 + randomInt(rng, 4));
      slot.pp -= dec;
      events.push({ type: 'message', text: `It reduced the PP of ${defender.name}'s ${slot.name} by ${dec}!` });
    }
    return { events, usedBatonPass: false, forcedDefenderSwitch: false };
  }
  if (move.effectName === 'EFFECT_MEMENTO') {
    applyHpDelta(attacker, atkSide, -attacker.hp, events);
    applyStatStageChange(db, defender, defVol, defSide, 1, -2, false, defTimers.mistTurns, events);
    applyStatStageChange(db, defender, defVol, defSide, 4, -2, false, defTimers.mistTurns, events);
    events.push({ type: 'cry', side: atkSide, species: attacker.species, mode: 'faint' });
    events.push({ type: 'faint', side: atkSide, species: attacker.species, name: attacker.name });
    return { events, usedBatonPass: false, forcedDefenderSwitch: false };
  }
  if (move.effectName === 'EFFECT_TRANSFORM') {
    if (atkVol.transformed || defVol.substituteHp > 0) {
      events.push({ type: 'message', text: 'But it failed!' });
    } else {
      atkVol.transformed = true;
      attacker.types = [...defender.types];
      attacker.atk = defender.atk;
      attacker.def = defender.def;
      attacker.spd = defender.spd;
      attacker.spAtk = defender.spAtk;
      attacker.spDef = defender.spDef;
      attacker.statStages = [...defender.statStages];
      attacker.moves = defender.moves.map((m) => ({ ...m, pp: 5, maxPp: 5 }));
      events.push({ type: 'message', text: `${attacker.name} transformed into ${defender.name}!` });
    }
    return { events, usedBatonPass: false, forcedDefenderSwitch: false };
  }
  if (move.effectName === 'EFFECT_CONVERSION') {
    const candidates = attacker.moves.map((m) => m.type).filter((t) => t !== TYPE.MYSTERY && !attacker.types.includes(t));
    if (candidates.length === 0) {
      events.push({ type: 'message', text: 'But it failed!' });
    } else {
      const t = candidates[randomInt(rng, candidates.length)];
      attacker.types = [t, t];
      events.push({ type: 'message', text: `${attacker.name} transformed into the ${db.types[t] ?? 'NORMAL'} type!` });
    }
    return { events, usedBatonPass: false, forcedDefenderSwitch: false };
  }
  if (move.effectName === 'EFFECT_CAMOUFLAGE') {
    const t = field.terrain === 'water' || field.terrain === 'pond'
      ? TYPE.WATER
      : field.terrain === 'cave' || field.terrain === 'mountain'
        ? TYPE.ROCK
        : field.terrain === 'sand'
          ? TYPE.GROUND
          : field.terrain === 'grass' || field.terrain === 'longgrass'
            ? TYPE.GRASS
            : TYPE.NORMAL;
    attacker.types = [t, t];
    events.push({ type: 'message', text: `${attacker.name} transformed into the ${db.types[t] ?? 'NORMAL'} type!` });
    return { events, usedBatonPass: false, forcedDefenderSwitch: false };
  }
  if (move.effectName === 'EFFECT_PSYCH_UP') {
    attacker.statStages = [...defender.statStages];
    atkVol.accStage = defVol.accStage;
    atkVol.evasionStage = defVol.evasionStage;
    events.push({ type: 'statAnim', side: atkSide, direction: 'up', sharply: false });
    events.push({ type: 'message', text: `${attacker.name} copied ${defender.name}'s stat changes!` });
    return { events, usedBatonPass: false, forcedDefenderSwitch: false };
  }
  if (move.effectName === 'EFFECT_ROLE_PLAY') {
    if (defAb <= 0) {
      events.push({ type: 'message', text: 'But it failed!' });
    } else {
      atkVol.effectiveAbility = defAb;
      events.push({ type: 'message', text: `${attacker.name} copied ${defender.name}'s ${db.abilities?.[String(defAb)]?.name ?? 'ability'}!` });
    }
    return { events, usedBatonPass: false, forcedDefenderSwitch: false };
  }
  if (move.effectName === 'EFFECT_SKILL_SWAP') {
    atkVol.effectiveAbility = defAb;
    defVol.effectiveAbility = atkAb;
    events.push({ type: 'message', text: `${attacker.name} swapped abilities with ${defender.name}!` });
    return { events, usedBatonPass: false, forcedDefenderSwitch: false };
  }
  if (move.effectName === 'EFFECT_TRICK') {
    if (defAb === ABILITY.ABILITY_STICKY_HOLD || (!attacker.heldItem && !defender.heldItem)) {
      events.push({ type: 'message', text: 'But it failed!' });
    } else {
      const tmp = attacker.heldItem;
      attacker.heldItem = defender.heldItem;
      defender.heldItem = tmp;
      atkVol.choicedMoveId = null;
      defVol.choicedMoveId = null;
      events.push({ type: 'message', text: `${attacker.name} switched items with ${defender.name}!` });
    }
    return { events, usedBatonPass: false, forcedDefenderSwitch: false };
  }

  // Weather moves
  const weatherMoves: Record<string, { weather: WeatherKind; text: string }> = {
    EFFECT_RAIN_DANCE: { weather: 'rain', text: 'It started to rain!' },
    EFFECT_SUNNY_DAY: { weather: 'sun', text: 'The sunlight turned harsh!' },
    EFFECT_SANDSTORM: { weather: 'sandstorm', text: 'A sandstorm brewed!' },
    EFFECT_HAIL: { weather: 'hail', text: 'It started to hail!' },
  };
  if (weatherMoves[move.effectName]) {
    const wm = weatherMoves[move.effectName];
    field.weather = wm.weather;
    field.weatherTurns = 5;
    events.push({ type: 'weather', weather: wm.weather, phase: 'start' });
    events.push({ type: 'message', text: wm.text });
    return { events, usedBatonPass: false, forcedDefenderSwitch: false };
  }

  // Screens & Hazards & Field
  if (move.effectName === 'EFFECT_REFLECT') {
    atkTimers.reflectTurns = 5;
    events.push({ type: 'message', text: `REFLECT raised ${attacker.name}'s team DEFENSE!` });
    return { events, usedBatonPass: false, forcedDefenderSwitch: false };
  }
  if (move.effectName === 'EFFECT_LIGHT_SCREEN') {
    atkTimers.lightScreenTurns = 5;
    events.push({ type: 'message', text: `LIGHT SCREEN raised ${attacker.name}'s team SP. DEF!` });
    return { events, usedBatonPass: false, forcedDefenderSwitch: false };
  }
  if (move.effectName === 'EFFECT_MIST') {
    atkTimers.mistTurns = 5;
    events.push({ type: 'message', text: `${attacker.name}'s party became shrouded in mist!` });
    return { events, usedBatonPass: false, forcedDefenderSwitch: false };
  }
  if (move.effectName === 'EFFECT_SAFEGUARD') {
    atkTimers.safeguardTurns = 5;
    events.push({ type: 'message', text: `${attacker.name}'s party became cloaked in a mystical veil!` });
    return { events, usedBatonPass: false, forcedDefenderSwitch: false };
  }
  if (move.effectName === 'EFFECT_SPIKES') {
    if (defTimers.spikesLayers >= 3) {
      events.push({ type: 'message', text: 'But it failed!' });
    } else {
      defTimers.spikesLayers += 1;
      events.push({ type: 'message', text: `SPIKES were scattered all around ${defender.name}'s feet!` });
    }
    return { events, usedBatonPass: false, forcedDefenderSwitch: false };
  }
  if (move.effectName === 'EFFECT_HAZE') {
    attacker.statStages = [6, 6, 6, 6, 6, 6];
    defender.statStages = [6, 6, 6, 6, 6, 6];
    atkVol.accStage = 6;
    atkVol.evasionStage = 6;
    defVol.accStage = 6;
    defVol.evasionStage = 6;
    events.push({ type: 'message', text: 'All stat changes were eliminated!' });
    return { events, usedBatonPass: false, forcedDefenderSwitch: false };
  }

  // Healing & Rest & Pain Split
  if (move.effectName === 'EFFECT_REST') {
    if (attacker.hp >= attacker.maxHp) {
      events.push({ type: 'message', text: 'But it failed!' });
    } else {
      attacker.status = 'slp';
      attacker.sleepTurns = 3;
      attacker.toxicCounter = 0;
      applyHpDelta(attacker, atkSide, attacker.maxHp - attacker.hp, events);
      events.push({ type: 'statusAnim', side: atkSide, status: 'slp' });
      events.push({ type: 'message', text: `${attacker.name} went to sleep and became healthy!` });
    }
    return { events, usedBatonPass: false, forcedDefenderSwitch: false };
  }
  if (
    ['EFFECT_RESTORE_HP', 'EFFECT_SOFTBOILED', 'EFFECT_MORNING_SUN', 'EFFECT_SYNTHESIS', 'EFFECT_MOONLIGHT'].includes(
      move.effectName
    )
  ) {
    let healAmt = Math.max(1, Math.floor(attacker.maxHp / 2));
    if (['EFFECT_MORNING_SUN', 'EFFECT_SYNTHESIS', 'EFFECT_MOONLIGHT'].includes(move.effectName) && weatherActive) {
      if (field.weather === 'sun') healAmt = Math.max(1, Math.floor((2 * attacker.maxHp) / 3));
      else if (field.weather !== 'none') healAmt = Math.max(1, Math.floor(attacker.maxHp / 4));
    }
    applyHpDelta(attacker, atkSide, healAmt, events);
    events.push({ type: 'message', text: `${attacker.name} regained health!` });
    return { events, usedBatonPass: false, forcedDefenderSwitch: false };
  }
  if (move.effectName === 'EFFECT_PAIN_SPLIT') {
    if (defVol.substituteHp > 0) {
      events.push({ type: 'message', text: 'But it failed!' });
    } else {
      const avg = Math.max(1, Math.floor((attacker.hp + defender.hp) / 2));
      applyHpDelta(attacker, atkSide, avg - attacker.hp, events);
      applyHpDelta(defender, defSide, avg - defender.hp, events);
      events.push({ type: 'message', text: 'The battlers shared their pain!' });
    }
    return { events, usedBatonPass: false, forcedDefenderSwitch: false };
  }

  // Non-damaging status / volatile / stat moves
  if (move.power === 0) {
    handleNonDamagingEffect(db, attacker, atkVol, atkSide, defender, defVol, defSide, move, field, weatherActive, rng, events);
    return { events, usedBatonPass: false, forcedDefenderSwitch: false };
  }

  // Brick Break shatters screens before damage
  if (move.effectName === 'EFFECT_BRICK_BREAK') {
    if (defTimers.reflectTurns > 0 || defTimers.lightScreenTurns > 0) {
      defTimers.reflectTurns = 0;
      defTimers.lightScreenTurns = 0;
      events.push({ type: 'message', text: `${attacker.name} shattered the barrier!` });
    }
  }

  // Counter / Mirror Coat / Bide / Fixed / Ratio damage
  if (move.effectName === 'EFFECT_COUNTER' || move.effectName === 'EFFECT_MIRROR_COAT' || move.effectName === 'EFFECT_BIDE') {
    const base =
      move.effectName === 'EFFECT_COUNTER'
        ? atkVol.physicalDmgTaken * 2
        : move.effectName === 'EFFECT_MIRROR_COAT'
          ? atkVol.specialDmgTaken * 2
          : atkVol.bideDamage * 2;
    if (move.effectName === 'EFFECT_BIDE') atkVol.bideDamage = 0;
    if (base <= 0) {
      events.push({ type: 'message', text: 'But it failed!' });
      return { events, usedBatonPass: false, forcedDefenderSwitch: false };
    }
    if (move.effectName !== 'EFFECT_BIDE') {
      const typed = modulateDamageByType(base, db.typeChart, move.type, defender.types, defAb, {
        foresight: defVol.foresight,
      });
      if (typed.effectiveness === 0) {
        events.push({ type: 'message', text: `It doesn't affect ${defender.name}...` });
        return { events, usedBatonPass: false, forcedDefenderSwitch: false };
      }
    }
    applyDirectDamage(db, attacker, atkVol, atkSide, defender, defVol, defSide, move, base, 1, false, true, rng, events);
    return { events, usedBatonPass: false, forcedDefenderSwitch: false };
  }

  // Explosion / Selfdestruct faints user first
  if (move.effectName === 'EFFECT_EXPLOSION') {
    if (atkAb === ABILITY.ABILITY_DAMP || defAb === ABILITY.ABILITY_DAMP) {
      events.push({ type: 'message', text: `${attacker.name} cannot use ${move.name}!` });
      return { events, usedBatonPass: false, forcedDefenderSwitch: false };
    }
    applyHpDelta(attacker, atkSide, -attacker.hp, events);
  }

  // Fixed / level / ratio moves
  if (
    ['EFFECT_DRAGON_RAGE', 'EFFECT_SONICBOOM', 'EFFECT_LEVEL_DAMAGE', 'EFFECT_SUPER_FANG', 'EFFECT_ENDEAVOR', 'EFFECT_PSYWAVE', 'EFFECT_OHKO'].includes(
      move.effectName
    )
  ) {
    const typed = modulateDamageByType(100, db.typeChart, move.type, defender.types, defAb, {
      foresight: defVol.foresight,
    });
    if (typed.effectiveness === 0) {
      events.push({ type: 'message', text: `It doesn't affect ${defender.name}...` });
      return { events, usedBatonPass: false, forcedDefenderSwitch: false };
    }
    let dmg = 0;
    if (move.effectName === 'EFFECT_DRAGON_RAGE') dmg = 40;
    else if (move.effectName === 'EFFECT_SONICBOOM') dmg = 20;
    else if (move.effectName === 'EFFECT_LEVEL_DAMAGE') dmg = attacker.level;
    else if (move.effectName === 'EFFECT_SUPER_FANG') dmg = Math.max(1, Math.floor(defender.hp / 2));
    else if (move.effectName === 'EFFECT_ENDEAVOR') {
      if (defender.hp <= attacker.hp) {
        events.push({ type: 'message', text: 'But it failed!' });
        return { events, usedBatonPass: false, forcedDefenderSwitch: false };
      }
      dmg = defender.hp - attacker.hp;
    } else if (move.effectName === 'EFFECT_PSYWAVE') {
      dmg = Math.max(1, Math.floor((attacker.level * (10 * randomInt(rng, 11) + 50)) / 100));
    } else if (move.effectName === 'EFFECT_OHKO') {
      dmg = defender.hp;
    }
    applyDirectDamage(db, attacker, atkVol, atkSide, defender, defVol, defSide, move, dmg, 1, false, true, rng, events);
    if (attacker.hp === 0) {
      events.push({ type: 'cry', side: atkSide, species: attacker.species, mode: 'faint' });
      events.push({ type: 'faint', side: atkSide, species: attacker.species, name: attacker.name });
    }
    return { events, usedBatonPass: false, forcedDefenderSwitch: false };
  }

  // Dream Eater requires sleeping target without Substitute
  if (move.effectName === 'EFFECT_DREAM_EATER' && (defender.status !== 'slp' || defVol.substituteHp > 0)) {
    events.push({ type: 'message', text: 'But it failed!' });
    return { events, usedBatonPass: false, forcedDefenderSwitch: false };
  }

  // Determine hit count
  let hits = 1;
  if (move.effectName === 'EFFECT_DOUBLE_HIT' || move.effectName === 'EFFECT_TWINEEDLE') hits = 2;
  else if (move.effectName === 'EFFECT_TRIPLE_KICK') hits = 3;
  else if (move.effectName === 'EFFECT_MULTI_HIT') {
    const r = randomInt(rng, 4);
    hits = r > 1 ? randomInt(rng, 4) + 2 : r + 2;
  }

  let totalDealt = 0;
  let actualHits = 0;
  const dmgMult = opts?.pursuitDoubled ? 2 : 1;

  for (let h = 1; h <= hits; h++) {
    if (defender.hp <= 0) break;
    if (move.effectName === 'EFFECT_TRIPLE_KICK' && h > 1) {
      if (!resolveAccuracyCheck(attacker, atkVol, defender, defVol, move, field, weatherActive, rng)) break;
    }
    const powerOverride = move.effectName === 'EFFECT_TRIPLE_KICK' ? move.power * h : undefined;
    const hitRes = calculateAuthenticHitDamage(
      db,
      attacker,
      atkVol,
      defender,
      defVol,
      defTimers,
      move,
      field,
      weatherActive,
      rng,
      powerOverride,
      dmgMult,
      events
    );
    if (hitRes.effectiveness === 0) {
      if (hitRes.wonderGuardBlocked) {
        events.push({ type: 'message', text: `${defender.name} avoided damage with WONDER GUARD!` });
      } else {
        events.push({ type: 'message', text: `It doesn't affect ${defender.name}...` });
      }
      break;
    }
    actualHits += 1;
    if (h > 1) {
      events.push(makeMoveAnimEvent(db, atkSide, move));
    }
    const dealt = applyDirectDamage(
      db,
      attacker,
      atkVol,
      atkSide,
      defender,
      defVol,
      defSide,
      move,
      hitRes.damage,
      hitRes.effectiveness,
      hitRes.isCrit,
      hitRes.isPhysical,
      rng,
      events,
      h,
      hits
    );
    totalDealt += dealt;
    if (hitRes.isCrit) events.push({ type: 'message', text: 'A critical hit!' });
    if (h === hits || defender.hp === 0) {
      if (hitRes.effectiveness >= 2) events.push({ type: 'message', text: "It's super effective!" });
      else if (hitRes.effectiveness < 1) events.push({ type: 'message', text: "It's not very effective..." });
    }
    // Color Change on hit
    if (dealt > 0 && defender.hp > 0 && defAb === ABILITY.ABILITY_COLOR_CHANGE && !defender.types.includes(hitRes.effectiveType)) {
      defender.types = [hitRes.effectiveType, hitRes.effectiveType];
      events.push({ type: 'message', text: `${defender.name}'s COLOR CHANGE made it the ${db.types[hitRes.effectiveType] ?? 'NORMAL'} type!` });
    }
  }

  if (move.effectName === 'EFFECT_SPIT_UP') atkVol.stockpileCount = 0;
  if (move.effectName === 'EFFECT_ROLLOUT') atkVol.rolloutCount = totalDealt > 0 ? (atkVol.rolloutCount + 1) % 5 : 0;
  if (move.effectName === 'EFFECT_FURY_CUTTER') atkVol.furyCutterCount = totalDealt > 0 ? Math.min(4, atkVol.furyCutterCount + 1) : 0;
  if (move.effectName === 'EFFECT_PAY_DAY' && totalDealt > 0) {
    field.payDayCoins += 5 * attacker.level;
    events.push({ type: 'message', text: 'Coins scattered everywhere!' });
  }
  if (move.effectName === 'EFFECT_RAMPAGE') {
    if (atkVol.rampageTurns === 0) atkVol.rampageTurns = 2 + randomInt(rng, 2);
    atkVol.rampageTurns -= 1;
    if (atkVol.rampageTurns === 0 && atkVol.confusedTurns === 0 && atkAb !== ABILITY.ABILITY_OWN_TEMPO) {
      atkVol.confusedTurns = 2 + randomInt(rng, 4);
      events.push({ type: 'statusAnim', side: atkSide, status: 'confuse' });
      events.push({ type: 'message', text: `${attacker.name} became confused due to fatigue!` });
    }
  }
  if (move.effectName === 'EFFECT_UPROAR') {
    atkVol.uproarTurns = 3;
    if (defender.status === 'slp') {
      defender.status = 'ok';
      defender.sleepTurns = 0;
      events.push({ type: 'message', text: `${defender.name} woke up in the UPROAR!` });
    }
  }

  if (hits > 1 && actualHits > 0) {
    events.push({ type: 'message', text: `Hit ${actualHits} time(s)!` });
  }

  // Drain / Recoil / Secondary effects / Contact abilities / Rapid Spin / Recharge
  if (totalDealt > 0) {
    if (move.effectName === 'EFFECT_ABSORB' || move.effectName === 'EFFECT_DREAM_EATER') {
      const heal = Math.max(1, Math.floor(totalDealt / 2));
      if (defAb === ABILITY.ABILITY_LIQUID_OOZE) {
        applyHpDelta(attacker, atkSide, -heal, events);
        events.push({ type: 'message', text: `${attacker.name} sucked up the liquid ooze!` });
      } else if (attacker.hp > 0) {
        applyHpDelta(attacker, atkSide, heal, events);
        events.push({ type: 'message', text: `${defender.name} had its energy drained!` });
      }
    }

    if (
      (move.effectName === 'EFFECT_RECOIL' || move.effectName === 'EFFECT_DOUBLE_EDGE') &&
      attacker.hp > 0 &&
      (atkAb !== ABILITY.ABILITY_ROCK_HEAD || move.slug === 'struggle')
    ) {
      const div = move.effectName === 'EFFECT_DOUBLE_EDGE' ? 3 : 4;
      const rec = Math.max(1, Math.floor(totalDealt / div));
      applyHpDelta(attacker, atkSide, -rec, events);
      events.push({ type: 'message', text: `${attacker.name} is hit with recoil!` });
    }

    if (move.effectName === 'EFFECT_RAPID_SPIN' && attacker.hp > 0) {
      atkTimers.spikesLayers = 0;
      atkVol.leechSeed = false;
      atkVol.boundTurns = 0;
      atkVol.boundMoveName = null;
      events.push({ type: 'message', text: `${attacker.name} blew away hazards!` });
    }

    // Contact abilities (Rough Skin, Static, Poison Point, Flame Body, Effect Spore, Cute Charm)
    if ((move.flags ?? []).includes('contact') && attacker.hp > 0) {
      if (defAb === ABILITY.ABILITY_ROUGH_SKIN) {
        const rs = Math.max(1, Math.floor(attacker.maxHp / 16));
        applyHpDelta(attacker, atkSide, -rs, events);
        events.push({ type: 'message', text: `${attacker.name} was hurt by ${defender.name}'s ROUGH SKIN!` });
      } else if (defender.hp > 0 && rng.next() < 0.3) {
        if (defAb === ABILITY.ABILITY_STATIC && !canInflictStatus(attacker, atkVol, atkTimers, 'par', field.weather, weatherActive)) {
          attacker.status = 'par';
          events.push({ type: 'statusAnim', side: atkSide, status: 'par' });
          events.push({ type: 'message', text: `${defender.name}'s STATIC paralyzed ${attacker.name}!` });
        } else if (defAb === ABILITY.ABILITY_POISON_POINT && !canInflictStatus(attacker, atkVol, atkTimers, 'psn', field.weather, weatherActive)) {
          attacker.status = 'psn';
          events.push({ type: 'statusAnim', side: atkSide, status: 'psn' });
          events.push({ type: 'message', text: `${defender.name}'s POISON POINT poisoned ${attacker.name}!` });
        } else if (defAb === ABILITY.ABILITY_FLAME_BODY && !canInflictStatus(attacker, atkVol, atkTimers, 'brn', field.weather, weatherActive)) {
          attacker.status = 'brn';
          events.push({ type: 'statusAnim', side: atkSide, status: 'brn' });
          events.push({ type: 'message', text: `${defender.name}'s FLAME BODY burned ${attacker.name}!` });
        } else if (defAb === ABILITY.ABILITY_EFFECT_SPORE) {
          const pick = (['slp', 'par', 'psn'] as const)[randomInt(rng, 3)];
          if (!canInflictStatus(attacker, atkVol, atkTimers, pick, field.weather, weatherActive)) {
            attacker.status = pick;
            if (pick === 'slp') attacker.sleepTurns = 2 + randomInt(rng, 4);
            events.push({ type: 'statusAnim', side: atkSide, status: pick });
            events.push({ type: 'message', text: `${defender.name}'s EFFECT SPORE afflicted ${attacker.name}!` });
          }
        } else if (
          defAb === ABILITY.ABILITY_CUTE_CHARM &&
          attacker.gender !== '-' &&
          defender.gender !== '-' &&
          attacker.gender !== defender.gender &&
          atkAb !== ABILITY.ABILITY_OBLIVIOUS &&
          !atkVol.infatuated
        ) {
          atkVol.infatuated = true;
          events.push({ type: 'message', text: `${defender.name}'s CUTE CHARM infatuated ${attacker.name}!` });
        }
      }
    }

    // Knock Off / Thief / Shell Bell / King's Rock
    if (move.effectName === 'EFFECT_KNOCK_OFF' && defender.heldItem && defAb !== ABILITY.ABILITY_STICKY_HOLD) {
      const lost = defender.heldItem.replace(/_/g, ' ').toUpperCase();
      defender.heldItem = null;
      events.push({ type: 'message', text: `${attacker.name} knocked off ${defender.name}'s ${lost}!` });
    } else if (move.effectName === 'EFFECT_THIEF' && !attacker.heldItem && defender.heldItem && defAb !== ABILITY.ABILITY_STICKY_HOLD) {
      attacker.heldItem = defender.heldItem;
      defender.heldItem = null;
      events.push({ type: 'message', text: `${attacker.name} stole ${defender.name}'s ${attacker.heldItem.replace(/_/g, ' ').toUpperCase()}!` });
    }
    if (attacker.heldItem === 'shell_bell' && attacker.hp > 0 && attacker.hp < attacker.maxHp) {
      applyHpDelta(attacker, atkSide, Math.max(1, Math.floor(totalDealt / 8)), events);
      events.push({ type: 'message', text: `${attacker.name} restored a little HP using SHELL BELL!` });
    }
    if (attacker.heldItem === 'kings_rock' && (move.flags ?? []).includes('kings_rock') && defender.hp > 0 && rng.next() < 0.1) {
      defVol.flinched = true;
    }

    // Destiny Bond & Grudge on defender KO
    if (defender.hp === 0) {
      if (defVol.destinyBond && attacker.hp > 0) {
        applyHpDelta(attacker, atkSide, -attacker.hp, events);
        events.push({ type: 'message', text: `${defender.name} took ${attacker.name} down with it!` });
      }
      if (defVol.grudge && move.slug !== 'struggle') {
        move.pp = 0;
        events.push({ type: 'message', text: `${attacker.name}'s ${move.name} lost all its PP due to GRUDGE!` });
      }
    }

    // Fire move thaws frozen defender
    if (move.type === TYPE.FIRE && defender.status === 'frz' && defender.hp > 0) {
      defender.status = 'ok';
      events.push({ type: 'message', text: `${defender.name} thawed out!` });
    }

    // Secondary effects (blocked by Shield Dust, boosted 2x by Serene Grace)
    if (defender.hp > 0 && defVol.substituteHp === 0) {
      applyDamagingSecondary(db, attacker, atkVol, atkSide, defender, defVol, defSide, move, field, weatherActive, rng, events);
    }

    // Auto-berry checks
    checkStatusBerryCure(defender, defVol, defSide, events);
  }

  if (move.effectName === 'EFFECT_RECHARGE' && attacker.hp > 0) {
    atkVol.recharging = true;
  }

  if (attacker.hp === 0) {
    events.push({ type: 'cry', side: atkSide, species: attacker.species, mode: 'faint' });
    events.push({ type: 'faint', side: atkSide, species: attacker.species, name: attacker.name });
  }
  if (defender.hp === 0) {
    events.push({ type: 'cry', side: defSide, species: defender.species, mode: 'faint' });
    events.push({ type: 'faint', side: defSide, species: defender.species, name: defender.name });
  }

  return { events, usedBatonPass: false, forcedDefenderSwitch: false };
}

function applyDirectDamage(
  _db: FireRedDatabase,
  _attacker: MonInstance,
  _atkVol: BattlerVolatile,
  _atkSide: BattleSide,
  defender: MonInstance,
  defVol: BattlerVolatile,
  defSide: BattleSide,
  move: MonMoveSlot,
  rawDamage: number,
  effectiveness: number,
  isCrit: boolean,
  isPhysical: boolean,
  rng: Rng,
  events: BattleVisualEvent[],
  hitNumber = 1,
  totalHits = 1
): number {
  let dmg = rawDamage;
  if (defVol.substituteHp > 0) {
    const subDealt = Math.min(defVol.substituteHp, dmg);
    defVol.substituteHp -= subDealt;
    events.push({ type: 'hit', side: defSide, effectiveness, isCrit, hitNumber, totalHits });
    events.push({ type: 'message', text: `The SUBSTITUTE took damage for ${defender.name}!` });
    if (defVol.substituteHp === 0) {
      events.push({ type: 'substitute', side: defSide, active: false });
      events.push({ type: 'message', text: `${defender.name}'s SUBSTITUTE faded!` });
    }
    return 0;
  }

  if (dmg >= defender.hp) {
    if (defVol.endured) {
      dmg = Math.max(0, defender.hp - 1);
      events.push({ type: 'message', text: `${defender.name} ENDURED the hit!` });
    } else if (move.effectName === 'EFFECT_FALSE_SWIPE') {
      dmg = Math.max(0, defender.hp - 1);
    } else if (defender.heldItem === 'focus_band' && rng.next() < 0.1) {
      dmg = Math.max(0, defender.hp - 1);
      events.push({ type: 'message', text: `${defender.name} hung on using its FOCUS BAND!` });
    }
  }

  events.push({ type: 'hit', side: defSide, effectiveness, isCrit, hitNumber, totalHits });
  const dealt = applyHpDelta(defender, defSide, -dmg, events);
  if (isPhysical) defVol.physicalDmgTaken += dealt;
  else defVol.specialDmgTaken += dealt;
  if (defVol.bideTurns > 0) defVol.bideDamage += dealt;
  return dealt;
}

function applyDamagingSecondary(
  db: FireRedDatabase,
  attacker: MonInstance,
  atkVol: BattlerVolatile,
  atkSide: BattleSide,
  defender: MonInstance,
  defVol: BattlerVolatile,
  defSide: BattleSide,
  move: MonMoveSlot,
  field: BattleFieldState,
  weatherActive: boolean,
  rng: Rng,
  events: BattleVisualEvent[]
): void {
  const atkAb = getEffectiveAbility(attacker, atkVol);
  const defAb = getEffectiveAbility(defender, defVol);
  const defTimers = defSide === 'player' ? field.playerSide : field.enemySide;
  const atkTimers = atkSide === 'player' ? field.playerSide : field.enemySide;

  // Certain self-effects (always trigger regardless of Shield Dust)
  if (move.effectName === 'EFFECT_OVERHEAT') {
    applyStatStageChange(db, attacker, atkVol, atkSide, 4, -2, true, atkTimers.mistTurns, events);
    return;
  }
  if (move.effectName === 'EFFECT_SUPERPOWER') {
    applyStatStageChange(db, attacker, atkVol, atkSide, 1, -1, true, atkTimers.mistTurns, events);
    applyStatStageChange(db, attacker, atkVol, atkSide, 2, -1, true, atkTimers.mistTurns, events);
    return;
  }

  const baseChance = move.secondaryEffectChance;
  if (baseChance <= 0) return;
  if (defAb === ABILITY.ABILITY_SHIELD_DUST) return;
  const chance = atkAb === ABILITY.ABILITY_SERENE_GRACE ? baseChance * 2 : baseChance;
  if (randomInt(rng, 100) >= chance) return;

  const eff = move.effectName;
  const secStatus: Record<string, Exclude<StatusCondition, 'ok' | 'fnt'>> = {
    EFFECT_PARALYZE_HIT: 'par',
    EFFECT_BURN_HIT: 'brn',
    EFFECT_BLAZE_KICK: 'brn',
    EFFECT_THAW_HIT: 'brn',
    EFFECT_POISON_HIT: 'psn',
    EFFECT_POISON_TAIL: 'psn',
    EFFECT_POISON_FANG: 'psn',
    EFFECT_TWINEEDLE: 'psn',
    EFFECT_TOXIC_HIT: 'psn',
    EFFECT_FREEZE_HIT: 'frz',
  };

  if (eff === 'EFFECT_TRI_ATTACK') {
    const pick: Array<'par' | 'brn' | 'frz'> = ['par', 'brn', 'frz'];
    const st = pick[randomInt(rng, 3)];
    if (!canInflictStatus(defender, defVol, defTimers, st, field.weather, weatherActive)) {
      defender.status = st;
      events.push({ type: 'statusAnim', side: defSide, status: st });
      events.push({ type: 'message', text: `${defender.name} was afflicted with ${st.toUpperCase()}!` });
    }
    return;
  }

  const st = secStatus[eff];
  if (st && !canInflictStatus(defender, defVol, defTimers, st, field.weather, weatherActive)) {
    defender.status = st;
    if (eff === 'EFFECT_POISON_FANG' || eff === 'EFFECT_TOXIC_HIT') defender.toxicCounter = 1;
    events.push({ type: 'statusAnim', side: defSide, status: st });
    events.push({ type: 'message', text: `${defender.name} was afflicted with ${st.toUpperCase()}!` });
    if (defAb === ABILITY.ABILITY_SYNCHRONIZE && (st === 'par' || st === 'brn' || st === 'psn')) {
      if (!canInflictStatus(attacker, atkVol, atkTimers, st, field.weather, weatherActive)) {
        attacker.status = st;
        events.push({ type: 'statusAnim', side: atkSide, status: st });
        events.push({ type: 'message', text: `${defender.name}'s SYNCHRONIZE passed ${st.toUpperCase()} to ${attacker.name}!` });
      }
    }
    return;
  }

  if (eff === 'EFFECT_FLINCH_HIT' || eff === 'EFFECT_FAKE_OUT' || eff === 'EFFECT_SKY_ATTACK' || eff === 'EFFECT_TWISTER' || eff === 'EFFECT_FLINCH_MINIMIZE_HIT') {
    defVol.flinched = true;
  } else if (eff === 'EFFECT_CONFUSE_HIT' && defVol.confusedTurns === 0 && defAb !== ABILITY.ABILITY_OWN_TEMPO) {
    defVol.confusedTurns = 2 + randomInt(rng, 4);
    events.push({ type: 'statusAnim', side: defSide, status: 'confuse' });
    events.push({ type: 'message', text: `${defender.name} became confused!` });
  } else if (eff === 'EFFECT_ATTACK_DOWN_HIT') {
    applyStatStageChange(db, defender, defVol, defSide, 1, -1, false, defTimers.mistTurns, events);
  } else if (eff === 'EFFECT_DEFENSE_DOWN_HIT') {
    applyStatStageChange(db, defender, defVol, defSide, 2, -1, false, defTimers.mistTurns, events);
  } else if (eff === 'EFFECT_SPEED_DOWN_HIT') {
    applyStatStageChange(db, defender, defVol, defSide, 3, -1, false, defTimers.mistTurns, events);
  } else if (eff === 'EFFECT_SPECIAL_ATTACK_DOWN_HIT') {
    applyStatStageChange(db, defender, defVol, defSide, 4, -1, false, defTimers.mistTurns, events);
  } else if (eff === 'EFFECT_SPECIAL_DEFENSE_DOWN_HIT') {
    applyStatStageChange(db, defender, defVol, defSide, 5, -1, false, defTimers.mistTurns, events);
  } else if (eff === 'EFFECT_ACCURACY_DOWN_HIT') {
    applyStatStageChange(db, defender, defVol, defSide, 6, -1, false, defTimers.mistTurns, events);
  } else if (eff === 'EFFECT_ATTACK_UP_HIT') {
    applyStatStageChange(db, attacker, atkVol, atkSide, 1, 1, true, atkTimers.mistTurns, events);
  } else if (eff === 'EFFECT_DEFENSE_UP_HIT') {
    applyStatStageChange(db, attacker, atkVol, atkSide, 2, 1, true, atkTimers.mistTurns, events);
  } else if (eff === 'EFFECT_ALL_STATS_UP_HIT') {
    for (const s of [1, 2, 3, 4, 5] as const) {
      applyStatStageChange(db, attacker, atkVol, atkSide, s, 1, true, atkTimers.mistTurns, events);
    }
  } else if (eff === 'EFFECT_TRAP') {
    defVol.boundTurns = 3 + randomInt(rng, 4);
    defVol.boundMoveName = move.name;
    events.push({ type: 'message', text: `${defender.name} was trapped by ${move.name}!` });
  }
}

function handleNonDamagingEffect(
  db: FireRedDatabase,
  attacker: MonInstance,
  atkVol: BattlerVolatile,
  atkSide: BattleSide,
  defender: MonInstance,
  defVol: BattlerVolatile,
  defSide: BattleSide,
  move: MonMoveSlot,
  field: BattleFieldState,
  weatherActive: boolean,
  rng: Rng,
  events: BattleVisualEvent[]
): void {
  const eff = move.effectName;
  const atkTimers = atkSide === 'player' ? field.playerSide : field.enemySide;
  const defTimers = defSide === 'player' ? field.playerSide : field.enemySide;
  const defAb = getEffectiveAbility(defender, defVol);

  const singleStatMap: Record<string, { target: 'atk' | 'def'; stat: 1 | 2 | 3 | 4 | 5 | 6 | 7; delta: number }> = {
    EFFECT_ATTACK_UP: { target: 'atk', stat: 1, delta: 1 },
    EFFECT_ATTACK_UP_2: { target: 'atk', stat: 1, delta: 2 },
    EFFECT_DEFENSE_UP: { target: 'atk', stat: 2, delta: 1 },
    EFFECT_DEFENSE_UP_2: { target: 'atk', stat: 2, delta: 2 },
    EFFECT_DEFENSE_CURL: { target: 'atk', stat: 2, delta: 1 },
    EFFECT_SPEED_UP: { target: 'atk', stat: 3, delta: 1 },
    EFFECT_SPEED_UP_2: { target: 'atk', stat: 3, delta: 2 },
    EFFECT_SPECIAL_ATTACK_UP: { target: 'atk', stat: 4, delta: 1 },
    EFFECT_SPECIAL_ATTACK_UP_2: { target: 'atk', stat: 4, delta: 2 },
    EFFECT_SPECIAL_DEFENSE_UP: { target: 'atk', stat: 5, delta: 1 },
    EFFECT_SPECIAL_DEFENSE_UP_2: { target: 'atk', stat: 5, delta: 2 },
    EFFECT_ACCURACY_UP: { target: 'atk', stat: 6, delta: 1 },
    EFFECT_ACCURACY_UP_2: { target: 'atk', stat: 6, delta: 2 },
    EFFECT_EVASION_UP: { target: 'atk', stat: 7, delta: 1 },
    EFFECT_EVASION_UP_2: { target: 'atk', stat: 7, delta: 2 },
    EFFECT_MINIMIZE: { target: 'atk', stat: 7, delta: 1 },
    EFFECT_ATTACK_DOWN: { target: 'def', stat: 1, delta: -1 },
    EFFECT_ATTACK_DOWN_2: { target: 'def', stat: 1, delta: -2 },
    EFFECT_DEFENSE_DOWN: { target: 'def', stat: 2, delta: -1 },
    EFFECT_DEFENSE_DOWN_2: { target: 'def', stat: 2, delta: -2 },
    EFFECT_SPEED_DOWN: { target: 'def', stat: 3, delta: -1 },
    EFFECT_SPEED_DOWN_2: { target: 'def', stat: 3, delta: -2 },
    EFFECT_SPECIAL_ATTACK_DOWN: { target: 'def', stat: 4, delta: -1 },
    EFFECT_SPECIAL_ATTACK_DOWN_2: { target: 'def', stat: 4, delta: -2 },
    EFFECT_SPECIAL_DEFENSE_DOWN: { target: 'def', stat: 5, delta: -1 },
    EFFECT_SPECIAL_DEFENSE_DOWN_2: { target: 'def', stat: 5, delta: -2 },
    EFFECT_ACCURACY_DOWN: { target: 'def', stat: 6, delta: -1 },
    EFFECT_ACCURACY_DOWN_2: { target: 'def', stat: 6, delta: -2 },
    EFFECT_EVASION_DOWN: { target: 'def', stat: 7, delta: -1 },
    EFFECT_EVASION_DOWN_2: { target: 'def', stat: 7, delta: -2 },
  };

  if (singleStatMap[eff]) {
    const s = singleStatMap[eff];
    if (eff === 'EFFECT_DEFENSE_CURL') atkVol.defenseCurl = true;
    if (eff === 'EFFECT_MINIMIZE') atkVol.minimized = true;
    const isAtk = s.target === 'atk';
    applyStatStageChange(
      db,
      isAtk ? attacker : defender,
      isAtk ? atkVol : defVol,
      isAtk ? atkSide : defSide,
      s.stat,
      s.delta,
      isAtk,
      isAtk ? atkTimers.mistTurns : defTimers.mistTurns,
      events
    );
    return;
  }

  // Compound stat moves
  if (eff === 'EFFECT_CALM_MIND') {
    applyStatStageChange(db, attacker, atkVol, atkSide, 4, 1, true, atkTimers.mistTurns, events);
    applyStatStageChange(db, attacker, atkVol, atkSide, 5, 1, true, atkTimers.mistTurns, events);
    return;
  }
  if (eff === 'EFFECT_BULK_UP') {
    applyStatStageChange(db, attacker, atkVol, atkSide, 1, 1, true, atkTimers.mistTurns, events);
    applyStatStageChange(db, attacker, atkVol, atkSide, 2, 1, true, atkTimers.mistTurns, events);
    return;
  }
  if (eff === 'EFFECT_DRAGON_DANCE') {
    applyStatStageChange(db, attacker, atkVol, atkSide, 1, 1, true, atkTimers.mistTurns, events);
    applyStatStageChange(db, attacker, atkVol, atkSide, 3, 1, true, atkTimers.mistTurns, events);
    return;
  }
  if (eff === 'EFFECT_COSMIC_POWER') {
    applyStatStageChange(db, attacker, atkVol, atkSide, 2, 1, true, atkTimers.mistTurns, events);
    applyStatStageChange(db, attacker, atkVol, atkSide, 5, 1, true, atkTimers.mistTurns, events);
    return;
  }
  if (eff === 'EFFECT_TICKLE') {
    applyStatStageChange(db, defender, defVol, defSide, 1, -1, false, defTimers.mistTurns, events);
    applyStatStageChange(db, defender, defVol, defSide, 2, -1, false, defTimers.mistTurns, events);
    return;
  }
  if (eff === 'EFFECT_BELLY_DRUM') {
    const cost = Math.floor(attacker.maxHp / 2);
    if (attacker.hp <= cost || attacker.statStages[1] >= 12) {
      events.push({ type: 'message', text: 'But it failed!' });
    } else {
      applyHpDelta(attacker, atkSide, -cost, events);
      attacker.statStages[1] = 12;
      events.push({ type: 'statAnim', side: atkSide, direction: 'up', sharply: true });
      events.push({ type: 'message', text: `${attacker.name} cut its own HP and maximized ATTACK!` });
    }
    return;
  }

  // Status moves
  const statusMap: Record<string, { status: Exclude<StatusCondition, 'ok' | 'fnt'>; msg: string }> = {
    EFFECT_PARALYZE: { status: 'par', msg: 'is paralyzed! It may be unable to move!' },
    EFFECT_POISON: { status: 'psn', msg: 'was poisoned!' },
    EFFECT_TOXIC: { status: 'psn', msg: 'was badly poisoned!' },
    EFFECT_SLEEP: { status: 'slp', msg: 'fell asleep!' },
    EFFECT_WILL_O_WISP: { status: 'brn', msg: 'was burned!' },
  };
  if (statusMap[eff]) {
    const sm = statusMap[eff];
    const blocked = canInflictStatus(defender, defVol, defTimers, sm.status, field.weather, weatherActive);
    if (blocked) {
      events.push({ type: 'message', text: blocked });
      return;
    }
    defender.status = sm.status;
    if (sm.status === 'slp') defender.sleepTurns = 2 + randomInt(rng, 4);
    if (eff === 'EFFECT_TOXIC') defender.toxicCounter = 1;
    events.push({ type: 'statusAnim', side: defSide, status: eff === 'EFFECT_TOXIC' ? 'tox' : sm.status });
    events.push({ type: 'message', text: `${defender.name} ${sm.msg}` });
    if (defAb === ABILITY.ABILITY_SYNCHRONIZE && (sm.status === 'par' || sm.status === 'brn' || sm.status === 'psn')) {
      if (!canInflictStatus(attacker, atkVol, atkTimers, sm.status, field.weather, weatherActive)) {
        attacker.status = sm.status;
        events.push({ type: 'statusAnim', side: atkSide, status: sm.status });
        events.push({ type: 'message', text: `${defender.name}'s SYNCHRONIZE passed ${sm.status.toUpperCase()} to ${attacker.name}!` });
      }
    }
    checkStatusBerryCure(defender, defVol, defSide, events);
    return;
  }

  // Confusion / Swagger / Flatter
  if (eff === 'EFFECT_CONFUSE' || eff === 'EFFECT_TEETER_DANCE' || eff === 'EFFECT_SWAGGER' || eff === 'EFFECT_FLATTER') {
    if (eff === 'EFFECT_SWAGGER') {
      applyStatStageChange(db, defender, defVol, defSide, 1, 2, false, defTimers.mistTurns, events);
    } else if (eff === 'EFFECT_FLATTER') {
      applyStatStageChange(db, defender, defVol, defSide, 4, 1, false, defTimers.mistTurns, events);
    }
    if (defVol.substituteHp > 0 || defVol.confusedTurns > 0 || defAb === ABILITY.ABILITY_OWN_TEMPO) {
      if (eff === 'EFFECT_CONFUSE' || eff === 'EFFECT_TEETER_DANCE') {
        events.push({ type: 'message', text: 'But it failed!' });
      }
    } else {
      defVol.confusedTurns = 2 + randomInt(rng, 4);
      events.push({ type: 'statusAnim', side: defSide, status: 'confuse' });
      events.push({ type: 'message', text: `${defender.name} became confused!` });
      checkStatusBerryCure(defender, defVol, defSide, events);
    }
    return;
  }

  // Leech Seed / Curse / Nightmare / Perish Song / Yawn / Disable / Taunt / Encore / Focus Energy / Mean Look
  if (eff === 'EFFECT_LEECH_SEED') {
    if (defender.types.includes(TYPE.GRASS) || defVol.leechSeed || defVol.substituteHp > 0) {
      events.push({ type: 'message', text: `It doesn't affect ${defender.name}...` });
    } else {
      defVol.leechSeed = true;
      events.push({ type: 'message', text: `${defender.name} was seeded!` });
    }
  } else if (eff === 'EFFECT_CURSE') {
    if (attacker.types.includes(TYPE.GHOST)) {
      const cost = Math.max(1, Math.floor(attacker.maxHp / 2));
      applyHpDelta(attacker, atkSide, -cost, events);
      defVol.cursed = true;
      events.push({ type: 'message', text: `${attacker.name} cut its own HP and laid a CURSE on ${defender.name}!` });
      if (attacker.hp === 0) {
        events.push({ type: 'cry', side: atkSide, species: attacker.species, mode: 'faint' });
        events.push({ type: 'faint', side: atkSide, species: attacker.species, name: attacker.name });
      }
    } else {
      applyStatStageChange(db, attacker, atkVol, atkSide, 3, -1, true, atkTimers.mistTurns, events);
      applyStatStageChange(db, attacker, atkVol, atkSide, 1, 1, true, atkTimers.mistTurns, events);
      applyStatStageChange(db, attacker, atkVol, atkSide, 2, 1, true, atkTimers.mistTurns, events);
    }
  } else if (eff === 'EFFECT_PERISH_SONG') {
    let hit = false;
    if (atkVol.perishSongTurns === 0) {
      atkVol.perishSongTurns = 4; // decremented to 3 at end of turn 1 -> faints at 0
      hit = true;
    }
    if (defVol.perishSongTurns === 0 && defAb !== ABILITY.ABILITY_SOUNDPROOF) {
      defVol.perishSongTurns = 4;
      hit = true;
    }
    events.push({ type: 'message', text: hit ? 'All POKéMON hearing the song will faint in 3 turns!' : 'But it failed!' });
  } else if (eff === 'EFFECT_YAWN') {
    if (defender.status === 'ok' && defVol.yawnTurns === 0) {
      defVol.yawnTurns = 2;
      events.push({ type: 'message', text: `${defender.name} grew drowsy!` });
    } else {
      events.push({ type: 'message', text: 'But it failed!' });
    }
  } else if (eff === 'EFFECT_FOCUS_ENERGY') {
    atkVol.focusEnergy = true;
    events.push({ type: 'message', text: `${attacker.name} is getting pumped!` });
  } else if (eff === 'EFFECT_MEAN_LOOK') {
    defVol.trapped = true;
    events.push({ type: 'message', text: `${defender.name} can no longer escape!` });
  } else if (eff === 'EFFECT_TAUNT') {
    defVol.tauntTurns = 2;
    events.push({ type: 'message', text: `${defender.name} fell for the TAUNT!` });
  } else if (eff === 'EFFECT_TORMENT') {
    defVol.torment = true;
    events.push({ type: 'message', text: `${defender.name} was subjected to TORMENT!` });
  } else if (eff === 'EFFECT_DISABLE') {
    if (defVol.lastMoveId && defVol.disabledTurns === 0) {
      defVol.disabledMoveId = defVol.lastMoveId;
      defVol.disabledTurns = 2 + randomInt(rng, 4);
      events.push({ type: 'message', text: `${defender.name}'s move was disabled!` });
    } else {
      events.push({ type: 'message', text: 'But it failed!' });
    }
  } else if (eff === 'EFFECT_ENCORE') {
    if (defVol.lastMoveId && defVol.encoreTurns === 0) {
      defVol.encoreMoveId = defVol.lastMoveId;
      defVol.encoreTurns = 3 + randomInt(rng, 4);
      events.push({ type: 'message', text: `${defender.name} received an ENCORE!` });
    } else {
      events.push({ type: 'message', text: 'But it failed!' });
    }
  } else if (eff === 'EFFECT_NIGHTMARE') {
    if (defender.status === 'slp' && !defVol.nightmare) {
      defVol.nightmare = true;
      events.push({ type: 'message', text: `${defender.name} began having a NIGHTMARE!` });
    } else {
      events.push({ type: 'message', text: 'But it failed!' });
    }
  } else if (eff === 'EFFECT_FORESIGHT') {
    defVol.foresight = true;
    events.push({ type: 'message', text: `${defender.name} was identified!` });
  } else if (eff === 'EFFECT_LOCK_ON') {
    atkVol.lockOnTurns = 2;
    events.push({ type: 'message', text: `${attacker.name} took aim at ${defender.name}!` });
  } else if (eff === 'EFFECT_CHARGE') {
    atkVol.charged = true;
    events.push({ type: 'message', text: `${attacker.name} began charging power!` });
  } else if (eff === 'EFFECT_HEAL_BELL') {
    attacker.status = 'ok';
    attacker.sleepTurns = 0;
    attacker.toxicCounter = 0;
    events.push({ type: 'message', text: 'A bell chimed!' });
  } else if (eff === 'EFFECT_REFRESH') {
    if (['psn', 'brn', 'par'].includes(attacker.status)) {
      attacker.status = 'ok';
      attacker.toxicCounter = 0;
      events.push({ type: 'message', text: `${attacker.name}'s status returned to normal!` });
    } else {
      events.push({ type: 'message', text: 'But it failed!' });
    }
  } else if (eff === 'EFFECT_SPLASH') {
    events.push({ type: 'message', text: 'But nothing happened!' });
  } else if (eff === 'EFFECT_ATTRACT') {
    if (attacker.gender !== '-' && defender.gender !== '-' && attacker.gender !== defender.gender && defAb !== ABILITY.ABILITY_OBLIVIOUS) {
      defVol.infatuated = true;
      events.push({ type: 'message', text: `${defender.name} fell in love!` });
    } else {
      events.push({ type: 'message', text: 'But it failed!' });
    }
  } else if (eff === 'EFFECT_MUD_SPORT') {
    atkVol.mudSport = true;
    events.push({ type: 'message', text: "ELECTRICITY's power was weakened!" });
  } else if (eff === 'EFFECT_WATER_SPORT') {
    atkVol.waterSport = true;
    events.push({ type: 'message', text: "FIRE's power was weakened!" });
  } else if (eff === 'EFFECT_INGRAIN') {
    atkVol.ingrain = true;
    events.push({ type: 'message', text: `${attacker.name} planted its roots!` });
  }
}

/** Port of DoFieldEndTurnEffects + DoBattlerEndTurnEffects. */
export function applyAuthenticEndOfTurnEffects(
  db: FireRedDatabase,
  playerMon: MonInstance,
  enemyMon: MonInstance,
  field: BattleFieldState,
  rng: Rng
): BattleVisualEvent[] {
  const events: BattleVisualEvent[] = [];
  const weatherActive = weatherHasEffect(playerMon, field.player, enemyMon, field.enemy);

  // Clear per-turn flags
  field.player.protected = false;
  field.enemy.protected = false;
  field.player.endured = false;
  field.enemy.endured = false;
  field.player.flinched = false;
  field.enemy.flinched = false;
  field.player.magicCoat = false;
  field.enemy.magicCoat = false;
  field.player.snatch = false;
  field.enemy.snatch = false;
  field.player.destinyBond = false;
  field.enemy.destinyBond = false;
  field.player.grudge = false;
  field.enemy.grudge = false;
  field.player.fieldTurns += 1;
  field.enemy.fieldTurns += 1;
  field.player.physicalDmgTaken = 0;
  field.player.specialDmgTaken = 0;
  field.enemy.physicalDmgTaken = 0;
  field.enemy.specialDmgTaken = 0;

  // Wish & Future Sight side timers
  for (const [timers, targetMon, side] of [
    [field.playerSide, playerMon, 'player'],
    [field.enemySide, enemyMon, 'enemy'],
  ] as const) {
    if (timers.wishTurns > 0 && --timers.wishTurns === 0 && targetMon.hp > 0 && targetMon.hp < targetMon.maxHp) {
      applyHpDelta(targetMon, side, timers.wishHeal, events);
      events.push({ type: 'message', text: `${targetMon.name}'s wish came true!` });
    }
    if (timers.futureSightTurns > 0 && --timers.futureSightTurns === 0 && targetMon.hp > 0) {
      applyHpDelta(targetMon, side, -timers.futureSightDmg, events);
      events.push({ type: 'hit', side, effectiveness: 1, isCrit: false, hitNumber: 1, totalHits: 1 });
      events.push({ type: 'message', text: `${targetMon.name} took the FUTURE SIGHT attack!` });
      if (targetMon.hp === 0) {
        events.push({ type: 'cry', side, species: targetMon.species, mode: 'faint' });
        events.push({ type: 'faint', side, species: targetMon.species, name: targetMon.name });
      }
    }
  }

  // Side screen timers
  for (const [timers, label] of [
    [field.playerSide, 'Your'],
    [field.enemySide, "Foe's"],
  ] as const) {
    if (timers.reflectTurns > 0 && --timers.reflectTurns === 0) {
      events.push({ type: 'message', text: `${label} REFLECT wore off!` });
    }
    if (timers.lightScreenTurns > 0 && --timers.lightScreenTurns === 0) {
      events.push({ type: 'message', text: `${label} LIGHT SCREEN wore off!` });
    }
    if (timers.mistTurns > 0 && --timers.mistTurns === 0) {
      events.push({ type: 'message', text: `${label} MIST wore off!` });
    }
    if (timers.safeguardTurns > 0 && --timers.safeguardTurns === 0) {
      events.push({ type: 'message', text: `${label} SAFEGUARD wore off!` });
    }
  }

  // Weather tick
  if (field.weather !== 'none') {
    if (Number.isFinite(field.weatherTurns)) {
      field.weatherTurns -= 1;
    }
    if (field.weatherTurns <= 0) {
      const ended = field.weather;
      field.weather = 'none';
      events.push({ type: 'weather', weather: ended, phase: 'end' });
      events.push({ type: 'message', text: `The ${ended} subsided.` });
    } else if (weatherActive) {
      events.push({ type: 'weather', weather: field.weather, phase: 'tick' });
      if (field.weather === 'sandstorm' || field.weather === 'hail') {
        for (const [mon, vol, side] of [
          [playerMon, field.player, 'player'],
          [enemyMon, field.enemy, 'enemy'],
        ] as const) {
          if (mon.hp <= 0 || vol.semiInvulnerable === 'ground' || vol.semiInvulnerable === 'water') continue;
          const ab = getEffectiveAbility(mon, vol);
          const immune =
            field.weather === 'sandstorm'
              ? mon.types.includes(TYPE.ROCK) ||
                mon.types.includes(TYPE.GROUND) ||
                mon.types.includes(TYPE.STEEL) ||
                ab === ABILITY.ABILITY_SAND_VEIL
              : mon.types.includes(TYPE.ICE);
          if (!immune) {
            const chip = Math.max(1, Math.floor(mon.maxHp / 16));
            applyHpDelta(mon, side, -chip, events);
            events.push({
              type: 'message',
              text: `${mon.name} is buffeted by the ${field.weather === 'sandstorm' ? 'sandstorm' : 'hail'}!`,
            });
            if (mon.hp === 0) {
              events.push({ type: 'cry', side, species: mon.species, mode: 'faint' });
              events.push({ type: 'faint', side, species: mon.species, name: mon.name });
            }
          }
        }
      }
    }
  }

  // Per-battler end-of-turn effects
  const order: Array<{ mon: MonInstance; vol: BattlerVolatile; side: BattleSide; opp: MonInstance; oppVol: BattlerVolatile; oppSide: BattleSide }> = [
    { mon: playerMon, vol: field.player, side: 'player', opp: enemyMon, oppVol: field.enemy, oppSide: 'enemy' },
    { mon: enemyMon, vol: field.enemy, side: 'enemy', opp: playerMon, oppVol: field.player, oppSide: 'player' },
  ];

  for (const { mon, vol, side, opp, oppVol, oppSide } of order) {
    if (mon.hp <= 0) continue;
    const ab = getEffectiveAbility(mon, vol);
    const oppAb = getEffectiveAbility(opp, oppVol);

    // Rain Dish / Ingrain / Leftovers
    if (ab === ABILITY.ABILITY_RAIN_DISH && weatherActive && field.weather === 'rain' && mon.hp < mon.maxHp) {
      applyHpDelta(mon, side, Math.max(1, Math.floor(mon.maxHp / 16)), events);
      events.push({ type: 'message', text: `${mon.name}'s RAIN DISH restored HP!` });
    }
    if (vol.ingrain && mon.hp < mon.maxHp) {
      applyHpDelta(mon, side, Math.max(1, Math.floor(mon.maxHp / 16)), events);
      events.push({ type: 'message', text: `${mon.name} absorbed nutrients with its roots!` });
    }
    if (mon.heldItem === 'leftovers' && mon.hp < mon.maxHp) {
      applyHpDelta(mon, side, Math.max(1, Math.floor(mon.maxHp / 16)), events);
      events.push({ type: 'message', text: `${mon.name} restored a little HP using LEFTOVERS!` });
    }

    // Leech Seed
    if (vol.leechSeed && opp.hp > 0) {
      const dmg = Math.max(1, Math.floor(mon.maxHp / 8));
      const dealt = applyHpDelta(mon, side, -dmg, events);
      if (oppAb === ABILITY.ABILITY_LIQUID_OOZE) {
        applyHpDelta(opp, oppSide, -dealt, events);
        events.push({ type: 'message', text: `${opp.name} sucked up the liquid ooze!` });
      } else {
        applyHpDelta(opp, oppSide, dealt, events);
        events.push({ type: 'message', text: `${mon.name}'s health is sapped by LEECH SEED!` });
      }
      if (mon.hp === 0) {
        events.push({ type: 'cry', side, species: mon.species, mode: 'faint' });
        events.push({ type: 'faint', side, species: mon.species, name: mon.name });
        continue;
      }
    }

    // Poison / Toxic / Burn
    if (mon.status === 'psn') {
      const isToxic = (mon.toxicCounter ?? 0) > 0;
      const dmg = isToxic
        ? Math.max(1, Math.floor((mon.maxHp * (mon.toxicCounter ?? 1)) / 16))
        : Math.max(1, Math.floor(mon.maxHp / 8));
      if (isToxic) mon.toxicCounter = Math.min(15, (mon.toxicCounter ?? 1) + 1);
      events.push({ type: 'statusAnim', side, status: isToxic ? 'tox' : 'psn' });
      applyHpDelta(mon, side, -dmg, events);
      events.push({ type: 'message', text: `${mon.name} is hurt by poison!` });
      if (mon.hp === 0) {
        events.push({ type: 'cry', side, species: mon.species, mode: 'faint' });
        events.push({ type: 'faint', side, species: mon.species, name: mon.name });
        continue;
      }
    } else if (mon.status === 'brn') {
      const dmg = Math.max(1, Math.floor(mon.maxHp / 8));
      events.push({ type: 'statusAnim', side, status: 'brn' });
      applyHpDelta(mon, side, -dmg, events);
      events.push({ type: 'message', text: `${mon.name} is hurt by its burn!` });
      if (mon.hp === 0) {
        events.push({ type: 'cry', side, species: mon.species, mode: 'faint' });
        events.push({ type: 'faint', side, species: mon.species, name: mon.name });
        continue;
      }
    }

    // Nightmare & Curse
    if (vol.nightmare && mon.status === 'slp') {
      const dmg = Math.max(1, Math.floor(mon.maxHp / 4));
      applyHpDelta(mon, side, -dmg, events);
      events.push({ type: 'message', text: `${mon.name} is locked in a NIGHTMARE!` });
      if (mon.hp === 0) {
        events.push({ type: 'cry', side, species: mon.species, mode: 'faint' });
        events.push({ type: 'faint', side, species: mon.species, name: mon.name });
        continue;
      }
    }
    if (vol.cursed) {
      const dmg = Math.max(1, Math.floor(mon.maxHp / 4));
      applyHpDelta(mon, side, -dmg, events);
      events.push({ type: 'message', text: `${mon.name} is afflicted by the CURSE!` });
      if (mon.hp === 0) {
        events.push({ type: 'cry', side, species: mon.species, mode: 'faint' });
        events.push({ type: 'faint', side, species: mon.species, name: mon.name });
        continue;
      }
    }

    // Binding wrap tick
    if (vol.boundTurns > 0) {
      vol.boundTurns -= 1;
      if (vol.boundTurns === 0) {
        events.push({ type: 'message', text: `${mon.name} was freed from ${vol.boundMoveName ?? 'the trap'}!` });
        vol.boundMoveName = null;
      } else {
        const dmg = Math.max(1, Math.floor(mon.maxHp / 16));
        applyHpDelta(mon, side, -dmg, events);
        events.push({ type: 'message', text: `${mon.name} is hurt by ${vol.boundMoveName ?? 'the trap'}!` });
        if (mon.hp === 0) {
          events.push({ type: 'cry', side, species: mon.species, mode: 'faint' });
          events.push({ type: 'faint', side, species: mon.species, name: mon.name });
          continue;
        }
      }
    }

    // Yawn
    if (vol.yawnTurns > 0) {
      vol.yawnTurns -= 1;
      if (vol.yawnTurns === 0 && mon.status === 'ok') {
        const myTimers = side === 'player' ? field.playerSide : field.enemySide;
        if (!canInflictStatus(mon, vol, myTimers, 'slp', field.weather, weatherActive)) {
          mon.status = 'slp';
          mon.sleepTurns = 2 + randomInt(rng, 4);
          events.push({ type: 'statusAnim', side, status: 'slp' });
          events.push({ type: 'message', text: `${mon.name} fell asleep!` });
        }
      }
    }

    // Encore / Disable / Taunt timers
    if (vol.disabledTurns > 0 && --vol.disabledTurns === 0) {
      vol.disabledMoveId = null;
      events.push({ type: 'message', text: `${mon.name} is no longer disabled!` });
    }
    if (vol.encoreTurns > 0 && --vol.encoreTurns === 0) {
      vol.encoreMoveId = null;
      events.push({ type: 'message', text: `${mon.name}'s ENCORE ended!` });
    }
    if (vol.tauntTurns > 0 && --vol.tauntTurns === 0) {
      events.push({ type: 'message', text: `${mon.name}'s TAUNT wore off!` });
    }

    // Perish Song
    if (vol.perishSongTurns > 0) {
      vol.perishSongTurns -= 1;
      events.push({ type: 'message', text: `${mon.name}'s perish count fell to ${vol.perishSongTurns}!` });
      if (vol.perishSongTurns === 0) {
        applyHpDelta(mon, side, -mon.hp, events);
        events.push({ type: 'cry', side, species: mon.species, mode: 'faint' });
        events.push({ type: 'faint', side, species: mon.species, name: mon.name });
        continue;
      }
    }

    // Shed Skin (30%) & Speed Boost
    if (ab === ABILITY.ABILITY_SHED_SKIN && mon.status !== 'ok' && rng.next() < 0.3) {
      mon.status = 'ok';
      mon.sleepTurns = 0;
      mon.toxicCounter = 0;
      events.push({ type: 'message', text: `${mon.name}'s SHED SKIN cured its status!` });
    }
    if (ab === ABILITY.ABILITY_SPEED_BOOST) {
      const myTimers = side === 'player' ? field.playerSide : field.enemySide;
      applyStatStageChange(db, mon, vol, side, 3, 1, true, myTimers.mistTurns, events);
    }

    checkStatusBerryCure(mon, vol, side, events);
  }

  return events;
}

/** Port of IsRunningFromBattleImpossible + TryRunFromBattle (battle_main.c:3002-3059, 4229-4281). */
export function tryEscapeBattle(
  playerMon: MonInstance,
  enemyMon: MonInstance,
  field: BattleFieldState,
  isTrainerBattle: boolean,
  rng: Rng
): { escaped: boolean; reason: string } {
  if (isTrainerBattle) {
    return { escaped: false, reason: "No! There's no running from a TRAINER battle!" };
  }
  const playerAb = getEffectiveAbility(playerMon, field.player);
  const enemyAb = getEffectiveAbility(enemyMon, field.enemy);

  if (playerMon.heldItem === 'smoke_ball' || playerAb === ABILITY.ABILITY_RUN_AWAY) {
    return { escaped: true, reason: 'Got away safely!' };
  }

  const grounded =
    !playerMon.types.includes(TYPE.FLYING) && playerAb !== ABILITY.ABILITY_LEVITATE;
  if (
    field.player.trapped ||
    field.player.boundTurns > 0 ||
    field.player.ingrain ||
    enemyAb === ABILITY.ABILITY_SHADOW_TAG ||
    (enemyAb === ABILITY.ABILITY_ARENA_TRAP && grounded) ||
    (enemyAb === ABILITY.ABILITY_MAGNET_PULL && playerMon.types.includes(TYPE.STEEL))
  ) {
    return { escaped: false, reason: "Can't escape!" };
  }

  if (playerMon.spd >= enemyMon.spd) {
    return { escaped: true, reason: 'Got away safely!' };
  }

  const speedVar = Math.floor((playerMon.spd * 128) / Math.max(1, enemyMon.spd)) + field.runTries * 30;
  field.runTries += 1;
  if ((speedVar & 0xff) > randomInt(rng, 256) || speedVar >= 256) {
    return { escaped: true, reason: 'Got away safely!' };
  }
  return { escaped: false, reason: "Can't escape!" };
}
