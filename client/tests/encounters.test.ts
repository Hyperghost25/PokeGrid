import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

import {
  EncounterTriggerController,
  computeBearingToNearestCentre,
  computeWildLevel,
  findZoneForTile,
  getTotalCatchBalls,
  isOnOrAdjacentToGrass,
  rollZoneEncounter,
  type ZonesConfig,
} from '../src/core/encounters.ts';
import { createInitialGameState } from '../src/core/gameState.ts';
import { GameStore } from '../src/core/gameStore.ts';
import { createMon } from '../src/core/monster.ts';
import type { FireRedDatabase } from '../src/data/fireredTypes.ts';
import { boxSwapModalHtml } from '../src/presentation/hudTemplates.ts';
import { createDefaultProfile } from '../src/trainerProfile.ts';
import {
  SEM_OPEN_GROUND,
  SEM_TALL_GRASS,
  SEM_WATER,
  type BuildingSpec,
  type WorldData,
} from '../src/types.ts';
import {
  BattleOutcome,
  FireRedWasmEngine,
  HostInputMode,
} from '../src/wasm/fireredWasmClient.ts';
import { createPokeGridServer } from '../../server/index.ts';
import { generateEventCodes } from '../../server/scripts/makeCodes.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '../..');
const DB_URL = new URL('../public/data/firered_db.json', import.meta.url);
const WASM_URL = new URL('../public/wasm/firered.wasm', import.meta.url);
const ZONES_PATH = path.join(ROOT, 'shared', 'zones.json');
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

function makeScriptedRng(...values: number[]) {
  let idx = 0;
  return {
    next() {
      const v = values[idx % values.length] ?? 0;
      idx += 1;
      return v;
    },
  };
}

function makeWorld(width: number, height: number, grassTiles: Array<[number, number]>, waterTiles: Array<[number, number]> = []): WorldData {
  const grid = new Array(width * height).fill(SEM_OPEN_GROUND);
  for (const [r, c] of grassTiles) grid[r * width + c] = SEM_TALL_GRASS;
  for (const [r, c] of waterTiles) grid[r * width + c] = SEM_WATER;
  return {
    width,
    height,
    gps: {
      homeLat: 0,
      homeLon: 0,
      epsgCode: 32610,
      originEasting: 0,
      originNorthing: 0,
      minEasting: 0,
      maxNorthing: 0,
      metersPerTile: 3,
      rotationDeg: 0,
    },
    playerStart: [0, 0],
    semanticIds: { OPEN_GROUND: SEM_OPEN_GROUND, WATER: SEM_WATER, TALL_GRASS: SEM_TALL_GRASS },
    grid,
    collision: new Array(width * height).fill(0),
    buildings: [],
    trees: [],
    fences: [],
    signs: [],
  };
}

function loadZones(): ZonesConfig {
  return JSON.parse(fs.readFileSync(ZONES_PATH, 'utf-8')) as ZonesConfig;
}

test('D3 & single encounter source: SEM_TALL_GRASS=2, server wild_encounter deleted, client always rolls locally', () => {
  assert.equal(SEM_WATER, 1);
  assert.equal(SEM_TALL_GRASS, 2);

  const serverMjs = fs.readFileSync(path.join(ROOT, 'server', 'gameServer.mjs'), 'utf-8');
  assert.equal(serverMjs.includes('rollWildEncounterServer'), false);
  assert.equal(serverMjs.includes('wild_encounter'), false);
  assert.equal(/const\s+SEM_TALL_GRASS\s*=/.test(serverMjs), false);

  const serverIdx = fs.readFileSync(path.join(ROOT, 'server', 'index.ts'), 'utf-8');
  assert.equal(serverIdx.includes('rollWildEncounterServer'), false);
  assert.equal(serverIdx.includes('wild_encounter'), false);

  const mpSrc = fs.readFileSync(path.join(ROOT, 'client', 'src', 'net', 'mpClient.ts'), 'utf-8');
  assert.equal(mpSrc.includes('onServerWildEncounter'), false);
  assert.equal(mpSrc.includes('ServerWildEncounter'), false);

  const mainSrc = fs.readFileSync(path.join(ROOT, 'client', 'src', 'main.ts'), 'utf-8');
  assert.equal(mainSrc.includes('onServerWildEncounter'), false);
  assert.equal(mainSrc.includes('if (!mpClient.isConnected())'), false);

  const hudSrc = fs.readFileSync(path.join(ROOT, 'client', 'src', 'gameHud.ts'), 'utf-8');
  assert.ok(hudSrc.includes('SEM_TALL_GRASS'));
  assert.equal(/sem\s*===\s*2\s*\/\/\s*SEM_TALL_GRASS/.test(hudSrc), false);

  // Walking a world built with real constants: water does not trigger, tall grass does.
  const world = makeWorld(6, 6, [[2, 2], [2, 3]], [[4, 4]]);
  assert.equal(isOnOrAdjacentToGrass(4, 4, world), false, 'Water tile far from grass must not count as grass');
  assert.equal(isOnOrAdjacentToGrass(2, 2, world), true, 'Tall grass tile must count');
  assert.equal(isOnOrAdjacentToGrass(1, 2, world), true, 'Adjacent to tall grass must count');

  const zones = loadZones();
  const ctrl = new EncounterTriggerController({ db, zones, rng: makeScriptedRng(0.05) });
  // Stepping on water never triggers a manual grass encounter.
  const waterOffer = ctrl.onManualStep({
    row: 4,
    col: 4,
    sem: world.grid[4 * world.width + 4],
    nowMs: 1000,
    highestPartyLevel: 8,
    levelCap: 12,
  });
  assert.equal(waterOffer, null);
  // Stepping on real SEM_TALL_GRASS triggers an encounter offer.
  const grassOffer = ctrl.onManualStep({
    row: 2,
    col: 2,
    sem: world.grid[2 * world.width + 2],
    nowMs: 2000,
    highestPartyLevel: 8,
    levelCap: 12,
  });
  assert.ok(grassOffer, 'Expected encounter offer on SEM_TALL_GRASS tile');
  assert.equal(grassOffer.source, 'grass');
});

test('GPS trigger: accumulates 15-40m on/next to grass, enforces 45s cooldown, expires in 30s, never overwrites pending offer', () => {
  const zones = loadZones();
  // First rng call sets target distance: 0.4 -> 15 + 0.4 * 25 = 25m
  const ctrl = new EncounterTriggerController({ db, zones, rng: makeScriptedRng(0.4, 0.2, 0.5, 0.8) });

  // Away from grass: distance does not trigger grass encounter
  assert.equal(
    ctrl.onGpsMove({ distanceM: 30, onOrNextToGrass: false, nowMs: 1_000, highestPartyLevel: 8, levelCap: 12 }),
    null
  );

  // On/next to grass: 24m not enough yet (target 25m)
  assert.equal(
    ctrl.onGpsMove({ distanceM: 24, onOrNextToGrass: true, nowMs: 2_000, highestPartyLevel: 8, levelCap: 12 }),
    null
  );

  // Reaches 25m -> offer appears!
  const first = ctrl.onGpsMove({ distanceM: 2, onOrNextToGrass: true, nowMs: 3_000, highestPartyLevel: 8, levelCap: 12 });
  assert.ok(first, 'Expected GPS offer once accumulated grass distance >= target');
  assert.equal(first.expiresAtMs - first.createdAtMs, 30_000);

  // Walking while offer is active does not overwrite it
  assert.equal(
    ctrl.onGpsMove({ distanceM: 50, onOrNextToGrass: true, nowMs: 10_000, highestPartyLevel: 8, levelCap: 12 }),
    null
  );
  assert.equal(ctrl.getPendingOffer(32_999)?.id, first.id);

  // Expires after 30s
  const expired = ctrl.tick(33_000);
  assert.equal(expired, true);
  assert.equal(ctrl.getPendingOffer(33_000), null);
  assert.equal(ctrl.acceptPendingOffer(33_000), null);

  // Cooldown still blocks at 47.9s (44.9s after offer at 3_000ms)
  assert.equal(
    ctrl.onGpsMove({ distanceM: 60, onOrNextToGrass: true, nowMs: 47_999, highestPartyLevel: 8, levelCap: 12 }),
    null
  );

  // At 48_000ms (45s since first offer at 3_000ms), offer triggers again
  const second = ctrl.onGpsMove({ distanceM: 1, onOrNextToGrass: true, nowMs: 48_000, highestPartyLevel: 8, levelCap: 12 });
  assert.ok(second, 'Expected second GPS offer once 45s cooldown elapsed');
  assert.equal(ctrl.acceptPendingOffer(49_000)?.id, second.id);
  assert.equal(ctrl.getPendingOffer(49_000), null);
});

test('Manual trigger: 1 in 6 per new grass tile, ignores repeat tile, enforces 45s cooldown', () => {
  const zones = loadZones();
  // 0.2 >= 1/6 -> miss; 0.1 < 1/6 -> hit
  let nextRoll = 0.2;
  const rng = { next: () => nextRoll };
  const ctrl = new EncounterTriggerController({ db, zones, rng });

  // Miss on new tile
  assert.equal(
    ctrl.onManualStep({ row: 85, col: 32, sem: SEM_TALL_GRASS, nowMs: 1_000, highestPartyLevel: 8, levelCap: 12 }),
    null
  );

  // Standing/repeating the exact same tile never triggers even when roll would hit
  nextRoll = 0.01;
  assert.equal(
    ctrl.onManualStep({ row: 85, col: 32, sem: SEM_TALL_GRASS, nowMs: 2_000, highestPartyLevel: 8, levelCap: 12 }),
    null
  );

  // New grass tile hits (0.01 < 1/6)
  const offer1 = ctrl.onManualStep({ row: 85, col: 33, sem: SEM_TALL_GRASS, nowMs: 3_000, highestPartyLevel: 8, levelCap: 12 });
  assert.ok(offer1);
  ctrl.acceptPendingOffer(4_000);

  // Blocked by 45s cooldown
  assert.equal(
    ctrl.onManualStep({ row: 85, col: 34, sem: SEM_TALL_GRASS, nowMs: 47_999, highestPartyLevel: 8, levelCap: 12 }),
    null
  );

  // Allowed at 48_000ms
  const offer2 = ctrl.onManualStep({ row: 85, col: 35, sem: SEM_TALL_GRASS, nowMs: 48_000, highestPartyLevel: 8, levelCap: 12 });
  assert.ok(offer2);
});

test('3-minute fail-safe offers an encounter after walking anywhere for 180s', () => {
  const zones = loadZones();
  // Always miss manual 1-in-6 rolls (rng returns 0.99)
  const ctrl = new EncounterTriggerController({ db, zones, rng: makeScriptedRng(0.99) });

  let offered = null;
  for (let sec = 0; sec <= 179; sec++) {
    const res = ctrl.onManualStep({
      row: 10,
      col: 10 + (sec % 2),
      sem: SEM_OPEN_GROUND,
      nowMs: sec * 1000,
      highestPartyLevel: 8,
      levelCap: 12,
    });
    assert.equal(res, null, `Fail-safe must not fire early at ${sec}s`);
  }

  offered = ctrl.onManualStep({
    row: 10,
    col: 12,
    sem: SEM_OPEN_GROUND,
    nowMs: 180_000,
    highestPartyLevel: 8,
    levelCap: 12,
  });
  assert.ok(offered, 'Fail-safe must trigger at 180s of walking anywhere');
  assert.equal(offered.source, 'failsafe');
});

test('Simulated 10 minutes of grass walking produces >= 6 encounters, none within 45s (GPS & manual)', () => {
  const zones = loadZones();

  for (const seed of [1, 42, 999]) {
    // GPS mode: 1.2 m/s continuous walk on grass for 600s
    const gpsCtrl = new EncounterTriggerController({ db, zones, rng: makeSeededRng(seed) });
    const gpsTimes: number[] = [];
    for (let sec = 1; sec <= 600; sec++) {
      const nowMs = sec * 1000;
      gpsCtrl.tick(nowMs);
      const offer = gpsCtrl.onGpsMove({
        row: 90,
        col: 40 + (sec % 20),
        distanceM: 1.2,
        onOrNextToGrass: true,
        nowMs,
        highestPartyLevel: 10,
        levelCap: 12,
      });
      if (offer) {
        gpsTimes.push(nowMs);
        gpsCtrl.acceptPendingOffer(nowMs + 500);
      }
    }
    assert.ok(gpsTimes.length >= 6, `GPS seed=${seed}: expected >=6 encounters in 10m, got ${gpsTimes.length}`);
    for (let i = 1; i < gpsTimes.length; i++) {
      assert.ok(
        gpsTimes[i] - gpsTimes[i - 1] >= 45_000,
        `GPS seed=${seed}: encounter gap ${gpsTimes[i] - gpsTimes[i - 1]}ms < 45000ms`
      );
    }

    // Manual mode: 1 new grass tile per second for 600s
    const manCtrl = new EncounterTriggerController({ db, zones, rng: makeSeededRng(seed + 100) });
    const manTimes: number[] = [];
    for (let sec = 1; sec <= 600; sec++) {
      const nowMs = sec * 1000;
      manCtrl.tick(nowMs);
      const offer = manCtrl.onManualStep({
        row: 90 + Math.floor(sec / 20),
        col: 35 + (sec % 20),
        sem: SEM_TALL_GRASS,
        nowMs,
        highestPartyLevel: 10,
        levelCap: 12,
      });
      if (offer) {
        manTimes.push(nowMs);
        manCtrl.acceptPendingOffer(nowMs + 500);
      }
    }
    assert.ok(manTimes.length >= 6, `Manual seed=${seed}: expected >=6 encounters in 10m, got ${manTimes.length}`);
    for (let i = 1; i < manTimes.length; i++) {
      assert.ok(
        manTimes[i] - manTimes[i - 1] >= 45_000,
        `Manual seed=${seed}: encounter gap ${manTimes[i] - manTimes[i - 1]}ms < 45000ms`
      );
    }
  }
});

test('shared/zones.json has 4-6 valid species per zone, rect/polygon/default lookup, and all gym counters', () => {
  const zones = loadZones();
  const allZones = [zones.default, ...zones.zones];
  assert.ok(zones.zones.length >= 4, 'Expected multiple named campus zones');

  const seenSpecies = new Set<string>();
  for (const z of allZones) {
    assert.ok(z.entries.length >= 4 && z.entries.length <= 6, `Zone ${z.id} must have 4-6 species, got ${z.entries.length}`);
    for (const e of z.entries) {
      assert.ok(db.species[e.species], `Unknown species '${e.species}' in zone ${z.id}`);
      assert.ok(e.weight > 0, `Invalid weight in zone ${z.id}`);
      assert.ok(e.minOffset >= 0 && e.maxOffset >= e.minOffset, `Invalid offsets in zone ${z.id}`);
      seenSpecies.add(e.species);
    }
  }

  const requiredCounters = {
    rock: ['bellsprout', 'oddish', 'poliwag', 'psyduck', 'mankey'],
    water: ['pikachu', 'oddish', 'bellsprout', 'magnemite'],
    electric: ['diglett', 'sandshrew', 'geodude'],
    grass: ['pidgey', 'spearow', 'growlithe', 'vulpix', 'zubat'],
    poison: ['abra', 'drowzee', 'diglett', 'sandshrew'],
    psychic: ['rattata', 'caterpie', 'weedle', 'gastly'],
  };
  for (const [gymType, counters] of Object.entries(requiredCounters)) {
    for (const sp of counters) {
      assert.ok(seenSpecies.has(sp), `Missing ${gymType} gym counter '${sp}' in shared/zones.json`);
    }
  }

  // Rect lookup, polygon lookup, and unlisted default fallback
  assert.equal(findZoneForTile(95, 35, zones).id, 'meadow_west');
  assert.equal(findZoneForTile(95, 65, zones).id, 'meadow_east');
  assert.equal(findZoneForTile(150, 150, zones).id, 'southeast_grounds');
  assert.equal(findZoneForTile(-10, -10, zones).id, 'default');
});

test('Wild level formula clamps highestPartyLevel - rand(2..4) between 3 and levelCap', () => {
  assert.equal(computeWildLevel(8, 12, 2, 4, makeScriptedRng(0.0), 3), 6); // offset 2
  assert.equal(computeWildLevel(8, 12, 2, 4, makeScriptedRng(0.5), 3), 5); // offset 3
  assert.equal(computeWildLevel(8, 12, 2, 4, makeScriptedRng(0.99), 3), 4); // offset 4
  assert.equal(computeWildLevel(5, 12, 2, 4, makeScriptedRng(0.99), 3), 3); // clamped min 3
  assert.equal(computeWildLevel(20, 12, 2, 4, makeScriptedRng(0.0), 3), 12); // clamped max levelCap

  const zones = loadZones();
  const rolled = rollZoneEncounter(db, zones.default, 10, 12, makeScriptedRng(0.0, 0.5));
  assert.ok(db.species[rolled.species]);
  assert.ok(rolled.level >= 6 && rolled.level <= 8);
  assert.ok(rolled.moves.length >= 1 && rolled.moves.length <= 4);
});

test('Balls: centre refills Poke Balls to 15, Great Balls to 5 after badge 2, never grants Master Ball, zero-balls bearing works', async () => {
  const store = new GameStore(createDefaultProfile({ starterSpecies: 'charmander' }), db, makeSeededRng(1));
  assert.equal(store.bag.capsules.poke_ball, 15);
  assert.equal(store.bag.capsules.great_ball, 0);
  assert.equal(store.bag.capsules.master_ball, 0);

  store.bag.capsules.poke_ball = 0;
  assert.equal(getTotalCatchBalls(store.bag), 0);
  store.bag.capsules.master_ball = 3; // even if hacked, ignored by zero-balls helper
  assert.equal(getTotalCatchBalls(store.bag), 0);
  store.bag.capsules.master_ball = 0;

  // Before badge 2: refills Poke Balls to 15, Great Balls stay 0
  store.badges[0].earned = true;
  store.healAtCentre(5);
  assert.equal(store.bag.capsules.poke_ball, 15);
  assert.equal(store.bag.capsules.great_ball, 0);
  assert.equal(store.bag.capsules.master_ball, 0);

  // After badge 2: refills Poke Balls to 15 and adds Great Balls to 5
  store.badges[1].earned = true;
  store.bag.capsules.poke_ball = 4;
  store.healAtCentre(5);
  assert.equal(store.bag.capsules.poke_ball, 15);
  assert.equal(store.bag.capsules.great_ball, 5);
  assert.equal(store.bag.capsules.master_ball, 0);

  // Never takes balls away if player has more
  store.bag.capsules.poke_ball = 20;
  store.bag.capsules.great_ball = 8;
  store.healAtCentre(5);
  assert.equal(store.bag.capsules.poke_ball, 20);
  assert.equal(store.bag.capsules.great_ball, 8);

  // HUD hides Master Ball and refuses throwing it
  const hudSrc = fs.readFileSync(path.join(ROOT, 'client', 'src', 'gameHud.ts'), 'utf-8');
  assert.match(hudSrc, /master_ball/);
  assert.match(hudSrc, /if\s*\(\s*capType\s*===\s*'master_ball'\s*\)/);

  // Bearing to nearest PokéCenter
  const centres: BuildingSpec[] = [
    { id: 1, name: 'North Centre', kind: 'pokecenter', row0: 0, col0: 9, height: 4, width: 4, doorRow: 3, doorCol: 10, hasMailbox: false },
    { id: 2, name: 'Far East Centre', kind: 'pokecenter', row0: 10, col0: 50, height: 4, width: 4, doorRow: 13, doorCol: 52, hasMailbox: false },
  ];
  const north = computeBearingToNearestCentre(10, 10, centres);
  assert.ok(north);
  assert.equal(north.building.id, 1);
  assert.equal(Math.round(north.angleDeg), 0);

  const east = computeBearingToNearestCentre(14, 42, centres);
  assert.ok(east);
  assert.equal(east.building.id, 2);
  assert.equal(Math.round(east.angleDeg), 90);

  // Server heal_at_centre refills Poke Balls and unlocks Great Balls after badge 2
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-spec05-'));
  const srv = createPokeGridServer({
    storePath: path.join(tmpDir, 'store.json'),
    backupDir: path.join(tmpDir, 'backups'),
    db,
    heartbeatIntervalMs: 60_000,
    playersBroadcastIntervalMs: 60_000,
  });
  const [code] = generateEventCodes(1);
  srv.store.registerEventCodes([code]);
  srv.store.saveNow();
  await new Promise<void>((res) => srv.server.listen(0, '127.0.0.1', res));
  const port = (srv.server.address() as { port: number }).port;

  try {
    const joinRes = await new Promise<{ playerId: string; token: string }>((resolve, reject) => {
      const body = JSON.stringify({ eventCode: code, name: 'LEAF' });
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port,
          path: '/api/join',
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
        },
        (r) => {
          let data = '';
          r.on('data', (c) => (data += c));
          r.on('end', () => resolve(JSON.parse(data)));
        }
      );
      req.on('error', reject);
      req.write(body);
      req.end();
    });

    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    const msgs: Array<Record<string, unknown>> = [];
    await new Promise<void>((resolve, reject) => {
      ws.on('open', () => ws.send(JSON.stringify({ type: 'auth', playerId: joinRes.playerId, token: joinRes.token })));
      ws.on('message', (d) => {
        const m = JSON.parse(String(d)) as Record<string, unknown>;
        msgs.push(m);
        if (m.type === 'auth_ok') resolve();
      });
      ws.on('error', reject);
    });
    const waitSaveOk = (version: number) =>
      new Promise<void>((resolve) => {
        const check = () => {
          if (msgs.some((m) => m.type === 'save_ok' && m.version === version)) return resolve();
          setTimeout(check, 10);
        };
        check();
      });

    const state = createInitialGameState(createDefaultProfile({ starterSpecies: 'bulbasaur' }), db, makeSeededRng(2));
    state.bag.capsules.poke_ball = 2;
    state.bag.capsules.great_ball = 0;
    ws.send(JSON.stringify({ type: 'sync_state', version: 1, state }));
    await waitSaveOk(1);

    ws.send(JSON.stringify({ type: 'heal_at_centre', buildingId: 1 }));
    await waitSaveOk(2);
    assert.equal(srv.store.getPlayer(joinRes.playerId)?.state?.bag.capsules.poke_ball, 15);
    assert.equal(srv.store.getPlayer(joinRes.playerId)?.state?.bag.capsules.great_ball, 0);

    // Grant 2 server badges and heal again -> Great Balls refilled to 5
    const rec = srv.store.getPlayer(joinRes.playerId)!;
    rec.badges = [
      { gymId: 'stone', at: 1 },
      { gymId: 'tide', at: 2 },
    ];
    ws.send(JSON.stringify({ type: 'heal_at_centre', buildingId: 1 }));
    await waitSaveOk(3);
    assert.equal(rec.state?.bag.capsules.poke_ball, 15);
    assert.equal(rec.state?.bag.capsules.great_ball, 5);
    assert.equal(rec.state?.bag.capsules.master_ball, 0);
    ws.close();
  } finally {
    await srv.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Full party catch goes to Box 0 without duplicates across consecutive catches, supports swap, and commits save on catch only', async () => {
  const wasm = await FireRedWasmEngine.fromBytes(wasmBytes);
  wasm.reset(777);

  const state = createInitialGameState(createDefaultProfile({ starterSpecies: 'pikachu' }), db, makeSeededRng(1));
  state.party = [
    createMon(db, 'pikachu', 20, undefined, makeSeededRng(1)),
    createMon(db, 'bulbasaur', 20, undefined, makeSeededRng(2)),
    createMon(db, 'charmander', 20, undefined, makeSeededRng(3)),
    createMon(db, 'squirtle', 20, undefined, makeSeededRng(4)),
    createMon(db, 'pidgey', 20, undefined, makeSeededRng(5)),
    createMon(db, 'rattata', 20, undefined, makeSeededRng(6)),
  ];
  state.bag.capsules.ultra_ball = 5;

  const catchWild = (speciesSlug: string, level: number) => {
    wasm.syncStateToWasm(state, db);
    wasm.setEnemyMon(0, db.species[speciesSlug]!.id, level, [33], 1);
    wasm.startWildBattle('grass');
    let input = wasm.stepUntilInput(600);
    assert.equal(input, HostInputMode.ACTION);
    wasm.submitInput(HostInputMode.ACTION, 1, 0); // BAG
    input = wasm.stepUntilInput(200);
    assert.equal(input, HostInputMode.BAG);
    wasm.submitInput(HostInputMode.BAG, 2, 0); // ITEM_ULTRA_BALL = 2
    input = wasm.stepUntilInput(1500);
    assert.equal(input, HostInputMode.OVER);
    assert.equal(wasm.getBattleOutcome(), BattleOutcome.CAUGHT);
    wasm.syncWasmToState(state, db, BattleOutcome.CAUGHT, { levelCap: 35 });
  };

  // Catch 1 (7th mon) -> Box 0 slot 0
  catchWild('caterpie', 5);
  assert.equal(state.party.length, 6);
  assert.equal(state.pcBox?.length, 1);
  assert.equal(state.pcBox?.[0]?.species, 'caterpie');

  // Catch 2 (8th mon) -> Box 0 slot 1 (must NOT duplicate caterpie!)
  catchWild('weedle', 5);
  assert.equal(state.party.length, 6);
  assert.equal(state.pcBox?.length, 2);
  assert.equal(state.pcBox?.[0]?.species, 'caterpie');
  assert.equal(state.pcBox?.[1]?.species, 'weedle');

  // Swap newly caught weedle into party slot 5
  const store = new GameStore(createDefaultProfile({ starterSpecies: 'pikachu' }), db, makeSeededRng(9));
  store.hydrate(state);
  assert.equal(store.swapPartyWithBox(5, 1), true);
  assert.equal(store.party[5].species, 'weedle');
  assert.equal(store.pcBox[1].species, 'rattata');

  // Swap modal HTML renders caught mon, party buttons, and Keep in Box button
  const html = boxSwapModalHtml({ party: store.party, newMon: store.pcBox[1] });
  assert.match(html, /RATTATA/);
  assert.match(html, /data-swap-party="0"/);
  assert.match(html, /id="fr-box-swap-keep"/);

  // Killing app during wild battle loads last save: verify GameHud does not commitSave mid-turn
  const hudSrc = fs.readFileSync(path.join(ROOT, 'client', 'src', 'gameHud.ts'), 'utf-8');
  assert.match(hudSrc, /this\.store\.pcBox\.length\s*>\s*prevBoxLen/);
  assert.match(hudSrc, /openBoxSwap/);
  const runTurnSection = hudSrc.slice(hudSrc.indexOf('private async runBattleTurn('), hudSrc.indexOf('private endBattle('));
  const tailAfterForcedSwitch = runTurnSection.slice(runTurnSection.indexOf("res.status === 'forced-switch'"));
  assert.equal(
    tailAfterForcedSwitch.includes('this.commitSave()'),
    false,
    'Ongoing wild battle turns must not overwrite the pre-battle save'
  );
});
