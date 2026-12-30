import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

import { createPokeGridServer } from '../../server/index.ts';
import { JsonStore } from '../../server/store.ts';
import { JoinRateLimiter, hashToken } from '../../server/auth.ts';
import { buildMoveLegalityIndex, validateSaveState } from '../../server/validate.ts';
import { CODE_ALPHABET, generateEventCodes } from '../../server/scripts/makeCodes.ts';
import type { EventConfig } from '../../shared/protocol.ts';
import { createMon } from '../src/core/monster.ts';
import { createMemoryStorage } from '../src/storage/browserStorage.ts';
import { createDefaultProfile } from '../src/trainerProfile.ts';
import { GameStore } from '../src/core/gameStore.ts';
import { createInitialGameState, type GameState } from '../src/core/gameState.ts';
import {
  AUTH_STORAGE_KEY,
  detectInAppBrowser,
  loadAuth,
  saveAuth,
  clearAuth,
} from '../src/net/mpClient.ts';
import { SaveSyncController, SAVE_STORAGE_KEY, loadLocalSave } from '../src/net/saveSync.ts';
import { db, seeded } from './helpers.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '../..');

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeTestConfig(overrides: Partial<EventConfig> = {}): EventConfig {
  return {
    badgesRequired: 4,
    qualificationCutoff: '2027-01-01T14:40:00+05:30',
    levelCaps: [12, 18, 24, 30, 35],
    xpMultiplier: 3,
    benchXpShare: 0.5,
    starterLevel: 8,
    startBalls: 15,
    startPotions: 5,
    gymLossCooldownSec: 300,
    gpsMaxAccuracyM: 25,
    gpsMinMoveM: 4,
    speedLockKmh: 12,
    leagueLevel: 30,
    leagueTeamSize: 3,
    turnSec: 30,
    reconnectSec: 60,
    matchLimitSec: 480,
    gyms: [],
    joinRateLimitPerIp: 5,
    joinRateLimitPerCode: 5,
    joinRateLimitWindowMs: 60_000,
    maxBoxSize: 60,
    maxNewCreaturesPerSave: 1,
    ...overrides,
  };
}

function makeValidState(name = 'ASH', seed = 1): GameState {
  const profile = createDefaultProfile({ hasCompletedOnboarding: true });
  profile.name = name;
  profile.trainerIdNo = '12345';
  profile.createdAt = 100;
  const gs = new GameStore(profile, db, seeded(seed)).state;
  // Clear master_ball so baseline valid state passes Step 2 validation (D8 default bag fix is Step 3)
  gs.bag.capsules.master_ball = 0;
  gs.battle = null;
  return gs;
}

function httpRequest(
  port: number,
  method: string,
  urlPath: string,
  body?: unknown,
  headers: Record<string, string> = {}
): Promise<{ status: number; body: string; json: () => Record<string, unknown>; headers: http.IncomingHttpHeaders }> {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: urlPath,
        method,
        headers: {
          ...(payload !== undefined ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
          ...headers,
        },
      },
      (res) => {
        let raw = '';
        res.on('data', (chunk) => {
          raw += chunk;
        });
        res.on('end', () => {
          resolve({
            status: res.statusCode ?? 0,
            body: raw,
            json: () => JSON.parse(raw) as Record<string, unknown>,
            headers: res.headers,
          });
        });
      }
    );
    req.on('error', reject);
    if (payload !== undefined) req.write(payload);
    req.end();
  });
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

test('makeCodes generates unique 6-char codes avoiding 0/O/1/I', () => {
  const codes = generateEventCodes(200);
  assert.equal(codes.length, 200);
  assert.equal(new Set(codes).size, 200);
  for (const c of codes) {
    assert.equal(c.length, 6);
    assert.equal(/[0O1I]/.test(c), false, `Forbidden character in code: ${c}`);
    for (const ch of c) {
      assert.ok(CODE_ALPHABET.includes(ch), `Unexpected char ${ch} in ${c}`);
    }
  }
  const more = generateEventCodes(50, new Set(codes));
  assert.equal(more.length, 50);
  for (const c of more) {
    assert.equal(codes.includes(c), false);
  }
});

test('POST /api/join issues hashed 32-byte tokens, supports dead-phone recovery, and enforces rate limits', async () => {
  const dir = makeTempDir('pg-join-');
  const storePath = path.join(dir, 'store.json');
  const instance = createPokeGridServer({
    storePath,
    backupDir: path.join(dir, 'backups'),
    config: makeTestConfig({ joinRateLimitPerIp: 5, joinRateLimitPerCode: 5, joinRateLimitWindowMs: 60_000 }),
    db,
  });
  const [codeA, codeB] = generateEventCodes(2);
  instance.store.registerEventCodes([codeA, codeB]);
  instance.store.saveNow();

  await new Promise<void>((res) => instance.server.listen(0, '127.0.0.1', res));
  const port = (instance.server.address() as net.AddressInfo).port;

  let wsOld: WebSocket | null = null;
  let wsNew: WebSocket | null = null;
  try {
    // 1. Invalid code rejected
    const bad = await httpRequest(port, 'POST', '/api/join', { eventCode: 'ZZZZZZ', name: 'MALLORY' });
    assert.equal(bad.status, 403);
    assert.equal(bad.json().ok, false);

    // 2. Valid join issues 32-byte random hex token; raw token NOT persisted on disk
    const join1 = await httpRequest(port, 'POST', '/api/join', { eventCode: codeA.toLowerCase(), name: 'ASH' });
    assert.equal(join1.status, 200);
    const j1 = join1.json() as { ok: boolean; playerId: string; token: string; name: string };
    assert.equal(j1.ok, true);
    assert.equal(j1.name, 'ASH');
    assert.match(j1.token, /^[0-9a-f]{64}$/);

    const rawStore = fs.readFileSync(storePath, 'utf8');
    assert.equal(rawStore.includes(j1.token), false, 'Raw token must never be stored on disk');
    assert.equal(rawStore.includes(hashToken(j1.token)), true, 'Token hash must be stored on disk');

    // Old device connects and authenticates; neither tokenHash nor eventCode is leaked
    wsOld = await openWs(`ws://127.0.0.1:${port}/ws`);
    const authOk1P = nextWsJson(wsOld, (m) => m.type === 'auth_ok');
    wsOld.send(JSON.stringify({ type: 'auth', playerId: j1.playerId, token: j1.token }));
    const authOk1 = await authOk1P;
    const rec1 = authOk1.record as Record<string, unknown>;
    assert.equal('tokenHash' in rec1, false);
    assert.equal('eventCode' in rec1, false);

    // 3. Dead-phone recovery with same code returns same playerId, NEW token, and disconnects old WS
    const oldClosed = new Promise<number>((resolve) => {
      wsOld!.once('close', (code) => resolve(code));
    });
    const join2 = await httpRequest(port, 'POST', '/api/join', { eventCode: codeA, name: 'ASH' });
    assert.equal(join2.status, 200);
    const j2 = join2.json() as { ok: boolean; playerId: string; token: string; recovered: boolean };
    assert.equal(j2.ok, true);
    assert.equal(j2.playerId, j1.playerId);
    assert.notEqual(j2.token, j1.token);
    assert.equal(j2.recovered, true);

    const closeCode = await oldClosed;
    assert.equal(closeCode, 4001);

    // Old token is now rejected; new token works
    const wsStale = await openWs(`ws://127.0.0.1:${port}/ws`);
    const staleErrP = nextWsJson(wsStale, (m) => m.type === 'error');
    wsStale.send(JSON.stringify({ type: 'auth', playerId: j1.playerId, token: j1.token }));
    const staleErr = await staleErrP;
    assert.equal(staleErr.code, 'auth_failed');
    wsStale.close();

    wsNew = await openWs(`ws://127.0.0.1:${port}/ws`);
    const authOk2P = nextWsJson(wsNew, (m) => m.type === 'auth_ok');
    wsNew.send(JSON.stringify({ type: 'auth', playerId: j2.playerId, token: j2.token }));
    const authOk2 = await authOk2P;
    assert.equal((authOk2.record as { playerId: string }).playerId, j1.playerId);

    // 4. Unregistered playerId cannot authenticate over WS
    const wsUnreg = await openWs(`ws://127.0.0.1:${port}/ws`);
    const unregErrP = nextWsJson(wsUnreg, (m) => m.type === 'error');
    wsUnreg.send(JSON.stringify({ type: 'auth', playerId: 'never-joined', token: 'a'.repeat(64) }));
    assert.equal((await unregErrP).code, 'auth_failed');
    wsUnreg.close();

    // 5. Rate limit per IP (attempts so far from 127.0.0.1: bad, join1, join2 = 3; 4th & 5th allowed, 6th -> 429)
    const r4 = await httpRequest(port, 'POST', '/api/join', { eventCode: codeB, name: 'MISTY' });
    assert.equal(r4.status, 200);
    const r5 = await httpRequest(port, 'POST', '/api/join', { eventCode: 'XXXXXX', name: 'BROCK' });
    assert.equal(r5.status, 403);
    const r6 = await httpRequest(port, 'POST', '/api/join', { eventCode: 'YYYYYY', name: 'GARY' });
    assert.equal(r6.status, 429);
    assert.equal(r6.json().error, 'rate_limited');
  } finally {
    wsOld?.close();
    wsNew?.close();
    await instance.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('JoinRateLimiter limits per code even when requests arrive from different IPs', () => {
  let now = 1_000_000;
  const limiter = new JoinRateLimiter({ perIp: 100, perCode: 5, windowMs: 60_000, now: () => now });
  for (let i = 0; i < 5; i++) {
    assert.equal(limiter.check(`10.0.0.${i}`, 'ABC234').ok, true);
  }
  const blocked = limiter.check('10.0.0.99', 'ABC234');
  assert.equal(blocked.ok, false);
  if (!blocked.ok) assert.equal(blocked.scope, 'code');
  // Another code from a new IP still passes
  assert.equal(limiter.check('10.0.0.100', 'DEF567').ok, true);
  // After window elapses, allowed again
  now += 60_001;
  assert.equal(limiter.check('10.0.0.99', 'ABC234').ok, true);
});

test('detectInAppBrowser flags camera/chat webviews and spares Chrome and Safari', () => {
  assert.ok(detectInAppBrowser('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Instagram 301.0.0.0'));
  assert.ok(detectInAppBrowser('Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 Chrome/116.0.0.0 Mobile Safari/537.36 [FBAN/FBIOS;FBAV/430.0.0.0]'));
  assert.ok(detectInAppBrowser('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 WhatsApp/2.23'));
  assert.ok(detectInAppBrowser('Mozilla/5.0 (Linux; Android 13; SM-G991B Build/TP1A; wv) AppleWebKit/537.36 Version/4.0 Chrome/116.0.0.0 Mobile Safari/537.36'));
  assert.ok(detectInAppBrowser('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148'));
  assert.ok(detectInAppBrowser('Mozilla/5.0 (Linux; Android 13) MicroMessenger/8.0.40'));

  assert.equal(detectInAppBrowser('Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36'), null);
  assert.equal(detectInAppBrowser('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'), null);
  assert.equal(detectInAppBrowser('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'), null);
});

test('auth storage uses pokegrid-auth key', () => {
  const storage = createMemoryStorage();
  assert.equal(AUTH_STORAGE_KEY, 'pokegrid-auth');
  assert.equal(loadAuth(storage), null);
  saveAuth({ playerId: 'p-1', token: 'tok-abc' }, storage);
  assert.deepEqual(loadAuth(storage), { playerId: 'p-1', token: 'tok-abc' });
  assert.equal(storage.getItem('pokegrid-auth'), JSON.stringify({ playerId: 'p-1', token: 'tok-abc' }));
  clearAuth(storage);
  assert.equal(loadAuth(storage), null);
});

test('validateSaveState enforces schema, box limit, species, level cap, legal moves, +1 creature, no master_ball, and strips badges/qualifiedAt', () => {
  const config = makeTestConfig();
  const legalMoves = buildMoveLegalityIndex(db);
  const base = makeValidState('ASH', 1);

  // Baseline valid save with forged 8 badges + injected qualifiedAt -> accepted, badges overwritten, qualifiedAt stripped
  const forgedBadges = structuredClone(base) as GameState & { qualifiedAt?: number };
  forgedBadges.badges = forgedBadges.badges.map((b) => ({ ...b, earned: true }));
  forgedBadges.qualifiedAt = 999999;
  const okBadges = validateSaveState(forgedBadges, null, [], config, db, legalMoves);
  assert.equal(okBadges.ok, true);
  if (okBadges.ok) {
    assert.equal(okBadges.sanitizedState.badges.every((b) => b.earned === false), true);
    assert.equal('qualifiedAt' in (okBadges.sanitizedState as unknown as Record<string, unknown>), false);
  }

  // Record with 'flame' badge keeps only 'flame' earned
  const okOneBadge = validateSaveState(forgedBadges, base, [{ gymId: 'flame', at: 500 }], config, db, legalMoves);
  assert.equal(okOneBadge.ok, true);
  if (okOneBadge.ok) {
    assert.equal(okOneBadge.sanitizedState.badges.find((b) => b.id === 'flame')?.earned, true);
    assert.equal(okOneBadge.sanitizedState.badges.filter((b) => b.earned).length, 1);
  }

  // Forged level 100 rejected (cap is 12 with 0 badges)
  const lvl100 = structuredClone(base);
  lvl100.party[0].level = 100;
  const badLvl = validateSaveState(lvl100, base, [], config, db, legalMoves);
  assert.equal(badLvl.ok, false);
  if (!badLvl.ok) assert.equal(badLvl.reason, 'level_above_cap');

  // Same over-cap level unchanged from previous save is allowed
  const prevWithHigh = structuredClone(base);
  prevWithHigh.party[0].level = 20;
  const sameHigh = structuredClone(prevWithHigh);
  assert.equal(validateSaveState(sameHigh, prevWithHigh, [], config, db, legalMoves).ok, true);

  // Forged master_ball rejected
  const withMaster = structuredClone(base);
  withMaster.bag.capsules.master_ball = 1;
  const badBall = validateSaveState(withMaster, base, [], config, db, legalMoves);
  assert.equal(badBall.ok, false);
  if (!badBall.ok) assert.equal(badBall.reason, 'master_ball_not_allowed');

  // Unknown species rejected
  const badSpecies = structuredClone(base);
  badSpecies.party[0].species = 'missingno_999';
  const spRes = validateSaveState(badSpecies, base, [], config, db, legalMoves);
  assert.equal(spRes.ok, false);
  if (!spRes.ok) assert.equal(spRes.reason, 'unknown_species');

  // Box > 60 rejected
  const bigBox = structuredClone(base);
  bigBox.pcBox = Array.from({ length: 61 }, () => structuredClone(base.party[0]));
  const boxRes = validateSaveState(bigBox, null, [], config, db, legalMoves);
  assert.equal(boxRes.ok, false);
  if (!boxRes.ok) assert.equal(boxRes.reason, 'box_too_large');

  // Illegal move for species rejected (charmander cannot learn psychic #94 in FireRed)
  const illegalMove = structuredClone(base);
  illegalMove.party[0].moves[0] = { ...illegalMove.party[0].moves[0], moveId: 94, name: 'PSYCHIC' };
  const mvRes = validateSaveState(illegalMove, base, [], config, db, legalMoves);
  assert.equal(mvRes.ok, false);
  if (!mvRes.ok) assert.equal(mvRes.reason, 'illegal_move');

  // More than 1 new creature in a single save rejected
  const twoNew = structuredClone(base);
  twoNew.party.push(createMon(db, 'pidgey', 4, undefined, seeded(9)));
  twoNew.party.push(createMon(db, 'rattata', 4, undefined, seeded(10)));
  const newRes = validateSaveState(twoNew, base, [], config, db, legalMoves);
  assert.equal(newRes.ok, false);
  if (!newRes.ok) assert.equal(newRes.reason, 'too_many_new_creatures');

  // Adding exactly 1 new creature is allowed
  const oneNew = structuredClone(base);
  oneNew.party.push(createMon(db, 'pidgey', 4, undefined, seeded(9)));
  assert.equal(validateSaveState(oneNew, base, [], config, db, legalMoves).ok, true);

  // Evolved species can retain pre-evolution moves (charizard keeps charmander's scratch/ember/growl)
  const charizard = createMon(db, 'charizard', 36, undefined, seeded(3));
  charizard.moves = [structuredClone(base.party[0].moves[0])];
  assert.ok(legalMoves.get('charizard')?.has(base.party[0].moves[0].moveId));
  const evoPrev = structuredClone(base);
  evoPrev.party[0] = structuredClone(charizard);
  evoPrev.party[0].level = 36;
  assert.equal(validateSaveState(evoPrev, evoPrev, [], config, db, legalMoves).ok, true);
});

test('SaveSyncController commits locally before sending, handles auth_ok, save_ok, save_conflict, and queues hydrate during battle', () => {
  const storage = createMemoryStorage();
  const sent: Array<{ version: number; state: GameState }> = [];
  const hydrated: Array<{ version: number; state: GameState; message?: string }> = [];
  const order: string[] = [];

  const sync = new SaveSyncController({
    storage,
    sendSync: (version, state) => {
      order.push('send');
      const storedNow = JSON.parse(storage.getItem(SAVE_STORAGE_KEY) || '{}') as { dirty?: boolean; version?: number };
      assert.equal(storedNow.dirty, true, 'localStorage must be written dirty:true BEFORE sendSync');
      assert.equal(storedNow.version, version);
      sent.push({ version, state });
    },
    onHydrate: (state, version, message) => {
      hydrated.push({ version, state, message });
    },
  });

  const s1 = makeValidState('ASH', 1);
  // commitSave writes localStorage BEFORE sending
  sync.commit(s1);
  assert.deepEqual(order, ['send']);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].version, 1);
  assert.equal(sync.isDirty(), true);

  // save_ok clears dirty
  sync.onSaveOk(1);
  assert.equal(sync.isDirty(), false);
  const persistedAfterOk = JSON.parse(storage.getItem(SAVE_STORAGE_KEY) || '{}') as { dirty: boolean; version: number };
  assert.equal(persistedAfterOk.dirty, false);
  assert.equal(persistedAfterOk.version, 1);

  // Catch offline -> reload -> auth_ok with older server version uploads local
  const s2 = structuredClone(s1);
  s2.party.push(createMon(db, 'pidgey', 4, undefined, seeded(4)));
  const offlineSync = new SaveSyncController({
    storage,
    sendSync: () => {
      // Simulate offline drop
    },
    onHydrate: () => {},
  });
  offlineSync.commit(s2);
  assert.equal(offlineSync.isDirty(), true);
  assert.equal(offlineSync.getVersion(), 2);

  // Reload page into a fresh SaveSyncController backed by the same storage
  const uploadedAfterReload: Array<{ version: number; state: GameState }> = [];
  const reloadedSync = new SaveSyncController({
    storage,
    sendSync: (v, st) => uploadedAfterReload.push({ version: v, state: st }),
    onHydrate: (st, v, msg) => hydrated.push({ version: v, state: st, message: msg }),
  });
  const takeServer = reloadedSync.onAuthOk(1, s1);
  assert.equal(takeServer, false);
  assert.equal(uploadedAfterReload.length, 1);
  assert.equal(uploadedAfterReload[0].version, 2);
  assert.equal(uploadedAfterReload[0].state.party.length, 2);
  reloadedSync.onSaveOk(2);
  assert.equal(reloadedSync.isDirty(), false);

  // save_conflict when local is dirty AND based on server's current version -> resend local!
  const s3 = structuredClone(s2);
  s3.stepsWalked = 15;
  reloadedSync.commit(s3);
  uploadedAfterReload.length = 0;
  reloadedSync.onSaveConflict(2, s2);
  assert.equal(uploadedAfterReload.length, 1);
  assert.equal(uploadedAfterReload[0].version, 3);
  assert.equal(uploadedAfterReload[0].state.stepsWalked, 15);
  assert.equal(hydrated.length, 0);

  // save_conflict when server is ahead of local baseVersion -> server copy wins (queued during battle)
  const sServerAhead = structuredClone(s2);
  sServerAhead.stepsWalked = 999;
  reloadedSync.setInBattle(true);
  reloadedSync.onSaveConflict(5, sServerAhead);
  assert.equal(hydrated.length, 0, 'Must NOT hydrate during battle');
  reloadedSync.setInBattle(false);
  assert.equal(hydrated.length, 1, 'Queued hydrate must flush when battle ends');
  assert.equal(hydrated[0].state.stepsWalked, 999);
  assert.equal(reloadedSync.isDirty(), false);
  assert.equal(reloadedSync.getVersion(), 5);

  // auth_ok when local is clean and server is newer -> take server
  const sServer6 = structuredClone(sServerAhead);
  sServer6.stepsWalked = 1234;
  const took6 = reloadedSync.onAuthOk(6, sServer6);
  assert.equal(took6, true);
  assert.equal(hydrated.length, 2);
  assert.equal(hydrated[1].state.stepsWalked, 1234);
});

test('E2E: catch/sync, offline catch/reload/reconnect, forged save logging, and cross-player isolation', async () => {
  const dir = makeTempDir('pg-e2e-');
  const instance = createPokeGridServer({
    storePath: path.join(dir, 'store.json'),
    backupDir: path.join(dir, 'backups'),
    config: makeTestConfig({ joinRateLimitPerIp: 20 }),
    db,
  });
  const [codeA, codeB] = generateEventCodes(2);
  instance.store.registerEventCodes([codeA, codeB]);
  instance.store.saveNow();

  await new Promise<void>((res) => instance.server.listen(0, '127.0.0.1', res));
  const port = (instance.server.address() as net.AddressInfo).port;

  let wsA: WebSocket | null = null;
  let wsB: WebSocket | null = null;
  try {
    const jA = (await httpRequest(port, 'POST', '/api/join', { eventCode: codeA, name: 'ALICE' })).json() as { playerId: string; token: string };
    const jB = (await httpRequest(port, 'POST', '/api/join', { eventCode: codeB, name: 'BOB' })).json() as { playerId: string; token: string };

    wsA = await openWs(`ws://127.0.0.1:${port}/ws`);
    wsB = await openWs(`ws://127.0.0.1:${port}/ws`);

    const aAuthP = nextWsJson(wsA, (m) => m.type === 'auth_ok');
    const bAuthP = nextWsJson(wsB, (m) => m.type === 'auth_ok');
    wsA.send(JSON.stringify({ type: 'auth', playerId: jA.playerId, token: jA.token }));
    wsB.send(JSON.stringify({ type: 'auth', playerId: jB.playerId, token: jB.token }));
    await Promise.all([aAuthP, bAuthP]);

    const stateA = makeValidState('ALICE', 1);
    const stateB = makeValidState('BOB', 2);

    // Sync initial states
    const aOk1 = nextWsJson(wsA, (m) => m.type === 'save_ok');
    const bOk1 = nextWsJson(wsB, (m) => m.type === 'save_ok');
    wsA.send(JSON.stringify({ type: 'sync_state', version: 1, state: stateA }));
    wsB.send(JSON.stringify({ type: 'sync_state', version: 1, state: stateB }));
    assert.equal((await aOk1).version, 1);
    assert.equal((await bOk1).version, 1);

    // Forged save by A with master_ball & level 100 is rejected and logged on organiser endpoint, without banning A
    const forged = structuredClone(stateA);
    forged.bag.capsules.master_ball = 1;
    const rejP = nextWsJson(wsA, (m) => m.type === 'error' && m.code === 'save_rejected');
    wsA.send(JSON.stringify({ type: 'sync_state', version: 2, state: forged }));
    await rejP;

    const forgedLvl = structuredClone(stateA);
    forgedLvl.party[0].level = 100;
    const rejLvlP = nextWsJson(wsA, (m) => m.type === 'error' && m.code === 'save_rejected');
    wsA.send(JSON.stringify({ type: 'sync_state', version: 2, state: forgedLvl }));
    await rejLvlP;

    const prevAdminToken = process.env.ADMIN_TOKEN;
    process.env.ADMIN_TOKEN = 'save-identity-admin-test';
    try {
      const unauthAdminRes = await httpRequest(port, 'GET', '/api/admin/rejected-saves');
      assert.equal(unauthAdminRes.status, 401);
      const adminRes = await httpRequest(port, 'GET', '/api/admin/rejected-saves', undefined, {
        Authorization: 'Bearer save-identity-admin-test',
      });
      assert.equal(adminRes.status, 200);
      const rejList = (adminRes.json().rejectedSaves as Array<{ playerId: string; reason: string }>);
      assert.ok(rejList.some((r) => r.playerId === jA.playerId && r.reason === 'master_ball_not_allowed'));
      assert.ok(rejList.some((r) => r.playerId === jA.playerId && r.reason === 'level_above_cap'));
    } finally {
      if (prevAdminToken === undefined) delete process.env.ADMIN_TOKEN;
      else process.env.ADMIN_TOKEN = prevAdminToken;
    }

    // Forged save by A with 8 badges strips badges server-side
    const forgedBadges = structuredClone(stateA);
    forgedBadges.badges = forgedBadges.badges.map((b) => ({ ...b, earned: true }));
    const aOk2 = nextWsJson(wsA, (m) => m.type === 'save_ok');
    wsA.send(JSON.stringify({ type: 'sync_state', version: 2, state: forgedBadges }));
    assert.equal((await aOk2).version, 2);
    assert.equal(instance.store.getPlayer(jA.playerId)?.badges.length, 0);
    assert.equal(instance.store.getPlayer(jA.playerId)?.state?.badges.some((b) => b.earned), false);

    // Player A cannot modify Player B with any spoofed playerId field
    const spoofState = structuredClone(stateA);
    spoofState.stepsWalked = 7777;
    const aOk3 = nextWsJson(wsA, (m) => m.type === 'save_ok');
    wsA.send(JSON.stringify({ type: 'sync_state', playerId: jB.playerId, version: 3, state: spoofState }));
    assert.equal((await aOk3).version, 3);
    assert.equal(instance.store.getPlayer(jB.playerId)?.state?.stepsWalked, 0);
    assert.equal(instance.store.getPlayer(jA.playerId)?.state?.stepsWalked, 7777);

    // Stale version gets save_conflict
    const conflictP = nextWsJson(wsA, (m) => m.type === 'save_conflict');
    wsA.send(JSON.stringify({ type: 'sync_state', version: 2, state: stateA }));
    const conflict = await conflictP;
    assert.equal(conflict.version, 3);

    // Catch creature, simulate reload by reconnecting WS -> creature present
    const caughtA = structuredClone(spoofState);
    caughtA.party.push(createMon(db, 'pidgey', 4, undefined, seeded(42)));
    const aOk4 = nextWsJson(wsA, (m) => m.type === 'save_ok');
    wsA.send(JSON.stringify({ type: 'sync_state', version: 4, state: caughtA }));
    assert.equal((await aOk4).version, 4);
    wsA.close();

    wsA = await openWs(`ws://127.0.0.1:${port}/ws`);
    const reAuthP = nextWsJson(wsA, (m) => m.type === 'auth_ok');
    wsA.send(JSON.stringify({ type: 'auth', playerId: jA.playerId, token: jA.token }));
    const reAuth = await reAuthP;
    const reState = (reAuth.record as { state: GameState; saveVersion: number });
    assert.equal(reState.saveVersion, 4);
    assert.equal(reState.state.party.some((m) => m.species === 'pidgey'), true);
  } finally {
    wsA?.close();
    wsB?.close();
    await instance.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('JsonStore refuses to start empty over a corrupt file and names the latest backup', () => {
  const dir = makeTempDir('pg-corrupt-');
  const filePath = path.join(dir, 'players.json');
  const backupDir = path.join(dir, 'backups');
  try {
    const store = new JsonStore({ filePath, backupDir });
    store.registerEventCodes(['ABC234']);
    store.saveNow();
    const olderBackup = store.backupNow(new Date('2026-12-30T07:00:00Z'));
    const newerBackup = store.backupNow(new Date('2026-12-30T07:05:00Z'));
    assert.ok(fs.existsSync(olderBackup));

    // Corrupt main file
    fs.writeFileSync(filePath, '{corrupted json!!!', 'utf8');

    const reloaded = new JsonStore({ filePath, backupDir });
    assert.throws(
      () => reloaded.load(),
      (err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        return msg.includes(path.basename(newerBackup)) && msg.includes('players.json');
      }
    );
    // Must not overwrite corrupt file
    assert.equal(fs.readFileSync(filePath, 'utf8'), '{corrupted json!!!');

    // Also test a leftover .tmp file doesn't corrupt a healthy store
    fs.copyFileSync(newerBackup, filePath);
    fs.writeFileSync(`${filePath}.tmp`, '{partial write', 'utf8');
    const healthy = new JsonStore({ filePath, backupDir });
    healthy.load();
    assert.ok(healthy.getEventCode('ABC234'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Server flushes debounced writes on SIGTERM so data survives shutdown', async () => {
  const dir = makeTempDir('pg-sigterm-');
  const storePath = path.join(dir, 'store.json');
  const backupDir = path.join(dir, 'backups');
  const seedStore = new JsonStore({ filePath: storePath, backupDir });
  const [code] = generateEventCodes(1);
  seedStore.registerEventCodes([code]);
  seedStore.saveNow();

  const port = 0;
  const child = spawn(
    process.execPath,
    [
      '-e',
      `import(${JSON.stringify(path.join(ROOT, 'server/index.ts'))}).then((m) => m.startCliServer({ port: ${port}, storePath: ${JSON.stringify(storePath)}, backupDir: ${JSON.stringify(backupDir)} }))`,
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] }
  );
  try {
    const actualPort = await new Promise<number>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Child server start timeout')), 5000);
      let out = '';
      child.stdout.on('data', (chunk) => {
        out += chunk.toString('utf8');
        const match = out.match(/:(\d+)/);
        if (match) {
          clearTimeout(timer);
          resolve(Number(match[1]));
        }
      });
      child.on('exit', (exitCode) => {
        clearTimeout(timer);
        reject(new Error(`Child exited early with ${exitCode}: ${out}`));
      });
    });

    const joinRes = (await httpRequest(actualPort, 'POST', '/api/join', { eventCode: code, name: 'SIGTEST' })).json() as { playerId: string; token: string };
    const ws = await openWs(`ws://127.0.0.1:${actualPort}/ws`);
    const authOkP = nextWsJson(ws, (m) => m.type === 'auth_ok');
    ws.send(JSON.stringify({ type: 'auth', playerId: joinRes.playerId, token: joinRes.token }));
    await authOkP;

    const okP = nextWsJson(ws, (m) => m.type === 'save_ok');
    const st = makeValidState('SIGTEST', 7);
    st.stepsWalked = 321;
    ws.send(JSON.stringify({ type: 'sync_state', version: 1, state: st }));
    await okP;
    // Immediately send SIGTERM before the 500ms debounce timer fires!
    const exited = new Promise<number | null>((resolve) => child.once('exit', (c) => resolve(c)));
    child.kill('SIGTERM');
    await exited;

    const reloaded = new JsonStore({ filePath: storePath, backupDir });
    reloaded.load();
    assert.equal(reloaded.getPlayer(joinRes.playerId)?.state?.stepsWalked, 321);
  } finally {
    child.kill('SIGKILL');
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Step 2 client wiring: gameHud uses commitSave and main defers hydrate through applyServerState', () => {
  const hudSrc = fs.readFileSync(path.join(ROOT, 'client/src/gameHud.ts'), 'utf8');
  assert.equal(hudSrc.includes('this.saveProgress('), false, 'Direct this.saveProgress() calls must be replaced by commitSave()');
  assert.ok(hudSrc.includes('commitSave('));
  assert.ok(hudSrc.includes('applyServerState('));

  const mainSrc = fs.readFileSync(path.join(ROOT, 'client/src/main.ts'), 'utf8');
  assert.equal(mainSrc.includes('gameHud.store.hydrate('), false, 'main.ts must not call store.hydrate directly');
  assert.ok(mainSrc.includes('applyServerState('));
  assert.ok(mainSrc.includes('detectInAppBrowser('));
});

test('loadLocalSave and SaveSyncController.commit strip legacy master_ball so saves are not repeatedly rejected', () => {
  const storage = createMemoryStorage();
  const legacy = createInitialGameState(createDefaultProfile({ name: 'ALICE' }), db, seeded(11));
  legacy.bag.capsules.master_ball = 1;
  storage.setItem(
    SAVE_STORAGE_KEY,
    JSON.stringify({ version: 2, baseVersion: 1, state: legacy, dirty: true })
  );

  const loaded = loadLocalSave(storage);
  assert.ok(loaded);
  assert.equal(loaded.state.bag.capsules.master_ball, 0);

  const sent: GameState[] = [];
  const sync = new SaveSyncController({
    storage,
    sendSync: (_v, state) => sent.push(state),
    onHydrate: () => {},
  });
  const dirtyState = createInitialGameState(createDefaultProfile({ name: 'ALICE' }), db, seeded(12));
  dirtyState.bag.capsules.master_ball = 2;
  sync.commit(dirtyState);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].bag.capsules.master_ball, 0);
});
