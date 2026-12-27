import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyEndOfTurnStatus,
  applyStatusOrStatMove,
  calculateCatchAttempt,
  calculateMoveOutcome,
} from '../src/core/battle.ts';
import { defaultStatStages } from '../src/core/stats.ts';
import { mon, moveSlot, scripted, seeded, db } from './helpers.ts';

test('sleep turns decrement and block moves until awake', () => {
  const attacker = mon('charmander', 20, { status: 'slp', sleepTurns: 2 });
  const defender = mon('bulbasaur', 20);
  const move = moveSlot({ power: 40 });

  const first = calculateMoveOutcome(db, attacker, defender, move, scripted());
  assert.match(first.blockedNote ?? '', /fast asleep/);
  assert.equal(attacker.sleepTurns, 1);
  assert.equal(defender.hp, defender.maxHp);

  const second = calculateMoveOutcome(db, attacker, defender, move, scripted(0.5, 0.9, 0.9999));
  assert.equal(second.blockedNote, null);
  assert.equal(attacker.sleepTurns, 0);
  assert.equal(attacker.status, 'ok');
  assert.ok(second.damage > 0);
});

test('freeze thaws on 20% roll or with a Fire move, otherwise blocks', () => {
  const defender = mon('bulbasaur', 20);
  const frozen = mon('charmander', 20, { status: 'frz' });
  const blocked = calculateMoveOutcome(db, frozen, defender, moveSlot({ power: 40 }), scripted(0.9));
  assert.match(blocked.blockedNote ?? '', /frozen solid/);
  assert.equal(frozen.status, 'frz');

  const thawedByChance = calculateMoveOutcome(db, frozen, defender, moveSlot({ power: 40 }), scripted(0.1));
  assert.equal(thawedByChance.blockedNote, null);
  assert.equal(frozen.status, 'ok');

  const frozenAgain = mon('charmander', 20, { status: 'frz' });
  const thawedByFire = calculateMoveOutcome(db, frozenAgain, defender, moveSlot({ power: 40, type: 10 }), scripted());
  assert.equal(thawedByFire.blockedNote, null);
  assert.equal(frozenAgain.status, 'ok');
});

test('paralysis can prevent movement on 25% roll', () => {
  const attacker = mon('pikachu', 20, { status: 'par' });
  const defender = mon('bulbasaur', 20);
  const blocked = calculateMoveOutcome(db, attacker, defender, moveSlot({ power: 40 }), scripted(0.1));
  assert.match(blocked.blockedNote ?? '', /can't move/);
  const moved = calculateMoveOutcome(db, attacker, defender, moveSlot({ power: 40 }), scripted(0.9, 0.9, 0.9999));
  assert.equal(moved.blockedNote, null);
  assert.ok(moved.damage > 0);
});

test('status & stat moves: stage clamping, status stacking prevention, sleep turns, heal', () => {
  const attacker = mon('charmander', 20);
  const defender = mon('bulbasaur', 20);
  const rng = scripted(0.5, 0.5);

  const atkDown = applyStatusOrStatMove(attacker, defender, moveSlot({ power: 0, effectName: 'EFFECT_ATTACK_DOWN_2' }), rng);
  assert.equal(defender.statStages[1], 4);
  assert.match(atkDown.statChangeNote ?? '', /Attack fell/);

  defender.statStages[1] = 0;
  applyStatusOrStatMove(attacker, defender, moveSlot({ power: 0, effectName: 'EFFECT_ATTACK_DOWN_2' }), rng);
  assert.equal(defender.statStages[1], 0);

  attacker.statStages[2] = 12;
  applyStatusOrStatMove(attacker, defender, moveSlot({ power: 0, effectName: 'EFFECT_DEFENSE_UP_2' }), rng);
  assert.equal(attacker.statStages[2], 12);

  const para = applyStatusOrStatMove(attacker, defender, moveSlot({ power: 0, effectName: 'EFFECT_PARALYZE' }), rng);
  assert.equal(para.statusApplied, 'par');
  assert.equal(defender.status, 'ok'); // caller applies statusApplied; engine never stacks
  defender.status = 'par';
  const burned = applyStatusOrStatMove(attacker, defender, moveSlot({ power: 0, effectName: 'EFFECT_WILL_O_WISP' }), rng);
  assert.equal(burned.statusApplied, null);

  defender.status = 'ok';
  // sleepTurns = 2 + floor(rng.next() * 4)
  const sleep = applyStatusOrStatMove(attacker, defender, moveSlot({ power: 0, effectName: 'EFFECT_SLEEP' }), scripted(0.99));
  assert.equal(sleep.statusApplied, 'slp');
  assert.equal(defender.sleepTurns, 5);

  attacker.hp = 10;
  const heal = applyStatusOrStatMove(attacker, defender, moveSlot({ power: 0, effectName: 'EFFECT_RESTORE_HP' }), rng);
  assert.equal(attacker.hp, Math.min(attacker.maxHp, 10 + Math.floor(attacker.maxHp / 2)));
  assert.match(heal.statChangeNote ?? '', /restored HP/);
});

test('end-of-turn poison/burn deals 1/8 max HP and sets fnt at 0 HP', () => {
  const poisoned = mon('bulbasaur', 20, { status: 'psn', hp: 3 });
  const pTick = applyEndOfTurnStatus(poisoned);
  assert.equal(pTick.damage, Math.max(1, Math.floor(poisoned.maxHp / 8)));
  assert.equal(poisoned.hp, 0);
  assert.equal(poisoned.status, 'fnt');
  assert.match(pTick.note ?? '', /poison/);
  assert.deepEqual(applyEndOfTurnStatus(poisoned), { damage: 0, note: null });

  const burned = mon('charmander', 20, { status: 'brn' });
  const before = burned.hp;
  const bTick = applyEndOfTurnStatus(burned);
  assert.equal(burned.hp, before - Math.max(1, Math.floor(burned.maxHp / 8)));
  assert.match(bTick.note ?? '', /burn/);
});

test('catch math: master ball, guaranteed capture, shake sequence and status bonus', () => {
  const weak = mon('pidgey', 5);
  weak.hp = 1;
  weak.status = 'slp';
  assert.deepEqual(calculateCatchAttempt(db, weak, 'master_ball'), { caught: true, shakes: 3 });
  assert.deepEqual(calculateCatchAttempt(db, weak, 'poke_ball'), { caught: true, shakes: 3 });

  const sturdy = mon('pidgey', 50);
  sturdy.hp = sturdy.maxHp;
  // A fixed high-roll sequence breaks out; repeatable with the same seed.
  const fail = calculateCatchAttempt(db, sturdy, 'poke_ball', undefined, scripted(0.99, 0.99, 0.99));
  assert.equal(fail.caught, false);
  assert.equal(fail.shakes, 0);
  assert.deepEqual(calculateCatchAttempt(db, sturdy, 'poke_ball', undefined, seeded(99)),
    calculateCatchAttempt(db, sturdy, 'poke_ball', undefined, seeded(99)));

  // Status increases odds -> higher shake probability
  const poisoned = { ...sturdy, status: 'psn' as const };
  const shakeCount = (target: typeof sturdy, seed: number) =>
    calculateCatchAttempt(db, target, 'poke_ball', undefined, seeded(seed)).shakes;
  let better = 0;
  for (let seed = 1; seed <= 40; seed++) {
    if (shakeCount(poisoned, seed) > shakeCount(sturdy, seed)) better++;
  }
  assert.ok(better > 0);

  // Ball variants use different multipliers without throwing.
  assert.deepEqual(
    calculateCatchAttempt(db, { ...sturdy, types: [11, 2] }, 'net_ball', undefined, scripted(0.99, 0.99, 0.99)),
    { caught: true, shakes: 3 }
  );
  assert.equal(calculateCatchAttempt(db, sturdy, 'net_ball', undefined, scripted(0.99, 0.99, 0.99)).shakes, 0);
  assert.equal(calculateCatchAttempt(db, sturdy, 'nest_ball', { turnCount: 5 }, scripted(0.99, 0.99, 0.99)).shakes, 0);
  assert.deepEqual(
    calculateCatchAttempt(db, sturdy, 'repeat_ball', { alreadyOwned: true }, scripted(0.99, 0.99, 0.99)),
    { caught: true, shakes: 3 }
  );
  assert.equal(calculateCatchAttempt(db, sturdy, 'timer_ball', { turnCount: 10 }, scripted(0.99, 0.99, 0.99)).shakes, 0);
});

test('default stat stages constant is shared', () => {
  assert.deepEqual(defaultStatStages(), [6, 6, 6, 6, 6, 6]);
});
