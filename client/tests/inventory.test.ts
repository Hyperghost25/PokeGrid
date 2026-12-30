import test from 'node:test';
import assert from 'node:assert/strict';
import { getPocketEntries, itemDisplayName } from '../src/core/inventory.ts';
import {
  battleHpBarClass,
  genderIcon,
  hpBarClass,
  hpPercent,
  iconCadence,
  partySlotBackground,
} from '../src/presentation/hudFormat.ts';
import { createDefaultBag } from '../src/core/gameState.ts';
import { db, mon } from './helpers.ts';

test('pocket registry returns ordered entries with counts, names, and icon fallbacks', () => {
  const bag = createDefaultBag();
  const items = getPocketEntries(db, bag, 'items');
  assert.deepEqual(items.map((e) => e.slug), ['potion', 'soda_pop', 'full_restore', 'revive']);
  assert.equal(items[0].count, 5);
  assert.equal(items[0].kind, 'items');
  assert.ok(items[0].desc.length > 0);
  assert.equal(items[0].icon, '/assets/ui/items/potion.png');

  const balls = getPocketEntries(db, bag, 'balls');
  assert.deepEqual(balls.map((e) => e.slug), ['poke_ball', 'great_ball', 'ultra_ball', 'master_ball']);
  assert.equal(balls[0].count, 15);
  assert.equal(balls[3].count, 0);

  const keys = getPocketEntries(db, bag, 'key');
  assert.deepEqual(keys.map((e) => e.slug), ['town_map', 'bicycle', 'fame_checker']);
  assert.equal(keys[0].count, 1);

  const customDb = {
    ...db,
    items: {
      ...db.items,
      potion: { ...db.items.potion, name: 'SUPER POTION' },
      town_map: { ...db.items.town_map, hasIcon: false },
    },
  };
  assert.equal(getPocketEntries(customDb, bag, 'items')[0].name, 'SUPER POTION');
  assert.equal(getPocketEntries(customDb, bag, 'key')[0].icon, '/assets/ui/items/bag_male.png');
  assert.equal(itemDisplayName(customDb, 'potion'), 'SUPER POTION');
  assert.equal(itemDisplayName(db, 'mystery_item'), 'MYSTERY ITEM');
  assert.equal(itemDisplayName(db, null), 'ITEM');
});

test('HUD formatting helpers match party and battle bar thresholds', () => {
  const healthy = mon('charmander', 10);
  assert.equal(hpPercent(healthy), 100);
  assert.equal(hpBarClass(healthy), 'green');
  assert.equal(battleHpBarClass(100), 'green');
  assert.equal(iconCadence(healthy), 'fast');
  assert.equal(partySlotBackground(healthy, true), '/assets/ui/v2/ui_party_slot_lead.png');
  assert.equal(genderIcon(healthy), '♀');
  assert.equal(genderIcon({ ...healthy, gender: 'M' }), '♂');
  assert.equal(genderIcon({ ...healthy, gender: '-' }), '');

  const low = { ...healthy, hp: Math.floor(healthy.maxHp * 0.2) };
  assert.equal(hpBarClass(low), 'red');
  assert.equal(battleHpBarClass(20), 'red');
  assert.equal(iconCadence(low), 'medium-slow');
  assert.equal(battleHpBarClass(40), 'yellow');
  assert.equal(iconCadence({ ...healthy, hp: Math.floor(healthy.maxHp * 0.4) }), 'medium-fast');

  const fainted = { ...healthy, hp: 0, gender: 'F' as const };
  assert.equal(hpBarClass(fainted), 'red');
  assert.equal(iconCadence(fainted), 'still');
  assert.equal(partySlotBackground(fainted, true), '/assets/ui/v2/ui_party_slot_fainted.png');
  assert.equal(genderIcon(fainted), '♀');
});
