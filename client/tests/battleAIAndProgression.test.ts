import test from 'node:test';
import assert from 'node:assert/strict';
import { chooseTrainerBattleAction, pickBestSwitchIn, shouldTrainerUseItem } from '../src/core/battleAI.ts';
import { createBattleFieldState } from '../src/core/battleField.ts';
import { beginTrainerBattle } from '../src/core/battleTurn.ts';
import { GameStore } from '../src/core/gameStore.ts';
import { computeWhiteoutMoneyLoss, isWildAllowedByRepel, tickOverworldPoisonStep, WildEncounterRateTracker } from '../src/core/overworld.ts';
import { applyItemToMon, awardVictoryExp, rollWildEncounter } from '../src/core/progression.ts';
import { ABILITY } from '../src/data/fireredConstants.ts';
import { TYPE } from '../src/data/fireredTypes.ts';
import { createDefaultProfile } from '../src/trainerProfile.ts';
import { db, mon, moveSlot, seeded } from './helpers.ts';

test('Trainer AI avoids Ghost immunities, prioritizes KO moves, uses healing items, and picks smart switch-ins', () => {
  const trainer = db.trainers?.leader_brock;
  assert.ok(trainer);
  const ghostPlayer = mon('gastly', 12, { types: [TYPE.GHOST, TYPE.POISON], hp: 35, maxHp: 35 });
  const enemy = mon('onix', 14, { hp: 35, maxHp: 35 });
  enemy.moves = [
    moveSlot({ id: 33, slug: 'tackle', name: 'TACKLE', type: TYPE.NORMAL, power: 35 }),
    moveSlot({ id: 88, slug: 'rock_throw', name: 'ROCK THROW', type: TYPE.ROCK, power: 50 }),
  ];
  const field = createBattleFieldState('building', ghostPlayer, enemy);
  const action = chooseTrainerBattleAction(
    db,
    { ...trainer!, aiFlags: ['AI_SCRIPT_CHECK_BAD_MOVE', 'AI_SCRIPT_TRY_TO_FAINT'] },
    [],
    [enemy],
    0,
    ghostPlayer,
    field,
    1,
    seeded(7)
  );
  assert.equal(action.kind, 'move');
  if (action.kind === 'move') {
    assert.equal(action.move.slug, 'rock_throw');
  }

  // Trainer healing item check when <25% HP
  const lowEnemy = mon('onix', 14, { hp: 5, maxHp: 40 });
  assert.equal(shouldTrainerUseItem(db, lowEnemy, ['potion'], 2, seeded(1)), 'potion');

  // Best switch-in prefers resistant/super-effective backup
  const weakWater = mon('squirtle', 20);
  const grassBackup = mon('bulbasaur', 20);
  const fireBackup = mon('charmander', 20);
  assert.equal(pickBestSwitchIn(db, [fireBackup, grassBackup], 0, weakWater), 1);
});

test('Multi-mon Trainer Battle awards prize money, badges, and records defeated trainers', () => {
  const profile = createDefaultProfile({ hasCompletedOnboarding: true });
  const store = new GameStore(profile, db, seeded(42));
  store.party[0] = mon('blastoise', 60);
  store.party[0].moves = [moveSlot({ id: 57, slug: 'surf', name: 'SURF', type: TYPE.WATER, power: 95, accuracy: 100 })];

  const started = beginTrainerBattle(store.state, db, seeded(42), 'leader_brock', 'building');
  assert.ok(started);
  assert.equal(store.state.battle?.isTrainer, true);

  let guard = 0;
  let result = store.executeBattleTurn({ kind: 'move', moveIdx: 0 });
  while (result.status === 'continue' && guard < 10) {
    result = store.executeBattleTurn({ kind: 'move', moveIdx: 0 });
    guard += 1;
  }
  assert.equal(result.status, 'victory');
  assert.ok((result.prizeMoney ?? 0) > 0);
  assert.ok(store.defeatedTrainers.includes('leader_brock'));
});

test('Progression: EV gains, Macho Brace 2x, Exp. Share split, per-level segments, and Evolution Stones', () => {
  const lead = mon('growlithe', 10, { heldItem: 'macho_brace' });
  const defeated = mon('bulbasaur', 40); // evYield SpAtk = 1 -> 2 with Macho Brace, enough EXP for multiple levels
  const res = awardVictoryExp(db, lead, defeated, true);
  assert.equal(lead.evs[4], 2);
  assert.ok((res.segments?.length ?? 0) >= 2);
  assert.ok(res.leveledUp);

  // Fire Stone evolves Growlithe -> Arcanine
  const stoneRes = applyItemToMon(db, lead, 'fire_stone');
  assert.equal(stoneRes.used, true);
  assert.equal(lead.species, 'arcanine');
  assert.equal(stoneRes.evolvedFrom, 'GROWLITHE');

  // Rare Candy is levelUp (not revive!) and levels up cleanly
  const candied = mon('charmander', 15);
  assert.equal(db.items.rare_candy.revive, false);
  assert.equal(db.items.rare_candy.levelUp, true);
  const rc = applyItemToMon(db, candied, 'rare_candy');
  assert.equal(rc.used, true);
  assert.equal(candied.level, 16);
  assert.equal(candied.species, 'charmeleon');
});

test('Item effects: Ether, Elixir, PP Up, Vitamins, Sacred Ash, and Shedinja HP Up block', () => {
  const m = mon('pikachu', 20);
  m.moves[0].pp = 0;
  assert.equal(applyItemToMon(db, m, 'ether', { moveIdx: 0 }).used, true);
  assert.equal(m.moves[0].pp, Math.min(m.moves[0].maxPp, 10));

  const baseMaxPp = m.moves[0].maxPp;
  assert.equal(applyItemToMon(db, m, 'pp_up', { moveIdx: 0 }).used, true);
  assert.equal(m.moves[0].maxPp, baseMaxPp + Math.floor(baseMaxPp / 5));

  assert.equal(applyItemToMon(db, m, 'protein').used, true);
  assert.equal(m.evs[1], 10);

  const shedinja = mon('shedinja', 20);
  assert.equal(applyItemToMon(db, shedinja, 'hp_up').used, false);

  const fainted = mon('squirtle', 10, { hp: 0, status: 'fnt' });
  assert.equal(applyItemToMon(db, fainted, 'sacred_ash', { party: [m, fainted] }).used, true);
  assert.equal(fainted.hp, fainted.maxHp);
  assert.equal(fainted.status, 'ok');
});

test('Overworld: Water/Fishing encounters, Repel filtering, 5-step Poison tick, Whiteout loss, Mart & PC Box', () => {
  const waterZone = db.wildZones.find((z) => (z.waterSlots?.length ?? 0) > 0);
  assert.ok(waterZone);
  const surfMon = rollWildEncounter(db, waterZone!.mapId, seeded(3), { area: 'water' });
  assert.ok(waterZone!.waterSlots!.some((s) => s.species === surfMon.species));

  // Repel blocks encounters below first alive party member level
  const party = [mon('charmander', 20)];
  assert.equal(isWildAllowedByRepel(party, 15, 50), false);
  assert.equal(isWildAllowedByRepel(party, 20, 50), true);

  // Overworld poison ticks on every 5th step
  const psnParty = [mon('bulbasaur', 10, { status: 'psn', hp: 10 })];
  let counter = 0;
  for (let s = 0; s < 5; s++) {
    counter = tickOverworldPoisonStep(psnParty, counter).nextCounter;
  }
  assert.equal(psnParty[0].hp, 9);

  // Whiteout money loss formula (badges=2 -> mult 6, maxLevel=10 -> 10*4*6 = 240)
  assert.equal(computeWhiteoutMoneyLoss([mon('pikachu', 10)], 2, 1000), 240);

  // Encounter rate tracker respects Illuminate vs Stench
  const t1 = new WildEncounterRateTracker();
  let hitsIllum = 0;
  let hitsStench = 0;
  const rng1 = seeded(99);
  const rng2 = seeded(99);
  const t2 = new WildEncounterRateTracker();
  for (let i = 0; i < 100; i++) {
    if (t1.shouldTrigger(20, mon('staryu', 10, { ability: ABILITY.ABILITY_ILLUMINATE }), false, rng1)) hitsIllum++;
    if (t2.shouldTrigger(20, mon('grimer', 10, { ability: ABILITY.ABILITY_STENCH }), false, rng2)) hitsStench++;
  }
  assert.ok(hitsIllum > hitsStench);

  // No chained encounters right after a battle (RestartWildEncounterImmunitySteps)
  const immune = new WildEncounterRateTracker();
  const alwaysHit = { next: () => 0 };
  immune.applyBattleImmunity(20, mon('pikachu', 10));
  for (let i = 0; i < 6; i++) {
    assert.equal(immune.shouldTrigger(20, mon('pikachu', 10), false, alwaysHit), false);
  }
  assert.equal(immune.shouldTrigger(20, mon('pikachu', 10), false, alwaysHit), true);

  // Entering grass from another surface honors the 60% global encounter dice roll
  const entering = new WildEncounterRateTracker();
  assert.equal(entering.shouldTrigger(20, mon('pikachu', 10), false, alwaysHit, true), true);
  const blocked = new WildEncounterRateTracker();
  assert.equal(blocked.shouldTrigger(20, mon('pikachu', 10), false, { next: () => 0.7 }, true), false);

  // Mart & PC Box
  const store = new GameStore(createDefaultProfile({ hasCompletedOnboarding: true }), db, seeded(1));
  store.party.push(mon('pikachu', 6), mon('squirtle', 5));
  store.state.money = 3000;
  const startMoney = store.money;
  assert.equal(store.buyMartItem('super_potion', 700, 'items', 1).ok, true);
  assert.equal(store.money, startMoney - 700);
  assert.equal(store.bag.items.super_potion, 1);

  assert.equal(store.depositToBox(1), true);
  assert.equal(store.party.length, 2);
  assert.equal(store.pcBox.length, 1);
  assert.equal(store.withdrawFromBox(0), true);
  assert.equal(store.party.length, 3);
});
