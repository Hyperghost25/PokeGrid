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
