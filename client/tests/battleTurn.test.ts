import test from 'node:test';
import assert from 'node:assert/strict';
import { GameStore } from '../src/core/gameStore.ts';
import { createMon } from '../src/core/monster.ts';
import { defaultStatStages } from '../src/core/stats.ts';
import { createDefaultProfile } from '../src/trainerProfile.ts';
import { db, moveSlot, seeded } from './helpers.ts';

function makeStore(seed = 7): GameStore {
  const profile = createDefaultProfile({ hasCompletedOnboarding: true });
  profile.trainerIdNo = '12345';
  profile.createdAt = 0;
  return new GameStore(profile, db, seeded(seed));
}

function forceSingleMove(mon: { moves: ReturnType<typeof moveSlot>[] }, move = moveSlot({ accuracy: 0, power: 100 })): void {
  mon.moves = [move];
}

test('GameStore initial state matches Spec 06 D8 new-game defaults', () => {
  const store = makeStore();
  assert.equal(store.party.length, 1);
  assert.equal(store.party[0].species, 'charmander');
  assert.equal(store.party[0].level, 8);
  assert.equal(store.party[0].status, 'ok');
  assert.equal(store.bag.capsules.poke_ball, 15);
  assert.equal(store.bag.capsules.great_ball, 0);
  assert.equal(store.bag.capsules.ultra_ball, 0);
  assert.equal(store.bag.capsules.master_ball, 0);
  assert.equal(store.bag.items.potion, 5);
  assert.equal(store.bag.items.revive, 2);
  assert.equal(store.badges.length, 8);
  assert.equal(store.badges.every((b) => !b.earned), true);
  assert.equal(store.stepsWalked, 0);
  assert.equal(store.creaturesCaught, 1);
  assert.deepEqual(store.pcBox, []);
  assert.deepEqual(store.defeatedTrainers, []);
  assert.equal(store.battle, null);
  store.recordStep();
  assert.equal(store.stepsWalked, 1);
});

test('beginBattle is idempotent, resets stat stages and formats type label', () => {
  const store = makeStore();
  store.party[0].statStages[1] = 2;
  const started = store.beginBattle('charmander', 5);
  assert.ok(started);
  assert.equal(started.enemy.species, 'charmander');
  assert.equal(started.enemy.level, 5);
  assert.equal(started.typeLabel, 'FIRE');
  assert.match(store.battleMessage, /A wild CHARMANDER \(FIRE\) appeared!/);
  assert.deepEqual(store.party[0].statStages, defaultStatStages());
  assert.equal(store.beginBattle('pikachu', 9), null);
  assert.equal(store.battleEnemy?.species, 'charmander');
});

test('player move consumes PP, applies damage/status, and respects PP exhaustion', () => {
  const store = makeStore();
  store.beginBattle('bulbasaur', 5);
  const lead = store.activeLead;
  forceSingleMove(lead, moveSlot({ power: 0, effectName: 'EFFECT_PARALYZE', accuracy: 0 }));
  lead.moves[0].pp = 1;

  const statusOutcome = store.resolvePlayerMove(0);
  assert.equal(statusOutcome.kind, 'status');
  assert.equal(store.battleEnemy?.status, 'par');
  assert.equal(lead.moves[0].pp, 0);

  assert.equal(store.resolvePlayerMove(0).kind, 'no-pp');
  assert.equal(store.resolvePlayerMove(99).kind, 'no-pp');
  assert.equal(lead.moves[0].pp, 0);
  assert.equal(store.battleMode, 'busy');

  // A damaging move reduces enemy HP and never goes below zero.
  const enemy = store.battleEnemy!;
  enemy.hp = 2;
  forceSingleMove(lead, moveSlot({ power: 100, accuracy: 0, type: 10 }));
  const hit = store.resolvePlayerMove(0);
  assert.equal(hit.kind, 'hit');
  assert.equal(enemy.hp, 0);
  assert.equal(hit.kind === 'hit' && hit.enemyFainted, true);
  assert.ok(hit.kind === 'hit' && hit.exp && hit.exp.expGain > 0);
  assert.equal(store.resolveEnemyCounterTurn().kind, 'no-battle');
  assert.equal(store.battleTurn, 1);
});

test('enemy counter turn forces a switch or whites out when the party faints', () => {
  const store = makeStore();
  store.beginBattle('charmander', 50);
  forceSingleMove(store.battleEnemy!, moveSlot({ power: 150, accuracy: 0, type: 10 }));
  store.party.forEach((m, idx) => { m.hp = idx === 0 ? 1 : 0; });

  const counter = store.resolveEnemyCounterTurn();
  assert.equal(counter.kind, 'all-fainted');
  assert.equal(store.battleTurn, 2);
  assert.equal(store.activeLead.hp, 0);
  assert.equal(store.activeLead.status, 'fnt');

  const store2 = makeStore();
  store2.party.push(
    createMon(db, 'pikachu', 6, undefined, seeded(8)),
    createMon(db, 'squirtle', 5, undefined, seeded(9))
  );
  store2.beginBattle('charmander', 50);
  forceSingleMove(store2.battleEnemy!, moveSlot({ power: 150, accuracy: 0, type: 10 }));
  store2.party[0].hp = 1;
  assert.equal(store2.resolveEnemyCounterTurn().kind, 'forced-switch');
  assert.equal(store2.switchBattleLead(1, true), true);
  assert.equal(store2.activeLead.species, store2.party[0].species);
  assert.equal(store2.battleMode, 'root');
  assert.equal(store2.switchBattleLead(0, false), false);
  store2.party[2].hp = 0;
  assert.equal(store2.switchBattleLead(2, false), false);
});

test('battle item and ball usage consume inventory, handle full party and invalid counts', () => {
  const store = makeStore();
  store.beginBattle('pidgey', 5);
  store.party[0].hp = 1;
  assert.equal(store.useItemOnPartyMember('potion', 0).used, true);
  assert.equal(store.bag.items.potion, 4);
  assert.equal(store.battleMode, 'busy');

  store.party[0].hp = store.party[0].maxHp;
  assert.equal(store.useItemOnPartyMember('potion', 0).used, false);
  assert.equal(store.bag.items.potion, 4);
  store.bag.items.potion = 0;
  assert.equal(store.useItemOnPartyMember('potion', 0).used, false);

  // Fill the party to capacity and seed a Master Ball to test full-party capture and consumption.
  store.bag.capsules.master_ball = 1;
  while (store.party.length < 6) {
    store.party.push({ ...store.party[0], statStages: defaultStatStages() });
  }
  const caught = store.throwBall('master_ball');
  assert.equal(caught.kind, 'caught');
  assert.equal(store.bag.capsules.master_ball, 0);
  assert.equal(store.party.length, 6);
  assert.equal(store.creaturesCaught, 2);
  assert.equal(store.throwBall('master_ball').kind, 'no-balls');

  // Weak Poke Ball on a full-HP level-50 enemy never passes all three shakes.
  store.beginBattle('pidgey', 50);
  store.battleEnemy!.hp = store.battleEnemy!.maxHp;
  const failed = store.throwBall('poke_ball');
  assert.equal(failed.kind, 'broke-free');
  assert.equal(store.bag.capsules.poke_ball, 14);
  assert.ok(['Oh no! The wild creature broke free!', 'Aww! It appeared to be caught!', 'Gah! It was so close, too!'].includes(
    failed.kind === 'broke-free' ? failed.message : ''
  ));
});

test('overworld helpers: heal, restock, profile starter sync, lead reorder', () => {
  const store = makeStore();
  store.party[0].hp = 1;
  store.party[0].moves[0].pp = 0;
  store.party[0].status = 'par';
  store.healParty(true);
  assert.equal(store.party[0].hp, store.party[0].maxHp);
  assert.equal(store.party[0].status, 'ok');
  assert.equal(store.party[0].moves[0].pp, store.party[0].moves[0].maxPp);

  store.restock();
  assert.equal(store.bag.capsules.poke_ball, 17);
  assert.equal(store.bag.items.potion, 6);

  const profile = createDefaultProfile({ hasCompletedOnboarding: true });
  store.setTrainerProfile(profile);
  assert.equal(store.syncStarter('squirtle')?.species, 'squirtle');
  assert.equal(store.party.length, 1);
  assert.equal(store.party[0].species, 'squirtle');
  assert.equal(store.party[0].level, 8);
  assert.equal(store.syncStarter('squirtle'), null);
  store.party.push(createMon(db, 'pikachu', 6, undefined, seeded(11)));
  assert.equal(store.reorderLead(0), false);
  assert.equal(store.reorderLead(1), true);
  assert.equal(store.party[0].species, 'pikachu');
});

test('same seed replays the exact same store state through a battle sequence', () => {
  const run = () => {
    const store = makeStore(31415);
    store.beginBattle();
    store.resolvePlayerMove(0);
    store.resolveEnemyCounterTurn();
    return store.state;
  };
  assert.deepEqual(run(), run());
});
