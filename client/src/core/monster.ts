import type { FireRedDatabase, MonInstance, MonMoveSlot, MoveRecord } from '../data/fireredTypes.ts';
import { randomInt, type Rng } from './rng.ts';
import { defaultStatStages, getExpForLevel, recalculateStats } from './stats.ts';

export function toMoveSlot(db: FireRedDatabase, mv: MoveRecord): MonMoveSlot {
  return {
    moveId: mv.id,
    slug: mv.slug,
    name: mv.name,
    type: mv.type,
    typeName: db.types[mv.type] ?? 'NORMAL',
    power: mv.power,
    accuracy: mv.accuracy,
    pp: mv.pp,
    maxPp: mv.pp,
    priority: mv.priority,
    effectName: mv.effectName,
    secondaryEffectChance: mv.secondaryEffectChance,
    flags: mv.flags,
    target: mv.target,
  };
}

/** Port of GiveBoxMonInitialMoveset (pokefirered/src/pokemon.c). */
export function buildInitialMoveset(db: FireRedDatabase, speciesSlug: string, level: number): MonMoveSlot[] {
  const sp = db.species[speciesSlug];
  if (!sp) return [];

  const learned: MoveRecord[] = [];
  for (const [reqLvl, moveId] of sp.learnset) {
    if (reqLvl > level) break;
    const mv = db.moves[String(moveId)];
    if (!mv) continue;
    if (learned.some((m) => m.id === mv.id)) continue;
    if (learned.length >= 4) learned.shift();
    learned.push(mv);
  }

  if (learned.length === 0) {
    const tackle = db.moves['33'] ?? Object.values(db.moves)[0];
    if (tackle) learned.push(tackle);
  }

  return learned.map((mv) => toMoveSlot(db, mv));
}

export interface CreateMonOptions {
  nature?: number;
  ivs?: MonInstance['ivs'];
  shiny?: boolean;
  moves?: number[];
  heldItem?: string | null;
}

export function createMon(
  db: FireRedDatabase,
  speciesSlug: string,
  level: number,
  opts?: CreateMonOptions,
  rng: Rng = { next: () => Math.random() }
): MonInstance {
  const sp = db.species[speciesSlug] ?? Object.values(db.species)[0];
  const lvl = Math.max(1, Math.min(100, level));
  const ivs: MonInstance['ivs'] = opts?.ivs ?? [
    randomInt(rng, 32),
    randomInt(rng, 32),
    randomInt(rng, 32),
    randomInt(rng, 32),
    randomInt(rng, 32),
    randomInt(rng, 32),
  ];
  const nature = opts?.nature ?? randomInt(rng, 25);
  const ability = sp.abilities[1] && rng.next() >= 0.5 ? sp.abilities[1] : sp.abilities[0];
  let gender: MonInstance['gender'] = '-';
  if (sp.genderRatio === 255) gender = '-';
  else if (sp.genderRatio === 254) gender = 'F';
  else if (sp.genderRatio === 0) gender = 'M';
  else gender = randomInt(rng, 256) < sp.genderRatio ? 'F' : 'M';

  // Gen-3 shiny odds: 8 / 65536 = 1 / 8192
  const isShiny = opts?.shiny ?? randomInt(rng, 8192) === 0;

  const customMoves = opts?.moves?.length
    ? opts.moves
        .map((id) => db.moves[String(id)])
        .filter((m): m is MoveRecord => Boolean(m))
        .map((m) => toMoveSlot(db, m))
    : null;

  const mon: MonInstance = {
    species: sp.slug,
    name: sp.name,
    types: [sp.types[0], sp.types[1]],
    level: lvl,
    exp: getExpForLevel(db, sp.slug, lvl),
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
    moves: customMoves && customMoves.length > 0 ? customMoves : buildInitialMoveset(db, sp.slug, lvl),
    statStages: defaultStatStages(),
  };
  recalculateStats(db, mon, false);
  return mon;
}
