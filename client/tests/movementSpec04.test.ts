import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

import { createPokeGridServer } from '../../server/index.ts';
import { hashToken } from '../../server/auth.ts';
import { JsonStore } from '../../server/store.ts';
import {
  GpsFilterPipeline,
  SpeedLockTracker,
  WakeLockController,
  getOutOfBoundsInfo,
  gridToLatLon,
  haversineDistanceM,
  latLonToGrid,
} from '../src/gps.ts';
import {
  findAStarPath,
  findNearestWalkable,
  getGpsArrivalAction,
} from '../src/core/overworld.ts';
import { SEM_OPEN_GROUND, type GpsMeta, type WorldData } from '../src/types.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '../..');

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeWorldWithGps(width = 200, height = 200): WorldData {
  const realWorld = JSON.parse(
    fs.readFileSync(path.join(ROOT, 'client', 'public', 'world.json'), 'utf8')
  ) as WorldData;
  const total = width * height;
  return {
    width,
    height,
    gps: realWorld.gps,
    playerStart: [100, 100],
    semanticIds: {},
    grid: new Array(total).fill(SEM_OPEN_GROUND),
    collision: new Array(total).fill(0),
    buildings: [],
    trees: [],
    fences: [],
    signs: [],
  };
}

function openWs(url: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    ws.once('open', () => resolve(ws));
    ws.once('error', reject);
  });
}

function nextWsJson(
  ws: WebSocket,
  predicate?: (msg: Record<string, unknown>) => boolean,
  timeoutMs = 3000
): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.off('message', onMsg);
      reject(new Error(`Timed out waiting for WS message after ${timeoutMs}ms`));
    }, timeoutMs);
    const onMsg = (data: WebSocket.RawData) => {
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(data.toString('utf8')) as Record<string, unknown>;
      } catch {
        return;
      }
      if (!predicate || predicate(parsed)) {
        clearTimeout(timer);
        ws.off('message', onMsg);
        resolve(parsed);
      }
    };
    ws.on('message', onMsg);
  });
}

function seedPlayer(
  store: JsonStore,
  playerId: string,
  token: string,
  mode: 'manual' | 'gps',
  row = 100,
  col = 100
): void {
  store.setPlayer({
    playerId,
    tokenHash: hashToken(token),
    name: playerId.toUpperCase().slice(0, 12),
    profile: {
      hasCompletedOnboarding: true,
      name: playerId.toUpperCase().slice(0, 12),
      title: 'EXPLORER',
      gender: 'boy',
      archetype: 'ace',
      hairId: 'spiky',
      headgearId: 'cap',
      ramps: {} as never,
      starterSpecies: 'charmander',
      trainerIdNo: '12345',
      createdAt: 1,
    },
    state: null,
    saveVersion: 0,
    badges: [],
    qualifiedAt: null,
    pos: { row, col, facing: 'down' },
    mode,
    cooldowns: {},
    tutorialStep: 0,
    lastSeen: Date.now(),
  });
}

/** Deterministic PRNG for reproducible standing noise test. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function offsetMeters(baseLat: number, baseLon: number, northM: number, eastM: number): { lat: number; lon: number } {
  const latRad = (baseLat * Math.PI) / 180;
  const dLat = northM / 111132.92;
  const dLon = eastM / (111412.84 * Math.cos(latRad));
  return { lat: baseLat + dLat, lon: baseLon + dLon };
}

test('GpsFilterPipeline drops >25m accuracy, averages last 3, ignores <4m moves, and rate-limits to 1/2s', () => {
  const baseLat = 37.7749;
  const baseLon = -122.4194;
  const filter = new GpsFilterPipeline({
    maxAccuracyM: 25,
    avgWindow: 3,
    minMoveM: 4,
    sendIntervalMs: 2000,
    speedLockKmh: 12,
    speedLockDurationMs: 15_000,
  });

  // Drop accuracy > 25m
  const bad = filter.ingest({ lat: baseLat, lon: baseLon, accuracy: 25.1, tsMs: 0 });
  assert.equal(bad.accepted, false);
  assert.equal(bad.reason, 'accuracy');
  assert.equal(bad.sendNow, false);

  // First accepted reading emits immediately
  const first = filter.ingest({ lat: baseLat, lon: baseLon, accuracy: 12, tsMs: 1000 });
  assert.equal(first.accepted, true);
  assert.equal(first.sendNow, true);
  assert.ok(Math.abs((first.lat ?? 0) - baseLat) < 1e-7);

  // Small move (<4m) ignored
  const tinyPos = offsetMeters(baseLat, baseLon, 2.5, 0);
  const tiny = filter.ingest({ lat: tinyPos.lat, lon: tinyPos.lon, accuracy: 10, tsMs: 3500 });
  assert.equal(tiny.accepted, false);
  assert.equal(tiny.reason, 'min_move');

  // Verify 3-reading average smooths a 12m spike down to ~4.8m
  const spikePos = offsetMeters(baseLat, baseLon, 12, 0);
  const spike = filter.ingest({ lat: spikePos.lat, lon: spikePos.lon, accuracy: 8, tsMs: 6000 });
  assert.equal(spike.accepted, true);
  assert.equal(spike.sendNow, true);
  const avgDist = haversineDistanceM(baseLat, baseLon, spike.lat!, spike.lon!);
  assert.ok(avgDist > 4 && avgDist < 6, `expected 3-reading avg ~4.8m, got ${avgDist}`);

  // Move >=4m within 2s window is rate-limited then flushed after 2s
  const farPos = offsetMeters(baseLat, baseLon, 30, 0);
  const tooSoon = filter.ingest({ lat: farPos.lat, lon: farPos.lon, accuracy: 8, tsMs: 7000 });
  assert.equal(tooSoon.accepted, false);
  assert.equal(tooSoon.reason, 'rate_limit');
  assert.equal(tooSoon.sendNow, false);

  const notYet = filter.flushPending(7500);
  assert.equal(notYet, null);
  const flushed = filter.flushPending(8000);
  assert.ok(flushed && flushed.accepted && flushed.sendNow);
});

test('Acceptance: 3 minutes of standing GPS noise moves avatar at most 2 tiles', () => {
  const world = makeWorldWithGps();
  const baseLat = world.gps.homeLat;
  const baseLon = world.gps.homeLon;
  const rng = mulberry32(42);
  const filter = new GpsFilterPipeline();

  let avatarPos: [number, number] | null = null;
  let maxTilesMoved = 0;

  // 180 seconds at 1 Hz (including occasional poor-accuracy outliers >25m)
  for (let sec = 0; sec < 180; sec++) {
    const isBadSpike = sec % 23 === 0;
    const accuracy = isBadSpike ? 40 : 6 + rng() * 14;
    const radiusM = isBadSpike ? 18 : rng() * 4.5;
    const angle = rng() * Math.PI * 2;
    const pt = offsetMeters(baseLat, baseLon, Math.sin(angle) * radiusM, Math.cos(angle) * radiusM);
    const res = filter.ingest({ lat: pt.lat, lon: pt.lon, accuracy, tsMs: sec * 1000 });
    if (res.sendNow && res.lat !== undefined && res.lon !== undefined) {
      const g = latLonToGrid(res.lat, res.lon, world.gps);
      const walkable = findNearestWalkable(g.row, g.col, world);
      if (!avatarPos) {
        avatarPos = walkable;
      } else {
        const distTiles = Math.hypot(walkable[0] - avatarPos[0], walkable[1] - avatarPos[1]);
        if (distTiles > maxTilesMoved) maxTilesMoved = distTiles;
      }
    }
  }

  assert.ok(avatarPos !== null, 'expected initial lock');
  assert.ok(maxTilesMoved <= 2, `standing noise moved avatar ${maxTilesMoved.toFixed(2)} tiles (> 2)`);
});

test('findAStarPath, getGpsArrivalAction (>15 jump vs <=15 walk), and unlimited findNearestWalkable', () => {
  const world = makeWorldWithGps(50, 50);
  // Wall blocking direct horizontal line at col 10 for rows 5..15
  for (let r = 5; r <= 15; r++) world.collision[r * 50 + 10] = 1;

  const path = findAStarPath(10, 8, 10, 12, world);
  assert.ok(path.length > 4, 'A* must detour around wall');
  // Shortest detour from (10,8) around rows 5..15 to (10,12): up 6 (to row 4), right 4, down 6 = 16 steps
  assert.equal(path.length, 16);

  const stay = getGpsArrivalAction(10, 8, 10, 8, world, 15);
  assert.equal(stay.kind, 'stay');

  const walk = getGpsArrivalAction(10, 8, 10, 12, world, 15);
  assert.equal(walk.kind, 'walk');
  assert.equal(walk.path.length, 16);

  const jump = getGpsArrivalAction(10, 8, 30, 8, world, 15);
  assert.equal(jump.kind, 'jump');
  assert.equal(jump.path.length, 0);
  assert.ok(jump.distTiles > 15);

  // Large blocked block (>12 radius) still snaps to nearest walkable tile (not playerStart)
  const bigWorld = makeWorldWithGps(60, 60);
  bigWorld.playerStart = [0, 0];
  for (let r = 10; r <= 42; r++) {
    for (let c = 10; c <= 42; c++) {
      bigWorld.collision[r * 60 + c] = 1;
    }
  }
  const snapped = findNearestWalkable(26, 26, bigWorld);
  assert.equal(bigWorld.collision[snapped[0] * 60 + snapped[1]], 0);
  assert.notDeepEqual(snapped, [0, 0]);
  assert.ok(Math.max(Math.abs(snapped[0] - 26), Math.abs(snapped[1] - 26)) >= 17);
});

test('SpeedLockTracker ignores single 60m jump, locks after >12 km/h for 15s, and clears when slow/still', () => {
  const baseLat = 37.7749;
  const baseLon = -122.4194;
  const tracker = new SpeedLockTracker(12, 15_000);

  // Initial point
  assert.equal(tracker.recordPosition(baseLat, baseLon, 0).locked, false);
  // Single 60m jump at t=2s must NOT trigger speed lock immediately
  const jumped = offsetMeters(baseLat, baseLon, 60, 0);
  const jumpRes = tracker.recordPosition(jumped.lat, jumped.lon, 2000);
  assert.equal(jumpRes.locked, false);
  assert.ok(jumpRes.speedKmh > 12);

  // Stopping resets speed lock tracking
  const still = tracker.recordStill();
  assert.equal(still.locked, false);

  // Sustained ~18 km/h (5 m/s -> 10m every 2s) for 18s triggers lock at >=15s elapsed
  let northM = 60;
  let lockedAtMs: number | null = null;
  for (let s = 4; s <= 24; s += 2) {
    northM += 10;
    const pt = offsetMeters(baseLat, baseLon, northM, 0);
    const r = tracker.recordPosition(pt.lat, pt.lon, s * 1000);
    if (r.locked && lockedAtMs === null) lockedAtMs = s * 1000;
  }
  assert.ok(lockedAtMs !== null, 'expected speed lock after >12 km/h for 15s');
  assert.ok(lockedAtMs! >= 19_000 && lockedAtMs! <= 22_000, `unexpected lock time ${lockedAtMs}ms`);

  // Dropping to walking speed (3.6 km/h = 2m per 2s) clears lock
  const slowPt = offsetMeters(baseLat, baseLon, northM + 2, 0);
  const cleared = tracker.recordPosition(slowPt.lat, slowPt.lon, 26_000);
  assert.equal(cleared.locked, false);
});

test('getOutOfBoundsInfo reports explicit direction left and return direction', () => {
  assert.equal(getOutOfBoundsInfo(50, 50, 200, 200).outOfBounds, false);
  const north = getOutOfBoundsInfo(-3, 50, 200, 200);
  assert.equal(north.outOfBounds, true);
  assert.equal(north.leftDirection, 'North');
  assert.equal(north.returnDirection, 'South');
  assert.match(north.message ?? '', /You left the play area/i);

  const southEast = getOutOfBoundsInfo(205, 210, 200, 200);
  assert.equal(southEast.outOfBounds, true);
  assert.equal(southEast.leftDirection, 'South-East');
  assert.equal(southEast.returnDirection, 'North-West');
  assert.match(southEast.message ?? '', /You left the play area/i);
});

test('WakeLockController requests, re-requests on visibilitychange, releases, and tolerates errors', async () => {
  let acquired = 0;
  let released = 0;
  let visible = true;
  const ctrl = new WakeLockController(
    async () => {
      acquired += 1;
      return {
        release: async () => {
          released += 1;
        },
      };
    },
    () => visible
  );

  await ctrl.setNeeded(true);
  assert.equal(acquired, 1);
  assert.equal(ctrl.isActive(), true);

  // Browser dropped wake lock when backgrounded; returning to visible re-requests it
  visible = false;
  await ctrl.handleVisibilityChange(false);
  ctrl.markReleased();
  visible = true;
  await ctrl.handleVisibilityChange(true);
  assert.equal(acquired, 2);

  await ctrl.setNeeded(false);
  assert.equal(released, 1);
  assert.equal(ctrl.isActive(), false);

  // Unsupported or rejecting Wake Lock does not throw
  const failing = new WakeLockController(async () => {
    throw new Error('NotAllowedError');
  });
  await failing.setNeeded(true);
  assert.equal(failing.isActive(), false);
});

test('Server: gps mode rejects step, accepts 60m jump (no 3-tile limit), reports OOB, pauses gyms on speed lock, expires manual mode, and serves same world.json', async () => {
  const dir = makeTempDir('pg-move-');
  const world = makeWorldWithGps(200, 200);
  const gps: GpsMeta = world.gps;
  let fakeNow = 1_700_000_000_000;

  const instance = createPokeGridServer({
    storePath: path.join(dir, 'store.json'),
    backupDir: path.join(dir, 'backups'),
    world,
    now: () => fakeNow,
    playersBroadcastIntervalMs: 500,
    pvpTickIntervalMs: 50,
  });
  await new Promise<void>((res) => instance.server.listen(0, '127.0.0.1', res));
  const port = (instance.server.address() as net.AddressInfo).port;

  let ws: WebSocket | null = null;
  try {
    // Server serves the exact frozen world.json it loaded
    const wRes = await fetch(`http://127.0.0.1:${port}/world.json`);
    assert.equal(wRes.status, 200);
    const servedWorld = (await wRes.json()) as WorldData;
    assert.equal(servedWorld.width, world.width);
    assert.equal(servedWorld.height, world.height);
    assert.deepEqual(servedWorld.gps, world.gps);

    seedPlayer(instance.store, 'gps-p1', 'tok-gps-p1-1234567890', 'gps', 100, 100);
    ws = await openWs(`ws://127.0.0.1:${port}/ws`);
    const authOkP = nextWsJson(ws, (m) => m.type === 'auth_ok');
    ws.send(JSON.stringify({ type: 'auth', playerId: 'gps-p1', token: 'tok-gps-p1-1234567890' }));
    const authOk = await authOkP;
    assert.equal((authOk.record as { mode: string }).mode, 'gps');

    // Step message MUST be rejected in gps mode and position stays at (100, 100)
    const stepErrP = nextWsJson(ws, (m) => m.type === 'error' && m.code === 'invalid_mode');
    ws.send(JSON.stringify({ type: 'step', row: 100, col: 101, facing: 'right' }));
    await stepErrP;
    assert.deepEqual(instance.store.getPlayer('gps-p1')?.pos, { row: 100, col: 100, facing: 'down' });

    // Low accuracy (>25m) rejected
    const accErrP = nextWsJson(ws, (m) => m.type === 'error' && m.code === 'gps_low_accuracy');
    const originLL = gridToLatLon(100, 100, gps);
    ws.send(JSON.stringify({ type: 'position', lat: originLL.lat, lon: originLL.lon, accuracy: 30 }));
    await accErrP;

    // Acceptance: 60m jump (20 tiles!) is accepted, converted with latLonToGrid + findNearestWalkable, stored, NOT snapped back!
    const startLL = gridToLatLon(100, 100, gps);
    const pStartP = nextWsJson(ws, (m) => m.type === 'position_update');
    ws.send(JSON.stringify({ type: 'position', lat: startLL.lat, lon: startLL.lon, accuracy: 8 }));
    const pStart = await pStartP;
    assert.equal(pStart.row, 100);
    assert.equal(pStart.col, 100);

    fakeNow += 2000;
    const jumpLL = gridToLatLon(120, 100, gps);
    const expectedGrid = latLonToGrid(jumpLL.lat, jumpLL.lon, gps);
    const expectedWalkable = findNearestWalkable(expectedGrid.row, expectedGrid.col, world);
    const pJumpP = nextWsJson(ws, (m) => m.type === 'position_update');
    ws.send(JSON.stringify({ type: 'position', lat: jumpLL.lat, lon: jumpLL.lon, accuracy: 8 }));
    const pJump = await pJumpP;
    assert.equal(pJump.row, expectedWalkable[0]);
    assert.equal(pJump.col, expectedWalkable[1]);
    assert.ok(Math.hypot(Number(pJump.row) - 100, Number(pJump.col) - 100) >= 18, '60m jump must stay at new spot');
    assert.equal(instance.store.getPlayer('gps-p1')?.pos.row, expectedWalkable[0]);
    assert.equal(pJump.speedLocked, false, 'single 60m jump must not trigger speed lock');

    // Out-of-bounds warning reports direction explicitly
    fakeNow += 2000;
    const oobLL = gridToLatLon(100, -10, gps);
    const pOobP = nextWsJson(ws, (m) => m.type === 'position_update');
    ws.send(JSON.stringify({ type: 'position', lat: oobLL.lat, lon: oobLL.lon, accuracy: 8 }));
    const pOob = await pOobP;
    assert.equal(pOob.outOfBounds, true);
    assert.equal(pOob.outOfBoundsDirection, 'North');
    assert.equal(pOob.returnDirection, 'South');

    // Sustained >12 km/h for >=15s triggers server speed lock and denies gym_enter
    let colPos = 100;
    let lastSpeedMsg: Record<string, unknown> = {};
    for (let i = 0; i < 10; i++) {
      fakeNow += 2000;
      colPos += 4; // 12m per 2s = 21.6 km/h (>12 km/h)
      const pt = gridToLatLon(colPos, 100, gps);
      const nextP = nextWsJson(ws, (m) => m.type === 'position_update');
      ws.send(JSON.stringify({ type: 'position', lat: pt.lat, lon: pt.lon, accuracy: 8 }));
      lastSpeedMsg = await nextP;
    }
    assert.equal(lastSpeedMsg.speedLocked, true);

    const gymDenyP = nextWsJson(ws, (m) => m.type === 'gym_denied');
    ws.send(JSON.stringify({ type: 'gym_enter', code: 'K7QMPD' }));
    const gymDeny = await gymDenyP;
    assert.match(String(gymDeny.reason), /slow down/i);

    // Organiser grants temporary manual mode with 5s expiry; step works, then expiry flips back to gps
    const prevAdm = process.env.ADMIN_TOKEN;
    process.env.ADMIN_TOKEN = 'step8-test-admin';
    try {
      const unauthRes = await fetch(`http://127.0.0.1:${port}/api/admin/player/mode`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ playerId: 'gps-p1', mode: 'manual', durationSec: 5 }),
      });
      assert.equal(unauthRes.status, 401);

      const modeGrantP = nextWsJson(ws, (m) => m.type === 'mode_update' && m.mode === 'manual');
      const grantRes = await fetch(`http://127.0.0.1:${port}/api/admin/player/mode`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer step8-test-admin' },
        body: JSON.stringify({ playerId: 'gps-p1', mode: 'manual', durationSec: 5 }),
      });
      assert.equal(grantRes.status, 200);
      await modeGrantP;
    } finally {
      if (prevAdm === undefined) delete process.env.ADMIN_TOKEN;
      else process.env.ADMIN_TOKEN = prevAdm;
    }

    ws.send(JSON.stringify({ type: 'step', row: 101, col: 101, facing: 'right' }));
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(instance.store.getPlayer('gps-p1')?.pos.row, 101);

    const modeExpireP = nextWsJson(ws, (m) => m.type === 'mode_update' && m.mode === 'gps');
    fakeNow += 6000;
    await modeExpireP;
    assert.equal(instance.store.getPlayer('gps-p1')?.mode, 'gps');
  } finally {
    ws?.close();
    await instance.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Client source removes hardcoded IP, player build removes admin draft override, enforces <=4 tiles/s, and wires GPS/WakeLock/Pocket/Permission help', () => {
  const mainSrc = fs.readFileSync(path.join(ROOT, 'client', 'src', 'main.ts'), 'utf8');
  assert.equal(mainSrc.includes('10.134.222.247'), false, 'hardcoded IP must be removed');
  assert.match(mainSrc, /Open the event link/);
  assert.equal(mainSrc.includes('loadCachedDraft'), false, 'player build must not load admin draft');
  assert.match(mainSrc, /You left the play area/);
  assert.match(mainSrc, /pg-oob-banner/);
  assert.match(mainSrc, /Slow down/);
  assert.match(mainSrc, /Android Chrome/);
  assert.match(mainSrc, /iOS Safari/);
  assert.match(mainSrc, /Find an organiser/);
  assert.match(mainSrc, /pocket/i);
  assert.match(mainSrc, /visibilitychange/);
  assert.match(mainSrc, /wakeLock/i);
  assert.match(mainSrc, /sendPosition/);
  assert.match(mainSrc, /movementMode\s*===\s*'gps'/);
  assert.match(mainSrc, /gpsFilter\.configure/);
  assert.match(mainSrc, /clientSpeedTracker\.configure/);
  assert.match(mainSrc, /gpsPendingAccuracy/);

  const playerSrc = fs.readFileSync(path.join(ROOT, 'client', 'src', 'player.ts'), 'utf8');
  const speedMatch = playerSrc.match(/tilesPerSec\s*=\s*([0-9.]+)/);
  assert.ok(speedMatch, 'expected tilesPerSec in player.ts');
  assert.ok(Number(speedMatch[1]) <= 4.0, `player speed ${speedMatch[1]} must be <= 4.0 tiles/s`);
});
