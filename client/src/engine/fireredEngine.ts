/**
 * FireRed Gen-3 Battle & Progression Engine (ported from pokefirered C source).
 *
 * Consumes /data/firered_db.json (v2) converted directly from pokefirered/:
 * - CalculateMonStats / ModifyStatByNature / GetLevelFromMonExp (src/pokemon.c)
 * - CalculateBaseDamage / IS_TYPE_PHYSICAL (src/pokemon.c, include/battle.h)
 * - GetWhoStrikesFirst / SetActionsAndBattlersTurnOrder (src/battle_main.c)
 * - Cmd_damagecalc / Cmd_typecalc / gTypeEffectiveness (src/battle_main.c, src/battle_script_commands.c)
 * - Cmd_handleballthrow / sBallCatchBonuses (src/battle_script_commands.c)
 * - Cmd_getexp / GiveBoxMonInitialMoveset / Evolution (src/pokemon.c, src/data/pokemon/evolution.h)
 * - Cries & Move Animation hints (sound/cry_tables.inc, data/battle_anim_scripts.s)
 */

export type StatusCondition = 'ok' | 'psn' | 'par' | 'slp' | 'frz' | 'brn' | 'fnt';

export interface PokedexMeta {
  dexId: number;
  category: string;
  height: number;
  weight: number;
  description: string;
}

export interface SpeciesRecord {
  id: number;
  slug: string;
  name: string;
  /** [hp, atk, def, spd, spatk, spdef] */
  baseStats: [number, number, number, number, number, number];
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
  sacredAsh: boolean;
  levelUp: boolean;
  evoStone: boolean;
  ballMultiplier: number;
  hasIcon: boolean;
}

export interface WildZoneRecord {
  mapId: string;
  name: string;
  encounterRate: number;
  slots: Array<{
    species: string;
    minLevel: number;
    maxLevel: number;
    weight: number;
  }>;
}

export interface ParticleMeta {
  w: number;
  h: number;
  frameW: number;
  frameH: number;
  frames: number;
}

export interface MoveAnimHint {
  tags: string[];
  monMove: 'lunge' | 'dip' | 'sway' | 'shake' | 'scale' | null;
  targetSide: boolean;
  se: string | null;
}

export interface TrainerMonSpec {
  species: string;
  level: number;
  iv: number;
  heldItem: string | null;
  moves: number[];
}

export interface TrainerRecord {
  slug: string;
  name: string;
  class: string;
  pic: string;
  doubleBattle: boolean;
  items: string[];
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
  particles?: Record<string, ParticleMeta>;
  moveAnims?: Record<string, MoveAnimHint>;
  terrains?: string[];
  species: Record<string, SpeciesRecord>;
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

const TYPE_GROUND = 4;
const TYPE_MYSTERY = 9;
const TYPE_FIRE = 10;
const TYPE_WATER = 11;
const TYPE_GRASS = 12;
const TYPE_ICE = 15;
const TYPE_FORESIGHT = 254;

const ABILITY_LEVITATE = 26;
const ABILITY_HUGE_POWER = 37;
const ABILITY_THICK_FAT = 47;
const ABILITY_OVERGROW = 65;
const ABILITY_BLAZE = 66;
const ABILITY_TORRENT = 67;
const ABILITY_SWARM = 68;
const ABILITY_PURE_POWER = 74;
const ABILITY_WONDER_GUARD = 25;

export function isTypePhysical(typeId: number): boolean {
  return typeId < TYPE_MYSTERY;
}

export function defaultStatStages(): [number, number, number, number, number, number] {
  return [6, 6, 6, 6, 6, 6];
}

export class FireRedEngine {
  public readonly db: FireRedDatabase;
  private readonly speciesList: SpeciesRecord[];
  private activeCryAudio: HTMLAudioElement | null = null;

  constructor(db: FireRedDatabase) {
    this.db = db;
    this.speciesList = Object.values(db.species);
  }

  public getSpecies(slug: string): SpeciesRecord | undefined {
    return this.db.species[slug];
  }

  public getAllSpecies(): SpeciesRecord[] {
    return this.speciesList;
  }

  public getTypeName(typeId: number): string {
    return this.db.types[typeId] ?? 'NORMAL';
  }

  public getSpriteUrl(speciesSlug: string, kind: 'front' | 'back' | 'icon' | 'icon_sheet', isShiny = false): string {
    if (isShiny && (kind === 'front' || kind === 'back')) {
      return `/assets/ui/pokemon/${speciesSlug}_${kind}_shiny.png`;
    }
    return `/assets/ui/pokemon/${speciesSlug}_${kind}.png`;
  }

  public getMoveAnim(moveId: number): { hint: MoveAnimHint | null; particle: ParticleMeta | null } {
    const hint = this.db.moveAnims?.[String(moveId)] ?? null;
    if (!hint || hint.tags.length === 0) return { hint, particle: null };
    const tag = hint.tags[0];
    return { hint, particle: this.db.particles?.[tag] ?? null };
  }

  public playCry(speciesSlug: string, volume = 0.38): void {
    if (typeof Audio === 'undefined') return;
    const cryFile = this.db.species[speciesSlug]?.cry;
    if (!cryFile) return;
    try {
      if (this.activeCryAudio) {
        this.activeCryAudio.pause();
      }
      const audio = new Audio(`/assets/audio/cries/${cryFile}`);
      audio.volume = volume;
      this.activeCryAudio = audio;
      void audio.play().catch(() => {
        // Ignore browser autoplay restrictions before user gesture
      });
    } catch {
      // Non-browser environment (e.g., Node smoke test)
    }
  }

  public getExpForLevel(speciesSlug: string, level: number): number {
    const sp = this.db.species[speciesSlug];
    if (!sp) return 0;
    const clamped = Math.max(1, Math.min(100, level));
    return this.db.experienceTables[sp.growthRate]?.[clamped] ?? clamped ** 3;
  }

  public getLevelFromExp(speciesSlug: string, exp: number): number {
    const sp = this.db.species[speciesSlug];
    if (!sp) return 1;
    const tbl = this.db.experienceTables[sp.growthRate];
    if (!tbl) return 1;
    let level = 1;
    while (level <= 100 && tbl[level] <= exp) {
      level += 1;
    }
    return Math.max(1, level - 1);
  }

  public getExpProgressPct(mon: MonInstance): number {
    const curLvlExp = this.getExpForLevel(mon.species, mon.level);
    const nextLvlExp = this.getExpForLevel(mon.species, Math.min(100, mon.level + 1));
    const span = nextLvlExp - curLvlExp;
    if (span <= 0) return 100;
    return Math.max(0, Math.min(100, Math.round(((mon.exp - curLvlExp) / span) * 100)));
  }

  /**
   * Port of CalculateMonStats + ModifyStatByNature (pokefirered/src/pokemon.c).
   */
  public recalculateStats(mon: MonInstance, preserveHpDelta = true): void {
    const sp = this.db.species[mon.species];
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
      const mod = this.db.natures[mon.nature]?.mods[statIdx - 1] ?? 0;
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

  private toMoveSlot(mv: MoveRecord): MonMoveSlot {
    return {
      moveId: mv.id,
      slug: mv.slug,
      name: mv.name,
      type: mv.type,
      typeName: this.getTypeName(mv.type),
      power: mv.power,
      accuracy: mv.accuracy,
      pp: mv.pp,
      maxPp: mv.pp,
      priority: mv.priority,
      effectName: mv.effectName,
      secondaryEffectChance: mv.secondaryEffectChance,
    };
  }

  /**
   * Port of GiveBoxMonInitialMoveset (pokefirered/src/pokemon.c).
   */
  public buildInitialMoveset(speciesSlug: string, level: number): MonMoveSlot[] {
    const sp = this.db.species[speciesSlug];
    if (!sp) return [];

    const learned: MoveRecord[] = [];
    for (const [reqLvl, moveId] of sp.learnset) {
      if (reqLvl > level) break;
      const mv = this.db.moves[String(moveId)];
      if (!mv) continue;
      if (learned.some((m) => m.id === mv.id)) continue;
      if (learned.length >= 4) learned.shift();
      learned.push(mv);
    }

    if (learned.length === 0) {
      const tackle = this.db.moves['33'] ?? Object.values(this.db.moves)[0];
      if (tackle) learned.push(tackle);
    }

    return learned.map((mv) => this.toMoveSlot(mv));
  }

  public createMon(
    speciesSlug: string,
    level: number,
    opts?: { nature?: number; ivs?: MonInstance['ivs']; shiny?: boolean; moves?: number[]; heldItem?: string | null }
  ): MonInstance {
    const sp = this.db.species[speciesSlug] ?? this.speciesList[0];
    const lvl = Math.max(1, Math.min(100, level));
    const ivs: MonInstance['ivs'] = opts?.ivs ?? [
      Math.floor(Math.random() * 32),
      Math.floor(Math.random() * 32),
      Math.floor(Math.random() * 32),
      Math.floor(Math.random() * 32),
      Math.floor(Math.random() * 32),
      Math.floor(Math.random() * 32),
    ];
    const nature = opts?.nature ?? Math.floor(Math.random() * 25);
    const ability = sp.abilities[1] && Math.random() >= 0.5 ? sp.abilities[1] : sp.abilities[0];
    let gender: MonInstance['gender'] = '-';
    if (sp.genderRatio === 255) gender = '-';
    else if (sp.genderRatio === 254) gender = 'F';
    else if (sp.genderRatio === 0) gender = 'M';
    else gender = Math.floor(Math.random() * 256) < sp.genderRatio ? 'F' : 'M';

    // Gen-3 shiny odds: 8 / 65536 = 1 / 8192
    const isShiny = opts?.shiny ?? Math.floor(Math.random() * 8192) === 0;

    const customMoves = opts?.moves?.length
      ? opts.moves.map((id) => this.db.moves[String(id)]).filter((m): m is MoveRecord => Boolean(m)).map((m) => this.toMoveSlot(m))
      : null;

    const mon: MonInstance = {
      species: sp.slug,
      name: sp.name,
      types: [sp.types[0], sp.types[1]],
      level: lvl,
      exp: this.getExpForLevel(sp.slug, lvl),
      nature,
      ability,
      ivs,
      evs: [0, 0, 0, 0, 0, 0],
      hp: 0,
      maxHp: 0,
      atk: 5,
      def: 5,
      spd: 5,
      spAtk: 5,
      spDef: 5,
      gender,
      status: 'ok',
      sleepTurns: 0,
      isShiny,
      heldItem: opts?.heldItem ?? null,
      moves: customMoves && customMoves.length > 0 ? customMoves : this.buildInitialMoveset(sp.slug, lvl),
      statStages: defaultStatStages(),
    };
    this.recalculateStats(mon, false);
    return mon;
  }

  /**
   * Port of GetWhoStrikesFirst (pokefirered/src/battle_main.c:3500-3621).
   * Returns true if `a` acts before `b`.
   */
  public whoGoesFirst(a: MonInstance, moveA: MonMoveSlot, b: MonInstance, moveB: MonMoveSlot): boolean {
    if (moveA.priority !== moveB.priority) {
      return moveA.priority > moveB.priority;
    }
    const effSpeed = (m: MonInstance): number => {
      let spd = this.applyStatStage(m.spd, m.statStages[3]);
      if (m.status === 'par') spd = Math.floor(spd / 4);
      return spd;
    };
    const spdA = effSpeed(a);
    const spdB = effSpeed(b);
    if (spdA !== spdB) return spdA > spdB;
    return Math.random() < 0.5;
  }

  /**
   * Port of Cmd_typecalc over gTypeEffectiveness (src/battle_main.c & battle_script_commands.c).
   */
  public getTypeEffectiveness(moveType: number, defTypes: [number, number], defAbility = 0): number {
    if (defAbility === ABILITY_LEVITATE && moveType === TYPE_GROUND) {
      return 0;
    }

    let mult = 1.0;
    const t1 = defTypes[0];
    const t2 = defTypes[1];

    for (const [atk, def, mulTenths] of this.db.typeChart) {
      if (atk === TYPE_FORESIGHT) break;
      if (atk !== moveType) continue;
      if (def === t1) mult *= mulTenths / 10;
      if (def === t2 && t1 !== t2) mult *= mulTenths / 10;
    }

    if (defAbility === ABILITY_WONDER_GUARD && mult < 2.0) {
      return 0;
    }
    return mult;
  }

  private applyStatStage(stat: number, stage: number): number {
    const ratio = this.db.statStageRatios[Math.max(0, Math.min(12, stage))] ?? [10, 10];
    return Math.floor((stat * ratio[0]) / ratio[1]);
  }

  /**
   * Port of AtkCanceller_UnableToUseMove + CalculateBaseDamage + Cmd_damagecalc + Cmd_typecalc + Random roll.
   */
  public calculateMoveOutcome(attacker: MonInstance, defender: MonInstance, move: MonMoveSlot): DamageResult {
    const empty = (blockedNote: string | null = null, missed = false): DamageResult => ({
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
    });

    // Status pre-move checks (pokefirered/src/battle_script_commands.c AtkCanceller_UnableToUseMove)
    if (attacker.status === 'slp') {
      if (attacker.sleepTurns > 0) attacker.sleepTurns -= 1;
      if (attacker.sleepTurns > 0) {
        return empty(`${attacker.name} is fast asleep!`);
      }
      attacker.status = 'ok';
    }
    if (attacker.status === 'frz') {
      if (Math.random() < 0.2 || move.type === TYPE_FIRE) {
        attacker.status = 'ok';
      } else {
        return empty(`${attacker.name} is frozen solid!`);
      }
    }
    if (attacker.status === 'par' && Math.random() < 0.25) {
      return empty(`${attacker.name} is paralyzed! It can't move!`);
    }

    // Accuracy check (accuracy === 0 or EFFECT_ALWAYS_HIT means never-miss)
    if (move.accuracy > 0 && move.effectName !== 'EFFECT_ALWAYS_HIT' && Math.random() * 100 + 1 > move.accuracy) {
      return empty(null, true);
    }

    // Non-damaging status / stat moves (power === 0)
    if (move.power === 0) {
      return this.applyStatusOrStatMove(attacker, defender, move);
    }

    const type = move.type;
    if (type === TYPE_MYSTERY) return empty();

    const effectiveness = this.getTypeEffectiveness(type, defender.types, defender.ability);
    if (effectiveness === 0) {
      return { ...empty(), effectiveness: 0 };
    }

    // Fixed-damage moves (Dragon Rage = 40, Sonic Boom = 20, Night Shade/Seismic Toss = level)
    if (move.effectName === 'EFFECT_DRAGON_RAGE') {
      return { ...empty(), damage: 40, hitCount: 1, effectiveness: 1 };
    }
    if (move.effectName === 'EFFECT_SONICBOOM') {
      return { ...empty(), damage: 20, hitCount: 1, effectiveness: 1 };
    }
    if (move.effectName === 'EFFECT_LEVEL_DAMAGE') {
      return { ...empty(), damage: attacker.level, hitCount: 1, effectiveness: 1 };
    }

    const critRate = move.effectName === 'EFFECT_HIGH_CRITICAL' ? 1 / 8 : 1 / 16;
    const isCrit = Math.random() < critRate;
    const critMult = isCrit ? 2 : 1;

    let power = move.power;
    if (
      (type === TYPE_GRASS && attacker.ability === ABILITY_OVERGROW && attacker.hp <= Math.floor(attacker.maxHp / 3)) ||
      (type === TYPE_FIRE && attacker.ability === ABILITY_BLAZE && attacker.hp <= Math.floor(attacker.maxHp / 3)) ||
      (type === TYPE_WATER && attacker.ability === ABILITY_TORRENT && attacker.hp <= Math.floor(attacker.maxHp / 3)) ||
      (type === 6 && attacker.ability === ABILITY_SWARM && attacker.hp <= Math.floor(attacker.maxHp / 3))
    ) {
      power = Math.floor((150 * power) / 100);
    }

    let atk = attacker.atk;
    let def = defender.def;
    let spAtk = attacker.spAtk;
    const spDef = defender.spDef;

    if (attacker.ability === ABILITY_HUGE_POWER || attacker.ability === ABILITY_PURE_POWER) {
      atk *= 2;
    }
    if (defender.ability === ABILITY_THICK_FAT && (type === TYPE_FIRE || type === TYPE_ICE)) {
      spAtk = Math.floor(spAtk / 2);
    }
    if (move.effectName === 'EFFECT_EXPLOSION') {
      def = Math.max(1, Math.floor(def / 2));
    }

    let baseDamage: number;
    if (isTypePhysical(type)) {
      const effAtk = isCrit && attacker.statStages[1] < 6 ? atk : this.applyStatStage(atk, attacker.statStages[1]);
      const effDef = Math.max(1, isCrit && defender.statStages[2] > 6 ? def : this.applyStatStage(def, defender.statStages[2]));
      baseDamage = Math.floor(Math.floor((effAtk * power * (Math.floor((2 * attacker.level) / 5) + 2)) / effDef) / 50);
      if (attacker.status === 'brn') baseDamage = Math.floor(baseDamage / 2);
      if (baseDamage === 0) baseDamage = 1;
    } else {
      const effSpAtk = isCrit && attacker.statStages[4] < 6 ? spAtk : this.applyStatStage(spAtk, attacker.statStages[4]);
      const effSpDef = Math.max(1, isCrit && defender.statStages[5] > 6 ? spDef : this.applyStatStage(spDef, defender.statStages[5]));
      baseDamage = Math.floor(Math.floor((effSpAtk * power * (Math.floor((2 * attacker.level) / 5) + 2)) / effSpDef) / 50);
      if (baseDamage === 0) baseDamage = 1;
    }

    const stab = attacker.types[0] === type || attacker.types[1] === type;

    // Multi-hit count (Gen 3 weights: 2=3/8, 3=3/8, 4=1/8, 5=1/8)
    let hitCount = 1;
    if (move.effectName === 'EFFECT_DOUBLE_HIT') {
      hitCount = 2;
    } else if (move.effectName === 'EFFECT_MULTI_HIT') {
      const r = Math.floor(Math.random() * 8);
      hitCount = r < 3 ? 2 : r < 6 ? 3 : r === 6 ? 4 : 5;
    }

    let totalDmg = 0;
    for (let h = 0; h < hitCount; h++) {
      let dmg = (baseDamage + 2) * critMult;
      if (stab) dmg = Math.floor((dmg * 15) / 10);
      dmg = Math.max(1, Math.floor(dmg * effectiveness));
      const roll = 85 + Math.floor(Math.random() * 16);
      totalDmg += Math.max(1, Math.floor((dmg * roll) / 100));
    }

    const recoilDamage =
      move.effectName === 'EFFECT_RECOIL' || move.effectName === 'EFFECT_RECOIL_IF_MISS'
        ? Math.max(1, Math.floor(totalDmg / 4))
        : move.effectName === 'EFFECT_DOUBLE_EDGE'
          ? Math.max(1, Math.floor(totalDmg / 3))
          : 0;
    const healDamage = move.effectName === 'EFFECT_ABSORB' ? Math.max(1, Math.floor(totalDmg / 2)) : 0;

    let statusApplied: StatusCondition | null = null;
    if (defender.status === 'ok' && move.secondaryEffectChance > 0 && Math.random() * 100 < move.secondaryEffectChance) {
      if (move.effectName === 'EFFECT_PARALYZE_HIT') statusApplied = 'par';
      else if (move.effectName === 'EFFECT_BURN_HIT') statusApplied = 'brn';
      else if (move.effectName === 'EFFECT_POISON_HIT' || move.effectName === 'EFFECT_TOXIC_HIT') statusApplied = 'psn';
      else if (move.effectName === 'EFFECT_FREEZE_HIT') statusApplied = 'frz';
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
  public applyEndOfTurnStatus(mon: MonInstance): { damage: number; note: string | null } {
    if (mon.hp <= 0) return { damage: 0, note: null };
    if (mon.status === 'psn') {
      const dmg = Math.max(1, Math.floor(mon.maxHp / 8));
      mon.hp = Math.max(0, mon.hp - dmg);
      if (mon.hp === 0) mon.status = 'fnt';
      return { damage: dmg, note: `${mon.name} is hurt by poison (-${dmg} HP)!` };
    }
    if (mon.status === 'brn') {
      const dmg = Math.max(1, Math.floor(mon.maxHp / 8));
      mon.hp = Math.max(0, mon.hp - dmg);
      if (mon.hp === 0) mon.status = 'fnt';
      return { damage: dmg, note: `${mon.name} is hurt by its burn (-${dmg} HP)!` };
    }
    return { damage: 0, note: null };
  }

  private applyStatusOrStatMove(attacker: MonInstance, defender: MonInstance, move: MonMoveSlot): DamageResult {
    let statusApplied: StatusCondition | null = null;
    let note = `${attacker.name} used ${move.name}!`;
    const eff = move.effectName;

    if (eff === 'EFFECT_ATTACK_DOWN' || eff === 'EFFECT_ATTACK_DOWN_2') {
      const delta = eff.endsWith('_2') ? 2 : 1;
      defender.statStages[1] = Math.max(0, defender.statStages[1] - delta);
      note = `${attacker.name} used ${move.name}! ${defender.name}'s Attack fell!`;
    } else if (eff === 'EFFECT_DEFENSE_DOWN' || eff === 'EFFECT_DEFENSE_DOWN_2') {
      const delta = eff.endsWith('_2') ? 2 : 1;
      defender.statStages[2] = Math.max(0, defender.statStages[2] - delta);
      note = `${attacker.name} used ${move.name}! ${defender.name}'s Defense fell!`;
    } else if (eff === 'EFFECT_SPEED_DOWN' || eff === 'EFFECT_SPEED_DOWN_2') {
      const delta = eff.endsWith('_2') ? 2 : 1;
      defender.statStages[3] = Math.max(0, defender.statStages[3] - delta);
      note = `${attacker.name} used ${move.name}! ${defender.name}'s Speed fell!`;
    } else if (eff === 'EFFECT_ATTACK_UP' || eff === 'EFFECT_ATTACK_UP_2') {
      const delta = eff.endsWith('_2') ? 2 : 1;
      attacker.statStages[1] = Math.min(12, attacker.statStages[1] + delta);
      note = `${attacker.name} used ${move.name}! ${attacker.name}'s Attack rose!`;
    } else if (eff === 'EFFECT_DEFENSE_UP' || eff === 'EFFECT_DEFENSE_UP_2') {
      const delta = eff.endsWith('_2') ? 2 : 1;
      attacker.statStages[2] = Math.min(12, attacker.statStages[2] + delta);
      note = `${attacker.name} used ${move.name}! ${attacker.name}'s Defense rose!`;
    } else if (eff === 'EFFECT_PARALYZE' && defender.status === 'ok') {
      statusApplied = 'par';
      note = `${attacker.name} used ${move.name}! ${defender.name} is paralyzed!`;
    } else if ((eff === 'EFFECT_POISON' || eff === 'EFFECT_TOXIC') && defender.status === 'ok') {
      statusApplied = 'psn';
      note = `${attacker.name} used ${move.name}! ${defender.name} was poisoned!`;
    } else if (eff === 'EFFECT_SLEEP' && defender.status === 'ok') {
      statusApplied = 'slp';
      defender.sleepTurns = 2 + Math.floor(Math.random() * 4);
      note = `${attacker.name} used ${move.name}! ${defender.name} fell asleep!`;
    } else if (eff === 'EFFECT_WILL_O_WISP' && defender.status === 'ok') {
      statusApplied = 'brn';
      note = `${attacker.name} used ${move.name}! ${defender.name} was burned!`;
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
  public calculateCatchAttempt(
    enemy: MonInstance,
    ballSlug: string,
    opts?: { turnCount?: number; alreadyOwned?: boolean }
  ): CatchAttemptResult {
    if (ballSlug === 'master_ball') {
      return { caught: true, shakes: 3 };
    }

    const sp = this.db.species[enemy.species];
    const catchRate = sp?.catchRate ?? 45;
    let ballMult = this.db.ballCatchBonuses[ballSlug] ?? 10;

    if (ballSlug === 'net_ball') {
      ballMult = enemy.types.includes(TYPE_WATER) || enemy.types.includes(6) ? 30 : 10;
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
      if (Math.floor(Math.random() * 65536) < shakeProb) {
        shakes += 1;
      } else {
        break;
      }
    }
    return { caught: shakes === 3, shakes };
  }

  /**
   * Port of Cmd_getexp + level-up + learnset + EVO_LEVEL evolution.
   */
  public awardVictoryExp(
    mon: MonInstance,
    defeated: MonInstance,
    isTrainerBattle = false
  ): { expGain: number; leveledUp: boolean; newMoves: string[]; evolvedFrom: string | null } {
    const defSpec = this.db.species[defeated.species];
    const trainerBonus = isTrainerBattle ? 1.5 : 1.0;
    const expGain = Math.max(1, Math.floor((((defSpec?.expYield ?? 64) * defeated.level) / 7) * trainerBonus));
    const maxExp = this.getExpForLevel(mon.species, 100);
    mon.exp = Math.min(maxExp, mon.exp + expGain);

    const oldLevel = mon.level;
    const newLevel = this.getLevelFromExp(mon.species, mon.exp);
    const newMoves: string[] = [];
    let evolvedFrom: string | null = null;

    if (newLevel > oldLevel) {
      mon.level = newLevel;
      this.recalculateStats(mon, true);

      const sp = this.db.species[mon.species];
      if (sp) {
        for (const [reqLvl, moveId] of sp.learnset) {
          if (reqLvl > oldLevel && reqLvl <= newLevel) {
            const mv = this.db.moves[String(moveId)];
            if (mv && !mon.moves.some((m) => m.moveId === mv.id)) {
              if (mon.moves.length >= 4) mon.moves.shift();
              mon.moves.push(this.toMoveSlot(mv));
              newMoves.push(mv.name);
            }
          }
        }

        for (const [method, param, targetSlug] of sp.evolutions) {
          if (method === 'EVO_LEVEL' && typeof param === 'number' && newLevel >= param) {
            const targetSp = this.db.species[targetSlug];
            if (targetSp) {
              evolvedFrom = mon.name;
              mon.species = targetSp.slug;
              mon.name = targetSp.name;
              mon.types = [targetSp.types[0], targetSp.types[1]];
              this.recalculateStats(mon, true);
              break;
            }
          }
        }
      }
    }

    return {
      expGain,
      leveledUp: newLevel > oldLevel,
      newMoves,
      evolvedFrom,
    };
  }

  /**
   * Apply healing/revive/status/level-up item parsed from pokefirered item_effects.h.
   */
  public applyItemToMon(mon: MonInstance, itemSlug: string): { used: boolean; message: string } {
    const item = this.db.items[itemSlug];
    if (!item) return { used: false, message: 'Unknown item.' };

    if (item.revive) {
      if (mon.hp > 0 && mon.status !== 'fnt') {
        return { used: false, message: `${mon.name} has not fainted!` };
      }
      mon.hp = item.healHp === 'full' ? mon.maxHp : Math.max(1, Math.ceil(mon.maxHp / 2));
      mon.status = 'ok';
      return { used: true, message: `Revived ${mon.name} (${mon.hp}/${mon.maxHp} HP)!` };
    }

    if (mon.hp <= 0 || mon.status === 'fnt') {
      return { used: false, message: `${mon.name} has fainted! Use a Revive.` };
    }

    let changed = false;
    if (item.cureStatus.length > 0 && mon.status !== 'ok' && item.cureStatus.includes(mon.status)) {
      mon.status = 'ok';
      mon.sleepTurns = 0;
      changed = true;
    }

    if (item.healHp && mon.hp < mon.maxHp) {
      if (item.healHp === 'full') mon.hp = mon.maxHp;
      else if (item.healHp === 'half') mon.hp = Math.min(mon.maxHp, mon.hp + Math.ceil(mon.maxHp / 2));
      else mon.hp = Math.min(mon.maxHp, mon.hp + item.healHp);
      changed = true;
    }

    if (!changed) {
      return { used: false, message: `${mon.name} won't benefit from ${item.name} right now.` };
    }
    return { used: true, message: `Used ${item.name} on ${mon.name} (${mon.hp}/${mon.maxHp} HP)!` };
  }

  public rollWildEncounter(zoneMapId = 'MAP_ROUTE1'): MonInstance {
    const zone =
      this.db.wildZones.find((z) => z.mapId === zoneMapId) ??
      this.db.wildZones.find((z) => z.mapId === 'MAP_VIRIDIAN_FOREST') ??
      this.db.wildZones[0];

    if (!zone || zone.slots.length === 0) {
      return this.createMon('pidgey', 4);
    }

    const totalWeight = zone.slots.reduce((acc, s) => acc + s.weight, 0);
    let roll = Math.random() * totalWeight;
    let chosen = zone.slots[0];
    for (const slot of zone.slots) {
      roll -= slot.weight;
      if (roll <= 0) {
        chosen = slot;
        break;
      }
    }

    const level = chosen.minLevel + Math.floor(Math.random() * (chosen.maxLevel - chosen.minLevel + 1));
    return this.createMon(chosen.species, level);
  }

  public buildTrainerParty(trainerSlug: string): { trainer: TrainerRecord; party: MonInstance[] } | null {
    const trainer = this.db.trainers?.[trainerSlug];
    if (!trainer) return null;
    const party = trainer.party.map((pm) =>
      this.createMon(pm.species, pm.level, {
        ivs: [pm.iv, pm.iv, pm.iv, pm.iv, pm.iv, pm.iv],
        shiny: false,
        moves: pm.moves,
        heldItem: pm.heldItem,
      })
    );
    return { trainer, party };
  }
}
