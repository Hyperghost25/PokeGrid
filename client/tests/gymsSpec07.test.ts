import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

import rawEventConfig from '../../shared/eventConfig.json' with { type: 'json' };
import rawZones from '../../shared/zones.json' with { type: 'json' };
import type { EventConfig, GymConfig, ServerMessage } from '../../shared/protocol.ts';
import { hashToken } from '../../server/auth.ts';
import { GymManager, buildGymTeam, validateGymConfigAndTeams } from '../../server/gyms.ts';
import { createPokeGridServer } from '../../server/index.ts';
import { JsonStore } from '../../server/store.ts';
import { buildMoveLegalityIndex, validateSaveState } from '../../server/validate.ts';
import { createInitialGameState } from '../src/core/gameState.ts';
import {
  GymTicketSync,
  findGymForBuilding,
  getGymLossHint,
  parseGymQrPayload,
} from '../src/core/gyms.ts';
import type { FireRedDatabase } from '../src/data/fireredTypes.ts';
import { gymEntryModalHtml, gymLossModalHtml } from '../src/presentation/hudTemplates.ts';
import { createMemoryStorage } from '../src/storage/browserStorage.ts';
import { createDefaultProfile } from '../src/trainerProfile.ts';
import {
  FireRedWasmEngine,
  MON_DATA,
  resolveTrainerId,
} from '../src/wasm/fireredWasmClient.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '../..');
const DB_URL = new URL('../public/data/firered_db.json', import.meta.url);
const WASM_URL = new URL('../public/wasm/firered.wasm', import.meta.url);
const db = JSON.parse(fs.readFileSync(DB_URL, 'utf-8')) as FireRedDatabase;
const wasmBytes = fs.readFileSync(WASM_URL);
const eventConfig = rawEventConfig as EventConfig;

function makeSeededRng(seed = 1234) {
  let s = seed >>> 0;
  return {
    next() {
      s = (1664525 * s + 1013904223) >>> 0;
      return s / 0x100000000;
    },
  };
}

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function seedPlayer(store: JsonStore, playerId: string, token: string, badges: Array<{ gymId: string; at: number }> = []) {
  const profile = createDefaultProfile({ hasCompletedOnboarding: true });
  profile.name = playerId.toUpperCase().slice(0, 12);
  const state = createInitialGameState(profile, db, makeSeededRng(42));
  store.setPlayer({
    playerId,
    tokenHash: hashToken(token),
    name: profile.name,
    profile,
    state,
    saveVersion: 1,
    badges,
    qualifiedAt: null,
    pos: { row: 102, col: 100, facing: 'down' },
    mode: 'manual',
    cooldowns: {},
    tutorialStep: 0,
    lastSeen: Date.now(),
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
  predicate?: (msg: ServerMessage) => boolean,
  timeoutMs = 3000
): Promise<ServerMessage> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.off('message', onMsg);
      reject(new Error(`Timed out waiting for WS message after ${timeoutMs}ms`));
    }, timeoutMs);
    const onMsg = (data: WebSocket.RawData) => {
      const parsed = JSON.parse(data.toString('utf8')) as ServerMessage;
      if (!predicate || predicate(parsed)) {
        clearTimeout(timer);
        ws.off('message', onMsg);
        resolve(parsed);
      }
    };
    ws.on('message', onMsg);
  });
}

test('eventConfig.json defines all 6 Spec 07 gyms uniquely and matches world.json', () => {
  const expected: Array<[string, string, string]> = [
    ['rock', 'stone', 'leader_brock'],
    ['water', 'tide', 'leader_misty'],
    ['electric', 'spark', 'leader_lt_surge'],
    ['grass', 'leaf', 'leader_erika'],
    ['poison', 'gale', 'leader_koga'],
    ['psychic', 'frost', 'leader_sabrina'],
  ];
  assert.equal(eventConfig.gyms.length, 6);
  const gymIds = new Set<string>();
  const badgeIds = new Set<string>();
  const buildingIds = new Set<number>();
  const codes = new Set<string>();

  for (const [gymId, badgeId, trainerSlug] of expected) {
    const gym = eventConfig.gyms.find((g) => g.gymId === gymId) as GymConfig | undefined;
    assert.ok(gym, `Missing gym '${gymId}' in eventConfig.json`);
    assert.equal(gym.badgeId, badgeId);
    assert.equal(gym.trainerSlug, trainerSlug);
    assert.equal(typeof gym.name, 'string');
    assert.equal(typeof gym.buildingId, 'number');
    assert.ok(gym.code.length >= 4);
    gymIds.add(gym.gymId);
    badgeIds.add(gym.badgeId);
    buildingIds.add(gym.buildingId);
    codes.add(gym.code.toUpperCase());
  }

  assert.equal(gymIds.size, 6);
  assert.equal(badgeIds.size, 6);
  assert.equal(buildingIds.size, 6);
  assert.equal(codes.size, 6);

  const worldPath = path.join(ROOT, 'client', 'public', 'world.json');
  if (fs.existsSync(worldPath)) {
    const world = JSON.parse(fs.readFileSync(worldPath, 'utf8')) as { buildings: Array<{ id: number }> };
    const worldIds = new Set(world.buildings.map((b) => b.id));
    for (const gym of eventConfig.gyms) {
      assert.ok(worldIds.has(gym.buildingId), `Gym ${gym.gymId} buildingId ${gym.buildingId} not in world.json`);
    }
  }
});

test('validateGymConfigAndTeams verifies all 6 gyms x 4 tiers against firered_db.json and fails loudly on bad slugs', () => {
  validateGymConfigAndTeams(eventConfig, db);

  const expectedTeams: Record<string, string[][]> = {
    rock: [
      ['geodude', 'onix'],
      ['geodude', 'rhyhorn', 'onix'],
      ['graveler', 'rhyhorn', 'onix'],
      ['graveler', 'kabuto', 'rhyhorn', 'onix'],
    ],
    water: [
      ['staryu', 'goldeen'],
      ['poliwag', 'goldeen', 'staryu'],
      ['poliwhirl', 'psyduck', 'starmie'],
      ['seaking', 'golduck', 'poliwhirl', 'starmie'],
    ],
    electric: [
      ['voltorb', 'pikachu'],
      ['voltorb', 'magnemite', 'pikachu'],
      ['magnemite', 'electabuzz', 'raichu'],
      ['electrode', 'magneton', 'electabuzz', 'raichu'],
    ],
    grass: [
      ['oddish', 'bellsprout'],
      ['oddish', 'exeggcute', 'tangela'],
      ['gloom', 'weepinbell', 'tangela'],
      ['gloom', 'weepinbell', 'exeggcute', 'tangela'],
    ],
    poison: [
      ['zubat', 'koffing'],
      ['ekans', 'grimer', 'koffing'],
      ['golbat', 'grimer', 'weezing'],
      ['arbok', 'golbat', 'muk', 'weezing'],
    ],
    psychic: [
      ['abra', 'drowzee'],
      ['drowzee', 'slowpoke', 'kadabra'],
      ['hypno', 'slowpoke', 'kadabra'],
      ['slowbro', 'mr_mime', 'hypno', 'kadabra'],
    ],
  };
  const expectedLevels = [
    [9, 10],
    [14, 15, 16],
    [20, 21, 22],
    [26, 26, 27, 28],
  ];

  for (const [gymId, tiers] of Object.entries(expectedTeams)) {
    for (let tier = 0; tier < 4; tier++) {
      const team = buildGymTeam(gymId, tier, db);
      assert.deepEqual(
        team.map((m) => m.species),
        tiers[tier],
        `${gymId} tier ${tier} species mismatch`
      );
      assert.deepEqual(
        team.map((m) => m.level),
        expectedLevels[tier],
        `${gymId} tier ${tier} levels mismatch`
      );
      for (const mon of team) {
        assert.equal(mon.speciesId, db.species[mon.species]!.id);
        assert.ok(mon.moves.length >= 1 && mon.moves.length <= 4);
        assert.ok(
          mon.moves.some((mid) => (db.moves[String(mid)]?.power ?? 0) > 0),
          `${gymId} tier ${tier} ${mon.species} Lv${mon.level} must have at least one attacking move`
        );
      }
    }
  }

  // 4+ badges clamp to tier 3+
  assert.deepEqual(
    buildGymTeam('rock', 5, db).map((m) => m.species),
    expectedTeams.rock[3]
  );

  // Bad trainer slug must fail loudly at startup
  const badTrainerCfg: EventConfig = {
    ...eventConfig,
    gyms: eventConfig.gyms.map((g, i) => (i === 0 ? { ...g, trainerSlug: 'missing_leader_xyz' } : g)),
  };
  assert.throws(() => validateGymConfigAndTeams(badTrainerCfg, db), /missing_leader_xyz/);

  // Bad species slug in firered_db must fail loudly
  const dbMissingSpecies: FireRedDatabase = {
    ...db,
    species: Object.fromEntries(Object.entries(db.species).filter(([k]) => k !== 'mr_mime')),
  };
  assert.throws(() => validateGymConfigAndTeams(eventConfig, dbMissingSpecies), /mr_mime/);
});

test('WASM gHostCustomEnemy keeps custom gym team across startTrainerBattle and resets for other battles', async () => {
  const wasm = await FireRedWasmEngine.fromBytes(wasmBytes);
  const profile = createDefaultProfile();
  const state = createInitialGameState(profile, db, makeSeededRng(1));
  const rockId = resolveTrainerId('leader_brock', db)!;
  const waterTeam = buildGymTeam('water', 1, db); // poliwag 14, goldeen 15, staryu 16

  wasm.reset(77);
  wasm.syncStateToWasm(state, db);
  wasm.setCustomEnemy(true);
  waterTeam.forEach((m, slot) => {
    wasm.setEnemyMon(slot, m.speciesId, m.level, m.moves);
  });
  wasm.startTrainerBattle(rockId, 'building');

  for (let slot = 0; slot < waterTeam.length; slot++) {
    assert.equal(wasm.getEnemyMonStat(slot, MON_DATA.SPECIES), waterTeam[slot]!.speciesId);
    assert.equal(wasm.getEnemyMonStat(slot, MON_DATA.LEVEL), waterTeam[slot]!.level);
  }

  // Flag back to 0: Brock uses his built-in team (Geodude species ID 74)
  wasm.reset(88);
  wasm.syncStateToWasm(state, db);
  wasm.setCustomEnemy(false);
  wasm.startTrainerBattle(rockId, 'building');
  assert.equal(wasm.getEnemyMonStat(0, MON_DATA.SPECIES), db.species['geodude']!.id);
});

test('Gym server enforces code validation, rotation, 45s min, single-use ticket, duplicate badge block, cooldown, expiry, and cutoff by ticket issuedAt', async () => {
  const cutoffIso = '2027-01-01T14:40:00+05:30';
  const cutoffMs = Date.parse(cutoffIso);
  let clockMs = cutoffMs - 5 * 60 * 1000; // 5 minutes before cutoff
  const testConfig: EventConfig = {
    ...eventConfig,
    qualificationCutoff: cutoffIso,
    gymLossCooldownSec: 300,
    gymMinBattleSec: 45,
    gymTicketTtlSec: 1200,
  };

  const dir = makeTempDir('pg-gym-srv-');
  const instance = createPokeGridServer({
    storePath: path.join(dir, 'store.json'),
    backupDir: path.join(dir, 'backups'),
    config: testConfig,
    db,
    now: () => clockMs,
  });
  await new Promise<void>((res) => instance.server.listen(0, '127.0.0.1', res));
  const port = (instance.server.address() as net.AddressInfo).port;

  try {
    seedPlayer(instance.store, 'p1', 'tok1');
    seedPlayer(instance.store, 'p2', 'tok2');

    const ws1 = await openWs(`ws://127.0.0.1:${port}/ws`);
    const ws2 = await openWs(`ws://127.0.0.1:${port}/ws`);
    ws1.send(JSON.stringify({ type: 'auth', playerId: 'p1', token: 'tok1' }));
    ws2.send(JSON.stringify({ type: 'auth', playerId: 'p2', token: 'tok2' }));
    await nextWsJson(ws1, (m) => m.type === 'auth_ok');
    await nextWsJson(ws2, (m) => m.type === 'auth_ok');

    // Result without ticket rejected
    const noTicketP = nextWsJson(ws1, (m) => m.type === 'error');
    ws1.send(JSON.stringify({ type: 'gym_result', ticketId: 'does-not-exist', won: true }));
    const noTicketErr = await noTicketP;
    assert.equal(noTicketErr.type === 'error' && noTicketErr.code, 'ticket_invalid');

    // Invalid gym code denied
    const badCodeP = nextWsJson(ws1, (m) => m.type === 'gym_denied');
    ws1.send(JSON.stringify({ type: 'gym_enter', code: 'WRONG1' }));
    assert.equal((await badCodeP).type, 'gym_denied');

    // Enter Rock Gym (0 badges -> geodude Lv9, onix Lv10)
    const rockGym = testConfig.gyms.find((g) => g.gymId === 'rock')!;
    const ticketP = nextWsJson(ws1, (m) => m.type === 'gym_ticket');
    ws1.send(JSON.stringify({ type: 'gym_enter', code: rockGym.code.toLowerCase() }));
    const ticketMsg = await ticketP;
    assert.equal(ticketMsg.type, 'gym_ticket');
    if (ticketMsg.type !== 'gym_ticket') throw new Error('Expected gym_ticket');
    assert.equal(ticketMsg.gymId, 'rock');
    assert.equal(ticketMsg.badgeId, 'stone');
    assert.deepEqual(
      (ticketMsg.team as Array<{ species: string }>).map((m) => m.species),
      ['geodude', 'onix']
    );

    // Cannot enter another gym while holding an active ticket
    const waterGym = testConfig.gyms.find((g) => g.gymId === 'water')!;
    const inBattleP = nextWsJson(ws1, (m) => m.type === 'gym_denied');
    ws1.send(JSON.stringify({ type: 'gym_enter', code: waterGym.code }));
    assert.equal((await inBattleP).type, 'gym_denied');

    // Wrong holder rejected
    const wrongHolderP = nextWsJson(ws2, (m) => m.type === 'error');
    ws2.send(JSON.stringify({ type: 'gym_result', ticketId: ticketMsg.ticketId, won: true }));
    const wrongHolderErr = await wrongHolderP;
    assert.equal(wrongHolderErr.type === 'error' && wrongHolderErr.code, 'ticket_not_owned');

    // Under 45 seconds rejected (does not consume ticket)
    clockMs += 44_000;
    const earlyP = nextWsJson(ws1, (m) => m.type === 'error');
    ws1.send(JSON.stringify({ type: 'gym_result', ticketId: ticketMsg.ticketId, won: true }));
    const earlyErr = await earlyP;
    assert.equal(earlyErr.type === 'error' && earlyErr.code, 'battle_too_short');

    // At 45 seconds accepted -> grants Rock/stone badge
    clockMs += 1_000;
    const winP = nextWsJson(ws1, (m) => m.type === 'badge_granted');
    ws1.send(JSON.stringify({ type: 'gym_result', ticketId: ticketMsg.ticketId, won: true }));
    const winMsg = await winP;
    assert.equal(winMsg.type, 'badge_granted');
    if (winMsg.type === 'badge_granted') {
      assert.equal(winMsg.gymId, 'rock');
      assert.equal(winMsg.badgeId, 'stone');
      assert.equal(winMsg.total, 1);
      assert.equal(winMsg.qualified, false);
    }

    // Reusing same ticket rejected
    const reuseP = nextWsJson(ws1, (m) => m.type === 'error');
    ws1.send(JSON.stringify({ type: 'gym_result', ticketId: ticketMsg.ticketId, won: true }));
    const reuseErr = await reuseP;
    assert.equal(reuseErr.type === 'error' && reuseErr.code, 'ticket_used');

    // Re-entering same gym cannot grant a second badge
    const dupP = nextWsJson(ws1, (m) => m.type === 'gym_denied');
    ws1.send(JSON.stringify({ type: 'gym_enter', code: rockGym.code }));
    assert.equal((await dupP).type, 'gym_denied');

    // Save validation recognizes rec.badges { gymId: 'rock' } as badge 'stone' earned
    const p1 = instance.store.getPlayer('p1')!;
    const legalMoves = buildMoveLegalityIndex(db);
    const saveCheck = validateSaveState(p1.state, p1.state, p1.badges, testConfig, db, legalMoves);
    assert.equal(saveCheck.ok, true);
    if (saveCheck.ok) {
      assert.equal(saveCheck.sanitizedState.badges.find((b) => b.id === 'stone')?.earned, true);
      assert.equal(saveCheck.sanitizedState.badges.find((b) => b.id === 'tide')?.earned, false);
    }

    // Lose Water Gym -> 5 minute cooldown + hint
    const waterTicketP = nextWsJson(ws1, (m) => m.type === 'gym_ticket');
    ws1.send(JSON.stringify({ type: 'gym_enter', code: waterGym.code }));
    const waterTicket = await waterTicketP;
    assert.equal(waterTicket.type, 'gym_ticket');
    if (waterTicket.type !== 'gym_ticket') throw new Error('Expected water ticket');
    assert.deepEqual(
      (waterTicket.team as Array<{ species: string }>).map((m) => m.species),
      ['poliwag', 'goldeen', 'staryu']
    );

    clockMs += 50_000;
    const lossP = nextWsJson(ws1, (m) => m.type === 'gym_loss_recorded');
    ws1.send(JSON.stringify({ type: 'gym_result', ticketId: waterTicket.ticketId, won: false }));
    const lossMsg = await lossP;
    assert.equal(lossMsg.type, 'gym_loss_recorded');
    if (lossMsg.type === 'gym_loss_recorded') {
      assert.equal(lossMsg.cooldownUntil, clockMs + 300_000);
      assert.equal(lossMsg.hint.type, 'Water');
    }

    // Denied during cooldown
    clockMs += 299_000;
    const cdP = nextWsJson(ws1, (m) => m.type === 'gym_denied');
    ws1.send(JSON.stringify({ type: 'gym_enter', code: waterGym.code }));
    assert.equal((await cdP).type, 'gym_denied');

    // Allowed after cooldown expires; also test 20 min ticket expiry
    clockMs += 2_000;
    const waterTicket2P = nextWsJson(ws1, (m) => m.type === 'gym_ticket');
    ws1.send(JSON.stringify({ type: 'gym_enter', code: waterGym.code }));
    const waterTicket2 = await waterTicket2P;
    if (waterTicket2.type !== 'gym_ticket') throw new Error('Expected water ticket 2');
    clockMs += 20 * 60 * 1000 + 1;
    const expP = nextWsJson(ws1, (m) => m.type === 'error');
    ws1.send(JSON.stringify({ type: 'gym_result', ticketId: waterTicket2.ticketId, won: true }));
    const expErr = await expP;
    assert.equal(expErr.type === 'error' && expErr.code, 'ticket_expired');

    ws1.close();
    ws2.close();
  } finally {
    await instance.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Badge 4 started before cutoff qualifies even if finished after; badge 4 started after cutoff does not qualify', () => {
  const cutoffIso = '2027-01-01T14:40:00+05:30';
  const cutoffMs = Date.parse(cutoffIso);
  const cfg: EventConfig = { ...eventConfig, qualificationCutoff: cutoffIso };
  const gm = new GymManager({ config: cfg, db });

  const makeRec = (playerId: string) => {
    const profile = createDefaultProfile();
    return {
      playerId,
      tokenHash: 'h',
      name: playerId,
      profile,
      state: createInitialGameState(profile, db, makeSeededRng(1)),
      saveVersion: 1,
      badges: [
        { gymId: 'rock', at: 1 },
        { gymId: 'water', at: 2 },
        { gymId: 'electric', at: 3 },
      ],
      qualifiedAt: null as number | null,
      pos: { row: 100, col: 100, facing: 'down' as const },
      mode: 'manual' as const,
      cooldowns: {},
      tutorialStep: 0,
      lastSeen: 1,
    };
  };

  // Code rotation check
  const grass = cfg.gyms.find((g) => g.gymId === 'grass')!;
  assert.equal(gm.setGymCode('grass', 'NEW999'), true);
  const recA = makeRec('in-time');
  assert.equal(gm.enterGym(recA, grass.code, cutoffMs - 10_000).ok, false);
  const tA = gm.enterGym(recA, 'new999', cutoffMs - 10_000);
  assert.equal(tA.ok, true);
  if (!tA.ok || tA.msg.type !== 'gym_ticket') throw new Error('Expected ticket A');
  // Finished 90s later (AFTER cutoff!) -> STILL qualifies because issuedAt <= cutoffMs
  const resA = gm.submitResult(recA, tA.msg.ticketId, true, cutoffMs + 80_000);
  assert.equal(resA.ok, true);
  assert.ok(recA.qualifiedAt !== null);
  assert.equal(resA.ok && resA.msg.type === 'badge_granted' && resA.msg.qualified, true);

  // Player B enters 1ms AFTER cutoff -> wins 4th badge, does NOT qualify
  const recB = makeRec('too-late');
  const tB = gm.enterGym(recB, 'NEW999', cutoffMs + 1);
  assert.equal(tB.ok, true);
  if (!tB.ok || tB.msg.type !== 'gym_ticket') throw new Error('Expected ticket B');
  const resB = gm.submitResult(recB, tB.msg.ticketId, true, cutoffMs + 60_000);
  assert.equal(resB.ok, true);
  assert.equal(recB.qualifiedAt, null);
  assert.equal(resB.ok && resB.msg.type === 'badge_granted' && resB.msg.qualified, false);
});

test('Client gym helpers: exact buildingId lookup (D8 part 2), QR payload parser, offline queue, loss hints, and templates', () => {
  const gyms = eventConfig.gyms;
  assert.equal(findGymForBuilding(gyms[0]!.buildingId, gyms)?.gymId, gyms[0]!.gymId);
  assert.equal(findGymForBuilding(gyms[2]!.buildingId, gyms)?.gymId, gyms[2]!.gymId);
  assert.equal(findGymForBuilding(999999, gyms), null);

  assert.equal(parseGymQrPayload(' k7qmpd '), 'K7QMPD');
  assert.equal(parseGymQrPayload('pokegrid:gym:w4rntb'), 'W4RNTB');

  // Every loss hint cites valid species present in its named zone in shared/zones.json
  const allZones = [rawZones.default, ...rawZones.zones];
  for (const gym of gyms) {
    const hint = getGymLossHint(gym.gymId);
    assert.ok(hint, `Missing loss hint for ${gym.gymId}`);
    assert.ok(hint.counteredBy.length > 0);
    const zone = allZones.find((z) => z.name === hint.zoneName);
    assert.ok(zone, `Hint zone '${hint.zoneName}' for ${gym.gymId} not found in shared/zones.json`);
    for (const ex of hint.examples) {
      assert.ok(
        zone.entries.some((e) => e.species === ex.toLowerCase()),
        `Hint example '${ex}' missing from zone '${hint.zoneName}'`
      );
    }
  }

  // Offline queue + app-closed ticket conversion
  const storage = createMemoryStorage();
  const sync1 = new GymTicketSync(storage);
  sync1.setActiveTicket({
    ticketId: 't-crash',
    gymId: 'rock',
    badgeId: 'stone',
    trainerSlug: 'leader_brock',
    team: [],
    issuedAt: 1000,
    expiresAt: 1000 + 1_200_000,
  });
  // Simulate app reload while ticket was still active -> converted to pending loss
  const sync2 = new GymTicketSync(storage);
  assert.equal(sync2.getActiveTicket(), null);
  assert.equal(sync2.getPendingResults().length, 1);
  assert.equal(sync2.getPendingResults()[0]!.ticketId, 't-crash');
  assert.equal(sync2.getPendingResults()[0]!.won, false);
  assert.equal(sync2.getPendingResults()[0]!.sendAfterMs, 46_000);

  // Queue offline win and verify persistence across reload
  sync2.recordResult('t-win', 'water', 'tide', true, 2000, 0);
  const sync3 = new GymTicketSync(storage);
  assert.equal(sync3.getPendingResults().length, 2);
  sync3.ackResult('t-crash');
  assert.equal(sync3.getPendingResults().length, 1);
  assert.equal(sync3.getPendingResults()[0]!.ticketId, 't-win');

  // Templates
  const entryHtml = gymEntryModalHtml({
    gymName: 'Rock Gym',
    status: 'ready',
    message: 'Scan the QR or type the gym code.',
    isOnline: true,
    cooldownSec: 0,
  });
  assert.match(entryHtml, /Rock Gym/);
  assert.match(entryHtml, /id="pg-gym-code-input"/);
  assert.match(entryHtml, /id="pg-gym-scan-qr"/);

  const lossHtml = gymLossModalHtml({
    hint: getGymLossHint('water')!,
    cooldownSec: 300,
  });
  assert.match(lossHtml, /Water/);
  assert.match(lossHtml, /Electric/);
  assert.match(lossHtml, /East Meadow/);
});

test('gameHud removes next-unearned-badge door logic and silent startTrainerBattle fallbacks', () => {
  const hudSrc = fs.readFileSync(path.join(ROOT, 'client', 'src', 'gameHud.ts'), 'utf8');
  assert.equal(hudSrc.includes('GYM_CHALLENGERS'), false, 'GYM_CHALLENGERS must be removed');
  assert.equal(
    hudSrc.includes("this.startWildEncounter('pikachu', 12"),
    false,
    'Silent Pikachu fallback in startTrainerBattle must be removed'
  );
  assert.equal(
    hudSrc.includes('this.store.beginTrainerBattle(trainerSlug'),
    false,
    'Silent TS fallback inside startTrainerBattle catch must be removed'
  );
  const buildSrc = fs.readFileSync(path.join(ROOT, 'scripts', 'build_firered_wasm.py'), 'utf8');
  assert.match(buildSrc, /--export=fr_set_custom_enemy/);
  assert.match(buildSrc, /CreateNPCTrainerParty/);
});
