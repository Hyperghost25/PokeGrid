import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { BattleVisualEvent } from '../src/core/battleEvents.ts';
import type { Scheduler } from '../src/presentation/animationQueue.ts';
import {
  computeGbaFrameRect,
  DEFAULT_ARENA_LAYOUT,
  evaluateSpawnedSprite,
} from '../src/presentation/battleAnimRunner.ts';
import {
  ballBounceHeight,
  ballWobbleAngleDeg,
  BattleTimelinePlayer,
} from '../src/presentation/battleTimeline.ts';
import { battleHpBarClass, hpBarClass } from '../src/presentation/hudFormat.ts';
import { martModalHtml, pcBoxModalHtml, summaryModalHtml } from '../src/presentation/hudTemplates.ts';
import { db, mon } from './helpers.ts';

function createManualScheduler() {
  const queue = new Map<number, { fn: () => void; ms: number }>();
  let nextId = 1;
  const scheduler: Scheduler = {
    schedule(fn, ms) {
      const id = nextId++;
      queue.set(id, { fn, ms });
      return id;
    },
    cancel(id) {
      queue.delete(id);
    },
  };
  const flushAll = async () => {
    let safety = 0;
    while (safety < 500) {
      for (let t = 0; t < 6; t++) await Promise.resolve();
      if (queue.size === 0) break;
      safety += 1;
      const [[id, entry]] = [...queue.entries()];
      queue.delete(id);
      entry.fn();
    }
  };
  return { scheduler, queue, flushAll };
}

test('BattleTimelinePlayer executes BattleVisualEvent sequences in exact order and supports cancellation', async () => {
  const { scheduler, queue, flushAll } = createManualScheduler();
  const player = new BattleTimelinePlayer(scheduler);

  const events: BattleVisualEvent[] = [
    { type: 'transition', kind: 'wild', terrain: 'grass' },
    { type: 'cry', side: 'enemy', species: 'pidgey', mode: 'normal' },
    {
      type: 'moveAnim',
      side: 'player',
      moveId: 52,
      moveName: 'EMBER',
      moveType: 10,
      archetype: 'projectile',
      tags: ['ember'],
      monMove: 'lunge',
      targetSide: true,
      se: 'SE_M_EMBER',
      bgTint: null,
      durationFrames: 20,
    },
    { type: 'hit', side: 'enemy', effectiveness: 2, isCrit: false, hitNumber: 1, totalHits: 1 },
    { type: 'hpDrain', side: 'enemy', fromHp: 20, toHp: 0, maxHp: 20 },
    { type: 'faint', side: 'enemy', species: 'pidgey', name: 'PIDGEY' },
    { type: 'expFill', fromPct: 60, toPct: 100, leveledTo: 9, learnedMoves: ['EMBER'], evolvedFrom: null, evolvedTo: null },
  ];

  const log: string[] = [];
  const promise = player.playEvents(events, async (ev, ctx) => {
    log.push(`start:${ev.type}`);
    await ctx.tweenFrames(3, (_p, f) => log.push(`tick:${ev.type}:${f}`));
    await ctx.waitFrames(2);
    log.push(`end:${ev.type}`);
  });

  await flushAll();
  await promise;

  assert.equal(log[0], 'start:transition');
  assert.ok(log.indexOf('end:transition') < log.indexOf('start:cry'));
  assert.ok(log.indexOf('end:moveAnim') < log.indexOf('start:hit'));
  assert.ok(log.indexOf('end:hpDrain') < log.indexOf('start:faint'));
  assert.ok(log.indexOf('end:faint') < log.indexOf('start:expFill'));
  assert.equal(log[log.length - 1], 'end:expFill');

  // Cancellation aborts mid-sequence cleanly
  const log2: string[] = [];
  const p2 = player.playEvents(events, async (ev, ctx) => {
    log2.push(ev.type);
    await ctx.waitFrames(5);
  });
  await Promise.resolve();
  assert.equal(queue.size, 1);
  player.cancelAll();
  assert.equal(queue.size, 0);
  await p2;
  assert.deepEqual(log2, ['transition']);
});

test('Poké Ball bounce & wobble kinematics match pokefirered amplitude and rotation profile', () => {
  assert.equal(Math.round(ballBounceHeight(0.125)), 40);
  assert.equal(Math.round(ballBounceHeight(0.375)), 30);
  assert.equal(Math.round(ballBounceHeight(0.625)), 20);
  assert.equal(Math.round(ballBounceHeight(0.875)), 10);

  assert.equal(ballWobbleAngleDeg(0), 0);
  assert.equal(ballWobbleAngleDeg(8), 33);
  assert.equal(ballWobbleAngleDeg(22), -21);
  assert.equal(ballWobbleAngleDeg(28), 0);
});

test('FireRed HP bar thresholds use exact 20% red and 50% yellow boundaries', () => {
  const m = mon('bulbasaur', 50, { maxHp: 100 });
  assert.equal(hpBarClass({ ...m, hp: 51 }, 51), 'green');
  assert.equal(hpBarClass({ ...m, hp: 50 }, 50), 'yellow');
  assert.equal(hpBarClass({ ...m, hp: 21 }, 21), 'yellow');
  assert.equal(hpBarClass({ ...m, hp: 20 }, 20), 'red');
  assert.equal(battleHpBarClass(51), 'green');
  assert.equal(battleHpBarClass(50), 'yellow');
  assert.equal(battleHpBarClass(20), 'red');
});

test('Summary Screen, Poké Mart, and Bill PC Box templates render complete FireRed metadata', () => {
  const char = mon('charmander', 12, { isShiny: true });
  const sumInfo = summaryModalHtml({
    mon: char,
    page: 'info',
    dexId: 4,
    typeNames: ['FIRE'],
    natureName: 'ADAMANT',
    abilityName: 'BLAZE',
    abilityDesc: 'Ups FIRE moves in a pinch.',
    expToNext: 120,
    expPct: 45,
    trainerName: 'RED',
    trainerIdNo: '12345',
    heldItemName: 'CHARCOAL',
    selectedMoveIdx: 0,
    moveDescriptions: ['A fiery attack.'],
  });
  assert.match(sumInfo, /#004/);
  assert.match(sumInfo, /★ SHINY/);
  assert.match(sumInfo, /CHARCOAL/);

  const sumSkills = summaryModalHtml({
    mon: char,
    page: 'skills',
    dexId: 4,
    typeNames: ['FIRE'],
    natureName: 'ADAMANT',
    abilityName: 'BLAZE',
    abilityDesc: 'Ups FIRE moves in a pinch.',
    expToNext: 120,
    expPct: 45,
    trainerName: 'RED',
    trainerIdNo: '12345',
    heldItemName: 'NONE',
    selectedMoveIdx: 0,
    moveDescriptions: ['A fiery attack.'],
  });
  assert.match(sumSkills, /ABILITY: BLAZE/);
  assert.match(sumSkills, /NEXT LV\./);

  const mart = martModalHtml({
    money: 2500,
    selectedSlug: 'poke_ball',
    entries: [{ slug: 'poke_ball', name: 'POKé BALL', price: 200, desc: 'Catches wild Pokémon.', icon: '/x.png', owned: 5 }],
  });
  assert.match(mart, /MONEY: \$2500/);
  assert.match(mart, /\$200 \(Bag: 5\)/);

  const pc = pcBoxModalHtml({ party: [char], box: [mon('pidgey', 4)] });
  assert.match(pc, /BOX: 1/);
  assert.match(pc, /PIDGEY/);
});

test('GBA battle_anim frame slicing and compiled Thunder / Growl / Status scripts use in-game sprites and backgrounds', () => {
  // 1. Vertical strip (lightning.png: 32x160, OAM 32x32, tile 16 -> frame 1 at y=32)
  assert.deepEqual(computeGbaFrameRect(16, 32, 32, 32, 160), { sx: 0, sy: 32, sw: 32, sh: 32 });
  // 2. Horizontal strip (torn_metal.png: 128x32, OAM 32x32, tile 32 -> frame 2 at x=64)
  assert.deepEqual(computeGbaFrameRect(32, 32, 32, 128, 32), { sx: 64, sy: 0, sw: 32, sh: 32 });
  // 3. 2D 8x8 tile grid (orbs.png: 16x48, OAM 8x8, tile 8 -> row 4, col 0 -> (0, 32))
  assert.deepEqual(computeGbaFrameRect(8, 8, 8, 16, 48), { sx: 0, sy: 32, sw: 8, sh: 8 });

  // Verify extracted UI assets exist for backgrounds, masks, and particles
  for (const rel of [
    'anim_bgs/thunder.png',
    'anim_bgs/psychic.png',
    'anim_bgs/stat_up.png',
    'anim_bgs/stat_down.png',
    'anim_bgs/metal_shine.png',
    'anim_bgs/light_beam.png',
    'anim_bgs/cure_bubbles.png',
    'anim_bgs/curse.png',
    'particles/lightning.png',
    'particles/noise_line.png',
    'particles/small_ember.png',
    'particles/duck.png',
    'particles/letter_z.png',
    'particles/ice_cube.png',
    'particles/rain_drops.png',
  ]) {
    const bytes = readFileSync(new URL(`../public/assets/ui/${rel}`, import.meta.url), 'latin1');
    assert.ok(bytes.length > 0, `Expected extracted asset ${rel}`);
  }

  // Move_THUNDER (id 87): BG_THUNDER + 12 gLightningSpriteTemplate spawns stepping frames 0 -> 16 -> 32
  const thunderAnim = db.moveAnims?.['87'];
  assert.ok(thunderAnim?.steps && thunderAnim.steps.length >= 20);
  assert.equal(thunderAnim.bgTint, 'thunder');
  const firstBoltStep = thunderAnim.steps.find((s) => s.op === 'sprite' && s.t === 'gLightningSpriteTemplate');
  assert.ok(firstBoltStep);
  const boltTmpl = db.spriteTemplates?.['gLightningSpriteTemplate'];
  assert.ok(boltTmpl);
  const spawn = { step: firstBoltStep, template: boltTmpl, instanceIdx: 0, attackerSide: 'player' as const };
  const frameAtStart = evaluateSpawnedSprite(spawn, firstBoltStep.f, DEFAULT_ARENA_LAYOUT);
  const frameAt11 = evaluateSpawnedSprite(spawn, firstBoltStep.f + 11, DEFAULT_ARENA_LAYOUT);
  const frameAfterEnd = evaluateSpawnedSprite(spawn, firstBoltStep.f + 35, DEFAULT_ARENA_LAYOUT);
  assert.equal(frameAtStart?.tag, 'lightning');
  assert.equal(frameAtStart?.tile, 0);
  assert.equal(frameAt11?.tile, 32);
  assert.equal(frameAfterEnd, null);

  // Move_GROWL (id 45): inlines RoarEffect -> 6 gRoarNoiseLineSpriteTemplate waves from attacker side
  const growlAnim = db.moveAnims?.['45'];
  assert.ok(growlAnim?.steps);
  const growlSprites = growlAnim.steps.filter((s) => s.op === 'sprite' && s.t === 'gRoarNoiseLineSpriteTemplate');
  assert.equal(growlSprites.length, 6);
  const noiseTmpl = db.spriteTemplates?.['gRoarNoiseLineSpriteTemplate'];
  assert.ok(noiseTmpl);
  const gStart = evaluateSpawnedSprite(
    { step: growlSprites[0]!, template: noiseTmpl, instanceIdx: 0, attackerSide: 'player' },
    growlSprites[0]!.f,
    DEFAULT_ARENA_LAYOUT
  );
  const gLater = evaluateSpawnedSprite(
    { step: growlSprites[0]!, template: noiseTmpl, instanceIdx: 0, attackerSide: 'player' },
    growlSprites[0]!.f + 10,
    DEFAULT_ARENA_LAYOUT
  );
  assert.ok(gStart && gLater);
  assert.ok(gLater.x > gStart.x, 'Growl noise line should travel outward from player attacker');
  assert.ok(gLater.y < gStart.y, 'Growl wave 0 should angle upward');

  // Status animations use real pokefirered templates (small_ember, duck, letter_z)
  assert.ok(db.statusAnims?.['brn']?.tags.includes('small_ember'));
  assert.ok(db.statusAnims?.['confuse']?.tags.includes('duck'));
  assert.ok(db.statusAnims?.['slp']?.tags.includes('letter_z'));
  assert.ok(db.generalAnims?.['rain']?.tags.includes('rain_drops'));

  // Pokémon-masked blends & OBJWIN mask tasks (Recover, Iron Tail)
  const recover = Object.values(db.moves).find((m) => m.slug === 'recover');
  assert.ok(recover);
  const recoverBlend = db.moveAnims?.[String(recover.id)]?.steps?.find((s) => s.op === 'blend');
  assert.equal(recoverBlend?.scope, 'attacker');

  const ironTail = Object.values(db.moves).find((m) => m.slug === 'iron_tail');
  assert.ok(ironTail);
  const shineTask = db.moveAnims?.[String(ironTail.id)]?.steps?.find(
    (s) => s.op === 'task' && s.name === 'AnimTask_MetallicShine'
  );
  assert.ok(shineTask);
});
