import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import WebSocket from 'ws';
import { createDefaultBag, createDefaultBadges, createInitialGameState } from '../src/core/gameState.ts';
import { GameStore } from '../src/core/gameStore.ts';
import { createMon, toMoveSlot } from '../src/core/monster.ts';
import {
  TRADE_EVOLUTION_LEVEL,
  applyLearnedMove,
  awardVictoryExp,
  checkEvolutionTarget,
  clampMonToLevelCap,
  getLevelCap,
  reconcilePostBattleProgression,
  type PreBattleMonSnapshot,
} from '../src/core/progression.ts';
import { getExpForLevel } from '../src/core/stats.ts';
import type { FireRedDatabase } from '../src/data/fireredTypes.ts';
import { moveLearnModalHtml } from '../src/presentation/hudTemplates.ts';
import { createDefaultProfile } from '../src/trainerProfile.ts';
import {
  BattleOutcome,
  FireRedWasmEngine,
  HostInputMode,
  MON_DATA,
} from '../src/wasm/fireredWasmClient.ts';
import { createPokeGridServer } from '../../server/index.ts';
import { generateEventCodes } from '../../server/scripts/makeCodes.ts';

const EVENT_CONFIG = JSON.parse(
  fs.readFileSync(new URL('../../shared/eventConfig.json', import.meta.url), 'utf-8')
) as {
  starterLevel: number;
  startBalls: number;
  startPotions: number;
  levelCaps: number[];
  xpMultiplier: number;
  benchXpShare: number;
};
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

function runWildWinBattle(wasm: FireRedWasmEngine, maxThunderUses = 6): HostInputMode {
  let input = wasm.stepUntilInput(600);
  assert.equal(input, HostInputMode.ACTION, 'Battle should reach Action menu');
  for (let i = 0; i < maxThunderUses && input === HostInputMode.ACTION; i++) {
    wasm.submitInput(HostInputMode.ACTION, 0, 0); // FIGHT
    input = wasm.stepUntilInput(60);
    assert.equal(input, HostInputMode.MOVE);
    wasm.submitInput(HostInputMode.MOVE, 0, 1); // Move slot 0
    input = wasm.stepUntilInput(1500);
  }
  return input;
}

function snapshotParty(party: ReturnType<typeof createInitialGameState>['party']): PreBattleMonSnapshot[] {
  return party.map((m) => ({
    species: m.species,
    level: m.level,
    exp: m.exp,
    moveIds: m.moves.map((mv) => mv.moveId),
  }));
}

test('D8 part 1: new game has chosen starter only at Lv 8, 15 balls, 5 potions, 2 revives, 0 badges, no status, empty box', () => {
  for (const starter of ['bulbasaur', 'charmander', 'squirtle', 'pikachu'] as const) {
    const profile = createDefaultProfile({ hasCompletedOnboarding: true, starterSpecies: starter });
    const state = createInitialGameState(profile, db, makeSeededRng(42));
    assert.equal(state.party.length, 1, `New game for ${starter} must have exactly 1 creature`);
    assert.equal(state.party[0].species, starter);
    assert.equal(state.party[0].level, EVENT_CONFIG.starterLevel);
    assert.equal(state.party[0].level, 8);
    assert.equal(state.party[0].status, 'ok');
    assert.equal(state.creaturesCaught, 1);
    assert.deepEqual(state.pokedexCaught, [starter]);
    assert.deepEqual(state.pcBox, []);
    assert.deepEqual(state.defeatedTrainers, []);
    assert.equal(state.badges.every((b) => !b.earned), true);
    assert.equal(state.money ?? 0, 0);
  }

  const bag = createDefaultBag();
  assert.equal(bag.capsules.poke_ball, 15);
  assert.equal(bag.capsules.great_ball, 0);
  assert.equal(bag.capsules.ultra_ball, 0);
  assert.equal(bag.capsules.master_ball, 0);
  assert.equal(bag.items.potion, 5);
  assert.equal(bag.items.soda_pop, 0);
  assert.equal(bag.items.full_restore, 0);
  assert.equal(bag.items.revive, 2);

  const badges = createDefaultBadges();
  assert.equal(badges.every((b) => !b.earned), true);

  const store = new GameStore(createDefaultProfile({ starterSpecies: 'charmander' }), db, makeSeededRng(9));
  assert.equal(store.party.length, 1);
  store.syncStarter('bulbasaur');
  assert.equal(store.party.length, 1);
  assert.equal(store.party[0].species, 'bulbasaur');
  assert.equal(store.party[0].level, 8);
  assert.equal(store.party[0].status, 'ok');
});

test('Level caps come from eventConfig [12, 18, 24, 30, 35]', () => {
  assert.equal(getLevelCap(0), 12);
  assert.equal(getLevelCap(1), 18);
  assert.equal(getLevelCap(2), 24);
  assert.equal(getLevelCap(3), 30);
  assert.equal(getLevelCap(4), 35);
  assert.equal(getLevelCap(5), 35);
  assert.equal(getLevelCap(8), 35);
  const badges = createDefaultBadges();
  badges[0].earned = true;
  badges[1].earned = true;
  assert.equal(getLevelCap(badges), 24);
});

test('WASM XP multiplier: one win at 3x gives exactly 3x unpatched XP', async () => {
  const runWithMult = async (mult: number): Promise<number> => {
    const wasm = await FireRedWasmEngine.fromBytes(wasmBytes);
    wasm.reset(101);
    wasm.setXpMultiplier(mult);
    wasm.setLevelCap(100);

    const state = createInitialGameState(createDefaultProfile({ starterSpecies: 'pikachu' }), db, makeSeededRng(7));
    const lead = createMon(db, 'pikachu', 20, { ivs: [10, 10, 10, 10, 10, 10], nature: 0 }, makeSeededRng(7));
    lead.moves = [toMoveSlot(db, db.moves['87']!)]; // Thunder
    state.party = [lead];
    const startExp = lead.exp;

    wasm.syncStateToWasm(state, db);
    wasm.setEnemyMon(0, db.species['pidgey']!.id, 7, [33]);
    wasm.startWildBattle('grass');

    const endState = runWildWinBattle(wasm);
    assert.equal(endState, HostInputMode.OVER);
    assert.equal(wasm.getBattleOutcome(), BattleOutcome.WON);
    wasm.syncWasmToState(state, db, BattleOutcome.WON);
    return state.party[0].exp - startExp;
  };

  const baseGain = await runWithMult(1);
  const boostedGain = await runWithMult(3);
  assert.ok(baseGain > 0, `Expected positive base XP gain, got ${baseGain}`);
  assert.equal(boostedGain, baseGain * 3, `Expected 3x XP (${baseGain * 3}), got ${boostedGain}`);
});

test('WASM level cap: at cap a win gives 0 XP; TS clamp prevents overshooting cap', async () => {
  const wasm = await FireRedWasmEngine.fromBytes(wasmBytes);
  wasm.reset(202);
  wasm.setXpMultiplier(3);
  wasm.setLevelCap(12);

  const state = createInitialGameState(createDefaultProfile({ starterSpecies: 'pikachu' }), db, makeSeededRng(8));
  const cappedMon = createMon(db, 'pikachu', 12, { ivs: [15, 15, 15, 15, 15, 15], nature: 0 }, makeSeededRng(8));
  cappedMon.moves = [toMoveSlot(db, db.moves['87']!)]; // Thunder
  state.party = [cappedMon];
  const startExp = cappedMon.exp;

  wasm.syncStateToWasm(state, db);
  wasm.setEnemyMon(0, db.species['pidgey']!.id, 4, [33]);
  wasm.startWildBattle('grass');

  const endState = runWildWinBattle(wasm);
  assert.equal(endState, HostInputMode.OVER);
  assert.equal(wasm.getBattleOutcome(), BattleOutcome.WON);
  wasm.syncWasmToState(state, db, BattleOutcome.WON, { levelCap: 12 });
  assert.equal(state.party[0].exp, startExp, 'At level cap, a win must award 0 XP');
  assert.equal(state.party[0].level, 12, 'At level cap, level must stay at cap');

  // Huge XP award jumping past cap must be clamped in TS with recomputed stats
  const jumper = createMon(db, 'charmander', 11, { ivs: [15, 15, 15, 15, 15, 15], nature: 0 }, makeSeededRng(9));
  jumper.level = 16;
  jumper.exp = getExpForLevel(db, 'charmander', 16);
  jumper.atk = 999;
  jumper.maxHp = 999;
  jumper.hp = 999;
  clampMonToLevelCap(db, jumper, 12);
  assert.equal(jumper.level, 12);
  assert.equal(jumper.exp, getExpForLevel(db, 'charmander', 12));
  const expectedLv12 = createMon(db, 'charmander', 12, { ivs: [15, 15, 15, 15, 15, 15], nature: 0 }, makeSeededRng(9));
  assert.equal(jumper.atk, expectedLv12.atk);
  assert.equal(jumper.maxHp, expectedLv12.maxHp);
  assert.equal(jumper.hp, expectedLv12.maxHp);
});

test('Bench XP: living non-participants gain half of best participant XP, fainted gain 0, respects cap', () => {
  const lead = createMon(db, 'charmander', 8, undefined, makeSeededRng(1));
  const bench = createMon(db, 'bulbasaur', 8, undefined, makeSeededRng(2));
  const fainted = createMon(db, 'squirtle', 8, undefined, makeSeededRng(3));
  fainted.hp = 0;
  fainted.status = 'fnt';
  const cappedBench = createMon(db, 'pidgey', 12, undefined, makeSeededRng(4));

  const party = [lead, bench, fainted, cappedBench];
  const preSnap = snapshotParty(party);

  // Simulate lead gaining 120 XP from a won battle
  lead.exp += 120;
  const benchStart = bench.exp;
  const faintedStart = fainted.exp;
  const cappedStart = cappedBench.exp;

  const summary = reconcilePostBattleProgression(db, party, preSnap, BattleOutcome.WON, {
    levelCap: 12,
    benchXpShare: 0.5,
  });

  assert.equal(bench.exp - benchStart, 60, 'Living benched mon should gain 50% of 120 = 60 XP');
  assert.equal(fainted.exp, faintedStart, 'Fainted benched mon should gain 0 XP');
  assert.equal(cappedBench.exp, cappedStart, 'Capped benched mon should gain 0 XP');
  assert.equal(cappedBench.level, 12);
  assert.ok(summary.benchAwards.some((a) => a.slot === 1 && a.expGain === 60));
});

test('Moves & evolutions: unlearned level-up moves offered for learn/skip, trade evos at Lv 28, stone evos skipped', () => {
  // Unlearned level-up move when party member has 4 moves
  const char = createMon(db, 'charmander', 12, undefined, makeSeededRng(5));
  char.moves = [
    toMoveSlot(db, db.moves['10']!), // Scratch
    toMoveSlot(db, db.moves['45']!), // Growl
    toMoveSlot(db, db.moves['52']!), // Ember
    toMoveSlot(db, db.moves['33']!), // Tackle
  ];
  const pre = snapshotParty([char]);
  // Charmander learns Metal Claw (232) at Lv 13
  char.level = 13;
  char.exp = getExpForLevel(db, 'charmander', 13);
  const res = reconcilePostBattleProgression(db, [char], pre, BattleOutcome.WON, { levelCap: 18 });
  const pending = res.pendingMoves.find((p) => p.moveId === 232);
  assert.ok(pending, 'Expected Metal Claw (232) to be offered on learn/skip');
  assert.equal(char.moves.length, 4, 'Existing moves must not be silently overwritten');

  const html4 = moveLearnModalHtml({
    mon: char,
    newMove: {
      moveId: 232,
      name: 'METAL CLAW',
      typeName: 'STEEL',
      power: 50,
      accuracy: 95,
      pp: 35,
      description: 'May raise ATTACK.',
    },
  });
  assert.match(html4, /METAL CLAW/);
  assert.match(html4, /data-replace-move="0"/);
  assert.match(html4, /id="fr-learn-skip"/);

  applyLearnedMove(db, char, 232, 3);
  assert.equal(char.moves[3].moveId, 232);

  // Level evolution after battle: Charmander Lv 16 -> Charmeleon
  const evoPre = snapshotParty([char]);
  char.level = 16;
  char.exp = getExpForLevel(db, 'charmander', 16);
  const evoRes = reconcilePostBattleProgression(db, [char], evoPre, BattleOutcome.WON, { levelCap: 18 });
  assert.equal(char.species, 'charmeleon');
  assert.ok(evoRes.evolutions.some((e) => e.from === 'CHARMANDER' && e.to === 'CHARMELEON'));

  // Trade evolution triggers at Lv 28 (not Lv 27)
  assert.equal(TRADE_EVOLUTION_LEVEL, 28);
  const kadabra27 = createMon(db, 'kadabra', 27, undefined, makeSeededRng(6));
  assert.equal(checkEvolutionTarget(db, kadabra27, 'level'), null);
  const kadabra28 = createMon(db, 'kadabra', 28, undefined, makeSeededRng(6));
  assert.equal(checkEvolutionTarget(db, kadabra28, 'level'), 'alakazam');

  const haunter28 = createMon(db, 'haunter', 28, undefined, makeSeededRng(6));
  assert.equal(checkEvolutionTarget(db, haunter28, 'level'), 'gengar');
  const machoke28 = createMon(db, 'machoke', 28, undefined, makeSeededRng(6));
  assert.equal(checkEvolutionTarget(db, machoke28, 'level'), 'machamp');
  const graveler28 = createMon(db, 'graveler', 28, undefined, makeSeededRng(6));
  assert.equal(checkEvolutionTarget(db, graveler28, 'level'), 'golem');

  // Stone evolution skipped on level check
  const pikachu = createMon(db, 'pikachu', 30, undefined, makeSeededRng(7));
  assert.equal(checkEvolutionTarget(db, pikachu, 'level'), null);

  // Bench XP with level cap still respects cap & defers moves when requested
  const lowMon = createMon(db, 'charmander', 12, undefined, makeSeededRng(10));
  lowMon.moves = [
    toMoveSlot(db, db.moves['10']!),
    toMoveSlot(db, db.moves['45']!),
    toMoveSlot(db, db.moves['52']!),
    toMoveSlot(db, db.moves['33']!),
  ];
  const r = awardVictoryExp(db, lowMon, createMon(db, 'pidgey', 40), false, {
    levelCap: 13,
    xpMultiplier: 3,
    deferMoves: true,
    deferEvolution: true,
  });
  assert.equal(lowMon.level, 13);
  assert.ok((r.pendingMoves?.length ?? 0) >= 1);
  assert.equal(lowMon.moves.length, 4);
});

test('WASM gym battle stats are identical with 0 or 4 badges held (fr_set_badges(0))', async () => {
  const runGymProbe = async (earnedBadges: number) => {
    const wasm = await FireRedWasmEngine.fromBytes(wasmBytes);
    wasm.reset(777);
    const state = createInitialGameState(createDefaultProfile({ starterSpecies: 'squirtle' }), db, makeSeededRng(12));
    for (let i = 0; i < earnedBadges; i++) state.badges[i].earned = true;
    const lead = createMon(db, 'squirtle', 12, { ivs: [16, 16, 16, 16, 16, 16], nature: 0 }, makeSeededRng(12));
    lead.moves = [toMoveSlot(db, db.moves['33']!)]; // Tackle
    state.party = [lead];

    wasm.syncStateToWasm(state, db);
    wasm.startTrainerBattle(414, 'building'); // leader_brock

    let input = wasm.stepUntilInput(700);
    assert.equal(input, HostInputMode.ACTION);
    wasm.submitInput(HostInputMode.ACTION, 0, 0);
    input = wasm.stepUntilInput(60);
    assert.equal(input, HostInputMode.MOVE);
    wasm.submitInput(HostInputMode.MOVE, 0, 1);
    input = wasm.stepUntilInput(1200);

    return {
      playerAtk: wasm.getPlayerMonStat(0, MON_DATA.ATK),
      playerDef: wasm.getPlayerMonStat(0, MON_DATA.DEF),
      playerSpd: wasm.getPlayerMonStat(0, MON_DATA.SPEED),
      playerSpAtk: wasm.getPlayerMonStat(0, MON_DATA.SPATK),
      playerSpDef: wasm.getPlayerMonStat(0, MON_DATA.SPDEF),
      playerHpAfterTurn1: wasm.getPlayerMonStat(0, MON_DATA.HP),
      enemyHpAfterTurn1: wasm.getEnemyMonStat(0, MON_DATA.HP),
    };
  };

  const with0 = await runGymProbe(0);
  const with4 = await runGymProbe(4);
  assert.deepEqual(with4, with0, 'Gym battle stats and turn 1 HP must be identical with 0 vs 4 badges');
});

test('Healing refills potions to 5 at centres (client & server), and player builds remove Mart/money UI', async () => {
  const store = new GameStore(createDefaultProfile({ starterSpecies: 'charmander' }), db, makeSeededRng(5));
  store.party[0].hp = 1;
  store.party[0].status = 'psn';
  store.party[0].moves[0].pp = 0;
  store.bag.items.potion = 1;
  store.healAtCentre(5);
  assert.equal(store.party[0].hp, store.party[0].maxHp);
  assert.equal(store.party[0].status, 'ok');
  assert.equal(store.party[0].moves[0].pp, store.party[0].moves[0].maxPp);
  assert.equal(store.bag.items.potion, 5);

  // Never takes away potions if somehow above 5
  store.bag.items.potion = 7;
  store.healAtCentre(5);
  assert.equal(store.bag.items.potion, 7);

  // Player HUD source has no Mart modal / money display
  const hudSrc = fs.readFileSync(new URL('../src/gameHud.ts', import.meta.url), 'utf-8');
  assert.doesNotMatch(hudSrc, /martModalHtml/);
  assert.doesNotMatch(hudSrc, /SHOP MART/);
  assert.doesNotMatch(hudSrc, /POKé MART/);
  assert.doesNotMatch(hudSrc, /activeTrainerRewardMoney/);
  assert.doesNotMatch(hudSrc, /addMoney/);
  assert.doesNotMatch(hudSrc, /buyMartItem/);
  assert.doesNotMatch(hudSrc, /MONEY:/);

  // Server heal_at_centre heals team and refills potions to 5
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-spec06-'));
  const storePath = path.join(tmpDir, 'store.json');
  const backupDir = path.join(tmpDir, 'backups');
  const [code] = generateEventCodes(1);
  const srv = createPokeGridServer({
    storePath,
    backupDir,
    db,
    heartbeatIntervalMs: 60_000,
    playersBroadcastIntervalMs: 60_000,
  });
  srv.store.registerEventCodes([code]);
  srv.store.saveNow();
  await new Promise<void>((resolve) => srv.server.listen(0, '127.0.0.1', resolve));
  const addr = srv.server.address();
  assert.ok(addr && typeof addr === 'object');

  const joinRes = await new Promise<{ playerId: string; token: string }>((resolve, reject) => {
    const body = JSON.stringify({ eventCode: code, name: 'MISTY' });
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: addr.port,
        path: '/api/join',
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
      },
      (res) => {
        let data = '';
        res.on('data', (c) => (data += c));
        res.on('end', () => resolve(JSON.parse(data)));
      }
    );
    req.on('error', reject);
    req.write(body);
    req.end();
  });

  const ws = new WebSocket(`ws://127.0.0.1:${addr.port}/ws`);
  const msgs: Array<Record<string, unknown>> = [];
  await new Promise<void>((resolve, reject) => {
    ws.on('open', () => {
      ws.send(JSON.stringify({ type: 'auth', playerId: joinRes.playerId, token: joinRes.token }));
    });
    ws.on('message', (d) => {
      const m = JSON.parse(String(d)) as Record<string, unknown>;
      msgs.push(m);
      if (m.type === 'auth_ok') resolve();
    });
    ws.on('error', reject);
  });

  const hurtState = createInitialGameState(createDefaultProfile({ starterSpecies: 'squirtle' }), db, makeSeededRng(3));
  hurtState.party[0].hp = 1;
  hurtState.party[0].status = 'brn';
  hurtState.party[0].moves[0].pp = 0;
  hurtState.bag.items.potion = 0;

  ws.send(JSON.stringify({ type: 'sync_state', version: 1, state: hurtState }));
  await new Promise<void>((resolve) => {
    const check = () => {
      if (msgs.some((m) => m.type === 'save_ok' && m.version === 1)) return resolve();
      setTimeout(check, 10);
    };
    check();
  });

  ws.send(JSON.stringify({ type: 'heal_at_centre', buildingId: 1 }));
  await new Promise<void>((resolve) => {
    const check = () => {
      if (msgs.some((m) => m.type === 'save_ok' && m.version === 2)) return resolve();
      setTimeout(check, 10);
    };
    check();
  });

  const saved = srv.store.getPlayer(joinRes.playerId)?.state;
  assert.ok(saved);
  assert.equal(saved.party[0].hp, saved.party[0].maxHp);
  assert.equal(saved.party[0].status, 'ok');
  assert.equal(saved.party[0].moves[0].pp, saved.party[0].moves[0].maxPp);
  assert.equal(saved.bag.items.potion, 5);

  ws.close();
  await srv.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});
