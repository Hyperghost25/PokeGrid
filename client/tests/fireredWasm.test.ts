import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { createInitialGameState } from '../src/core/gameState.ts';
import { createMon, toMoveSlot } from '../src/core/monster.ts';
import type { FireRedDatabase } from '../src/data/fireredTypes.ts';
import { createDefaultProfile } from '../src/trainerProfile.ts';
import {
  BattleOutcome,
  FireRedWasmEngine,
  GBA_LCD_HEIGHT,
  GBA_LCD_WIDTH,
  HostInputMode,
  WasmSoundKind,
} from '../src/wasm/fireredWasmClient.ts';

const DB_URL = new URL('../public/data/firered_db.json', import.meta.url);
const WASM_URL = new URL('../public/wasm/firered.wasm', import.meta.url);
const db = JSON.parse(fs.readFileSync(DB_URL, 'utf-8')) as FireRedDatabase;
const wasmBytes = fs.readFileSync(WASM_URL);

function makeSeededRng(seed = 1234) {
  let s = seed >>> 0;
  return {
    next() {
      s = (1664525 * s + 1013904223) >>> 0;
      return s / 0x100000000;
    },
  };
}

test('firered.wasm executes real Growl + Thunder KO, EXP gain, PPU rendering, and GameState round-trip', async () => {
  const wasm = await FireRedWasmEngine.fromBytes(wasmBytes);
  wasm.reset(42);

  const state = createInitialGameState(createDefaultProfile(), db, makeSeededRng());
  const pikachu = createMon(db, 'pikachu', 50, { ivs: [0, 0, 0, 0, 0, 0] }, makeSeededRng());
  const growl = toMoveSlot(db, db.moves['45']!);
  const thunder = toMoveSlot(db, db.moves['87']!);
  pikachu.moves = [growl, thunder];
  state.party = [pikachu];

  const startExp = pikachu.exp;
  wasm.syncStateToWasm(state, db);
  wasm.setEnemyMon(0, db.species['pidgey']!.id, 10, [33, 45]);
  wasm.startWildBattle('grass');

  let input = wasm.stepUntilInput(600);
  assert.equal(input, HostInputMode.ACTION, 'Battle should reach Action menu');

  const promptText = wasm.getDisplayedText();
  assert.ok(promptText.includes('PIKACHU') || promptText.includes('What will'), `Expected decoded prompt text, got: ${promptText}`);
  const activeMoves = wasm.getActiveBattleMoves(db);
  assert.equal(activeMoves.length, 2);
  assert.equal(activeMoves[0]!.name, 'GROWL');
  assert.equal(activeMoves[1]!.name, 'THUNDER');

  // Turn 1: FIGHT -> GROWL
  wasm.submitInput(HostInputMode.ACTION, 0, 0);
  input = wasm.stepUntilInput(60);
  assert.equal(input, HostInputMode.MOVE);
  wasm.submitInput(HostInputMode.MOVE, 0, 1);

  input = wasm.stepUntilInput(1200);
  assert.equal(input, HostInputMode.ACTION, 'Battle should return to Action prompt after Growl turn');

  // Sample PPU framebuffer for rich non-blank GBA pixels
  const rgba = wasm.getFrameRgba();
  assert.equal(rgba.length, GBA_LCD_WIDTH * GBA_LCD_HEIGHT * 4);
  const colors = new Set<number>();
  for (let i = 0; i < rgba.length; i += 28) {
    const px = rgba[i]! | (rgba[i + 1]! << 8) | (rgba[i + 2]! << 16) | (rgba[i + 3]! << 24);
    colors.add(px);
  }
  assert.ok(colors.size >= 30, `Expected >=30 unique PPU colors, got ${colors.size}`);

  // Verify real FireRed font glyphs rendered inside the Action menu box (FIGHT/BAG/POKEMON/RUN)
  const menuColors = new Set<number>();
  for (let y = 120; y < 152; y++) {
    for (let x = 140; x < 232; x++) {
      const o = (y * GBA_LCD_WIDTH + x) * 4;
      menuColors.add(rgba[o]! | (rgba[o + 1]! << 8) | (rgba[o + 2]! << 16));
    }
  }
  assert.ok(menuColors.size >= 3, `Expected visible font glyph colors in Action menu box, got ${menuColors.size}`);

  let thunderUses = 0;
  for (let attempt = 0; attempt < 4 && input === HostInputMode.ACTION; attempt++) {
    thunderUses++;
    wasm.submitInput(HostInputMode.ACTION, 0, 0);
    input = wasm.stepUntilInput(60);
    assert.equal(input, HostInputMode.MOVE);
    wasm.submitInput(HostInputMode.MOVE, 1, 1);
    input = wasm.stepUntilInput(1500);
  }
  assert.equal(input, HostInputMode.OVER);
  assert.equal(wasm.getBattleOutcome(), BattleOutcome.WON);

  const sounds = wasm.pollSoundEvents();
  assert.ok(sounds.some((s) => s.kind === WasmSoundKind.CRY), 'Expected authentic species cry event');
  assert.ok(sounds.some((s) => s.kind === WasmSoundKind.SE), 'Expected authentic SE events');

  wasm.syncWasmToState(state, db, BattleOutcome.WON);
  assert.equal(state.party[0]!.moves[0]!.pp, 39, 'Growl PP should decrease from 40 to 39');
  assert.equal(state.party[0]!.moves[1]!.pp, 10 - thunderUses, 'Thunder PP should decrease by exact use count');
  assert.ok(state.party[0]!.exp > startExp, 'Pikachu EXP should increase after KO');
});

test('firered.wasm handles Bag Ball Throw capture and updates GameState party, bag, and pokedex', async () => {
  const wasm = await FireRedWasmEngine.fromBytes(wasmBytes);
  wasm.reset(77);

  const state = createInitialGameState(createDefaultProfile(), db, makeSeededRng());
  state.party = [createMon(db, 'pikachu', 50, undefined, makeSeededRng())];
  state.bag.capsules.master_ball = 2;
  const startCaughtCount = state.creaturesCaught;

  wasm.syncStateToWasm(state, db);
  wasm.setEnemyMon(0, db.species['pidgey']!.id, 3, [33, 45], 1);
  wasm.startWildBattle('grass');

  let input = wasm.stepUntilInput(600);
  assert.equal(input, HostInputMode.ACTION);

  wasm.submitInput(HostInputMode.ACTION, 1, 0); // BAG
  input = wasm.stepUntilInput(200);
  assert.equal(input, HostInputMode.BAG);

  wasm.submitInput(HostInputMode.BAG, 1, 0); // ITEM_MASTER_BALL = 1
  input = wasm.stepUntilInput(1500);
  assert.equal(input, HostInputMode.OVER);
  assert.equal(wasm.getBattleOutcome(), BattleOutcome.CAUGHT);

  wasm.syncWasmToState(state, db, BattleOutcome.CAUGHT);
  assert.equal(state.bag.capsules.master_ball, 1, 'Master Ball count should decrement 2 -> 1');
  assert.equal(state.party.length, 2, 'Caught Pidgey should join party');
  assert.equal(state.party[1]!.species, 'pidgey');
  assert.equal(state.party[1]!.level, 3);
  assert.equal(state.creaturesCaught, startCaughtCount + 1);
});

test('firered.wasm cleanly starts and completes a 2nd consecutive wild battle without softlocking', async () => {
  const wasm = await FireRedWasmEngine.fromBytes(wasmBytes);
  wasm.reset(99);

  const state = createInitialGameState(createDefaultProfile(), db, makeSeededRng());
  state.party = [createMon(db, 'pikachu', 50, undefined, makeSeededRng())];
  state.party[0]!.moves = [toMoveSlot(db, db.moves['87']!)]; // Thunder

  // Battle 1
  wasm.syncStateToWasm(state, db);
  wasm.setEnemyMon(0, db.species['pidgey']!.id, 5, [33]);
  wasm.startWildBattle('grass');
  let input = wasm.stepUntilInput(600);
  assert.equal(input, HostInputMode.ACTION);
  wasm.submitInput(HostInputMode.ACTION, 0, 0);
  input = wasm.stepUntilInput(60);
  assert.equal(input, HostInputMode.MOVE);
  wasm.submitInput(HostInputMode.MOVE, 0, 1);
  input = wasm.stepUntilInput(1500);
  assert.equal(input, HostInputMode.OVER);
  wasm.syncWasmToState(state, db, wasm.getBattleOutcome());

  // Battle 2 (must not hang or corrupt PPU/tasks)
  wasm.syncStateToWasm(state, db);
  wasm.setEnemyMon(0, db.species['rattata']!.id, 4, [33]);
  wasm.startWildBattle('grass');
  input = wasm.stepUntilInput(600);
  assert.equal(input, HostInputMode.ACTION, '2nd consecutive battle should reach Action menu');
  wasm.submitInput(HostInputMode.ACTION, 0, 0);
  input = wasm.stepUntilInput(60);
  assert.equal(input, HostInputMode.MOVE);
  wasm.submitInput(HostInputMode.MOVE, 0, 1);
  input = wasm.stepUntilInput(1500);
  assert.equal(input, HostInputMode.OVER);
  assert.equal(wasm.getBattleOutcome(), BattleOutcome.WON);
});

test('firered.wasm applies Potion and Ether in battle and syncs HP, PP, and bag counts back', async () => {
  const wasm = await FireRedWasmEngine.fromBytes(wasmBytes);
  wasm.reset(123);

  const state = createInitialGameState(createDefaultProfile(), db, makeSeededRng());
  const pika = createMon(db, 'pikachu', 25, undefined, makeSeededRng());
  pika.moves = [toMoveSlot(db, db.moves['87']!)]; // Thunder (10 PP)
  pika.moves[0]!.pp = 3;
  pika.hp = Math.max(1, pika.maxHp - 18);
  const damagedHp = pika.hp;
  state.party = [pika];
  state.bag.items.potion = 2;
  state.bag.items.ether = 2;

  wasm.syncStateToWasm(state, db);
  wasm.setEnemyMon(0, db.species['pidgey']!.id, 4, [33]); // Tackle
  wasm.startWildBattle('grass');

  // Turn 1: Use Potion (ITEM_POTION = 13)
  let input = wasm.stepUntilInput(600);
  assert.equal(input, HostInputMode.ACTION);
  wasm.submitInput(HostInputMode.ACTION, 1, 0); // BAG
  input = wasm.stepUntilInput(200);
  assert.equal(input, HostInputMode.BAG);
  const potionId = db.items['potion']!.id;
  wasm.submitInput(HostInputMode.BAG, potionId, 0);

  // Wait for enemy turn -> Turn 2 ACTION
  input = wasm.stepUntilInput(1000);
  assert.equal(input, HostInputMode.ACTION);

  // Turn 2: Use Ether (moveIdx 0 packed in high byte: (0 << 8) | 0)
  wasm.submitInput(HostInputMode.ACTION, 1, 0); // BAG
  input = wasm.stepUntilInput(200);
  assert.equal(input, HostInputMode.BAG);
  const etherId = db.items['ether']!.id;
  wasm.submitInput(HostInputMode.BAG, etherId, 0);

  input = wasm.stepUntilInput(1000);
  assert.equal(input, HostInputMode.ACTION);

  // Sync live state back and verify Potion + Ether took effect
  wasm.syncWasmToState(state, db, BattleOutcome.NONE);
  assert.equal(state.bag.items.potion, 1, 'Potion count should decrement 2 -> 1');
  assert.equal(state.bag.items.ether, 1, 'Ether count should decrement 2 -> 1');
  assert.equal(state.party[0]!.moves[0]!.pp, 10, 'Ether should restore Thunder PP 3 -> 10');
  assert.ok(state.party[0]!.hp > damagedHp, 'Potion should have healed HP above damaged start');
});

test('firered.wasm executes native PVP battle with host-controlled opponent moves', async () => {
  const wasm = await FireRedWasmEngine.fromBytes(wasmBytes);
  wasm.reset(321);

  const state = createInitialGameState(createDefaultProfile(), db, makeSeededRng());
  const pika = createMon(db, 'pikachu', 50, undefined, makeSeededRng());
  pika.moves = [toMoveSlot(db, db.moves['87']!)]; // Thunder
  state.party = [pika];

  const enemySquirtle = createMon(db, 'squirtle', 5, undefined, makeSeededRng());
  enemySquirtle.moves = [toMoveSlot(db, db.moves['33']!)]; // Tackle

  wasm.syncStateToWasm(state, db);
  wasm.syncPeerPartyToWasm([enemySquirtle], db);
  wasm.startPvpBattle(999, 'building');

  let input = wasm.stepUntilInput(700);
  while (input === HostInputMode.ENEMY_WAIT) {
    wasm.submitEnemyAction(0, 0);
    input = wasm.stepUntilInput(700);
  }
  assert.equal(input, HostInputMode.ACTION, 'PVP battle should reach Action menu');

  wasm.submitInput(HostInputMode.ACTION, 0, 0); // FIGHT
  input = wasm.stepUntilInput(60);
  assert.equal(input, HostInputMode.MOVE);

  wasm.submitInput(HostInputMode.MOVE, 0, 1); // Thunder
  input = wasm.stepUntilInput(1500);
  while (input === HostInputMode.ENEMY_WAIT) {
    wasm.submitEnemyAction(0, 0);
    input = wasm.stepUntilInput(1500);
  }
  assert.equal(input, HostInputMode.OVER, 'Lv50 Thunder should KO Lv5 Squirtle in native WASM PVP');
  assert.equal(wasm.getBattleOutcome(), BattleOutcome.WON);
});

test('firered.wasm renders real m4a PCM audio for FireRed BGM, SFX, and Pokémon cries', async () => {
  const wasm = await FireRedWasmEngine.fromBytes(wasmBytes);
  wasm.reset(42);

  const measureRms = (pcm: Float32Array): { rms: number; peak: number } => {
    let sum = 0;
    let peak = 0;
    for (let i = 0; i < pcm.length; i++) {
      const s = pcm[i]!;
      assert.ok(Number.isFinite(s) && Math.abs(s) <= 1.0, `Sample out of bounds: ${s}`);
      sum += s * s;
      const a = Math.abs(s);
      if (a > peak) peak = a;
    }
    return { rms: Math.sqrt(sum / Math.max(1, pcm.length)), peak };
  };

  // Silence initially before any BGM/SFX starts
  const silent = measureRms(wasm.renderAudio(48000, 1024));
  assert.equal(silent.peak, 0);

  // Wild battle music (MUS_VS_WILD = 298)
  wasm.playBgm(298);
  let bgmStats = { rms: 0, peak: 0 };
  for (let i = 0; i < 6; i++) {
    bgmStats = measureRms(wasm.renderAudio(48000, 1024));
  }
  assert.ok(bgmStats.rms > 0.01 && bgmStats.peak > 0.05, `Expected live m4a BGM waveform, got rms=${bgmStats.rms}`);

  // UI/Move SE (SE_M_THUNDERBOLT = 113)
  wasm.stopAllSound();
  wasm.renderAudio(48000, 1024);
  wasm.playSe(113);
  const seStats = measureRms(wasm.renderAudio(48000, 2048));
  assert.ok(seStats.rms > 0.01 && seStats.peak > 0.05, `Expected live m4a SFX waveform, got rms=${seStats.rms}`);

  // Pokémon compressed cry (Pikachu = 25)
  wasm.stopAllSound();
  wasm.renderAudio(48000, 1024);
  wasm.playCry(25, 0, 0);
  const cryStats = measureRms(wasm.renderAudio(48000, 2048));
  assert.ok(cryStats.rms > 0.01 && cryStats.peak > 0.05, `Expected live DPCM cry waveform, got rms=${cryStats.rms}`);
});
