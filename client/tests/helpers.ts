import { readFileSync } from 'node:fs';
import { createMon } from '../src/core/monster.ts';
import { createSequenceRng, createSeededRng, type Rng } from '../src/core/rng.ts';
import type { FireRedDatabase, MonInstance, MonMoveSlot, MoveRecord } from '../src/data/fireredTypes.ts';

export function loadDatabase(): FireRedDatabase {
  return JSON.parse(readFileSync(new URL('../public/data/firered_db.json', import.meta.url), 'utf8')) as FireRedDatabase;
}

export const db = loadDatabase();

export function seeded(seed = 12345): Rng {
  return createSeededRng(seed);
}

export function scripted(...values: number[]): Rng {
  return createSequenceRng(values);
}

export function moveSlot(overrides: Partial<MoveRecord> = {}): MonMoveSlot {
  const mv: MoveRecord = {
    id: 33,
    slug: 'tackle',
    name: 'TACKLE',
    effect: 0,
    effectName: 'EFFECT_HIT',
    power: 35,
    type: 0,
    accuracy: 100,
    pp: 35,
    secondaryEffectChance: 0,
    priority: 0,
    ...overrides,
  };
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

export function mon(species = 'charmander', level = 50, overrides: Partial<MonInstance> = {}): MonInstance {
  const m = createMon(
    db,
    species,
    level,
    { ivs: [20, 20, 20, 20, 20, 20], nature: 0, shiny: false },
    scripted()
  );
  return { ...m, ...overrides };
}
