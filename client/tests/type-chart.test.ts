import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateMoveOutcome } from '../src/core/battle.ts';
import { applyStatStage, defaultStatStages, getTypeEffectiveness, isTypePhysical, whoGoesFirst } from '../src/core/stats.ts';
import { ABILITY, TYPE } from '../src/data/fireredTypes.ts';
import { db, mon, moveSlot, scripted, seeded } from './helpers.ts';

const NO_CRIT_MAX_ROLL = [0.9, 0.9999];

test('type chart matchups, dual-type stacking and abilities', () => {
  const chart = db.typeChart;
  assert.equal(getTypeEffectiveness(chart, TYPE.FIRE, [TYPE.GRASS, TYPE.POISON]), 2);
  assert.equal(getTypeEffectiveness(chart, TYPE.WATER, [TYPE.FIRE, TYPE.FLYING]), 2);
  assert.equal(getTypeEffectiveness(chart, TYPE.GROUND, [TYPE.FIRE, TYPE.FLYING]), 0);
  // Quirk preserved from engine: chart stops at the [254,254,0] sentinel, so the
  // trailing Normal/Ghost and Fighting/Ghost 0x entries are never read.
  assert.equal(getTypeEffectiveness(chart, TYPE.NORMAL, [TYPE.GHOST, TYPE.POISON]), 1);
  assert.equal(getTypeEffectiveness(chart, TYPE.ELECTRIC, [TYPE.GROUND, TYPE.FLYING]), 0);
  assert.equal(getTypeEffectiveness(chart, TYPE.FIRE, [TYPE.WATER, TYPE.GRASS]), 1);
  assert.equal(getTypeEffectiveness(chart, TYPE.GROUND, [TYPE.FLYING, TYPE.FIRE], ABILITY.LEVITATE), 0);
  assert.equal(getTypeEffectiveness(chart, TYPE.WATER, [TYPE.GRASS, TYPE.POISON], ABILITY.WONDER_GUARD), 0);
  // Wonder Guard does not block super-effective hits.
  assert.equal(getTypeEffectiveness(chart, TYPE.FIRE, [TYPE.GRASS, TYPE.BUG], ABILITY.WONDER_GUARD), 4);
});

test('physicality split follows Gen-3 Mystery boundary', () => {
  assert.equal(isTypePhysical(TYPE.NORMAL), true);
  assert.equal(isTypePhysical(TYPE.DARK), false);
  assert.equal(isTypePhysical(TYPE.MYSTERY), false);
  assert.equal(isTypePhysical(TYPE.FIRE), false);
});

test('stat stage ratios clamp to [0, 12]', () => {
  assert.equal(applyStatStage(db, 100, 6), 100);
  assert.equal(applyStatStage(db, 100, 12), 400);
  assert.equal(applyStatStage(db, 100, 0), 25);
  assert.equal(applyStatStage(db, 100, -5), 25);
  assert.equal(applyStatStage(db, 100, 99), 400);
  assert.equal(defaultStatStages().every((s) => s === 6), true);
});

test('damage formula: special STAB + 2x effectiveness + 100% roll matches expected value', () => {
  const attacker = mon('charmander', 50, {
    types: [TYPE.FIRE, TYPE.NORMAL],
    spAtk: 100,
    ability: 0,
  });
  const defender = mon('bulbasaur', 50, {
    types: [TYPE.GRASS, TYPE.POISON],
    spDef: 100,
    ability: 0,
  });
  const move = moveSlot({ type: TYPE.FIRE, power: 90, accuracy: 100 });
  const res = calculateMoveOutcome(db, attacker, defender, move, scripted(...NO_CRIT_MAX_ROLL));

  // baseDamage = floor(floor((100 * 90 * 22) / 100) / 50) = 39
  // dmg = floor((39 + 2) * 1.5) * 2 * 100% = 122
  assert.equal(res.damage, 122);
  assert.equal(res.stab, true);
  assert.equal(res.effectiveness, 2);
  assert.equal(res.isCrit, false);
  assert.equal(res.missed, false);
});

test('critical hit ignores unfavourable attacker / defender stat stages', () => {
  const attacker = mon('charmander', 50, { atk: 100, statStages: [6, 0, 6, 6, 6, 6] });
  const defender = mon('bulbasaur', 50, { def: 100, statStages: [6, 6, 12, 6, 6, 6] });
  const move = moveSlot({ type: TYPE.NORMAL, power: 50 });
  // accuracy, crit roll < 1/16, damage roll 100%
  const crit = calculateMoveOutcome(db, attacker, defender, move, scripted(0.5, 0.01, 0.9999));
  const normal = calculateMoveOutcome(db, attacker, defender, move, scripted(0.5, 0.9, 0.9999));
  assert.equal(crit.isCrit, true);
  assert.ok(crit.damage > normal.damage * 2);
});

test('burn halves physical damage but not special damage', () => {
  const attacker = mon('charmander', 50, { atk: 100, spAtk: 100 });
  const defender = mon('bulbasaur', 50, { def: 100, spDef: 100 });
  const physical = moveSlot({ type: TYPE.NORMAL, power: 80 });
  const special = moveSlot({ type: TYPE.FIRE, power: 80 });

  const healthy = calculateMoveOutcome(db, attacker, defender, physical, scripted(...NO_CRIT_MAX_ROLL));
  attacker.status = 'brn';
  const burned = calculateMoveOutcome(db, attacker, defender, physical, scripted(...NO_CRIT_MAX_ROLL));
  const burnedSpecial = calculateMoveOutcome(db, attacker, defender, special, scripted(...NO_CRIT_MAX_ROLL));
  assert.ok(burned.damage < healthy.damage && Math.abs(burned.damage - Math.floor(healthy.damage / 2)) <= 2);
  assert.ok(burnedSpecial.damage > burned.damage);
});

test('ability damage modifiers: Huge Power, Thick Fat, Overgrow at 1/3 HP', () => {
  const attacker = mon('charmander', 50, { atk: 100, spAtk: 100, ability: ABILITY.HUGE_POWER });
  const defender = mon('bulbasaur', 50, { def: 100, spDef: 100 });
  const normal = moveSlot({ type: TYPE.NORMAL, power: 60 });
  const huge = calculateMoveOutcome(db, attacker, defender, normal, scripted(...NO_CRIT_MAX_ROLL)).damage;
  const plain = calculateMoveOutcome(db, { ...attacker, ability: 0 }, defender, normal, scripted(...NO_CRIT_MAX_ROLL)).damage;
  assert.ok(huge > plain * 1.8 && huge <= plain * 2 + 2);

  const grassMove = moveSlot({ type: TYPE.GRASS, power: 80 });
  const healthy = calculateMoveOutcome(db, { ...attacker, ability: ABILITY.OVERGROW }, defender, grassMove, scripted(...NO_CRIT_MAX_ROLL));
  const lowHp = calculateMoveOutcome(
    db,
    { ...attacker, ability: ABILITY.OVERGROW, hp: Math.floor(attacker.maxHp / 3) },
    defender,
    grassMove,
    scripted(...NO_CRIT_MAX_ROLL)
  );
  assert.ok(lowHp.damage > healthy.damage);

  const fireMove = moveSlot({ type: TYPE.FIRE, power: 80 });
  const thickFat = calculateMoveOutcome(
    db,
    attacker,
    { ...defender, ability: ABILITY.THICK_FAT },
    fireMove,
    scripted(...NO_CRIT_MAX_ROLL)
  );
  const normalFat = calculateMoveOutcome(db, attacker, defender, fireMove, scripted(...NO_CRIT_MAX_ROLL));
  assert.ok(thickFat.damage < normalFat.damage);
});

test('fixed damage, immunities, multi-hit and secondary status procs', () => {
  const attacker = mon('charmander', 37);
  const defender = mon('pidgey', 12, { types: [TYPE.NORMAL, TYPE.FLYING] });

  assert.equal(
    calculateMoveOutcome(db, attacker, defender, moveSlot({ effectName: 'EFFECT_DRAGON_RAGE', power: 1 }), scripted()).damage,
    40
  );
  assert.equal(
    calculateMoveOutcome(db, attacker, defender, moveSlot({ effectName: 'EFFECT_SONICBOOM', power: 1 }), scripted()).damage,
    20
  );
  assert.equal(
    calculateMoveOutcome(db, attacker, defender, moveSlot({ effectName: 'EFFECT_LEVEL_DAMAGE', power: 1 }), scripted()).damage,
    37
  );

  const immune = calculateMoveOutcome(db, attacker, defender, moveSlot({ type: TYPE.GHOST, power: 60 }), scripted());
  assert.equal(immune.effectiveness, 0);
  assert.equal(immune.damage, 0);

  // EFFECT_MULTI_HIT: r=6 -> 4 hits; each roll 100%
  const multi = calculateMoveOutcome(
    db,
    attacker,
    defender,
    moveSlot({ effectName: 'EFFECT_MULTI_HIT', power: 10, accuracy: 100 }),
    scripted(0.5, 0.9, 6 / 8, 0.9999, 0.9999, 0.9999, 0.9999)
  );
  const single = calculateMoveOutcome(
    db,
    attacker,
    defender,
    moveSlot({ effectName: 'EFFECT_HIT', power: 10, accuracy: 100 }),
    scripted(0.5, 0.9, 0.9999)
  );
  assert.equal(multi.hitCount, 4);
  assert.equal(multi.damage, single.damage * 4);

  const proc = calculateMoveOutcome(
    db,
    attacker,
    defender,
    moveSlot({ effectName: 'EFFECT_PARALYZE_HIT', secondaryEffectChance: 30, power: 30 }),
    scripted(0.5, 0.9, 0.9999, 0.1)
  );
  assert.equal(proc.statusApplied, 'par');
  const noProc = calculateMoveOutcome(
    db,
    attacker,
    defender,
    moveSlot({ effectName: 'EFFECT_PARALYZE_HIT', secondaryEffectChance: 30, power: 30 }),
    scripted(0.5, 0.9, 0.9999, 0.99)
  );
  assert.equal(noProc.statusApplied, null);
});

test('accuracy and priority / speed turn order with seeded RNG', () => {
  const a = mon('pikachu', 50, { spd: 90 });
  const b = mon('charmander', 50, { spd: 80 });
  const quick = moveSlot({ priority: 1 });
  const normal = moveSlot({ priority: 0 });

  assert.equal(whoGoesFirst(db, b, quick, a, normal, scripted()), true);
  assert.equal(whoGoesFirst(db, a, normal, b, normal, scripted()), true);
  assert.equal(whoGoesFirst(db, a, normal, { ...b, status: 'par' }, normal, scripted()), true);
  assert.equal(whoGoesFirst(db, a, normal, b, normal, seeded(1)), whoGoesFirst(db, a, normal, b, normal, seeded(1)));

  const miss = calculateMoveOutcome(db, a, b, moveSlot({ accuracy: 50 }), scripted(0.9));
  assert.equal(miss.missed, true);
  const hit = calculateMoveOutcome(db, a, b, moveSlot({ accuracy: 50 }), scripted(0.1, 0.9, 0.9999));
  assert.equal(hit.missed, false);
  const alwaysHit = calculateMoveOutcome(db, a, b, moveSlot({ accuracy: 0 }), scripted(0.9, 0.9999));
  assert.equal(alwaysHit.missed, false);
});
