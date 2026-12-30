import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

import { createPokeGridServer } from '../../server/index.ts';
import { hashToken } from '../../server/auth.ts';
import { JsonStore } from '../../server/store.ts';
import { validateClientMessage } from '../../server/validate.ts';
import {
  MAX_MESSAGE_BYTES,
  NEARBY_PLAYER_RADIUS_TILES,
} from '../../shared/protocol.ts';
import {
  RECONNECT_BACKOFF_MS,
  getReconnectDelayMs,
  resolveDefaultWsUrl,
} from '../src/net/mpClient.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '../..');

function httpGet(port: number, urlPath: string): Promise<{ status: number; body: string; headers: http.IncomingHttpHeaders }> {
  return new Promise((resolve, reject) => {
    http
      .get({ hostname: '127.0.0.1', port, path: urlPath }, (res) => {
        let body = '';
        res.on('data', (chunk) => {
          body += chunk;
        });
        res.on('end', () => {
          resolve({ status: res.statusCode ?? 0, body, headers: res.headers });
        });
      })
      .on('error', reject);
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

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function seedPlayer(store: JsonStore, playerId: string, token: string, row = 50, col = 50): void {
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
    mode: 'manual',
    cooldowns: {},
    tutorialStep: 0,
    lastSeen: Date.now(),
  });
}

test('D6: resolveDefaultWsUrl uses wss/ws with same host and /ws path', () => {
  assert.equal(
    resolveDefaultWsUrl({ protocol: 'https:', host: 'campus.example.edu:8443' }),
    'wss://campus.example.edu:8443/ws'
  );
  assert.equal(
    resolveDefaultWsUrl({ protocol: 'http:', host: 'localhost:5173' }),
    'ws://localhost:5173/ws'
  );
  assert.equal(
    resolveDefaultWsUrl({ protocol: 'https:', host: 'pokegrid.app' }),
    'wss://pokegrid.app/ws'
  );
  assert.deepEqual(RECONNECT_BACKOFF_MS, [1000, 2000, 4000, 8000, 15000]);
  assert.equal(getReconnectDelayMs(0), 1000);
  assert.equal(getReconnectDelayMs(1), 2000);
  assert.equal(getReconnectDelayMs(2), 4000);
  assert.equal(getReconnectDelayMs(3), 8000);
  assert.equal(getReconnectDelayMs(4), 15000);
  assert.equal(getReconnectDelayMs(99), 15000);
});

test('validateClientMessage drops null, primitives, arrays, unknown types, and oversized payloads', () => {
  assert.equal(validateClientMessage('null').ok, false);
  assert.equal(validateClientMessage('5').ok, false);
  assert.equal(validateClientMessage('"x"').ok, false);
  assert.equal(validateClientMessage('{}').ok, false);
  assert.equal(validateClientMessage('[]').ok, false);
  assert.equal(validateClientMessage('{bad json').ok, false);
  assert.equal(validateClientMessage(JSON.stringify({ type: 'unknown_thing' })).ok, false);
  assert.equal(validateClientMessage(Buffer.alloc(MAX_MESSAGE_BYTES + 1, 0x41)).ok, false);
  assert.equal(validateClientMessage(JSON.stringify({ type: 'auth', playerId: '', token: 'x' })).ok, false);
  assert.equal(validateClientMessage(JSON.stringify({ type: 'step', row: '1', col: 2, facing: 'up' })).ok, false);

  const okAuth = validateClientMessage(JSON.stringify({ type: 'auth', playerId: 'p-1', token: 'tok-1234567890' }));
  assert.equal(okAuth.ok, true);
  if (okAuth.ok) assert.equal(okAuth.msg.type, 'auth');

  const okStep = validateClientMessage(JSON.stringify({ type: 'step', row: 10, col: 12, facing: 'right' }));
  assert.equal(okStep.ok, true);
});

test('JsonStore persists atomically and writes timestamped backups', () => {
  const dir = makeTempDir('pg-store-');
  const filePath = path.join(dir, 'store.json');
  const backupDir = path.join(dir, 'backups');
  try {
    const store = new JsonStore({ filePath, backupDir });
    store.setPlayer({
      playerId: 'p1',
      tokenHash: 'abc',
      name: 'ASH',
      profile: {
        hasCompletedOnboarding: true,
        name: 'ASH',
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
      saveVersion: 1,
      badges: [],
      qualifiedAt: null,
      pos: { row: 1, col: 2, facing: 'down' },
      mode: 'manual',
      cooldowns: {},
      tutorialStep: 0,
      lastSeen: 100,
    });
    store.saveNow();

    const filesAfterSave = fs.readdirSync(dir);
    assert.ok(filesAfterSave.includes('store.json'));
    assert.ok(!filesAfterSave.some((f) => f.endsWith('.tmp')));

    const backupPath = store.backupNow(new Date('2026-12-30T07:00:00Z'));
    assert.ok(fs.existsSync(backupPath));
    assert.ok(path.dirname(backupPath) === backupDir);

    const reloaded = new JsonStore({ filePath, backupDir });
    reloaded.load();
    assert.equal(reloaded.getPlayer('p1')?.name, 'ASH');
    assert.equal(reloaded.getPlayer('p1')?.pos.col, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Unified server serves /, /api/health, and /ws on one port and survives malformed/oversized frames', async () => {
  const dir = makeTempDir('pg-srv-');
  const instance = createPokeGridServer({
    storePath: path.join(dir, 'store.json'),
    backupDir: path.join(dir, 'backups'),
    playersBroadcastIntervalMs: 80,
  });
  await new Promise<void>((res) => instance.server.listen(0, '127.0.0.1', res));
  const port = (instance.server.address() as net.AddressInfo).port;

  let goodWs: WebSocket | null = null;
  let badWs: WebSocket | null = null;
  try {
    // Static root and health endpoint on same port
    const rootRes = await httpGet(port, '/');
    assert.equal(rootRes.status, 200);
    assert.match(rootRes.body, /<!doctype html>|<html/i);

    const health0 = await httpGet(port, '/api/health');
    assert.equal(health0.status, 200);
    const hJson0 = JSON.parse(health0.body) as { ok: boolean; droppedMessages: number };
    assert.equal(hJson0.ok, true);
    assert.equal(typeof hJson0.droppedMessages, 'number');

    // Non-/ws upgrade rejected
    await assert.rejects(() => openWs(`ws://127.0.0.1:${port}/wrong`));

    // Malformed messages and random binary bytes must not stop server
    badWs = await openWs(`ws://127.0.0.1:${port}/ws`);
    badWs.send('null');
    badWs.send('5');
    badWs.send('"x"');
    badWs.send('{}');
    badWs.send(crypto.randomBytes(256));
    await new Promise((r) => setTimeout(r, 80));

    // Oversized 1 MB frame must not stop server (ws closes oversized client safely)
    const bigWs = await openWs(`ws://127.0.0.1:${port}/ws`);
    const bigClosed = new Promise<void>((resolve) => {
      bigWs.once('close', () => resolve());
      bigWs.once('error', () => resolve());
    });
    bigWs.send('x'.repeat(1024 * 1024));
    await bigClosed;

    // Healthy client still authenticates and tokenHash is never leaked
    seedPlayer(instance.store, 'alice-1', 'secret-token-alice-123456', 0, 0);
    goodWs = await openWs(`ws://127.0.0.1:${port}/ws`);
    const authOkPromise = nextWsJson(goodWs, (m) => m.type === 'auth_ok');
    goodWs.send(JSON.stringify({ type: 'auth', playerId: 'alice-1', token: 'secret-token-alice-123456' }));
    const authOk = await authOkPromise;
    assert.equal(authOk.type, 'auth_ok');
    assert.equal(typeof authOk.serverNow, 'number');
    assert.ok(authOk.config && typeof authOk.config === 'object');
    assert.equal((authOk.config as { badgesRequired: number }).badgesRequired, 4);
    assert.equal('tokenHash' in (authOk.record as Record<string, unknown>), false);

    // Wrong token for existing playerId must be rejected
    const spoofWs = await openWs(`ws://127.0.0.1:${port}/ws`);
    const errPromise = nextWsJson(spoofWs, (m) => m.type === 'error');
    spoofWs.send(JSON.stringify({ type: 'auth', playerId: 'alice-1', token: 'wrong-token-0000000000' }));
    const errMsg = await errPromise;
    assert.equal(errMsg.code, 'auth_failed');
    spoofWs.close();

    const health1 = await httpGet(port, '/api/health');
    const hJson1 = JSON.parse(health1.body) as { ok: boolean; droppedMessages: number };
    assert.equal(hJson1.ok, true);
    assert.ok(hJson1.droppedMessages >= 5);
  } finally {
    goodWs?.close();
    badWs?.close();
    await instance.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Unified server broadcasts only nearby players within 20 tiles and supports 150 moving clients', async () => {
  const dir = makeTempDir('pg-load-');
  const instance = createPokeGridServer({
    storePath: path.join(dir, 'store.json'),
    backupDir: path.join(dir, 'backups'),
    playersBroadcastIntervalMs: 100,
    world: {
      width: 200,
      height: 200,
      playerStart: [50, 50],
      grid: new Array(200 * 200).fill(0),
      collision: new Array(200 * 200).fill(0),
    },
  });
  await new Promise<void>((res) => instance.server.listen(0, '127.0.0.1', res));
  const port = (instance.server.address() as net.AddressInfo).port;

  const sockets: WebSocket[] = [];
  try {
    seedPlayer(instance.store, 'p-a', 'tok-a-123456789012', 50, 50);
    seedPlayer(instance.store, 'p-near', 'tok-near-1234567890', 50, 50);
    seedPlayer(instance.store, 'p-far', 'tok-far-12345678901', 50, 50);
    const a = await openWs(`ws://127.0.0.1:${port}/ws`);
    const near = await openWs(`ws://127.0.0.1:${port}/ws`);
    const far = await openWs(`ws://127.0.0.1:${port}/ws`);
    sockets.push(a, near, far);

    const authA = nextWsJson(a, (m) => m.type === 'auth_ok');
    const authNear = nextWsJson(near, (m) => m.type === 'auth_ok');
    const authFar = nextWsJson(far, (m) => m.type === 'auth_ok');
    a.send(JSON.stringify({ type: 'auth', playerId: 'p-a', token: 'tok-a-123456789012' }));
    near.send(JSON.stringify({ type: 'auth', playerId: 'p-near', token: 'tok-near-1234567890' }));
    far.send(JSON.stringify({ type: 'auth', playerId: 'p-far', token: 'tok-far-12345678901' }));
    await Promise.all([authA, authNear, authFar]);

    a.send(JSON.stringify({ type: 'step', row: 50, col: 50, facing: 'down' }));
    near.send(JSON.stringify({ type: 'step', row: 50 + NEARBY_PLAYER_RADIUS_TILES, col: 50, facing: 'up' }));
    far.send(JSON.stringify({ type: 'step', row: 50 + NEARBY_PLAYER_RADIUS_TILES + 1, col: 50, facing: 'left' }));

    const playersMsg = await nextWsJson(a, (m) => {
      if (m.type !== 'players' || !Array.isArray(m.players)) return false;
      return m.players.some((p: { playerId?: string }) => p.playerId === 'p-near');
    });
    const list = playersMsg.players as Array<Record<string, unknown>>;
    assert.ok(list.some((p) => p.playerId === 'p-near'));
    assert.ok(!list.some((p) => p.playerId === 'p-far'));
    assert.ok(!list.some((p) => 'tokenHash' in p || 'state' in p));

    // Scale check: 150 simulated clients moving across several ticks
    const loadSockets: WebSocket[] = [];
    for (let i = 0; i < 150; i++) {
      seedPlayer(instance.store, `bot-${i}`, `tok-bot-${i}-123456789`, 50, 50);
      const ws = await openWs(`ws://127.0.0.1:${port}/ws`);
      loadSockets.push(ws);
      sockets.push(ws);
      ws.send(JSON.stringify({ type: 'auth', playerId: `bot-${i}`, token: `tok-bot-${i}-123456789` }));
    }
    await new Promise((r) => setTimeout(r, 200));

    const memBefore = process.memoryUsage().rss;
    for (let tick = 0; tick < 3; tick++) {
      for (let i = 0; i < loadSockets.length; i++) {
        loadSockets[i].send(
          JSON.stringify({
            type: 'step',
            row: 50 + (i % 15),
            col: 50 + ((i + tick) % 15),
            facing: 'right',
          })
        );
      }
      await new Promise((r) => setTimeout(r, 120));
    }
    const memAfter = process.memoryUsage().rss;
    const health = await httpGet(port, '/api/health');
    const hJson = JSON.parse(health.body) as { ok: boolean; playersOnline: number };
    assert.equal(hJson.ok, true);
    assert.equal(hJson.playersOnline, 153);
    assert.ok(memAfter - memBefore < 128 * 1024 * 1024);
  } finally {
    for (const ws of sockets) ws.close();
    await instance.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Step 1 removes legacy relay, BroadcastChannel, LINK SPAR, and hardcoded D9 paths', () => {
  assert.equal(fs.existsSync(path.join(ROOT, 'server/pvpRelay.mjs')), false);
  assert.equal(fs.existsSync(path.join(ROOT, 'client/src/pvp/pvpClient.ts')), false);

  const mpSrc = fs.readFileSync(path.join(ROOT, 'client/src/net/mpClient.ts'), 'utf8');
  assert.equal(mpSrc.includes('BroadcastChannel'), false);

  const hudSrc = fs.readFileSync(path.join(ROOT, 'client/src/gameHud.ts'), 'utf8');
  assert.equal(hudSrc.includes('LINK SPAR'), false);
  assert.equal(hudSrc.includes('pvpClient'), false);

  const buildPy = fs.readFileSync(path.join(ROOT, 'scripts/build_firered_wasm.py'), 'utf8');
  assert.equal(buildPy.includes('/home/hyperghost'), false);
  assert.equal(buildPy.includes('/usr/lib/clang/22/include'), false);
  assert.ok(buildPy.includes('shutil.which("wasm-ld")'));
  assert.ok(buildPy.includes('shutil.which("rust-lld")'));
  assert.ok(buildPy.includes('-print-resource-dir'));

  const initSh = fs.readFileSync(path.join(ROOT, 'init.sh'), 'utf8');
  assert.ok(initSh.includes('build_firered_wasm.py'));
});
