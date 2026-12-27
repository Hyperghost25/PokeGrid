import type { FireRedDatabase, MonInstance } from '../data/fireredTypes.ts';
import { ABILITY } from '../data/fireredConstants.ts';
import { TYPE } from '../data/fireredTypes.ts';
import type { BattleSide, BattleVisualEvent, WeatherKind } from './battleEvents.ts';
import { defaultStatStages } from './stats.ts';

/** Per-battler volatile state cleared on switch-out (unless Baton Passed). */
export interface BattlerVolatile {
  accStage: number;
  evasionStage: number;
  confusedTurns: number;
  flinched: boolean;
  infatuated: boolean;
  leechSeed: boolean;
  cursed: boolean;
  nightmare: boolean;
  perishSongTurns: number;
  boundTurns: number;
  boundMoveName: string | null;
  trapped: boolean;
  substituteHp: number;
  protectUses: number;
  protected: boolean;
  endured: boolean;
  focusEnergy: boolean;
  charged: boolean;
  minimized: boolean;
  defenseCurl: boolean;
  foresight: boolean;
  lockOnTurns: number;
  semiInvulnerable: 'air' | 'ground' | 'water' | null;
  chargingMoveIdx: number | null;
  recharging: boolean;
  bideTurns: number;
  bideDamage: number;
  rampageTurns: number;
  lastMoveId: number | null;
  disabledMoveId: number | null;
  disabledTurns: number;
  encoreMoveId: number | null;
  encoreTurns: number;
  tauntTurns: number;
  torment: boolean;
  choicedMoveId: number | null;
  yawnTurns: number;
  flashFire: boolean;
  truantRest: boolean;
  focusPunchReady: boolean;
  physicalDmgTaken: number;
  specialDmgTaken: number;
  mudSport: boolean;
  waterSport: boolean;
  destinyBond: boolean;
  grudge: boolean;
  ingrain: boolean;
  magicCoat: boolean;
  snatch: boolean;
  transformed: boolean;
  fieldTurns: number;
  rolloutCount: number;
  furyCutterCount: number;
  stockpileCount: number;
  uproarTurns: number;
  /** Copied ability via Trace, Role Play, or Skill Swap (null = use mon.ability). */
  effectiveAbility: number | null;
}

export interface BattleSideTimers {
  reflectTurns: number;
  lightScreenTurns: number;
  mistTurns: number;
  safeguardTurns: number;
  spikesLayers: number;
  wishTurns: number;
  wishHeal: number;
  futureSightTurns: number;
  futureSightDmg: number;
}

export interface BattleFieldState {
  weather: WeatherKind;
  weatherTurns: number;
  player: BattlerVolatile;
  enemy: BattlerVolatile;
  playerSide: BattleSideTimers;
  enemySide: BattleSideTimers;
  runTries: number;
  payDayCoins: number;
  sentInPartyIndices: number[];
  /** Battle terrain key from pokefirered (e.g. 'grass', 'longgrass', 'water', 'cave', 'building'). */
  terrain: string;
}

export function createDefaultVolatile(_mon?: MonInstance): BattlerVolatile {
  return {
    accStage: 6,
    evasionStage: 6,
    confusedTurns: 0,
    flinched: false,
    infatuated: false,
    leechSeed: false,
    cursed: false,
    nightmare: false,
    perishSongTurns: 0,
    boundTurns: 0,
    boundMoveName: null,
    trapped: false,
    substituteHp: 0,
    protectUses: 0,
    protected: false,
    endured: false,
    focusEnergy: false,
    charged: false,
    minimized: false,
    defenseCurl: false,
    foresight: false,
    lockOnTurns: 0,
    semiInvulnerable: null,
    chargingMoveIdx: null,
    recharging: false,
    bideTurns: 0,
    bideDamage: 0,
    rampageTurns: 0,
    lastMoveId: null,
    disabledMoveId: null,
    disabledTurns: 0,
    encoreMoveId: null,
    encoreTurns: 0,
    tauntTurns: 0,
    torment: false,
    choicedMoveId: null,
    yawnTurns: 0,
    flashFire: false,
    truantRest: false,
    focusPunchReady: false,
    physicalDmgTaken: 0,
    specialDmgTaken: 0,
    mudSport: false,
    waterSport: false,
    destinyBond: false,
    grudge: false,
    ingrain: false,
    magicCoat: false,
    snatch: false,
    transformed: false,
    fieldTurns: 0,
    rolloutCount: 0,
    furyCutterCount: 0,
    stockpileCount: 0,
    uproarTurns: 0,
    effectiveAbility: null,
  };
}

export function createDefaultSideTimers(): BattleSideTimers {
  return {
    reflectTurns: 0,
    lightScreenTurns: 0,
    mistTurns: 0,
    safeguardTurns: 0,
    spikesLayers: 0,
    wishTurns: 0,
    wishHeal: 0,
    futureSightTurns: 0,
    futureSightDmg: 0,
  };
}

export function createBattleFieldState(
  terrain = 'grass',
  playerLead?: MonInstance,
  enemyLead?: MonInstance
): BattleFieldState {
  return {
    weather: 'none',
    weatherTurns: 0,
    player: createDefaultVolatile(playerLead),
    enemy: createDefaultVolatile(enemyLead),
    playerSide: createDefaultSideTimers(),
    enemySide: createDefaultSideTimers(),
    runTries: 0,
    payDayCoins: 0,
    sentInPartyIndices: [0],
    terrain,
  };
}

export function getEffectiveAbility(mon: MonInstance, vol: BattlerVolatile): number {
  return vol.effectiveAbility ?? mon.ability;
}

export function weatherHasEffect(
  playerMon: MonInstance,
  playerVol: BattlerVolatile,
  enemyMon: MonInstance,
  enemyVol: BattlerVolatile
): boolean {
  const pa = getEffectiveAbility(playerMon, playerVol);
  const ea = getEffectiveAbility(enemyMon, enemyVol);
  return (
    pa !== ABILITY.ABILITY_CLOUD_NINE &&
    pa !== ABILITY.ABILITY_AIR_LOCK &&
    ea !== ABILITY.ABILITY_CLOUD_NINE &&
    ea !== ABILITY.ABILITY_AIR_LOCK
  );
}

/** Natural Cure & volatile clear on switch-out; releases opponent trap/wrap/infatuation if tied to switcher. */
export function handleSwitchOut(
  mon: MonInstance,
  field: BattleFieldState,
  side: BattleSide,
  batonPass = false
): BattlerVolatile | null {
  if (getEffectiveAbility(mon, field[side]) === ABILITY.ABILITY_NATURAL_CURE && mon.hp > 0) {
    mon.status = 'ok';
    mon.sleepTurns = 0;
    mon.toxicCounter = 0;
  }

  const oppSide: BattleSide = side === 'player' ? 'enemy' : 'player';
  field[oppSide].trapped = false;
  field[oppSide].boundTurns = 0;
  field[oppSide].boundMoveName = null;
  field[oppSide].infatuated = false;

  if (batonPass) {
    const prev = field[side];
    return {
      ...createDefaultVolatile(mon),
      accStage: prev.accStage,
      evasionStage: prev.evasionStage,
      confusedTurns: prev.confusedTurns,
      focusEnergy: prev.focusEnergy,
      substituteHp: prev.substituteHp,
      trapped: prev.trapped,
      cursed: prev.cursed,
      leechSeed: prev.leechSeed,
      perishSongTurns: prev.perishSongTurns,
      ingrain: prev.ingrain,
      mudSport: prev.mudSport,
      waterSport: prev.waterSport,
      lockOnTurns: prev.lockOnTurns,
    };
  }

  mon.statStages = defaultStatStages();
  return null;
}

/** Port of Cmd_switchineffects: Spikes, Weather ability, Intimidate, Trace, White Herb. */
export function applySwitchInEffects(
  db: FireRedDatabase,
  field: BattleFieldState,
  side: BattleSide,
  mon: MonInstance,
  opp: MonInstance,
  batonPassedVol?: BattlerVolatile | null
): BattleVisualEvent[] {
  const events: BattleVisualEvent[] = [];
  const oppSide: BattleSide = side === 'player' ? 'enemy' : 'player';
  const mySideTimers = side === 'player' ? field.playerSide : field.enemySide;

  if (batonPassedVol) {
    field[side] = { ...batonPassedVol, effectiveAbility: null };
  } else {
    mon.statStages = defaultStatStages();
    field[side] = createDefaultVolatile(mon);
  }

  const vol = field[side];
  const oppVol = field[oppSide];
  const ability = getEffectiveAbility(mon, vol);
  const abilityName = db.abilities?.[String(ability)]?.name ?? '';

  // 1. Spikes entry hazard (non-Flying, non-Levitate)
  const isGrounded =
    mon.types[0] !== TYPE.FLYING &&
    mon.types[1] !== TYPE.FLYING &&
    ability !== ABILITY.ABILITY_LEVITATE;

  if (mySideTimers.spikesLayers > 0 && isGrounded && mon.hp > 0) {
    const layers = Math.min(3, mySideTimers.spikesLayers);
    const divisor = (5 - layers) * 2; // 1->8, 2->6, 3->4
    const dmg = Math.max(1, Math.floor(mon.maxHp / divisor));
    const fromHp = mon.hp;
    mon.hp = Math.max(0, mon.hp - dmg);
    if (mon.hp === 0) mon.status = 'fnt';
    events.push({ type: 'hpDrain', side, fromHp, toHp: mon.hp, maxHp: mon.maxHp });
    events.push({ type: 'message', text: `${mon.name} is hurt by SPIKES!` });
    if (mon.hp === 0) {
      events.push({ type: 'cry', side, species: mon.species, mode: 'faint' });
      events.push({ type: 'faint', side, species: mon.species, name: mon.name });
      return events;
    }
  }

  // 2. Weather-summoning abilities (Drizzle, Drought, Sand Stream)
  if (ability === ABILITY.ABILITY_DRIZZLE && field.weather !== 'rain') {
    field.weather = 'rain';
    field.weatherTurns = Number.POSITIVE_INFINITY;
    events.push({ type: 'ability', side, monName: mon.name, abilityName });
    events.push({ type: 'weather', weather: 'rain', phase: 'start' });
    events.push({ type: 'message', text: `${mon.name}'s DRIZZLE made it rain!` });
  } else if (ability === ABILITY.ABILITY_DROUGHT && field.weather !== 'sun') {
    field.weather = 'sun';
    field.weatherTurns = Number.POSITIVE_INFINITY;
    events.push({ type: 'ability', side, monName: mon.name, abilityName });
    events.push({ type: 'weather', weather: 'sun', phase: 'start' });
    events.push({ type: 'message', text: `${mon.name}'s DROUGHT intensified the sun's rays!` });
  } else if (ability === ABILITY.ABILITY_SAND_STREAM && field.weather !== 'sandstorm') {
    field.weather = 'sandstorm';
    field.weatherTurns = Number.POSITIVE_INFINITY;
    events.push({ type: 'ability', side, monName: mon.name, abilityName });
    events.push({ type: 'weather', weather: 'sandstorm', phase: 'start' });
    events.push({ type: 'message', text: `${mon.name}'s SAND STREAM whipped up a sandstorm!` });
  }

  // Forecast (Castform type change)
  if (ability === ABILITY.ABILITY_FORECAST && mon.species === 'castform') {
    const targetType =
      field.weather === 'rain'
        ? TYPE.WATER
        : field.weather === 'sun'
          ? TYPE.FIRE
          : field.weather === 'hail'
            ? TYPE.ICE
            : TYPE.NORMAL;
    if (mon.types[0] !== targetType) {
      mon.types = [targetType, targetType];
      const tName = db.types[targetType] ?? 'NORMAL';
      events.push({ type: 'ability', side, monName: mon.name, abilityName: abilityName || 'FORECAST' });
      events.push({ type: 'message', text: `${mon.name} transformed into the ${tName} type!` });
    }
  }

  // 3. Intimidate
  if (ability === ABILITY.ABILITY_INTIMIDATE && opp.hp > 0) {
    const oppAbility = getEffectiveAbility(opp, oppVol);
    const oppSideTimers = oppSide === 'player' ? field.playerSide : field.enemySide;
    events.push({ type: 'ability', side, monName: mon.name, abilityName: abilityName || 'INTIMIDATE' });
    const blocked =
      oppVol.substituteHp > 0 ||
      oppSideTimers.mistTurns > 0 ||
      oppAbility === ABILITY.ABILITY_CLEAR_BODY ||
      oppAbility === ABILITY.ABILITY_WHITE_SMOKE ||
      oppAbility === ABILITY.ABILITY_HYPER_CUTTER;
    if (!blocked && opp.statStages[1] > 0) {
      opp.statStages[1] -= 1;
      events.push({ type: 'statAnim', side: oppSide, direction: 'down', sharply: false });
      events.push({ type: 'message', text: `${mon.name}'s INTIMIDATE cuts ${opp.name}'s ATTACK!` });
    } else if (blocked) {
      events.push({ type: 'message', text: `${opp.name}'s stats were not lowered!` });
    }
  }

  // 4. Trace
  if (ability === ABILITY.ABILITY_TRACE && opp.hp > 0) {
    const oppAbility = getEffectiveAbility(opp, oppVol);
    if (oppAbility > 0 && oppAbility !== ABILITY.ABILITY_TRACE && oppAbility !== ABILITY.ABILITY_FORECAST) {
      vol.effectiveAbility = oppAbility;
      const tracedName = db.abilities?.[String(oppAbility)]?.name ?? 'ability';
      events.push({ type: 'ability', side, monName: mon.name, abilityName: abilityName || 'TRACE' });
      events.push({ type: 'message', text: `${mon.name} TRACED ${opp.name}'s ${tracedName}!` });
    }
  }

  // 5. White Herb check
  if (mon.heldItem === 'white_herb') {
    let restored = false;
    for (let i = 1; i <= 5; i++) {
      if (mon.statStages[i] < 6) {
        mon.statStages[i] = 6;
        restored = true;
      }
    }
    if (vol.accStage < 6) {
      vol.accStage = 6;
      restored = true;
    }
    if (vol.evasionStage < 6) {
      vol.evasionStage = 6;
      restored = true;
    }
    if (restored) {
      mon.heldItem = null;
      events.push({ type: 'statAnim', side, direction: 'up', sharply: false });
      events.push({ type: 'message', text: `${mon.name} restored its status using WHITE HERB!` });
    }
  }

  return events;
}
