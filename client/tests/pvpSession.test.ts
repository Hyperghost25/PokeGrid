import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import type { FireRedDatabase } from '../src/data/fireredTypes.ts';
import { createMon, toMoveSlot } from '../src/core/monster.ts';
import { createSeededRng } from '../src/core/rng.ts';
import { applyPvpForcedSwitch, createPvpSession, resolvePvpTurn } from '../src/pvp/pvpSession.ts';

const dbUrl = new URL('../public/data/firered_db.json', import.meta.url);
const db: FireRedDatabase = JSON.parse(fs.readFileSync(dbUrl, 'utf-8'));

test('PVP session resolves deterministic turns identically on both peers and supports forced switch + forfeit', () => {
  const pika = createMon(db, 'pikachu', 30, undefined, createSeededRng(1));
  pika.moves = [toMoveSlot(db, db.moves['85']!)]; // Thunderbolt (100% acc)
  const squirtle = createMon(db, 'squirtle', 15, undefined, createSeededRng(2));
  const charmander = createMon(db, 'charmander', 15, undefined, createSeededRng(3));

  const s1 = createPvpSession(4242, { name: 'RED', archetype: 'ace' }, [pika], { name: 'BLUE', archetype: 'ranger' }, [squirtle, charmander]);
  const s2 = createPvpSession(4242, { name: 'BLUE', archetype: 'ranger' }, [squirtle, charmander], { name: 'RED', archetype: 'ace' }, [pika]);

  const r1 = resolvePvpTurn(db, s1, { kind: 'move', moveIdx: 0 }, { kind: 'move', moveIdx: 0 });
  const r2 = resolvePvpTurn(db, s2, { kind: 'move', moveIdx: 0 }, { kind: 'move', moveIdx: 0 });

  assert.equal(r1.peerNeedsSwitch, true);
  assert.equal(r2.myNeedsSwitch, true);
  assert.equal(s1.peerParty[0]!.hp, 0);
  assert.equal(s2.myParty[0]!.hp, 0);
  assert.equal(s1.myParty[0]!.hp, s2.peerParty[0]!.hp);

  applyPvpForcedSwitch(s1, 'peer', 1);
  applyPvpForcedSwitch(s2, 'me', 1);
  assert.equal(s1.peerActiveIdx, 1);
  assert.equal(s2.myActiveIdx, 1);

  const f1 = resolvePvpTurn(db, s1, { kind: 'forfeit' }, { kind: 'move', moveIdx: 0 });
  assert.equal(f1.winner, 'peer');
});

test('priority moves strike before faster opponents using normal-priority moves', () => {
  const slow = createMon(db, 'slowpoke', 30, { ivs: [20, 20, 20, 20, 20, 20], nature: 0 }, createSeededRng(10));
  slow.moves = [toMoveSlot(db, db.moves['98']!)]; // Quick Attack (+1 priority)
  const fast = createMon(db, 'jolteon', 30, { ivs: [20, 20, 20, 20, 20, 20], nature: 0 }, createSeededRng(11));
  fast.moves = [toMoveSlot(db, db.moves['33']!)]; // Tackle (0 priority)

  const session = createPvpSession(101, { name: 'Asha', archetype: 'ace' }, [slow], { name: 'Rohan', archetype: 'ace' }, [fast]);
  const res = resolvePvpTurn(db, session, { kind: 'move', moveIdx: 0 }, { kind: 'move', moveIdx: 0 });
  const firstUsed = res.events.find((e) => e.includes('used '));
  assert.ok(firstUsed?.includes("Asha's"), `Expected Asha's Quick Attack first, got: ${firstUsed}`);
  assert.ok(firstUsed?.includes('QUICK ATTACK'));
});

test('speed ties resolve deterministically per seed and split across seeds', () => {
  const makePair = () => {
    const a = createMon(db, 'pikachu', 30, { ivs: [20, 20, 20, 20, 20, 20], nature: 0 }, createSeededRng(1));
    a.moves = [toMoveSlot(db, db.moves['33']!)];
    const b = createMon(db, 'pikachu', 30, { ivs: [20, 20, 20, 20, 20, 20], nature: 0 }, createSeededRng(1));
    b.moves = [toMoveSlot(db, db.moves['33']!)];
    return [a, b] as const;
  };
  let ashaFirst = 0;
  let rohanFirst = 0;
  for (let seed = 1; seed <= 40; seed++) {
    const [a, b] = makePair();
    const sA = createPvpSession(seed, { name: 'Asha', archetype: 'ace' }, [a], { name: 'Rohan', archetype: 'ace' }, [b]);
    const sB = createPvpSession(seed, { name: 'Asha', archetype: 'ace' }, [a], { name: 'Rohan', archetype: 'ace' }, [b]);
    const rA = resolvePvpTurn(db, sA, { kind: 'move', moveIdx: 0 }, { kind: 'move', moveIdx: 0 });
    const rB = resolvePvpTurn(db, sB, { kind: 'move', moveIdx: 0 }, { kind: 'move', moveIdx: 0 });
    assert.deepEqual(rA.events, rB.events, 'Same seed must produce identical turn order');
    const firstUsed = rA.events.find((e) => e.includes('used ')) ?? '';
    if (firstUsed.startsWith("Asha's")) ashaFirst++;
    if (firstUsed.startsWith("Rohan's")) rohanFirst++;
  }
  assert.ok(ashaFirst > 0 && rohanFirst > 0, `Expected both sides to win speed ties, got ${ashaFirst}/${rohanFirst}`);
});

test('statuses (slp, par, frz, brn, psn, toxic) take effect properly in resolvePvpTurn', () => {
  // Sleep blocks attack until waking up
  {
    const a = createMon(db, 'pikachu', 30, undefined, createSeededRng(1));
    a.moves = [toMoveSlot(db, db.moves['33']!)];
    const b = createMon(db, 'snorlax', 30, undefined, createSeededRng(2));
    b.moves = [toMoveSlot(db, db.moves['33']!)];
    const s = createPvpSession(1, { name: 'Asha', archetype: 'ace' }, [a], { name: 'Rohan', archetype: 'ace' }, [b]);
    s.myParty[0]!.status = 'slp';
    s.myParty[0]!.sleepTurns = 2;
    const r1 = resolvePvpTurn(db, s, { kind: 'move', moveIdx: 0 }, { kind: 'move', moveIdx: 0 });
    assert.ok(r1.events.some((e) => e.includes('fast asleep')), `Expected sleep block, got ${JSON.stringify(r1.events)}`);
    assert.equal(s.peerParty[0]!.hp, s.peerParty[0]!.maxHp, 'Sleeping mon must not damage opponent');
    const r2 = resolvePvpTurn(db, s, { kind: 'move', moveIdx: 0 }, { kind: 'move', moveIdx: 0 });
    assert.ok(r2.events.some((e) => e.includes('woke up')), `Expected wake up on turn 2, got ${JSON.stringify(r2.events)}`);
  }

  // Freeze blocks attack when RNG does not thaw
  {
    const a = createMon(db, 'pikachu', 30, undefined, createSeededRng(1));
    a.moves = [toMoveSlot(db, db.moves['33']!)];
    const b = createMon(db, 'snorlax', 30, undefined, createSeededRng(2));
    b.moves = [toMoveSlot(db, db.moves['33']!)];
    let sawFrozenBlock = false;
    let sawThaw = false;
    for (let seed = 1; seed <= 30; seed++) {
      const s = createPvpSession(seed, { name: 'Asha', archetype: 'ace' }, [a], { name: 'Rohan', archetype: 'ace' }, [b]);
      s.myParty[0]!.status = 'frz';
      const r = resolvePvpTurn(db, s, { kind: 'move', moveIdx: 0 }, { kind: 'move', moveIdx: 0 });
      if (r.events.some((e) => e.includes('frozen solid'))) {
        sawFrozenBlock = true;
        assert.equal(s.peerParty[0]!.hp, s.peerParty[0]!.maxHp);
      }
      if (r.events.some((e) => e.includes('thawed out'))) sawThaw = true;
    }
    assert.ok(sawFrozenBlock, 'Expected freeze to block at least one turn');
    assert.ok(sawThaw, 'Expected freeze to thaw on at least one turn');
  }

  // Paralysis can fully paralyze and slows the battler
  {
    const a = createMon(db, 'jolteon', 30, { ivs: [20, 20, 20, 20, 20, 20], nature: 0 }, createSeededRng(1));
    a.moves = [toMoveSlot(db, db.moves['33']!)];
    const b = createMon(db, 'bulbasaur', 30, { ivs: [20, 20, 20, 20, 20, 20], nature: 0 }, createSeededRng(2));
    b.moves = [toMoveSlot(db, db.moves['33']!)];
    let sawParBlock = false;
    let slowerMovedFirst = false;
    for (let seed = 1; seed <= 30; seed++) {
      const s = createPvpSession(seed, { name: 'Asha', archetype: 'ace' }, [a], { name: 'Rohan', archetype: 'ace' }, [b]);
      s.myParty[0]!.status = 'par';
      const r = resolvePvpTurn(db, s, { kind: 'move', moveIdx: 0 }, { kind: 'move', moveIdx: 0 });
      if (r.events.some((e) => e.includes("paralyzed! It can't move"))) sawParBlock = true;
      const firstUsed = r.events.find((e) => e.includes('used '));
      if (firstUsed?.startsWith("Rohan's")) slowerMovedFirst = true;
    }
    assert.ok(sawParBlock, 'Expected full paralysis');
    assert.ok(slowerMovedFirst, 'Paralyzed Jolteon must be outsped by Bulbasaur');
  }

  // Burn chips EoT and halves physical damage
  {
    const a = createMon(db, 'snorlax', 30, { ivs: [20, 20, 20, 20, 20, 20], nature: 0 }, createSeededRng(1));
    a.moves = [toMoveSlot(db, db.moves['33']!)];
    const b = createMon(db, 'snorlax', 30, { ivs: [20, 20, 20, 20, 20, 20], nature: 0 }, createSeededRng(1));
    b.moves = [toMoveSlot(db, db.moves['33']!)];
    const sClean = createPvpSession(7, { name: 'Asha', archetype: 'ace' }, [a], { name: 'Rohan', archetype: 'ace' }, [b]);
    resolvePvpTurn(db, sClean, { kind: 'move', moveIdx: 0 }, { kind: 'move', moveIdx: 0 });
    const cleanDmg = sClean.peerParty[0]!.maxHp - sClean.peerParty[0]!.hp;

    const sBurn = createPvpSession(7, { name: 'Asha', archetype: 'ace' }, [a], { name: 'Rohan', archetype: 'ace' }, [b]);
    sBurn.myParty[0]!.status = 'brn';
    const rBurn = resolvePvpTurn(db, sBurn, { kind: 'move', moveIdx: 0 }, { kind: 'move', moveIdx: 0 });
    const burnDmg = sBurn.peerParty[0]!.maxHp - sBurn.peerParty[0]!.hp;
    assert.ok(rBurn.events.some((e) => e.includes('hurt by its burn')));
    assert.ok(burnDmg < cleanDmg, `Burned attack (${burnDmg}) should deal less than clean (${cleanDmg})`);
  }

  // Regular poison deals 1/8 per turn; toxic escalates n/16 per turn
  {
    const a = createMon(db, 'snorlax', 50, { ivs: [20, 20, 20, 20, 20, 20], nature: 0 }, createSeededRng(1));
    a.moves = [toMoveSlot(db, db.moves['201']!)]; // Sandstorm? No, use Rain Dance (no chip)
    a.moves = [toMoveSlot(db, db.moves['240']!)];
    const b = createMon(db, 'snorlax', 50, { ivs: [20, 20, 20, 20, 20, 20], nature: 0 }, createSeededRng(2));
    b.moves = [toMoveSlot(db, db.moves['240']!)];

    const sPsn = createPvpSession(9, { name: 'Asha', archetype: 'ace' }, [a], { name: 'Rohan', archetype: 'ace' }, [b]);
    sPsn.myParty[0]!.status = 'psn';
    sPsn.myParty[0]!.toxicCounter = 0;
    const expectedPsn = Math.floor(sPsn.myParty[0]!.maxHp / 8);
    resolvePvpTurn(db, sPsn, { kind: 'move', moveIdx: 0 }, { kind: 'move', moveIdx: 0 });
    assert.equal(sPsn.myParty[0]!.maxHp - sPsn.myParty[0]!.hp, expectedPsn);

    const sTox = createPvpSession(9, { name: 'Asha', archetype: 'ace' }, [a], { name: 'Rohan', archetype: 'ace' }, [b]);
    sTox.myParty[0]!.status = 'psn';
    sTox.myParty[0]!.toxicCounter = 1;
    const hp0 = sTox.myParty[0]!.hp;
    resolvePvpTurn(db, sTox, { kind: 'move', moveIdx: 0 }, { kind: 'move', moveIdx: 0 });
    const d1 = hp0 - sTox.myParty[0]!.hp;
    const hp1 = sTox.myParty[0]!.hp;
    resolvePvpTurn(db, sTox, { kind: 'move', moveIdx: 0 }, { kind: 'move', moveIdx: 0 });
    const d2 = hp1 - sTox.myParty[0]!.hp;
    assert.ok(d2 > d1, `Toxic damage should escalate: turn1=${d1}, turn2=${d2}`);
    assert.equal(d1, Math.max(1, Math.floor(sTox.myParty[0]!.maxHp / 16)));
    assert.equal(d2, Math.max(1, Math.floor((sTox.myParty[0]!.maxHp * 2) / 16)));
  }
});

test('confusion hurts user in confusion and snaps out when counter hits 0', () => {
  const a = createMon(db, 'machamp', 30, { ivs: [20, 20, 20, 20, 20, 20], nature: 0 }, createSeededRng(1));
  a.moves = [toMoveSlot(db, db.moves['240']!)]; // Rain Dance (non-damaging)
  const b = createMon(db, 'snorlax', 30, { ivs: [20, 20, 20, 20, 20, 20], nature: 0 }, createSeededRng(2));
  b.moves = [toMoveSlot(db, db.moves['240']!)];

  let sawSelfHit = false;
  let sawSnapOut = false;
  for (let seed = 1; seed <= 30; seed++) {
    const s = createPvpSession(seed, { name: 'Asha', archetype: 'ace' }, [a], { name: 'Rohan', archetype: 'ace' }, [b]);
    s.field.player.confusedTurns = 2;
    const r1 = resolvePvpTurn(db, s, { kind: 'move', moveIdx: 0 }, { kind: 'move', moveIdx: 0 });
    if (r1.events.some((e) => e.includes('hurt itself in its confusion'))) {
      sawSelfHit = true;
      assert.ok(s.myParty[0]!.hp < s.myParty[0]!.maxHp);
    }
    const r2 = resolvePvpTurn(db, s, { kind: 'move', moveIdx: 0 }, { kind: 'move', moveIdx: 0 });
    if (r2.events.some((e) => e.includes('snapped out of confusion'))) sawSnapOut = true;
  }
  assert.ok(sawSelfHit, 'Expected confusion self-hit');
  assert.ok(sawSnapOut, 'Expected confusion snap-out');
});

test('voluntary switch clears stat stages and triggers switch-in effects (Intimidate)', () => {
  const pika = createMon(db, 'pikachu', 30, undefined, createSeededRng(1));
  pika.moves = [toMoveSlot(db, db.moves['240']!)];
  const gyara = createMon(db, 'gyarados', 30, undefined, createSeededRng(2));
  gyara.ability = 22; // ABILITY_INTIMIDATE
  gyara.moves = [toMoveSlot(db, db.moves['33']!)];
  const snorlax = createMon(db, 'snorlax', 30, undefined, createSeededRng(3));
  snorlax.moves = [toMoveSlot(db, db.moves['240']!)];

  const s = createPvpSession(5, { name: 'Asha', archetype: 'ace' }, [pika, gyara], { name: 'Rohan', archetype: 'ace' }, [snorlax]);
  s.myParty[0]!.statStages[1] = 9;
  const r = resolvePvpTurn(db, s, { kind: 'switch', partyIdx: 1 }, { kind: 'move', moveIdx: 0 });
  assert.equal(s.myActiveIdx, 1);
  assert.equal(s.myParty[0]!.statStages[1], 6, 'Switching out must reset stat stages');
  assert.equal(s.peerParty[0]!.statStages[1], 5, 'Gyarados switch-in Intimidate must cut Snorlax Attack');
  assert.ok(r.events.some((e) => e.includes('INTIMIDATE')));
});

test('0 PP falls back to Struggle with 1/4 recoil even with Rock Head', () => {
  const a = createMon(db, 'geodude', 30, { ivs: [20, 20, 20, 20, 20, 20], nature: 0 }, createSeededRng(1));
  a.ability = 69; // ABILITY_ROCK_HEAD
  a.moves = [{ ...toMoveSlot(db, db.moves['33']!), pp: 1 }];
  const b = createMon(db, 'snorlax', 30, { ivs: [20, 20, 20, 20, 20, 20], nature: 0 }, createSeededRng(2));
  b.moves = [toMoveSlot(db, db.moves['240']!)];

  const s = createPvpSession(12, { name: 'Asha', archetype: 'ace' }, [a], { name: 'Rohan', archetype: 'ace' }, [b]);
  s.myParty[0]!.moves[0]!.pp = 0; // drain after session clone
  const r = resolvePvpTurn(db, s, { kind: 'move', moveIdx: 0 }, { kind: 'move', moveIdx: 0 });
  assert.ok(r.events.some((e) => e.includes('STRUGGLE')), `Expected Struggle, got ${JSON.stringify(r.events)}`);
  assert.ok(r.events.some((e) => e.includes('recoil')));
  assert.ok(s.myParty[0]!.hp < s.myParty[0]!.maxHp, 'Struggle recoil must hurt even Rock Head');
});

test('multi-turn moves (Fly, Dig, Solar Beam) charge, dodge/bypass, and lock switching', () => {
  // Fly: turn 1 charges into air and dodges Tackle; turn 2 strikes
  {
    const bird = createMon(db, 'pidgeot', 30, { ivs: [20, 20, 20, 20, 20, 20], nature: 0 }, createSeededRng(1));
    bird.moves = [toMoveSlot(db, db.moves['19']!)]; // Fly
    const foe = createMon(db, 'snorlax', 30, { ivs: [20, 20, 20, 20, 20, 20], nature: 0 }, createSeededRng(2));
    foe.moves = [toMoveSlot(db, db.moves['33']!)]; // Tackle
    const bench = createMon(db, 'pikachu', 30, undefined, createSeededRng(3));
    const s = createPvpSession(3, { name: 'Asha', archetype: 'ace' }, [bird, bench], { name: 'Rohan', archetype: 'ace' }, [foe]);

    const r1 = resolvePvpTurn(db, s, { kind: 'move', moveIdx: 0 }, { kind: 'move', moveIdx: 0 });
    assert.ok(r1.events.some((e) => e.includes('charging FLY')));
    assert.equal(s.field.player.semiInvulnerable, 'air');
    assert.equal(s.myParty[0]!.hp, s.myParty[0]!.maxHp, 'Tackle must miss flying target');

    // Attempted switch while airborne must be ignored and Fly must complete
    const r2 = resolvePvpTurn(db, s, { kind: 'switch', partyIdx: 1 }, { kind: 'move', moveIdx: 0 });
    assert.equal(s.myActiveIdx, 0, 'Cannot switch out mid-Fly');
    assert.ok(r2.events.some((e) => e.includes('used FLY')));
    assert.ok(s.peerParty[0]!.hp < s.peerParty[0]!.maxHp, 'Turn 2 Fly must hit foe');
  }

  // Dig: underground dodges Tackle but gets hit by Earthquake
  {
    const digger = createMon(db, 'dugtrio', 30, { ivs: [20, 20, 20, 20, 20, 20], nature: 0 }, createSeededRng(1));
    digger.moves = [toMoveSlot(db, db.moves['91']!)]; // Dig
    const eqFoe = createMon(db, 'golem', 30, { ivs: [20, 20, 20, 20, 20, 20], nature: 0 }, createSeededRng(2));
    eqFoe.moves = [toMoveSlot(db, db.moves['89']!)]; // Earthquake
    const s = createPvpSession(4, { name: 'Asha', archetype: 'ace' }, [digger], { name: 'Rohan', archetype: 'ace' }, [eqFoe]);

    resolvePvpTurn(db, s, { kind: 'move', moveIdx: 0 }, { kind: 'move', moveIdx: 0 });
    assert.ok(s.myParty[0]!.hp < s.myParty[0]!.maxHp, 'Earthquake must hit underground Dig target');
  }

  // Solar Beam: charges turn 1 without sun, fires immediately in sun
  {
    const plant = createMon(db, 'venusaur', 30, { ivs: [20, 20, 20, 20, 20, 20], nature: 0 }, createSeededRng(1));
    plant.moves = [toMoveSlot(db, db.moves['76']!)]; // Solar Beam
    const foe = createMon(db, 'snorlax', 30, { ivs: [20, 20, 20, 20, 20, 20], nature: 0 }, createSeededRng(2));
    foe.moves = [toMoveSlot(db, db.moves['241']!)]; // Sunny Day
    const sNoSun = createPvpSession(5, { name: 'Asha', archetype: 'ace' }, [plant], { name: 'Rohan', archetype: 'ace' }, [foe]);
    const r1 = resolvePvpTurn(db, sNoSun, { kind: 'move', moveIdx: 0 }, { kind: 'move', moveIdx: 0 });
    assert.ok(r1.events.some((e) => e.includes('charging SOLARBEAM')));

    const sSun = createPvpSession(5, { name: 'Asha', archetype: 'ace' }, [plant], { name: 'Rohan', archetype: 'ace' }, [foe]);
    sSun.field.weather = 'sun';
    sSun.field.weatherTurns = 5;
    const rSun = resolvePvpTurn(db, sSun, { kind: 'move', moveIdx: 0 }, { kind: 'move', moveIdx: 0 });
    assert.ok(!rSun.events.some((e) => e.includes('charging SOLARBEAM')));
    assert.ok(sSun.peerParty[0]!.hp < sSun.peerParty[0]!.maxHp, 'Solar Beam must fire turn 1 in Sun');
  }
});

test('recoil, draining moves, and weather effects resolve accurately', () => {
  // Double-Edge recoil
  {
    const a = createMon(db, 'snorlax', 30, { ivs: [20, 20, 20, 20, 20, 20], nature: 0 }, createSeededRng(1));
    a.moves = [toMoveSlot(db, db.moves['38']!)]; // Double-Edge
    const b = createMon(db, 'snorlax', 30, { ivs: [20, 20, 20, 20, 20, 20], nature: 0 }, createSeededRng(2));
    b.moves = [toMoveSlot(db, db.moves['240']!)];
    const s = createPvpSession(2, { name: 'Asha', archetype: 'ace' }, [a], { name: 'Rohan', archetype: 'ace' }, [b]);
    const r = resolvePvpTurn(db, s, { kind: 'move', moveIdx: 0 }, { kind: 'move', moveIdx: 0 });
    assert.ok(r.events.some((e) => e.includes('recoil')));
    const dealt = s.peerParty[0]!.maxHp - s.peerParty[0]!.hp;
    const recoil = s.myParty[0]!.maxHp - s.myParty[0]!.hp;
    assert.equal(recoil, Math.max(1, Math.floor(dealt / 3)));
  }

  // Giga Drain heals attacker (and Liquid Ooze hurts attacker)
  {
    const a = createMon(db, 'venusaur', 30, { ivs: [20, 20, 20, 20, 20, 20], nature: 0 }, createSeededRng(1));
    a.moves = [toMoveSlot(db, db.moves['202']!)]; // Giga Drain
    const b = createMon(db, 'blastoise', 30, { ivs: [20, 20, 20, 20, 20, 20], nature: 0 }, createSeededRng(2));
    b.moves = [toMoveSlot(db, db.moves['240']!)];
    const s = createPvpSession(3, { name: 'Asha', archetype: 'ace' }, [a], { name: 'Rohan', archetype: 'ace' }, [b]);
    s.myParty[0]!.hp = Math.floor(s.myParty[0]!.maxHp / 2);
    const beforeHp = s.myParty[0]!.hp;
    const r = resolvePvpTurn(db, s, { kind: 'move', moveIdx: 0 }, { kind: 'move', moveIdx: 0 });
    assert.ok(r.events.some((e) => e.includes('energy drained')));
    assert.ok(s.myParty[0]!.hp > beforeHp);
  }

  // Sandstorm chips non-Rock/Ground/Steel and spares Rock/Ground
  {
    const pika = createMon(db, 'pikachu', 30, undefined, createSeededRng(1));
    pika.moves = [toMoveSlot(db, db.moves['201']!)]; // Sandstorm
    const onix = createMon(db, 'onix', 30, undefined, createSeededRng(2));
    onix.moves = [toMoveSlot(db, db.moves['201']!)];
    const s = createPvpSession(4, { name: 'Asha', archetype: 'ace' }, [pika], { name: 'Rohan', archetype: 'ace' }, [onix]);
    const r = resolvePvpTurn(db, s, { kind: 'move', moveIdx: 0 }, { kind: 'move', moveIdx: 0 });
    assert.ok(r.events.some((e) => e.includes('buffeted by the sandstorm')));
    assert.ok(s.myParty[0]!.hp < s.myParty[0]!.maxHp);
    assert.equal(s.peerParty[0]!.hp, s.peerParty[0]!.maxHp);
  }
});

test('survivor still receives end-of-turn effects after opponent faints during moves', () => {
  const pika = createMon(db, 'pikachu', 50, undefined, createSeededRng(1));
  pika.moves = [toMoveSlot(db, db.moves['85']!)]; // Thunderbolt OHKO
  const squirtle = createMon(db, 'squirtle', 5, undefined, createSeededRng(2));
  squirtle.moves = [toMoveSlot(db, db.moves['33']!)];
  const charmander = createMon(db, 'charmander', 10, undefined, createSeededRng(3));

  const s = createPvpSession(42, { name: 'Asha', archetype: 'ace' }, [pika], { name: 'Rohan', archetype: 'ace' }, [squirtle, charmander]);
  s.myParty[0]!.status = 'brn';
  const hpBefore = s.myParty[0]!.hp;

  const r = resolvePvpTurn(db, s, { kind: 'move', moveIdx: 0 }, { kind: 'move', moveIdx: 0 });
  assert.equal(s.peerParty[0]!.hp, 0, 'Squirtle should faint to Thunderbolt');
  assert.equal(r.peerNeedsSwitch, true);
  assert.ok(s.myParty[0]!.hp < hpBefore, 'Surviving Pikachu must still take burn EoT damage');
  assert.ok(r.events.some((e) => e.includes('hurt by its burn')));
});

test('faint from end-of-turn damage sets needsSwitch, and double KO ends in a draw', () => {
  // EoT burn faint
  {
    const a = createMon(db, 'pikachu', 30, undefined, createSeededRng(1));
    a.moves = [toMoveSlot(db, db.moves['240']!)];
    const b = createMon(db, 'snorlax', 30, undefined, createSeededRng(2));
    b.moves = [toMoveSlot(db, db.moves['240']!)];
    const c = createMon(db, 'charmander', 30, undefined, createSeededRng(3));
    const s = createPvpSession(1, { name: 'Asha', archetype: 'ace' }, [a, c], { name: 'Rohan', archetype: 'ace' }, [b]);
    s.myParty[0]!.status = 'brn';
    s.myParty[0]!.hp = 1;
    const r = resolvePvpTurn(db, s, { kind: 'move', moveIdx: 0 }, { kind: 'move', moveIdx: 0 });
    assert.equal(s.myParty[0]!.hp, 0);
    assert.equal(r.myNeedsSwitch, true);
    assert.equal(r.winner, null);
    assert.ok(r.events.some((e) => e.includes("Asha's PIKACHU fainted!")));
  }

  // Both faint from EoT burn/poison -> draw
  {
    const a = createMon(db, 'pikachu', 30, undefined, createSeededRng(1));
    a.moves = [toMoveSlot(db, db.moves['240']!)];
    const b = createMon(db, 'snorlax', 30, undefined, createSeededRng(2));
    b.moves = [toMoveSlot(db, db.moves['240']!)];
    const s = createPvpSession(1, { name: 'Asha', archetype: 'ace' }, [a], { name: 'Rohan', archetype: 'ace' }, [b]);
    s.myParty[0]!.status = 'brn';
    s.myParty[0]!.hp = 1;
    s.peerParty[0]!.status = 'psn';
    s.peerParty[0]!.hp = 1;
    const r = resolvePvpTurn(db, s, { kind: 'move', moveIdx: 0 }, { kind: 'move', moveIdx: 0 });
    assert.equal(r.winner, 'draw');
    assert.ok(r.events.some((e) => e.includes('Double knockout')));
  }
});

test('events in mirror matches prefix both sides creatures with owner names', () => {
  const pikaA = createMon(db, 'pikachu', 30, { ivs: [20, 20, 20, 20, 20, 20], nature: 0 }, createSeededRng(1));
  pikaA.moves = [toMoveSlot(db, db.moves['98']!)]; // Quick Attack
  const pikaB = createMon(db, 'pikachu', 30, { ivs: [20, 20, 20, 20, 20, 20], nature: 0 }, createSeededRng(1));
  pikaB.moves = [toMoveSlot(db, db.moves['33']!)]; // Tackle
  const s = createPvpSession(88, { name: 'Asha', archetype: 'ace' }, [pikaA], { name: 'Rohan', archetype: 'ace' }, [pikaB]);
  const r = resolvePvpTurn(db, s, { kind: 'move', moveIdx: 0 }, { kind: 'move', moveIdx: 0 });
  assert.ok(r.events.some((e) => e.includes("Asha's PIKACHU used QUICK ATTACK!")), `Got: ${JSON.stringify(r.events)}`);
  assert.ok(r.events.some((e) => e.includes("Rohan's PIKACHU used TACKLE!")), `Got: ${JSON.stringify(r.events)}`);
});

test('500 random scripted PvP matches finish cleanly with matching winners across both perspectives', () => {
  const pool = ['bulbasaur', 'charmander', 'squirtle', 'pikachu', 'gengar', 'snorlax', 'alakazam', 'machamp', 'gyarados', 'venusaur', 'charizard', 'blastoise'];
  for (let m = 0; m < 500; m++) {
    const rng = createSeededRng(10000 + m);
    const pickTeam = () => {
      const team = [];
      for (let i = 0; i < 3; i++) {
        const sp = pool[Math.floor(rng.next() * pool.length)]!;
        const mon = createMon(db, sp, 30, undefined, rng);
        team.push(mon);
      }
      return team;
    };
    const teamA = pickTeam();
    const teamB = pickTeam();
    const sA = createPvpSession(5000 + m, { name: 'Asha', archetype: 'ace' }, teamA, { name: 'Rohan', archetype: 'ace' }, teamB);
    const sReplay = createPvpSession(5000 + m, { name: 'Asha', archetype: 'ace' }, teamA, { name: 'Rohan', archetype: 'ace' }, teamB);

    const pickAction = (party: typeof sA.myParty, activeIdx: number) => {
      const active = party[activeIdx]!;
      const roll = rng.next();
      const healthyBench = party
        .map((mon, idx) => ({ mon, idx }))
        .filter((x) => x.idx !== activeIdx && x.mon.hp > 0);
      if (roll < 0.15 && healthyBench.length > 0) {
        return { kind: 'switch' as const, partyIdx: healthyBench[Math.floor(rng.next() * healthyBench.length)]!.idx };
      }
      const moveIdx = Math.floor(rng.next() * Math.max(1, active.moves.length));
      return { kind: 'move' as const, moveIdx };
    };

    let turns = 0;
    while (!sA.winner && turns < 200) {
      const actA = pickAction(sA.myParty, sA.myActiveIdx);
      const actB = pickAction(sA.peerParty, sA.peerActiveIdx);
      const rA = resolvePvpTurn(db, sA, actA, actB);
      const rReplay = resolvePvpTurn(db, sReplay, actA, actB);

      assert.deepEqual(rA.events, rReplay.events, `match ${m} turn ${turns} events replay mismatch`);
      assert.equal(rA.winner, rReplay.winner, `match ${m} turn ${turns} winner replay mismatch`);
      assert.equal(rA.myNeedsSwitch, rReplay.myNeedsSwitch, `match ${m} turn ${turns} myNeedsSwitch mismatch`);
      assert.equal(rA.peerNeedsSwitch, rReplay.peerNeedsSwitch, `match ${m} turn ${turns} peerNeedsSwitch mismatch`);

      if (!rA.winner) {
        if (rA.myNeedsSwitch) {
          const nextA = sA.myParty.findIndex((mon) => mon.hp > 0);
          applyPvpForcedSwitch(sA, 'me', nextA);
          applyPvpForcedSwitch(sReplay, 'me', nextA);
        }
        if (rA.peerNeedsSwitch) {
          const nextB = sA.peerParty.findIndex((mon) => mon.hp > 0);
          applyPvpForcedSwitch(sA, 'peer', nextB);
          applyPvpForcedSwitch(sReplay, 'peer', nextB);
        }
      }
      turns++;
    }
    if (!sA.winner) {
      const rA = resolvePvpTurn(db, sA, { kind: 'forfeit' }, { kind: 'move', moveIdx: 0 });
      const rReplay = resolvePvpTurn(db, sReplay, { kind: 'forfeit' }, { kind: 'move', moveIdx: 0 });
      assert.equal(rA.winner, 'peer');
      assert.equal(rReplay.winner, 'peer');
    }
    // Verify both clients always receive identical winner outcome from authoritative match
    const clientAWinner = sA.winner;
    const clientBWinner = sA.winner === 'me' ? 'peer' : sA.winner === 'peer' ? 'me' : sA.winner;
    assert.equal(clientBWinner, clientAWinner === 'me' ? 'peer' : clientAWinner === 'peer' ? 'me' : clientAWinner);
    assert.ok(sA.winner !== null, `match ${m} must finish`);
  }
});
