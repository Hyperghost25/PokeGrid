import type { FireRedDatabase, MonInstance, TrainerRecord, WildSlot } from '../data/fireredTypes.ts';
import { WILD_ENCOUNTER_ZONES } from '../data/fireredTypes.ts';
import { createMon, toMoveSlot } from './monster.ts';
import { randomInt, type Rng } from './rng.ts';
import { getExpForLevel, getExpProgressPct, getLevelFromExp, recalculateStats } from './stats.ts';
import { EVENT_CONFIG, getLevelCap } from './eventConfig.ts';

export { getLevelCap };

/** Spec 06: trade evolutions (EVO_TRADE) trigger automatically at this level. */
export const TRADE_EVOLUTION_LEVEL = 28;

export interface ExpSegment {
  fromPct: number;
  toPct: number;
  leveledTo: number | null;
  learnedMoves: string[];
}

export interface PendingMoveLearn {
  slot: number;
  moveId: number;
  moveName: string;
  level: number;
}

export interface PreBattleMonSnapshot {
  species: string;
  level: number;
  exp: number;
  moveIds: number[];
}

export interface BenchExpAward {
  slot: number;
  name: string;
  expGain: number;
  leveledUp: boolean;
}

export interface EvolutionOutcome {
  slot: number;
  from: string;
  to: string;
}

export interface PostBattleProgressionResult {
  benchAwards: BenchExpAward[];
  pendingMoves: PendingMoveLearn[];
  evolutions: EvolutionOutcome[];
}

export interface ExpAwardResult {
  expGain: number;
  leveledUp: boolean;
  newMoves: string[];
  evolvedFrom: string | null;
  segments?: ExpSegment[];
  pendingMoves?: PendingMoveLearn[];
}

/** Port of MonGainEVs (pokefirered/src/pokemon.c:5512-5595). */
export function awardEvs(db: FireRedDatabase, mon: MonInstance, defeated: MonInstance): void {
  const defSpec = db.species[defeated.species];
  const evYield = defSpec?.evYield;
  if (!evYield) return;
  let total = mon.evs.reduce((a, b) => a + b, 0);
  const mult = mon.heldItem === 'macho_brace' ? 2 : 1;
  for (let i = 0; i < 6; i++) {
    const gain = evYield[i] * mult;
    if (gain <= 0) continue;
    const roomTotal = Math.max(0, 510 - total);
    const roomStat = Math.max(0, 255 - mon.evs[i]);
    const actual = Math.min(gain, roomTotal, roomStat);
    if (actual > 0) {
      mon.evs[i] += actual;
      total += actual;
    }
  }
}

/** Port of GetEvolutionTargetSpecies (level-based & item-based). */
export function checkEvolutionTarget(
  db: FireRedDatabase,
  mon: MonInstance,
  mode: 'level' | 'item',
  itemSlug?: string
): string | null {
  if (mon.heldItem === 'everstone' && mode === 'level') return null;
  const sp = db.species[mon.species];
  if (!sp) return null;

  for (const [method, param, targetSlug] of sp.evolutions) {
    if (mode === 'level') {
      if (method === 'EVO_LEVEL' && typeof param === 'number' && mon.level >= param) return targetSlug;
      if (method === 'EVO_TRADE' && mon.level >= TRADE_EVOLUTION_LEVEL) return targetSlug;
      if (method === 'EVO_FRIENDSHIP' && (mon.friendship ?? 70) >= 220) return targetSlug;
      if (method === 'EVO_LEVEL_ATK_GT_DEF' && typeof param === 'number' && mon.level >= param && mon.atk > mon.def) {
        return targetSlug;
      }
      if (method === 'EVO_LEVEL_ATK_LT_DEF' && typeof param === 'number' && mon.level >= param && mon.atk < mon.def) {
        return targetSlug;
      }
      if (method === 'EVO_LEVEL_ATK_EQ_DEF' && typeof param === 'number' && mon.level >= param && mon.atk === mon.def) {
        return targetSlug;
      }
      if (method === 'EVO_LEVEL_NINJASK' && typeof param === 'number' && mon.level >= param) return targetSlug;
    } else if (mode === 'item' && method === 'EVO_ITEM' && param === itemSlug) {
      return targetSlug;
    }
  }
  return null;
}

export function evolveMonTo(db: FireRedDatabase, mon: MonInstance, targetSlug: string): string | null {
  const targetSp = db.species[targetSlug];
  if (!targetSp) return null;
  const previousName = mon.name;
  mon.species = targetSp.slug;
  mon.name = targetSp.name;
  mon.types = [targetSp.types[0], targetSp.types[1]];
  recalculateStats(db, mon, true);
  return previousName;
}

/** Clamp a creature down to `levelCap`, setting EXP to the cap table value and recomputing stats. */
export function clampMonToLevelCap(db: FireRedDatabase, mon: MonInstance, levelCap: number): boolean {
  const cap = Math.max(1, Math.min(100, Math.trunc(levelCap)));
  const capExp = getExpForLevel(db, mon.species, cap);
  if (mon.level <= cap && mon.exp <= capExp) return false;
  mon.level = cap;
  mon.exp = capExp;
  recalculateStats(db, mon, true);
  return true;
}

/** Collect any learnset moves unlocked in `(fromLevel, toLevel]` that `mon` does not currently know. */
export function collectUnlearnedLevelMoves(
  db: FireRedDatabase,
  mon: MonInstance,
  fromLevel: number,
  toLevel: number,
  slot: number
): PendingMoveLearn[] {
  if (toLevel <= fromLevel) return [];
  const sp = db.species[mon.species];
  if (!sp) return [];
  const known = new Set(mon.moves.map((m) => m.moveId));
  const pending: PendingMoveLearn[] = [];
  const seen = new Set<number>();
  for (const [reqLvl, moveId] of sp.learnset) {
    if (reqLvl > fromLevel && reqLvl <= toLevel && !known.has(moveId) && !seen.has(moveId)) {
      const mv = db.moves[String(moveId)];
      if (mv) {
        pending.push({ slot, moveId: mv.id, moveName: mv.name, level: reqLvl });
        seen.add(moveId);
      }
    }
  }
  return pending;
}

/** Teach a pending move into an empty slot (when `< 4` moves) or replace `replaceSlotIdx`. */
export function applyLearnedMove(
  db: FireRedDatabase,
  mon: MonInstance,
  moveId: number,
  replaceSlotIdx?: number
): { learned: boolean; moveName?: string; replacedName?: string } {
  const mv = db.moves[String(moveId)];
  if (!mv || mon.moves.some((m) => m.moveId === mv.id)) return { learned: false };
  const newSlot = toMoveSlot(db, mv);
  if (mon.moves.length < 4) {
    mon.moves.push(newSlot);
    return { learned: true, moveName: mv.name };
  }
  if (replaceSlotIdx === undefined || replaceSlotIdx < 0 || replaceSlotIdx >= mon.moves.length) {
    return { learned: false };
  }
  const replacedName = mon.moves[replaceSlotIdx].name;
  mon.moves[replaceSlotIdx] = newSlot;
  return { learned: true, moveName: mv.name, replacedName };
}

/** Apply a pre-computed XP award to a single mon while respecting `levelCap`, learnset, and evolution. */
export function applyExpGainToMon(
  db: FireRedDatabase,
  mon: MonInstance,
  rawExpGain: number,
  opts?: { levelCap?: number; slot?: number; deferMoves?: boolean; deferEvolution?: boolean }
): ExpAwardResult {
  const cap = Math.max(1, Math.min(100, Math.trunc(opts?.levelCap ?? 100)));
  const capExp = getExpForLevel(db, mon.species, cap);
  if (mon.level >= cap) {
    clampMonToLevelCap(db, mon, cap);
    return {
      expGain: 0,
      leveledUp: false,
      newMoves: [],
      evolvedFrom: null,
      segments: [{ fromPct: getExpProgressPct(db, mon), toPct: getExpProgressPct(db, mon), leveledTo: null, learnedMoves: [] }],
      pendingMoves: [],
    };
  }

  const startPct = getExpProgressPct(db, mon);
  const expGain = Math.max(0, Math.min(Math.floor(rawExpGain), Math.max(0, capExp - mon.exp)));
  mon.exp = Math.min(capExp, mon.exp + expGain);

  const oldLevel = mon.level;
  const newLevel = Math.min(cap, getLevelFromExp(db, mon.species, mon.exp));
  const newMoves: string[] = [];
  const pendingMoves: PendingMoveLearn[] = [];
  const segments: ExpSegment[] = [];
  let evolvedFrom: string | null = null;

  if (newLevel > oldLevel) {
    const sp = db.species[mon.species];
    let prevPct = startPct;
    for (let lvl = oldLevel + 1; lvl <= newLevel; lvl++) {
      mon.level = lvl;
      recalculateStats(db, mon, true);
      const learnedAtLvl: string[] = [];
      if (sp) {
        for (const [reqLvl, moveId] of sp.learnset) {
          if (reqLvl === lvl) {
            const mv = db.moves[String(moveId)];
            if (mv && !mon.moves.some((m) => m.moveId === mv.id)) {
              if (mon.moves.length >= 4 && opts?.deferMoves) {
                if (!pendingMoves.some((p) => p.moveId === mv.id)) {
                  pendingMoves.push({ slot: opts.slot ?? 0, moveId: mv.id, moveName: mv.name, level: lvl });
                }
              } else {
                if (mon.moves.length >= 4) mon.moves.shift();
                mon.moves.push(toMoveSlot(db, mv));
                newMoves.push(mv.name);
                learnedAtLvl.push(mv.name);
              }
            }
          }
        }
      }
      segments.push({
        fromPct: prevPct,
        toPct: 100,
        leveledTo: lvl,
        learnedMoves: learnedAtLvl,
      });
      prevPct = 0;
    }

    const endPct = getExpProgressPct(db, mon);
    if (endPct > 0) {
      segments.push({ fromPct: 0, toPct: endPct, leveledTo: null, learnedMoves: [] });
    }

    if (!opts?.deferEvolution) {
      const targetSlug = checkEvolutionTarget(db, mon, 'level');
      if (targetSlug) {
        evolvedFrom = evolveMonTo(db, mon, targetSlug);
      }
    }
  } else {
    segments.push({
      fromPct: startPct,
      toPct: getExpProgressPct(db, mon),
      leveledTo: null,
      learnedMoves: [],
    });
  }

  return {
    expGain,
    leveledUp: newLevel > oldLevel,
    newMoves,
    evolvedFrom,
    segments,
    pendingMoves,
  };
}

/** Port of Cmd_getexp + per-level EXP bar segments + EVs + learnset + evolution. */
export function awardVictoryExp(
  db: FireRedDatabase,
  mon: MonInstance,
  defeated: MonInstance,
  isTrainerBattle = false,
  opts?: {
    participantsCount?: number;
    expShareCount?: number;
    isExpShareHolder?: boolean;
    isTraded?: boolean;
    levelCap?: number;
    xpMultiplier?: number;
    slot?: number;
    deferMoves?: boolean;
    deferEvolution?: boolean;
  }
): ExpAwardResult {
  const defSpec = db.species[defeated.species];
  const mult = opts?.xpMultiplier ?? 1;
  const baseExp = Math.floor(((defSpec?.expYield ?? 64) * defeated.level) / 7) * mult;
  const participants = Math.max(1, opts?.participantsCount ?? 1);
  const expShareCount = opts?.expShareCount ?? 0;

  let splitExp = baseExp;
  if (expShareCount > 0) {
    splitExp = opts?.isExpShareHolder
      ? Math.max(1, Math.floor(Math.floor(baseExp / 2) / expShareCount))
      : Math.max(1, Math.floor(Math.floor(baseExp / 2) / participants));
  } else {
    splitExp = Math.max(1, Math.floor(baseExp / participants));
  }

  if (mon.heldItem === 'lucky_egg') splitExp = Math.floor((splitExp * 150) / 100);
  if (isTrainerBattle) splitExp = Math.floor((splitExp * 150) / 100);
  if (opts?.isTraded) splitExp = Math.floor((splitExp * 150) / 100);
  const expGain = Math.max(1, splitExp);

  awardEvs(db, mon, defeated);

  return applyExpGainToMon(db, mon, expGain, {
    levelCap: opts?.levelCap ?? 100,
    slot: opts?.slot,
    deferMoves: opts?.deferMoves,
    deferEvolution: opts?.deferEvolution,
  });
}

/**
 * Post-WASM / post-battle progression reconciliation (Spec 06):
 * 1. Clamp every party mon to `levelCap`.
 * 2. Award living non-participants `benchXpShare` of the best participant's gained XP.
 * 3. Surface any unlearned level-up moves for a learn/skip prompt.
 * 4. Trigger level evolutions and trade evolutions (Lv 28+); skip stone evolutions.
 */
export function reconcilePostBattleProgression(
  db: FireRedDatabase,
  party: MonInstance[],
  preBattleSnapshots: readonly PreBattleMonSnapshot[],
  outcome: number,
  opts?: { levelCap?: number; benchXpShare?: number }
): PostBattleProgressionResult {
  const cap = Math.max(1, Math.min(100, Math.trunc(opts?.levelCap ?? EVENT_CONFIG.levelCaps[0] ?? 12)));
  const benchShare = opts?.benchXpShare ?? EVENT_CONFIG.benchXpShare;

  for (const mon of party) {
    clampMonToLevelCap(db, mon, cap);
  }

  if (outcome !== 1 /* BattleOutcome.WON */) {
    return { benchAwards: [], pendingMoves: [], evolutions: [] };
  }

  const slotCount = Math.min(party.length, preBattleSnapshots.length);
  const participantGainBySlot: number[] = [];
  let bestParticipantExp = 0;

  for (let i = 0; i < slotCount; i++) {
    const mon = party[i];
    const snap = preBattleSnapshots[i];
    const delta = Math.max(0, mon.exp - snap.exp);
    participantGainBySlot[i] = delta;
    if (delta > bestParticipantExp) bestParticipantExp = delta;
  }

  const benchAwards: BenchExpAward[] = [];
  const pendingMoves: PendingMoveLearn[] = [];
  const addPending = (entry: PendingMoveLearn) => {
    if (!pendingMoves.some((p) => p.slot === entry.slot && p.moveId === entry.moveId)) {
      pendingMoves.push(entry);
    }
  };

  if (bestParticipantExp > 0 && benchShare > 0) {
    const benchExp = Math.floor(bestParticipantExp * benchShare);
    if (benchExp > 0) {
      for (let i = 0; i < slotCount; i++) {
        if (participantGainBySlot[i] > 0) continue;
        const mon = party[i];
        if (!mon || mon.hp <= 0 || mon.status === 'fnt' || mon.level >= cap) continue;
        const res = applyExpGainToMon(db, mon, benchExp, {
          levelCap: cap,
          slot: i,
          deferMoves: true,
          deferEvolution: true,
        });
        if (res.expGain > 0) {
          benchAwards.push({ slot: i, name: mon.name, expGain: res.expGain, leveledUp: res.leveledUp });
        }
        for (const pm of res.pendingMoves ?? []) addPending(pm);
      }
    }
  }

  for (let i = 0; i < slotCount; i++) {
    const mon = party[i];
    const snap = preBattleSnapshots[i];
    for (const pm of collectUnlearnedLevelMoves(db, mon, snap.level, mon.level, i)) {
      addPending(pm);
    }
  }

  const evolutions: EvolutionOutcome[] = [];
  for (let i = 0; i < party.length; i++) {
    const mon = party[i];
    if (!mon || mon.hp <= 0 || mon.status === 'fnt') continue;
    const targetSlug = checkEvolutionTarget(db, mon, 'level');
    if (targetSlug) {
      const fromName = evolveMonTo(db, mon, targetSlug);
      if (fromName) {
        evolutions.push({ slot: i, from: fromName, to: mon.name });
        for (const pm of collectUnlearnedLevelMoves(db, mon, mon.level - 1, mon.level, i)) {
          addPending(pm);
        }
      }
    }
  }

  return { benchAwards, pendingMoves, evolutions };
}

export interface ItemEffectResult {
  used: boolean;
  message: string;
  evolvedFrom?: string | null;
  learnedMoves?: string[];
  battleBoost?: 'atk' | 'def' | 'spd' | 'spatk' | 'acc' | 'crit' | 'mist' | null;
  cureConfusion?: boolean;
  cureInfatuation?: boolean;
}

/** Apply healing/revive/status/PP/vitamin/candy/evo-stone/sacred-ash item parsed from pokefirered item_effects.h. */
export function applyItemToMon(
  db: FireRedDatabase,
  mon: MonInstance,
  itemSlug: string,
  opts?: { moveIdx?: number; party?: MonInstance[]; inBattle?: boolean }
): ItemEffectResult {
  const item = db.items[itemSlug];
  if (!item) return { used: false, message: 'Unknown item.' };

  if (item.sacredAsh) {
    const party = opts?.party ?? [mon];
    let revivedCount = 0;
    for (const member of party) {
      if (member.hp <= 0 || member.status === 'fnt') {
        member.hp = member.maxHp;
        member.status = 'ok';
        member.sleepTurns = 0;
        member.toxicCounter = 0;
        revivedCount += 1;
      }
    }
    if (revivedCount === 0) return { used: false, message: "It won't have any effect." };
    return { used: true, message: 'All fainted POKéMON were revived to full HP!' };
  }

  if (item.evoStone) {
    if (opts?.inBattle) return { used: false, message: "Can't use evolution stones in battle!" };
    const targetSlug = checkEvolutionTarget(db, mon, 'item', itemSlug);
    if (!targetSlug) return { used: false, message: "It won't have any effect." };
    const evolvedFrom = evolveMonTo(db, mon, targetSlug);
    return {
      used: true,
      message: `${evolvedFrom} evolved into ${mon.name}!`,
      evolvedFrom,
    };
  }

  if (item.levelUp) {
    if (opts?.inBattle) return { used: false, message: "Can't use RARE CANDY in battle!" };
    if (mon.level >= 100) return { used: false, message: "It won't have any effect." };
    const oldLevel = mon.level;
    mon.level += 1;
    mon.exp = getExpForLevel(db, mon.species, mon.level);
    recalculateStats(db, mon, true);
    const learnedMoves: string[] = [];
    const sp = db.species[mon.species];
    if (sp) {
      for (const [reqLvl, moveId] of sp.learnset) {
        if (reqLvl > oldLevel && reqLvl <= mon.level) {
          const mv = db.moves[String(moveId)];
          if (mv && !mon.moves.some((m) => m.moveId === mv.id)) {
            if (mon.moves.length >= 4) mon.moves.shift();
            mon.moves.push(toMoveSlot(db, mv));
            learnedMoves.push(mv.name);
          }
        }
      }
    }
    const evoTarget = checkEvolutionTarget(db, mon, 'level');
    const evolvedFrom = evoTarget ? evolveMonTo(db, mon, evoTarget) : null;
    return {
      used: true,
      message: `${mon.name} grew to Lv. ${mon.level}!`,
      learnedMoves,
      evolvedFrom,
    };
  }

  if (item.revive) {
    if (mon.hp > 0 && mon.status !== 'fnt') {
      return { used: false, message: `${mon.name} has not fainted!` };
    }
    mon.hp = item.healHp === 'full' ? mon.maxHp : Math.max(1, Math.ceil(mon.maxHp / 2));
    mon.status = 'ok';
    mon.sleepTurns = 0;
    mon.toxicCounter = 0;
    return { used: true, message: `Revived ${mon.name} (${mon.hp}/${mon.maxHp} HP)!` };
  }

  if (mon.hp <= 0 || mon.status === 'fnt') {
    return { used: false, message: `${mon.name} has fainted! Use a Revive.` };
  }

  // Battle X-items
  if (item.battleBoost) {
    if (!opts?.inBattle) return { used: false, message: "OAK: This isn't the time to use that!" };
    return {
      used: true,
      message: `Used ${item.name} on ${mon.name}!`,
      battleBoost: item.battleBoost,
    };
  }

  // Vitamins (+10 EVs, max 100 per stat, 510 total)
  if (typeof item.evStat === 'number' && item.evAmount && item.evAmount > 0) {
    if (opts?.inBattle) return { used: false, message: "It won't have any effect." };
    if (mon.species === 'shedinja' && item.evStat === 0) {
      return { used: false, message: "It won't have any effect." };
    }
    const totalEvs = mon.evs.reduce((a, b) => a + b, 0);
    if (mon.evs[item.evStat] >= 100 || totalEvs >= 510) {
      return { used: false, message: "It won't have any effect." };
    }
    const add = Math.min(item.evAmount, 100 - mon.evs[item.evStat], 510 - totalEvs);
    mon.evs[item.evStat] += add;
    recalculateStats(db, mon, true);
    return { used: true, message: `${mon.name}'s base stat rose!` };
  }

  // PP Up / PP Max
  if (item.ppUp && item.ppUp > 0) {
    if (opts?.inBattle) return { used: false, message: "It won't have any effect." };
    const idx = opts?.moveIdx ?? 0;
    const mv = mon.moves[idx];
    if (!mv) return { used: false, message: "It won't have any effect." };
    const basePp = db.moves[String(mv.moveId)]?.pp ?? mv.maxPp;
    const bonuses = mon.ppBonuses ?? [0, 0, 0, 0];
    if (bonuses[idx] >= 3 || basePp <= 4) return { used: false, message: "It won't have any effect." };
    const nextTier = Math.min(3, bonuses[idx] + item.ppUp);
    const tierDiff = nextTier - bonuses[idx];
    bonuses[idx] = nextTier;
    mon.ppBonuses = bonuses;
    const ppGain = Math.floor((basePp * tierDiff) / 5);
    mv.maxPp += ppGain;
    mv.pp += ppGain;
    return { used: true, message: `${mv.name}'s PP increased!` };
  }

  // Ether / Max Ether / Elixir / Max Elixir
  if (item.ppHeal) {
    if (item.ppHealAll) {
      let restored = false;
      for (const mv of mon.moves) {
        if (mv.pp < mv.maxPp) {
          mv.pp = item.ppHeal === 'full' ? mv.maxPp : Math.min(mv.maxPp, mv.pp + item.ppHeal);
          restored = true;
        }
      }
      if (!restored) return { used: false, message: "It won't have any effect." };
      return { used: true, message: `${mon.name}'s moves restored PP!` };
    }
    const idx = opts?.moveIdx ?? mon.moves.findIndex((m) => m.pp < m.maxPp);
    const mv = idx >= 0 ? mon.moves[idx] : undefined;
    if (!mv || mv.pp >= mv.maxPp) return { used: false, message: "It won't have any effect." };
    mv.pp = item.ppHeal === 'full' ? mv.maxPp : Math.min(mv.maxPp, mv.pp + item.ppHeal);
    return { used: true, message: `${mv.name}'s PP was restored!` };
  }

  let changed = false;
  if (item.cureStatus.length > 0 && mon.status !== 'ok' && item.cureStatus.includes(mon.status)) {
    mon.status = 'ok';
    mon.sleepTurns = 0;
    mon.toxicCounter = 0;
    changed = true;
  }

  if (item.healHp && mon.hp < mon.maxHp) {
    if (item.healHp === 'full') mon.hp = mon.maxHp;
    else if (item.healHp === 'half') mon.hp = Math.min(mon.maxHp, mon.hp + Math.ceil(mon.maxHp / 2));
    else mon.hp = Math.min(mon.maxHp, mon.hp + item.healHp);
    changed = true;
  }

  if (!changed && !(opts?.inBattle && (item.cureConfusion || item.cureInfatuation))) {
    return { used: false, message: `${mon.name} won't benefit from ${item.name} right now.` };
  }
  return {
    used: true,
    message: `Used ${item.name} on ${mon.name} (${mon.hp}/${mon.maxHp} HP)!`,
    cureConfusion: Boolean(item.cureConfusion),
    cureInfatuation: Boolean(item.cureInfatuation),
  };
}

export function pickWildZoneId(rng: Rng): string {
  return WILD_ENCOUNTER_ZONES[randomInt(rng, WILD_ENCOUNTER_ZONES.length)];
}

export function rollWildEncounter(
  db: FireRedDatabase,
  zoneMapId = 'MAP_ROUTE1',
  rng: Rng = { next: () => Math.random() },
  opts?: {
    area?: 'land' | 'water' | 'rock_smash' | 'fishing';
    rod?: 'old' | 'good' | 'super';
  }
): MonInstance {
  const zone =
    db.wildZones.find((z) => z.mapId === zoneMapId) ??
    db.wildZones.find((z) => z.mapId === 'MAP_VIRIDIAN_FOREST') ??
    db.wildZones[0];

  let slots: WildSlot[] = zone?.slots ?? [];
  if (zone && opts?.area === 'water' && zone.waterSlots?.length) {
    slots = zone.waterSlots;
  } else if (zone && opts?.area === 'rock_smash' && zone.rockSmashSlots?.length) {
    slots = zone.rockSmashSlots;
  } else if (zone && opts?.area === 'fishing' && zone.fishingSlots?.length) {
    const f = zone.fishingSlots;
    if (opts.rod === 'old') slots = f.slice(0, 2);
    else if (opts.rod === 'good') slots = f.slice(2, 5);
    else slots = f.slice(5, 10);
  }

  if (slots.length === 0) {
    return createMon(db, 'pidgey', 4, undefined, rng);
  }

  const totalWeight = slots.reduce((acc, s) => acc + s.weight, 0);
  let roll = rng.next() * totalWeight;
  let chosen = slots[0];
  for (const slot of slots) {
    roll -= slot.weight;
    if (roll <= 0) {
      chosen = slot;
      break;
    }
  }

  const level = chosen.minLevel + randomInt(rng, chosen.maxLevel - chosen.minLevel + 1);
  return createMon(db, chosen.species, level, undefined, rng);
}

export function buildTrainerParty(
  db: FireRedDatabase,
  trainerSlug: string,
  rng: Rng = { next: () => Math.random() }
): { trainer: TrainerRecord; party: MonInstance[] } | null {
  const trainer = db.trainers?.[trainerSlug];
  if (!trainer) return null;
  const party = trainer.party.map((pm) =>
    createMon(
      db,
      pm.species,
      pm.level,
      {
        ivs: [pm.iv, pm.iv, pm.iv, pm.iv, pm.iv, pm.iv],
        shiny: false,
        moves: pm.moves,
        heldItem: pm.heldItem,
      },
      rng
    )
  );
  return { trainer, party };
}
