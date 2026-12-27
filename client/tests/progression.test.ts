import test from 'node:test';
import assert from 'node:assert/strict';
import { createMon, buildInitialMoveset } from '../src/core/monster.ts';
import {
  applyItemToMon,
  awardVictoryExp,
  buildTrainerParty,
  pickWildZoneId,
  rollWildEncounter,
} from '../src/core/progression.ts';
import { getExpForLevel, getExpProgressPct, getLevelFromExp, recalculateStats } from '../src/core/stats.ts';
import { FireRedEngine } from '../src/engine/fireredEngine.ts';
import { db, mon, scripted, seeded } from './helpers.ts';

test('createMon is deterministic with seeded RNG and honors explicit IVs/nature/shiny/moves', () => {
  const a = createMon(db, 'charmander', 10, undefined, seeded(42));
  const b = createMon(db, 'charmander', 10, undefined, seeded(42));
  assert.deepEqual(a, b);
  assert.equal(a.level, 10);
  assert.equal(a.status, 'ok');
  assert.equal(a.exp, getExpForLevel(db, 'charmander', 10));
  assert.equal(a.hp, a.maxHp);

  const explicit = createMon(
    db,
    'charmander',
    10,
    { ivs: [31, 31, 31, 31, 31, 31], nature: 1, shiny: true, moves: [33], heldItem: 'potion' },
    scripted()
  );
  assert.deepEqual(explicit.ivs, [31, 31, 31, 31, 31, 31]);
  assert.equal(explicit.nature, 1);
  assert.equal(explicit.isShiny, true);
  assert.equal(explicit.heldItem, 'potion');
  assert.equal(explicit.moves.length, 1);
  assert.equal(explicit.moves[0].moveId, 33);
});

test('buildInitialMoveset takes the last 4 eligible learnset moves, fallback Tackle', () => {
  const lv5 = buildInitialMoveset(db, 'charmander', 5);
  assert.ok(lv5.length >= 1 && lv5.length <= 4);
  assert.ok(lv5.every((m) => m.maxPp === m.pp));

  const fallbackDb = { ...db, species: { ...db.species, pidgey: { ...db.species.pidgey, learnset: [] } } };
  const fallback = buildInitialMoveset(fallbackDb, 'pidgey', 5);
  assert.equal(fallback[0]?.slug, 'tackle');
});

test('recalculateStats preserves HP delta on level-up and Shedinja always has 1 max HP', () => {
  const m = mon('charmander', 10);
  m.hp = m.maxHp - 5;
  const oldMax = m.maxHp;
  m.level = 11;
  recalculateStats(db, m, true);
  assert.equal(m.maxHp > oldMax, true);
  assert.equal(m.hp, m.maxHp - 5);

  const shedinja = mon('shedinja', 50);
  assert.equal(shedinja.maxHp, 1);
  assert.equal(shedinja.hp, 1);
});

test('XP tables, exp progress and level-up award with learnset/evolution', () => {
  const m = mon('charmander', 18);
  m.exp = 0;
  assert.equal(getLevelFromExp(db, 'charmander', 0), 1);
  assert.equal(getExpProgressPct(db, m), 0);
  m.exp = getExpForLevel(db, 'charmander', 18);
  assert.equal(getLevelFromExp(db, 'charmander', m.exp), 18);

  const defeated = mon('pidgey', 100);
  const result = awardVictoryExp(db, m, defeated);
  assert.equal(result.expGain, Math.max(1, Math.floor((db.species.pidgey.expYield * 100) / 7)));
  assert.equal(result.leveledUp, true);
  assert.ok(m.level > 18);
  assert.ok(result.newMoves.length > 0);
  assert.equal(m.moves.length <= 4, true);
});

test('level-based evolution updates species, name, types and stats', () => {
  const m = mon('charmander', 15);
  m.exp = getExpForLevel(db, 'charmander', 15) - 1;
  const defeated = mon('pidgey', 100);
  const result = awardVictoryExp(db, m, defeated);
  assert.equal(result.evolvedFrom, 'CHARMANDER');
  assert.equal(m.species, 'charmeleon');
  assert.deepEqual(m.types, db.species.charmeleon.types);
});

test('item use: healing, status cure, revive, no-benefit and unknown items', () => {
  const m = mon('squirtle', 20, { status: 'psn', hp: 10 });
  const potion = applyItemToMon(db, m, 'potion');
  assert.equal(potion.used, true);
  assert.equal(m.hp, 30);
  assert.equal(m.status, 'psn'); // potion does not cure status

  const fullRestore = applyItemToMon(db, m, 'full_restore');
  assert.equal(fullRestore.used, true);
  assert.equal(m.hp, m.maxHp);
  assert.equal(m.status, 'ok');

  const wasted = applyItemToMon(db, m, 'potion');
  assert.equal(wasted.used, false);
  assert.match(wasted.message, /won't benefit/);

  m.hp = 0;
  m.status = 'fnt';
  assert.equal(applyItemToMon(db, m, 'potion').used, false);
  assert.equal(applyItemToMon(db, m, 'revive').used, true);
  assert.equal(m.hp, Math.ceil(m.maxHp / 2));
  assert.equal(m.status, 'ok');
  assert.equal(applyItemToMon(db, m, 'revive').used, false);
  assert.equal(applyItemToMon(db, m, 'does_not_exist').used, false);
});

test('wild encounter rolls are repeatable with seeded RNG and respect zone data', () => {
  const zoneId = pickWildZoneId(seeded(7));
  assert.equal(zoneId, 'MAP_ROUTE1');
  const a = rollWildEncounter(db, 'MAP_ROUTE1', seeded(123));
  const b = rollWildEncounter(db, 'MAP_ROUTE1', seeded(123));
  assert.deepEqual(a, b);
  assert.ok(a.level >= 2 && a.level <= 5);

  const customDb = {
    ...db,
    wildZones: [
      {
        mapId: 'MAP_TEST',
        name: 'Test',
        encounterRate: 10,
        slots: [{ species: 'pikachu', minLevel: 7, maxLevel: 7, weight: 10 }],
      },
    ],
  };
  const forced = rollWildEncounter(customDb, 'MAP_TEST', scripted(0, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5));
  assert.equal(forced.species, 'pikachu');
  assert.equal(forced.level, 7);
});

test('trainer party builder uses fixed IVs, moves and held items', () => {
  const built = buildTrainerParty(db, 'gym_leader_brock', seeded(5));
  assert.equal(built, null); // no trainer with that exact slug in current DB
  const trainerSlug = Object.keys(db.trainers ?? {})[0];
  const party = buildTrainerParty(db, trainerSlug, seeded(5));
  assert.ok(party);
  if (!party) return;
  assert.equal(party.party.length, db.trainers![trainerSlug].party.length);
  assert.equal(party.party[0].ivs[0], db.trainers![trainerSlug].party[0].iv);
  assert.equal(party.party[0].isShiny, false);
});

test('facade delegates to pure core with identical results', () => {
  const engine = new FireRedEngine(db, seeded(99));
  const pure = createMon(db, 'charmander', 12, undefined, seeded(99));
  assert.deepEqual(engine.createMon('charmander', 12), pure);
  assert.equal(engine.getTypeEffectiveness(10, [12, 3]), 2);
  assert.deepEqual(
    engine.applyItemToMon(mon('squirtle', 10, { hp: 1 }), 'potion'),
    applyItemToMon(db, mon('squirtle', 10, { hp: 1 }), 'potion')
  );
});
