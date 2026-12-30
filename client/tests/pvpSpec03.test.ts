import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

import rawEventConfig from '../../shared/eventConfig.json' with { type: 'json' };
import type { EventConfig, ServerMessage } from '../../shared/protocol.ts';
import { hashToken } from '../../server/auth.ts';
import { createPokeGridServer } from '../../server/index.ts';
import { JsonStore } from '../../server/store.ts';
import { createInitialGameState } from '../src/core/gameState.ts';
import { createMon, toMoveSlot } from '../src/core/monster.ts';
import { createSeededRng } from '../src/core/rng.ts';
import type { FireRedDatabase, MonInstance } from '../src/data/fireredTypes.ts';
import { pvpBottomHtml } from '../src/presentation/hudTemplates.ts';
import { createPvpSession, normalizeTeamForPvp } from '../src/pvp/pvpSession.ts';
import { createDefaultProfile } from '../src/trainerProfile.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '../..');
const DB_URL = new URL('../public/data/firered_db.json', import.meta.url);
const db = JSON.parse(fs.readFileSync(DB_URL, 'utf-8')) as FireRedDatabase;
const eventConfig = rawEventConfig as EventConfig;

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        srv.close(() => reject(new Error('No port')));
        return;
      }
      const { port } = addr;
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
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

function collectWsMessages(ws: WebSocket): ServerMessage[] {
  const arr: ServerMessage[] = [];
  ws.on('message', (data) => {
    arr.push(JSON.parse(data.toString('utf8')) as ServerMessage);
  });
  return arr;
}

function seedPlayer(
  store: JsonStore,
  opts: { playerId: string; token: string; name: string; row: number; col: number; party: MonInstance[] }
) {
  const profile = createDefaultProfile({ hasCompletedOnboarding: true });
  profile.name = opts.name;
  const state = createInitialGameState(profile, db, createSeededRng(42));
  state.party = structuredClone(opts.party);
  store.setPlayer({
    playerId: opts.playerId,
    tokenHash: hashToken(opts.token),
    name: opts.name,
    profile,
    state,
    saveVersion: 1,
    badges: [],
    qualifiedAt: null,
    pos: { row: opts.row, col: opts.col, facing: 'down' },
    mode: 'manual',
    cooldowns: {},
    tutorialStep: 0,
    lastSeen: Date.now(),
  });
}

async function authClient(port: number, playerId: string, token: string) {
  const ws = await openWs(`ws://127.0.0.1:${port}/ws`);
  const authPromise = nextWsJson(ws, (m) => m.type === 'auth_ok');
  ws.send(JSON.stringify({ type: 'auth', playerId, token }));
  const authOk = await authPromise;
  assert.equal(authOk.type, 'auth_ok');
  return { ws, authOk };
}

test('Step 6 removes broken WASM PvP path (D1 & D2)', () => {
  const bridge = fs.readFileSync(path.join(ROOT, 'firered_wasm/hal/firered_bridge.c'), 'utf8');
  assert.equal(bridge.includes('fr_start_pvp_battle'), false);
  assert.equal(bridge.includes('fr_submit_enemy_action'), false);
  assert.equal(bridge.includes('sHostPvp'), false);

  const buildPy = fs.readFileSync(path.join(ROOT, 'scripts/build_firered_wasm.py'), 'utf8');
  assert.equal(buildPy.includes('fr_start_pvp_battle'), false);
  assert.equal(buildPy.includes('fr_submit_enemy_action'), false);

  const wasmClient = fs.readFileSync(path.join(ROOT, 'client/src/wasm/fireredWasmClient.ts'), 'utf8');
  assert.equal(wasmClient.includes('syncPeerPartyToWasm'), false);
  assert.equal(wasmClient.includes('fr_start_pvp_battle'), false);
  assert.equal(wasmClient.includes('fr_submit_enemy_action'), false);

  const hud = fs.readFileSync(path.join(ROOT, 'client/src/gameHud.ts'), 'utf8');
  assert.equal(hud.includes('openPvpLobby'), false);
  assert.equal(hud.includes('launchPvpBattle'), false);
  assert.equal(fs.existsSync(path.join(ROOT, 'client/src/pvp/pvpClient.ts')), false);
});

test('normalizeTeamForPvp recomputes stats at battle level 30 and restores HP/PP/status', () => {
  const low = createMon(db, 'mewtwo', 5, { ivs: [20, 20, 20, 20, 20, 20], nature: 0 }, createSeededRng(1));
  low.hp = 1;
  low.status = 'brn';
  low.moves[0]!.pp = 0;

  const [scaled] = normalizeTeamForPvp(db, [low], 30);
  assert.equal(scaled.level, 30);
  assert.equal(scaled.hp, scaled.maxHp);
  assert.equal(scaled.status, 'ok');
  assert.equal(scaled.moves[0]!.pp, scaled.moves[0]!.maxPp);
  assert.ok(scaled.maxHp > low.maxHp);
  assert.equal(low.level, 5, 'Must not mutate original party mon');
  assert.equal(low.hp, 1, 'Must not mutate original HP');
});

test('Mewtwo vs Pikachu PvP match reveals real creatures, hides choices, prevents double-act, and leaves saves byte-identical', async () => {
  const dir = makeTempDir('pg-pvp-spec03-');
  const storePath = path.join(dir, 'store.json');
  const backupDir = path.join(dir, 'backups');
  let nowMs = 1_700_000_000_000;

  const mewtwo = createMon(db, 'mewtwo', 50, { ivs: [20, 20, 20, 20, 20, 20], nature: 0 }, createSeededRng(1));
  mewtwo.moves = [toMoveSlot(db, db.moves['94'] ?? db.moves['85']!)]; // Psychic or Thunderbolt
  const pika = createMon(db, 'pikachu', 12, { ivs: [20, 20, 20, 20, 20, 20], nature: 0 }, createSeededRng(2));
  pika.moves = [toMoveSlot(db, db.moves['85']!)]; // Thunderbolt

  const seedStore = new JsonStore({ filePath: storePath, backupDir, backupIntervalMs: 0 });
  seedPlayer(seedStore, { playerId: 'p-asha', token: 'tok-asha', name: 'Asha', row: 100, col: 100, party: [mewtwo] });
  seedPlayer(seedStore, { playerId: 'p-rohan', token: 'tok-rohan', name: 'Rohan', row: 103, col: 100, party: [pika] });
  seedPlayer(seedStore, { playerId: 'p-far', token: 'tok-far', name: 'FarAway', row: 104, col: 100, party: [pika] });
  seedStore.saveNow();

  const savedAshaBefore = JSON.stringify(seedStore.getPlayer('p-asha')!.state!.party);
  const savedRohanBefore = JSON.stringify(seedStore.getPlayer('p-rohan')!.state!.party);

  const port = await getFreePort();
  const srv = createPokeGridServer({
    storePath,
    backupDir,
    backupIntervalMs: 0,
    config: eventConfig,
    now: () => nowMs,
  });
  await new Promise<void>((r) => srv.server.listen(port, '127.0.0.1', () => r()));

  const { ws: wsA } = await authClient(port, 'p-asha', 'tok-asha');
  const { ws: wsB } = await authClient(port, 'p-rohan', 'tok-rohan');
  const { ws: wsFar } = await authClient(port, 'p-far', 'tok-far');

  try {
    // 4 tiles away must be rejected
    const farErrP = nextWsJson(wsA, (m) => m.type === 'error');
    wsA.send(JSON.stringify({ type: 'pvp_challenge', targetPlayerId: 'p-far' }));
    const farErr = await farErrP;
    assert.equal(farErr.type, 'error');

    // 3 tiles away succeeds
    const inviteP = nextWsJson(wsB, (m) => m.type === 'pvp_invite');
    wsA.send(JSON.stringify({ type: 'pvp_challenge', targetPlayerId: 'p-rohan' }));
    const invite = await inviteP;
    assert.equal(invite.type, 'pvp_invite');
    assert.equal(invite.fromName, 'Asha');

    // Accept -> team select
    const tsAP = nextWsJson(wsA, (m) => m.type === 'pvp_team_select');
    const tsBP = nextWsJson(wsB, (m) => m.type === 'pvp_team_select');
    wsB.send(JSON.stringify({ type: 'pvp_reply', challengeId: invite.challengeId, accept: true }));
    const [tsA, tsB] = await Promise.all([tsAP, tsBP]);
    assert.equal(tsA.type, 'pvp_team_select');
    assert.equal(tsB.type, 'pvp_team_select');
    assert.equal(tsA.battleLevel, 30);

    // Choose team -> match_start (each sees the other's REAL creature, no seed leaked!)
    const msAP = nextWsJson(wsA, (m) => m.type === 'match_start');
    const msBP = nextWsJson(wsB, (m) => m.type === 'match_start');
    wsA.send(JSON.stringify({ type: 'pvp_team', matchId: tsA.matchId, partyIdx: [0] }));
    wsB.send(JSON.stringify({ type: 'pvp_team', matchId: tsB.matchId, partyIdx: [0] }));
    const [msA, msB] = await Promise.all([msAP, msBP]);
    assert.equal(msA.type, 'match_start');
    assert.equal(msB.type, 'match_start');
    assert.equal('seed' in msA, false, 'RNG seed must never be sent to client');
    assert.equal((msA.oppActive as MonInstance).species, 'pikachu');
    assert.equal((msA.oppActive as MonInstance).level, 30);
    assert.equal((msB.oppActive as MonInstance).species, 'mewtwo');
    assert.equal((msB.oppActive as MonInstance).level, 30);

    // Wrong turn rejected
    const badTurnP = nextWsJson(wsA, (m) => m.type === 'error');
    wsA.send(JSON.stringify({ type: 'pvp_action', matchId: msA.matchId, turn: 2, action: { kind: 'move', moveIdx: 0 } }));
    const badTurn = await badTurnP;
    assert.equal(badTurn.type, 'error');
    assert.equal(badTurn.code, 'turn_mismatch');

    // Capture all messages received by B while A submits choice
    const msgsB = collectWsMessages(wsB);
    const ackAP = nextWsJson(wsA, (m) => m.type === 'pvp_state' && m.status === 'action_accepted');
    wsA.send(JSON.stringify({ type: 'pvp_action', matchId: msA.matchId, turn: 1, action: { kind: 'move', moveIdx: 0 } }));
    await ackAP;

    // A trying to act twice must be rejected
    const dupErrP = nextWsJson(wsA, (m) => m.type === 'error');
    wsA.send(JSON.stringify({ type: 'pvp_action', matchId: msA.matchId, turn: 1, action: { kind: 'move', moveIdx: 0 } }));
    const dupErr = await dupErrP;
    assert.equal(dupErr.type, 'error');
    assert.equal(dupErr.code, 'already_acted');

    // B must have learned nothing about A's choice before submitting
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(msgsB.length, 0, `Opponent must not receive early choice info, got: ${JSON.stringify(msgsB)}`);

    // Now B submits -> turn resolves (or match finishes if OHKO)
    const trAP = nextWsJson(wsA, (m) => m.type === 'turn_result');
    const trBP = nextWsJson(wsB, (m) => m.type === 'turn_result');
    wsB.send(JSON.stringify({ type: 'pvp_action', matchId: msB.matchId, turn: 1, action: { kind: 'move', moveIdx: 0 } }));
    const [trA, trB] = await Promise.all([trAP, trBP]);
    assert.equal(trA.type, 'turn_result');
    assert.equal(trB.type, 'turn_result');

    // Finish match by forfeit if still running
    if (!trA.winner) {
      const fAP = nextWsJson(wsA, (m) => m.type === 'turn_result');
      const fBP = nextWsJson(wsB, (m) => m.type === 'turn_result');
      wsB.send(JSON.stringify({ type: 'pvp_action', matchId: msB.matchId, turn: 2, action: { kind: 'forfeit' } }));
      const [fA, fB] = await Promise.all([fAP, fBP]);
      assert.equal(fA.type === 'turn_result' && fA.winner, 'me');
      assert.equal(fB.type === 'turn_result' && fB.winner, 'peer');
    } else {
      assert.equal(trA.winner, trB.winner === 'me' ? 'peer' : trB.winner === 'peer' ? 'me' : 'draw');
    }

    // Saved party must be byte-identical before and after
    assert.equal(JSON.stringify(srv.store.getPlayer('p-asha')!.state!.party), savedAshaBefore);
    assert.equal(JSON.stringify(srv.store.getPlayer('p-rohan')!.state!.party), savedRohanBefore);
    assert.equal(srv.store.getPlayer('p-asha')!.badges.length, 0);
  } finally {
    wsA.close();
    wsB.close();
    wsFar.close();
    await srv.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('PvP disconnect pauses up to 60s, resumes on reconnect via activeMatchId, persists across server restart, and forfeits after 60s', async () => {
  const dir = makeTempDir('pg-pvp-resume-');
  const storePath = path.join(dir, 'store.json');
  const backupDir = path.join(dir, 'backups');
  let nowMs = 1_700_000_000_000;

  const team = () => [
    createMon(db, 'snorlax', 30, { ivs: [20, 20, 20, 20, 20, 20], nature: 0 }, createSeededRng(3)),
    createMon(db, 'blastoise', 30, { ivs: [20, 20, 20, 20, 20, 20], nature: 0 }, createSeededRng(4)),
    createMon(db, 'venusaur', 30, { ivs: [20, 20, 20, 20, 20, 20], nature: 0 }, createSeededRng(5)),
  ];
  const seedStore = new JsonStore({ filePath: storePath, backupDir, backupIntervalMs: 0 });
  seedPlayer(seedStore, { playerId: 'p1', token: 'tok1', name: 'P1', row: 100, col: 100, party: team() });
  seedPlayer(seedStore, { playerId: 'p2', token: 'tok2', name: 'P2', row: 100, col: 101, party: team() });
  seedStore.saveNow();

  const port1 = await getFreePort();
  const srv1 = createPokeGridServer({ storePath, backupDir, backupIntervalMs: 0, config: eventConfig, now: () => nowMs });
  await new Promise<void>((r) => srv1.server.listen(port1, '127.0.0.1', () => r()));

  let { ws: ws1 } = await authClient(port1, 'p1', 'tok1');
  let { ws: ws2 } = await authClient(port1, 'p2', 'tok2');

  let matchId = '';
  try {
    const invP = nextWsJson(ws2, (m) => m.type === 'pvp_invite');
    ws1.send(JSON.stringify({ type: 'pvp_challenge', targetPlayerId: 'p2' }));
    const inv = await invP;
    assert.equal(inv.type, 'pvp_invite');

    const ts1P = nextWsJson(ws1, (m) => m.type === 'pvp_team_select');
    const ts2P = nextWsJson(ws2, (m) => m.type === 'pvp_team_select');
    ws2.send(JSON.stringify({ type: 'pvp_reply', challengeId: inv.challengeId, accept: true }));
    const [ts1] = await Promise.all([ts1P, ts2P]);
    assert.equal(ts1.type, 'pvp_team_select');
    matchId = ts1.matchId;

    const ms1P = nextWsJson(ws1, (m) => m.type === 'match_start');
    const ms2P = nextWsJson(ws2, (m) => m.type === 'match_start');
    ws1.send(JSON.stringify({ type: 'pvp_team', matchId, partyIdx: [0, 1, 2] }));
    ws2.send(JSON.stringify({ type: 'pvp_team', matchId, partyIdx: [0, 1, 2] }));
    await Promise.all([ms1P, ms2P]);

    // Disconnect p1 mid-turn -> p2 receives paused
    const pausedP = nextWsJson(ws2, (m) => m.type === 'pvp_state' && m.status === 'paused');
    ws1.close();
    const paused = await pausedP;
    assert.equal(paused.type, 'pvp_state');

    // Reconnect within 30s -> activeMatchId matches and match resumes
    nowMs += 30_000;
    const resumedForP2 = nextWsJson(ws2, (m) => m.type === 'pvp_state' && m.status === 'resumed');
    const c1 = await authClient(port1, 'p1', 'tok1');
    ws1 = c1.ws;
    assert.equal(c1.authOk.activeMatchId, matchId);
    await resumedForP2;

    // Play turn 1
    const tr1P = nextWsJson(ws1, (m) => m.type === 'turn_result');
    const tr2P = nextWsJson(ws2, (m) => m.type === 'turn_result');
    ws1.send(JSON.stringify({ type: 'pvp_action', matchId, turn: 1, action: { kind: 'move', moveIdx: 0 } }));
    ws2.send(JSON.stringify({ type: 'pvp_action', matchId, turn: 1, action: { kind: 'move', moveIdx: 0 } }));
    await Promise.all([tr1P, tr2P]);

    // Restart server after turn 1
    ws1.close();
    ws2.close();
    await srv1.close();

    const port2 = await getFreePort();
    const srv2 = createPokeGridServer({
      storePath,
      backupDir,
      backupIntervalMs: 0,
      config: eventConfig,
      now: () => nowMs,
      pvpTickIntervalMs: 50,
    } as Parameters<typeof createPokeGridServer>[0]);
    await new Promise<void>((r) => srv2.server.listen(port2, '127.0.0.1', () => r()));

    try {
      const rc1 = await authClient(port2, 'p1', 'tok1');
      const rc2 = await authClient(port2, 'p2', 'tok2');
      ws1 = rc1.ws;
      ws2 = rc2.ws;
      assert.equal(rc1.authOk.activeMatchId, matchId, 'Match must resume after server restart');
      assert.equal(rc2.authOk.activeMatchId, matchId, 'Match must resume after server restart');

      // Disconnect p1 for > 60s -> forfeit win for p2
      const winP = nextWsJson(ws2, (m) => m.type === 'turn_result' && m.winner !== null);
      ws1.close();
      await new Promise((r) => setTimeout(r, 80));
      nowMs += 61_000;
      const win = await winP;
      assert.equal(win.type, 'turn_result');
      assert.equal(win.winner, 'me', 'Connected player P2 should win by disconnect forfeit');
    } finally {
      ws1.close();
      ws2.close();
      await srv2.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('PvP timeout auto-picks first usable move after 30s', async () => {
  const dir = makeTempDir('pg-pvp-timeout-');
  const storePath = path.join(dir, 'store.json');
  const backupDir = path.join(dir, 'backups');
  let nowMs = 1_700_000_000_000;

  const team = () => [createMon(db, 'snorlax', 30, undefined, createSeededRng(10))];
  const seedStore = new JsonStore({ filePath: storePath, backupDir, backupIntervalMs: 0 });
  seedPlayer(seedStore, { playerId: 't1', token: 'tok1', name: 'T1', row: 50, col: 50, party: team() });
  seedPlayer(seedStore, { playerId: 't2', token: 'tok2', name: 'T2', row: 50, col: 51, party: team() });
  seedStore.saveNow();

  const port = await getFreePort();
  const srv = createPokeGridServer({
    storePath,
    backupDir,
    backupIntervalMs: 0,
    config: eventConfig,
    now: () => nowMs,
    pvpTickIntervalMs: 40,
  } as Parameters<typeof createPokeGridServer>[0]);
  await new Promise<void>((r) => srv.server.listen(port, '127.0.0.1', () => r()));

  const { ws: ws1 } = await authClient(port, 't1', 'tok1');
  const { ws: ws2 } = await authClient(port, 't2', 'tok2');
  try {
    const invP = nextWsJson(ws2, (m) => m.type === 'pvp_invite');
    ws1.send(JSON.stringify({ type: 'pvp_challenge', targetPlayerId: 't2' }));
    const inv = await invP;
    assert.equal(inv.type, 'pvp_invite');

    const ts1P = nextWsJson(ws1, (m) => m.type === 'pvp_team_select');
    ws2.send(JSON.stringify({ type: 'pvp_reply', challengeId: inv.challengeId, accept: true }));
    const ts1 = await ts1P;
    assert.equal(ts1.type, 'pvp_team_select');

    const ms1P = nextWsJson(ws1, (m) => m.type === 'match_start');
    const ms2P = nextWsJson(ws2, (m) => m.type === 'match_start');
    nowMs += 21_000; // also verify choose-3 timeout auto-picks team!
    await Promise.all([ms1P, ms2P]);

    const tr1P = nextWsJson(ws1, (m) => m.type === 'turn_result');
    const tr2P = nextWsJson(ws2, (m) => m.type === 'turn_result');
    nowMs += 31_000; // turn timeout auto-picks first usable move
    const [tr1, tr2] = await Promise.all([tr1P, tr2P]);
    assert.equal(tr1.type, 'turn_result');
    assert.equal(tr2.type, 'turn_result');
  } finally {
    ws1.close();
    ws2.close();
    await srv.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('pvpBottomHtml shows 4 moves with type, PP, effectiveness hint, switch list, countdown, waiting state, disabled buttons, and no items', () => {
  const pika = createMon(db, 'pikachu', 30, undefined, createSeededRng(1));
  pika.moves = [
    toMoveSlot(db, db.moves['85']!), // Thunderbolt (Electric)
    toMoveSlot(db, db.moves['33']!), // Tackle (Normal)
    toMoveSlot(db, db.moves['98']!), // Quick Attack (Normal)
    toMoveSlot(db, db.moves['87']!), // Thunder (Electric)
  ];
  const squirtle = createMon(db, 'squirtle', 30, undefined, createSeededRng(2));
  const charmander = createMon(db, 'charmander', 30, undefined, createSeededRng(3));
  const session = createPvpSession(1, { name: 'Asha', archetype: 'ace' }, [pika, charmander], { name: 'Rohan', archetype: 'ace' }, [squirtle]);
  void session;

  const html = pvpBottomHtml({
    turn: 2,
    countdownSec: 17,
    message: 'Choose your move!',
    moves: pika.moves,
    effectivenessHints: ['2x', '1x', '1x', '2x'],
    team: [pika, charmander],
    activeIdx: 0,
    mode: 'moves',
    waiting: true,
    disabled: true,
    confirmingForfeit: true,
  });
  assert.match(html, /TURN 2/);
  assert.match(html, /17s/);
  assert.match(html, /THUNDERBOLT/);
  assert.match(html, /ELECTRIC/);
  assert.match(html, /15\/15/);
  assert.match(html, /2x/);
  assert.match(html, /Waiting for opponent/i);
  assert.match(html, /disabled/);
  assert.match(html, /data-pvp-forfeit-confirm/);
  assert.equal(/BAG/i.test(html), false, 'No items allowed in PvP');
});

test('PvP match_start syncs oppProfile and BattleStageRenderer + SpriteBaker support custom front/back sprites', () => {
  const pvpSrc = fs.readFileSync(path.join(ROOT, 'server/pvp.ts'), 'utf8');
  assert.ok(pvpSrc.includes('oppProfile: oppRec?.profile'));

  const bakerSrc = fs.readFileSync(path.join(ROOT, 'client/src/spriteBaker.ts'), 'utf8');
  assert.ok(bakerSrc.includes('frontDataUrl: renderWalkCellDataUrl(0)'));
  assert.ok(bakerSrc.includes('backDataUrl: renderWalkCellDataUrl(1)'));

  const rendererSrc = fs.readFileSync(path.join(ROOT, 'client/src/presentation/battleRenderer.ts'), 'utf8');
  assert.ok(rendererSrc.includes('customSprites?: { playerBackUrl?: string; enemyFrontUrl?: string }'));
  assert.ok(rendererSrc.includes('this.customEnemyFrontUrl'));
  assert.ok(rendererSrc.includes('this.customPlayerBackUrl'));

  const hudSrc = fs.readFileSync(path.join(ROOT, 'client/src/gameHud.ts'), 'utf8');
  assert.ok(hudSrc.includes('playerBackUrl,'));
  assert.ok(hudSrc.includes('enemyFrontUrl,'));
});
