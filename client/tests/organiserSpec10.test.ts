import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import jsQR from 'jsqr';

import { createPokeGridServer } from '../../server/index.ts';
import { createInitialGameState } from '../src/core/gameState.ts';
import { createSeededRng } from '../src/core/rng.ts';
import { encodeQrMatrix, renderQrSvg } from '../src/core/qrCode.ts';
import { createDefaultProfile } from '../src/trainerProfile.ts';
import type { EventConfig } from '../../shared/protocol.ts';
import { SEM_OPEN_GROUND, type WorldData } from '../src/types.ts';
import type { FireRedDatabase } from '../src/data/fireredTypes.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '../..');
const DB = JSON.parse(
  fs.readFileSync(path.join(ROOT, 'client', 'public', 'data', 'firered_db.json'), 'utf8')
) as FireRedDatabase;
const CONFIG = JSON.parse(
  fs.readFileSync(path.join(ROOT, 'shared', 'eventConfig.json'), 'utf8')
) as EventConfig;

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeFlatWorld(): WorldData {
  const width = 30;
  const height = 30;
  return {
    width,
    height,
    gps: JSON.parse(fs.readFileSync(path.join(ROOT, 'client', 'public', 'world.json'), 'utf8')).gps,
    playerStart: [15, 15],
    semanticIds: {},
    grid: new Array(width * height).fill(SEM_OPEN_GROUND),
    collision: new Array(width * height).fill(0),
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
  timeoutMs = 4500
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

function matrixToRgba(matrix: boolean[][], scale = 4, quiet = 4): { data: Uint8ClampedArray; size: number } {
  const n = matrix.length;
  const total = (n + quiet * 2) * scale;
  const data = new Uint8ClampedArray(total * total * 4);
  data.fill(255);
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (!matrix[r][c]) continue;
      for (let dy = 0; dy < scale; dy++) {
        for (let dx = 0; dx < scale; dx++) {
          const y = (r + quiet) * scale + dy;
          const x = (c + quiet) * scale + dx;
          const idx = (y * total + x) * 4;
          data[idx] = 0;
          data[idx + 1] = 0;
          data[idx + 2] = 0;
          data[idx + 3] = 255;
        }
      }
    }
  }
  return { data, size: total };
}

test('Spec 10 pure QR encoder round-trips all gym QR payloads cleanly with jsQR', () => {
  for (const gym of CONFIG.gyms) {
    const payload = `pokegrid:gym:${gym.code}`;
    const matrix = encodeQrMatrix(payload);
    const { data, size } = matrixToRgba(matrix, 4, 4);
    const decoded = jsQR(data, size, size);
    assert.ok(decoded, `jsQR failed to decode QR for ${payload}`);
    assert.equal(decoded.data, payload);

    const svg = renderQrSvg(payload, 200);
    assert.match(svg, /^<svg\b/);
    assert.match(svg, /<rect\b/);
  }
});

test('Spec 10 security: every organiser/admin API fails with 401 when password is unset or wrong', async () => {
  const dir = makeTempDir('pg-org-auth-');
  const prevOrg = process.env.ORGANISER_PASSWORD;
  const prevAdm = process.env.ADMIN_TOKEN;
  delete process.env.ORGANISER_PASSWORD;
  delete process.env.ADMIN_TOKEN;

  const instance = createPokeGridServer({
    storePath: path.join(dir, 'store.json'),
    backupDir: path.join(dir, 'backups'),
    world: makeFlatWorld(),
    config: structuredClone(CONFIG),
    db: DB,
  });
  await new Promise<void>((res) => instance.server.listen(0, '127.0.0.1', res));
  const port = (instance.server.address() as net.AddressInfo).port;

  const endpoints: Array<[string, string]> = [
    ['POST', '/api/organiser/login'],
    ['GET', '/api/admin/players'],
    ['GET', '/api/admin/stats'],
    ['GET', '/api/admin/audit'],
    ['GET', '/api/admin/rejected-saves'],
    ['POST', '/api/admin/save-world'],
    ['POST', '/api/admin/codes/generate'],
    ['POST', '/api/admin/player/move'],
    ['POST', '/api/admin/player/heal'],
    ['POST', '/api/admin/player/badge'],
    ['POST', '/api/admin/player/qualified'],
    ['POST', '/api/admin/player/mode'],
    ['POST', '/api/admin/player/clear-cooldown'],
    ['POST', '/api/admin/player/unstick-battle'],
    ['POST', '/api/admin/player/new-code'],
    ['POST', '/api/admin/player/remove'],
    ['POST', '/api/admin/event/release'],
    ['POST', '/api/admin/event/cutoff'],
    ['POST', '/api/admin/event/notice'],
    ['POST', '/api/admin/event/gym-code'],
    ['POST', '/api/admin/event/xp-multiplier'],
    ['POST', '/api/admin/event/pause'],
    ['GET', '/api/admin/league/players'],
    ['POST', '/api/admin/league/cutoff'],
  ];

  try {
    // 1. Fail closed when env var unset
    for (const [method, urlPath] of endpoints) {
      const res = await fetch(`http://127.0.0.1:${port}${urlPath}`, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: method === 'POST' ? '{}' : undefined,
      });
      assert.equal(res.status, 401, `${method} ${urlPath} must return 401 when password unset`);
    }

    // 2. Fail with wrong password when env var set
    process.env.ORGANISER_PASSWORD = 'correct-horse-battery';
    for (const [method, urlPath] of endpoints) {
      const res = await fetch(`http://127.0.0.1:${port}${urlPath}`, {
        method,
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer wrong-pw' },
        body: method === 'POST' ? '{}' : undefined,
      });
      assert.equal(res.status, 401, `${method} ${urlPath} must return 401 with wrong password`);
    }
  } finally {
    if (prevOrg === undefined) delete process.env.ORGANISER_PASSWORD;
    else process.env.ORGANISER_PASSWORD = prevOrg;
    if (prevAdm === undefined) delete process.env.ADMIN_TOKEN;
    else process.env.ADMIN_TOKEN = prevAdm;
    await instance.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Spec 10 E2E: player search & all actions, <5s badge push, event controls, pause blocks battles, live xpMultiplier, save-world, stats, audit log', async () => {
  const dir = makeTempDir('pg-org-e2e-');
  const worldPath = path.join(dir, 'world.json');
  const initWorld = makeFlatWorld();
  fs.writeFileSync(worldPath, JSON.stringify(initWorld), 'utf8');

  const prevOrg = process.env.ORGANISER_PASSWORD;
  process.env.ORGANISER_PASSWORD = 'org-secret-pass';
  const authHeaders = {
    'Content-Type': 'application/json',
    Authorization: 'Bearer org-secret-pass',
  };

  let fakeNow = 1_700_000_000_000;
  const instance = createPokeGridServer({
    storePath: path.join(dir, 'store.json'),
    backupDir: path.join(dir, 'backups'),
    worldPath,
    config: structuredClone(CONFIG),
    db: DB,
    now: () => fakeNow,
  });
  await new Promise<void>((res) => instance.server.listen(0, '127.0.0.1', res));
  const port = (instance.server.address() as net.AddressInfo).port;
  instance.store.registerEventCodes(['ALPHA2', 'BETA33']);
  instance.store.saveNow();

  const sockets: WebSocket[] = [];
  try {
    // Login ok
    const loginRes = await fetch(`http://127.0.0.1:${port}/api/organiser/login`, {
      method: 'POST',
      headers: authHeaders,
    });
    assert.equal(loginRes.status, 200);

    // Join 2 players
    const jA = (await (
      await fetch(`http://127.0.0.1:${port}/api/join`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ eventCode: 'ALPHA2', name: 'ASHA' }),
      })
    ).json()) as { playerId: string; token: string };
    const jB = (await (
      await fetch(`http://127.0.0.1:${port}/api/join`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ eventCode: 'BETA33', name: 'RAVI' }),
      })
    ).json()) as { playerId: string; token: string };

    const wsA = await openWs(`ws://127.0.0.1:${port}/ws`);
    const wsB = await openWs(`ws://127.0.0.1:${port}/ws`);
    sockets.push(wsA, wsB);
    const aAuthP = nextWsJson(wsA, (m) => m.type === 'auth_ok');
    const bAuthP = nextWsJson(wsB, (m) => m.type === 'auth_ok');
    wsA.send(JSON.stringify({ type: 'auth', playerId: jA.playerId, token: jA.token }));
    wsB.send(JSON.stringify({ type: 'auth', playerId: jB.playerId, token: jB.token }));
    await Promise.all([aAuthP, bAuthP]);

    // Sync initial saves
    const profA = createDefaultProfile();
    profA.name = 'ASHA';
    const stA = createInitialGameState(profA, DB, createSeededRng(1));
    stA.party[0].hp = 1;
    stA.bag.items.potion = 0;
    const saOk = nextWsJson(wsA, (m) => m.type === 'save_ok');
    wsA.send(JSON.stringify({ type: 'sync_state', version: 1, state: stA }));
    await saOk;

    // Player list & search by name or code
    const listByName = (await (
      await fetch(`http://127.0.0.1:${port}/api/admin/players?q=asha`, { headers: authHeaders })
    ).json()) as { ok: boolean; players: Array<Record<string, unknown>> };
    assert.equal(listByName.ok, true);
    assert.equal(listByName.players.length, 1);
    assert.equal(listByName.players[0].name, 'ASHA');
    assert.equal(listByName.players[0].eventCode, 'ALPHA2');
    assert.equal(listByName.players[0].online, true);
    assert.equal(typeof listByName.players[0].rejectedSaves, 'number');

    const listByCode = (await (
      await fetch(`http://127.0.0.1:${port}/api/admin/players?q=beta33`, { headers: authHeaders })
    ).json()) as { ok: boolean; players: Array<Record<string, unknown>> };
    assert.equal(listByCode.players.length, 1);
    assert.equal(listByCode.players[0].name, 'RAVI');

    // Acceptance: Grant badge appears on phone within 5 s
    const badgeStart = Date.now();
    const badgePushP = nextWsJson(wsA, (m) => m.type === 'badge_granted', 5000);
    const grantBadgeRes = await fetch(`http://127.0.0.1:${port}/api/admin/player/badge`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ playerId: jA.playerId, gymId: 'rock', action: 'grant' }),
    });
    assert.equal(grantBadgeRes.status, 200);
    const badgePush = await badgePushP;
    assert.ok(Date.now() - badgeStart < 5000);
    assert.equal(badgePush.gymId, 'rock');
    assert.equal(badgePush.badgeId, 'stone');
    assert.equal(instance.store.getPlayer(jA.playerId)?.badges.length, 1);

    // Remove badge
    assert.equal(
      (
        await fetch(`http://127.0.0.1:${port}/api/admin/player/badge`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ playerId: jA.playerId, gymId: 'rock', action: 'remove' }),
        })
      ).status,
      200
    );
    assert.equal(instance.store.getPlayer(jA.playerId)?.badges.length, 0);

    // Move player
    const movePushP = nextWsJson(wsA, (m) => m.type === 'position_update');
    assert.equal(
      (
        await fetch(`http://127.0.0.1:${port}/api/admin/player/move`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ playerId: jA.playerId, row: 10, col: 12 }),
        })
      ).status,
      200
    );
    const movePush = await movePushP;
    assert.equal(movePush.row, 10);
    assert.equal(movePush.col, 12);

    // Heal player
    assert.equal(
      (
        await fetch(`http://127.0.0.1:${port}/api/admin/player/heal`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ playerId: jA.playerId }),
        })
      ).status,
      200
    );
    const healedA = instance.store.getPlayer(jA.playerId)!.state!;
    assert.equal(healedA.party[0].hp, healedA.party[0].maxHp);
    assert.equal(healedA.bag.items.potion, 5);

    // Set qualified
    assert.equal(
      (
        await fetch(`http://127.0.0.1:${port}/api/admin/player/qualified`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ playerId: jA.playerId, qualified: true }),
        })
      ).status,
      200
    );
    assert.ok(instance.store.getPlayer(jA.playerId)?.qualifiedAt !== null);

    // Clear cooldown
    instance.store.getPlayer(jA.playerId)!.cooldowns.rock = fakeNow + 60_000;
    const cdPushP = nextWsJson(wsA, (m) => m.type === 'cooldowns_update');
    assert.equal(
      (
        await fetch(`http://127.0.0.1:${port}/api/admin/player/clear-cooldown`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ playerId: jA.playerId }),
        })
      ).status,
      200
    );
    await cdPushP;
    assert.equal(Object.keys(instance.store.getPlayer(jA.playerId)!.cooldowns).length, 0);

    // Broadcast notice
    const noticeAP = nextWsJson(wsA, (m) => m.type === 'notice' && String(m.text).includes('Hydrate'));
    const noticeBP = nextWsJson(wsB, (m) => m.type === 'notice' && String(m.text).includes('Hydrate'));
    assert.equal(
      (
        await fetch(`http://127.0.0.1:${port}/api/admin/event/notice`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ text: 'Hydrate now!', level: 'info' }),
        })
      ).status,
      200
    );
    await Promise.all([noticeAP, noticeBP]);

    // Live xpMultiplier update pushes config_update
    const cfgPushP = nextWsJson(wsA, (m) => m.type === 'config_update');
    assert.equal(
      (
        await fetch(`http://127.0.0.1:${port}/api/admin/event/xp-multiplier`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ xpMultiplier: 5 }),
        })
      ).status,
      200
    );
    const cfgPush = await cfgPushP;
    assert.equal((cfgPush.config as { xpMultiplier: number }).xpMultiplier, 5);

    // Edit cutoff
    const newCut = '2027-01-01T15:30:00+05:30';
    assert.equal(
      (
        await fetch(`http://127.0.0.1:${port}/api/admin/event/cutoff`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ qualificationCutoff: newCut }),
        })
      ).status,
      200
    );

    // Change gym code: old code denied, new code accepted
    assert.equal(
      (
        await fetch(`http://127.0.0.1:${port}/api/admin/event/gym-code`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ gymId: 'rock', code: 'NEW999' }),
        })
      ).status,
      200
    );
    const oldDenyP = nextWsJson(wsA, (m) => m.type === 'gym_denied');
    wsA.send(JSON.stringify({ type: 'gym_enter', code: 'K7QMPD' }));
    await oldDenyP;

    const newTicketP = nextWsJson(wsA, (m) => m.type === 'gym_ticket');
    wsA.send(JSON.stringify({ type: 'gym_enter', code: 'NEW999' }));
    await newTicketP;

    // Unstick battle clears active gym ticket
    assert.equal(
      (
        await fetch(`http://127.0.0.1:${port}/api/admin/player/unstick-battle`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ playerId: jA.playerId }),
        })
      ).status,
      200
    );

    // Pause event blocks new battles (gym_enter & pvp_challenge)
    assert.equal(
      (
        await fetch(`http://127.0.0.1:${port}/api/admin/event/pause`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ paused: true, reason: 'Safety briefing' }),
        })
      ).status,
      200
    );
    const pausedGymP = nextWsJson(wsA, (m) => m.type === 'gym_denied');
    wsA.send(JSON.stringify({ type: 'gym_enter', code: 'NEW999' }));
    const pausedGym = await pausedGymP;
    assert.match(String(pausedGym.reason), /paused/i);

    const pausedPvpP = nextWsJson(wsA, (m) => m.type === 'error' && m.code === 'event_paused');
    wsA.send(JSON.stringify({ type: 'pvp_challenge', targetPlayerId: jB.playerId }));
    await pausedPvpP;

    // Resume event
    assert.equal(
      (
        await fetch(`http://127.0.0.1:${port}/api/admin/event/pause`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ paused: false }),
        })
      ).status,
      200
    );

    // Generate printable join slips
    const genRes = (await (
      await fetch(`http://127.0.0.1:${port}/api/admin/codes/generate`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ count: 5 }),
      })
    ).json()) as { ok: boolean; codes: string[] };
    assert.equal(genRes.ok, true);
    assert.equal(genRes.codes.length, 5);

    // New login code disconnects old session with 4001
    const closedP = new Promise<number>((resolve) => wsB.once('close', (code) => resolve(code)));
    const newCodeRes = (await (
      await fetch(`http://127.0.0.1:${port}/api/admin/player/new-code`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ playerId: jB.playerId }),
      })
    ).json()) as { ok: boolean; eventCode: string };
    assert.equal(newCodeRes.ok, true);
    assert.notEqual(newCodeRes.eventCode, 'BETA33');
    assert.equal(await closedP, 4001);

    // Remove player
    assert.equal(
      (
        await fetch(`http://127.0.0.1:${port}/api/admin/player/remove`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ playerId: jB.playerId }),
        })
      ).status,
      200
    );
    assert.equal(instance.store.getPlayer(jB.playerId), undefined);

    // Save world behind auth updates served /world.json
    const updatedWorld = makeFlatWorld();
    updatedWorld.signs.push({ row: 2, col: 3, label: 'Organiser Sign' });
    const swRes = await fetch(`http://127.0.0.1:${port}/api/admin/save-world`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify(updatedWorld),
    });
    assert.equal(swRes.status, 200);
    const served = (await (await fetch(`http://127.0.0.1:${port}/world.json`)).json()) as WorldData;
    assert.equal(served.signs.length, 1);
    assert.equal(served.signs[0].label, 'Organiser Sign');

    // Live stats panel & audit log
    const stats = (await (
      await fetch(`http://127.0.0.1:${port}/api/admin/stats`, { headers: authHeaders })
    ).json()) as {
      ok: boolean;
      onlineCount: number;
      badgeDistribution: Record<string, number>;
      gymStats: Array<{ gymId: string; battles: number; wins: number; winRate: number }>;
      errorsPerMinute: number;
      xpMultiplier: number;
    };
    assert.equal(stats.ok, true);
    assert.equal(stats.onlineCount, 1);
    assert.equal(stats.xpMultiplier, 5);
    assert.equal(typeof stats.badgeDistribution['0'], 'number');
    assert.equal(typeof stats.badgeDistribution['4+'], 'number');
    assert.equal(stats.gymStats.length, CONFIG.gyms.length);
    assert.equal(typeof stats.errorsPerMinute, 'number');

    const audit = (await (
      await fetch(`http://127.0.0.1:${port}/api/admin/audit`, { headers: authHeaders })
    ).json()) as { ok: boolean; entries: Array<{ action: string }> };
    assert.equal(audit.ok, true);
    const actions = new Set(audit.entries.map((e) => e.action));
    for (const expected of [
      'player_badge',
      'player_move',
      'player_heal',
      'player_qualified',
      'player_clear_cooldown',
      'event_notice',
      'event_xp_multiplier',
      'event_cutoff',
      'event_gym_code',
      'player_unstick_battle',
      'event_pause',
      'player_new_code',
      'player_remove',
      'save_world',
    ]) {
      assert.ok(actions.has(expected), `audit log missing action '${expected}'`);
    }
  } finally {
    if (prevOrg === undefined) delete process.env.ORGANISER_PASSWORD;
    else process.env.ORGANISER_PASSWORD = prevOrg;
    for (const s of sockets) s.close();
    await instance.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Spec 10 player build removes Admin Editor button, #admin hash, and Vite save-world plugin', () => {
  const mainSrc = fs.readFileSync(path.join(ROOT, 'client', 'src', 'main.ts'), 'utf8');
  assert.equal(mainSrc.includes('btn-admin'), false, 'Admin Editor button must be removed from player main.ts');
  assert.equal(mainSrc.includes('Admin Editor'), false);
  assert.equal(mainSrc.includes("hash.includes('admin')"), false);
  assert.equal(mainSrc.includes('hash.includes("admin")'), false);
  assert.equal(mainSrc.includes('loadCachedDraft'), false, 'Player build must never load admin draft');
  assert.match(mainSrc, /\/organiser/);

  const viteSrc = fs.readFileSync(path.join(ROOT, 'client', 'vite.config.ts'), 'utf8');
  assert.equal(viteSrc.includes('adminWorldPlugin'), false, 'Unauthenticated Vite save-world plugin must be removed');
  assert.equal(viteSrc.includes('save-world'), false);
});
